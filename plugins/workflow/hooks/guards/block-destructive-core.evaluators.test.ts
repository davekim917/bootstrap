import { describe, test, expect, mock, afterAll, afterEach } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { createHash } from 'crypto';
import { tmpdir } from 'os';
import { join } from 'path';
import {
    commandLineOf,
    deliveredDecision,
    evaluateBashCommand,
    evaluateSelfApproval,
    evaluateSnapshotGitMutation,
    evaluateSnowflakeConnector,
    gateReceiptOf,
    gateRequestContent,
    hostRefusal,
    claimedPeerReceipt,
    peerReceipt,
    pollDeliveredTable,
    shellCwdOf,
} from './block-destructive-core';

describe('commandLineOf', () => {
    test.each<[unknown, string]>([
        ['git status', 'git status'],
        [undefined, ''],
        [null, ''],
        [0, ''],
        [false, ''],
        [[], ''],
        [['git', 'status'], 'git status'],
        [['psql', '-c', 'DROP TABLE t'], "psql -c 'DROP TABLE t'"],
        [['rm', '-rf', '#', '/etc'], "rm -rf '#' /etc"],
        [['echo', "it's"], "echo 'it'\\''s'"],
        [['/bin/bash', '-lc', 'git status'], 'git status'],
        [['bash', '-c', 'echo hi', 'extra'], "bash -c 'echo hi' extra"],
    ])('%j reads as %j', (command, line) => {
        expect(commandLineOf(command)).toBe(line);
    });

    test.each<[unknown]>([[{ a: 1 }], [42], [true], [['echo', 1]], [['echo', null]], [[['rm', '-rf']]]])(
        '%j throws',
        command => {
            expect(() => commandLineOf(command)).toThrow(/failed closed/);
        },
    );
});

// ── A1: pure evaluators (self-approval, snowflake connector) ──
// Ported verbatim from nanoclaw claude.ts:470-484 (SELF_APPROVAL_RE) and
// claude.ts:498-512 (SNOWFLAKE_CONNECTOR_EXEC_RE). Both are pure: no env, no
// I/O, deterministic on the `command` arg.

describe('evaluateSelfApproval', () => {
    test('test_self_approval_blocks_marker', () => {
        for (const cmd of [
            'touch .claude-destructive-gate',
            'echo ok > .claude-destructive-gate',
            'echo /tmp/.claude-destructive-gate/abc',
        ]) {
            const v = evaluateSelfApproval(cmd);
            expect(v.action).toBe('block');
            expect(typeof v.reason).toBe('string');
            expect((v.reason ?? '').length).toBeGreaterThan(0);
        }
    });

    test('test_self_approval_allows_plain', () => {
        for (const cmd of ['ls -la', 'git status', 'echo hello', '']) {
            expect(evaluateSelfApproval(cmd)).toEqual({ action: 'allow' });
        }
    });

    test('pure — deterministic, no reliance on env', () => {
        const prev = process.env.SOME_ENV;
        process.env.SOME_ENV = 'whatever';
        const a = evaluateSelfApproval('touch .claude-destructive-gate');
        delete process.env.SOME_ENV;
        const b = evaluateSelfApproval('touch .claude-destructive-gate');
        if (prev !== undefined) process.env.SOME_ENV = prev;
        expect(a).toEqual(b);
    });
});

describe('evaluateSnowflakeConnector', () => {
    test('test_snowflake_blocks_connector_import', () => {
        for (const cmd of [
            "python -c 'import snowflake.connector'",
            'python3 -c "import snowflake.connector as sc"',
            'python -c "from snowflake.connector import connect"',
            'python -c "import snowflake_connector"',
        ]) {
            const v = evaluateSnowflakeConnector(cmd);
            expect(v.action).toBe('block');
            expect(typeof v.reason).toBe('string');
            expect((v.reason ?? '').length).toBeGreaterThan(0);
        }
    });

    test('test_snowflake_allows_snow_cli', () => {
        for (const cmd of [
            'snow sql -q "select 1"',
            'grep snowflake.connector requirements.txt',
            'pip install snowflake-connector-python',
            'echo snowflake.connector',
            'ls -la',
            '',
        ]) {
            expect(evaluateSnowflakeConnector(cmd)).toEqual({ action: 'allow' });
        }
    });

    test('pure — deterministic, no reliance on env', () => {
        const cmd = "python -c 'import snowflake.connector'";
        expect(evaluateSnowflakeConnector(cmd)).toEqual(evaluateSnowflakeConnector(cmd));
    });
});

// ── A2: D18 signature-safe gate-wrapper refactor ──
// runNanoclawGate / runEmailGate / runGateRequest all stage a session-DB
// approval request via writeGateRequest (which touches bun:sqlite + the
// /workspace session DBs that don't exist in this test env). To observe the
// staged `action` without a real DB, we mock.module the core so writeGateRequest
// is a spy that records the action arg and pollDeliveredTable returns a fixed
// decision. Bun's mock.module redirects intra-module references, so the
// run*Gate wrappers see the mocked writeGateRequest/pollDeliveredTable.
const MODULE = './block-destructive-core';
/** The real core, put back after each spy: `mock.restore()` does not undo `mock.module()`, and a leaked spy answers later files. */
const REAL_MODULE = { ...(await import(MODULE)) };

interface StagedCall {
    label: string;
    summary: string;
    command: string;
    action: string | undefined;
    card?: { pureSend?: boolean; fullSummary?: string; wholeEmail?: string };
}

async function loadWithSpies(opts: { stageThrows?: boolean; decision?: 'approved' | 'denied' | 'timeout' } = {}) {
    const real = await import(MODULE);
    const staged: StagedCall[] = [];
    mock.module(MODULE, () => ({
        ...real,
        writeGateRequest: (
            label: string,
            summary: string,
            command: string,
            action?: 'request_destructive_gate' | 'request_bash_gate',
            card?: { pureSend?: boolean; fullSummary?: string; wholeEmail?: string },
        ): string => {
            staged.push({ label, summary, command, action, card });
            if (opts.stageThrows) throw new Error('session DBs broken');
            return 'gate-test-id';
        },
        pollDeliveredSteps: function* (): Generator<number, 'approved' | 'denied' | 'timeout', void> {
            return opts.decision ?? 'approved';
        },
    }));
    const mod = await import(MODULE);
    return { mod, staged };
}

