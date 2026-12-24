import { Logger } from "@utils/Logger.js";

const RETRY_DELAY_MS = 1000;

/**
 * The one status our providers document as "wait and try again": a rate or
 * concurrency limit. Every in-flight generation counts against one
 * account-wide pool, so a busy meeting can race itself into one.
 */
const RATE_LIMITED_STATUS = 429;

/**
 * Statuses worth another attempt. 429 is the documented one; 503 is ours, on
 * the grounds that "service unavailable" is never a fault in the request we
 * sent. Everything else — auth, bad request, and a generic 500 — fails again
 * on the next try, so it is surfaced immediately (Inworld's own retry guidance
 * returns every non-429 status straight to the caller).
 */
const RETRYABLE_HTTP_STATUSES = new Set([RATE_LIMITED_STATUS, 503]);

const HTTP_RETRY_BASE_MS = 1000;
const HTTP_RETRY_MAX_MS = 16_000;

/** Shared timeout for outbound HTTP calls to external APIs (Inworld, Mistral, ElevenLabs, …). */
export const OUTBOUND_HTTP_TIMEOUT_MS = 30_000;

const RETRYABLE_MESSAGES = new Set(["terminated"]);

const RETRYABLE_CODES = new Set([
    "UND_ERR_SOCKET",
    "UND_ERR_CONNECT_TIMEOUT",
    "ECONNRESET",
    "ETIMEDOUT",
    "ENOTFOUND",
    "ECONNREFUSED",
    "EAI_AGAIN",
    "EPIPE",
]);

/**
 * A non-OK response from an upstream API.
 *
 * Thrown from *inside* the function {@link withNetworkRetry} wraps, so the
 * status is part of the retry decision: a `response.ok` check placed after the
 * wrapper produces a failure the retry never sees, which is how a lost
 * capacity race used to become a hard error on the first attempt.
 */
export class UpstreamHttpError extends Error {
    constructor(
        readonly status: number,
        message: string,
        /** From a `Retry-After` header, when the upstream sent one. */
        readonly retryAfterMs?: number,
    ) {
        super(message);
        this.name = "UpstreamHttpError";
    }

    /** Transient (over capacity / temporarily unavailable) rather than a real refusal. */
    get retryable(): boolean {
        return RETRYABLE_HTTP_STATUSES.has(this.status);
    }
}

/**
 * Did this fail because we lost a race for the account's capacity?
 *
 * Deliberately narrower than {@link UpstreamHttpError.retryable}: callers
 * degrade on this (drop one piece of work and carry on), and degrading is only
 * right when the provider is *busy*. A 503 is retried like a rate limit but
 * answers false here — a provider that is actually down should surface as a
 * failure rather than quietly hollowing out everything that depends on it.
 */
export function isCapacityError(error: unknown): boolean {
    return error instanceof UpstreamHttpError && error.status === RATE_LIMITED_STATUS;
}

