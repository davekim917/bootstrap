import { afterEach, describe, expect, mock, test } from 'bun:test';

import * as realCore from './block-destructive-core';

const CORE = './block-destructive-core';
const HOUR = 60 * 60 * 1000;
/** The real exports, taken before any case replaces the module, so each case can put them back. */
const REAL = { ...realCore };

async function gate(named?: { seconds: number; startedAtMs: number }) {
    const staged: Record<string, unknown>[] = [];
    const waited: number[] = [];
    mock.module(CORE, () => ({
        ...REAL,
        writeGateRequest: (...args: Parameters<typeof REAL.writeGateRequest>): string => {
            staged.push(JSON.parse((REAL.gateRequestContent as (...a: unknown[]) => string)('gate-1', ...args)));
            return 'gate-1';
        },
        pollDeliveredTable: (_requestId: string, timeoutMs: number): 'approved' => {
            waited.push(timeoutMs);
            return 'approved';
        },
    }));
    const core = await import(CORE);
    if (named) core.nameGateWait(named.seconds, named.startedAtMs);
    const decision = core.runGateRequest('rm -rf build', 'Destructive command', { action: 'request_destructive_gate' });
    return { decision, staged, waited };
}

describe('the wait a gate files and holds', () => {
    afterEach(() => {
        REAL.nameGateWait(0, 0);
        mock.module(CORE, () => REAL);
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
        const { decision, staged, waited } = await gate({ seconds, startedAtMs: Date.now() - startedAgoMs });
        const filed = staged[0].waitMs as number;
        expect(decision).toBe('approved');
        expect(filed).toBeLessThanOrEqual(most);
        expect(filed).toBeGreaterThan(most - 5_000);
        expect(waited).toEqual([filed]);
    });

    test('named from the process clock the Claude adapter uses, it files a whole number of milliseconds', async () => {
        expect(Number.isInteger(performance.timeOrigin)).toBe(false);
        const { staged, waited } = await gate({ seconds: 4 * 60 * 60, startedAtMs: performance.timeOrigin });
        expect(Number.isSafeInteger(staged[0].waitMs)).toBe(true);
        expect(waited).toEqual([staged[0].waitMs as number]);
    });

    test('named, with under a minute left: posts no card and answers timeout', async () => {
        const { decision, staged, waited } = await gate({ seconds: 4 * 60 * 60, startedAtMs: Date.now() - (4 * HOUR - 30_000) });
        expect([decision, staged, waited]).toEqual(['timeout', [], []]);
    });

    test('a case leaves the real core behind it, with no wait named', async () => {
        const core = await import(CORE);
        expect(core.writeGateRequest).toBe(REAL.writeGateRequest);
        const { decision, staged } = await gate();
        expect([decision, 'waitMs' in staged[0]]).toEqual(['approved', false]);
    });
});

/** The real poll in its own process: another test file's module mock of the core can't reach it there. */
function pollInFreshProcess(timeoutMs: number, answerOnRead: number | null): { decision: string; reads: number } {
    const core = new URL('./block-destructive-core.ts', import.meta.url).pathname;
    const script = [
        `const { pollDeliveredTable } = await import(${JSON.stringify(core)});`,
        'let reads = 0;',
        `const read = () => (++reads === ${answerOnRead} ? { status: 'delivered', gate_receipt: 'receipt-1' } : undefined);`,
        `const decision = pollDeliveredTable('gate-1', ${timeoutMs}, 'receipt-1', undefined, read);`,
        'console.log(JSON.stringify({ decision, reads }));',
    ].join('\n');
    const proc = Bun.spawnSync(['bun', '-e', script], { env: { PATH: process.env.PATH ?? '' }, cwd: import.meta.dir });
    return JSON.parse(proc.stdout.toString().trim().split('\n').at(-1) ?? '{}');
}

describe('the hook’s wait for an answer', () => {
    test('an answer written during its last sleep is read before it gives up', () => {
        expect(pollInFreshProcess(300, 2)).toEqual({ decision: 'approved', reads: 2 });
    });

    test('with no answer by its deadline it times out', () => {
        expect(pollInFreshProcess(50, null).decision).toBe('timeout');
    });
});
