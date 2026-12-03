import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// An email send a NanoClaw card shows without its command: credentials whose mailbox the host has recorded, a plain
// body, and no signature on file. An adapter passes the gate no records directory, so a suite that needs such a send
// swaps in an email core whose evaluateEmailSend reads these records unless a test names its own.
const root = mkdtempSync(join(tmpdir(), 'email-send-fixture-'));
process.on('exit', () => rmSync(root, { recursive: true, force: true }));
const records = join(root, 'records');
mkdirSync(records);
mkdirSync(join(root, 'accounts'));
const credentials = join(root, 'accounts', 'team.json');
const bytes = '{"refresh_token":"fixture"}';
writeFileSync(credentials, bytes);
writeFileSync(join(records, 'identities.json'), JSON.stringify({
    [createHash('sha256').update(bytes).digest('hex')]: { account: 'team', mailbox: 'team@example.com' },
}));

export const CARDED_EMAIL_SEND =
    `export GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE=${credentials}\ngws gmail +send --to a@example.com --subject hi --body ok`;

type EvaluateEmailSend = (command: string, env: { signaturesDir?: string }) => unknown;

export function withHostRecords<T extends { evaluateEmailSend: EvaluateEmailSend }>(core: T): T {
    return { ...core, evaluateEmailSend: (command: string, env: { signaturesDir?: string }) => core.evaluateEmailSend(command, { ...env, signaturesDir: env.signaturesDir ?? records }) };
}
