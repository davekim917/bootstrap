import { afterEach, describe, expect, mock, test } from 'bun:test';

import * as realCore from './block-destructive-core';

const CORE = './block-destructive-core';
const HOUR = 60 * 60 * 1000;
/** The real exports, taken before any case replaces the module, so each case can put them back. */
const REAL = { ...realCore };

async function gate(named?: { seconds: number; startedAtMs: number }, stagingMs = 0) {
    const staged: Record<string, unknown>[] = [];
    const waited: number[] = [];
    mock.module(CORE, () => ({
        ...REAL,
        writeGateRequest: (...args: Parameters<typeof REAL.writeGateRequest>): string => {
            staged.push(JSON.parse((REAL.gateRequestContent as (...a: unknown[]) => string)('gate-1', ...args)));
            const until = Date.now() + stagingMs;
            while (Date.now() < until) {
                // Staging that takes time, as a locked outbound.db does.
            }
            return 'gate-1';
        },
        pollDeliveredSteps: function* (_requestId: string, deadline: number): Generator<number, 'approved', void> {
            waited.push(deadline);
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
        const before = Date.now();
        const { decision, staged, waited } = await gate();
        expect([decision, 'waitMs' in staged[0], waited]).toEqual(['approved', false, [staged[0].deadlineAt]]);
        expect(waited[0] - before).toBeGreaterThanOrEqual(HOUR);
        expect(waited[0] - before).toBeLessThan(HOUR + 1_000);
    });

    test('staging that takes time is spent from the wait, not added to it', async () => {
        const { staged, waited } = await gate({ seconds: 60 * 60, startedAtMs: Date.now() }, 150);
        expect(waited).toEqual([staged[0].deadlineAt]);
    });

    test.each([
        ['an hour, just started', 60 * 60, 0, HOUR],
        ['half an hour, just started', 30 * 60, 0, 30 * 60_000],
        ['an hour, 45 minutes of it spent on an earlier gate', 60 * 60, 45 * 60_000, 15 * 60_000],
        ['a day, capped at an hour', 24 * 60 * 60, 0, HOUR],
    ])('named %s: files and waits only the time left', async (_what, seconds, startedAgoMs, most) => {
        const { decision, staged, waited } = await gate({ seconds, startedAtMs: Date.now() - startedAgoMs });
        const filed = staged[0].waitMs as number;
        expect(decision).toBe('approved');
        expect(filed).toBeLessThanOrEqual(most);
        expect(filed).toBeGreaterThan(most - 5_000);
        expect(waited).toEqual([staged[0].deadlineAt]);
    });

    test('named from the process clock the Claude adapter uses, it files a whole number of milliseconds', async () => {
        expect(Number.isInteger(performance.timeOrigin)).toBe(false);
        const { staged, waited } = await gate({ seconds: 60 * 60, startedAtMs: performance.timeOrigin });
        expect(Number.isSafeInteger(staged[0].waitMs)).toBe(true);
        expect(waited).toEqual([staged[0].deadlineAt]);
    });

    test('named, with under a minute left: posts no card and answers timeout', async () => {
        const { decision, staged, waited } = await gate({ seconds: 60 * 60, startedAtMs: Date.now() - (HOUR - 30_000) });
        expect([decision, staged, waited]).toEqual(['timeout', [], []]);
    });

    test('a case leaves the real core behind it, with no wait named', async () => {
        const core = await import(CORE);
        expect(core.writeGateRequest).toBe(REAL.writeGateRequest);
        const { decision, staged } = await gate();
        expect([decision, 'waitMs' in staged[0]]).toEqual(['approved', false]);
    });
});

describe('one deadline, filed with the request and kept by the waiter', () => {
    afterEach(() => {
        REAL.nameGateWait(0, 0);
        mock.module(CORE, () => REAL);
    });

    test('the request files the instant its wait ends, and the wait ends then', async () => {
        const before = Date.now();
        const { staged, waited } = await gate({ seconds: 60 * 60, startedAtMs: before });
        const deadlineAt = staged[0].deadlineAt as number;
        expect(deadlineAt).toBeGreaterThanOrEqual(before + (staged[0].waitMs as number));
        expect(deadlineAt).toBeLessThanOrEqual(Date.now() + (staged[0].waitMs as number));
        expect(waited).toEqual([deadlineAt]);
    });

    test.each([
        ['an approval read before the deadline releases the command', 0, 'approved'],
        ['an approval whose read finishes after the deadline is a timeout', 120, 'timeout'],
    ])('%s', async (_what, readMs, expected) => {
        const sqlite = await import('bun:sqlite');
        const receipt = REAL.gateReceiptOf('{"requestId":"gate-late"}');
        mock.module('bun:sqlite', () => ({
            Database: class {
                exec(): void {}
                prepare() {
                    return {
                        get: () => {
                            const until = Date.now() + readMs;
                            while (Date.now() < until) {
                                // The read itself outlasts the deadline, as a locked inbound.db can.
                            }
                            return { status: 'delivered', gate_receipt: receipt };
                        },
                    };
                }
                close(): void {}
            },
        }));
        try {
            expect(REAL.driveGate(REAL.pollDeliveredSteps('gate-late', Date.now() + 60, receipt))).toBe(expected);
        } finally {
            mock.module('bun:sqlite', () => sqlite);
        }
    });
});

describe('a gate that joins a peer’s card waits only as long as that card stays open', () => {
    afterEach(() => {
        REAL.nameGateWait(0, 0);
        mock.module(CORE, () => REAL);
    });

    const askedAt = Date.now() - 10 * 60 * 1000;
    test.each([
        ['a peer that filed no deadline and no wait: the hour its card is kept', {}, askedAt + HOUR],
        ['a peer that filed its deadline: that instant', { deadlineAt: askedAt + 20 * 60 * 1000 }, askedAt + 20 * 60 * 1000],
    ])('%s', async (_what, filed, expected) => {
        const peerId = `gate-${askedAt}-abc`;
        const command = 'rm -rf build';
        const own = JSON.parse(REAL.gateRequestContent(peerId, 'Destructive command', 'Destructive command', command, 'request_destructive_gate', {}, 'call-1')) as Record<string, unknown>;
        const stored = JSON.stringify({ ...own, ...filed });
        const sqlite = await import('bun:sqlite');
        mock.module('bun:sqlite', () => ({
            Database: class {
                exec(): void {}
                prepare() {
                    return { get: () => ({ content: stored }) };
                }
                close(): void {}
            },
        }));
        const waited: number[] = [];
        mock.module(CORE, () => ({
            ...REAL,
            claimGateRequest: () => ({ owner: false, requestId: peerId }),
            gateRequestAlreadyDecided: () => false,
            pollDeliveredSteps: function* (_id: string, deadline: number): Generator<number, 'approved', void> {
                waited.push(deadline);
                return 'approved';
            },
        }));
        try {
            const core = await import(CORE);
            core.runGateRequest(command, 'Destructive command', { action: 'request_destructive_gate', toolUseId: 'call-1' });
        } finally {
            mock.module('bun:sqlite', () => sqlite);
        }
        expect(waited).toEqual([expected]);
    });

    test('a claimed row whose stored request names another id is not joined', async () => {
        const peerId = `gate-${askedAt}-abc`;
        const command = 'rm -rf build';
        const stored = REAL.gateRequestContent(`gate-${askedAt}-other`, 'Destructive command', 'Destructive command', command, 'request_destructive_gate', {}, 'call-1');
        const sqlite = await import('bun:sqlite');
        mock.module('bun:sqlite', () => ({
            Database: class {
                exec(): void {}
                prepare() {
                    return { get: () => ({ content: stored }) };
                }
                close(): void {}
            },
        }));
        const polled: string[] = [];
        mock.module(CORE, () => ({
            ...REAL,
            claimGateRequest: () => ({ owner: false, requestId: peerId }),
            gateRequestAlreadyDecided: () => false,
            writeGateRequest: (): string => 'gate-own-1',
            publishGateClaim: (): void => {},
            pollDeliveredSteps: function* (id: string): Generator<number, 'approved', void> {
                polled.push(id);
                return 'approved';
            },
        }));
        try {
            const core = await import(CORE);
            core.runGateRequest(command, 'Destructive command', { action: 'request_destructive_gate', toolUseId: 'call-1' });
        } finally {
            mock.module('bun:sqlite', () => sqlite);
        }
        expect(polled).toEqual(['gate-own-1']);
    });
});
