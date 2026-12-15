import { afterEach, describe, expect, mock, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import * as realCore from './block-destructive-core';

const CORE = './block-destructive-core';
const HOUR = 60 * 60 * 1000;
/** The real exports, taken before any case replaces the module, so each case can put them back. */
const REAL = { ...realCore };

async function gate(named?: { seconds: number; startedAtMs: number }, opts: { mode?: 'held' | 'deferred'; cwd?: string; answer?: 'approved' | 'timeout'; hostDefers?: boolean } = {}) {
    const staged: Record<string, unknown>[] = [];
    const waited: number[] = [];
    mock.module(CORE, () => ({
        ...REAL,
        hostRecordsDeferredApprovals: () => opts.hostDefers ?? true,
        writeGateRequest: (...args: Parameters<typeof REAL.writeGateRequest>): string => {
            staged.push(JSON.parse((REAL.gateRequestContent as (...a: unknown[]) => string)('gate-1', ...args)));
            return 'gate-1';
        },
        pollDeliveredTable: (_requestId: string, timeoutMs: number): 'approved' | 'timeout' => {
            waited.push(timeoutMs);
            return opts.answer ?? 'approved';
        },
    }));
    const core = await import(CORE);
    if (named) core.nameGateWait(named.seconds, named.startedAtMs);
    if (opts.mode) core.nameGateMode(opts.mode);
    const decision = core.runGateRequest('rm -rf build', 'Destructive command', { action: 'request_destructive_gate', cwd: opts.cwd });
    return { decision, staged, waited };
}

describe('the wait a gate files and holds', () => {
    afterEach(() => {
        REAL.nameGateWait(0, 0);
        REAL.nameGateMode('held');
        mock.module(CORE, () => REAL);
    });

    test.each([
        ['deferred, unanswered at once: the card stays, the hook returns', 'deferred', '/w/app', 'timeout', 'deferred', { cwd: '/w/app', mode: 'deferred' }, 8_000],
        ['deferred, a grant answers at once', 'deferred', '/w/app', 'approved', 'approved', { cwd: '/w/app', mode: 'deferred' }, 8_000],
        ['deferred but naming no directory: held, since no grant could bind it', 'deferred', undefined, 'timeout', 'timeout', {}, HOUR],
        ['held, naming a directory: a retry another hook was approved for', 'held', '/w/app', 'approved', 'approved', { cwd: '/w/app' }, HOUR],
        ['deferred, but the host records no deferred approvals: held', 'deferred', '/w/app', 'timeout', 'timeout', { cwd: '/w/app' }, HOUR, false],
    ] as const)('%s', async (_what, mode, cwd, answer, decision, filed, waitedMs, hostDefers = true) => {
        const result = await gate(undefined, { mode, cwd, answer, hostDefers });
        expect(result.decision).toBe(decision);
        expect({ cwd: result.staged[0].cwd, mode: result.staged[0].mode }).toEqual({ cwd: undefined, mode: undefined, ...filed });
        expect(result.waited).toEqual([waitedMs]);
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

describe("a Codex gate's wait comes from the registrations that kill it", () => {
    const dirs: string[] = [];
    afterEach(() => {
        REAL.nameGateWait(0, 0);
        for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
    });
    function systemHooks(handler: Record<string, unknown> | null): string {
        const dir = mkdtempSync(join(tmpdir(), 'codex-system-hooks-'));
        dirs.push(dir);
        const file = join(dir, 'hooks.json');
        const command = '/usr/local/bin/bun --config=/etc/codex/hook-bunfig.toml /app/src/codex-hooks/cli.ts PreToolUse';
        if (handler) writeFileSync(file, JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: 'command', command, ...handler }] }] } }));
        return file;
    }

    test.each([
        ['an image whose chain blocks on timeout at four hours and a minute', { timeout: 14460, onFailure: 'block' }, 4 * HOUR],
        ['a chain that blocks, but before the four hours are up', { timeout: 7260, onFailure: 'block' }, HOUR],
        ['an image whose chain lets the tool run when it times out', { timeout: 3600 }, HOUR],
        ['a chain that blocks but names no timeout', { onFailure: 'block' }, HOUR],
        ['no system registration at all', null, HOUR],
    ] as Array<[string, Record<string, unknown> | null, number]>)('%s', (_what, handler, most) => {
        REAL.nameCodexGateWait(Date.now(), { systemHooksPath: systemHooks(handler) });
        const left = REAL.gateWaitLeftMs() ?? HOUR;
        expect(left).toBeLessThanOrEqual(most);
        expect(left).toBeGreaterThan(most - 5_000);
    });

    test.each([
        ['an installed plugin copy from before this release (the hour)', 3660, HOUR],
        ['an installed plugin copy that holds four hours', 14460, 4 * HOUR],
    ])('the peer hook Codex runs is %s', (_what, peerTimeout, most) => {
        const peer = join(mkdtempSync(join(tmpdir(), 'codex-peer-manifest-')), 'workflow-hooks.json');
        dirs.push(join(peer, '..'));
        writeFileSync(peer, JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: 'bash "${PLUGIN_ROOT}/hooks/codex-guard.sh" PreToolUse', timeout: peerTimeout }] }] } }));
        REAL.nameCodexGateWait(Date.now(), {
            systemHooksPath: systemHooks({ timeout: 14460, onFailure: 'block' }),
            peerManifests: [peer, join(peer, '..', 'absent.json')],
        });
        const left = REAL.gateWaitLeftMs() ?? HOUR;
        expect(left).toBeLessThanOrEqual(most);
        expect(left).toBeGreaterThan(most - 5_000);
    });

    test.each([
        ['its own manifest leaves it the four hours', 14400, 4 * HOUR],
        ['its own manifest leaves it less', 3600, HOUR],
    ])('this hook process: %s', (_what, ownLimitSeconds, most) => {
        REAL.nameCodexGateWait(Date.now(), { systemHooksPath: systemHooks({ timeout: 14460, onFailure: 'block' }), ownLimitSeconds });
        const left = REAL.gateWaitLeftMs() ?? HOUR;
        expect(left).toBeLessThanOrEqual(most);
        expect(left).toBeGreaterThan(most - 5_000);
    });

    test('a handler for another command does not stand in for the chain', () => {
        const dir = mkdtempSync(join(tmpdir(), 'codex-system-hooks-'));
        dirs.push(dir);
        const file = join(dir, 'hooks.json');
        writeFileSync(file, JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: 'bash other.sh', timeout: 14460, onFailure: 'block' }] }] } }));
        REAL.nameCodexGateWait(Date.now(), { systemHooksPath: file });
        expect(REAL.gateWaitLeftMs()).toBeUndefined();
    });
});
