import { RETRY_POLICIES, upstreamHttpError, withNetworkRetry, type RetryStatus } from "@utils/NetworkUtils.js";
import { Word } from "@shared/textUtils.js";
import { AudioSystemOptions, Speaker } from "./AudioTypes.js";
import { PronunciationUtils } from "@utils/PronunciationUtils.js";
import { characterAlignmentToWords, type CharacterAlignment } from "@utils/ElevenLabsAlignmentUtils.js";

const INWORLD_TTS_2_MODEL = "inworld-tts-2";
/** Opus at 48 kHz sample rate, 128 kbps — matches our other OGG/Opus providers. */
export const ELEVENLABS_OPUS_OUTPUT_FORMAT = "opus_48000_128";
const ELEVENLABS_DEFAULT_STABILITY = 0.5;
const ELEVENLABS_DEFAULT_STYLE = 0;

interface GenerateParams {
    text: string;
    speaker: Speaker;
    options: AudioSystemOptions;
    /** If true, `text` is already pronunciation-processed; skip PronunciationUtils. */
    preprocessed?: boolean;
    /** Pre-built replacement map when `preprocessed` is true, for subtitle restoration. */
    replacedWords?: Map<string, string>;
    /** Hears the request's retries, so a waiting visitor can be told. */
    onRetryStatus?: (status: RetryStatus) => void;
}

export interface AudioResult {
    audio: Buffer;
    words?: Word[];
    /** What the provider billed, for the footprint meter. Audio seconds are measured by the caller. */
    usage: { provider: string; model: string; characters: number; region?: string };
}

function hasSpokenToken(word: string): boolean {
    return word.toLowerCase().replace(/[^\w]|_/g, "").length > 0;
}

