import { afterAll, describe, expect, test } from 'bun:test';
import { createHash } from 'crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { evaluateEmailSend, leftOffRefusal } from './email-gate-core';

const root = mkdtempSync(join(tmpdir(), 'email-gate-reply-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const accounts = join(root, 'accounts');
const signaturesDir = join(root, 'signatures');
mkdirSync(accounts, { recursive: true });
mkdirSync(signaturesDir, { recursive: true });
writeFileSync(join(accounts, 'team.json'), '{"refresh_token":"t"}');
writeFileSync(join(signaturesDir, 'identities.json'), JSON.stringify({
    [createHash('sha256').update('{"refresh_token":"t"}').digest('hex')]: { account: 'team', mailbox: 'team@example.com' },
}));
const CREDS = join(accounts, 'team.json');
const MESSAGE_ID = '18f0aa11bb22cc33';

type Header = [name: string, value: string];
let stubs = 0;

/**
 * A stand-in gws answering the three reads a reply card makes. It records each call's argv and credentials file; a
 * read given no answer exits 1, as gws does on an API error.
 */
function gws(answers: { headers?: Header[]; profile?: string; defaultSendAs?: string }) {
    const dir = join(root, `stub-${stubs++}`);
    mkdirSync(dir);
    const message = answers.headers && {
        id: '__ID__', threadId: 't-1',
        payload: { mimeType: 'multipart/alternative', headers: answers.headers.map(([name, value]) => ({ name, value })) },
    };
    if (message) writeFileSync(join(dir, 'message'), JSON.stringify(message));
    if (answers.profile) writeFileSync(join(dir, 'profile'), JSON.stringify({ emailAddress: answers.profile, messagesTotal: 1 }));
    if (answers.defaultSendAs) {
        writeFileSync(join(dir, 'sendas'), JSON.stringify({ sendAs: [
            { sendAsEmail: 'team@example.com', isPrimary: true, isDefault: answers.defaultSendAs === 'team@example.com' },
            { sendAsEmail: answers.defaultSendAs, isDefault: true },
        ] }));
    }
    const bin = join(dir, 'gws');
    writeFileSync(bin, [
        '#!/bin/sh',
        `printf '%s\\n' "$*" >> '${dir}/calls'`,
        `printf '%s\\n' "$GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE" >> '${dir}/creds'`,
        `printf '%s %s\\n' "$\{GOOGLE_WORKSPACE_CLI_CONFIG_DIR-unset}" "$(ls -A "$\{GOOGLE_WORKSPACE_CLI_CONFIG_DIR:-/nonexistent}" 2>/dev/null | wc -l)" >> '${dir}/config'`,
        'case "$*" in',
        `  *"messages get"*) f='${dir}/message' ;;`,
        `  *getProfile*) f='${dir}/profile' ;;`,
        `  *"sendAs list"*) f='${dir}/sendas' ;;`,
        '  *) exit 2 ;;',
        'esac',
        '[ -f "$f" ] || exit 1',
        'id=$(printf \'%s\' "$*" | sed -n \'s/.*"id":"\\([^"]*\\)".*/\\1/p\')',
        'sed "s/__ID__/$id/" "$f"',
        '',
    ].join('\n'));
    chmodSync(bin, 0o755);
    const lines = (f: string) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8').trim().split('\n') : []);
    return { bin, calls: () => lines('calls'), creds: () => lines('creds'), config: () => lines('config') };
}

const reply = (verb: '+reply' | '+reply-all', extra = '') =>
    `export GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE=${CREDS}\ngws gmail ${verb} --message-id ${MESSAGE_ID} --body "Thanks, that works."${extra ? ` ${extra}` : ''}`;
const card = (command: string, stub: ReturnType<typeof gws>) =>
    evaluateEmailSend(command, { isScheduledTask: false, signaturesDir, gwsBin: stub.bin });
const recipientLines = (summary: string | undefined) => (summary ?? '').split('\n').filter(l => /^(?:To|Cc|Bcc): /.test(l));

// The thread from the incident: a client writes to the team and one colleague, with two people on a header Outlook
// spells CC.
const OUTLOOK_THREAD: Header[] = [
    ['From', 'Morgan Client <morgan@example.net>'],
    ['To', 'team@example.com, Riley <riley@example.com>'],
    ['CC', 'Jordan <jordan@example.net>, sam@example.net'],
    ['Message-ID', '<orig-1@example.net>'],
];

describe('a reply card lists the addresses gws sends to', () => {
    test('a reply-all that would drop the people on a CC header is refused, naming them and the option that adds them', () => {
        const stub = gws({ headers: OUTLOOK_THREAD, profile: 'team@example.com', defaultSendAs: 'team@example.com' });
        const v = card(reply('+reply-all'), stub);
        expect(v.deny).toBe(leftOffRefusal(['jordan@example.net', 'sam@example.net'], true));
        expect(v.deny).toContain('--cc jordan@example.net,sam@example.net');
        expect(recipientLines(v.summary)).toEqual(['To: morgan@example.net', 'Cc: riley@example.com']);
    });

    test('the same reply-all with those people added by --cc is asked for, every address on the card and no command', () => {
        const stub = gws({ headers: OUTLOOK_THREAD, profile: 'team@example.com', defaultSendAs: 'team@example.com' });
        const v = card(reply('+reply-all', '--cc jordan@example.net,sam@example.net'), stub);
        expect([v.action, v.deny, v.pureSend]).toEqual(['gate', undefined, true]);
        expect(v.label).toBe('Email reply-all to morgan@example.net');
        expect(recipientLines(v.summary)).toEqual([
            'To: morgan@example.net',
            'Cc: riley@example.com, jordan@example.net, sam@example.net',
        ]);
        expect(v.summary).toContain(`In reply to: Gmail message \`${MESSAGE_ID}\`; the recipients above are read from it.`);
        expect(v.summary).toContain('The email also carries the original message, which gws quotes below the reply, and for an HTML reply its inline images. Neither is shown on this card.');
    });

    test('a reply-all whose heredoc the shell parser cannot read is still read as a reply-all, not refused', () => {
        const stub = gws({ headers: OUTLOOK_THREAD, profile: 'team@example.com', defaultSendAs: 'team@example.com' });
        const command = `export GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE=${CREDS}\nBODY=$(cat <<'EOF'\nThanks, it's what we needed: costs went up $((a lot.\nEOF\n)\ngws gmail +reply-all --message-id ${MESSAGE_ID} --body "$BODY" --cc jordan@example.net,sam@example.net 2>&1 | tail -8`;
        const v = card(command, stub);
        expect([v.deny, v.pureSend]).toEqual([undefined, true]);
        expect(v.label).toBe('Email reply-all to morgan@example.net');
    });

    test('leaving them off on purpose with --remove is asked for, not refused', () => {
        const stub = gws({ headers: OUTLOOK_THREAD, profile: 'team@example.com', defaultSendAs: 'team@example.com' });
        const v = card(reply('+reply-all', '--remove jordan@example.net,sam@example.net'), stub);
        expect([v.action, v.deny]).toEqual(['gate', undefined]);
        expect(recipientLines(v.summary)).toEqual(['To: morgan@example.net', 'Cc: riley@example.com']);
    });

    // Rows follow gws 0.22.5's own reply.rs tests.
    test.each([
        {
            name: 'reply-all: Reply-To takes To; original To and Cc go to Cc, less the account and duplicates',
            verb: '+reply-all' as const, extra: '',
            headers: [['From', 'alice@example.org'], ['Reply-To', 'list@example.org, owner@example.org'], ['To', 'bob@example.org, list@example.org, Team@Example.com'], ['Cc', 'owner@example.org, drew@example.org'], ['Message-ID', '<m@x>']] as Header[],
            lines: ['To: list@example.org, owner@example.org', 'Cc: bob@example.org, drew@example.org'],
        },
        {
            name: 'reply-all to the account\'s own message, sent from its default alias, goes to the original To and Cc',
            verb: '+reply-all' as const, extra: '', alias: 'sales@example.com',
            headers: [['From', 'sales@example.com'], ['Reply-To', 'list@example.org'], ['To', 'alice@example.org, team@example.com'], ['Cc', 'carol@example.org'], ['Message-ID', '<m@x>']] as Header[],
            lines: ['To: alice@example.org', 'Cc: carol@example.org'],
        },
        {
            name: 'reply-all: a quoted display name with a comma is one mailbox; --to and --bcc add, each address kept once',
            verb: '+reply-all' as const, extra: '--to bob@example.org,new@example.org --bcc new@example.org,audit@example.org',
            headers: [['From', 'sender@example.org'], ['To', '"Doe, John" <john@example.org>, bob@example.org'], ['Message-ID', '<m@x>']] as Header[],
            lines: ['To: sender@example.org, bob@example.org, new@example.org', 'Cc: john@example.org', 'Bcc: audit@example.org'],
        },
        {
            name: 'reply-all sent --from an alias: that alias counts as the account, so a message from it goes to the original To',
            verb: '+reply-all' as const, extra: '--from sales@example.com',
            headers: [['From', 'sales@example.com'], ['To', 'alice@example.org, sales@example.com'], ['Cc', 'carol@example.org'], ['Message-ID', '<m@x>']] as Header[],
            lines: ['To: alice@example.org', 'Cc: carol@example.org'],
        },
        {
            name: 'reply: a Reply-To that holds no address is still taken over From, leaving only what --to adds',
            verb: '+reply' as const, extra: '--to new@example.org',
            headers: [['From', 'alice@example.org'], ['Reply-To', '<>'], ['Message-ID', '<m@x>']] as Header[],
            lines: ['To: new@example.org'],
        },
        {
            name: 'reply: Reply-To or else From, plus only what the command adds',
            verb: '+reply' as const, extra: '--cc lee@example.org',
            headers: [['From', 'alice@example.org'], ['Reply-To', 'desk@example.org'], ['To', 'team@example.com, bob@example.org'], ['Cc', 'carol@example.org'], ['Message-ID', '<m@x>']] as Header[],
            lines: ['To: desk@example.org', 'Cc: lee@example.org'],
        },
    ])('$name', ({ verb, extra, headers, lines, alias }) => {
        const stub = gws({ headers, profile: 'team@example.com', defaultSendAs: alias ?? 'team@example.com' });
        const v = card(reply(verb, extra), stub);
        expect(v.deny).toBeUndefined();
        expect(recipientLines(v.summary)).toEqual([...lines]);
    });

    test('the reads are read-only Gmail calls made with the send\'s own credentials, and --from stands in for the send-as lookup', () => {
        const stub = gws({ headers: OUTLOOK_THREAD, profile: 'team@example.com', defaultSendAs: 'team@example.com' });
        card(reply('+reply-all'), stub);
        expect(stub.calls()).toEqual([
            `gmail users messages get --params {"userId":"me","id":"${MESSAGE_ID}","format":"metadata","metadataHeaders":["From","Reply-To","To","Cc","Message-ID","Subject"]}`,
            'gmail users getProfile --params {"userId":"me"}',
            'gmail users settings sendAs list --params {"userId":"me"}',
        ]);
        expect(new Set(stub.creds())).toEqual(new Set([CREDS]));
        const withFrom = gws({ headers: OUTLOOK_THREAD, profile: 'team@example.com' });
        card(reply('+reply-all', '--from team@example.com --cc jordan@example.net,sam@example.net'), withFrom);
        expect(withFrom.calls().some(c => c.includes('sendAs'))).toBe(false);
        const plain = gws({ headers: OUTLOOK_THREAD });
        card(reply('+reply'), plain);
        expect(plain.calls()).toHaveLength(1);
    });

    test('a plain reply ignores a misspelled CC, since it never takes the original Cc, but not a misspelled Reply-To', () => {
        expect(card(reply('+reply'), gws({ headers: OUTLOOK_THREAD })).deny).toBeUndefined();
        const v = card(reply('+reply'), gws({ headers: [['From', 'alice@example.org'], ['Reply-to', 'desk@example.org'], ['Message-ID', '<m@x>']] }));
        expect(v.deny).toBe(leftOffRefusal(['desk@example.org'], false));
        expect(recipientLines(v.summary)).toEqual(['To: alice@example.org']);
    });
});

test('a reply-all to the account\'s own message is not refused over a misspelled Reply-To, which gws never uses there', () => {
    const headers: Header[] = [['From', 'team@example.com'], ['Reply-to', 'desk@example.org'], ['To', 'alice@example.org'], ['Message-ID', '<m@x>']];
    const v = card(reply('+reply-all'), gws({ headers, profile: 'team@example.com', defaultSendAs: 'team@example.com' }));
    expect(v.deny).toBeUndefined();
    expect(recipientLines(v.summary)).toEqual(['To: alice@example.org']);
});

describe('when the gate cannot work out who a reply reaches', () => {
    const NOT_RESOLVED = /^⚠️ Recipients not resolved: .+, so this card cannot list who the reply reaches\. Decline unless you know everyone on the thread\.$/;

    test.each([
        { why: 'the original cannot be read', verb: '+reply-all' as const, stub: () => gws({ profile: 'team@example.com' }) },
        { why: 'the account\'s own address cannot be read', verb: '+reply-all' as const, stub: () => gws({ headers: OUTLOOK_THREAD }) },
        { why: 'gws itself would refuse: no Message-ID header', verb: '+reply' as const, stub: () => gws({ headers: [['From', 'alice@example.org']] }) },
        { why: 'the send-as identity cannot be read, which gws may still read', verb: '+reply-all' as const, stub: () => gws({ headers: OUTLOOK_THREAD, profile: 'team@example.com' }) },
        { why: 'a misspelled header holding an option, not an address', verb: '+reply-all' as const, stub: () => gws({ headers: [['From', 'alice@example.org'], ['To', 'bob@example.org'], ['CC', 'x <a@example.org --bcc z@example.net>'], ['Message-ID', '<m@x>']], profile: 'team@example.com', defaultSendAs: 'team@example.com' }) },
        { why: 'an address with a bidi override', verb: '+reply-all' as const, stub: () => gws({ headers: [['From', 'alice@example.org'], ['To', 'bob@example.org'], ['Cc', 'carol\u{202E}@example.org'], ['Message-ID', '<m@x>']], profile: 'team@example.com', defaultSendAs: 'team@example.com' }) },
        { why: 'an address with a C1 control character', verb: '+reply-all' as const, stub: () => gws({ headers: [['From', 'alice@example.org'], ['To', 'bob@example.org'], ['Cc', '\u{85}carol@example.org'], ['Message-ID', '<m@x>']], profile: 'team@example.com', defaultSendAs: 'team@example.com' }) },
    ])('$why: the send is refused before any card, saying why and what to do instead', ({ verb, stub }) => {
        const v = card(reply(verb, '--to added@example.org --cc extra@example.org'), stub());
        const lines = (v.summary ?? '').split('\n');
        expect([v.action, v.pureSend, v.fullSummary]).toEqual(['gate', undefined, undefined]);
        expect(v.deny).toStartWith('Email send refused: the card cannot list who this reply reaches: ');
        expect(v.deny).toEndWith('Check that --message-id is the Gmail id of a message this account can read, or send a new message with +send and explicit --to and --cc.');
        expect(lines[0]).toMatch(NOT_RESOLVED);
        expect(v.label).toBe(`Email ${verb.slice(1)} (recipients not resolved)`);
        expect(recipientLines(v.summary)).toEqual(verb === '+reply-all'
            ? ['To: not resolved, plus added@example.org', 'Cc: not resolved, plus extra@example.org']
            : ['To: not resolved, plus added@example.org', 'Cc: extra@example.org']);
    });

    test('a reply that names no absolute credentials file is not read at all', () => {
        const stub = gws({ headers: OUTLOOK_THREAD, profile: 'team@example.com' });
        const v = evaluateEmailSend(`gws gmail +reply-all --message-id ${MESSAGE_ID} --body "ok"`, { isScheduledTask: false, gwsBin: stub.bin });
        expect(stub.calls()).toEqual([]);
        expect(v.summary?.split('\n')[0]).toContain('names no absolute GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE');
    });
});

describe('the reads a reply card makes go to the account the credentials file names', () => {
    const configDirs = join(root, 'config-dirs');
    const login = join(configDirs, 'with-login');
    mkdirSync(login, { recursive: true });
    writeFileSync(join(login, 'token_cache.json'), 'x');
    const answers = { headers: [['From', 'pat@example.com'], ['Message-ID', '<o@example.com>']] as Header[], profile: 'team@example.com', defaultSendAs: 'team@example.com' };
    const send = `GOOGLE_WORKSPACE_CLI_CONFIG_DIR=${join(configDirs, 'send-1')} GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE=${CREDS} gws gmail +reply-all --message-id ${MESSAGE_ID} --body "Thanks, that works."`;
    const PROXY = ['http_proxy', 'HTTP_PROXY', 'https_proxy', 'HTTPS_PROXY', 'all_proxy', 'ALL_PROXY'];
    const withProxy = <T>(proxy: string | null, run: () => T): T => {
        const saved = Object.fromEntries(PROXY.map(k => [k, process.env[k]]));
        for (const k of PROXY) delete process.env[k];
        if (proxy) process.env.HTTPS_PROXY = proxy;
        try {
            return run();
        } finally {
            for (const k of PROXY) {
                if (saved[k] === undefined) delete process.env[k];
                else process.env[k] = saved[k];
            }
        }
    };

    test('with no proxy, each read runs in an empty config dir of its own, removed after, so it neither reads nor leaves a token', () => {
        const stub = gws(answers);
        const v = withProxy(null, () => evaluateEmailSend(send, { isScheduledTask: false, signaturesDir, gwsBin: stub.bin, gwsConfigDir: configDirs }));
        expect(v.deny).toBeUndefined();
        expect(recipientLines(v.summary)).toEqual(['To: pat@example.com']);
        const used = stub.config().map(line => line.split(' '));
        expect(used.map(([, entries]) => entries)).toEqual(['0', '0', '0']);
        for (const [path] of used) {
            expect(path.startsWith(join(tmpdir(), 'gws-read-'))).toBe(true);
            expect(existsSync(path)).toBe(false);
        }
    });

    test('a user login behind a proxy, which gws refreshes without its cache, reads with the config dir gws would use anyway', () => {
        const stub = gws(answers);
        withProxy('http://proxy.example:10255', () => evaluateEmailSend(send, { isScheduledTask: false, signaturesDir, gwsBin: stub.bin, gwsConfigDir: configDirs }));
        expect(stub.config()).toEqual(Array(3).fill(`${process.env.GOOGLE_WORKSPACE_CLI_CONFIG_DIR} 0`));
    });

    test('a reply refused for sending from another account makes no read', () => {
        const stub = gws(answers);
        const v = withProxy(null, () => evaluateEmailSend(reply('+reply-all'), { isScheduledTask: false, signaturesDir, gwsBin: stub.bin, gwsConfigDir: login }));
        expect(v.deny).toStartWith(`Email send refused: gws keeps a login or token in ${login} (token_cache.json)`);
        expect(stub.calls()).toEqual([]);
    });
});

describe('the two cards of the same afternoon now follow one rule', () => {
    // A second records directory where the account has a Gmail signature on file.
    const signedDir = join(root, 'signed');
    mkdirSync(signedDir);
    writeFileSync(join(signedDir, 'identities.json'), readFileSync(join(signaturesDir, 'identities.json')));
    const SIGNATURE = '<div dir="ltr"><b>Team Example</b><br>Analytics</div>';
    writeFileSync(join(signedDir, 'team.signature.html'), `${SIGNATURE}\n`);
    const WRAPPER = '<div style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;font-size:14px;line-height:1.5;color:#222">';
    const THREAD: Header[] = [['From', 'Morgan Client <morgan@example.net>'], ['To', 'team@example.com'], ['Subject', 'Spring test plan'], ['Message-ID', '<orig-2@example.net>']];
    const signedCard = (command: string, stub: ReturnType<typeof gws>) => evaluateEmailSend(command, { isScheduledTask: false, signaturesDir: signedDir, gwsBin: stub.bin });
    const replyWith = (body: string, flags: string) =>
        `export GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE=${CREDS}\nBODY=$(cat <<'EOF'\n${body}\nEOF\n)\ngws gmail +reply --message-id ${MESSAGE_ID}${flags} --body "$BODY" --html --format json 2>&1 | tail -8`;
    const BODY = `${WRAPPER}\n<p>Hi Morgan,</p>\n<p>Can you confirm the start week?</p>\n</div>`;

    test('a reply sent --from a display name and address, with the signature, cards without its command and names both', () => {
        const stub = gws({ headers: THREAD });
        const v = signedCard(replyWith(`${BODY}${SIGNATURE}`, " --from 'Team Example <team@example.com>' --cc lee@example.org"), stub);
        expect([v.action, v.deny, v.pureSend]).toEqual(['gate', undefined, true]);
        expect(v.summary?.split('\n').slice(0, 4)).toEqual([
            'From: team@example.com (as team@example.com, display name Team Example)',
            'To: morgan@example.net',
            'Cc: lee@example.org',
            'Subject: Re: Spring test plan',
        ]);
        expect(v.summary?.split('\n').at(-1)).toBe("Signature: team@example.com's Gmail signature, as the host keeps it on file");
    });

    test('the same reply without the signature on file is refused, saying where the signature is and where it goes', () => {
        const v = signedCard(replyWith(BODY, ''), gws({ headers: THREAD }));
        expect(v.deny).toBe('Email send refused: team@example.com has a Gmail signature on file, and this send leaves it off. Read ' +
            "/workspace/.host/email-signatures/team.signature.html in its own Bash call, then send again with that file pasted into BODY exactly as it is, right after the wrapper's closing </div>.");
        expect(v.pureSend).toBeUndefined();
    });

    test('a plain-text send from that account is refused too, asking for HTML with the signature', () => {
        const command = `export GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE=${CREDS}\ngws gmail +reply --message-id ${MESSAGE_ID} --body 'Confirmed.'`;
        expect(signedCard(command, gws({ headers: THREAD })).deny).toContain("send again as HTML with --html, in the email-composition skill's shape, with that file pasted into BODY");
    });

    test('a send as another alias does not need the default identity\'s signature', () => {
        const v = signedCard(replyWith(BODY, ' --from sales@example.com'), gws({ headers: THREAD }));
        expect([v.deny, v.pureSend]).toEqual([undefined, true]);
    });

    test('a --from with text after the address, or a quote in the name, is refused before any card', () => {
        for (const from of ["'Team <team@example.com> x'", "'Te\"am <team@example.com>'", "','", "'team@example.com,'", "'Doe, Pat <team@example.com>'"]) {
            expect([from, signedCard(replyWith(`${BODY}${SIGNATURE}`, ` --from ${from}`), gws({ headers: THREAD })).deny]).toEqual([from,
                'Email send refused: --from must be one address, or a name and an address written Name <address>, with no quotes, commas, < or > in the name and nothing after the >.']);
        }
    });
});

describe('a reply card shows the subject gws gives the reply, read from the original', () => {
    test.each([
        ['Spring test plan', 'Subject: Re: Spring test plan'],
        ['RE: Spring test plan', 'Subject: RE: Spring test plan'],
        ['re:budget', 'Subject: re:budget'],
        ['[EXT] spring_plan', 'Subject: `Re: [EXT] spring_plan`'],
        ['Q3  forecast ', 'Subject: Re: Q3 forecast'],
    ])('%s', (subject, line) => {
        const stub = gws({ headers: [['From', 'alice@example.org'], ['Subject', 'an earlier one'], ['Subject', subject], ['Message-ID', '<m@x>']] });
        const v = card(reply('+reply'), stub);
        expect([v.deny, v.pureSend, (v.summary ?? '').split('\n').filter(l => l.startsWith('Subject: '))]).toEqual([undefined, true, [line]]);
    });

    test('an original with no subject is said to have none; gws sends "Re: "', () => {
        const v = card(reply('+reply'), gws({ headers: [['From', 'alice@example.org'], ['Message-ID', '<m@x>']] }));
        expect([v.deny, (v.summary ?? '').split('\n').filter(l => l.startsWith('Subject: '))]).toEqual([undefined, ['Subject: Re: (the original has no subject)']]);
    });

    test('an original subject the card cannot show as written refuses the reply, pointing at +send', () => {
        const v = card(reply('+reply'), gws({ headers: [['From', 'alice@example.org'], ['Subject', `Plan ${String.fromCodePoint(0x202e)}gnp.exe`], ['Message-ID', '<m@x>']] }));
        expect(v.deny).toStartWith("Email send refused: the original message's subject");
        expect(v.deny).toEndWith('Write it plainly, or send a new message with +send and a plain --subject.');
    });

    test('a reply that names --subject, which gws +reply does not take, is refused', () => {
        const v = card(reply('+reply', '--subject Other'), gws({ headers: OUTLOOK_THREAD }));
        expect(v.deny).toStartWith('Email send refused: gws +reply and +reply-all take no --subject');
    });
});