function parseRetryAfterMs(header: string | null | undefined): number | undefined {
    if (!header) return undefined;
    const seconds = Number(header);
    if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
    const date = Date.parse(header);
    return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

/**
 * Build an {@link UpstreamHttpError} from a non-OK response, consuming the body
 * for the message. `label` names the API being called ("Inworld TTS").
 */
export async function upstreamHttpError(response: Response, label: string): Promise<UpstreamHttpError> {
    const text = await response.text().catch(() => "");
    return new UpstreamHttpError(
        response.status,
        `${label} API Error: ${response.status} ${text}`,
        parseRetryAfterMs(response.headers?.get?.("retry-after")),
    );
}

type ErrorLike = {
    message?: string;
    code?: string | number;
    cause?: unknown;
};

function asErrorLike(error: unknown): ErrorLike | null {
    if (!error || typeof error !== "object") {
        return null;
    }
    return error as ErrorLike;
}

function isRetryableNode(node: ErrorLike): boolean {
    if (node.message && RETRYABLE_MESSAGES.has(node.message)) {
        return true;
    }
    if (node.code !== undefined && RETRYABLE_CODES.has(String(node.code))) {
        return true;
    }
    return false;
}

/** Walk error.cause up to two levels looking for transient network signals. */
export function isRetryableNetworkError(error: unknown): boolean {
    if (error instanceof UpstreamHttpError) {
        return error.retryable;
    }

    const nodes: ErrorLike[] = [];
    let current = asErrorLike(error);
    for (let depth = 0; depth < 3 && current; depth++) {
        nodes.push(current);
        current = asErrorLike(current.cause);
    }

    for (const node of nodes) {
        if (isRetryableNode(node)) {
            return true;
        }
    }

    for (const node of nodes) {
        if (node.message === "fetch failed") {
            // Unknown underlying failure — treat as transient.
            if (!node.cause) {
                return true;
            }
            // Wrapper with a cause that was not retryable above — not a network blip.
            return false;
        }
    }

    return false;
}

function formatNetworkErrorForLog(error: unknown): string {
    const err = asErrorLike(error);
    if (!err) {
        return String(error);
    }

    const summary = err.message || (err.code !== undefined ? String(err.code) : "unknown network error");
    const cause = asErrorLike(err.cause);
    if (!cause) {
        return summary;
    }

    const causeSummary = cause.code !== undefined
        ? String(cause.code)
        : cause.message || "unknown cause";
    return `${summary} (cause: ${causeSummary})`;
}

/**
 * How long to wait before the next attempt.
 *
 * Socket-level blips keep their flat second — they are usually gone by then.
 * A rate limit is the opposite: everything that lost the same capacity race is
 * waiting alongside us, so the wait grows and carries jitter, without which
 * they would all retry in lockstep and lose it again together.
 */
function retryDelayMs(error: unknown, attempt: number): number {
    if (!(error instanceof UpstreamHttpError)) return RETRY_DELAY_MS;
    const backoff = Math.min(HTTP_RETRY_MAX_MS, HTTP_RETRY_BASE_MS * 2 ** attempt);
    const jittered = backoff / 2 + Math.random() * (backoff / 2);
    // A `Retry-After` longer than our own cap is honoured only up to the cap:
    // waiting minutes on a turn the meeting has already moved past is worse
    // than one more attempt that may be refused.
    return Math.min(HTTP_RETRY_MAX_MS, Math.max(jittered, error.retryAfterMs ?? 0));
}

/**
 * How hard one kind of call tries before giving up, in time rather than in
 * attempts: the visitor feels the wait, and the same number of attempts lasts
 * seconds against a fast refusal and minutes against a provider that hangs.
 */
export interface RetryPolicy {
    /** No new attempt starts once this long has passed since the first began. */
    budgetMs: number;
    /** Each attempt is abandoned, and counts as a retryable timeout, after this long. */
    attemptTimeoutMs: number;
}

/**
 * The policy for each kind of outbound call. One place, so the waits can be
 * read side by side; a call that needs a new one names it here.
 */
export const RETRY_POLICIES = {
    /**
     * A council turn, interjection, summary or letter. The meeting waits on it
     * and the visitor is told why (see `generation_status`), so it is worth
     * waiting out a squeeze rather than ending the meeting.
     */
    chat: { budgetMs: 45_000, attemptTimeoutMs: OUTBOUND_HTTP_TIMEOUT_MS },
    /**
     * A voice. TTS shares the account-wide concurrency pool with every other
     * call, so a 429 is a race we lost: half a minute lets the generations
     * ahead of us finish and hand their slot over. A long message takes a
     * while to voice, so one attempt gets longer than other calls do.
     */
    tts: { budgetMs: 30_000, attemptTimeoutMs: 45_000 },
    /**
     * A short classification: who speaks next, who writes a letter, what a
     * reply is. Small and quick when the provider is well, and the next
     * speaker has a fallback, so a blip is retried and an outage is not
     * waited out.
     */
    classifier: { budgetMs: 10_000, attemptTimeoutMs: 10_000 },
    /**
     * Setting up a realtime session. A browser waits on it behind its own 15 s
     * timeout and runs its own reconnect loop, so only a blip is retried here.
     */
    realtime: { budgetMs: 5_000, attemptTimeoutMs: 12_000 },
} as const satisfies Record<string, RetryPolicy>;

/**
 * What a retrying call tells whoever is waiting on it. `busy` is a provider
 * over capacity or unavailable; `error` is anything else worth another try (a
 * dropped connection, a timeout, a server error the endpoint says to retry).
 */
export type RetryStatus =
    | { state: "retrying"; reason: "busy" | "error"; retryInMs: number }
    | { state: "recovered" }
    | { state: "failed" };

export interface RetryOptions {
    /** Names the call in logs, e.g. "Inworld TTS". */
    context: string;
    policy: RetryPolicy;
    /** Hears each retry before its wait, and how it ended: a success, or giving up. */
    onStatus?: (status: RetryStatus) => void;
}

function retryReason(error: unknown): "busy" | "error" {
    return error instanceof UpstreamHttpError && (error.status === RATE_LIMITED_STATUS || error.status === 503)
        ? "busy"
        : "error";
}

/** Tells the listener, without letting a broken listener end the call it is only watching. */
function notify(onStatus: RetryOptions["onStatus"], status: RetryStatus, context: string): void {
    try {
        onStatus?.(status);
    } catch (error: unknown) {
        Logger.warn(context, "Retry status listener failed", { error });
    }
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Runs one attempt under its own timeout.
 *
 * Timed with `setTimeout` rather than `AbortSignal.timeout` so fake timers in
 * tests drive it. A timeout surfaces as an `ETIMEDOUT` error, which
 * {@link isRetryableNetworkError} recognises.
 */
async function runAttempt<T>(
    fn: (signal: AbortSignal) => Promise<T>,
    { context, policy }: RetryOptions,
): Promise<T> {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
        timedOut = true;
        controller.abort(new Error(`${context} timed out after ${policy.attemptTimeoutMs}ms`));
    }, policy.attemptTimeoutMs);

    try {
        return await fn(controller.signal);
    } catch (error: unknown) {
        if (timedOut) {
            throw Object.assign(new Error(`${context} timed out after ${policy.attemptTimeoutMs}ms`), {
                code: "ETIMEDOUT",
                cause: error,
            });
        }
        throw error;
    } finally {
        clearTimeout(timer);
    }
}

