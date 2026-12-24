import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { UpstreamHttpError, isCapacityError, isRetryableNetworkError, withNetworkRetry, type RetryOptions, type RetryStatus } from '@utils/NetworkUtils.js';
import { Logger } from '@utils/Logger.js';

vi.mock('@utils/Logger.js', () => ({
    Logger: {
        warn: vi.fn(),
        error: vi.fn(),
        info: vi.fn(),
    },
}));

describe('isRetryableNetworkError', () => {
    it('returns true for top-level ECONNRESET', () => {
        expect(isRetryableNetworkError({ code: 'ECONNRESET' })).toBe(true);
    });

    it('returns true for fetch failed with retryable cause', () => {
        const error = Object.assign(new TypeError('fetch failed'), {
            cause: { code: 'ECONNREFUSED' },
        });
        expect(isRetryableNetworkError(error)).toBe(true);
    });

    it('returns true for fetch failed without cause', () => {
        expect(isRetryableNetworkError(new TypeError('fetch failed'))).toBe(true);
    });

    it('returns false for fetch failed with non-retryable cause', () => {
        const error = Object.assign(new TypeError('fetch failed'), {
            cause: { code: 'ERR_INVALID_ARG_VALUE' },
        });
        expect(isRetryableNetworkError(error)).toBe(false);
    });

    it('returns true for UND_ERR_CONNECT_TIMEOUT on cause', () => {
        const error = Object.assign(new TypeError('fetch failed'), {
            cause: { code: 'UND_ERR_CONNECT_TIMEOUT' },
        });
        expect(isRetryableNetworkError(error)).toBe(true);
    });
});

describe('isCapacityError', () => {
    // Only a rate limit means "we lost a race" — the status callers degrade on.
    // A 503 is retried, but a provider that is down must not be mistaken for a
    // busy one and quietly degraded around.
    it.each([
        { status: 429, capacity: true },
        { status: 503, capacity: false },
        { status: 500, capacity: false },
    ])('status $status is a capacity error: $capacity', ({ status, capacity }) => {
        expect(isCapacityError(new UpstreamHttpError(status, 'Provider API Error'))).toBe(capacity);
    });

    it('is false for a plain network error', () => {
        expect(isCapacityError(new TypeError('fetch failed'))).toBe(false);
    });
});

