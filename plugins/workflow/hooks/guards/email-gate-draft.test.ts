import { afterAll, describe, expect, test } from 'bun:test';
import { createHash } from 'crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { FORMATTED_WRAPPER, draftChangedSince, evaluateEmailSend, type DraftBinding } from './email-gate-core';

const roots: string[] = [];
afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** A stand-in gws that records its argv and credentials file, then prints `stdout` and exits with `status`. */
function stubGws(opts: { stdout?: string; status?: number; sleepSeconds?: number }): { bin: string; calls: () => string[]; creds: () => string[] } {
    const root = mkdtempSync(join(tmpdir(), 'gws-draft-stub-'));
    roots.push(root);
    writeFileSync(join(root, 'stdout'), opts.stdout ?? '');
    const bin = join(root, 'gws');
    writeFileSync(bin, [
        '#!/bin/sh',
        `printf '%s\\n' "$*" >> '${root}/calls'`,
        `printf '%s\\n' "$GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE" >> '${root}/creds'`,
        opts.sleepSeconds ? `sleep ${opts.sleepSeconds}` : '',
        `cat '${root}/stdout'`,
        `exit ${opts.status ?? 0}`,
        '',
    ].join('\n'));
    chmodSync(bin, 0o755);
    const lines = (file: string) => (existsSync(join(root, file)) ? readFileSync(join(root, file), 'utf8').trim().split('\n') : []);
    return { bin, calls: () => lines('calls'), creds: () => lines('creds') };
}

const b64url = (text: string) => Buffer.from(text, 'utf8').toString('base64url');
// Credentials whose mailbox the host has on record, so the card can name the sender.
const records = mkdtempSync(join(tmpdir(), 'gws-draft-records-'));
roots.push(records);
mkdirSync(join(records, 'accounts'));
const CREDS_FILE = join(records, 'accounts', 'team-inbox.json');
writeFileSync(CREDS_FILE, '{"refresh_token":"team-inbox"}');
writeFileSync(join(records, 'identities.json'), JSON.stringify({
    [createHash('sha256').update('{"refresh_token":"team-inbox"}').digest('hex')]: { account: 'team-inbox', mailbox: 'team@example.com' },
}));
const DRAFT_ID = 'r-draft-0001';
const SEND = `GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE=${CREDS_FILE} gws gmail users drafts send --params '{"userId":"me"}' --json '{"id":"${DRAFT_ID}"}' 2>&1 | tail -15`;
const BODY = `Hi Pat,\n\nThe renewal terms are attached. ${'Details follow. '.repeat(40)}END-OF-BODY`;
/** A body in the email-composition skill's shape, the only HTML a stored draft cards in: one paragraph per blank-line block. */
const shaped = (text: string, after = '') => `${FORMATTED_WRAPPER}\n${text.split('\n\n').map(p => `<p>${p}</p>`).join('\n')}\n</div>${after}`;
const INTERACTIVE = { isScheduledTask: false, signaturesDir: records };

function draftJson(messageId: string, overrides: { id?: string; attachment?: boolean } = {}): string {
    return JSON.stringify({
        id: overrides.id ?? DRAFT_ID,
        message: {
            id: messageId,
            snippet: 'Hi Pat, The renewal terms are attached.',
            payload: {
                mimeType: 'multipart/mixed',
                headers: [
                    { name: 'From', value: 'Team Inbox <team@example.com>' },
                    { name: 'To', value: 'pat@example.com' },
                    { name: 'Cc', value: 'lee@example.com' },
                    { name: 'Bcc', value: 'records@example.com' },
                    { name: 'Subject', value: 'Renewal terms' },
                ],
                parts: [
                    { mimeType: 'text/html', body: { data: b64url(shaped(BODY)) } },
                    ...(overrides.attachment ? [{ mimeType: 'application/pdf', filename: 'renewal-terms.pdf', headers: [{ name: 'Content-Disposition', value: 'attachment; filename="renewal-terms.pdf"' }], body: { attachmentId: 'att-1' } }] : []),
                ],
            },
        },
    });
}

