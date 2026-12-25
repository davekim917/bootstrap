/**
 * Shared decision logic for the outbound-email approval gate.
 *
 * The verdict is pure: no bun:sqlite, no writeMessageOut / awaitDeliveryAck, no
 * process.exit, and nothing it reads can change allow vs gate. Its I/O is read-only:
 * display reads (a `$(cat /absolute/path)` body, the sender and signature on file, a
 * stored draft), and a stat of each attachment and of the gws config directory, which
 * turns a gate into a refusal when gws would refuse the file, or send from another
 * account, after approval. Beside a gws login its Gmail reads run in a temporary empty
 * config directory, removed after. It takes a bash command string or native
 * email-tool call plus an env snapshot and returns a verdict (allow | gate)
 * with a plain-text `label` + `summary` for the approver. The harness adapter
 * (Claude hook, OpenCode plugin, Codex runner) shows them in its own approval
 * surface: a native ask locally, or the session-DB `request_bash_gate`
 * primitive under NanoClaw (see runEmailGate in block-destructive-core.ts).
 *
 * Ported verbatim from nanoclaw-v2 container/agent-runner/src/providers/claude.ts
 * lines 514-664 (GWS_EMAIL_SEND_RE, EMAIL_BYPASS_RE, envelopeFromJsonRaw,
 * createEmailGateHook's parse + card-build). The I/O tail (claude.ts:666-702)
 * is intentionally NOT relocated here — it stays in the adapter.
 *
 * Gated send surfaces:
 *   1. Helper verbs:   gws gmail +send | +reply | +reply-all | +forward
 *   2. Raw API form:   gws gmail users (messages|drafts) send …
 *   3. Native connector/MCP tools whose names identify an email send, reply,
 *      or forward (for example `send_email` or `mcp__gmail__send_email`).
 * The raw form takes the same code path as the helper verbs and produces an
 * identical send — matching only (1) would let an agent reaching for the raw
 * API surface bypass the gate entirely.
 *
 * Drafts are intentionally NOT gated when only being created
 * (`gws gmail users drafts create`) — drafts never deliver until separately
 * sent. The helper-verb `--draft` flag and `--dry-run` likewise bypass.
 *
 * Out of scope (cannot be caught at this layer reliably): direct REST calls,
 * Python/Node SDK calls, SMTP CLIs, and eval/alias/base64-decoded subshells. The
 * only sound place to catch all of those is the egress proxy.
 */
import { spawnSync } from 'child_process';
import { createHash } from 'crypto';
import { BREAKS_CODE_BLOCK, CARD_SUMMARY_MAX_CHARS, HTML_MAX_CHARS, clip, code, defaultGwsConfigDir, defuse, evalWord, fitLines, freshDirProblem, gwsCachesFor, gwsCredentials, gwsDotenv, gwsProxySet, type GwsCredentials, htmlToText, inEmptyDir, inline, messageBlock, quoteBlock, readBodyFile, senderOnFile, signatureOnFile, soleVariable, viewShell, type ShellView, withoutStoredHeredocs } from './gate-card-core';
import { readAttachments } from './gws-attachments-core';

// `gws gmail +send|+reply|+reply-all|+forward` (helper verbs) OR
// `gws gmail users (messages|drafts) send` (raw API form).
export const GWS_EMAIL_SEND_RE =
    /\bgws\s+gmail\s+(?:\+(?:send|reply|reply-all|forward)|users\s+(?:messages|drafts)\s+send)\b/;

// The gws options that take the next word as their value and may stand among the words that name a call.
const GWS_VALUE_OPTIONS = new Set(['--api-version', '--format', '--sanitize']);
// The gmail helpers of gws 0.22.5 that send nothing.
const GMAIL_READ_HELPERS = new Set(['+read', '+triage', '+watch']);
// A word the shell fills in, or a Python argument list spreads.
const FILLED_IN = /[$`{}*?[\]]/;
const NAMES_A_SEND = /(?<!\w)\+(?:send|reply|forward)\b|\b(?:messages|drafts)[\s'",]+send\b/;
// Programs whose words are text to them, not a command they run.
const READS_WORDS = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'cat', 'echo', 'printf', 'sed', 'awk', 'head', 'tail', 'less', 'ls', 'git', 'gh', 'wc', 'diff']);
const LOOSE_WORDS_MAX = 32;

/**
 * Whether the gws call made with `words` (those after `gws`) sends mail, read as gws 0.22.5 reads them: the service is
 * the first word that is no option, where only --api-version takes a value, and may carry a version (`gmail:v1`); its
 * other options may stand between the words that name the call. 'unread' when a word naming a gmail call is filled in as
 * the line runs, or is a helper not known to send nothing. A service filled in that way counts as a send when the line
 * names one anywhere (`lineNamesSend`).
 */
function gwsSends(words: string[], lineNamesSend: boolean): 'send' | 'unread' | null {
    let at = 0;
    while (words[at]?.startsWith('--')) at += words[at] === '--api-version' ? 2 : 1;
    const service = words[at] ?? '';
    if (/^(?:[${]|[`*]\w)/.test(service)) return lineNamesSend ? 'send' : null;
    if (service.split(':')[0] !== 'gmail') return null;
    const rest = words.filter((_, i) => i !== at);
    const named: string[] = [];
    for (let i = 0; i < rest.length && named.length < 3; i++) {
        if (!rest[i].startsWith('-')) named.push(rest[i]);
        else if (GWS_VALUE_OPTIONS.has(rest[i])) i++;
    }
    const [first = '', second = '', third = ''] = named;
    if (first.startsWith('+')) return SEND_VERB.test(first) ? 'send' : GMAIL_READ_HELPERS.has(first) ? null : 'unread';
    for (const [word, sends] of [[first, /^users$/], [second, /^(?:messages|drafts)$/], [third, /^send$/]] as const) {
        if (FILLED_IN.test(word)) return 'unread';
        if (!sends.test(word)) return null;
    }
    return 'send';
}

