import type { Message } from '@shared/ModelTypes';
import { useEffect, useRef, type RefObject } from 'react';
import { io, Socket } from 'socket.io-client';
import {
    ServerToClientEvents,
    ClientToServerEvents,
    AudioUpdatePayload,
    ErrorPayload,
    GenerationStatusPayload
} from '@shared/SocketTypes';
import { log, summarizeLogPayload } from '@/logger';

export interface UseCouncilSocketProps {
    meetingId: number;
    /** Required to authenticate `start_conversation`; omit until known. */
    liveKey: string | undefined;
    onAudioUpdate: (data: AudioUpdatePayload) => void;
    onConversationUpdate: (data: Message[]) => void;
    onError: (error: ErrorPayload) => void;
    /** A generation the meeting waits on is being retried, or recovered. Informational only. */
    onGenerationStatus?: (status: GenerationStatusPayload) => void;
    onConnectionError: (error: Error) => void;
    /** Fires on every successful socket connect (including first connect after connect_error retries). */
    onConnect: () => void;
    onReconnect: () => void;
}

function summarizeSocketIn(event: string, payload: unknown): unknown {
    if (event === 'audio_update' && payload && typeof payload === 'object') {
        const audio = payload as AudioUpdatePayload;
        return summarizeLogPayload({
            id: audio.id,
            type: audio.type,
            sentenceCount: audio.sentences?.length ?? 0,
            sentences: audio.sentences?.map((s) => s.text),
        });
    }
    if (event === 'conversation_update' && Array.isArray(payload)) {
        return summarizeLogPayload({
            messageCount: payload.length,
            messages: payload,
        });
    }
    if (event === 'conversation_error' && payload && typeof payload === 'object') {
        return summarizeLogPayload(payload);
    }
    return summarizeLogPayload(payload);
}

/**
 * useCouncilSocket Hook
 *
 * Manages the WebSocket connection for the Council meeting.
 * Handles connecting, emitting setup events, and dispatching incoming updates
 * to the provided callback functions.
 */
export const useCouncilSocket = ({
    meetingId,
    liveKey,
    onAudioUpdate,
    onConversationUpdate,
    onError,
    onGenerationStatus,
    onConnectionError,
    onConnect,
    onReconnect
}: UseCouncilSocketProps): RefObject<Socket<ServerToClientEvents, ClientToServerEvents> | null> => {
    const socketRef = useRef<Socket<ServerToClientEvents, ClientToServerEvents> | null>(null);

    useEffect(() => {
        if (!liveKey) {
            return;
        }

        const socket = io();
        socketRef.current = socket;

        log.event('SOCKET', 'connecting', { meetingId });

        socket.on('connect', () => {
            log.event('SOCKET', 'connected', { meetingId, socketId: socket.id });
            onConnect();
        });

        socket.on('connect_error', (err: Error) => {
            log.event('ERROR', 'socket connect_error', err);
            onConnectionError(err);
        });

        socket.on('disconnect', (reason: string) => {
            log.event('SOCKET', 'disconnected', { meetingId, reason });
            console.log(reason);
            // Drop anything socket.io queued to replay on reconnect. Every
            // intent-bearing client->server event (raise_hand, submit_human_*,
            // extend_meeting/conclude_meeting, skip_human_turn) now goes through
            // pendingIntentStore, which re-emits against fresh server state once
            // the resume handshake completes — a raw replay of a buffered emit
            // would race ahead of that handshake and is never needed. See
            // RESILIENCE.md at the repo root.
            socket.sendBuffer.length = 0;
        });

        socket.io.on("reconnect", () => {
            log.event('SOCKET', 'reconnected', { meetingId });
            onReconnect();
        });

        log.event('SOCKET', 'OUT start_conversation', { meetingId });
        socket.emit("start_conversation", { meetingId, liveKey });

        socket.on("audio_update", (audioMessage) => {
            log.event('SOCKET', 'IN audio_update', summarizeSocketIn('audio_update', audioMessage));
            onAudioUpdate(audioMessage);
        });

        socket.on("conversation_update", (textMessages) => {
            log.event('SOCKET', 'IN conversation_update', summarizeSocketIn('conversation_update', textMessages));
            onConversationUpdate(textMessages);
        });

        socket.on("conversation_error", (error) => {
            const summary = summarizeSocketIn('conversation_error', error);
            log.event('SOCKET', 'IN conversation_error', summary);
            log.event('ERROR', 'conversation_error', summary);
            onError(error);
        });

        socket.on("generation_status", (status) => {
            log.event('SOCKET', 'IN generation_status', summarizeSocketIn('generation_status', status));
            onGenerationStatus?.(status);
        });

        const handleTabClose = () => {
            log.event('SOCKET', 'disconnect beforeunload', { meetingId });
            socket.disconnect();
        };

        window.addEventListener("beforeunload", handleTabClose);

        return () => {
            log.event('SOCKET', 'cleanup disconnect', { meetingId });
            socket.disconnect();
            socketRef.current = null;
            window.removeEventListener("beforeunload", handleTabClose);
        };
        // Callbacks intentionally omitted: parent passes fresh closures; reconnect only when meeting/auth changes.
    }, [meetingId, liveKey]);

    return socketRef;
};