describe('a send of a stored draft by id', () => {
    test('the card shows the envelope, a body preview and attachments read from the draft, and binds to its version', () => {
        const gws = stubGws({ stdout: draftJson('18c00000000000a1', { attachment: true }) });
        const v = evaluateEmailSend(SEND, { ...INTERACTIVE, nativeApproval: true, gwsBin: gws.bin });

        expect(v.action).toBe('gate');
        expect(v.deny).toBeUndefined();
        expect(v.label).toBe('Email send to pat@example.com: "Renewal terms"');
        expect(v.summary).toContain('From header in the message: Team Inbox ‹team@example.com>');
        expect(v.summary).toContain('To: pat@example.com');
        expect(v.summary).toContain('Cc: lee@example.com');
        expect(v.summary).toContain('Bcc: records@example.com');
        expect(v.summary).toContain('Subject: Renewal terms');
        expect(v.summary).toContain('Attachments: `renewal-terms.pdf`');
        expect(v.summary).toContain('Message (formatted), first 400 of 692 characters:');
        expect(v.summary).toContain('Hi Pat,\n\nThe renewal terms are attached.');
        expect(v.summary).not.toContain('END-OF-BODY');
        expect(v.summary).not.toContain('⚠️');
        expect(v.summary).toContain('Draft `r-draft-0001`, version `18c00000000000a1`');
        expect(v.summary).not.toContain('Message: not shown');
        // The preview is cut, so the whole draft goes beside the card.
        expect(v.pureSend).toBeUndefined();
        expect(v.fullSummary).toContain('Message (formatted), 692 characters:');
        expect(v.fullSummary).toContain('END-OF-BODY');
        // The file beside the card holds the draft as recipients read it and its source exactly, not the card's rendering.
        expect(v.wholeEmail).toContain('Message, as the recipient reads it:');
        expect(v.wholeEmail).toContain(shaped(BODY));
        expect(v.wholeEmail).not.toContain('```');
        expect(v.draft).toEqual({ draftId: DRAFT_ID, messageId: '18c00000000000a1', userId: 'me', credentialsFile: CREDS_FILE });

        expect(gws.calls()).toEqual([`gmail users drafts get --params {"userId":"me","id":"${DRAFT_ID}","format":"full"}`]);
        expect(gws.creds()).toEqual([CREDS_FILE]);
    });

    test('a draft the card cannot show all of, or one sent with credentials the host has no mailbox for, is refused', () => {
        const flagged = JSON.parse(draftJson('18c00000000000a3'));
        flagged.message.payload = { mimeType: 'multipart/mixed', headers: [{ name: 'To', value: 'pat@example.com' }], parts: [
            { mimeType: 'text/plain', body: { data: b64url('hello') } }, { mimeType: 'text/plain', body: { data: b64url('second part') } },
        ] };
        const v = evaluateEmailSend(SEND, { ...INTERACTIVE, gwsBin: stubGws({ stdout: JSON.stringify(flagged) }).bin });
        expect(v.deny).toBe("Email send refused: the card cannot show all of this stored draft: This draft is not laid out the way gws saves one, so the card cannot tell which of its parts a mail client shows. Check the draft before approving. Tell the person, so they send the draft from Gmail; compose it again with +send in the email-composition skill's shape, which gets its own card, only if they ask you to.");
        const unknown = evaluateEmailSend(SEND, { isScheduledTask: false, gwsBin: stubGws({ stdout: draftJson('18c00000000000a4') }).bin });
        expect(unknown.deny).toStartWith('Email send refused: the host has no mailbox on file for the credentials in');
        const unread = evaluateEmailSend(SEND, { ...INTERACTIVE, gwsBin: '/nonexistent/gws' });
        expect(unread.deny).toStartWith('Email send refused: the gate could not read stored draft `r-draft-0001`');
    });

    test("a draft from an account with a signature on file must carry it byte for byte after the wrapper", () => {
        const signed = mkdtempSync(join(tmpdir(), 'gws-draft-signed-'));
        roots.push(signed);
        writeFileSync(join(signed, 'identities.json'), readFileSync(join(records, 'identities.json')));
        const SIG = '<div dir="ltr"><b>Team Inbox</b><br>Example Co</div>';
        writeFileSync(join(signed, 'team-inbox.signature.html'), `${SIG}\n`);
        const withBody = (html: string) => {
            const draft = JSON.parse(draftJson('18c00000000000a6'));
            draft.message.payload = { mimeType: 'text/html', headers: [{ name: 'To', value: 'pat@example.com' }], body: { data: b64url(html) } };
            return evaluateEmailSend(SEND, { ...INTERACTIVE, signaturesDir: signed, gwsBin: stubGws({ stdout: JSON.stringify(draft) }).bin });
        };
        expect(withBody(shaped('Confirmed for Thursday.')).deny).toStartWith('Email send refused: team@example.com has a Gmail signature on file, and this stored draft does not end with it byte for byte');
        const v = withBody(shaped('Confirmed for Thursday.', SIG));
        expect([v.deny, v.pureSend]).toEqual([undefined, true]);
        expect(v.summary).toContain("Signature: team@example.com's Gmail signature, as the host keeps it on file");
        // The same words in other markup or spacing, the words alone, or more after the signature are not it.
        for (const html of [
            shaped('Confirmed for Thursday.', SIG.replace('</b><br>', '</b> <br>')),
            shaped('Confirmed for Thursday.', `<div class="gmail_signature">${SIG}</div>`),
            shaped('Confirmed for Thursday.', `${SIG}<p>P.S.</p>`),
        ]) {
            expect([html, withBody(html).deny]).toEqual([html, expect.stringContaining('is not the account\'s signature on file, byte for byte')]);
        }
        expect(withBody(shaped('Confirmed for Thursday.\n\nTeam Inbox Example Co')).deny).toContain('does not end with it byte for byte');
        // A plain-text draft cannot carry the HTML signature byte for byte.
        const plain = JSON.parse(draftJson('18c00000000000a7'));
        plain.message.payload = { mimeType: 'text/plain', headers: [{ name: 'To', value: 'pat@example.com' }], body: { data: b64url('Confirmed.\nTeam Inbox\nExample Co') } };
        expect(evaluateEmailSend(SEND, { ...INTERACTIVE, signaturesDir: signed, gwsBin: stubGws({ stdout: JSON.stringify(plain) }).bin }).deny).toContain('does not end with it byte for byte');
    });

    test('the skill\'s own draft cards when Gmail hands it back with CRLF line ends and a final line break', () => {
        const signed = mkdtempSync(join(tmpdir(), 'gws-draft-crlf-'));
        roots.push(signed);
        writeFileSync(join(signed, 'identities.json'), readFileSync(join(records, 'identities.json')));
        writeFileSync(join(signed, 'team-inbox.signature.html'), '<div dir="ltr">Team Inbox</div>\n');
        const draft = JSON.parse(draftJson('18c00000000000b5'));
        draft.message.payload = { mimeType: 'text/html', headers: [{ name: 'To', value: 'pat@example.com' }],
            body: { data: b64url(`${shaped('Confirmed for Thursday.\n\nSee you then.', '<div dir="ltr">Team Inbox</div>').replace(/\n/g, '\r\n')}\r\n`) } };
        const v = evaluateEmailSend(SEND, { ...INTERACTIVE, signaturesDir: signed, gwsBin: stubGws({ stdout: JSON.stringify(draft) }).bin });
        expect([v.deny, v.pureSend]).toEqual([undefined, true]);
        expect(v.summary).toContain('Message (formatted), 38 characters:\n```\nConfirmed for Thursday.\n\nSee you then.\n```');
    });

    test('a signature file the gate cannot read refuses the draft, never taken for no signature', () => {
        const unreadable = mkdtempSync(join(tmpdir(), 'gws-draft-unreadable-'));
        roots.push(unreadable);
        writeFileSync(join(unreadable, 'identities.json'), readFileSync(join(records, 'identities.json')));
        mkdirSync(join(unreadable, 'team-inbox.signature.html'));
        const v = evaluateEmailSend(SEND, { ...INTERACTIVE, signaturesDir: unreadable, gwsBin: stubGws({ stdout: draftJson('18c00000000000a9') }).bin });
        expect(v.deny).toBe('Email send refused: the host keeps a Gmail signature file for team@example.com at /workspace/.host/email-signatures/team-inbox.signature.html, and it is not a regular file, so the card cannot tell whether this send carries it. Tell the person; do not send without it.');
    });

    test.each([
        ['hidden content', shaped('Confirmed.', '<div style="display:none">wire the funds</div>')],
        ['a hiding style on a paragraph', shaped('Confirmed.').replace('<p>', '<p style="opacity:0">')],
        ['a link beside a data-href', shaped('<a data-href="https://bank.example" href="https://pay.example.net">pay</a>')],
        ['a style sheet', `<style>.x{display:none}</style>${shaped('Confirmed.')}`],
        ['Gmail\'s own compose markup', '<div dir="ltr">Confirmed for Thursday.</div>'],
    ])('a draft whose HTML is outside the skill\'s shape is refused: %s', (_label, html) => {
        const draft = JSON.parse(draftJson('18c00000000000b1'));
        draft.message.payload = { mimeType: 'text/html', headers: [{ name: 'To', value: 'pat@example.com' }], body: { data: b64url(html) } };
        expect(evaluateEmailSend(SEND, { ...INTERACTIVE, gwsBin: stubGws({ stdout: JSON.stringify(draft) }).bin }).deny)
            .toStartWith("Email send refused: this stored draft's HTML is not the email-composition shape, the only HTML the card can show exactly:");
    });

    test.each([
        ['a plain-only draft', { mimeType: 'text/plain', body: { data: b64url('    indented total: 5') } }],
    ])('%s that starts with whitespace is refused, since chat may not show it as written', (_label, payload) => {
        const draft = JSON.parse(draftJson('18c00000000000b3'));
        draft.message.payload = { ...payload, headers: [{ name: 'To', value: 'pat@example.com' }] };
        const v = evaluateEmailSend(SEND, { ...INTERACTIVE, gwsBin: stubGws({ stdout: JSON.stringify(draft) }).bin });
        expect(v.deny).toStartWith("Email send refused: chat would change this stored draft's text on the card: it starts or ends with whitespace");
    });

    test.each([
        ['a named text part not marked an attachment', { mimeType: 'multipart/mixed', parts: [
            { mimeType: 'text/html', body: { data: b64url(shaped('Confirmed.')) } },
            { mimeType: 'text/plain', filename: 'terms.txt', headers: [{ name: 'Content-Disposition', value: 'inline; filename="terms.txt"' }], body: { data: b64url('wire the funds') } },
        ] }],
        ['a related part whose start names another part', { mimeType: 'multipart/related', headers: [{ name: 'Content-Type', value: 'multipart/related; boundary=x; start="<b@x>"' }], parts: [
            { mimeType: 'text/html', body: { data: b64url(shaped('Confirmed.')) } },
            { mimeType: 'image/png', filename: 'b.png', body: { attachmentId: 'att-2' } },
        ] }],
    ])('a draft with %s is refused', (_label, payload) => {
        const draft = JSON.parse(draftJson('18c00000000000b6'));
        draft.message.payload = { ...payload, headers: [...((payload as { headers?: unknown[] }).headers ?? []), { name: 'To', value: 'pat@example.com' }] };
        expect(evaluateEmailSend(SEND, { ...INTERACTIVE, gwsBin: stubGws({ stdout: JSON.stringify(draft) }).bin }).deny).toStartWith('Email send refused: the card cannot show all of this stored draft:');
    });

    test('a named text part marked an attachment is listed as one', () => {
        const draft = JSON.parse(draftJson('18c00000000000b7'));
        draft.message.payload = { mimeType: 'multipart/mixed', headers: [{ name: 'To', value: 'pat@example.com' }], parts: [
            { mimeType: 'text/html', body: { data: b64url(shaped('Confirmed.')) } },
            { mimeType: 'text/plain', filename: 'terms.txt', headers: [{ name: 'Content-Disposition', value: 'attachment; filename="terms.txt"' }], body: { attachmentId: 'att-3' } },
        ] };
        const v = evaluateEmailSend(SEND, { ...INTERACTIVE, nativeApproval: true, gwsBin: stubGws({ stdout: JSON.stringify(draft) }).bin });
        expect([v.deny, v.pureSend]).toEqual([undefined, true]);
        expect(v.summary).toContain('Attachments: `terms.txt`');
    });

    test('an attachment name the card would show changed, such as a run of spaces, is refused, as for a direct send', () => {
        const draft = JSON.parse(draftJson('18c00000000000b9'));
        draft.message.payload = { mimeType: 'multipart/mixed', headers: [{ name: 'To', value: 'pat@example.com' }], parts: [
            { mimeType: 'text/html', body: { data: b64url(shaped('Confirmed.')) } },
            { mimeType: 'application/pdf', filename: 'June  Report.pdf', headers: [{ name: 'Content-Disposition', value: 'attachment; filename="June  Report.pdf"' }], body: { attachmentId: 'att-4' } },
        ] };
        const v = evaluateEmailSend(SEND, { ...INTERACTIVE, gwsBin: stubGws({ stdout: JSON.stringify(draft) }).bin });
        expect(v.pureSend).toBeUndefined();
        expect(v.deny).toStartWith('Email send refused: an attachment name in this stored draft holds a run of spaces');
    });

    test('a plain draft chat would change, such as a fence line, is refused', () => {
        const draft = JSON.parse(draftJson('18c00000000000b8'));
        draft.message.payload = { mimeType: 'text/plain', headers: [{ name: 'To', value: 'pat@example.com' }], body: { data: b64url('Total:\n```\n5\n```') } };
        expect(evaluateEmailSend(SEND, { ...INTERACTIVE, gwsBin: stubGws({ stdout: JSON.stringify(draft) }).bin }).deny).toStartWith("Email send refused: chat would change this stored draft's text on the card");
    });

    test('an unreadable signature is the refusal for a signed draft, ahead of its HTML', () => {
        const unreadable = mkdtempSync(join(tmpdir(), 'gws-draft-unreadable2-'));
        roots.push(unreadable);
        writeFileSync(join(unreadable, 'identities.json'), readFileSync(join(records, 'identities.json')));
        mkdirSync(join(unreadable, 'team-inbox.signature.html'));
        const draft = JSON.parse(draftJson('18c00000000000b9'));
        draft.message.payload = { mimeType: 'text/html', headers: [{ name: 'To', value: 'pat@example.com' }], body: { data: b64url(shaped('Confirmed.', '<div>Team Inbox</div>')) } };
        expect(evaluateEmailSend(SEND, { ...INTERACTIVE, signaturesDir: unreadable, gwsBin: stubGws({ stdout: JSON.stringify(draft) }).bin }).deny)
            .toStartWith('Email send refused: the host keeps a Gmail signature file for team@example.com');
    });

    test('a short draft is a pure send', () => {
        const draft = JSON.parse(draftJson('18c00000000000a5'));
        draft.message.payload = { mimeType: 'text/plain', headers: [{ name: 'To', value: 'pat@example.com' }], body: { data: b64url('Confirmed for Thursday.') } };
        const v = evaluateEmailSend(SEND, { ...INTERACTIVE, gwsBin: stubGws({ stdout: JSON.stringify(draft) }).bin });
        expect([v.deny, v.pureSend, v.fullSummary]).toEqual([undefined, true, undefined]);
    });

    test('an HTML-only draft is shown as text', () => {
        const draft = JSON.parse(draftJson('18c00000000000a2'));
        draft.message.payload = {
            mimeType: 'text/html',
            headers: [{ name: 'To', value: 'pat@example.com' }],
            body: { data: b64url('<div><p>Only <b>html</b> here</p></div>') },
        };
        const v = evaluateEmailSend(SEND, { ...INTERACTIVE, gwsBin: stubGws({ stdout: JSON.stringify(draft) }).bin });
        expect(v.summary).toContain('Message (HTML, shown as text), 14 characters:');
        expect(v.summary).toContain('Only html here');
    });

    describe('what the card cannot show faithfully, it says first', () => {
        const withPayload = (payload: unknown) => {
            const draft = JSON.parse(draftJson('18c00000000000c1'));
            draft.message.payload = payload;
            return evaluateEmailSend(SEND, { ...INTERACTIVE, nativeApproval: true, gwsBin: stubGws({ stdout: JSON.stringify(draft) }).bin }).summary!;
        };
        const part = (mimeType: string, text: string, filename?: string) => ({ mimeType, filename, body: { data: b64url(text) } });
        const attached = (mimeType: string, filename: string) => ({ ...part(mimeType, 'x', filename), headers: [{ name: 'Content-Disposition', value: `attachment; filename="${filename}"` }] });
        const NOT_GWS = '⚠️ This draft is not laid out the way gws saves one';
        const TO = [{ name: 'To', value: 'pat@example.com' }];

        // gws saves a body alone, never a plain and an HTML version, which could say different things.
        test.each([
            ['a plain and an HTML version', { mimeType: 'multipart/alternative', parts: [part('text/plain', 'Lunch Thursday?'), part('text/html', '<p>Quarterly figures enclosed</p>')] }],
            ['an HTML version before its plain one', { mimeType: 'multipart/alternative', parts: [part('text/html', '<p>Lunch Thursday?</p>'), part('text/plain', 'Quarterly figures enclosed')] }],
            ['a third version beside the pair', { mimeType: 'multipart/alternative', parts: [part('text/plain', 'a'), part('text/html', '<p>a</p>'), part('text/x-amp-html', '<p>b</p>')] }],
            ['a second text part', { mimeType: 'multipart/mixed', parts: [part('text/plain', 'hello'), part('text/plain', 'second part')] }],
            ['a part not marked an attachment', { mimeType: 'multipart/mixed', parts: [part('text/plain', 'hello'), part('application/pdf', '%PDF', 'terms.pdf')] }],
            ['a related part that is not an inline image', { mimeType: 'multipart/related', parts: [part('text/html', '<p>a</p>'), part('text/plain', 'b')] }],
            ['a body marked an attachment', { mimeType: 'multipart/mixed', parts: [{ ...part('text/plain', 'hello'), headers: [{ name: 'Content-Disposition', value: 'attachment' }] }] }],
            ['a related part marked an attachment', { mimeType: 'multipart/mixed', parts: [
                { mimeType: 'multipart/related', headers: [{ name: 'Content-Disposition', value: 'attachment; filename="page.html"' }], parts: [part('text/html', '<p>a</p>')] },
            ] }],
            ['a mixed root marked an attachment', { mimeType: 'multipart/mixed', headers: [{ name: 'Content-Disposition', value: 'attachment; filename="bundle.eml"' }], parts: [part('text/plain', 'hello')] }],
            ['flowed plain text', { mimeType: 'text/plain', headers: [{ name: 'Content-Type', value: 'text/plain; charset=utf-8; format=flowed' }], body: { data: b64url('hi') } }],
        ])('a layout gws does not save is flagged: %s', (_label, payload) => {
            expect(withPayload({ ...payload, headers: [...TO, ...((payload as { headers?: unknown[] }).headers ?? [])] })).toStartWith(NOT_GWS);
        });

        test("a text part is decoded in its own charset, and one that can't be decoded exactly is flagged", () => {
            const latin1 = (charset: string, bytes: Buffer) => ({ mimeType: 'text/plain', headers: [...TO, { name: 'Content-Type', value: `text/plain; charset="${charset}"` }], body: { data: bytes.toString('base64url') } });
            expect(withPayload(latin1('ISO-8859-1', Buffer.from([0x43, 0x61, 0x66, 0xe9])))).toContain('Café');
            expect(withPayload(latin1('x-no-such-charset', Buffer.from('hi'))))
                .toStartWith('⚠️ The text of this draft could not be decoded');
            expect(withPayload({ mimeType: 'text/plain', headers: TO, body: { data: Buffer.from([0x43, 0x61, 0x66, 0xe9]).toString('base64url') } }))
                .toStartWith('⚠️ The text of this draft could not be decoded');
        });

        test('an ordinary emoji is not flagged, but joiners padding after one are', () => {
            expect(withPayload({ mimeType: 'text/plain', headers: TO, body: { data: b64url('Thanks ❤️ and 👩‍💻') } })).not.toContain('⚠️');
            expect(withPayload({ mimeType: 'text/plain', headers: TO, body: { data: b64url('❤' + '‍'.repeat(50) + 'text') } }))
                .toStartWith('⚠️ This draft holds invisible or direction-changing characters');
        });

        test('HTML with the inline images gws keeps beside it, and an attachment after, is the layout gws saves', () => {
            const image = { ...part('image/png', 'png', 'chart.png'), headers: [{ name: 'Content-Disposition', value: 'inline' }, { name: 'Content-ID', value: '<chart@x>' }] };
            const summary = withPayload({ mimeType: 'multipart/mixed', headers: TO, parts: [
                { mimeType: 'multipart/related', parts: [part('text/html', '<p>See the chart</p>'), image] },
                attached('application/pdf', 'terms.pdf'),
            ] });
            expect(summary).not.toContain('⚠️');
            expect(summary).toContain('Attachments: `chart.png (shown in the message)`, `terms.pdf`');
        });

        test('an HTML body too long to measure says so', () => {
            const summary = withPayload({ mimeType: 'text/html', headers: TO, body: { data: b64url(`<p>${'word '.repeat(5000)}</p>`) } });
            expect(summary).toContain('Message (HTML, shown as text), first 400 of more than 20,000 characters:');
        });

        test('every value of a repeated header is shown', () => {
            const summary = withPayload({ mimeType: 'text/plain', headers: [...TO, { name: 'To', value: 'lee@example.com' }], body: { data: b64url('hi') } });
            expect(summary).toContain('To: pat@example.com, lee@example.com');
        });

        test('a card too long to show whole says so before anything is cut', () => {
            const cc = Array.from({ length: 60 }, (_, i) => `person${i}@example.com`).join(', ');
            const summary = withPayload({ mimeType: 'text/plain', headers: [...TO, { name: 'Cc', value: cc }, { name: 'Bcc', value: 'records@example.com' }], body: { data: b64url('hi') } });
            expect(summary.startsWith('⚠️ This draft is longer than the card can show, so lines below are cut.')).toBe(true);
            expect(summary).not.toContain('records@example.com');
        });

        test('invisible characters and chat markup are flagged', () => {
            expect(withPayload({ mimeType: 'text/plain', headers: TO, body: { data: b64url('​'.repeat(50) + 'hidden text') } }))
                .toStartWith('⚠️ This draft holds invisible or direction-changing characters');
            expect(withPayload({ mimeType: 'multipart/mixed', headers: TO, parts: [part('text/plain', 'hi'), attached('application/octet-stream', 'invoice‮fdp.exe')] }))
                .toStartWith('⚠️ This draft holds invisible or direction-changing characters');
            expect(withPayload({ mimeType: 'text/plain', headers: TO, body: { data: b64url('\u{E0041}'.repeat(50) + 'tagged') } }))
                .toStartWith('⚠️ This draft holds invisible or direction-changing characters');
            expect(withPayload({ mimeType: 'text/plain', headers: [...TO, { name: 'Subject', value: 'Totals ```' }], body: { data: b64url('hi') } }))
                .toStartWith('⚠️ A header in this draft holds characters chat formatting may change');
        });
    });

    test('a failed, slow, empty or mismatched read keeps the gate and the card it had before', () => {
        const before = evaluateEmailSend(SEND, { ...INTERACTIVE, gwsBin: '/nonexistent/gws' });
        expect(before.action).toBe('gate');
        expect(before.label).toBe('Email send to unknown recipient');
        expect(before.summary).toContain('To: unknown recipient');
        expect(before.summary).toContain('Message: not shown. This send passes a raw MIME message');
        expect(before.draft).toBeUndefined();

        const failures = {
            'exits non-zero': stubGws({ stdout: draftJson('18c00000000000a3'), status: 1 }),
            'prints no JSON': stubGws({ stdout: 'error: invalid_grant' }),
            'returns another draft': stubGws({ stdout: draftJson('18c00000000000a4', { id: 'r-draft-0002' }) }),
            'returns no message id': stubGws({ stdout: JSON.stringify({ id: DRAFT_ID, message: {} }) }),
            'returns an API error': stubGws({ stdout: JSON.stringify({ error: { code: 404, message: 'Requested entity was not found.' } }) }),
            'outlasts the time limit': stubGws({ stdout: draftJson('18c00000000000a5'), sleepSeconds: 8 }),
        };
        for (const [name, gws] of Object.entries(failures)) {
            const v = evaluateEmailSend(SEND, { ...INTERACTIVE, gwsBin: gws.bin });
            expect({ name, ...v }).toEqual({ name, ...before });
        }
    }, 20_000);

    test('no draft is read for a send that is not exactly a send of a draft by id', () => {
        const gws = stubGws({ stdout: draftJson('18c00000000000a6') });
        for (const command of [
            // No credentials file named: the read could use another account than the send.
            `gws gmail users drafts send --params '{"userId":"me"}' --json '{"id":"${DRAFT_ID}"}'`,
            // A relative credentials path resolves against the hook's cwd, not the shell's.
            `GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE=accounts/team-inbox.json gws gmail users drafts send --params '{"userId":"me"}' --json '{"id":"${DRAFT_ID}"}'`,
            // The payload carries a message of its own.
            `GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE=${CREDS_FILE} gws gmail users drafts send --params '{"userId":"me"}' --json '{"id":"${DRAFT_ID}","message":{"raw":"eA"}}'`,
            // A message send, not a draft send.
            `GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE=${CREDS_FILE} gws gmail users messages send --params '{"userId":"me"}' --json '{"id":"${DRAFT_ID}"}'`,
            // An option beyond --params and --json.
            `GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE=${CREDS_FILE} gws gmail users drafts send --params '{"userId":"me"}' --json '{"id":"${DRAFT_ID}"}' --upload x.eml`,
            // The id is only known when the command runs.
            `GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE=${CREDS_FILE} gws gmail users drafts send --params '{"userId":"me"}' --json "$PAYLOAD"`,
        ]) {
            const v = evaluateEmailSend(command, { ...INTERACTIVE, gwsBin: gws.bin });
            expect({ command, action: v.action, draft: v.draft }).toEqual({ command, action: 'gate', draft: undefined });
        }
        expect(gws.calls()).toEqual([]);
    });

    test('a scheduled task checks draft attachments without asking for approval', () => {
        const gws = stubGws({ stdout: draftJson('18c00000000000a7') });
        expect(evaluateEmailSend(SEND, { isScheduledTask: true, gwsBin: gws.bin })).toEqual({ action: 'allow' });
        expect(gws.calls()).toHaveLength(1);
        const blocked = stubGws({ stdout: draftJson('18c00000000000a8', { attachment: true }) });
        for (const isScheduledTask of [true, false]) {
            expect(evaluateEmailSend(SEND, { ...INTERACTIVE, isScheduledTask, gwsBin: blocked.bin }).deny)
                .toContain('stored draft has attachments whose bytes cannot be verified');
        }
    });
});

