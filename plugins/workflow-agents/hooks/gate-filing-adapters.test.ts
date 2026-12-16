import { afterEach, describe, expect, mock, test } from 'bun:test';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { guardDeadlines } from './agy-supervisor';
import * as realCore from './guards/block-destructive-core';

// What each provider's adapter files for one gated command, named the way the adapter names it, from the registrations
// it ships with or reads. The host keeps a card open as long as the filed waitMs (the hour when none is filed) and
// for four hours for a deferred request, so this is the provider half of "every card stays open four hours".
const CORE = './guards/block-destructive-core';
const REAL = { ...realCore };
const HOUR = 60 * 60 * 1000;
const APP = realpathSync(mkdtempSync(join(tmpdir(), 'gate-adapter-app-')));
const dirs: string[] = [APP];

function json(name: string, body: unknown): string {
    const dir = mkdtempSync(join(tmpdir(), 'gate-adapter-'));
    dirs.push(dir);
    writeFileSync(join(dir, name), JSON.stringify(body));
    return join(dir, name);
}

/** The NANOCLAW_GATE_WAIT_SECONDS the Claude plugin manifest sets beside its block-destructive hook. */
function claudeManifestWait(): string | undefined {
    const manifest = JSON.parse(readFileSync(join(import.meta.dir, '../../workflow/hooks/workflow-hooks.json'), 'utf-8'));
    const command: string = manifest.hooks.PreToolUse.flatMap((g: { hooks: Array<{ command: string }> }) => g.hooks)
        .find((h: { command: string }) => h.command.includes('guards/block-destructive.ts')).command;
    return /^NANOCLAW_GATE_WAIT_SECONDS=([0-9]+) /.exec(command)?.[1];
}

const THIS_MANIFEST = join(import.meta.dir, 'workflow-hooks.json');
const OLD_MANIFEST = () =>
    json('workflow-hooks.json', { hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: 'bash "${PLUGIN_ROOT}/hooks/codex-guard.sh" PreToolUse', timeout: 3660 }] }] } });
const SYSTEM = (handler: Record<string, unknown>) =>
    json('hooks.json', { hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: 'bun /app/src/codex-hooks/cli.ts PreToolUse', ...handler }] }] } });
const NEW_IMAGE = () => SYSTEM({ timeout: 14460, onFailure: 'block' });
const OLD_IMAGE = () => SYSTEM({ timeout: 3600 });
const HOST = (deferredApprovals: boolean) => json('session.json', { gates: { deferredApprovals } });

type Filed = { waitMs?: number; mode?: string };

function file(name: () => void, hostDefers: boolean): Filed {
    let filed: Filed = {};
    mock.module(CORE, () => ({
        ...REAL,
        hostRecordsDeferredApprovals: () => hostDefers,
        writeGateRequest: (...args: Parameters<typeof REAL.writeGateRequest>): string => {
            filed = JSON.parse((REAL.gateRequestContent as (...a: unknown[]) => string)('gate-1', ...args));
            return 'gate-1';
        },
        pollDeliveredTable: () => 'timeout',
    }));
    name();
    REAL.runGateRequest('rm -rf build', 'Destructive command', { action: 'request_destructive_gate', cwd: APP });
    return { waitMs: filed.waitMs, mode: filed.mode };
}

afterEach(() => {
    REAL.nameGateWait(0, 0);
    REAL.nameGateMode('held');
    mock.module(CORE, () => REAL);
});

describe('the card each provider files for one gated command', () => {
    const rows: Array<[string, () => void, boolean, number, string | undefined]> = [
        ['Claude, as its plugin manifest registers it', () => REAL.nameGateWaitFrom(claudeManifestWait(), Date.now()), true, 4 * HOUR, undefined],
        ['agy, under its four-hour registration', () => REAL.nameGateWaitFrom(String(guardDeadlines(14460).waitSeconds), Date.now()), true, 4 * HOUR, undefined],
        ['agy, with no registration to read (mixed release)', () => REAL.nameGateWaitFrom(String(guardDeadlines(null).waitSeconds ?? ''), Date.now()), true, HOUR, undefined],
        ['Codex, this release on a host and image that defer', () => REAL.nameCodexGate(Date.now(), { systemHooksPath: NEW_IMAGE(), peerManifests: [THIS_MANIFEST], ownLimitSeconds: 14400, sessionContext: HOST(true) }), true, 4 * HOUR, 'deferred'],
        ['Codex, beside an older installed copy (mixed release)', () => REAL.nameCodexGate(Date.now(), { systemHooksPath: NEW_IMAGE(), peerManifests: [THIS_MANIFEST, OLD_MANIFEST()], ownLimitSeconds: 14400, sessionContext: HOST(true) }), true, HOUR, undefined],
        ['Codex, on an older image (mixed release)', () => REAL.nameCodexGate(Date.now(), { systemHooksPath: OLD_IMAGE(), peerManifests: [THIS_MANIFEST], ownLimitSeconds: 14400, sessionContext: HOST(true) }), true, 4 * HOUR, 'deferred'],
        ['Codex, on a host that records no deferred approvals', () => REAL.nameCodexGate(Date.now(), { systemHooksPath: NEW_IMAGE(), peerManifests: [THIS_MANIFEST], ownLimitSeconds: 14400, sessionContext: HOST(false) }), false, 4 * HOUR, undefined],
        ['OpenCode', () => REAL.nameGateMode('deferred'), true, 4 * HOUR, 'deferred'],
    ];
    test.each(rows)('%s', (_who, name, hostDefers, cardMs, mode) => {
        const filed = file(name, hostDefers);
        expect(filed.mode).toBe(mode);
        // A deferred card is kept four hours whatever wait is filed; a held one as long as the filed wait.
        const kept = filed.mode === 'deferred' ? 4 * HOUR : (filed.waitMs ?? HOUR);
        expect(kept).toBeLessThanOrEqual(cardMs);
        expect(kept).toBeGreaterThan(cardMs - 5_000);
    });
});

process.on('exit', () => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});