/**
 * The one retry loop for outbound calls.
 *
 * Retries belong to the function that makes the HTTP request, and only there:
 * a caller that wraps an already-retrying call multiplies the attempts (four
 * of four was sixteen) and turns a short outage into a long one. So `fn` is the
 * request itself, and it must pass the signal it is given on to `fetch`, or
 * the attempt's timeout cannot reach it.
 *
 * `fn` should throw an {@link UpstreamHttpError} for a non-OK response, from
 * inside, so the status takes part in the decision. An error that is not
 * retryable, or that comes once the policy's budget is spent, is rethrown.
 */
export async function withNetworkRetry<T>(
    fn: (signal: AbortSignal) => Promise<T>,
    options: RetryOptions,
): Promise<T> {
    const { context, policy, onStatus } = options;
    const startedAt = Date.now();

    for (let attempt = 0; ; attempt++) {
        try {
            const result = await runAttempt(fn, options);
            if (attempt > 0) notify(onStatus, { state: "recovered" }, context);
            return result;
        } catch (error: unknown) {
            const giveUp = () => {
                if (attempt > 0) notify(onStatus, { state: "failed" }, context);
                return error;
            };
            if (!isRetryableNetworkError(error)) throw giveUp();

            const delay = retryDelayMs(error, attempt);
            const elapsed = Date.now() - startedAt;
            if (elapsed + delay >= policy.budgetMs) {
                Logger.warn(
                    context,
                    `Giving up after ${attempt + 1} attempt${attempt === 0 ? "" : "s"} in ${Math.round(elapsed / 1000)}s: ${formatNetworkErrorForLog(error)}`,
                );
                throw giveUp();
            }

            Logger.warn(
                context,
                `Retrying operation due to network error: ${formatNetworkErrorForLog(error)} (attempt ${attempt + 1}, retrying in ${Math.round(delay)}ms)`,
            );
            notify(onStatus, { state: "retrying", reason: retryReason(error), retryInMs: delay }, context);
            await sleep(delay);
        }
    }
}