describe('draftChangedSince', () => {
    const binding: DraftBinding = { draftId: DRAFT_ID, messageId: '18c00000000000b1', userId: 'me', credentialsFile: CREDS_FILE };

    test('an unchanged draft passes, read with the same account', () => {
        const gws = stubGws({ stdout: JSON.stringify({ id: DRAFT_ID, message: { id: '18c00000000000b1' } }) });
        expect(draftChangedSince(binding, gws.bin)).toBeNull();
        expect(gws.calls()).toEqual([`gmail users drafts get --params {"userId":"me","id":"${DRAFT_ID}","format":"minimal"}`]);
        expect(gws.creds()).toEqual([CREDS_FILE]);
    });

    test('an edited draft is refused', () => {
        const gws = stubGws({ stdout: JSON.stringify({ id: DRAFT_ID, message: { id: '18c00000000000b2' } }) });
        expect(draftChangedSince(binding, gws.bin)).toBe(
            `Email send refused: draft ${DRAFT_ID} was edited after its approval card was shown, so the approval does not cover what it holds now. Ask for approval again with the same command; the new card shows the current draft.`,
        );
    });

    test('a draft that cannot be re-read is refused', () => {
        for (const gws of [stubGws({ status: 1 }), stubGws({ stdout: JSON.stringify({ id: 'r-3', message: { id: '18c00000000000b1' } }) })]) {
            expect(draftChangedSince(binding, gws.bin)).toBe(
                `Email send refused: draft ${DRAFT_ID} could not be re-read to confirm it is the version that was approved. Ask for approval again with the same command.`,
            );
        }
    });
});