describe('withNetworkRetry', () => {
    /** Generous per attempt, so only the budget decides when the waiting stops. */
    const policy = { budgetMs: 45_000, attemptTimeoutMs: 30_000 };
    const options = (extra: Partial<RetryOptions> = {}): RetryOptions => ({ context: 'TestContext', policy, ...extra });
    const refused = (status: number) => new UpstreamHttpError(status, `Provider API Error: ${status}`);

    /** Runs a call to completion, stepping fake time over every wait. */
    async function settle<T>(promise: Promise<T>): Promise<{ value?: T; error?: unknown }> {
        const settled = promise.then((value) => ({ value }), (error: unknown) => ({ error }));
        await vi.runAllTimersAsync();
        return settled;
    }

    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.clearAllMocks();
    });

    it('retries fetch failed with ECONNREFUSED cause then succeeds', async () => {
        const fn = vi.fn()
            .mockRejectedValueOnce(Object.assign(new TypeError('fetch failed'), {
                cause: { code: 'ECONNREFUSED' },
            }))
            .mockResolvedValueOnce('ok');

        const { value } = await settle(withNetworkRetry(fn, options()));

        expect(value).toBe('ok');
        expect(fn).toHaveBeenCalledTimes(2);
        expect(Logger.warn).toHaveBeenCalledWith(
            'TestContext',
            expect.stringContaining('fetch failed (cause: ECONNREFUSED)'),
        );
    });

    it('does not retry fetch failed with non-retryable cause', async () => {
        const error = Object.assign(new TypeError('fetch failed'), {
            cause: { code: 'ERR_INVALID_ARG_VALUE' },
        });
        const fn = vi.fn().mockRejectedValue(error);

        await expect(withNetworkRetry(fn, options())).rejects.toBe(error);
        expect(fn).toHaveBeenCalledTimes(1);
        expect(Logger.warn).not.toHaveBeenCalled();
    });

    it('still retries top-level ECONNRESET', async () => {
        const fn = vi.fn()
            .mockRejectedValueOnce({ code: 'ECONNRESET', message: 'read ECONNRESET' })
            .mockResolvedValueOnce('ok');

        const { value } = await settle(withNetworkRetry(fn, options()));

        expect(value).toBe('ok');
        expect(fn).toHaveBeenCalledTimes(2);
    });

    // A non-OK response only gets a second chance when the status says the
    // upstream was busy rather than unwilling.
    it.each([
        { status: 429, retried: true, label: 'rate limited' },
        { status: 503, retried: true, label: 'temporarily unavailable' },
        { status: 500, retried: false, label: 'server error' },
        { status: 401, retried: false, label: 'unauthorized' },
    ])('$status ($label) retried: $retried', async ({ status, retried }) => {
        const error = refused(status);
        const fn = vi.fn()
            .mockRejectedValueOnce(error)
            .mockResolvedValueOnce('ok');

        const { value, error: thrown } = await settle(withNetworkRetry(fn, options()));

        expect(retried ? value : thrown).toBe(retried ? 'ok' : error);
        expect(fn).toHaveBeenCalledTimes(retried ? 2 : 1);
    });

    it('stops once the budget is spent, however many attempts that took', async () => {
        const error = refused(429);
        const fn = vi.fn().mockRejectedValue(error);
        const startedAt = Date.now();

        const { error: thrown } = await settle(withNetworkRetry(fn, options()));

        expect(thrown).toBe(error);
        // Each wait doubles from ~1 s up to 16 s, so 45 s holds four to six of them.
        expect(fn.mock.calls.length).toBeGreaterThanOrEqual(4);
        expect(Date.now() - startedAt).toBeLessThan(policy.budgetMs);
        expect(Logger.warn).toHaveBeenLastCalledWith('TestContext', expect.stringContaining('Giving up'));
    });

    it('waits out a Retry-After, up to its own cap', async () => {
        const fn = vi.fn()
            .mockRejectedValueOnce(new UpstreamHttpError(429, 'busy', 60_000))
            .mockResolvedValueOnce('ok');
        const startedAt = Date.now();

        await settle(withNetworkRetry(fn, options()));

        expect(Date.now() - startedAt).toBe(16_000);
    });

    it('abandons an attempt that outlasts its timeout, and tries again', async () => {
        const fn = vi.fn()
            .mockImplementationOnce((signal: AbortSignal) => new Promise((_, reject) => {
                signal.addEventListener('abort', () => reject(signal.reason));
            }))
            .mockResolvedValueOnce('ok');

        const { value } = await settle(withNetworkRetry(fn, options()));

        expect(value).toBe('ok');
        expect(fn).toHaveBeenCalledTimes(2);
    });

    it.each<{ name: string; failure: unknown; reason: 'busy' | 'error' }>([
        { name: 'a rate limit', failure: new UpstreamHttpError(429, 'busy'), reason: 'busy' },
        { name: 'an unavailable provider', failure: new UpstreamHttpError(503, 'down'), reason: 'busy' },
        { name: 'a dropped connection', failure: { code: 'ECONNRESET' }, reason: 'error' },
    ])('tells the caller about $name, and then about the recovery', async ({ failure, reason }) => {
        const statuses: RetryStatus[] = [];
        const fn = vi.fn().mockRejectedValueOnce(failure).mockResolvedValueOnce('ok');

        await settle(withNetworkRetry(fn, options({ onStatus: (status) => statuses.push(status) })));

        expect(statuses).toEqual([
            { state: 'retrying', reason, retryInMs: expect.any(Number) },
            { state: 'recovered' },
        ]);
    });

    it.each<{ name: string; last: UpstreamHttpError }>([
        { name: 'the budget runs out', last: refused(429) },
        { name: 'a retry meets an error not worth another', last: refused(400) },
    ])('tells the caller it gave up when $name', async ({ last }) => {
        const statuses: RetryStatus[] = [];
        const fn = vi.fn().mockRejectedValueOnce(refused(429)).mockRejectedValue(last);

        const { error } = await settle(withNetworkRetry(fn, options({ onStatus: (status) => statuses.push(status) })));

        expect(error).toBe(last);
        expect(statuses.filter(({ state }) => state === 'failed')).toHaveLength(1);
        expect(statuses.at(-1)).toEqual({ state: 'failed' });
    });

    it('says nothing when the first attempt works', async () => {
        const onStatus = vi.fn();

        await settle(withNetworkRetry(async () => 'ok', options({ onStatus })));

        expect(onStatus).not.toHaveBeenCalled();
    });
});
