import { afterEach, describe, expect, mock, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import * as realCore from './block-destructive-core';

const CORE = './block-destructive-core';
const HOUR = 60 * 60 * 1000;
/** A directory that exists, as a command's working directory must for a deferred request to name it. */
const APP = realpathSync(mkdtempSync(join(tmpdir(), 'gate-app-')));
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
        ['deferred, unanswered at once: the card stays, the hook returns', 'deferred', APP, 'timeout', 'deferred', { cwd: APP, mode: 'deferred' }, 8_000],
        ['deferred, a grant answers at once', 'deferred', APP, 'approved', 'approved', { cwd: APP, mode: 'deferred' }, 8_000],
        ['deferred but naming no directory: held, since no grant could bind it', 'deferred', undefined, 'timeout', 'timeout', {}, HOUR],
        ['deferred, naming a directory that does not resolve: held', 'deferred', join(APP, 'gone'), 'timeout', 'timeout', { cwd: join(APP, 'gone') }, HOUR],
        ['held, naming a directory: a retry another hook was approved for', 'held', APP, 'approved', 'approved', { cwd: APP }, HOUR],
        ['deferred, but the host records no deferred approvals: held', 'deferred', APP, 'timeout', 'timeout', { cwd: APP }, HOUR, false],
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

describe("a Codex call's two guards name one wait and one mode", () => {
    const dirs: string[] = [];
    afterEach(() => {
        REAL.nameGateWait(0, 0);
        REAL.nameGateMode('held');
        mock.module(CORE, () => REAL);
        for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
    });
    function file(name: string, body: unknown): string {
        const dir = mkdtempSync(join(tmpdir(), 'codex-gate-'));
        dirs.push(dir);
        writeFileSync(join(dir, name), JSON.stringify(body));
        return join(dir, name);
    }
    const system = () =>
        file('hooks.json', { hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: 'bun /app/src/codex-hooks/cli.ts PreToolUse', timeout: 14460, onFailure: 'block' }] }] } });
    const guard = (args: string, timeout: number) =>
        file('workflow-hooks.json', { hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: `bash "${'$'}{PLUGIN_ROOT}/hooks/codex-guard.sh" PreToolUse${args}`, timeout, onFailure: 'block' }] }] } });
    const context = (deferredApprovals: boolean) => file('session.json', { gates: { deferredApprovals } });
    const NEW = () => guard(' --hook-timeout 14460 --defers', 14460);

    test.each([
        ['every codex-guard copy defers and the host records it', () => [NEW()], true, 4 * HOUR, 'deferred'],
        ['an older copy Codex may have loaded holds the hour', () => [NEW(), guard('', 3660)], true, HOUR, undefined],
        ['an older copy holds four hours but cannot defer', () => [NEW(), guard(' --hook-timeout 14460', 14460)], true, 4 * HOUR, undefined],
        ['the host does not record deferred approvals', () => [NEW()], false, 4 * HOUR, undefined],
    ] as Array<[string, () => string[], boolean, number, string | undefined]>)('%s', async (_what, peers, hostDefers, most, mode) => {
        const views = { systemHooksPath: system(), peerManifests: peers(), sessionContext: context(hostDefers) };
        const filed: Array<{ waitMs?: number; mode?: string }> = [];
        // NanoClaw's chain names no limit of its own; codex-guard passes what its wrapper left it.
        for (const ownLimitSeconds of [undefined, 14400]) {
            REAL.nameCodexGate(Date.now(), { ...views, ownLimitSeconds });
            const { staged } = await gate(undefined, { cwd: APP, answer: 'timeout', hostDefers });
            filed.push({ waitMs: staged[0].waitMs as number | undefined, mode: staged[0].mode as string | undefined });
        }
        expect(filed[0].mode).toBe(mode);
        expect(filed[1].mode).toBe(mode);
        for (const { waitMs } of filed) {
            expect(waitMs ?? HOUR).toBeLessThanOrEqual(most);
            expect(waitMs ?? HOUR).toBeGreaterThan(most - 5_000);
        }
    });
});

describe('a deferred request names its directory by what the kernel will run in', () => {
    test('repointing a symlink between the approval and the retry changes what the retry files', async () => {
        const root = realpathSync(mkdtempSync(join(tmpdir(), 'gate-dir-')));
        try {
            mkdirSync(join(root, 'a'));
            mkdirSync(join(root, 'b'));
            symlinkSync(join(root, 'a'), join(root, 'app'));
            const approved = await gate(undefined, { mode: 'deferred', cwd: join(root, 'app'), answer: 'timeout' });
            rmSync(join(root, 'app'));
            symlinkSync(join(root, 'b'), join(root, 'app'));
            const retry = await gate(undefined, { mode: 'deferred', cwd: join(root, 'app'), answer: 'timeout' });
            expect(approved.staged[0].cwd).toBe(retry.staged[0].cwd);
            expect((approved.staged[0].dir as { path: string }).path).toBe(join(root, 'a'));
            expect((retry.staged[0].dir as { path: string }).path).toBe(join(root, 'b'));
            expect((approved.staged[0].dir as { ino: string }).ino).not.toBe((retry.staged[0].dir as { ino: string }).ino);
        } finally {
            REAL.nameGateMode('held');
            mock.module(CORE, () => REAL);
            rmSync(root, { recursive: true, force: true });
        }
    });

    test('a directory replaced at the same path is another directory', () => {
        const root = realpathSync(mkdtempSync(join(tmpdir(), 'gate-dir-')));
        try {
            mkdirSync(join(root, 'app'));
            const before = REAL.gateDirIdentity(join(root, 'app'));
            rmSync(join(root, 'app'), { recursive: true });
            writeFileSync(join(root, 'filler'), '');
            mkdirSync(join(root, 'app'));
            const after = REAL.gateDirIdentity(join(root, 'app'));
            expect(before?.path).toBe(after?.path);
            expect(before?.ino === after?.ino && before?.dev === after?.dev).toBe(false);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });
});

describe('the codex-guard copies both Codex guards judge', () => {
    test('include every copy Codex installed into its home, at any version', () => {
        const home = mkdtempSync(join(tmpdir(), 'codex-home-'));
        try {
            for (const version of ['2.71.0', '2.73.0']) {
                const hooks = join(home, 'plugins', 'cache', 'davekim917-bootstrap', 'bootstrap-workflow-agents', version, 'hooks');
                mkdirSync(hooks, { recursive: true });
                writeFileSync(join(hooks, 'workflow-hooks.json'), '{}');
            }
            mkdirSync(join(home, 'plugins', 'cache', 'other', 'hooks-not-here'), { recursive: true });
            expect(REAL.codexGuardManifests(home).filter((file) => file.startsWith(home)).sort()).toEqual([
                join(home, 'plugins/cache/davekim917-bootstrap/bootstrap-workflow-agents/2.71.0/hooks/workflow-hooks.json'),
                join(home, 'plugins/cache/davekim917-bootstrap/bootstrap-workflow-agents/2.73.0/hooks/workflow-hooks.json'),
            ]);
        } finally {
            rmSync(home, { recursive: true, force: true });
        }
    });
});
