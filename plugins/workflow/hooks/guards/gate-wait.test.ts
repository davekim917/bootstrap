import { afterEach, describe, expect, mock, test } from 'bun:test';

const CORE = './block-destructive-core';
const HOUR = 60 * 60 * 1000;

async function gate(named?: { seconds: number; startedAgoMs: number }) {
    const real = await import(CORE);
    const staged: Record<string, unknown>[] = [];
    const waited: number[] = [];
    mock.module(CORE, () => ({
        ...real,
        writeGateRequest: (...args: Parameters<typeof real.writeGateRequest>): string => {
            staged.push(JSON.parse(real.gateRequestContent('gate-1', ...args)));
            return 'gate-1';
        },
        pollDeliveredTable: (_requestId: string, timeoutMs: number): 'approved' => {
            waited.push(timeoutMs);
            return 'approved';
        },
    }));
    const core = await import(CORE);
    if (named) core.nameGateWait(named.seconds, Date.now() - named.startedAgoMs);
    const decision = core.runGateRequest('rm -rf build', 'Destructive command', { action: 'request_destructive_gate' });
    return { decision, staged, waited };
}

// One module instance serves the whole file, and a named wait cannot be unnamed, so the unnamed case runs first.
describe('the wait a gate files and holds', () => {
    afterEach(() => {
        mock.restore();
    });

    test('an adapter that names no wait files none and waits the hour', async () => {
        const { decision, staged, waited } = await gate();
        expect([decision, 'waitMs' in staged[0], waited]).toEqual(['approved', false, [HOUR]]);
    });

    test.each([
        ['four hours, just started', 4 * 60 * 60, 0, 4 * HOUR],
        ['four hours, three of them spent on an earlier gate', 4 * 60 * 60, 3 * HOUR, HOUR],
        ['a day, capped at four hours', 24 * 60 * 60, 0, 4 * HOUR],
    ])('named %s: files and waits only the time left', async (_what, seconds, startedAgoMs, most) => {
        const { decision, staged, waited } = await gate({ seconds, startedAgoMs });
        const filed = staged[0].waitMs as number;
        expect(decision).toBe('approved');
        expect(filed).toBeLessThanOrEqual(most);
        expect(filed).toBeGreaterThan(most - 5_000);
        expect(waited).toEqual([filed]);
    });

    test('named, with under a minute left: posts no card and answers timeout', async () => {
        const { decision, staged, waited } = await gate({ seconds: 4 * 60 * 60, startedAgoMs: 4 * HOUR - 30_000 });
        expect([decision, staged, waited]).toEqual(['timeout', [], []]);
    });
});
