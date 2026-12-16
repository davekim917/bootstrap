import { afterAll, afterEach, describe, expect, mock, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as realCore from './guards/block-destructive-core';
import * as realEmail from './guards/email-gate-core';

// `emailGateRequestContent` must build, byte for byte, the request this adapter stages for a gated email, and
// `claimedPeerReceipt` must join that request only for the same tool call.

type Verdict = Parameters<typeof realCore.emailGateRequestContent>[1];

const CORE = './guards/block-destructive-core';
const emailExports = { ...realEmail };
const coreExports = { ...realCore };
mock.module('./guards/email-gate-core', () => ({
    ...emailExports,
    evaluateEmailSend: (command: string, env: Parameters<typeof realEmail.evaluateEmailSend>[1]) =>
        emailExports.evaluateEmailSend(command, { signaturesDir, ...env }),
}));
const EMAIL_CORE = './guards/email-gate-core';
const REQUEST_ID = 'gate-test-id';

// A sender on file, so the core can mark a send pure or give its whole text: production reads a fixed host path.
const root = mkdtempSync(join(tmpdir(), 'gate-peer-'));
const accounts = join(root, 'accounts');
const signaturesDir = join(root, 'email-signatures');
mkdirSync(accounts);
mkdirSync(signaturesDir);
afterAll(() => {
    rmSync(root, { recursive: true, force: true });
    mock.module('./guards/email-gate-core', () => emailExports);
    mock.module(CORE, () => coreExports);
});
const token = '{"refresh_token":"example-co"}';
writeFileSync(join(accounts, 'example-co.json'), token);
writeFileSync(join(signaturesDir, 'identities.json'), JSON.stringify({
    [createHash('sha256').update(token).digest('hex')]: { account: 'example-co', mailbox: 'team@example.com' },
}));

const CREDS = `export GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE=${accounts}/example-co.json`;
const SEND = ['gws', 'gmail', '+send'].join(' ');
const withBody = (body: string, flags = '') => `${CREDS}\nBODY=$(cat <<'EOF'\n${body}\nEOF\n)\n${SEND} --to pat@example.com --subject Hi --body "$BODY"${flags}`;

const BODY_FROM_FILE = `${CREDS}\nBODY=$(cat /workspace/notes/reply.txt)\n${SEND} --to pat@example.com --subject Hi --body "$BODY"`;

const SENDS: Record<string, string> = {
    'heredoc body, pure': withBody('Can you confirm the file works?'),
    'heredoc body, cut, cc': withBody(Array.from({ length: 30 }, (_, i) => `Line ${i} of the weekly notes, kept short.`).join('\n'), ' --cc lee@example.com'),
    'heredoc body, too long for the card': withBody(Array.from({ length: 400 }, (_, i) => `Row ${i} of a long export that no card holds.`).join('\n')),
    'heredoc body, html': withBody(`${realEmail.FORMATTED_WRAPPER}<p>Hi Pat,</p><p>Can you confirm the file works?</p></div>`, ' --html'),
    'quoted body variable': `${CREDS}\nBODY='Hi Pat,\n\nCan you confirm the file works?'\n${SEND} --to pat@example.com --subject Hi --body "$BODY"`,
    'inline body': `${CREDS}\n${SEND} --to pat@example.com --subject Hi --body 'Can you confirm the file works?'`,
    'prefixed credentials': `GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE=${accounts}/example-co.json ${SEND} --to pat@example.com --subject Hi --body 'Short note.'`,
    'config dir beside credentials': `GOOGLE_WORKSPACE_CLI_CONFIG_DIR=${root}/send-1 GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE=${accounts}/example-co.json ${SEND} --to pat@example.com --subject Hi --body 'Short note.'`,
};
const UNREAD_REPLY = `${CREDS}\nBODY='Thanks, confirmed.'\n${['gws', 'gmail', '+reply'].join(' ')} --message-id 18f0aa11bb22cc33 --body "$BODY"`;
const FORWARD = `${CREDS}\n${['gws', 'gmail', '+forward'].join(' ')} --message-id 18f0aa11bb22cc33 --to lee@example.com`;

async function stagedRequests(inNanoclaw = false) {
    const real = await import(CORE);
    const staged: Record<string, unknown>[] = [];
    mock.module(CORE, () => ({
        ...real,
        ...(inNanoclaw ? { IS_NANOCLAW: true } : {}),
        writeGateRequest: (...args: Parameters<typeof real.writeGateRequest>): string => {
            staged.push(JSON.parse(real.gateRequestContent(REQUEST_ID, ...args)));
            return REQUEST_ID;
        },
        pollDeliveredSteps: function* (): Generator<number, 'approved', void> {
            return 'approved';
        },
        claimGateRequest: (): { owner: true } => ({ owner: true }),
        publishGateClaim: (): void => {},
    }));
    return { staged, core: await import(CORE), evaluate: (await import(EMAIL_CORE)).evaluateEmailSend, guard: await import('./guard-policy') };
}

/** Runs each send through the adapter's own dispatch as one Bash tool call, and keeps the verdict it was judged by. */
async function stage(commands: string[], toolUseId: string | undefined) {
    const { staged, core, evaluate, guard } = await stagedRequests(true);
    const verdicts: Verdict[] = [];
    for (const command of commands) {
        const call = { tool_name: 'Bash', tool_input: { command }, ...(toolUseId ? { tool_use_id: toolUseId } : {}) };
        const decided = guard.decideToolCall(call, 'hand-off');
        if (decided.action !== 'allow') throw new Error(`not approved through its card: ${command.slice(0, 80)}`);
        verdicts.push(evaluate(command, { isScheduledTask: false }) as Verdict);
    }
    return { staged, verdicts, core };
}

describe('the email card this adapter stages is the one the in-tree Codex hook would file', () => {
    afterEach(() => {
        mock.restore();
    });

    test('for the same tool call the exported request is the staged one, byte for byte, and joins it, in every send form above', async () => {
        const names = Object.keys(SENDS);
        const commands = Object.values(SENDS);
        const { staged, verdicts, core } = await stage(commands, 'call-1');
        expect(staged).toHaveLength(commands.length);
        expect(verdicts.some(v => v.pureSend === true)).toBe(true);
        expect(verdicts.some(v => typeof v.fullSummary === 'string')).toBe(true);
        expect(verdicts.some(v => typeof v.wholeEmail === 'string' && (v.fullSummary?.length ?? 0) > 2400)).toBe(true);
        const joined = staged.map((peer, i) => {
            const own = core.emailGateRequestContent(REQUEST_ID, verdicts[i], commands[i], 'call-1', undefined, peer.deadlineAt as number);
            return [names[i], own === JSON.stringify(peer), core.claimedPeerReceipt(JSON.stringify(peer), REQUEST_ID, own) === core.gateReceiptOf(own)];
        });
        expect(joined).toEqual(names.map(name => [name, true, true]));
    });

    test.each([['a body read from a file', BODY_FROM_FILE], ['a forward, whose original the card cannot show', FORWARD], ['a reply whose original cannot be read', UNREAD_REPLY]])('%s is refused by the verdict both hooks share, so neither files a card', async (_name, command) => {
        const { guard, evaluate } = await stagedRequests(true);
        const email = guard.emailReason(command);
        expect(email.action === 'gate' && typeof email.deny === 'string').toBe(true);
        expect(typeof (evaluate(command, { isScheduledTask: false }) as { deny?: unknown }).deny).toBe('string');
    });

    test("the adapter's own call carries the tool call id to the card it stages", async () => {
        const command = SENDS['heredoc body, pure'];
        const { staged, guard, evaluate, core } = await stagedRequests(true);
        const verdict = guard.decideToolCall({ tool_name: 'Bash', tool_input: { command }, tool_use_id: 'call-1' }, 'hand-off');
        expect(verdict).toEqual({ action: 'allow' });
        expect(staged).toHaveLength(1);
        const own = core.emailGateRequestContent(REQUEST_ID, evaluate(command, { isScheduledTask: false }) as Verdict, command, 'call-1', undefined, staged[0].deadlineAt as number);
        expect(core.peerReceipt(JSON.stringify(staged[0]), own)).toBe(core.gateReceiptOf(own));
    });

    test("a peer that filed its own deadline still joins, and the answer is bound to the peer's request", async () => {
        const command = SENDS['heredoc body, pure'];
        const { staged, verdicts, core } = await stage([command], 'call-1');
        const own = core.emailGateRequestContent(REQUEST_ID, verdicts[0], command, 'call-1', undefined, (staged[0].deadlineAt as number) + 1234);
        expect(typeof staged[0].deadlineAt).toBe('number');
        expect(core.claimedPeerReceipt(JSON.stringify(staged[0]), REQUEST_ID, own)).toBe(core.gateReceiptOf(JSON.stringify(staged[0])));
    });

    test('a card staged for another tool call is not joined', async () => {
        const command = SENDS['heredoc body, pure'];
        const { staged, verdicts, core } = await stage([command], 'call-1');
        expect(core.claimedPeerReceipt(JSON.stringify(staged[0]), REQUEST_ID, core.emailGateRequestContent(REQUEST_ID, verdicts[0], command, 'call-2'))).toBeNull();
    });

    test('a request with no tool call, as staged before this change, is not joined', async () => {
        const command = SENDS['heredoc body, pure'];
        const { staged, verdicts, core } = await stage([command], 'call-1');
        const { toolUseId: _dropped, ...withoutCall } = staged[0];
        expect(core.claimedPeerReceipt(JSON.stringify(withoutCall), REQUEST_ID, core.emailGateRequestContent(REQUEST_ID, verdicts[0], command, 'call-1'))).toBeNull();
    });

    test('a tool call adds one field after the rest, so a reader of the named fields sees the same request', () => {
        const card = { pureSend: true, fullSummary: 'whole', wholeEmail: 'all of it' };
        const before = realCore.gateRequestContent(REQUEST_ID, 'Email send to pat@example.com', 'summary', 'cmd', 'request_bash_gate', card);
        const after = realCore.gateRequestContent(REQUEST_ID, 'Email send to pat@example.com', 'summary', 'cmd', 'request_bash_gate', card, 'call-1');
        expect(after).toBe(`${before.slice(0, -1)},"toolUseId":"call-1"}`);
    });

    test('with no tool call the staged request is the one staged before this change', async () => {
        const { staged } = await stage(Object.values(SENDS), undefined);
        for (const peer of staged) expect('toolUseId' in peer).toBe(false);
    });
});

describe('a Slack post in NanoClaw', () => {
    afterEach(() => {
        mock.restore();
    });

    test("as a listed OneCLI identity mapped to someone other than the workgroup's person it is refused before any card is staged", async () => {
        const scopeFile = join(root, 'send-scope.json');
        writeFileSync(scopeFile, JSON.stringify({ slack: { workgroups: [{ id: 'acme', person: 'pat' }], onecliAgents: [{ id: 'ag-acme', person: 'lee' }] } }));
        const saved = process.env.BOOTSTRAP_SEND_SCOPE_FILE;
        const savedWorkgroup = process.env.NANOCLAW_WORKGROUP_ID;
        process.env.BOOTSTRAP_SEND_SCOPE_FILE = scopeFile;
        process.env.NANOCLAW_WORKGROUP_ID = 'acme';
        try {
            const { staged, guard } = await stagedRequests(true);
            const command = `onecli run --agent ag-acme -- curl https://slack.com/api/chat.postMessage --json '{"channel":"C1","text":"Numbers are in."}'`;
            const verdict = guard.decideToolCall({ tool_name: 'Bash', tool_input: { command }, tool_use_id: 'call-1' }, 'hand-off');
            expect(verdict).toEqual({ action: 'deny', reason: expect.stringContaining('posts as the OneCLI identity `ag-acme`') });
            expect(staged).toHaveLength(0);
        } finally {
            if (saved === undefined) delete process.env.BOOTSTRAP_SEND_SCOPE_FILE;
            else process.env.BOOTSTRAP_SEND_SCOPE_FILE = saved;
            if (savedWorkgroup === undefined) delete process.env.NANOCLAW_WORKGROUP_ID;
            else process.env.NANOCLAW_WORKGROUP_ID = savedWorkgroup;
        }
    });
});