// The host's own receipt formula (nanoclaw `gateReceipt`), written out here as the independent oracle.
const hostReceipt = (request: Record<string, unknown>) => 'gate-v1:' + createHash('sha256').update(JSON.stringify(request), 'utf8').digest('hex');

describe('an approval releases only the request this hook staged', () => {
    const staged = gateRequestContent('gate-1', 'Slack post in your name (chat.postMessage)', 's', 'curl -s --data @payload.json https://slack.com/api/chat.postMessage', 'request_send_gate', { sendParts: ['• Report is live'], textFlattened: true });
    const { textFlattened: _flag, ...unflagged } = JSON.parse(staged) as Record<string, unknown>;

    test.each([
        ['a receipt matching the staged request releases', { status: 'delivered', gate_receipt: hostReceipt(JSON.parse(staged)) }, 'approved'],
        ['a mismatched hash refuses', { status: 'delivered', gate_receipt: `gate-v1:${'0'.repeat(64)}` }, 'refused'],
        ['a receipt missing the hash refuses', { status: 'delivered', gate_receipt: null }, 'refused'],
        ['a receipt for the request without textFlattened refuses', { status: 'delivered', gate_receipt: hostReceipt(unflagged) }, 'refused'],
        ['a rejection denies', { status: 'failed' }, 'denied'],
        ['a pending card is undecided', { status: 'pending' }, null],
    ] as Array<[string, { status: string; gate_receipt?: string | null }, ReturnType<typeof deliveredDecision>]>)('%s', (_label, row, decision) => {
        expect(deliveredDecision(row, gateReceiptOf(staged))).toBe(decision);
    });

    test('a refusal the host made before posting any card is told apart from a person declining', () => {
        const text = 'Email send refused before any card: this card could not show the send without its shell command. Send it again in the skill shape.';
        expect(hostRefusal({ status: 'failed', error: text })).toBe(text);
        // Only the email gate refuses before a card; a Slack post that fails is a decline.
        expect(hostRefusal({ status: 'failed', error: `Slack post${text.slice('Email send'.length)}` })).toBeNull();
        expect(hostRefusal({ status: 'failed', error: 'declined' })).toBeNull();
        expect(hostRefusal({ status: 'failed' })).toBeNull();
        expect(hostRefusal({ status: 'delivered', error: text })).toBeNull();
    });

    test("the receipt matches the host's on its pinned vector", () => {
        const request = {
            action: 'request_bash_gate',
            requestId: 'gate-1700000000000-vector',
            label: 'Post to #general: "Hi 😀"',
            summary: '*To:* #general\n> line "two" \\ back \ud800',
            sendParts: ['Hi 😀\n'],
            pureSend: true,
            command: "printf '%s' 'Hi 😀' | tee out.txt",
        };
        expect(gateReceiptOf(JSON.stringify(request))).toBe('gate-v1:ab6f1696f669456151c7439d24167dec07a70e4153c9352f4acc9501416985b0');
    });

    const ownFor = (toolUseId?: string) => gateRequestContent('gate-2', 'Slack post in your name (chat.postMessage)', 's', 'curl -s --data @payload.json https://slack.com/api/chat.postMessage', 'request_send_gate', { sendParts: ['• Report is live'], textFlattened: true }, toolUseId);

    test.each([
        ["the same request under the peer's id, fields in another order", JSON.stringify({ requestId: 'gate-2', ...unflagged, textFlattened: true }), true],
        ["the peer's request without textFlattened", JSON.stringify({ ...unflagged, requestId: 'gate-2' }), false],
        ['a request that cannot be read', null, false],
    ] as Array<[string, string | null, boolean]>)("a peer's card is waited on for %s", (_label, stored, waits) => {
        expect(peerReceipt(stored, ownFor())).toBe(waits ? hostReceipt(JSON.parse(stored!)) : null);
    });

    test.each([
        ["the same request under the claimed id, fields in another order", JSON.stringify({ textFlattened: true, ...unflagged, toolUseId: 'call-1', requestId: 'gate-2' }), true],
        ["the peer's request without textFlattened", JSON.stringify({ ...unflagged, requestId: 'gate-2', toolUseId: 'call-1' }), false],
        ['a request that cannot be read', null, false],
        ['a row other than the one the claim named', JSON.stringify({ ...unflagged, textFlattened: true, toolUseId: 'call-1', requestId: 'gate-3' }), false],
        ['a request filed for another tool call', JSON.stringify({ ...unflagged, textFlattened: true, toolUseId: 'call-2', requestId: 'gate-2' }), false],
    ] as Array<[string, string | null, boolean]>)("a claimed peer's card is waited on for %s", (_label, stored, waits) => {
        expect(claimedPeerReceipt(stored, 'gate-2', ownFor('call-1'))).toBe(waits ? hostReceipt(JSON.parse(stored!)) : null);
    });

    test.each([
        ['no tool call', JSON.parse(ownFor()) as Record<string, unknown>],
        ['an empty tool call', { ...(JSON.parse(ownFor()) as Record<string, unknown>), toolUseId: '' }],
    ])("a claimed peer's card is never joined by a request with %s, even one identical to it", (_label, request) => {
        const own = JSON.stringify(request);
        expect([peerReceipt(own, own) !== null, claimedPeerReceipt(own, 'gate-2', own)]).toEqual([true, null]);
    });

    test('a refusal the caller throws leaves the poll, rather than reading as a broken table', async () => {
        const sqlite = await import('bun:sqlite');
        mock.module('bun:sqlite', () => ({
            Database: class {
                exec(): void {}
                prepare() {
                    return { get: () => ({ status: 'delivered', gate_receipt: `gate-v1:${'0'.repeat(64)}` }) };
                }
                close(): void {}
            },
        }));
        try {
            const heard: string[] = [];
            expect(pollDeliveredTable('gate-1', 1000, gateReceiptOf(staged), refusal => heard.push(refusal))).toBe('denied');
            expect(heard).toEqual([expect.stringContaining("the host's approval does not name the request this hook staged")]);
            expect(() => pollDeliveredTable('gate-1', 1000, gateReceiptOf(staged), refusal => {
                throw new Error(`BLOCKED: ${refusal}`);
            })).toThrow("BLOCKED: Refused: the host's approval does not name the request this hook staged");
        } finally {
            mock.module('bun:sqlite', () => sqlite);
        }
    });

    test("a host refusal made before any card reaches the caller's refusal hook as written", async () => {
        const sqlite = await import('bun:sqlite');
        const text = 'Email send refused before any card: this card could not show the send without its shell command. Send it again in the skill shape.';
        mock.module('bun:sqlite', () => ({
            Database: class {
                exec(): void {}
                prepare() {
                    return { get: () => ({ status: 'failed', gate_receipt: null, error: text }) };
                }
                close(): void {}
            },
        }));
        try {
            const heard: string[] = [];
            expect(pollDeliveredTable('gate-1', 1000, gateReceiptOf(staged), refusal => heard.push(refusal))).toBe('denied');
            expect(heard).toEqual([text]);
        } finally {
            mock.module('bun:sqlite', () => sqlite);
        }
    });
});

