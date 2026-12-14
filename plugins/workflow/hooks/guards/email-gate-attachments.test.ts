import { afterAll, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { createHash } from 'crypto';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { evaluateEmailSend, FORMATTED_WRAPPER } from './email-gate-core';

const root = mkdtempSync(join(tmpdir(), 'gws-attach-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const agent = join(root, 'agent');
const shared = join(root, 'workgroup', 'artifacts', 'spring-budget');
mkdirSync(join(agent, 'send'), { recursive: true });
mkdirSync(join(agent, 'folder'));
mkdirSync(shared, { recursive: true });
const SHEET = 'Spring budget - comparisons to confirm.xlsx';
writeFileSync(join(shared, SHEET), 'sheet');
writeFileSync(join(agent, 'send', SHEET), 'sheet');
writeFileSync(join(agent, 'empty.txt'), '');
writeFileSync(join(agent, 'locked.txt'), 'locked');
chmodSync(join(agent, 'locked.txt'), 0o000);
symlinkSync(join(shared, SHEET), join(agent, 'linked.xlsx'));
symlinkSync(join(agent, 'send', SHEET), join(agent, 'linked-inside.xlsx'));
mkdirSync(join(agent, 'deep', 'er'), { recursive: true });
writeFileSync(join(agent, 'deep', 'x.txt'), 'x');
symlinkSync(join(agent, 'deep', 'er'), join(agent, 'up'));
mkdirSync(join(agent, 'deep', 'cwd-target'));
writeFileSync(join(agent, 'deep', 'cwd-target', 'f.txt'), 'f');
symlinkSync(join(agent, 'deep', 'cwd-target'), join(root, 'cwd-link'));
writeFileSync(join(agent, 'big-a.bin'), '');
truncateSync(join(agent, 'big-a.bin'), 13 * 1024 * 1024);
writeFileSync(join(agent, 'big-b.bin'), '');
truncateSync(join(agent, 'big-b.bin'), 13 * 1024 * 1024);
// The host's record of the mailbox the credentials read, and no signature for it.
const signaturesDir = join(root, 'signatures');
mkdirSync(join(root, 'accounts'));
mkdirSync(signaturesDir);
const CREDS_BYTES = '{"refresh_token":"example-co"}';
writeFileSync(join(root, 'accounts', 'example-co.json'), CREDS_BYTES);
writeFileSync(join(signaturesDir, 'identities.json'), JSON.stringify({ [createHash('sha256').update(CREDS_BYTES).digest('hex')]: { account: 'example-co', mailbox: 'team@example.com' } }));
const ENV = { isScheduledTask: false, cwd: agent, signaturesDir };

// The shape of the send the gate carded on 11-18 and gws then refused: a credentials export, a formatted body, and a
// helper send with one `-a`, its output trimmed.
const send = (...attachments: string[]) => [
    `export GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE=${join(root, 'accounts', 'example-co.json')}`,
    "BODY=$(cat <<'EOF'",
    FORMATTED_WRAPPER,
    '<p>Hi Dana, Ray,</p>',
    '<ul>',
    '<li>The comparisons. Confirm or swap each one.</li>',
    '</ul>',
    '</div>',
    'EOF',
    ')',
    `gws gmail +send --to "dana@example.org,ray@example.org" --cc "lee@example.com" --subject "Spring budget: comparisons to confirm" --body "$BODY" --html ${attachments.map(a => `-a "${a}"`).join(' ')} --format json 2>&1 | tail -8`,
].join('\n');
const refusal = (...attachments: string[]) => evaluateEmailSend(send(...attachments), ENV).deny;

describe('evaluateEmailSend — an attachment gws would refuse is refused before any card', () => {
    test('the 11-18 send, attaching a file outside the directory the command runs in, is refused with how to fix it', () => {
        const v = evaluateEmailSend(send(join(shared, SHEET)), ENV);
        expect(v.action).toBe('gate');
        expect(v.deny).toContain('outside that directory');
        expect(v.deny).toContain(`(\`${agent}\`)`);
        expect(v.deny).toContain(`mkdir -p send && cp '${join(shared, SHEET)}' send/`);
        expect([v.pureSend, v.fullSummary]).toEqual([undefined, undefined]);
    });

    test('each file gws refuses is refused, naming why', () => {
        const big = join(agent, 'big-a.bin');
        for (const [attachments, why] of [
            [['../workgroup/artifacts/spring-budget/' + SHEET], 'outside that directory'],
            [['linked.xlsx'], `resolves to \`${join(shared, SHEET)}\`, outside that directory`],
            [['missing.xlsx'], 'it does not exist'],
            [['missing/../send/' + SHEET], 'it does not exist'],
            [['up/x.txt'], 'it does not exist'],
            [['folder'], 'it is not a regular file'],
            [['empty.txt'], 'it is empty'],
            [[`send/${SHEET}`, join(shared, SHEET)], `\`${join(shared, SHEET)}\``],
            [[big, join(agent, 'big-b.bin')], 'more than 25 MiB'],
            [['send/report‮.xlsx'], 'direction-changing character'],
        ] as Array<[string[], string]>) {
            expect([attachments, refusal(...attachments)?.includes(why)]).toEqual([attachments, true]);
        }
    });

    test('a file only root could read is refused when the hook cannot read it either', () => {
        const unreadable = process.getuid?.() !== 0;
        expect(refusal('locked.txt')?.includes('it cannot be read') ?? false).toBe(unreadable);
    });

    test('standalone sends keep their existing attachment approval behavior', () => {
        const standalone = { ...ENV, nativeApproval: true };
        for (const attachments of [[`send/${SHEET}`], [join(agent, 'send', SHEET)], [join(agent, 'big-a.bin')],
            // gws resolves `..` after a symlink from where the link points.
            ['up/../x.txt']]) {
            expect([attachments, evaluateEmailSend(send(...attachments), standalone).deny]).toEqual([attachments, undefined]);
        }
        // From a symlinked cwd, `..` climbs from the directory the link points to, which has another parent.
        const viaLinkedCwd = evaluateEmailSend(send('../cwd-target/f.txt'), { ...standalone, cwd: join(root, 'cwd-link') });
        expect(viaLinkedCwd.deny).toBeUndefined();
        for (const cwd of [undefined, 'relative/dir', join(root, 'gone')]) {
            const v = evaluateEmailSend(send(join(shared, SHEET)), { ...standalone, cwd });
            expect([cwd, v.action, v.deny]).toEqual([cwd, 'gate', undefined]);
        }
    });

    test('a link whose target has another name is refused, since the recipient sees that other name', () => {
        expect(refusal('linked-inside.xlsx')).toBe('Email send refused: an attachment path is a link to a file with another name, and the recipient sees that other name. Attach the file by its own path.');
    });

    test('a scheduled send and a draft upload still require an immutable attachment', () => {
        const file = join(agent, 'send', SHEET);
        expect(evaluateEmailSend(send(file), { ...ENV, isScheduledTask: true }).deny).toContain('verified read-only attachment');
        const draft = send(file).replace(' --format json', ' --draft --format json');
        expect(evaluateEmailSend(draft, ENV).deny).toContain('verified read-only attachment');
    });

    test('sniffs an HTML page labeled as a PDF', () => {
        const file = join(agent, 'misnamed.pdf');
        writeFileSync(file, '\ufeff\n<!-- report -->\n<!DOCTYPE HTML><body>Page</body>');
        expect(refusal(file)).toContain('(HTML content) needs a verified read-only attachment');
    });

    test.each(['.html', '.htm', '.zip', '.pdf', '.txt'])('requires an exact host-prepared %s before Gmail can send', suffix => {
        const plain = join(agent, `ordinary${suffix}`);
        writeFileSync(plain, 'unchecked attachment');
        expect(refusal(plain)).toContain('needs a verified read-only attachment');
        expect(evaluateEmailSend(send(plain), { ...ENV, isScheduledTask: true }).deny).toContain('needs a verified');

        const hostRoot = join(agent, `host-proof-${suffix.slice(1)}`);
        const id = 'msg-example';
        const preparedDir = join(hostRoot, `email-attachment-${id}`);
        mkdirSync(preparedDir, { recursive: true });
        const prepared = join(preparedDir, `report${suffix}`);
        const bytes = 'approved attachment bytes';
        writeFileSync(prepared, bytes);
        const env = {
            ...ENV,
            attachmentProof: {
                hostRoot,
                readMountInfo: () => `30 20 0:44 / ${hostRoot} ro,relatime - ext4 /source rw`,
            },
        };
        const db = new Database(join(hostRoot, 'inbound.db'));
        try {
            db.run('CREATE TABLE delivered (message_out_id TEXT PRIMARY KEY, status TEXT, gate_receipt TEXT)');
            expect(evaluateEmailSend(send(prepared), env).deny).toContain('needs a verified');
            const sha = createHash('sha256').update(bytes).digest('hex');
            const binding = createHash('sha256').update(JSON.stringify([prepared, sha])).digest('hex');
            db.query('INSERT INTO delivered VALUES (?, ?, ?)').run(id, 'delivered', `email-attachment-v1:${binding}`);
            expect(evaluateEmailSend(send(prepared), env)).toMatchObject({ action: 'gate', pureSend: true });
            expect(evaluateEmailSend(send(prepared), { ...env, isScheduledTask: true })).toEqual({ action: 'allow' });
            expect(evaluateEmailSend(send(prepared), {
                ...env, attachmentProof: { ...env.attachmentProof, readMountInfo: () => '' },
            }).deny).toContain('needs a verified');
            writeFileSync(prepared, 'changed after the host check');
            expect(evaluateEmailSend(send(prepared), env).deny).toContain('needs a verified');
        } finally {
            db.close();
        }
    });
});
