import { afterEach, describe, expect, mock, test } from 'bun:test';

import * as realCore from './guards/block-destructive-core';
import * as realEmail from './guards/email-gate-core';

const CORE = './guards/block-destructive-core';
const EMAIL = './guards/email-gate-core';
const REAL_CORE = { ...realCore };
const REAL_EMAIL = { ...realEmail };
const NO_ANSWER = "No answer came in time, so this email has not been sent. Don't retry, don't send it another way, and don't ask the person again. If its card is still open, a message here will say so, and another will bring the answer. If no message comes, the card has closed: say in your reply that the email was not sent.";

/** What an agent on this adapter reads when nobody answers the card for `call`. */
async function unanswered(call: { tool_name: string; tool_input: Record<string, unknown> }): Promise<string> {
    mock.module(CORE, () => ({
        ...REAL_CORE,
        IS_NANOCLAW: true,
        runEmailGate: () => 'timeout',
        runNanoclawGate: () => 'timeout',
        runSendGate: () => 'timeout',
        evaluateSlackPost: (command: string) =>
            command.startsWith('post-note') ? { action: 'gate', label: 'Slack post', summary: 'A note.' } : { action: 'allow' },
    }));
    mock.module(EMAIL, () => ({
        ...REAL_EMAIL,
        evaluateEmailSend: (command: string) =>
            command.startsWith('gws gmail') ? { action: 'gate', label: 'Email send', pureSend: true } : { action: 'allow' },
    }));
    const { decideToolCall } = await import('./guard-policy');
    const verdict = decideToolCall(call, 'hand-off');
    if (verdict.action !== 'deny') throw new Error('expected a denial');
    return verdict.reason;
}

describe('what an agent reads when its card got no answer in time', () => {
    afterEach(() => {
        mock.module(CORE, () => REAL_CORE);
        mock.module(EMAIL, () => REAL_EMAIL);
    });

    test.each([
        ['a gws send', { tool_name: 'Bash', tool_input: { command: 'gws gmail +send --to pat@example.com' } }],
        ['a native email tool', { tool_name: 'mcp__gmail__send_email', tool_input: { to: 'pat@example.com', body: 'Hi' } }],
    ])('%s: the email text', async (_what, call) => {
        expect(await unanswered(call)).toEndWith(` — ${NO_ANSWER}`);
    });

    test.each([
        ['a destructive command', 'terraform destroy'],
        ['a Slack post', 'post-note hello'],
    ])('%s: the text every other gate has', async (_what, command) => {
        expect(await unanswered({ tool_name: 'Bash', tool_input: { command } })).toEndWith(
            ' — Timed out waiting for user approval. Do not retry.',
        );
    });
});
