import { config } from "../config.js";
import {
    getChairAgentVoice,
    getChairRealtimeLanguageConfig,
    getHumanInputRealtimeLanguageConfig,
    normalizeSetupLanguage,
    type ChairRealtimeLanguageConfig,
    type ChairVoiceProfile,
} from "@logic/characterSetupBundle.js";
import { getGlobalOptions } from "@logic/GlobalOptions.js";
import { RETRY_POLICIES, upstreamHttpError, withNetworkRetry } from "@utils/NetworkUtils.js";
import type {
    IceServer,
    RealtimeBootstrapResponse,
    RealtimeCallResponse,
    RealtimeFeature,
    RealtimeProvider,
} from "@shared/RealtimeSessionTypes.js";

const opts = getGlobalOptions();
const INWORLD_BASE = "https://api.inworld.ai";

/**
 * The agents are push-to-talk everywhere, so the talk button — not Inworld — says when the
 * visitor's turn ends: the client commits the audio and asks for the reply on release, and
 * cuts the agent off on press. Turn detection stays on only to transcribe while they speak.
 *
 * Inworld's detector can open an empty turn right after one ends (reliably when the mic
 * closes within ~0.3 s of the last word) and never close it. With replies and interruptions
 * left to the detector, that empty turn cancelled the reply it had just started and the agent
 * went silent for good.
 */
const SEMANTIC_VAD_TURN_DETECTION = {
    type: "semantic_vad" as const,
    eagerness: "medium" as const,
    create_response: false,
    interrupt_response: false,
};

/**
 * Every response resends the tools, the instructions and the whole conversation, and Claude
 * caches none of it unless asked — so without this the agents paid full input price for all of
 * it on every turn. Inworld marks those blocks with Anthropic `cache_control` breakpoints; each
 * turn then reads what the previous one sent at a fraction of the price and writes only the new
 * lines. Providers that cache implicitly ignore it.
 *
 * Instructions are set once per connection (later changes reach the agent as messages), so the
 * cache holds for the whole visit. The provider's default five minutes is enough: a hit renews
 * it, turns are seconds apart, and an idle session is torn down sooner. A longer TTL costs more
 * per write and would rarely be read, since the instructions differ from one visit to the next.
 */
const PROMPT_CACHING = {
    enabled: true,
    cache_instructions: true,
    cache_tools: true,
    cache_transcript: true,
};

function buildInworldChairRealtimeSession(params: {
    language: string;
    voice: ChairVoiceProfile;
    llmModel: string;
    reasoning?: ChairRealtimeLanguageConfig["reasoning"];
    ttsModel: string;
    transcriptionModel: string;
}): Record<string, unknown> {
    const { language, voice, llmModel, reasoning, ttsModel, transcriptionModel } = params;
    const normalizedLanguage = normalizeSetupLanguage(language);
    const ttsLanguage = voice.voiceLocale?.trim() || (normalizedLanguage !== "en" ? normalizedLanguage : undefined);

    const session: Record<string, unknown> = {
        type: "realtime" as const,
        model: llmModel,
        output_modalities: ["audio", "text"] as const,
        audio: {
            input: {
                transcription: {
                    model: transcriptionModel,
                    language: ttsLanguage ?? normalizedLanguage,
                },
                turn_detection: SEMANTIC_VAD_TURN_DETECTION,
            },
            output: {
                voice: voice.voice,
                model: ttsModel,
                speed: voice.voiceSpeed ?? opts.defaultAudioSpeed,
            },
        },
    };
    if (reasoning) {
        session.text_generation_config = { reasoning: { effort: reasoning.toUpperCase() } };
    }

    const ttsProviderData: Record<string, unknown> = {
        timestamp_type: "WORD",
        timestamp_transport_strategy: "SYNC",
    };
    if (ttsLanguage) {
        ttsProviderData.language = ttsLanguage;
        ttsProviderData.steering_handling = "emit_once";
        ttsProviderData.segmenter_strategy = "sentence";
    }
    session.providerData = {
        tts: ttsProviderData,
        // The client asks for the reply after a tool result itself, once the reply that made
        // the call has finished. Inworld's own follow-up starts the moment the result lands
        // and cancels (`superseded`) whatever that reply was still saying — so an agent that
        // acknowledges out loud while it calls a tool was cut off every time.
        auto_tool_response: false,
        caching: PROMPT_CACHING,
    };

    return session;
}