export async function generateElevenLabsAudio(params: GenerateParams): Promise<AudioResult> {
    const { text, speaker, options } = params;
    const apiKey = process.env.ELEVENLABS_API_KEY;
    if (!apiKey) throw new Error("ELEVENLABS_API_KEY required for ElevenLabs TTS");

    const language = options.language ?? 'en';
    const { processedText } = PronunciationUtils.processText(text, language, { includeIpa: false });

    const voiceId = speaker.voice;
    const modelId = options.ttsModels.elevenlabs;
    const url = new URL(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}/with-timestamps`);
    url.searchParams.set("output_format", ELEVENLABS_OPUS_OUTPUT_FORMAT);

    const body: Record<string, unknown> = {
        text: processedText,
        model_id: modelId,
        voice_settings: {
            speed: speaker.voiceSpeed ?? options.defaultAudioSpeed,
            stability: speaker.voiceStability ?? ELEVENLABS_DEFAULT_STABILITY,
            style: speaker.voiceStyle ?? ELEVENLABS_DEFAULT_STYLE,
        },
    };

    const locale = speaker.voiceLocale?.trim();
    if (locale) {
        body.language_code = locale.split("-")[0];
    }

    const response = await withNetworkRetry(async (signal) => {
        const res = await fetch(url.toString(), {
            method: "POST",
            headers: {
                "xi-api-key": apiKey,
                "Content-Type": "application/json",
            },
            body: JSON.stringify(body),
            signal,
        });
        if (!res.ok) throw await upstreamHttpError(res, "ElevenLabs TTS");
        return res;
    }, { context: "AudioSystemElevenLabs", policy: RETRY_POLICIES.tts, onStatus: params.onRetryStatus });

    interface ElevenLabsTimestampResponse {
        audio_base64?: string;
        alignment?: CharacterAlignment | null;
        normalized_alignment?: CharacterAlignment | null;
    }

    const data = (await response.json()) as ElevenLabsTimestampResponse;
    if (!data.audio_base64) {
        throw new Error("No audio content returned from ElevenLabs TTS");
    }

    const alignment = data.normalized_alignment ?? data.alignment;
    let words: Word[] | undefined;
    if (alignment?.characters?.length) {
        words = characterAlignmentToWords(alignment);
    }

    return {
        audio: Buffer.from(data.audio_base64, "base64"),
        words,
        // ElevenLabs bills per character of the text it was sent.
        usage: {
            provider: "elevenlabs",
            model: modelId,
            characters: processedText.length,
            region: response.headers.get("x-region") ?? undefined,
        },
    };
}

export async function generateInworldAudio(params: GenerateParams): Promise<AudioResult> {
    const { text, speaker, options, preprocessed, replacedWords: passedReplacedWords } = params;
    const apiKey = process.env.INWORLD_API_KEY;

    const language = options.language ?? 'en';
    const { processedText, replacedWords } = preprocessed
        ? { processedText: text, replacedWords: passedReplacedWords ?? new Map<string, string>() }
        : PronunciationUtils.processText(text, language, { includeIpa: true });

    const url = 'https://api.inworld.ai/tts/v1/voice';
    const locale = speaker.voiceLocale?.trim() || undefined;
    const modelId = locale ? INWORLD_TTS_2_MODEL : options.ttsModels.inworld;

    const payload: Record<string, unknown> = {
        text: processedText,
        voice_id: speaker.voice,
        model_id: modelId,
        timestampType: "WORD",
        audio_config: {
            audio_encoding: "OGG_OPUS",
            speaking_rate: speaker.voiceSpeed ?? options.defaultAudioSpeed
        },
    };

    if (locale) payload.language = locale;
    // TTS-2 ignores temperature; deliveryMode is optional for later.
    if (modelId !== INWORLD_TTS_2_MODEL) {
        payload.temperature = speaker.voiceTemperature || 1.0;
    }

    const response = await withNetworkRetry(async (signal) => {
        const res = await fetch(url, {
            method: 'POST',
            headers: {
                'Authorization': `Basic ${apiKey}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(payload),
            signal,
        });
        if (!res.ok) throw await upstreamHttpError(res, "Inworld TTS");
        return res;
    }, { context: "AudioSystemInworld", policy: RETRY_POLICIES.tts, onStatus: params.onRetryStatus });

    interface InworldTtsJson {
        audioContent?: string;
        timestampInfo?: {
            wordAlignment?: {
                words?: string[];
                wordStartTimeSeconds?: number[];
                wordEndTimeSeconds?: number[];
            };
        };
        usage?: {
            processedCharactersCount?: number;
            modelId?: string;
        };
    }

    const data = (await response.json()) as InworldTtsJson;
    if (data.audioContent) {
        const buffer = Buffer.from(data.audioContent, 'base64');
        let words: Word[] | undefined;

        if (data.timestampInfo?.wordAlignment) {
            const wa = data.timestampInfo.wordAlignment;
            const waWords = wa.words;
            const starts = wa.wordStartTimeSeconds;
            const ends = wa.wordEndTimeSeconds;
            if (Array.isArray(waWords) && Array.isArray(starts) && Array.isArray(ends)) {
                words = waWords.flatMap((word: string, i: number) => {
                    // Inworld includes punctuation, spaces, and empty strings as timed alignment entries.
                    // The sentence mapper expects spoken tokens only; otherwise long sentences compress.
                    if (!hasSpokenToken(word) || typeof starts[i] !== "number" || typeof ends[i] !== "number") {
                        return [];
                    }

                    // Restore original word if it was replaced with IPA
                    const original = replacedWords.get(word);
                    return [{
                        word: original || word,
                        start: starts[i],
                        end: ends[i]
                    }];
                });
            }
        }

        return {
            audio: buffer,
            words,
            usage: {
                provider: "inworld",
                model: data.usage?.modelId ?? modelId,
                characters: data.usage?.processedCharactersCount ?? processedText.length,
            },
        };
    } else {
        throw new Error("No audio content returned from Inworld TTS");
    }
}
