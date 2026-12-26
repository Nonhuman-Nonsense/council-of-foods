import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { AudioSystem } from '@root/src/logic/AudioSystem.js';
import { Logger } from '@root/src/utils/Logger.js';
import { MockFactory } from './factories/MockFactory.ts';

vi.mock('music-metadata', () => ({
    parseBuffer: vi.fn().mockResolvedValue({
        format: { duration: 1 }
    })
}));

vi.mock('@root/src/utils/Logger.js', () => ({
    Logger: {
        warn: vi.fn(),
        error: vi.fn(),
        info: vi.fn(),
        reportAndCrashClient: vi.fn()
    }
}));

const mockFetch = vi.fn();
global.fetch = mockFetch;

/** What Inworld's TTS endpoint answers: audio, with no word timings. */
const inworldReply = () => ({
    ok: true,
    json: async () => ({ audioContent: Buffer.from('audio').toString('base64') }),
    text: async () => '',
});

describe('AudioSystem', () => {
    let audioSystem;
    let mockBroadcaster;
    let mockServices;

    const meeting = () => MockFactory.createStoredMeeting({ _id: 123 });
    const serverOptions = (overrides = {}) => MockFactory.createServerOptions(overrides);

    beforeEach(() => {
        vi.clearAllMocks();

        mockBroadcaster = {
            broadcastAudioUpdate: vi.fn(),
            broadcastError: vi.fn()
        };

        process.env.INWORLD_API_KEY = 'mock-api-key';
        mockFetch.mockReset();
        mockFetch.mockResolvedValue(inworldReply());

        mockServices = {
            audioCollection: {
                findOne: vi.fn(),
                updateOne: vi.fn()
            },
            meetingsCollection: {
                updateOne: vi.fn()
            },
        };

        audioSystem = new AudioSystem(mockBroadcaster, mockServices);
    });

    it('should generate audio and broadcast update', async () => {
        const message = { id: 'msg1', text: 'Hello', sentences: ['Hello'] };
        const speaker = { id: 'char1', voice: 'Dennis', voiceProvider: 'inworld' };
        const environment = 'production';

        await audioSystem.generateAudio(
            message,
            speaker,
            'en',
            serverOptions({ defaultAudioSpeed: 1 }),
            meeting(),
            environment
        );

        expect(mockFetch).toHaveBeenCalledTimes(1);
        expect(mockBroadcaster.broadcastAudioUpdate).toHaveBeenCalledWith(expect.objectContaining({
            id: 'msg1',
            sentences: [
                expect.objectContaining({
                    text: 'Hello',
                    start: 0,
                    end: 1
                })
            ]
        }));
    });

    it('should skip audio generation if configured', async () => {
        const message = { id: 'msg1', text: 'Hello' };
        const speaker = { id: 'char1', voice: 'Dennis', voiceProvider: 'inworld' };

        await audioSystem.generateAudio(
            message,
            speaker,
            'en',
            serverOptions({ skipAudio: true }),
            meeting(),
            'production'
        );

        expect(mockFetch).not.toHaveBeenCalled();
        expect(mockBroadcaster.broadcastAudioUpdate).not.toHaveBeenCalled();
    });

    it('should broadcast skipped type if message is skipped', async () => {
        const message = { id: 'msg1', type: 'skipped', text: '' };

        await audioSystem.generateAudio(message, {}, 'en', serverOptions(), meeting(), 'production');

        expect(mockBroadcaster.broadcastAudioUpdate).toHaveBeenCalledWith({
            id: 'msg1',
            type: 'skipped'
        });
    });

    it('should retry on specific network errors (terminated)', async () => {
        const message = { id: 'msgRetry', text: 'Retry me', sentences: ['Retry me'] };
        const speaker = { id: 'char1', voice: 'Dennis', voiceProvider: 'inworld' };

        mockFetch.mockRejectedValueOnce(new Error('terminated'));

        await audioSystem.generateAudio(
            message,
            speaker,
            'en',
            serverOptions({ defaultAudioSpeed: 1 }),
            meeting(),
            'production'
        );

        expect(mockFetch).toHaveBeenCalledTimes(2);
        expect(mockBroadcaster.broadcastAudioUpdate).toHaveBeenCalledWith(expect.objectContaining({
            id: 'msgRetry'
        }));
    });

    it('should suppress stale side effects after cancelPendingWork', async () => {
        const message = { id: 'msg-stale', text: 'Hello later', sentences: ['Hello later'] };
        const speaker = { id: 'char1', voice: 'Dennis', voiceProvider: 'inworld' };

        let resolveFetch;
        mockFetch.mockImplementation(
            () =>
                new Promise((resolve) => {
                    resolveFetch = resolve;
                })
        );

        const generationPromise = audioSystem.generateAudio(
            message,
            speaker,
            'en',
            serverOptions({ defaultAudioSpeed: 1 }),
            meeting(),
            'production'
        );

        await vi.waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(1));
        audioSystem.cancelPendingWork();
        resolveFetch(inworldReply());

        await generationPromise;

        expect(mockBroadcaster.broadcastAudioUpdate).not.toHaveBeenCalled();
        expect(mockServices.audioCollection.updateOne).not.toHaveBeenCalled();
        expect(mockServices.meetingsCollection.updateOne).not.toHaveBeenCalled();
    });

    it('should suppress skipped broadcasts for stale generations', async () => {
        audioSystem.cancelPendingWork();

        await audioSystem.generateAudio(
            { id: 'msg-skipped', type: 'skipped', text: '' },
            {},
            'en',
            serverOptions(),
            meeting(),
            'production',
            false,
            0
        );

        expect(mockBroadcaster.broadcastAudioUpdate).not.toHaveBeenCalled();
    });

    describe('compressing stored clips', () => {
        const speech = readFileSync(new URL('./fixtures/test-chunk-1.ogg', import.meta.url));
        const message = { id: 'msg1', text: 'Hello', sentences: ['Hello'] };
        const speaker = { id: 'char1', voice: 'Dennis', voiceProvider: 'inworld' };
        let stored;

        const generate = (audio, voiceLoudness = null) => {
            mockFetch.mockResolvedValue({
                ok: true,
                json: async () => ({ audioContent: audio.toString('base64') }),
                text: async () => '',
            });
            return audioSystem.generateAudio(message, speaker, 'en', serverOptions({ voiceLoudness }), meeting(), 'production');
        };

        beforeEach(() => {
            stored = [];
            mockServices.audioCollection.updateOne.mockImplementation(async (_filter, { $set }) => {
                stored.push($set.audio);
            });
        });

        it('sends and stores the clip as it came, and swaps in a smaller one afterwards', async () => {
            await generate(speech);

            expect(mockBroadcaster.broadcastAudioUpdate.mock.calls[0][0].audio.equals(speech)).toBe(true);
            expect(stored).toHaveLength(1);
            expect(stored[0].equals(speech)).toBe(true);

            await vi.waitFor(() => expect(stored).toHaveLength(2), { timeout: 5000 });
            expect(stored[1].length).toBeLessThan(speech.length * 0.6);
        });

        it('sends and stores a clip whose volume was adjusted small at once', async () => {
            await generate(speech, { targetLufs: -18, skipBelowDb: 1.5, truePeakDb: -1.5 });

            expect(mockBroadcaster.broadcastAudioUpdate.mock.calls[0][0].audio.length).toBeLessThan(speech.length * 0.6);
            expect(stored).toHaveLength(1);
        });

        it('keeps the stored clip when it cannot be compressed', async () => {
            await generate(Buffer.from('OggS, but damaged'));

            await vi.waitFor(() => expect(Logger.warn).toHaveBeenCalledWith(
                'AudioSystem', expect.stringContaining('Could not compress'), expect.anything(),
            ), { timeout: 5000 });
            expect(stored).toHaveLength(1);
        });
    });
});