/** Whether `text` holds a gws call that sends mail, or a gws gmail call the gate can't tell from one. */
function mayGwsSend(text: string): boolean {
    if (GWS_EMAIL_SEND_RE.test(text)) return true;
    if (!/\bgws\b/.test(text)) return false;
    const lineNamesSend = NAMES_A_SEND.test(text);
    const view = viewShell(text);
    for (const c of view.commands) {
        if (READS_WORDS.has(c.name)) continue;
        const words = [c.name, ...c.argTexts].map(t => evalWord(t, view, c.pos).value);
        const at = words.findIndex(w => /(?:^|\/)gws$/.test(w));
        if (at >= 0 && gwsSends(words.slice(at + 1), lineNamesSend) !== null) return true;
    }
    // Text another program runs (`bash -c`, a Python argument list), or a line the parser can't read: only words that
    // name a send count there, since prose about gws is text too.
    for (const m of text.matchAll(/\bgws(?=[\s'",)\\])/g)) {
        const word = /(?:[^\s'",[\]()\\]|\\(?![\s'"\\])){1,256}/g;
        word.lastIndex = m.index + 3;
        const words: string[] = [];
        for (let w = word.exec(text); w && words.length < LOOSE_WORDS_MAX; w = word.exec(text)) words.push(w[0]);
        // A service filled in counts unless a search or a print names it, and a `*` one only in an argument list.
        const step = text.slice(Math.max(0, m.index - 256), m.index).split(/[;&|({\n]/).at(-1)!.trim().split(/\s/)[0];
        const listed = /^\\?['"]\s*,/.test(text.slice(m.index + 3, m.index + 10));
        if (gwsSends(words, lineNamesSend && !READS_WORDS.has(step) && (listed || !words[0]?.startsWith('*'))) === 'send') return true;
    }
    return false;
}

// The flags that make gws send nothing, as whole argv tokens; a send carrying one is still described with a warning.
export const EMAIL_BYPASS_FLAGS = new Set(['--dry-run', '--draft', '--help', '-h']);

// Any character that could make bash do more than run one command with these exact words: separators, pipes,
// redirects, every kind of expansion, globs, history, tilde, comments, escapes, and any break but a space.
const NOT_A_PLAIN_COMMAND = /[;&|`$()<>{}\[\]*?!~#\\\n\t\r\0]/;
// gws gmail options that take no value, so a flag after one is still an option rather than that option's value.
const GWS_BOOLEAN_OPTIONS = new Set(['--html', '--dry-run', '--draft', '--help', '-h', '--no-original-attachments']);
// The one tail an agent adds to read a no-send call's output: stderr merged into stdout, then at most one pipe into a
// bare head or tail with a line count. It only moves output, so gws runs with the same words either way. Every space
// run is bounded: the regex is tried at each start position, so an unbounded run makes a long run of spaces quadratic.
const OUTPUT_TRIM_TAIL = /(?: {1,8}2>&1)?(?: {0,8}\| {0,8}(?:head|tail)(?: {1,8}-(?:\d{1,6}|n {0,8}\d{1,6}))?)? {0,8}$/;

/**
 * The `--dry-run`, `--draft`, `--help` or `-h` option of a command that is one gws call with literal words, optionally
 * followed by OUTPUT_TRIM_TAIL; null when there is none. It reasons about no other shell syntax: a command holding any character
 * that could make bash do more is never excused, and gets a card.
 */
export function sendsNothing(fullCommand: string): string | null {
    const command = fullCommand.slice(0, OUTPUT_TRIM_TAIL.exec(fullCommand)!.index);
    if (NOT_A_PLAIN_COMMAND.test(command)) return null;
    const tokens: Array<{ text: string; quoted: boolean }> = [];
    let i = 0;
    while (i < command.length) {
        if (command[i] === ' ') {
            i++;
            continue;
        }
        let end: number;
        if (command[i] === "'" || command[i] === '"') {
            end = command.indexOf(command[i], i + 1);
            const inner = end < 0 ? '' : command.slice(i + 1, end);
            if (end < 0 || /['"]/.test(inner)) return null;
            tokens.push({ text: inner, quoted: true });
            end++;
        } else {
            end = i;
            while (end < command.length && command[end] !== ' ') {
                if (command[end] === "'" || command[end] === '"') return null;
                end++;
            }
            tokens.push({ text: command.slice(i, end), quoted: false });
        }
        // A quoted pair joined to more text (`'x'--dry-run`) is one word to bash, not the flag.
        if (end < command.length && command[end] !== ' ') return null;
        i = end;
    }
    if (tokens[0]?.quoted !== false || tokens[0].text !== 'gws') return null;
    // bash removes the quotes, so a quoted `--` or option is the same word to gws; only an unquoted flag counts.
    for (let k = 1; k < tokens.length; k++) {
        const { text, quoted } = tokens[k];
        if (text === '--') return null;
        if (quoted || !EMAIL_BYPASS_FLAGS.has(text)) continue;
        const prev = tokens[k - 1].text;
        if (!prev.startsWith('-') || prev.includes('=') || GWS_BOOLEAN_OPTIONS.has(prev)) return text;
    }
    return null;
}

/** Snapshot of the only env input the email gate decision depends on. */
export interface EnvSnapshot {
    /** True when the send originates from a scheduled task. Source:
     * NANOCLAW_IS_SCHEDULED_TASK === '1'. Scheduled tasks intentionally
     * bypass the gate (v1 parity) so automated email reports aren't prompted
     * every run. */
    isScheduledTask: boolean;
    /** Working directory of the tool call; a body file under it may be shown. */
    cwd?: string;
    /**
     * Where the host keeps, read-only, each account's `<account>.signature.html` and `identities.json` (the mailbox
     * each set of credential bytes belongs to); tests point it elsewhere.
     */
    signaturesDir?: string;
    /** The gws the draft read runs; tests point it at a stub. */
    gwsBin?: string;
    /** The config directory gws uses when a command names none (`defaultGwsConfigDir`); tests point it elsewhere. */
    gwsConfigDir?: string;
    /**
     * True where the person approves in a native prompt that shows the whole command rather than on a NanoClaw card: a
     * send the card could not show faithfully, or that leaves off the account's signature, is then asked about as it
     * is instead of refused.
     */
    nativeApproval?: boolean;
}

/** The stored draft a `users drafts send` will send, as it was read for the approval card. */
export interface DraftBinding {
    draftId: string;
    /** Gmail gives a draft a new message id whenever its content changes; the draft id stays. */
    messageId: string;
    userId: string;
    credentialsFile: string;
}

/** What the host is told about leaving the command off the card. */
export type EmailCard = Pick<EmailGateVerdict, 'pureSend' | 'fullSummary' | 'wholeEmail'>;

/**
 * What an agent reads when its email got no answer in time. True whether the host keeps the card open after the hook
 * stops waiting or closes it with the hook, since the hook can't tell which.
 */
export const EMAIL_NO_ANSWER =
    "No answer came in time, so this email has not been sent. Don't retry, don't send it another way, and don't ask the person again. " +
    'If its card is still open, a message here will say so, and another will bring the answer. ' +
    'If no message comes, the card has closed: say in your reply that the email was not sent.';

/** The card title, body and fields a gated send's approval request carries; the body falls back to the title. */
export function emailGateFields(verdict: EmailGateVerdict): { label: string; summary: string; card: EmailCard } {
    const label = verdict.label ?? verdict.reason ?? 'Outbound email send requires approval.';
    return {
        label,
        summary: verdict.summary ?? label,
        card: { pureSend: verdict.pureSend, fullSummary: verdict.fullSummary, wholeEmail: verdict.wholeEmail },
    };
}

/** Verdict for the email gate. On `gate`, `label` + `summary`
 *  describe the send for the approver. */
export interface EmailGateVerdict {
    action: 'allow' | 'gate';
    label?: string;
    summary?: string;
    reason?: string;
    /**
     * Set when the card could not show the send without its command, or the send leaves off the account's signature,
     * or shares its command with other steps: the adapter refuses the command with this text, which says what to
     * change, instead of asking. Unless `nativeApproval`, every gated verdict carries exactly one of `deny`,
     * `pureSend` and `fullSummary`.
     */
    deny?: string;
    /** The summary shows the whole send, so the card needs nothing else. A stored draft's card is this too. */
    pureSend?: boolean;
    /**
     * Set instead of `pureSend` when `summary` had to cut the message: the whole send, uncut. A host whose card has no
     * room for it shows `summary` with `wholeEmail` beside it, never the command.
     */
    fullSummary?: string;
    /**
     * Set when `summary` had to cut the message: every line of the summary, with the body exactly as the send carries
     * it (an HTML body also as the recipient reads it). A host that cannot show the whole message on the card puts this
     * in front of the approver, or posts no card.
     */
    wholeEmail?: string;
    /**
     * Set when the card shows a stored draft the command sends by id. After approval the adapter re-reads the draft
     * (`draftChangedSince`) and refuses the send if it is no longer this version.
     */
    draft?: DraftBinding;
    /** A send naming a credentials file: once approved, the account it goes from is checked again (`accountChangedSince`). */
    account?: AccountBinding;
}

function normalizedToolName(toolName: string): string {
    return toolName.toLowerCase().replace(/[^a-z0-9]+/g, '_');
}

function nativeEmailAction(toolName: string): 'send' | 'reply-all' | 'reply' | 'forward' | null {
    const normalized = normalizedToolName(toolName);
    if (!normalized) return null;
    if (!/(?:^|_)(?:gmail|email)(?:_|$)/.test(normalized)) return null;
    // A tool that sends an existing draft still delivers mail and must gate.
    // Draft-only create/update/save actions remain non-delivering and allowed.
    if (/(?:^|_)send(?:_|$)/.test(normalized)) return 'send';
    if (/(?:^|_)draft(?:_|$)/.test(normalized)) return null;
    if (/(?:^|_)reply_all(?:_|$)/.test(normalized)) return 'reply-all';
    if (/(?:^|_)reply(?:_|$)/.test(normalized)) return 'reply';
    if (/(?:^|_)forward(?:_|$)/.test(normalized)) return 'forward';
    return null;
}

function toolValueAsString(value: unknown, depth = 0): string | undefined {
    if (depth > 3 || value === null || value === undefined) return undefined;
    if (typeof value === 'string') return value;
    if (Array.isArray(value)) {
        const strings = value.filter((item): item is string => typeof item === 'string');
        if (strings.length > 0) return strings.join(', ');
        for (const item of value) {
            const nested = toolValueAsString(item, depth + 1);
            if (nested) return nested;
        }
        return undefined;
    }
    if (typeof value !== 'object') return undefined;
    for (const nestedValue of Object.values(value as Record<string, unknown>)) {
        const match = toolValueAsString(nestedValue, depth + 1);
        if (match) return match;
    }
    return undefined;
}

function firstToolInputValue(
    value: unknown,
    wantedKeys: Set<string>,
    depth = 0,
): string | undefined {
    if (depth > 3 || value === null || typeof value !== 'object') return undefined;
    const record = value as Record<string, unknown>;
    for (const [key, nestedValue] of Object.entries(record)) {
        const normalizedKey = key.toLowerCase().replace(/[^a-z0-9]+/g, '_');
        if (!wantedKeys.has(normalizedKey)) continue;
        const match = toolValueAsString(nestedValue, depth + 1);
        if (match) return match;
    }
    for (const nestedValue of Object.values(record)) {
        const match = firstToolInputValue(nestedValue, wantedKeys, depth + 1);
        if (match) return match;
    }
    return undefined;
}

/**
 * Gate native connector/MCP email actions that do not pass through Bash. Tool
 * names must contain an email/gmail token plus send/reply/forward. Draft-only
 * tools remain allowed, but tools that send a saved draft gate. The card shows
 * the message text so the approver reads what will actually be sent.
 */
export function evaluateEmailToolCall(
    toolName: string,
    toolInput: Record<string, unknown> | undefined,
    env: EnvSnapshot,
): EmailGateVerdict {
    const action = nativeEmailAction(toolName);
    if (!action || env.isScheduledTask) return { action: 'allow' };

    const input = toolInput ?? {};
    const to = firstToolInputValue(
        input,
        new Set(['to', 'to_email', 'recipient', 'recipients', 'recipient_email', 'recipient_emails']),
    ) ?? 'unknown recipient';
    const subject = firstToolInputValue(input, new Set(['subject', 'email_subject'])) ?? '';
    const label = subject
        ? `Email ${action} to ${inline(to)}: "${inline(subject)}"`
        : `Email ${action} to ${inline(to)}`;
    const lines = [`Tool: ${inline(toolName)}`, `To: ${inline(to)}`];
    if (subject) lines.push(`Subject: ${inline(subject)}`);
    const html = firstToolInputValue(input, new Set(['html', 'html_body', 'body_html']));
    const body = html ?? firstToolInputValue(input, new Set(['body', 'text', 'plain_text', 'text_body', 'body_text', 'content', 'message_body']));
    if (body) {
        const isHtml = html !== undefined || /<(?:p|div|br|html|body|table|span|a)\b[^>]{0,500}>/i.test(body.slice(0, 20_000));
        const header = `Message${isHtml ? ' (HTML, shown as text)' : ''}:`;
        const text = (isHtml ? htmlToText(body) : body.trim()) || '(empty)';
        const htmlHead = isHtml && body.length > HTML_MAX_CHARS ? body.length : null;
        const cut = cutBody(text, CARD_SUMMARY_MAX_CHARS - (lines.join('\n').length + header.length + 4), quoteBlock, htmlHead);
        const fields = [...lines];
        lines.push('', ...cut.note, header, cut.block);
        const summary = fitLines(roomForBody(lines, lines.length - 1, cut), CARD_SUMMARY_MAX_CHARS);
        const whole = !cut.note.length && summary === lines.join('\n') ? null : [...fields, '', ...exactBody(isHtml && htmlHead === null ? text : null, body)].join('\n');
        return { action: 'gate', label, reason: label, summary, ...(whole === null ? {} : { wholeEmail: whole }) };
    }

    return {
        action: 'gate',
        label,
        reason: label,
        summary: fitLines(lines, CARD_SUMMARY_MAX_CHARS),
    };
}

/**
 * Decode the RFC 822 envelope from `--json '{"raw":"<base64url>"}'` so the
 * approval card shows real recipient/subject when the agent uses the raw API
 * form. Returns {} on any failure — caller falls back to "unknown recipient".
 */
export function envelopeFromJsonRaw(segment: string): {
    to?: string;
    from?: string;
    subject?: string;
    cc?: string;
    bcc?: string;
} {
    const m = segment.match(/--json\s+(['"])((?:(?!\1)[\s\S])*)\1/);
    if (!m) return {};
    let payload: unknown;
    try {
        payload = JSON.parse(m[2]);
    } catch {
        return {};
    }
    const raw =
        (payload as { raw?: unknown })?.raw ??
        (payload as { message?: { raw?: unknown } })?.message?.raw;
    if (typeof raw !== 'string') return {};
    let decoded: string;
    try {
        let b = raw.replace(/-/g, '+').replace(/_/g, '/');
        while (b.length % 4) b += '=';
        decoded = Buffer.from(b, 'base64').toString('utf-8');
    } catch {
        return {};
    }
    const blankIdx = decoded.search(/\r?\n\r?\n/);
    const headerBlock = blankIdx === -1 ? decoded : decoded.slice(0, blankIdx);
    const unfolded = headerBlock.replace(/\r?\n[ \t]+/g, ' ');
    const out: { to?: string; from?: string; subject?: string; cc?: string; bcc?: string } = {};
    for (const line of unfolded.split(/\r?\n/)) {
        const hm = line.match(/^([A-Za-z-]+)\s*:\s*(.+)$/);
        if (!hm) continue;
        const k = hm[1].toLowerCase();
        if (k === 'to') out.to = hm[2].trim();
        else if (k === 'from') out.from = hm[2].trim();
        else if (k === 'subject') out.subject = hm[2].trim();
        else if (k === 'cc') out.cc = hm[2].trim();
        else if (k === 'bcc') out.bcc = hm[2].trim();
    }
    return out;
}

/**
 * Decide whether a bash command is an outbound-email send that needs admin
 * approval, and if so, describe it for the approver. The verdict depends only
 * on the command string and the env snapshot.
 *
 * Decision ordering:
 *   1. No gws call that sends mail, or that the gate can't tell from one (mayGwsSend, once stored heredoc bodies are
 *      removed) → allow.
 *   2. The command is one gws call with literal words and a real --dry-run, --draft,
 *      --help or -h option (sendsNothing) → allow; in NanoClaw a --draft is weighed with its account first.
 *   3. Scheduled task (env.isScheduledTask) → allow (v1 parity bypass).
 *   4. Otherwise → gate, with the parsed envelope rendered into label + summary.
 *
 * SCOPE — what this layer can and cannot do (read before "fixing" step 1):
 * This is a best-effort shell-text gate. It reliably gates the email sends an
 * agent constructs NORMALLY (`gws gmail +send …`), with gws's own options and
 * quoting anywhere in it. It CANNOT detect a send whose command an adversary
 * deliberately OBFUSCATES — `gw''s`, `eval` of built text, base64-decode
 * pipes, or a direct REST/SMTP/SDK call. Those evade DETECTION (step 1 returns
 * allow), and no reading of shell text can close that. The SOUND boundary for a
 * determined adversary is the egress proxy (see the "Out of scope" note at the
 * top of this file). What this layer DOES guarantee: once a send IS detected, no decoy/quoting trick lets it skip the
 * gate (step 2 is fail-closed by construction).
 *
 * The GWS creds account is parsed from the COMMAND string
 * (GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE=…/accounts/<slug>.json), NOT from env.
 */
export function evaluateEmailSend(command: string, env: EnvSnapshot): EmailGateVerdict {
    const verdict = gateEmailSend(command, env);
    // An agent told to change its command must never drop the option that kept it from sending.
    const noSend = verdict.deny ? noSendOption(command) : undefined;
    return noSend && !verdict.deny!.includes(`keep ${noSend}`)
        ? { ...verdict, deny: `${verdict.deny} Whatever you change, keep ${noSend} on each gws call that has it as an option: it is what makes gws send nothing.` }
        : verdict;
}

/** Each `--draft`, `--dry-run`, `--help` or `-h` among the words a gws gmail call on the line passes, as the shell reads them. */
function noSendOption(command: string): string | undefined {
    const shape = sendShape(command);
    if (shape) {
        return shape.namesNoSend.length ? shape.namesNoSend.join(' and ') : undefined;
    }
    // Outside the one shape the gate can't tell an option from text, so any such word may be one; naming one that is
    // not costs nothing, and dropping one that is sends.
    const named = [...new Set(command.match(/(?<=^|[\s'"])--(?:draft|dry-run|help)(?=[\s'";|&)]|$)/g) ?? [])];
    return named.length ? named.join(' and ') : undefined;
}

function gateEmailSend(command: string, env: EnvSnapshot): EmailGateVerdict {
    if (!command || !mayGwsSend(withoutStoredHeredocs(command))) return { action: 'allow' };

    if (sendsNothing(command) !== null) return { action: 'allow' };

    // Scheduled tasks intentionally bypass — v1 also did this so
    // automated email reports aren't prompted every run.
    if (env.isScheduledTask) return { action: 'allow' };

    // The description comes from the parsed send when the shell parser finds
    // one and from regexes over the command otherwise: in a decoy chain the real
    // send may sit in a segment the parser reads differently, and the gate has
    // already fired either way.
    const view = viewShell(command);
    const calls = gwsGmailCalls(view);
    const send = calls.find(c => c.verb && !c.values.some(v => EMAIL_BYPASS_FLAGS.has(v))) ?? calls.find(c => c.verb);
    const unresolved = new Set<string>();
    const evaluated = (text: string): string => {
        const r = evalWord(text, view, send?.pos ?? Infinity);
        r.unresolved.forEach(u => unresolved.add(u));
        return r.value;
    };
    const scanned = command.slice(0, FALLBACK_SCAN_CHARS);
    const matchFlag = (flag: string): string | undefined => {
        if (send) {
            const texts = argTexts(send, flag);
            return texts.length ? texts.map(evaluated).join(', ') : undefined;
        }
        const quoted = scanned.match(new RegExp(`${flag}\\s+(['"])((?:(?!\\1)[\\s\\S])+)\\1`));
        if (quoted) return quoted[2];
        return scanned.match(new RegExp(`${flag}\\s+(\\S+)`))?.[1];
    };
    // A command in the one shape is read exactly by it, even where the shell view's parser fails (an apostrophe in a
    // heredoc is enough); the summary then comes from the shape, and the shell view, when it parsed, must agree.
    const shape = sendShape(command);
    const exact = shape?.complete && shape.verb !== null ? shape : null;
    // A send gws would make from another account than its credentials file is refused, and nothing is read for it.
    const credentialsFile = shape?.credentialsFile ? pathResolveFrom(env.cwd, shape.credentialsFile) : null;
    const account: AccountBinding | null = shape && credentialsFile ? {
        credentialsFile,
        credentials: gwsCredentials(credentialsFile),
        configDir: shape.configDir,
        defaultConfigDir: env.gwsConfigDir ?? defaultGwsConfigDir(env.cwd),
        cwd: env.cwd,
    } : null;
    const refusedAccount = account ? accountRefusal(account, account.credentials) : null;
    // --dry-run, --help and -h make no request. --draft does, to the address gws reads from its cached API description,
    // so a --draft call gets its card, as on main.
    if (shape?.sendsNothing && shape.verb !== null && shape.namesNoSend.some(w => w !== '--draft')) return { action: 'allow' };
    // A send of a stored draft names no envelope, so the card reads the draft. A failed read keeps the card and the
    // gate as they were.
    const draftTarget = refusedAccount ? null : draftSendTarget(shape);
    const draftRead = draftTarget ? readDraft(draftTarget, 'full', env.gwsBin ?? GWS_BIN) : null;
    const draft = draftRead ? draftContent(draftRead) : null;
    const exactOption = (name: string) => exact?.options.get(name)?.join(', ');
    const exactAttachments = [...(exact?.options.get('-a') ?? []), ...(exact?.options.get('--attach') ?? [])];
    const viewRead = {
        to: matchFlag('--to'),
        subject: matchFlag('--subject'),
        cc: matchFlag('--cc'),
        bcc: matchFlag('--bcc'),
        removed: matchFlag('--remove'),
        messageId: matchFlag('--message-id'),
        alias: matchFlag('--from'),
        attachments: send ? [...argTexts(send, '-a'), ...argTexts(send, '--attach')].map(evaluated) : [],
        isHtml: send ? send.values.includes('--html') : /\s--html(?:\s|$)/.test(scanned),
    };
    const flagTo = exact ? exactOption('--to') : viewRead.to;
    // A raw-API payload names its own envelope; for a helper call it would be text that merely looks like one.
    const envelope = draft ? draft.envelope : !flagTo && !exact ? envelopeFromJsonRaw(command) : {};
    const subject = (exact ? exactOption('--subject') : viewRead.subject) ?? envelope.subject ?? '';
    const cc = (exact ? exactOption('--cc') : viewRead.cc) ?? envelope.cc;
    const bcc = (exact ? exactOption('--bcc') : viewRead.bcc) ?? envelope.bcc;
    const removed = exact ? exactOption('--remove') : viewRead.removed;
    const messageId = exact ? exactOption('--message-id') : viewRead.messageId;
    const alias = exact ? exactOption('--from') : viewRead.alias;
    const attachments = draft ? draft.attachments : exact ? exactAttachments : viewRead.attachments;
    const isHtml = exact ? exact.html : viewRead.isHtml;
    // Parse the sending identity from GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE.
    // Path convention: /home/node/.config/gws/accounts/<slug>.json.
    // The slug is the human-facing account name the user configured.
    // Parsed from the COMMAND string — NOT from env.
    const credsMatch = command.match(
        /GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE=\S*?\/accounts\/([\w.-]+)\.json/,
    );
    // A command in the one shape names the account in exactly one place, which the scan above could miss for a
    // credentials-looking string inside the body.
    // The bytes the binding hashed, so a file swapped between two reads can't make the card name another mailbox.
    const sender = shape?.credentialsFile?.startsWith('/') && account ? senderOnFile(account.credentials.hash, env.signaturesDir ?? SIGNATURES_DIR) : null;
    const fromAccount = sender ? sender.mailbox : shape ? shape.account ?? 'default' : credsMatch?.[1] ?? 'default';
    // Anchor to the four allowed helper verbs only — the prior `\+(\w[\w-]*)`
    // could capture spurious `+ABC` substrings from a base64 payload in the
    // raw-API form. Falls back to "send" for the raw form (which has no +verb).
    // `\b` falls between "reply" and "-all", so the longer verb is tried first.
    const action = send?.verb ?? shape?.verb ?? command.match(/\+(send|reply-all|reply|forward)\b/)?.[1] ?? 'send';
    const isRawApi = send ? send.verb === 'send' && !send.helper : !/\+(send|reply|reply-all|forward)\b/.test(command);

    const isReply = action === 'reply' || action === 'reply-all';
    const replyAll = action === 'reply-all';
    const replyCreds = exact?.credentialsFile;
    const replyRead = isReply && exact && !refusedAccount && messageId && GMAIL_ID.test(messageId) && replyCreds?.startsWith('/')
        ? readReplyContext(messageId, replyAll, alias, replyCreds, env.gwsBin ?? GWS_BIN)
        : null;
    const resolution = replyRead ? replyRecipients(replyAll, replyRead, { to: flagTo, cc, bcc, remove: removed }) : null;
    const reached = resolution && !('unresolved' in resolution) ? resolution : null;
    const unresolvedWhy = !isReply || reached ? null
        : !exact ? 'this command is not a send the gate can read exactly'
        : !replyCreds?.startsWith('/') ? 'the command names no absolute GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE to read the original with'
        : resolution && 'unresolved' in resolution ? resolution.unresolved
        : `the gate could not read Gmail message ${code(inline(messageId ?? '(none)'))} and the account's own addresses with the send's credentials`;
    const plus = (known: string | undefined) => known ? `not resolved, plus ${known}` : 'not resolved';
    const toText = reached ? reached.to.join(', ')
        : isReply ? plus(flagTo)
        : flagTo ?? envelope.to ?? 'unknown recipient';
    const to = inline(toText);
    const shownCc = reached ? reached.cc.join(', ') || undefined : replyAll ? plus(cc) : cc;
    const shownBcc = reached ? reached.bcc.join(', ') || undefined : bcc;
    // A send-shaped call, or one whose verb is hidden behind quoting or expansion.
    const sendLike = calls.filter(c => c.verb || /[$`'"\\]/.test(c.verbText)).length;
    const generatedWord = view.commands.some(c => /[$`\\]/.test(c.name));
    // A command in the one shape makes exactly one gws call; text in its body that names one is only text.
    const gwsWords = shape ? 1 : Math.max(sendLike, (scanned.match(/\bgws\s+gmail\s+(?:\+\S|users\s+(?:messages|drafts)\s+send\b)/g) ?? []).length);
    // A --draft the shape reads as gws's own option saves a draft; the card says so rather than treat it as a probe.
    const draftCall = shape?.sendsNothing === true && shape.namesNoSend.length > 0 && shape.namesNoSend.every(w => w === '--draft');
    const probeFlag = draftCall ? undefined : send?.values.find(v => EMAIL_BYPASS_FLAGS.has(v));
    const named = gwsWords > 1
        ? [...new Set([...scanned.matchAll(/--(?:to|cc|bcc)[=\s]+['"]?([^\s'";&|)]+)/g)].map(m => inline(m[1])))]
        : [];
    const label = gwsWords > 1
        ? `Email: ${gwsWords} gws calls; addresses named: ${named.join(', ') || 'none found'}`
        : `Email ${action}${unresolvedWhy ? ' (recipients not resolved)' : ` to ${to}`}${subject ? `: "${inline(subject)}"` : ''}`
            + (generatedWord ? ' (check the command)' : probeFlag ? ` (${probeFlag} — check the command)` : '');

    const lines: string[] = [];
    if (gwsWords > 1) {
        lines.push(
            `⚠️ This command makes ${gwsWords} gws calls; any of them may send mail, and only the first send is described below. Check the full command.`,
            `Addresses named anywhere in the command: ${named.join(', ') || 'none found'}`,
            '',
        );
    } else if (generatedWord) {
        lines.push('⚠️ A command name here is built when the command runs, so it may send mail this description cannot see. Check the full command.', '');
    } else if (probeFlag) {
        lines.push(`⚠️ This send carries ${code(probeFlag)}, which on its own sends nothing. The gate still asks because it could not confirm that flag takes effect: the command holds other shell syntax, or the flag may be another option's value. Check the full command.`, '');
    }
    if (draftCall) {
        // Only a config directory that does not exist yet shows gws reads the draft route from Google, not from a cache.
        const freshConfig = account !== null && shape?.configDir != null && shape.configDir !== account.defaultConfigDir && freshDirProblem(shape.configDir) === null;
        lines.push(freshConfig
            ? `This call passes ${code('--draft')} with a config directory that does not exist yet, so gws reads where the request goes from Google: it saves the message below as a draft in this account and sends nothing.`
            : `⚠️ This call passes ${code('--draft')}, but its route comes from gws's cache, so treat it as a send.`, '');
    }
    if (unresolvedWhy) {
        lines.push(`⚠️ Recipients not resolved: ${unresolvedWhy}, so this card cannot list who the reply reaches. Decline unless you know everyone on the thread.`, '');
    }
    const fromAs = alias ? fromMailbox(alias) : null;
    const shownAlias = !fromAs ? ''
        : fromAs.name === null ? ` (as ${shownField(fromAs.address)})`
        : ` (as ${shownField(fromAs.address)}, display name ${shownField(fromAs.name)})`;
    const replySubject = reached && replyRead ? replyRead.subject : null;
    lines.push(
        `From: ${shownField(fromAccount)}${shownAlias}${sender ? '' : ' (not confirmed: the host holds no mailbox for these credentials)'}` +
            (!account && process.env.GOOGLE_WORKSPACE_CLI_TOKEN ? '; GOOGLE_WORKSPACE_CLI_TOKEN is set, so gws sends as whichever account that token belongs to' : ''),
        ...(envelope.from ? [`From header in the message: ${inline(envelope.from)}`] : []),
        `To: ${shownField(toText)}`,
    );
    if (shownCc) lines.push(`Cc: ${shownField(shownCc)}`);
    if (shownBcc) lines.push(`Bcc: ${shownField(shownBcc)}`);
    if (removed) lines.push(`Removed from the reply: ${shownField(removed)}`);
    if (subject) lines.push(`Subject: ${shownField(subject)}`);
    // A run of spaces in a subject the agent did not write is shown as one: the card's line is the same words.
    else if (replySubject !== null) lines.push(`Subject: ${replySubject === 'Re: ' ? 'Re: (the original has no subject)' : shownField(replySubject.replace(/\s+/g, ' ').trim())}`);
    else if (isReply) lines.push('Subject: Re: the original subject');
    if (messageId && isReply) {
        lines.push(`In reply to: Gmail message ${code(inline(messageId))}${reached ? '; the recipients above are read from it' : ''}.`);
        lines.push('The email also carries the original message, which gws quotes below the reply, and for an HTML reply its inline images. Neither is shown on this card.');
    }
    if (attachments.length) lines.push(`Attachments: ${attachments.map(a => code(inline(a))).join(', ')}`);

    const bodyText = send ? argTexts(send, '--body')[0] : matchFlag('--body');
    const resolved = send || bodyText === undefined
        ? resolveBody(bodyText, view, send?.pos ?? Infinity, env.cwd, evaluated)
        : { text: bodyText };
    // The shape reads its body exactly, a heredoc included, which the shell view can't read into a variable (and its
    // parser may not read at all, an apostrophe in the heredoc being enough).
    const body = shape?.body !== undefined ? { text: shape.body } : resolved;
    lines.push('');
    let bodyCut = false;
    const signatureRead = signatureOnFile(sender?.account ?? null, env.signaturesDir ?? SIGNATURES_DIR);
    const signature = typeof signatureRead === 'string' ? signatureRead : null;
    // A signature the host keeps but the gate can't read is never taken for none.
    const signatureUnreadable = signatureRead !== null && typeof signatureRead === 'object' && sender !== null
        ? refused(`the host keeps a Gmail signature file for ${sender.mailbox} at ${SIGNATURES_DIR}/${sender.account}.signature.html, and ${signatureRead.unreadable}, so the card cannot tell whether this send carries it. Tell the person; do not send without it.`)
        : null;
    let formattedRead: ReturnType<typeof readFormatted> | null = null;
    let formatted: { text: string; signed: boolean } | null = null;
    let wholeMessage: { at: number; block: string; noteAt: number | null; exact: string[]; cut: BodyCut } | null = null;
    let draftBlockAt: number | null = null;
    let draftFormatted: ReturnType<typeof readFormatted> | null = null;
    let draftText = '';
    let draftLabel = 'Message';
    if (body.text !== null) {
        formattedRead = isHtml ? readFormatted(body.text, signature) : null;
        formatted = formattedRead && !('problem' in formattedRead) ? formattedRead : null;
        const text = formatted ? formatted.text : isHtml ? htmlToText(body.text) : body.text.trim();
        const header = `Message${formatted ? ' (formatted)' : isHtml ? ' (HTML, shown as text)' : ''}:`;
        const after = 112;
        const htmlHead = isHtml && !formatted && body.text.length > HTML_MAX_CHARS ? body.text.length : null;
        const cut = cutBody(text || '(empty)', CARD_SUMMARY_MAX_CHARS - (lines.join('\n').length + header.length + after), messageBlock, htmlHead);
        bodyCut = cut.note.length > 0;
        lines.push(...cut.note, header, cut.block);
        wholeMessage = {
            at: lines.length - 1,
            block: messageBlock(text || '(empty)'),
            noteAt: bodyCut ? lines.length - 3 : null,
            exact: exactBody(isHtml && htmlHead === null ? text : null, body.text),
            cut,
        };
        if (formatted?.signed) lines.push(`Signature: ${inline(sender!.mailbox)}'s Gmail signature, as the host keeps it on file`);
        if (body.note) lines.push(body.note);
    } else if (draft && draftRead && draftTarget) {
        // A stored draft's HTML is shown only in the skill's shape, which the card reads exactly; other HTML is refused.
        draftFormatted = draft.html ? readFormatted(asSent(draft.source), signature) : null;
        const shaped = draftFormatted && !('problem' in draftFormatted) ? draftFormatted : null;
        draftText = shaped ? shaped.text : draft.html ? draft.text : asSent(draft.source);
        draftLabel = shaped ? 'Message (formatted)' : draft.html ? 'Message (HTML, shown as text)' : 'Message';
        const length = shaped || !draft.html ? [...draftText].length : draft.length;
        const extent = length === null ? `first ${DRAFT_PREVIEW_CHARS} of more than 20,000 characters`
            : length > DRAFT_PREVIEW_CHARS ? `first ${DRAFT_PREVIEW_CHARS} of ${length} characters` : `${length} characters`;
        if (draft.warnings.length) lines.unshift(...draft.warnings, '');
        lines.push(`${draftLabel}, ${extent}:`, messageBlock(clip(draftText || '(no text part)', DRAFT_PREVIEW_CHARS)));
        draftBlockAt = lines.length - 1;
        if (shaped?.signed) lines.push(`Signature: ${inline(sender!.mailbox)}'s Gmail signature, as the host keeps it on file`);
        lines.push(`Draft ${code(inline(draftTarget.draftId))}, version ${code(inline(draftRead.message.id))}. If the draft is edited before the send runs, the send is refused.`);
    } else if (isRawApi) {
        lines.push('Message: not shown. This send passes a raw MIME message, so the text is only visible inside the encoded payload. Decline and ask the agent to show the draft if you need to read it first.');
    } else {
        lines.push(`Message: not shown. ${body.note ?? 'The command builds the text when it runs.'} Decline and ask the agent to show the draft if you need to read it first.`);
    }
    if (unresolved.size) {
        const list = [...unresolved];
        lines.push(`⚠️ ${list.map(code).join(', ')} ${list.length === 1 ? 'is' : 'are'} only known when the command runs, so the value${list.length === 1 ? '' : 's'} above may differ.`);
    }
    const summary = fitLines(wholeMessage ? roomForBody(lines, wholeMessage.at, wholeMessage.cut) : lines, CARD_SUMMARY_MAX_CHARS);
    const exactly = wholeMessage && (bodyCut || summary !== lines.join('\n'))
        ? { wholeEmail: lines.flatMap((line, k) => k === wholeMessage!.noteAt || k === wholeMessage!.at - 1 ? [] : k === wholeMessage!.at ? wholeMessage!.exact : [line]).join('\n') }
        : {};
    if (!shape) return { action: 'gate', label, summary, deny: SEND_ALONE };
    if (refusedAccount) return { action: 'gate', label, summary, deny: refusedAccount };
    const recheck = account ? { account } : {};
    if (reached?.leftOff.length) return { action: 'gate', label, summary, deny: leftOffRefusal(reached.leftOff, replyAll) };
    const attachmentsRead = readAttachments([...shape.options.get('-a') ?? [], ...shape.options.get('--attach') ?? []], env.cwd);
    if (attachmentsRead.refusal) return { action: 'gate', label, summary, deny: attachmentsRead.refusal };
    if (draftTarget && draftRead && draft) {
        const binding = { draft: { ...draftTarget, messageId: draftRead.message.id }, ...recheck };
        const draftFrom = draft.envelope.from ? addressList(draft.envelope.from)[0] : undefined;
        const fromDefault = sender !== null && (!draftFrom || draftFrom.toLowerCase() === sender.mailbox.toLowerCase());
        const shaped = draftFormatted && !('problem' in draftFormatted) ? draftFormatted : null;
        const unsigned = signature !== null && fromDefault && !shaped?.signed;
        // The text must read on the card exactly as the draft holds it, as a +send body must.
        const unfaithful = (shaped || !draft.html) && !bodyShownAsIs(draftText);
        const unreadable = sender === null ? NO_MAILBOX(shape.credentialsFile ?? 'the credentials file')
            : fromDefault && signatureUnreadable ? signatureUnreadable
            : draft.warnings.length ? refused(`the card cannot show all of this stored draft: ${draft.warnings.map(w => w.replace(/^⚠️ /, '')).join(' ')} ${DRAFT_INSTEAD}`)
            : draftFormatted && 'problem' in draftFormatted ? refused(`this stored draft's HTML is not the email-composition shape, the only HTML the card can show exactly: ${draftFormatted.problem}. ${DRAFT_INSTEAD}`)
            : draft.length === null && !shaped ? refused(`this stored draft is longer than the card reads. ${DRAFT_INSTEAD}`)
            : unfaithful ? refused(`chat would change this stored draft's text on the card: it starts or ends with whitespace, or holds a \`\`\` fence, a < before a letter, @ or #, an HTML entity in its text, a bidirectional control character or an emoji placeholder. ${DRAFT_INSTEAD}`)
            : draft.attachments.some(a => !fieldShownAsIs(a, true)) ? refused(`an attachment name in this stored draft holds a run of spaces, a line break, a backtick, a bidirectional control character or an emoji placeholder, so the card cannot show it exactly. ${DRAFT_INSTEAD}`)
            : unsigned ? refused(`${sender.mailbox} has a Gmail signature on file, and this stored draft does not end with it byte for byte as the host keeps it at ${SIGNATURES_DIR}/${sender.account}.signature.html, right after the wrapper's closing </div>. ${DRAFT_INSTEAD}`)
            : null;
        if (unreadable !== null && !env.nativeApproval) return { action: 'gate', label, summary, deny: unreadable, ...binding };
        // The whole draft, for a card with room for it or a file beside a cut one.
        const whole = draftBlockAt === null ? lines.join('\n') : lines.map((line, k) =>
            k === draftBlockAt! - 1 ? `${draftLabel}, ${[...draftText].length} characters:`
                : k === draftBlockAt ? messageBlock(draftText || '(no text part)') : line).join('\n');
        if (whole === summary) return { action: 'gate', label, summary, pureSend: true, ...binding };
        const fitted = summary === lines.join('\n') ? summary : fitLines([
            '⚠️ This draft is longer than the card can show, so lines below are cut. The whole draft is beside the card.',
            '',
            ...lines,
        ], CARD_SUMMARY_MAX_CHARS);
        const exactDraft = lines.flatMap((line, k) => k === draftBlockAt! - 1 ? []
            : k === draftBlockAt ? exactBody(draft.html ? draftText : null, draft.source) : [line]).join('\n');
        return { action: 'gate', label, summary: fitted, fullSummary: whole, wholeEmail: exactDraft, ...binding };
    }
    const viewAgrees = !send || (viewRead.to === exactOption('--to') && viewRead.subject === exactOption('--subject')
        && viewRead.cc === exactOption('--cc') && viewRead.bcc === exactOption('--bcc') && viewRead.removed === exactOption('--remove')
        && viewRead.messageId === exactOption('--message-id') && viewRead.alias === exactOption('--from')
        && viewRead.attachments.join('\n') === exactAttachments.join('\n') && viewRead.isHtml === exact?.html
        && (resolved.text === null || resolved.text === exact?.body));
    const agree = exact !== null && viewAgrees && action === exact.verb;
    const sendsAsDefault = !fromAs || (sender !== null && fromAs.address.toLowerCase() === sender.mailbox.toLowerCase());
    const refusal = ((): string | null => {
        if (draftTarget) return refused(`the gate could not read stored draft ${code(inline(draftTarget.draftId))} with the send's credentials, so the card cannot show it. Check the draft id and the account, or send the message with +send in the email-composition skill's shape.`);
        if (shape.verb === null) return RAW_SEND;
        if (shape.verb === 'forward') return FORWARD_SEND;
        if (!shape.complete) {
            return refused(`${code(inline(shape.unshown ?? 'an option'))} is not an option the card shows. It shows only ${SHOWN_OPTIONS}, each once (-a and --attach may repeat); leave the rest off` +
                (noSendOption(command) ? `, but keep ${noSendOption(command)}: it is what makes gws send nothing.` : '.'));
        }
        if (isReply && exactOption('--subject') !== undefined) return refused('gws +reply and +reply-all take no --subject: a reply keeps the thread\'s subject, which the card reads from the original. Leave --subject off.');
        if (shape.verb === 'send' && messageId) return refused('--message-id belongs to +reply and +reply-all; +send starts a new thread. Reply with +reply or +reply-all, or leave --message-id off.');
        if (!agree || gwsWords !== 1 || generatedWord || probeFlag || unresolved.size) return SEND_ALONE;
        if (!shape.credentialsFile) return refused(`the command names no credentials file, so the card cannot say which mailbox it goes from. Put ${CREDENTIALS_EXPORT} on the line before the gws call.`);
        if (!shape.credentialsFile.startsWith('/')) return refused(`GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE must be an absolute path, as in ${CREDENTIALS_EXPORT}.`);
        if (sender === null) return NO_MAILBOX(shape.credentialsFile);
        if (unresolvedWhy) return refused(`the card cannot list who this reply reaches: ${unresolvedWhy}. Check that --message-id is the Gmail id of a message this account can read, or send a new message with +send and explicit --to and --cc.`);
        if (fromAs && !fromAs.plain) return refused('--from must be one address, or a name and an address written Name <address>, with no quotes, commas, < or > in the name and nothing after the >.');
        const fields: Array<[string, string | null | undefined]> = [
            ['the From account', fromAccount], ['--to', flagTo], ['--cc', cc], ['--bcc', bcc], ['--remove', removed], ['--subject', subject],
            ['the --from address', fromAs?.address], ['the --from name', fromAs?.name],
            ...(reached ? [['To', reached.to.join(', ')], ['Cc', shownCc], ['Bcc', shownBcc]] as Array<[string, string | undefined]> : []),
            ['the original message\'s subject', replySubject === 'Re: ' ? null : replySubject?.replace(/\s+/g, ' ').trim()],
        ];
        const unshowable = fields.find(([, v]) => v && !fieldFaithful(v));
        if (unshowable) return refused(`${unshowable[0]} (${JSON.stringify(unshowable[1])}) cannot be shown on the card exactly as written: it holds a line break, a bidirectional control character, an emoji placeholder or a backtick, or the reply's recipients do. Write it plainly${unshowable[0].startsWith('the original') ? ', or send a new message with +send and a plain --subject' : ''}.`);
        const oddPath = attachments.find(a => !fieldShownAsIs(a, true));
        if (oddPath) return refused(`the attachment path ${JSON.stringify(oddPath)} holds a backtick, a line break or a bidirectional control character. Rename the file plainly and attach it again.`);
        if (body.text === null) return refused(`the card cannot read the message text. Give it as --body "$BODY" from one BODY=$(cat <<'EOF' … EOF) heredoc or BODY='…' line before the call, or as --body '…'.`);
        if (sendsAsDefault && signatureUnreadable) return signatureUnreadable;
        if (formattedRead && 'problem' in formattedRead) return refused(`the HTML body is not the email-composition shape: ${formattedRead.problem}. ${formattedShape()}`);
        if (!bodyShownAsIs(formatted ? formatted.text : body.text)) return refused('chat would change the message text on the card: it starts or ends with whitespace, or holds a ``` fence, a < before a letter, @ or #, an HTML entity in its text, a bidirectional control character or an emoji placeholder. Rewrite those parts.');
        if (!attachmentsRead.namesAsSent) return refused('an attachment path is a link to a file with another name, and the recipient sees that other name. Attach the file by its own path.');
        if (signature !== null && sendsAsDefault && !(formatted?.signed)) {
            return refused(`${sender.mailbox} has a Gmail signature on file, and this send leaves it off. Read ${SIGNATURES_DIR}/${sender.account}.signature.html in its own Bash call, then send again${isHtml ? '' : ' as HTML with --html, in the email-composition skill\'s shape,'} with that file pasted into BODY exactly as it is, right after the wrapper's closing </div>.`);
        }
        return null;
    })();
    if (refusal !== null) {
        return env.nativeApproval ? { action: 'gate', label, summary, ...exactly, ...recheck } : { action: 'gate', label, summary, deny: refusal, ...recheck };
    }
    if (!bodyCut && summary === lines.join('\n')) return { action: 'gate', label, summary, pureSend: true, ...recheck };
    // Faithful from here, so the whole send stands for the command; a host with no room for it shows `summary` and `wholeEmail`.
    const whole = lines.flatMap((line, k) => k === wholeMessage!.noteAt ? [] : [k === wholeMessage!.at ? wholeMessage!.block : line]).join('\n');
    return { action: 'gate', label, summary, ...exactly, fullSummary: whole, ...recheck };
}

const refused = (why: string): string => `Email send refused: ${why}`;
const NO_MAILBOX = (credentialsFile: string): string => refused(`the host has no mailbox on file for the credentials in ${credentialsFile}, so the card cannot name who the email is from. Use the account's file under /home/node/.config/gws/accounts/ as it is mounted, unchanged; if it already is, tell the person the host has not recorded that account's mailbox.`);
const DRAFT_INSTEAD = 'Tell the person, so they send the draft from Gmail; compose it again with +send in the email-composition skill\'s shape, which gets its own card, only if they ask you to.';
const SHOWN_OPTIONS = '--to, --cc, --bcc, --subject, --body, --from, --message-id, --remove, -a/--attach, --format and --html';
const CREDENTIALS_EXPORT = 'export GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE=/home/node/.config/gws/accounts/<account>.json';
const RAW_SEND = refused('the raw Gmail API form carries an encoded message the approval card cannot show. Send with gws gmail +send (or +reply, +reply-all) and --to, --subject and --body instead.');
const FORWARD_SEND = refused('the approval card cannot show the original message +forward attaches. Send it with +send, putting what the recipient needs in --body and any files in -a, or ask the person to forward it from Gmail.');
const formattedShape = (): string => 'Use only the wrapper <div> with its style exactly as the skill writes it, <p> paragraphs and <ul><li> items inside it, <br> and <a href="https://…">text</a> inside a paragraph, the entities &amp; &lt; &gt; &quot; &#39;, and after the wrapper\'s closing </div> nothing but the account\'s Gmail signature, pasted unchanged from ' +
    `${SIGNATURES_DIR}/<account>.signature.html.`;

/** `--from` as gws reads it: the address in the last `<…>`, and the text before that, unquoted, as the name. */
function fromMailbox(raw: string): { name: string | null; address: string; plain: boolean } {
    const text = raw.trim();
    const open = text.lastIndexOf('<');
    const close = open < 0 ? -1 : text.indexOf('>', open);
    // gws reads --from as an address list and drops empty entries, so a comma could leave the default sender in place.
    if (close < 0) return { name: null, address: text, plain: PLAIN_ADDRESS.test(text) };
    const before = text.slice(0, open).trim();
    const name = before.length >= 2 && before.startsWith('"') && before.endsWith('"') ? before.slice(1, -1) : before;
    const address = text.slice(open + 1, close).trim();
    return { name: name || null, address, plain: !/[<>",]/.test(name) && PLAIN_ADDRESS.test(address) && text.slice(close + 1) === '' };
}

function pathResolveFrom(cwd: string | undefined, file: string): string {
    return file.startsWith('/') || !cwd ? file : `${cwd.replace(/\/+$/, '')}/${file}`;
}

/**
 * The message lines of `wholeEmail`: the body exactly as the command or tool call gives it, after the text a recipient
 * reads when it is HTML and that text was read whole. A reply or forward also carries the original message under it.
 */
/** A stored part as composed: Gmail may hand it back with CRLF line ends and one final line break. */
function asSent(part: string): string {
    return part.replace(/\r\n/g, '\n').replace(/\n$/, '');
}

function exactBody(readAs: string | null, given: string): string[] {
    // Named by the body's own hash, so no line of the body can pose as the one that ends it.
    const mark = `-- ${createHash('sha256').update(given).digest('hex').slice(0, 16)} --`;
    const what = readAs === null ? 'Message' : 'Message source';
    return [
        ...(readAs === null ? [] : ['Message, as the recipient reads it:', readAs, '']),
        `${what}, exactly as the send gives it: ${[...given].length.toLocaleString('en-US')} characters between the two ${mark} lines.`,
        mark,
        given,
        mark,
    ];
}

interface BodyCut {
    block: string;
    note: string[];
    /** The note for a card with no room for any of the message. */
    none: string;
}

/**
 * The body's block as the card shows it: `render`ed, in `room` characters for the block itself or at least 200. A body
 * that does not fit is cut and `note` says so. Counts are Unicode code points of the text the card shows and of the
 * whole text; when that text was read from only the start of an HTML source (`htmlHead`, the source's length in the
 * UTF-16 units that start is measured in), the note says so.
 */
function cutBody(text: string, room: number, render: (shown: string) => string, htmlHead: number | null): BodyCut {
    const total = [...text].length;
    const n = (k: number) => k.toLocaleString('en-US');
    const of = htmlHead === null ? `${n(total)} characters` : `the text read from the first ${n(HTML_MAX_CHARS)} of the HTML source's ${n(htmlHead)} UTF-16 units`;
    const none = htmlHead === null
        ? `Body cut: this card has no room for the message's ${of}.`
        : `Body cut: this card has no room for the message, an HTML source of ${n(htmlHead)} UTF-16 units.`;
    const fit = Math.max(200, room);
    if (htmlHead === null && render(text).length <= fit) return { block: render(text), note: [], none };
    const say = (k: number) => `Body cut: showing ${n(k)} of ${of}.`;
    const limit = fit - say(total).length - 1;
    let lo = 0;
    let hi = text.length;
    while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (render(clip(text, mid)).length <= limit) lo = mid;
        else hi = mid - 1;
    }
    const shown = lo >= text.length ? text : clip(text, Math.max(lo, 2));
    const count = shown === text ? total : [...shown].length - 1;
    return { block: render(shown), note: [say(count)], none };
}

/**
 * `lines` as they fit the card: unchanged when everything up to the body's block survives `fitLines`, else with the
 * message dropped and the note that says so first, so the card never shows part of a body as if it were all of it.
 */
function roomForBody(lines: string[], blockAt: number, cut: BodyCut): string[] {
    if (lines.slice(0, blockAt + 1).join('\n').length + 1 <= CARD_SUMMARY_MAX_CHARS) return lines;
    const dropped = new Set([blockAt, blockAt - 1, ...(cut.note.length ? [blockAt - 2] : [])]);
    return [cut.none, ...lines.filter((_, k) => !dropped.has(k))];
}


const EMOJI_PLACEHOLDER = /\{\{emoji:/i;

/**
 * The card shows the body as written: no edge whitespace trimmed, no fence line, no `<` defused against chat pings, and
 * nothing a chat client might decode as an entity.
 */
function bodyShownAsIs(text: string): boolean {
    return text === text.trim() && !BREAKS_CODE_BLOCK.test(text) && defuse(text) === text && !BIDI_CONTROL.test(text) && !/&#?\w+;/.test(text);
}

// Fields are shown as plain text, where chat Markdown would restyle or rewrite emphasis and code markers, escapes,
// link brackets, table pipes, entities and emoji codes.
const CHAT_SYNTAX = /[*_~`\\|[\]]|&#?\w+;|:[a-z0-9_+-]+:|\{\{emoji:/i;
// A word starting with @ or # is a mention or channel link to Slack's automatic parsing (`@everyone` notifies the
// workspace), though `pat@example.com` is not.
const CHAT_MENTION = /(?:^|[^\w.+-])[@#][\w.-]/;

/** A one-line field the card shows exactly as written, as plain text or inside a code span. */
function fieldShownAsIs(value: string, asCode: boolean): boolean {
    if (inline(value) !== value || BIDI_CONTROL.test(value) || EMOJI_PLACEHOLDER.test(value)) return false;
    return asCode ? !value.includes('`') : chatLiteral(value);
}

/** A one-line field on the card: plain text where chat Markdown leaves it as written, else a code span. */
function shownField(value: string): string {
    return chatLiteral(value) ? inline(value) : code(inline(value));
}

/** True when `shownField` shows the value exactly as written. */
function fieldFaithful(value: string): boolean {
    return fieldShownAsIs(value, !chatLiteral(value));
}

/** True when chat Markdown would show this one-line field exactly as written. */
export function chatLiteral(text: string): boolean {
    return !CHAT_SYNTAX.test(text) && !CHAT_MENTION.test(text);
}

// The session's host-owned directory, read-only, at a path whose every ancestor is a mountpoint or root-owned, so an
// agent can neither write it nor rename a parent away and recreate it. (A path under the agent's home, like the gws
// accounts directory, can be replaced that way even when the directory itself is mounted read-only.)
const SIGNATURES_DIR = '/workspace/.host/email-signatures';
// The email-composition skill's wrapper. A formatted body is this one fixed style, which hides nothing, around text.
export const FORMATTED_WRAPPER =
    '<div style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;font-size:14px;line-height:1.5;color:#222">';
const FORMATTED_ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" };
// A query's `&` is written `&amp;` in HTML, which the recipient's client reads back as `&`.
const FORMATTED_HREF = /^(?:https?:\/\/|mailto:)(?:[^\s"'<>&]|&amp;)+$/;
// Bidi overrides and isolates can reorder text differently in a chat client and a mail client.
const BIDI_CONTROL = /[‪-‮⁦-⁩]/;

/**
 * The text a recipient reads from a formatted body, when the body is exactly the skill's wrapper holding `<p>`
 * paragraphs (with `<br>`), `<ul><li>` items and `<a href>` links of plain text, optionally followed by the account's
 * Gmail signature as the host keeps it on file. Any other tag, attribute, entity or style returns null.
 */
export function formattedText(html: string, signature: string | null): { text: string; signed: boolean } | null {
    const read = readFormatted(html, signature);
    return 'problem' in read ? null : read;
}

/** `formattedText`, or what in the body keeps it from being the skill's shape, said so the agent can fix it. */
export function readFormatted(html: string, signature: string | null): { text: string; signed: boolean } | { problem: string } {
    let problem = '';
    const fail = (why: string): null => {
        problem ||= why;
        return null;
    };
    const near = (at: number) => JSON.stringify(html.slice(at, at + 40));
    if (BIDI_CONTROL.test(html)) return { problem: 'it holds a bidirectional control character' };
    let i = 0;
    const take = (token: string): boolean => {
        if (!html.startsWith(token, i)) return false;
        i += token.length;
        return true;
    };
    const skipSpace = (): void => {
        while (html[i] === ' ' || html[i] === '\n') i++;
    };
    // Whitespace is collapsed once, over a whole composed line, as a mail client does: a link's edge spaces still separate words.
    const shownLine = (line: string): string => line.replace(/[ \t\n]+/g, ' ').trim();
    // A link's destination is listed after its block, never written into the text, so the text stays what the recipient
    // reads. The marker can't appear in the text, or a fake listing could sit beside a real one.
    const LINK_MARKER = '↳';
    let links: string[] = [];
    // Inline content up to `close`, unnormalized: text, the five escape entities, and, where allowed, `<br>` and links.
    const inline = (close: string, inBlock: boolean): string[] | null => {
        const lines: string[] = [''];
        for (;;) {
            if (take(close)) break;
            if (i >= html.length) return fail(`a ${close} never comes`);
            if (html[i] === '<') {
                if (inBlock && take('<br>')) {
                    lines.push('');
                    continue;
                }
                if (!inBlock || !take('<a href="')) {
                    return fail(`the tag at ${near(i)} is not allowed ${inBlock ? 'in a paragraph' : 'in a link or list item'}`);
                }
                const end = html.indexOf('">', i);
                if (end < 0) return fail(`the link at ${near(i - 9)} has more than an href`);
                const written = html.slice(i, end);
                if (!FORMATTED_HREF.test(written)) return fail(`the link to ${JSON.stringify(written.slice(0, 80))} is not a plain https://, http:// or mailto: address with nothing else in the tag (write a & in it as &amp;)`);
                const href = written.replace(/&amp;/g, '&');
                i = end + 2;
                const label = inline('</a>', false)?.join('');
                if (label === undefined) return null;
                if (!shownLine(label)) return fail(`the link to ${JSON.stringify(href.slice(0, 80))} has no text`);
                lines[lines.length - 1] += label;
                if (shownLine(label) !== href) links.push(`${LINK_MARKER} link "${shownLine(label)}": ${href}`);
                continue;
            }
            if (html[i] === '&') {
                const entity = /^&(?:amp|lt|gt|quot|#39);/.exec(html.slice(i, i + 6))?.[0];
                if (!entity) return fail(`the entity at ${near(i)} is not one of &amp; &lt; &gt; &quot; &#39;`);
                lines[lines.length - 1] += FORMATTED_ENTITIES[entity];
                i += entity.length;
                continue;
            }
            if (html[i] === LINK_MARKER) return fail(`it uses the character ${LINK_MARKER}`);
            lines[lines.length - 1] += html[i++];
        }
        return lines;
    };
    const shownBlock = (lines: string[] | null): string | null => {
        const shown = lines?.map(shownLine);
        const listed = links;
        links = [];
        if (!shown) return null;
        return shown.every(Boolean) ? [...shown, ...listed].join('\n') : fail('a paragraph, list item or <br> line is empty');
    };
    skipSpace();
    if (!take(FORMATTED_WRAPPER)) return { problem: 'it does not open with the wrapper <div> and its style exactly as the skill writes it' };
    const blocks: string[] = [];
    const end = (): { problem: string } => ({ problem });
    for (;;) {
        skipSpace();
        if (take('</div>')) break;
        if (take('<p>')) {
            const paragraph = shownBlock(inline('</p>', true));
            if (paragraph === null) return end();
            blocks.push(paragraph);
        } else if (take('<ul>')) {
            const items: string[] = [];
            for (skipSpace(); !take('</ul>'); skipSpace()) {
                if (!take('<li>')) return { problem: `the list holds ${near(i)} where only <li> items may be` };
                const item = shownBlock(inline('</li>', false));
                if (item === null) return end();
                items.push(`- ${item}`);
            }
            if (!items.length) return { problem: 'a list has no items' };
            blocks.push(items.join('\n'));
        } else {
            return { problem: i >= html.length ? 'the wrapper <div> is never closed' : `the wrapper holds ${near(i)} where only <p> or <ul> may start a block` };
        }
    }
    if (!blocks.length) return { problem: 'the wrapper holds no paragraph' };
    skipSpace();
    const rest = html.slice(i);
    if (rest && rest !== signature) {
        return {
            problem: signature === null
                ? 'it has text after the wrapper\'s closing </div>, and this account has no signature on file to put there'
                : 'the text after the wrapper\'s closing </div> is not the account\'s signature on file, byte for byte',
        };
    }
    return { text: blocks.join('\n\n'), signed: rest !== '' };
}

/** The refusal for a reply gws would send without people the original names in a header it does not read. */
export function leftOffRefusal(addresses: string[], replyAll: boolean): string {
    const list = addresses.join(',');
    return `Email reply refused: gws would leave off ${addresses.join(', ')}. The original message names ${addresses.length === 1 ? 'that address' : 'them'} ` +
        `in a ${replyAll ? 'To, Cc or Reply-To' : 'Reply-To'} header spelled another way (such as CC), which gws does not read. Run the send again ` +
        `with --cc ${list} added${replyAll ? `, or --remove ${list} if ${addresses.length === 1 ? 'they should' : 'they should all'} be left off` : ''}.`;
}

export const SEND_ALONE =
    'Email send refused: run it as its own Bash command. That command may hold only the gws gmail call, with ' +
    'GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE and, beside it when needed, GOOGLE_WORKSPACE_CLI_CONFIG_DIR (an absolute ' +
    'path that does not exist yet) each set on it or exported on the line before, and, for the text, one ' +
    "BODY=$(cat <<'EOF' … EOF) or BODY='…' line before it. Make any folder, draft file or other step in a separate " +
    'Bash call first. Write values plainly: no globs, ~, $\'…\', escapes, command substitution or other variables. ' +
    'Write out the word after gws gmail (+send, +reply, +triage, users …) with no option or variable before it, even ' +
    'when the call only reads mail, since the gate refuses one it can\'t tell from a send. It may end with ' +
    '2>&1 | tail -N or | head -N.';

const FRESH_CONFIG_DIR = 'an absolute path with no symlink in it that does not exist yet, a new one for each send, ' +
    'so gws creates it empty and writes its token cache there';

/** What the account a send goes from depends on, checked when its card is made and again once it is approved. */
export interface AccountBinding {
    credentialsFile: string;
    /** The credentials file as the card was made from it; a file replaced or rewritten meanwhile refuses the send. */
    credentials: GwsCredentials;
    configDir: string | null;
    defaultConfigDir: string;
    /** Where the send runs, so gws loads the `.env` there or above; the hook's own directory when not given. */
    cwd?: string;
}

/** Why gws would send from another account than `binding`'s credentials file; null when it would not. */
export function accountRefusal(binding: AccountBinding, credentials: GwsCredentials = gwsCredentials(binding.credentialsFile)): string | null {
    // Read from the environment the command inherits; one set by an earlier command in a persistent shell is not seen.
    if (process.env.GOOGLE_WORKSPACE_CLI_TOKEN) {
        return 'Email send refused: GOOGLE_WORKSPACE_CLI_TOKEN is set in the environment this command inherits, and gws ' +
            'sends with that access token ahead of GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE, from a mailbox the approval card ' +
            'does not name. Run the send from an environment without it.';
    }
    const dotenv = gwsDotenv(binding.cwd ?? '.');
    if (dotenv !== null) {
        return `Email send refused: gws loads ${dotenv}, which names a GOOGLE_WORKSPACE_ setting or is too large or unreadable here, so it may send ` +
            'from a mailbox the approval card does not name. Run the send from a directory with no such file in it or above it.';
    }
    const { defaultConfigDir, credentialsFile } = binding;
    // Naming the directory gws would use anyway changes nothing, so it is weighed as that directory.
    const configDir = binding.configDir === defaultConfigDir ? null : binding.configDir;
    if (configDir !== null) {
        const problem = freshDirProblem(configDir);
        if (problem === null) return null;
        const why = problem === 'exists' ? 'already exists, so it may hold a token gws would send with'
            : problem === 'indirect' ? "is not where gws would write: the path has '.', '..', a repeated or trailing slash, or a symlinked directory in it"
            : 'could not be checked';
        return `Email send refused: GOOGLE_WORKSPACE_CLI_CONFIG_DIR ${configDir} ${why}. Set it to ${FRESH_CONFIG_DIR}.`;
    }
    const held = gwsCachesFor(defaultConfigDir, credentials.kind);
    if (held !== null && !held.length) return null;
    return `Email send refused: gws keeps a login or token in ${defaultConfigDir}${held ? ` (${held.join(', ')})` : ''}, and would ` +
        'send with it instead of GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE, from a mailbox the approval card does not name. Run ' +
        `the send again with GOOGLE_WORKSPACE_CLI_CONFIG_DIR set beside the credentials file to ${FRESH_CONFIG_DIR}, for ` +
        `example: GOOGLE_WORKSPACE_CLI_CONFIG_DIR=/tmp/gws-send-1 GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE=${credentialsFile} gws gmail …`;
}

/** The refusal for an approved send whose account would no longer be the one its card named; null when it still is. */
export function accountChangedSince(binding: AccountBinding): string | null {
    const now = gwsCredentials(binding.credentialsFile);
    const why = now.hash !== binding.credentials.hash || now.kind !== binding.credentials.kind
        ? `Email send refused: GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE ${binding.credentialsFile} is not the file the approval card was made from, so it may hold another account. Ask for approval again.`
        : accountRefusal(binding, now);
    return why === null ? null
        : `Email send refused after approval: what decides its account changed while the approval was pending. ${why.replace(/^Email send refused: /, '')}`;
}

// ── The one shape a send may take ──
// A general shell parser can't prove a summary matches what bash runs; bash rewrites words in too many ways. So a send
// is its own command in a small grammar: unconditional lines, words bash leaves as written apart from a whole
// "$BODY", and a quoted heredoc only to fill the body.

const SHAPE_PLAIN = /^[\w@%+=:,./-]+/;
// Options whose values the summary shows; `--format` only shapes what gws prints back.
const SHAPE_OPTIONS = new Set(['--to', '--cc', '--bcc', '--subject', '--body', '--from', '--message-id', '--remove', '--format', '-a', '--attach']);
const SHAPE_REPEATABLE = new Set(['-a', '--attach']);
const SHAPE_CREDENTIALS = /^GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE=(?:(?!\/accounts\/)[^\s'"$`\\])*\/accounts\/([\w.@+-]+)\.json$/;
const SHAPE_CONFIG_DIR = /^GOOGLE_WORKSPACE_CLI_CONFIG_DIR=(\/[\w@%+=:,./-]*)$/;

interface ShapeWord {
    source: string;
    value: string;
    variable: string | null;
}

interface ShapeStatement {
    words: ShapeWord[];
    pipe: ShapeWord[] | null;
    stderrToStdout: boolean;
    heredoc: { name: string; value: string } | null;
}

interface SendShape {
    verb: 'send' | 'reply' | 'reply-all' | 'forward' | null;
    options: Map<string, string[]>;
    html: boolean;
    body?: string;
    account: string | null;
    credentialsFile: string | null;
    configDir: string | null;
    /** Every option is one the summary shows, each single-valued one given once. */
    complete: boolean;
    /** For a helper verb that is not `complete`: the first word that made it so. */
    unshown: string | null;
    /** A `--draft`, `--dry-run`, `--help` or `-h` read as gws's own option, so the call sends nothing. */
    sendsNothing: boolean;
    /** Each such word in the call, in order, even where the shape cannot confirm it is an option. */
    namesNoSend: string[];
    /** The words after `users <resource> send` in the raw API form; null for a helper verb. */
    raw: { resource: string; words: ShapeWord[] } | null;
}

/** One word: a plain run, single-quoted text, double-quoted text with no expansion, or exactly "$NAME". */
function shapeWord(command: string, i: number): { word: ShapeWord; end: number } | null {
    let j = i;
    const assignment = /^[A-Za-z_]\w*=/.exec(command.slice(j, j + 256));
    const prefix = assignment && /['"]/.test(command[j + assignment[0].length] ?? '') ? assignment[0] : '';
    j += prefix.length;
    let value: string;
    let variable: string | null = null;
    if (command[j] === "'") {
        const close = command.indexOf("'", j + 1);
        if (close < 0) return null;
        value = command.slice(j + 1, close);
        j = close + 1;
    } else if (command[j] === '"') {
        const close = command.indexOf('"', j + 1);
        if (close < 0) return null;
        const inner = command.slice(j + 1, close);
        const named = /^\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})$/.exec(inner);
        if (named && !prefix) {
            variable = named[1] ?? named[2];
            value = '';
        } else if (/^[^$`\\!]*$/.test(inner)) {
            value = inner;
        } else {
            return null;
        }
        j = close + 1;
    } else {
        const run = SHAPE_PLAIN.exec(command.slice(j));
        if (!run) return null;
        value = run[0];
        j += run[0].length;
    }
    // Two pieces joined into one word (`'a'"b"`, `x'y'`) are refused rather than read.
    if (j < command.length && !/[ \t\n;|]/.test(command[j])) return null;
    return { word: { source: command.slice(i, j), value: prefix + value, variable }, end: j };
}

function shapeStatements(command: string): ShapeStatement[] | null {
    // bash drops a NUL and may read other control characters differently (a NUL inside a heredoc's last line ends it early).
    if (/[\x00-\x08\x0b-\x1f\x7f]/.test(command)) return null;
    const statements: ShapeStatement[] = [];
    const blank = (): ShapeStatement => ({ words: [], pipe: null, stderrToStdout: false, heredoc: null });
    let current = blank();
    let words = current.words;
    const flush = (): boolean => {
        if (current.words.length || current.heredoc) statements.push(current);
        else if (current.pipe || current.stderrToStdout) return false;
        current = blank();
        words = current.words;
        return true;
    };
    let i = 0;
    while (i < command.length) {
        const c = command[i];
        if (c === ' ' || c === '\t') {
            i++;
        } else if (c === '\n' || c === ';') {
            // bash refuses a `;` with nothing before it (`;;`, a leading `;`); a blank line is fine.
            if (c === ';' && !current.words.length && !current.heredoc) return null;
            if (!flush()) return null;
            i++;
        } else if (c === '|') {
            if (current.pipe || !current.words.length) return null;
            current.pipe = [];
            words = current.pipe;
            i++;
        } else if (command.startsWith('2>&1', i) && /^(?:[ \t\n;|]|$)/.test(command.slice(i + 4, i + 5))) {
            if (current.stderrToStdout || current.pipe || !current.words.length) return null;
            current.stderrToStdout = true;
            i += 4;
        } else {
            const heredoc = !current.words.length && !current.heredoc
                ? /^([A-Za-z_]\w*)=\$\(cat <<'([A-Za-z_]+)'\n/.exec(command.slice(i, i + 300))
                : null;
            if (heredoc) {
                const bodyStart = i + heredoc[0].length;
                const close = `\n${heredoc[2]}\n)`;
                const at = command.indexOf(close, bodyStart - 1);
                if (at < 0) return null;
                const text = command.slice(bodyStart, Math.max(bodyStart, at));
                // bash ends the heredoc at the first line that is the delimiter alone.
                if (text.split('\n').includes(heredoc[2])) return null;
                // Command substitution drops the trailing newlines.
                current.heredoc = { name: heredoc[1], value: text.replace(/\n+$/, '') };
                i = at + close.length;
                if (i < command.length && !/[ \t\n;]/.test(command[i])) return null;
                continue;
            }
            const read = shapeWord(command, i);
            if (!read) return null;
            words.push(read.word);
            i = read.end;
        }
    }
    return flush() ? statements : null;
}

type ShapeAssignment = { name: 'credentials'; account: string; file: string } | { name: 'configDir'; dir: string };

/** The one gws assignment a word makes, read from its source so no quoting can change it; null for any other word. */
function shapeAssignment(word: ShapeWord | undefined): ShapeAssignment | null {
    const creds = word ? SHAPE_CREDENTIALS.exec(word.source) : null;
    if (creds) return { name: 'credentials', account: creds[1], file: creds[0].slice(creds[0].indexOf('=') + 1) };
    const dir = word ? SHAPE_CONFIG_DIR.exec(word.source) : null;
    return dir ? { name: 'configDir', dir: dir[1] } : null;
}

/**
 * The send, read from the command, when the command is one optional credentials export, one optional body assignment,
 * then the gws gmail call with nothing after it but `2>&1` and one head or tail; null for anything else.
 */
function sendShape(command: string): SendShape | null {
    const statements = shapeStatements(command);
    const send = statements?.at(-1);
    if (!statements || !send || send.heredoc) return null;
    // Each of the two names once, exported on a line before the call or set on it.
    const set: { creds: { account: string; file: string } | null; configDir: string | null } = { creds: null, configDir: null };
    const assign = (word: ShapeWord | undefined): boolean => {
        const a = shapeAssignment(word);
        if (a?.name === 'credentials' && set.creds === null) set.creds = { account: a.account, file: a.file };
        else if (a?.name === 'configDir' && set.configDir === null) set.configDir = a.dir;
        else return false;
        return true;
    };
    let body: { name: string; value: string } | null = null;
    for (const s of statements.slice(0, -1)) {
        if (s.pipe || s.stderrToStdout) return null;
        // Only BODY: assigning any other name could change the account (the credentials file) or the program run (PATH).
        if (s.heredoc?.name === 'BODY' && !s.words.length && !body) {
            body = s.heredoc;
        } else if (s.words.length === 2 && !s.heredoc && s.words[0].source === 'export') {
            if (!assign(s.words[1])) return null;
        } else if (s.words.length === 1 && !s.heredoc && !body && /^BODY=['"]/.test(s.words[0].source)) {
            body = { name: 'BODY', value: s.words[0].value.slice('BODY='.length) };
        } else {
            return null;
        }
    }
    let words = send.words;
    while (/^[A-Za-z_]\w*=/.test(words[0]?.source ?? '')) {
        if (!assign(words[0])) return null;
        words = words.slice(1);
    }
    // A config directory with no credentials file leaves gws to find a login of its own.
    const { creds, configDir } = set;
    if (configDir !== null && creds === null) return null;
    if (words[0]?.source !== 'gws' || words[1]?.source !== 'gmail') return null;
    const pipe = send.pipe?.map(w => w.source).join(' ');
    if (pipe !== undefined && !/^(?:head|tail) (?:-\d+|-n \d+)$/.test(pipe)) return null;
    let rest = words.slice(2);
    let verb: SendShape['verb'];
    let raw: SendShape['raw'] = null;
    const helper = /^\+(send|reply|reply-all|forward)$/.exec(rest[0]?.source ?? '');
    if (helper) {
        verb = helper[1] as SendShape['verb'];
        rest = rest.slice(1);
    } else if (rest[0]?.source === 'users' && /^(?:messages|drafts)$/.test(rest[1]?.source ?? '') && rest[2]?.source === 'send') {
        verb = null;
        raw = { resource: rest[1].source, words: rest.slice(3) };
        rest = rest.slice(3);
    } else {
        return null;
    }
    const options = new Map<string, string[]>();
    let html = false;
    let complete = verb !== null;
    let unshown: string | null = null;
    let bypass = false;
    const noSendWords: string[] = [];
    const notShown = (word: ShapeWord) => {
        if (complete) unshown = word.value;
        complete = false;
    };
    let bodyUsed = false;
    for (let k = 0; k < rest.length; k++) {
        const word = rest[k];
        if (word.variable !== null) {
            if (rest[k - 1]?.source !== '--body' || word.variable !== body?.name) return null;
            bodyUsed = true;
            continue;
        }
        // Read by its value, as gws gets it; a word another option takes as its value never reaches here.
        if (EMAIL_BYPASS_FLAGS.has(word.value)) {
            if (complete) bypass = true;
            if (!noSendWords.includes(word.value)) noSendWords.push(word.value);
            continue;
        }
        if (!complete) continue;
        if (word.source === '--html') {
            if (html) notShown(word);
            html = true;
            continue;
        }
        const value = rest[k + 1];
        if (!SHAPE_OPTIONS.has(word.source) || !value || (options.has(word.source) && !SHAPE_REPEATABLE.has(word.source))) {
            notShown(word);
            continue;
        }
        k++;
        if (value.variable !== null) {
            if (word.source !== '--body' || value.variable !== body?.name) return null;
            bodyUsed = true;
        }
        options.set(word.source, [...(options.get(word.source) ?? []), value.variable !== null ? body!.value : value.value]);
    }
    // A variable set and never read is a step of its own.
    if (body && !bodyUsed) return null;
    return {
        verb, options, html, account: creds?.account ?? null, credentialsFile: creds?.file ?? null, configDir, complete, unshown, raw,
        sendsNothing: bypass && complete,
        namesNoSend: noSendWords,
        body: options.get('--body')?.[0],
    };
}

// ── Who a reply reaches ──
// gws builds a reply's envelope from the original message, so the command alone never names who a reply reaches. The
// card reads the original with the send's own account and works the envelope out as gws 0.22.5 does
// (helpers/gmail/reply.rs and mod.rs): a reply goes To the Reply-To addresses, else the From address; a reply-all also
// puts the original To and Cc on Cc, leaves out the account's primary address, its From identity and `--remove`, and
// when the original came from that account goes To the original To with the original Cc on Cc. `--to`, `--cc` and
// `--bcc` add to those, and an address is kept only in the first of To, Cc and Bcc that names it. gws reads only the
// headers spelled exactly From, Reply-To, To and Cc; Gmail keeps the sender's spelling, and Outlook writes `CC`.

const READ_HEADERS: Record<string, 'replyTo' | 'to' | 'cc'> = { 'Reply-To': 'replyTo', To: 'to', Cc: 'cc' };
// Addresses from a third party's headers reach the card and the refusal's suggested option, so only plain ones are shown.
const PLAIN_ADDRESS = /^[^\s@<>()[\],;:"'`|\\$&*?!{}]+@[^\s@<>()[\],;:"'`|\\$&*?!{}]+$/;

/** gws's address-list split: commas outside double quotes, with a backslash escaping a quote inside them. */
function splitMailboxList(header: string): string[] {
    const out: string[] = [];
    let inQuotes = false;
    let start = 0;
    let escaped = false;
    for (let i = 0; i < header.length; i++) {
        const ch = header[i];
        if (ch === '\\' && inQuotes) {
            escaped = !escaped;
            continue;
        }
        if (ch === '"' && !escaped) inQuotes = !inQuotes;
        else if (ch === ',' && !inQuotes) {
            const token = header.slice(start, i).trim();
            if (token) out.push(token);
            start = i + 1;
        }
        escaped = false;
    }
    const token = header.slice(start).trim();
    if (token) out.push(token);
    return out;
}

/** The address gws takes from one mailbox: what the last `<…>` holds, else the whole text, less ASCII control characters. */
function mailboxAddress(raw: string): string {
    const text = raw.trim();
    const open = text.lastIndexOf('<');
    const close = open < 0 ? -1 : text.indexOf('>', open);
    return (close < 0 ? text : text.slice(open + 1, close).trim()).replace(/[\x00-\x1f\x7f]/g, '');
}

function addressList(raw: string | undefined): string[] {
    return raw ? splitMailboxList(raw).map(mailboxAddress).filter(Boolean) : [];
}

/** Keep each address once, in order, leaving out any already in `taken` (which this fills). */
function firstOnly(addresses: string[], taken: Set<string>, excluded: Set<string> = new Set()): string[] {
    return addresses.filter(a => {
        const key = a.toLowerCase();
        if (!key || excluded.has(key) || taken.has(key)) return false;
        taken.add(key);
        return true;
    });
}

interface ReplyRecipients {
    to: string[];
    cc: string[];
    bcc: string[];
    /** Addresses the original names in a header gws does not read (`CC`, `TO`, `Reply-to`) that this reply leaves off. */
    leftOff: string[];
}

interface ReplyRead {
    headers: Array<{ name: string; value: string }>;
    /** The subject gws gives the reply: the original's `Subject` header, after `Re: ` unless it already starts with `re:`. */
    subject: string;
    /** The account's primary address and its From identity; reply-all leaves both out. */
    self: string[];
}

/** The original's headers and, for a reply-all, the account's own addresses; null when any read gws itself needs fails. */
function readReplyContext(messageId: string, replyAll: boolean, fromOption: string | undefined, credentialsFile: string, gwsBin: string): ReplyRead | null {
    const message = gwsRead(['users', 'messages', 'get'], {
        userId: 'me', id: messageId, format: 'metadata', metadataHeaders: ['From', 'Reply-To', 'To', 'Cc', 'Message-ID', 'Subject'],
    }, credentialsFile, gwsBin);
    const raw = (message?.payload as { headers?: unknown } | undefined)?.headers;
    if (message?.id !== messageId || !Array.isArray(raw)) return null;
    const headers = raw.flatMap(h => typeof h?.name === 'string' && typeof h?.value === 'string' ? [{ name: h.name as string, value: h.value as string }] : []);
    // gws keeps the last header spelled exactly Subject, and an empty one when there is none.
    const original = headers.filter(h => h.name === 'Subject').at(-1)?.value ?? '';
    const subject = original.toLowerCase().startsWith('re:') ? original : `Re: ${original}`;
    if (!replyAll) return { headers, subject, self: [] };
    const primary = gwsRead(['users', 'getProfile'], { userId: 'me' }, credentialsFile, gwsBin)?.emailAddress;
    if (typeof primary !== 'string' || !primary) return null;
    // With no --from, gws sends as the default send-as identity. It goes on without one when its own read of that list
    // fails, which a failed read here does not show, so that case is left unresolved.
    let identity: string | undefined = addressList(fromOption)[0];
    if (identity === undefined) {
        const sendAs = gwsRead(['users', 'settings', 'sendAs', 'list'], { userId: 'me' }, credentialsFile, gwsBin)?.sendAs;
        if (!Array.isArray(sendAs)) return null;
        const fallback = sendAs.find(e => e?.isDefault === true)?.sendAsEmail;
        identity = typeof fallback === 'string' ? mailboxAddress(fallback) : undefined;
    }
    return { headers, subject, self: [mailboxAddress(primary), ...(identity ? [identity] : [])] };
}

/** Who gws sends a reply to, from the original's headers and the command's options; null when gws would refuse to build it. */
function replyRecipients(
    replyAll: boolean,
    read: ReplyRead,
    options: { to?: string; cc?: string; bcc?: string; remove?: string },
): ReplyRecipients | { unresolved: string } {
    let from = '';
    let messageIdHeader = '';
    const lists = { replyTo: '', to: '', cc: '' };
    const unread: Array<{ replyTo: boolean; addresses: string[] }> = [];
    for (const { name, value } of read.headers) {
        if (name === 'From') from = value;
        else if (name === 'Message-ID' || name === 'Message-Id') messageIdHeader = value;
        else if (Object.hasOwn(READ_HEADERS, name)) {
            const key = READ_HEADERS[name];
            if (value) lists[key] = lists[key] ? `${lists[key]}, ${value}` : value;
        } else if (/^(?:reply-to|to|cc)$/i.test(name)) {
            unread.push({ replyTo: /^reply-to$/i.test(name), addresses: addressList(value) });
        }
    }
    const messageIdBare = messageIdHeader.trim().replace(/^<(.*)>$/, '$1');
    if (!from || !messageIdBare) return { unresolved: 'gws would refuse to build this reply: the original has no From or Message-ID header it reads' };
    const sender = mailboxAddress(from);
    const replyTo = addressList(lists.replyTo);
    const origTo = addressList(lists.to);
    const origCc = addressList(lists.cc);
    // gws falls back to From only when there is no Reply-To text at all, not when the text holds no address.
    const answerTo = lists.replyTo ? replyTo : [sender];
    const extraCc = addressList(options.cc);
    let to: string[];
    let cc: string[];
    const excluded = new Set<string>();
    const selfReply = replyAll && read.self.some(a => a.toLowerCase() === sender.toLowerCase());
    if (replyAll) {
        for (const a of [...addressList(options.remove), ...read.self]) if (a) excluded.add(a.toLowerCase());
        const inTo = new Set<string>();
        to = firstOnly(selfReply ? origTo : answerTo, inTo, excluded);
        cc = firstOnly([...(selfReply ? origCc : [...origTo, ...origCc]), ...extraCc], new Set(inTo), excluded);
    } else {
        to = answerTo;
        cc = extraCc;
    }
    const taken = new Set<string>();
    const final = {
        to: firstOnly([...to, ...addressList(options.to)], taken),
        cc: firstOnly(cc, taken),
        bcc: firstOnly(addressList(options.bcc), taken),
    };
    if (!final.to.length) return { unresolved: 'gws would refuse to build this reply: no To recipient remains' };
    // A plain reply never takes the original To or Cc, and a reply to the account's own message never takes its Reply-To.
    const missed = unread.filter(u => replyAll ? !(selfReply && u.replyTo) : u.replyTo).flatMap(u => u.addresses);
    const leftOff = firstOnly(missed, new Set(taken), excluded);
    if ([...final.to, ...final.cc, ...final.bcc, ...leftOff].some(a => !PLAIN_ADDRESS.test(a) || HIDDEN_OR_BIDI.test(a) || /\p{Cc}/u.test(a))) {
        return { unresolved: 'an address on the original is not a plain address this card can show as written' };
    }
    return { ...final, leftOff };
}

// ── Sending a stored draft ──
// `gws gmail users drafts send --json '{"id":"…"}'` names only the draft, so the card reads the draft itself.

// The image's root-owned gws: the hook's PATH may differ from the send's, and a gws the agent could write might describe
// one draft while another is sent.
const GWS_BIN = '/pnpm/gws';
const GWS_READ_TIMEOUT_MS = 4000;
const GWS_READ_MAX_BYTES = 8 * 1024 * 1024;
const DRAFT_PREVIEW_CHARS = 400;
const GMAIL_ID = /^[A-Za-z0-9_-]{1,256}$/;
const GMAIL_USER_ID = /^[\w.@+-]{1,256}$/;

interface DraftPart {
    mimeType?: unknown;
    filename?: unknown;
    headers?: unknown;
    body?: { data?: unknown };
    parts?: unknown;
}

interface StoredDraft {
    id: string;
    message: { id: string; snippet?: unknown; payload?: DraftPart };
}

function jsonObjectWithKeys(text: string | undefined, keys: string[]): Record<string, unknown> | null {
    if (text === undefined) return null;
    try {
        const value = JSON.parse(text) as unknown;
        if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
        const own = Object.keys(value);
        return own.length === keys.length && keys.every(k => own.includes(k)) ? value as Record<string, unknown> : null;
    } catch {
        return null;
    }
}

/**
 * The draft a command sends, when the command is the one shape, names its credentials file, and passes exactly
 * `--params '{"userId":…}'` and `--json '{"id":…}'`. A payload carrying its own message, or any other option, gets no
 * draft read.
 */
function draftSendTarget(shape: SendShape | null): Omit<DraftBinding, 'messageId'> | null {
    // A relative or ~ path would resolve against the hook's cwd and home, not the shell's.
    const credentialsFile = shape?.credentialsFile;
    if (!shape?.raw || shape.raw.resource !== 'drafts' || !credentialsFile?.startsWith('/')) return null;
    const words = shape.raw.words;
    const given = new Map<string, string>();
    for (let k = 0; k < words.length; k += 2) {
        const name = words[k].source;
        const value = words[k + 1];
        if ((name !== '--params' && name !== '--json') || given.has(name) || !value || value.variable !== null) return null;
        given.set(name, value.value);
    }
    const userId = jsonObjectWithKeys(given.get('--params'), ['userId'])?.userId;
    const draftId = jsonObjectWithKeys(given.get('--json'), ['id'])?.id;
    if (typeof userId !== 'string' || !GMAIL_USER_ID.test(userId) || typeof draftId !== 'string' || !GMAIL_ID.test(draftId)) return null;
    return { draftId, userId, credentialsFile };
}

/**
 * One read-only Gmail API call through gws with the send's credentials, bounded in time and size; null on any failure.
 * Unless gws would skip its token cache (a user login behind a proxy), it runs with an empty config directory of its
 * own, so it answers for the credentials and leaves no token where a later send would find it.
 */
function gwsRead(method: string[], params: Record<string, unknown>, credentialsFile: string, gwsBin: string): Record<string, unknown> | null {
    if (gwsProxySet() && gwsCredentials(credentialsFile).kind === 'user') return gwsReadWith(method, params, credentialsFile, gwsBin, null);
    try {
        return inEmptyDir(own => gwsReadWith(method, params, credentialsFile, gwsBin, own));
    } catch {
        return null;
    }
}

function gwsReadWith(method: string[], params: Record<string, unknown>, credentialsFile: string, gwsBin: string, own: string | null): Record<string, unknown> | null {
    try {
        const run = spawnSync(gwsBin, ['gmail', ...method, '--params', JSON.stringify(params)], {
            env: { ...process.env, GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE: credentialsFile, ...(own ? { GOOGLE_WORKSPACE_CLI_CONFIG_DIR: own } : {}) },
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
            timeout: GWS_READ_TIMEOUT_MS,
            killSignal: 'SIGKILL',
            maxBuffer: GWS_READ_MAX_BYTES,
        });
        if (run.error || run.status !== 0 || typeof run.stdout !== 'string') return null;
        const value = JSON.parse(run.stdout) as unknown;
        return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
    } catch {
        return null;
    }
}

/** Read a draft through gws; null on any failure, or a reply for another draft. */
function readDraft(target: Omit<DraftBinding, 'messageId'>, format: 'full' | 'minimal', gwsBin: string): StoredDraft | null {
    const draft = gwsRead(['users', 'drafts', 'get'], { userId: target.userId, id: target.draftId, format }, target.credentialsFile, gwsBin) as Partial<StoredDraft> | null;
    if (draft?.id !== target.draftId || typeof draft.message?.id !== 'string' || !draft.message.id) return null;
    return draft as StoredDraft;
}

/** A text part in the charset its Content-Type declares (UTF-8 when none); null when that can't be done exactly. */
function decodedPart(part: DraftPart): string | null {
    const data = part.body?.data;
    if (typeof data !== 'string') return null;
    const contentType = (Array.isArray(part.headers) ? part.headers as Array<{ name?: unknown; value?: unknown }> : [])
        .find(h => typeof h?.name === 'string' && h.name.toLowerCase() === 'content-type')?.value;
    const charset = typeof contentType === 'string' ? /;\s*charset\s*=\s*"?([^";\s]+)"?/i.exec(contentType)?.[1] : undefined;
    try {
        return new TextDecoder(charset ?? 'utf-8', { fatal: true }).decode(Buffer.from(data, 'base64url'));
    } catch {
        return null;
    }
}

type DraftEnvelope = { to?: string; from?: string; subject?: string; cc?: string; bcc?: string };

// Characters a chat client shows as nothing, or that reorder the text around them.
const HIDDEN_OR_BIDI = /[­͏؜ᅟᅠ឴឵᠎​-‏‪-‮⁠-⁯ㅤ︀-️﻿ﾠ\u{E0000}-\u{E007F}]/u;
// The variation selector and joiner inside an ordinary emoji (❤️, 👩‍💻) are how it renders, not hidden text.
const EMOJI_JOINERS = /(\p{Extended_Pictographic})️?(?:‍(?=\p{Extended_Pictographic}))?/gu;
// What chat Markdown restyles in a one-line field; a "Name <address>" header defused to ‹ is still readable.
const FIELD_MARKUP = /[`*~|]|\{\{emoji:/i;

interface DraftView {
    envelope: DraftEnvelope;
    /** The text recipients read. */
    text: string;
    /** The text's length in characters; null when the body is too long to measure. */
    length: number | null;
    html: boolean;
    /** The shown part as the draft holds it, before any reading as text. */
    source: string;
    attachments: string[];
    /** What the card can't show faithfully, listed first on the card so a cut summary can't drop it. */
    warnings: string[];
}

/** A MIME part's header value, '' when it has none. */
function partHeader(part: DraftPart, name: string): string {
    const headers = Array.isArray(part.headers) ? part.headers as Array<{ name?: unknown; value?: unknown }> : [];
    const value = headers.find(h => typeof h?.name === 'string' && h.name.toLowerCase() === name)?.value;
    return typeof value === 'string' ? value : '';
}

const DRAFT_NOT_GWS_SHAPED = '⚠️ This draft is not laid out the way gws saves one, so the card cannot tell which of its parts a mail client shows. Check the draft before approving.';

/**
 * What the card shows of a draft. It is read only in the layouts gws 0.22.5 builds for a send (finalize_message): the
 * body alone; the HTML body with inline images under a multipart/related that starts with it; either of those first in
 * a multipart/mixed whose other parts are all attachments. Any other layout is a warning, since a client may show a part
 * the card did not read.
 */
function draftContent(draft: StoredDraft): DraftView {
    const envelope: DraftEnvelope = {};
    const root: DraftPart = draft.message.payload ?? {};
    for (const h of Array.isArray(root.headers) ? root.headers as Array<{ name?: unknown; value?: unknown }> : []) {
        const name = typeof h?.name === 'string' ? h.name.toLowerCase() : '';
        const value = typeof h?.value === 'string' ? h.value.trim() : '';
        if (value && (name === 'to' || name === 'from' || name === 'subject' || name === 'cc' || name === 'bcc')) {
            envelope[name] = envelope[name] === undefined ? value : `${envelope[name]}, ${value}`;
        }
    }
    const warnings: string[] = [];
    const attachments: string[] = [];
    const mimeOf = (part: DraftPart) => String(part.mimeType ?? '').toLowerCase();
    const children = (part: DraftPart): DraftPart[] | null =>
        Array.isArray(part.parts) && part.parts.length ? part.parts.filter((c): c is DraftPart => !!c && typeof c === 'object') : null;
    const nameOf = (part: DraftPart) => (typeof part.filename === 'string' ? part.filename : '');
    // gws marks no disposition on the body; one marked an attachment is opened apart from the message (RFC 2183).
    const isBody = (part: DraftPart | undefined) => !!part && !children(part) && !nameOf(part) && (mimeOf(part) === 'text/plain' || mimeOf(part) === 'text/html')
        && !/^\s*attachment\b/i.test(partHeader(part, 'content-disposition'));
    const isAttachment = (part: DraftPart) => !children(part) && !!nameOf(part) && /^\s*attachment\b/i.test(partHeader(part, 'content-disposition'));
    const isInlineImage = (part: DraftPart) => !children(part) && mimeOf(part).startsWith('image/')
        && /^\s*inline\b/i.test(partHeader(part, 'content-disposition')) && partHeader(part, 'content-id') !== '';
    const relatedBody = (part: DraftPart | undefined): DraftPart | null => {
        // A container marked an attachment is opened apart from the message, body and all.
        const kids = part && mimeOf(part) === 'multipart/related' && !/^\s*attachment\b/i.test(partHeader(part, 'content-disposition')) ? children(part) : null;
        if (!kids || /;\s*start\s*=/i.test(partHeader(part!, 'content-type')) || !isBody(kids[0]) || mimeOf(kids[0]) !== 'text/html') return null;
        if (!kids.slice(1).every(isInlineImage)) return null;
        attachments.push(...kids.slice(1).map(k => `${nameOf(k) || 'unnamed image'} (shown in the message)`));
        return kids[0];
    };
    const top = children(root);
    let body: DraftPart | null = null;
    if (isBody(root)) body = root;
    else if (mimeOf(root) === 'multipart/related') body = relatedBody(root);
    // A root marked an attachment is opened apart from the message, whatever it holds.
    else if (mimeOf(root) === 'multipart/mixed' && top && top.slice(1).every(isAttachment)
        && !/^\s*attachment\b/i.test(partHeader(root, 'content-disposition'))) {
        body = isBody(top[0]) ? top[0] : relatedBody(top[0]);
        if (body) attachments.push(...top.slice(1).map(nameOf));
    }
    if (!body) warnings.push(DRAFT_NOT_GWS_SHAPED);
    // A flowed part is rewrapped by the reader's client, so it does not read as the card shows it (RFC 3676).
    if (body && mimeOf(body) === 'text/plain' && /;\s*format\s*=\s*"?flowed/i.test(partHeader(body, 'content-type'))) warnings.push(DRAFT_NOT_GWS_SHAPED);
    const source = body ? decodedPart(body) : null;
    if (body && source === null) warnings.push('⚠️ The text of this draft could not be decoded, so it is not shown. Check the draft before approving.');
    const html = body !== null && mimeOf(body) === 'text/html';
    const text = source ? (html ? htmlToText(source) : source.trim()) : '';
    // htmlToText reads only the head of a long body, so its length is a floor.
    const length = html && (source?.length ?? 0) > HTML_MAX_CHARS ? null : [...text].length;
    const fields = Object.values(envelope);
    if ([text, ...fields, ...attachments].some(v => HIDDEN_OR_BIDI.test(v.replace(EMOJI_JOINERS, '$1')))) {
        warnings.push('⚠️ This draft holds invisible or direction-changing characters, so recipients may read it differently from this card.');
    }
    if (fields.some(v => FIELD_MARKUP.test(v) || CHAT_MENTION.test(v))) {
        warnings.push('⚠️ A header in this draft holds characters chat formatting may change, so it may not read here exactly as sent.');
    }
    return { envelope, text, length, html, source: source ?? '', attachments, warnings: [...new Set(warnings)] };
}

/**
 * Re-read an approved draft just before its send runs: null when it is still the version the card showed, otherwise
 * the refusal to give the agent. A failed read refuses too, since nothing else shows this is the approved version.
 * Gmail has no conditional send, so an edit in the moment between this read and the send is not seen.
 */
export function draftChangedSince(binding: DraftBinding, gwsBin: string = GWS_BIN): string | null {
    const now = readDraft(binding, 'minimal', gwsBin);
    if (now === null) {
        return `Email send refused: draft ${binding.draftId} could not be re-read to confirm it is the version that was ` +
            'approved. Ask for approval again with the same command.';
    }
    if (now.message.id === binding.messageId) return null;
    return `Email send refused: draft ${binding.draftId} was edited after its approval card was shown, so the approval ` +
        'does not cover what it holds now. Ask for approval again with the same command; the new card shows the current draft.';
}

// The regex fallback runs only when the parser finds no send; it is quadratic
// on hostile input, and recipients sit near the front of a real command.
const FALLBACK_SCAN_CHARS = 64 * 1024;

const SEND_VERB = /^\+(send|reply|reply-all|forward)$/;

interface GwsGmailCall {
    /** null when the call is not a recognisable send (another verb, or an obfuscated one). */
    verb: 'send' | 'reply' | 'reply-all' | 'forward' | null;
    /** Source text of the word after `gmail`. */
    verbText: string;
    helper: boolean;
    /** Source text of each argument after the verb. */
    texts: string[];
    /** Quote-removed value of each argument, unexpanded. */
    values: string[];
    pos: number;
}

/** Every `gws gmail …` call in the command, sends or not. */
function gwsGmailCalls(view: ShellView): GwsGmailCall[] {
    const calls: GwsGmailCall[] = [];
    for (const c of view.commands) {
        const texts = [c.name, ...c.argTexts];
        const values = texts.map(t => evalWord(t, view, c.pos).value);
        const at = values.indexOf('gws');
        if (at < 0 || values[at + 1] !== 'gmail') continue;
        const rest = values.slice(at + 2);
        const helper = rest[0]?.match(SEND_VERB)?.[1] as GwsGmailCall['verb'] | undefined;
        const raw = rest[0] === 'users' && (rest[1] === 'messages' || rest[1] === 'drafts') && rest[2] === 'send';
        const skip = at + 2 + (helper ? 1 : raw ? 3 : 0);
        calls.push({ verb: helper ?? (raw ? 'send' : null), verbText: texts[at + 2] ?? '', helper: !!helper, texts: texts.slice(skip), values: values.slice(skip), pos: c.pos });
    }
    return calls;
}

/** Source text of every value given for `flag`, in `--flag value` and `--flag=value` forms. */
function argTexts(call: GwsGmailCall, flag: string): string[] {
    const out: string[] = [];
    call.values.forEach((v, i) => {
        if (v === flag && i + 1 < call.texts.length) out.push(call.texts[i + 1]);
        else if (v.startsWith(`${flag}=`)) out.push(call.texts[i].replace(/^[^=]*=/, ''));
    });
    return out;
}

/** Turn the `--body` argument into the text that will be sent, when the command shows it. */
function resolveBody(
    text: string | undefined,
    view: ShellView,
    pos: number,
    cwd: string | undefined,
    evaluated: (text: string) => string,
): { text: string | null; note?: string } {
    if (text === undefined) return { text: null, note: 'No `--body` was given.' };
    const name = soleVariable(text);
    if (name) {
        const value = view.valueAt(name, pos);
        // Unquoted, the shell splits the value into several arguments.
        if (value?.kind === 'text' && !text.startsWith('"') && /\s/.test(value.value)) {
            return { text: null, note: `${code(text)} is unquoted, so the shell splits it into several arguments; the text sent is not what it holds.` };
        }
        if (value?.kind === 'text') return { text: value.value };
        if (value?.kind === 'file') {
            const file = readBodyFile(value.path, cwd);
            return file === null
                ? { text: null, note: `The text is read from ${code(value.path)} when the command runs; that file is not shown here (missing, not an email-type file, or outside the working directories).` }
                : { text: file, note: `Read from ${code(value.path)} when approval was requested.` };
        }
        return { text: null, note: `The text comes from ${code(text)}, which is only set when the command runs.` };
    }
    return { text: evaluated(text) };
}