export function buildChairRealtimeSessionFragment(language: string): Record<string, unknown> {
    const normalizedLanguage = normalizeSetupLanguage(language);
    const languageConfig = getChairRealtimeLanguageConfig(normalizedLanguage);
    const voice = getChairAgentVoice(normalizedLanguage);

    const ttsModel = languageConfig.ttsModel ?? opts.ttsModels.inworld;
    return buildInworldChairRealtimeSession({
        language: normalizedLanguage,
        voice,
        llmModel: languageConfig.llmModel,
        reasoning: languageConfig.reasoning,
        ttsModel,
        transcriptionModel: languageConfig.transcriptionModel,
    });
}

export function pickChairRealtimeProvider(language: string): RealtimeProvider {
    return getChairRealtimeLanguageConfig(normalizeSetupLanguage(language)).provider;
}

export function resolveChairRealtimeCallProvider(
    feature: RealtimeFeature,
    language: string | undefined
): RealtimeProvider {
    if (feature !== "meta-agent" && feature !== "setup-agent") {
        return "inworld";
    }
    if (typeof language !== "string" || language.trim().length === 0) {
        throw new Error(`${feature} realtime call requires language`);
    }
    return pickChairRealtimeProvider(language);
}

async function inworldFetch(path: string, init: RequestInit, context: string): Promise<Response> {
    const response = await withNetworkRetry(
        (signal) =>
            fetch(`${INWORLD_BASE}${path}`, {
                ...init,
                headers: {
                    Authorization: `Bearer ${config.INWORLD_API_KEY}`,
                    ...(init.headers ?? {}),
                },
                signal,
            }),
        { context, policy: RETRY_POLICIES.realtime },
    );
    // Deliberately outside the retry: a browser is waiting on this request
    // behind its own 15s timeout, so waiting a busy account out here would
    // just time the visitor out. The status is carried instead, and the
    // client's own reconnect loop does the waiting.
    if (!response.ok) {
        throw await upstreamHttpError(response, `Inworld ${path}`);
    }
    return response;
}

export async function getInworldIceServers(): Promise<{ iceServers: IceServer[] }> {
    const response = await inworldFetch("/v1/realtime/ice-servers", { method: "GET" }, "realtime.inworld.iceServers");
    const data = (await response.json()) as { ice_servers?: IceServer[] };
    return { iceServers: Array.isArray(data.ice_servers) ? data.ice_servers : [] };
}

export async function createInworldCall(req: { sdp: string; session?: unknown }): Promise<RealtimeCallResponse> {
    if (typeof req?.sdp !== "string" || req.sdp.trim().length === 0) {
        throw new Error("SDP offer must be a non-empty string");
    }
    const response = await inworldFetch(
        "/v1/realtime/calls",
        {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(req),
        },
        "realtime.inworld.call"
    );
    const data = (await response.json()) as RealtimeCallResponse;
    if (typeof data?.sdp !== "string" || data.sdp.trim().length === 0) {
        throw new Error("Inworld /v1/realtime/calls returned an empty SDP answer");
    }
    return data;
}

export async function getHumanInputRealtimeBootstrap(language: string): Promise<RealtimeBootstrapResponse> {
    const normalizedLanguage = normalizeSetupLanguage(language);
    const languageConfig = getHumanInputRealtimeLanguageConfig(normalizedLanguage);

    const ice = await getInworldIceServers();
    return {
        provider: "inworld",
        iceServers: ice.iceServers,
        session: {
            type: "realtime" as const,
            model: languageConfig.llmModel,
            output_modalities: ["text"] as const,
            audio: {
                input: {
                    transcription: {
                        model: languageConfig.transcriptionModel,
                        language: normalizedLanguage,
                    },
                    turn_detection: {
                        type: "semantic_vad" as const,
                        eagerness: "medium" as const,
                        create_response: false,
                        interrupt_response: false,
                    },
                },
            },
        },
    };
}

async function getChairRealtimeBootstrap(language: string): Promise<RealtimeBootstrapResponse> {
    const provider = pickChairRealtimeProvider(language);
    const session = buildChairRealtimeSessionFragment(language);
    const ice = await getInworldIceServers();
    return {
        provider,
        iceServers: ice.iceServers,
        session,
    };
}

export async function getSetupAgentRealtimeBootstrap(language: string): Promise<RealtimeBootstrapResponse> {
    return getChairRealtimeBootstrap(language);
}

export async function getMetaAgentRealtimeBootstrap(language: string): Promise<RealtimeBootstrapResponse> {
    return getChairRealtimeBootstrap(language);
}

export async function createRealtimeCall(
    req: { sdp: string; session?: unknown }
): Promise<RealtimeCallResponse> {
    return createInworldCall(req);
}

// Back-compat for tests that referenced the old export name.
export const buildSetupAgentRealtimeSessionFragment = buildChairRealtimeSessionFragment;
export const buildMetaAgentRealtimeSessionFragment = buildChairRealtimeSessionFragment;
