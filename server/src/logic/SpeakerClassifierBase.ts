import type { Character, Message } from "@shared/ModelTypes.js";
import type { StoredMeeting } from "@models/DBModels.js";
import type { GlobalOptions } from "@logic/GlobalOptions.js";
import type { ChatCompletionResponse, ChatMessage } from "@services/ChatCompletions.js";

import { buildInworldReasoningExtraBody, getInworldClient } from "@services/ConversationService.js";
import { RETRY_POLICIES } from "@utils/NetworkUtils.js";
import { parseChatCompletionUsage, recordUsage, usageTagsFor } from "@services/UsageService.js";

export const CLASSIFIER_GENERAL_FLOW_KEYWORD = "anyone";
export const CLASSIFIER_MAX_TOKENS = 32;
export const CLASSIFIER_TEMPERATURE = 0.1;
export const CLASSIFIER_MAX_CONTEXT_MESSAGES = 10;

const SKIPPED_TRANSCRIPT_TYPES = new Set(["skipped", "awaiting_human_question", "awaiting_human_panelist"]);

export function normalizeClassifierTargetId(
    targetId: string | undefined,
    characters: Character[]
): string | undefined {
    if (!targetId || targetId === CLASSIFIER_GENERAL_FLOW_KEYWORD) return undefined;

    const normalized = targetId.trim().toLowerCase();
    const match = characters.find(
        (character) =>
            character.id.toLowerCase() === normalized || character.name.toLowerCase() === normalized
    );
    return match?.id;
}

export function parseClassifierOutput(content: string, allowedTargetIds: string[]): string | undefined {
    const trimmed = content.trim();
    if (trimmed.length === 0) {
        throw new Error("Speaker classifier returned empty text");
    }

    const normalized = trimmed.toLowerCase();
    const allowedTargets = allowedTargetIds.map((id) => id.toLowerCase());

    const exactCandidate = normalized.replace(/[`"'*]/g, "").trim();
    if (allowedTargets.includes(exactCandidate)) {
        return exactCandidate === CLASSIFIER_GENERAL_FLOW_KEYWORD ? undefined : exactCandidate;
    }

    for (const candidate of allowedTargets) {
        const pattern = new RegExp(`\\b${candidate.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
        if (pattern.test(normalized)) {
            return candidate === CLASSIFIER_GENERAL_FLOW_KEYWORD ? undefined : candidate;
        }
    }

    throw new Error(`Speaker classifier did not return an allowed target id: ${trimmed.slice(0, 160)}`);
}

export function resolveClassifierTarget(
    content: string,
    allowedTargetIds: string[],
    characters: Character[]
): string | undefined {
    const rawOutput = content.trim();
    if (rawOutput.length === 0) {
        return undefined;
    }

    try {
        const parsedTarget = parseClassifierOutput(content, allowedTargetIds);
        if (!parsedTarget) {
            return undefined;
        }
        return normalizeClassifierTargetId(parsedTarget, characters);
    } catch {
        return normalizeClassifierTargetId(rawOutput, characters);
    }
}

/**
 * One short classification on the Inworld router: who speaks next, who writes a letter, what a
 * reply is. Goes through the shared chat client, so it is retried and timed out like every other
 * completion, under the shorter {@link RETRY_POLICIES}.classifier.
 */
export async function requestSpeakerClassifierCompletion(
    serverOptions: GlobalOptions,
    messages: ChatMessage[],
    maxTokens: number,
    /** Names the call in the errors its callers log. */
    logLabel: string,
    /** The meeting to tag the call's usage with. */
    meeting: StoredMeeting,
    messageIndex?: number,
): Promise<string> {
    let data: ChatCompletionResponse;
    try {
        data = await getInworldClient().complete(
            {
                model: serverOptions.speakerClassifierModel,
                temperature: CLASSIFIER_TEMPERATURE,
                max_completion_tokens: maxTokens,
                messages,
                extra_body: buildInworldReasoningExtraBody("none"),
            },
            { policy: RETRY_POLICIES.classifier },
        );
    } catch (error) {
        throw new Error(`${logLabel}: Inworld speaker classifier failed`, { cause: error });
    }

    void recordUsage({
        feature: "classifier",
        provider: "inworld",
        model: serverOptions.speakerClassifierModel,
        measures: parseChatCompletionUsage(data.usage),
        ...usageTagsFor(meeting, messageIndex),
    });
    const content = data.choices?.[0]?.message?.content;
    return typeof content === "string" ? content : "";
}

export function renderConversationLine(message: Message, meeting: StoredMeeting): string {
    const speakerName =
        message.type === "human"
            ? meeting.state?.humanName || "Human"
            : meeting.characters.find((character) => character.id === message.speaker)?.name ||
              message.speaker;

    return `${speakerName}: ${message.text}`;
}

export function buildConversationTranscript(meeting: StoredMeeting): string[] {
    return meeting.conversation
        .flatMap((message) => {
            if (!("speaker" in message) || !("text" in message)) return [];
            if (SKIPPED_TRANSCRIPT_TYPES.has(message.type)) return [];
            return [renderConversationLine(message, meeting)];
        })
        .slice(-CLASSIFIER_MAX_CONTEXT_MESSAGES);
}