describe('A2 runGateRequest action parameterization', () => {
    afterEach(() => {
        mock.restore();
        mock.module(MODULE, () => REAL_MODULE);
    });

    test('test_runNanoclawGate_legacy_3arg_emits_destructive', async () => {
        const { mod, staged } = await loadWithSpies();
        const decision = mod.runNanoclawGate('rm -rf foo', 'because', () => {});
        expect(decision).toBe('approved');
        expect(staged).toHaveLength(1);
        expect(staged[0].action).toBe('request_destructive_gate');
    });

    test('runNanoclawGate stages a card that names the target instead of repeating the reason', async () => {
        const { mod, staged } = await loadWithSpies();
        const command = 'T=analytics.scratch.old_orders; snow sql -c dev -q "drop table $T"';
        const reason = mod.evaluateBashCommand(command).reason!;
        mod.runNanoclawGate(command, reason, () => {});
        expect(staged[0].label).toBe('Drop Snowflake table analytics.scratch.old_orders');
        expect(staged[0].summary).not.toBe(reason);
        expect(staged[0].summary).toContain('If you approve:');
        expect(staged[0].command).toBe(command);
    });

    test('test_runEmailGate_emits_bash_gate', async () => {
        const { mod, staged } = await loadWithSpies();
        const decision = mod.runEmailGate('gws gmail +send', 'email send');
        expect(decision).toBe('approved');
        expect(staged).toHaveLength(1);
        expect(staged[0].action).toBe('request_bash_gate');
    });

    test('test_runEmailGate_threads_summary_to_card (S-QA2)', async () => {
        const { mod, staged } = await loadWithSpies();
        const decision = mod.runEmailGate(
            'gws gmail +send --to a@example.com',
            'Email send to a@example.com',
            undefined,
            '*From:* me\n*To:* a@example.com\n\n*Body:*\n> hi',
        );
        expect(decision).toBe('approved');
        expect(staged).toHaveLength(1);
        // label stays the short label; summary is the distinct structured card body
        expect(staged[0].label).toBe('Email send to a@example.com');
        expect(staged[0].summary).toBe('*From:* me\n*To:* a@example.com\n\n*Body:*\n> hi');
        expect(staged[0].action).toBe('request_bash_gate');
    });

    test('runSendGate waits for the receipt of the exact request it staged, textFlattened included, and hears a refusal', async () => {
        const real = await import(MODULE);
        const waited: Array<{ requestId: string; receipt: string }> = [];
        let filedDeadline: unknown;
        mock.module(MODULE, () => ({
            ...real,
            writeGateRequest: (...args: unknown[]): string => {
                filedDeadline = args[7];
                return 'gate-test-id';
            },
                pollDeliveredSteps: function* (requestId: string, _deadline: number, receipt: string, onRefused?: (refusal: string) => void): Generator<number, 'denied', void> {
                waited.push({ requestId, receipt });
                onRefused?.('receipt refused');
                return 'denied';
            },
        }));
        const mod = await import(MODULE);
        const refusals: string[] = [];
        const decision = mod.runSendGate('curl -s --data @payload.json https://slack.com/api/chat.postMessage', 'Slack post in your name (chat.postMessage)', undefined, 's', undefined,
            { sendParts: ['• Report is live'], textFlattened: true }, { onChanged: (refusal: string) => refusals.push(refusal) });
        expect(decision).toBe('denied');
        expect(refusals).toEqual(['receipt refused']);
        expect(waited).toEqual([{
            requestId: 'gate-test-id',
            receipt: hostReceipt({
                action: 'request_send_gate',
                requestId: 'gate-test-id',
                label: 'Slack post in your name (chat.postMessage)',
                summary: 's',
                command: 'curl -s --data @payload.json https://slack.com/api/chat.postMessage',
                sendParts: ['• Report is live'],
                textFlattened: true,
                deadlineAt: filedDeadline,
            }),
        }]);
        expect(typeof filedDeadline).toBe('number');
    });

    test('runSendGate stages a send gate, and refuses a post whose payload file changed or was retargeted after its card', async () => {
        const { mod, staged } = await loadWithSpies();
        const dir = mkdtempSync(join(tmpdir(), 'send-payload-'));
        try {
            const shown = '{"channel":"C1","text":"Numbers are in."}';
            const file = join(dir, 'payload.json');
            const other = join(dir, 'other.json');
            writeFileSync(join(dir, 'shown.json'), shown);
            writeFileSync(other, shown);
            symlinkSync(join(dir, 'shown.json'), file);
            const binding = { path: file, real: realpathSync(file), sha256: createHash('sha256').update(shown).digest('hex') };
            const refusals: string[] = [];
            const gate = () => mod.runSendGate('curl --data @payload.json', 'Slack post in your name (chat.postMessage)', undefined, 's', undefined,
                { sendParts: ['Numbers are in.'] }, { binding, onChanged: (refusal: string) => refusals.push(refusal) });
            expect(gate()).toBe('approved');
            // The same text in another file still isn't the file the card showed.
            rmSync(file);
            symlinkSync(other, file);
            expect(gate()).toBe('denied');
            rmSync(file);
            symlinkSync(join(dir, 'shown.json'), file);
            writeFileSync(join(dir, 'shown.json'), '{"channel":"C1","text":"Something else."}');
            expect(gate()).toBe('denied');
            expect(refusals).toEqual([expect.stringContaining('changed after the card showed it'), expect.stringContaining('changed after the card showed it')]);
            expect(staged.map(s => s.action)).toEqual(['request_send_gate', 'request_send_gate', 'request_send_gate']);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    test("runSendGate stages the verdict's pure-send mark, whole summary and whole text beside its text, and none it lacks", async () => {
        const { mod, staged } = await loadWithSpies();
        const post = (send: Record<string, unknown>) => mod.runSendGate('curl --data @payload.json', 'Slack post', undefined, 's', undefined, send);
        post({ sendParts: ['Hi.'], pureSend: true });
        post({ sendParts: ['Hi.'], fullSummary: 'whole', wholeEmail: 'all of it' });
        post({ sendParts: ['Hi.'], textFlattened: true });
        post({});
        expect(staged.map(s => s.card as unknown)).toEqual([
            { sendParts: ['Hi.'], pureSend: true },
            { sendParts: ['Hi.'], fullSummary: 'whole', wholeEmail: 'all of it' },
            { sendParts: ['Hi.'], textFlattened: true },
            {},
        ]);
    });

    test("runEmailGate stages the verdict's pure-send mark and whole summary as given, and none when it has none", async () => {
        const { mod, staged } = await loadWithSpies();
        mod.runEmailGate('gws gmail +send', 'email send', undefined, 'summary', undefined, { pureSend: true });
        mod.runEmailGate('gws gmail +send', 'email send', undefined, 'summary', undefined, { fullSummary: 'whole' });
        mod.runEmailGate('gws gmail +send', 'email send', undefined, 'summary', undefined, { wholeEmail: 'all of it' });
        mod.runEmailGate('gws gmail +send', 'email send', undefined, 'summary');
        expect(staged.map(s => s.card)).toEqual([{ pureSend: true }, { fullSummary: 'whole' }, { wholeEmail: 'all of it' }, undefined]);
    });

    test('an approved send of a stored draft goes ahead only while the draft is the version the card showed', async () => {
        const root = mkdtempSync(join(tmpdir(), 'gws-rerun-stub-'));
        const gwsReturning = (messageId: string): string => {
            const bin = join(root, `gws-${messageId}`);
            writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${root}/calls'\necho '{"id":"r-1","message":{"id":"${messageId}"}}'\n`);
            chmodSync(bin, 0o755);
            return bin;
        };
        const binding = { draftId: 'r-1', messageId: 'm-shown', userId: 'me', credentialsFile: '/home/node/.config/gws/accounts/team-inbox.json' };
        try {
            const { mod } = await loadWithSpies();
            const refusals: string[] = [];
            const onChanged = (refusal: string) => refusals.push(refusal);

            expect(mod.runEmailGate('cmd', 'Email send', undefined, 's', undefined, undefined, { binding, onChanged, gwsBin: gwsReturning('m-shown') })).toBe('approved');
            expect(refusals).toEqual([]);

            expect(mod.runEmailGate('cmd', 'Email send', undefined, 's', undefined, undefined, { binding, onChanged, gwsBin: gwsReturning('m-edited') })).toBe('denied');
            expect(refusals).toHaveLength(1);
            expect(refusals[0]).toStartWith('Email send refused: draft r-1 was edited after its approval card was shown');
            expect(readFileSync(join(root, 'calls'), 'utf8').trim().split('\n')).toHaveLength(2);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });

    test('an approved send goes ahead only while its account is still the one the card named', async () => {
        const root = mkdtempSync(join(tmpdir(), 'gws-account-recheck-'));
        try {
            const { mod } = await loadWithSpies();
            const refusals: string[] = [];
            const account = { credentialsFile: join(root, 'example-co.json'), credentials: { kind: null, hash: null }, configDir: join(root, 'send-1'), defaultConfigDir: join(root, 'default') };
            const onChanged = (refusal: string) => refusals.push(refusal);
            expect(mod.runEmailGate('cmd', 'Email send', undefined, 's', undefined, undefined, { account, onChanged })).toBe('approved');
            expect(refusals).toEqual([]);
            mkdirSync(account.configDir);
            expect(mod.runEmailGate('cmd', 'Email send', undefined, 's', undefined, undefined, { account, onChanged })).toBe('denied');
            expect(refusals).toEqual([
                'Email send refused after approval: what decides its account changed while the approval was pending. ' +
                `GOOGLE_WORKSPACE_CLI_CONFIG_DIR ${account.configDir} already exists, so it may hold a token gws would send with. ` +
                'Set it to an absolute path with no symlink in it that does not exist yet, a new one for each send, so gws creates ' +
                'it empty and writes its token cache there.',
            ]);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });

    test('a declined send of a stored draft is not re-read', async () => {
        const root = mkdtempSync(join(tmpdir(), 'gws-rerun-stub-'));
        const bin = join(root, 'gws');
        writeFileSync(bin, `#!/bin/sh\ntouch '${root}/called'\n`);
        chmodSync(bin, 0o755);
        try {
            const { mod } = await loadWithSpies({ decision: 'denied' });
            const binding = { draftId: 'r-1', messageId: 'm-shown', userId: 'me', credentialsFile: '/home/node/.config/gws/accounts/team-inbox.json' };
            expect(mod.runEmailGate('cmd', 'Email send', undefined, 's', undefined, undefined, { binding, onChanged: () => {}, gwsBin: bin })).toBe('denied');
            expect(existsSync(join(root, 'called'))).toBe(false);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });

    test('runEmailGate without a summary falls back to reason for both (back-compat)', async () => {
        const { mod, staged } = await loadWithSpies();
        mod.runEmailGate('gws gmail +send', 'email send');
        expect(staged[0].label).toBe('email send');
        expect(staged[0].summary).toBe('email send'); // unchanged legacy behavior
    });

    test('runGateRequest forwards an explicit action', async () => {
        const { mod, staged } = await loadWithSpies();
        mod.runGateRequest('cmd', 'reason', { action: 'request_bash_gate' });
        expect(staged[0].action).toBe('request_bash_gate');
        mod.runGateRequest('cmd2', 'reason2', { action: 'request_destructive_gate' });
        expect(staged[1].action).toBe('request_destructive_gate');
    });

    test('test_onStageError_fires_on_staging_failure', async () => {
        const { mod } = await loadWithSpies({ stageThrows: true });
        let captured: unknown;
        const decision = mod.runNanoclawGate('rm -rf foo', 'because', (err: unknown) => {
            captured = err;
        });
        expect(decision).toBe('denied');
        expect(captured).toBeInstanceOf(Error);
        expect((captured as Error).message).toBe('session DBs broken');
    });

    test('onStageError fires for runEmailGate too', async () => {
        const { mod } = await loadWithSpies({ stageThrows: true });
        let fired = false;
        const decision = mod.runEmailGate('gws gmail +send', 'email', () => {
            fired = true;
        });
        expect(decision).toBe('denied');
        expect(fired).toBe(true);
    });
});

describe('evaluateSnapshotGitMutation', () => {
    const WT = '/workspace/worktrees/app-repo@feature';
    const SNAP = '/workspace/workgroup/app-repo';

    test('blocks a mutation whose target is a repo snapshot', () => {
        for (const cmd of [
            `git -C ${SNAP} checkout -b feature`,
            `git -C ${SNAP} commit -m x`,
            `cd ${SNAP} && git checkout main`,
            `cd ${SNAP}; git stash`,
            `cd /workspace/workgroup && cd app-repo && git reset --hard`,
            `git --git-dir=${SNAP}/.git --work-tree=${SNAP} reset --hard`,
            `git --work-tree ${SNAP} restore .`,
            `GIT_DIR=${SNAP}/.git git commit -m x`,
            `R=${SNAP}; git -C "$R" checkout x`,
            `git -C ${WT} worktree add ${SNAP}/../app-repo/sub`,
            `git -C /workspace/workgroup/.repos/app-repo.git update-ref refs/heads/x HEAD`,
            `git -C /workspace/workgroup/.rescues/app-repo branch -D x`,
            `git -c user.name=x -C ${SNAP} cherry-pick abc123`,
            'git --git-dir=app-repo/.git -C /workspace/workgroup commit -m x',
            'git -C /workspace/workgroup --work-tree app-repo restore .',
            `env -C ${SNAP} git commit -m x`,
            `env --chdir=${SNAP} git commit -m x`,
            `cd ${SNAP}; (cd ${WT}); git commit -m x`,
            `cd ${SNAP}; cd ${WT} | true; git commit -m x`,
            `R=${SNAP}; R=${WT} env; git -C "$R" commit -m x`,
            `R=${SNAP}; (R=${WT}); git -C "$R" commit -m x`,
            `if true; then cd ${SNAP} && git checkout main; fi`,
            `echo "$(cd ${SNAP} && git commit -m x)"`,
            `cd ${SNAP} || cd ${WT}; git commit -m x`,
            `cd ${SNAP}; pushd ${WT}; popd; git commit -m x`,
            `cd ${SNAP}; cd ${WT}; cd -; git commit -m x`,
            `if true; then cd ${SNAP}; else cd ${WT}; fi; git commit -m x`,
            `case x in a) cd ${SNAP};; *) cd ${WT};; esac; git commit -m x`,
            `while false; do git -C ${SNAP} commit -m x; done`,
            `env -C /workspace/workgroup env -C app-repo git commit -m x`,
            `exec git -C ${SNAP} commit -m x`,
            `exec -a g /usr/bin/git -C ${SNAP} commit -m x`,
            `export R=${SNAP}; git -C "$R" commit -m x`,
        ]) {
            expect(evaluateSnapshotGitMutation(cmd).action).toBe('block');
        }
    });

    test('a snapshot path passed as a file argument names no target', () => {
        expect(evaluateSnapshotGitMutation(
            `git --no-optional-locks -C ${WT} apply --check /workspace/workgroup/artifacts/demo/change.patch`,
        )).toEqual({ action: 'allow' });
        expect(evaluateSnapshotGitMutation(
            `git -C ${WT} apply ${SNAP}/patches/change.patch`,
        )).toEqual({ action: 'allow' });
    });

    test('git text inside a heredoc or string body names no target', () => {
        for (const cmd of [
            `python3 - <<'PY'\nimport subprocess\nsubprocess.run(['git', '-C', '${SNAP}', 'checkout', 'x'])\nprint("git -C ${SNAP} apply x")\nPY`,
            `echo "git -C ${SNAP} commit -m x"`,
            `cat > /workspace/workgroup/artifacts/demo/receipt.txt <<'EOF'\ncd ${SNAP} && git checkout main\nEOF`,
        ]) {
            expect(evaluateSnapshotGitMutation(cmd)).toEqual({ action: 'allow' });
        }
    });

    test('shared non-repo dirs, worktrees and read-only verbs are not snapshots', () => {
        for (const cmd of [
            'git -C /workspace/workgroup/.worktrees/shared commit -m x',
            'git -C /workspace/workgroup/memory commit -m x',
            'git -C /workspace/workgroup/artifacts/demo apply x.patch',
            'git -C /workspace/workgroup/claims/demo commit -m x',
            `git -C ${WT} commit -m x`,
            `git -C ${SNAP} log --oneline`,
            `git -C ${SNAP} diff HEAD~1`,
            `cd ${SNAP} && git status && cd ${WT} && git commit -m x`,
            `(cd ${SNAP} && git log); git commit -m x`,
            `env -C ${WT} git commit -m x`,
            `R=${WT}; git -C "$R" commit -m x`,
            `cd ${SNAP} && git log; cd ${WT}; git commit -m x`,
            `pushd ${SNAP}; popd; cd ${WT} && git commit -m x`,
            `if true; then cd ${WT}; else cd ${WT}/sub; fi; git commit -m x`,
            `GIT_DIR=${SNAP}/.git; git commit -m x`,
            `export GIT_DIR=${WT}/.git; git commit -m x`,
            `export GIT_DIR=${SNAP}/.git; GIT_DIR=${WT}/.git git commit -m x`,
            `exec git -C ${WT} commit -m x`,
            `export GIT_DIR=${SNAP}/.git; unset GIT_DIR; git -C ${WT} commit -m x`,
            `export GIT_DIR=${SNAP}/.git; env -u GIT_DIR git -C ${WT} commit -m x`,
            `export GIT_DIR=${SNAP}/.git; export -n GIT_DIR; git -C ${WT} commit -m x`,
            `export R=${WT}; git -C "$R" commit -m x`,
            'git checkout main',
            '',
        ]) {
            expect(evaluateSnapshotGitMutation(cmd)).toEqual({ action: 'allow' });
        }
    });
});

describe('self-matching kills', () => {
    test('blocks pkill -f and kill fed by pgrep -f whose pattern matches the calling shell', () => {
        for (const cmd of [
            'pkill -f server.js',
            'pkill --full "node dist/index.js"',
            'pkill -9 -f vitest',
            'kill $(pgrep -f server.js)',
            'pgrep -f "vitest run" | xargs kill',
            "pkill -f 'server.js|[v]itest'",
            "pkill -f '[s]erver' && echo server",
            "pkill -fi '[S]ERVER' && echo server",
            "pkill -f '(server'",
            "pkill -u ubuntu -f server.js",
            "pkill -SIGTERM -f server.js",
            "pkill -f -- server.js",
            'pgrep -f server.js | while read p; do kill $p; done',
        ]) {
            const v = evaluateBashCommand(cmd, { skipGate: true, cwd: '/tmp' });
            expect(v.action).toBe('block');
            expect(v.reason ?? '').toContain('[s]erver.js');
        }
    });

    test('allows a bracket-class pattern, a non-full match, and pgrep -f on its own', () => {
        for (const cmd of [
            "pkill -f '[s]erver.js'",
            'kill $(pgrep -f "[v]itest run")',
            'pkill node',
            'pgrep -f server.js',
            'kill 1234',
            "pkill -f '[s]erver.js' -u ubuntu",
            "pkill -f '[s]erver.js' --signal KILL",
            "pkill -f '[s]erver.js' -t pts/1",
            'pkill -ufred server',
            'pgrep -f server >/dev/null && echo up; kill -TERM $(cat pid)',
            'pgrep -f server.js && kill %1',
            "pkill -f -O 60 '[s]erver'",
            "pkill -f --older 60 '[s]erver'",
            "pkill -f -r S '[s]erver'",
            'pkill -f -A server.js',
            'pkill -f --ignore-ancestors server.js',
        ]) {
            expect(evaluateBashCommand(cmd, { skipGate: true, cwd: '/tmp' }).action).toBe('allow');
        }
    });
});

describe('staging everything during a conflicted operation', () => {
    const roots: string[] = [];
    afterEach(() => {
        for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
    });

    function repoWith(marker: string | null, worktree = false): string {
        const root = mkdtempSync(join(tmpdir(), 'conflict-add-'));
        roots.push(root);
        const gitDir = worktree ? join(root, 'main.git', 'worktrees', 'wt') : join(root, '.git');
        mkdirSync(gitDir, { recursive: true });
        if (worktree) writeFileSync(join(root, '.git'), `gitdir: ${gitDir}\n`);
        if (marker) mkdirSync(join(gitDir, marker), { recursive: true });
        mkdirSync(join(root, 'src'), { recursive: true });
        return root;
    }

    test('blocks add -A/./-u and commit -a while a merge, rebase, cherry-pick or revert is in progress', () => {
        for (const marker of ['MERGE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD', 'REVERT_HEAD']) {
            const root = repoWith(marker);
            for (const cmd of [
                'git add -A', 'git add --all', 'git add .', 'git add -u', 'git add -Av', 'git add ./', "git add '*'",
                'git stage -A', 'git commit -am "x"', 'git commit --all', 'git commit -va',
            ]) {
                const v = evaluateBashCommand(cmd, { skipGate: true, cwd: join(root, 'src') });
                expect(v.action).toBe('block');
                expect(v.reason ?? '').toContain('by name');
            }
        }
    });

    test('a SQL client shell escape gets the conflict-staging block too, from the escape\'s directory', () => {
        const root = repoWith('MERGE_HEAD');
        // The escape runs git add -A in a conflicted repo; typing it directly is blocked, so the escape is too.
        const v = evaluateBashCommand(`cd ${root} && psql -d app -c '\\! git add -A'`, { skipGate: true, cwd: '/' });
        expect(v.action).toBe('block');
        expect(v.reason ?? '').toContain('by name');
        // A plain path stage during the same conflict stays allowed through the escape.
        expect(evaluateBashCommand(`cd ${root} && psql -d app -c '\\! git add src/a.ts'`, { skipGate: true, cwd: '/' }).action).toBe('allow');
    });

    test('follows a worktree .git file and git -C', () => {
        const root = repoWith('MERGE_HEAD', true);
        expect(evaluateBashCommand('git add -A', { skipGate: true, cwd: root }).action).toBe('block');
        expect(evaluateBashCommand(`git -C ${root} add -A`, { skipGate: true, cwd: '/' }).action).toBe('block');
    });

    test('follows --git-dir and --work-tree in either spelling, GIT_DIR, and cumulative -C', () => {
        const root = repoWith('MERGE_HEAD');
        for (const cmd of [
            `git --git-dir=${root}/.git --work-tree=${root} add -A`,
            `git --git-dir ${root}/.git add -A`,
            `git --work-tree=${root} add -A`,
            `GIT_DIR=${root}/.git git add -A`,
            `git -C ${join(root, '..')} -C ${root.split('/').pop()} add -A`,
        ]) {
            expect(evaluateBashCommand(cmd, { skipGate: true, cwd: '/' }).action).toBe('block');
        }
        const clean = repoWith(null);
        expect(evaluateBashCommand(`git --git-dir=${clean}/.git add -A`, { skipGate: true, cwd: root }).action).toBe('allow');
    });

    test('allows staging by path during a conflict, and add -A with nothing in progress', () => {
        const conflicted = repoWith('MERGE_HEAD');
        for (const cmd of [
            'git add src/a.ts', 'git commit -m "merge"', 'git commit --amend --no-edit', 'git status',
            'git commit -m"update"', 'git commit -Sabc -m x', 'git commit -Cabc', 'git commit -ma',
        ]) {
            expect(evaluateBashCommand(cmd, { skipGate: true, cwd: conflicted }).action).toBe('allow');
        }
        const clean = repoWith(null);
        expect(evaluateBashCommand('git add -A', { skipGate: true, cwd: clean }).action).toBe('allow');
        expect(evaluateBashCommand('git commit -am "x"', { skipGate: true, cwd: clean }).action).toBe('allow');
    });
});

describe('apply_patch run from the shell', () => {
    const envPatch = "apply_patch <<'EOF'\n*** Begin Patch\n*** Update File: .env\n@@\n-A=1\n+A=2\n*** End Patch\nEOF";
    test.each([
        ['a heredoc patch to .env', envPatch, /\.env/],
        ['applypatch after cd, adding a lockfile', "cd app && applypatch <<'EOF'\n*** Begin Patch\n*** Add File: package-lock.json\n+{}\n*** End Patch\nEOF", /package-lock\.json/],
        ['the patch as its one argument, moving onto .env', "apply_patch '*** Begin Patch\n*** Update File: notes.txt\n*** Move to: .env\n@@\n-a\n+b\n*** End Patch'", /\.env/],
        ['an argument beside an ordinary heredoc', "apply_patch \"$PATCH\" <<'EOF'\n*** Begin Patch\n*** Add File: notes.txt\n+x\n*** End Patch\nEOF", /apply_patch/],
        ['a file redirect after an ordinary heredoc', "command apply_patch <<'EOF' < fixture.patch\n*** Begin Patch\n*** Add File: notes.txt\n+x\n*** End Patch\nEOF", /apply_patch/],
        ['a piped patch', 'cat fixture.patch | apply_patch', /apply_patch/],
        ['a double-quoted patch argument that expands', 'apply_patch "*** Begin Patch\n*** Add File: $F\n+x\n*** End Patch"', /apply_patch/],
        ['a relative path after cd terraform', "cd terraform && apply_patch <<'EOF'\n*** Begin Patch\n*** Add File: main.tf\n+x\n*** End Patch\nEOF", /main\.tf/],
        ['a patch read from a file', 'apply_patch < fix.patch', /apply_patch/],
        ['a patch whose path is a variable', 'apply_patch <<EOF\n*** Begin Patch\n*** Add File: $F\n+x\n*** End Patch\nEOF', /apply_patch/],
    ])('blocks %s', (_name, command, reason) => {
        const v = evaluateBashCommand(command, { skipGate: true, cwd: '/tmp' });
        expect(v.action).toBe('block');
        expect(v.reason).toMatch(reason);
    });

    test('resolves a relative path against the shell\'s working directory', () => {
        const v = evaluateBashCommand("apply_patch <<'EOF'\n*** Begin Patch\n*** Add File: main.tf\n+x\n*** End Patch\nEOF", { skipGate: true, cwd: '/repo/terraform' });
        expect(v.action).toBe('block');
        expect(v.reason).toMatch(/main\.tf/);
    });

    test.each([
        ['a patch to an ordinary file', "apply_patch <<'EOF'\n*** Begin Patch\n*** Update File: src/a.ts\n@@\n-a\n+b\n*** End Patch\nEOF"],
        ['apply_patch named as an argument', 'grep -rn apply_patch .env.example'],
        ['a lookup with command -v', 'command -v apply_patch'],
        ['the patch as its one literal argument', "apply_patch '*** Begin Patch\n*** Add File: notes.txt\n+x\n*** End Patch'"],
        ['a $ inside a single-quoted patch argument', "apply_patch '*** Begin Patch\n*** Add File: notes.txt\n+The price is $5.\n*** End Patch'"],
        ['a lookup with command -V', 'command -V apply_patch'],
        ['a literal $ in a quoted heredoc', "apply_patch <<'EOF'\n*** Begin Patch\n*** Add File: cash$notes.txt\n+x\n*** End Patch\nEOF"],
        ['a path that leaves terraform/ again', "apply_patch <<'EOF'\n*** Begin Patch\n*** Add File: terraform/../notes.txt\n+x\n*** End Patch\nEOF"],
    ])('allows %s', (_name, command) => {
        expect(evaluateBashCommand(command, { skipGate: true, cwd: '/tmp' }).action).toBe('allow');
    });
});

describe('a shell write into a protected file', () => {
    const root = mkdtempSync(join(tmpdir(), 'shell-write-protect-'));
    mkdirSync(join(root, 'config'));
    afterAll(() => rmSync(root, { recursive: true, force: true }));

    test.each([
        ['a redirect', 'echo EXAMPLE=1 > .env', '.env'],
        ['an append', "printf 'EXAMPLE=1\\n' >> .env.local", '.env.local'],
        ['a clobbering redirect', 'echo EXAMPLE=1 >| .env', '.env'],
        ['a stderr redirect', 'npm view example-pkg 2> package-lock.json', 'package-lock.json'],
        ['a both-streams redirect', 'echo EXAMPLE=1 &> .env', '.env'],
        ['a both-streams append', 'echo EXAMPLE=1 &>> .env', '.env'],
        ['>& onto a file', 'echo EXAMPLE=1 >& .env', '.env'],
        ['a read-write redirect', 'exec 3<> .env', '.env'],
        ['a redirect with no command', '> .env', '.env'],
        ['an append with no command', '>> yarn.lock', 'yarn.lock'],
        ['a redirect on :', ': > .env', '.env'],
        ['a redirect on a group', '{ echo A=1; echo B=2; } > .env', '.env'],
        ['a redirect on a loop', 'for k in A B; do echo $k=1; done >> .env', '.env'],
        ['a redirect on a subshell', '( echo A=1 ) > .env', '.env'],
        ['a redirect on an if', 'if true; then echo A=1; fi > .env', '.env'],
        ['a heredoc written to the file', "cat > .env <<'EOF'\nEXAMPLE=1\nEOF", '.env'],
        ['a redirect inside $( )', 'echo "$(echo EXAMPLE=1 > .env)"', '.env'],
        ['a redirect with no command inside $( )', 'echo "$(> .env)"', '.env'],
        ['a quoted target', "echo EXAMPLE=1 > './.env'", './.env'],
        ['a relative target after cd .git', 'cd .git && echo x > config', 'config'],
        ['tee', 'echo EXAMPLE=1 | tee .env', '.env'],
        ['tee -a', 'tee -a .env < notes.txt', '.env'],
        ['dd of=', 'echo EXAMPLE=1 | dd of=.env status=none', '.env'],
        ['sed -i', "sed -i 's/A=1/A=2/' .env", '.env'],
        ['sed -i with a suffix and -e', 'sed -i.bak -e s/A/B/ .env.production', '.env.production'],
        ['sed --in-place=', "sed --in-place=.orig 's/a/b/' pnpm-lock.yaml", 'pnpm-lock.yaml'],
        ['sed with -i in a cluster', "sed -ni 's/a/b/p' .env", '.env'],
        ['sed --in-place cut to a prefix', "sed --in-pl 's/a/b/' .env", '.env'],
        ["BSD sed -i ''", "sed -i '' 's/a/b/' .env", '.env'],
        ['cp onto the file', 'cp .env.example .env', '.env'],
        ['cp into .', 'cp /tmp/staged/.env .', '.env'],
        ['cp -t', 'cp -t . /tmp/staged/.env', '.env'],
        ['mv onto the file', 'mv notes.txt .env', '.env'],
        ['mv of the file itself', 'mv .env notes.txt', '.env'],
        ['mv into ./', 'mv /tmp/staged/yarn.lock ./', 'yarn.lock'],
    ])('blocks %s', (_name, command, path) => {
        const v = evaluateBashCommand(command, { skipGate: true, cwd: '/tmp' });
        expect(v.action).toBe('block');
        expect(v.reason).toBe(`file-protection — '${path}' is protected from automated edits.`);
    });

    test.each([
        ['a redirect', '(cd terraform && pwd); printf x > out.txt'],
        ['tee', '(cd terraform && pwd); printf x | tee out.txt'],
        ['sed -i', "(cd terraform && pwd); sed -i 's/a/b/' out.txt"],
        ['cp', '(cd terraform && pwd); cp in.txt out.txt'],
        ['mv', '(cd terraform && pwd); mv in.txt out.txt'],
        ['apply_patch', "(cd terraform && pwd); apply_patch <<'EOF'\n*** Begin Patch\n*** Add File: out.txt\n+x\n*** End Patch\nEOF"],
        ['a redirect after a cd in a pipeline stage', 'cd terraform | cat; printf x > out.txt'],
        ['a redirect after a cd in $( )', 'd=$(cd terraform && pwd); printf x > out.txt'],
    ])("a subshell's cd does not move %s after it", (_name, command) => {
        expect(evaluateBashCommand(command, { skipGate: true, cwd: '/repo' }).action).toBe('allow');
    });

    test.each([
        ['a redirect inside the subshell', '(cd terraform && printf x > main.tf)', 'main.tf'],
        ['a redirect after the subshell, past a cd of its own', '(cd /tmp); cd terraform && printf x > main.tf', 'main.tf'],
        ['a write inside $( ) after a cd there', 'echo "$(cd .git && echo x > config)"', 'config'],
    ])('a cd still counts for %s', (_name, command, path) => {
        expect(evaluateBashCommand(command, { skipGate: true, cwd: '/repo' }).reason).toBe(`file-protection — '${path}' is protected from automated edits.`);
    });

    test('a line whose writes the parser cannot read is refused', () => {
        const v = evaluateBashCommand('{ '.repeat(20000) + 'echo x; ' + '} '.repeat(20000) + '> .env', { skipGate: true, cwd: '/tmp' });
        expect(v.action).toBe('block');
        expect(v.reason).toMatch(/can't read/);
    });

    test('cp run by find -exec', () => {
        const v = evaluateBashCommand('find /tmp/staged -name x -exec cp {} .env \\;', { skipGate: true, cwd: '/tmp' });
        expect(v.reason).toBe("find -exec runs a blocked command. file-protection — '.env' is protected from automated edits.");
    });

    test('a relative redirect is placed against the working directory', () => {
        const v = evaluateBashCommand('echo x > main.tf', { skipGate: true, cwd: '/repo/terraform' });
        expect(v.reason).toBe("file-protection — 'main.tf' is protected from automated edits.");
    });

    test('cp into an existing directory writes the source name there', () => {
        const v = evaluateBashCommand('cp /tmp/staged/.env config', { skipGate: true, cwd: root });
        expect(v.reason).toBe("file-protection — 'config/.env' is protected from automated edits.");
        expect(evaluateBashCommand('cp /tmp/staged/.env backup.txt', { skipGate: true, cwd: root }).action).toBe('allow');
    });

    test.each([
        ['a redirect to an ordinary file', 'echo hi > notes.txt'],
        ['stderr onto stdout, then /dev/null', 'echo x 2>&1 > /dev/null'],
        ['>&2', 'echo x >&2'],
        ['a build log', 'make 2> build.log'],
        ['reading the file', 'cat .env'],
        ['sed without -i', 'sed -n p .env'],
        ['sed output redirected elsewhere', "sed 's/a/b/' .env > notes.txt"],
        ['sed -i whose script names .env', "sed -i 's/.env/x/' README.md"],
        ['an allowed template', 'echo EXAMPLE= > .env.example'],
        ['.gitignore', 'echo node_modules >> .gitignore'],
        ['a heredoc that mentions .env', "cat > notes.txt <<'EOF'\nsee .env\nEOF"],
        ['a relative redirect after cd src', 'cd src && echo x > a.ts'],
        ['tee to an ordinary file', 'echo x | tee notes.txt'],
        ['dd to an ordinary file', 'echo x | dd of=out.bin status=none'],
        ['grep of the file into another', 'grep EXAMPLE .env > keys.txt'],
        ['cp of an ordinary file into a directory', 'cp notes.txt out/'],
        ['process substitutions', 'diff <(sort a.txt) <(sort b.txt) > d.txt'],
    ])('allows %s', (_name, command) => {
        expect(evaluateBashCommand(command, { skipGate: true, cwd: '/tmp' }).action).toBe('allow');
    });

    test('SKIP_FILE_PROTECTION=1 lets the write through', () => {
        process.env.SKIP_FILE_PROTECTION = '1';
        try {
            expect(evaluateBashCommand('echo EXAMPLE=1 > .env', { skipGate: true, cwd: '/tmp' }).action).toBe('allow');
            expect(evaluateBashCommand("sed -i 's/a/b/' .env", { skipGate: true, cwd: '/tmp' }).action).toBe('allow');
        } finally {
            delete process.env.SKIP_FILE_PROTECTION;
        }
    });
});

describe('shellCwdOf', () => {
    test.each<[string, { cwd?: unknown; tool_input?: Record<string, unknown> }, string]>([
        ['the hook cwd when the tool names no workdir', { cwd: '/workspace/agent/proj', tool_input: { command: 'ls' } }, '/workspace/agent/proj'],
        ['a relative workdir under the hook cwd', { cwd: '/workspace/agent/proj', tool_input: { workdir: 'sub' } }, '/workspace/agent/proj/sub'],
        ['an absolute workdir as given', { cwd: '/workspace/agent/proj', tool_input: { workdir: '/tmp/x' } }, '/tmp/x'],
        ['the hook cwd for an empty workdir', { cwd: '/workspace/agent/proj', tool_input: { workdir: '' } }, '/workspace/agent/proj'],
        ['the hook cwd for a workdir that is not text', { cwd: '/workspace/agent/proj', tool_input: { workdir: ['sub'] } }, '/workspace/agent/proj'],
    ])('%s', (_label, call, expected) => {
        expect(shellCwdOf(call)).toBe(expected);
    });

    test("the process's own directory when the hook gives no cwd", () => {
        expect(shellCwdOf({ tool_input: { workdir: 'sub' } })).toBe(join(process.cwd(), 'sub'));
    });
});
