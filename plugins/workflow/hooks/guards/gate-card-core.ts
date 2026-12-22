/**
 * Shell-reading helpers, and the helpers that describe a gated action to its
 * approver. The description helpers never decide allow, gate or block: a wrong
 * answer can only make the description less informative, never change what
 * runs. Output is plain text because each harness shows it in its own approval
 * surface (a native permission prompt, a chat card, a hand-off message).
 */
import { createHash } from 'crypto';
import { closeSync, lstatSync, mkdtempSync, openSync, readFileSync, readSync, realpathSync, rmSync, statSync } from 'fs';
import { homedir, tmpdir } from 'os';
import { dirname, extname, join, resolve as pathResolve, sep } from 'path';
import { parse } from 'unbash';

// Short enough for the tightest known surface: NanoClaw posts it into a Slack
// block that the adapter cuts at 3000 UTF-16 units, next to its own
// 1400-character command preview. Lengths here are UTF-16 units for that reason.
export const CARD_SUMMARY_MAX_CHARS = 1300;
export const CARD_LABEL_MAX_CHARS = 130;

const FILE_MAX_BYTES = 256 * 1024;
// The HTML-to-text pass is quadratic on hostile input; the description only
// ever shows the first thousand or so characters of the result.
export const HTML_MAX_CHARS = 20_000;

export function clip(text: string, max: number): string {
    if (text.length <= max) return text;
    let out = '';
    for (const ch of text) {
        if (out.length + ch.length > max - 1) break;
        out += ch;
    }
    return out.trimEnd() + '…';
}

export function oneLine(text: string): string {
    return text.replace(/\s+/g, ' ').trim();
}

/** Inline code cannot contain a backtick in chat markdown; swap it so the span stays closed. */
export function code(text: string): string {
    return '`' + unrendered(text.replace(/`/g, 'ʼ')) + '`';
}

// The chat library turns `{{emoji:name}}` into an emoji anywhere on a card, code included, so a card shows the
// placeholder broken by a zero-width space: what it shows is the literal text that will be sent.
export function unrendered(text: string): string {
    return text.replace(/\{\{(?=emoji:)/gi, '{\u200b{');
}

// Slack turns `<!channel>`, `<@U…>`, `<#C…>` and `<url|label>` into pings and
// links when a harness posts the text there.
export function defuse(text: string): string {
    return text.replace(/<(?=[!@#a-z])/gi, '‹');
}

/** Untrusted text on one line, so it cannot forge further lines of the description. */
export function inline(text: string): string {
    return defuse(oneLine(text));
}

/** Untrusted multi-line text, quoted. */
export function quoteBlock(text: string): string {
    return unrendered(defuse(text)).split('\n').map(line => `> ${line}`).join('\n');
}

// The card reaches the approver as chat Markdown. A code block shows the body literally; a line that opens or closes a
// fence would end it early, so such a body is shown quoted instead and never stands in for the command.
// Slack's mrkdwn also ends a block at backticks mid-line, and the adapter rewrites `{{emoji:…}}` placeholders anywhere.
export const BREAKS_CODE_BLOCK = /^\s*(?:`{3,}|~{3,})|`{3,}|\{\{emoji:/im;

/** Untrusted multi-line text as the card shows a message: in a code block, so chat reads every character literally. */
export function messageBlock(text: string): string {
    return BREAKS_CODE_BLOCK.test(text) ? quoteBlock(text) : ['```', defuse(text), '```'].join('\n');
}

/** What a shell variable holds at a point in a command, as far as the text proves. */
export type ShellValue =
    | { kind: 'text'; value: string }
    | { kind: 'file'; path: string }
    | { kind: 'runtime' };

export interface ShellCommand {
    name: string;
    /** Each argument's source text, quotes included. */
    argTexts: string[];
    pos: number;
}

export interface ShellView {
    commands: ShellCommand[];
    valueAt(name: string, pos: number): ShellValue | undefined;
    commandAt(pos: number): ShellCommand | undefined;
}

// Deeper than any real command; past it the walk gives up so a hostile one
// costs milliseconds, not seconds.
const WALK_MAX_DEPTH = 200;

// unbash computes a word's `parts` lazily, so it is not among the node's own keys.
function walk(node: unknown, visit: (n: any, nested: boolean) => void, nested = false, seen = new WeakSet<object>(), depth = 0): void {
    if (!node || typeof node !== 'object' || seen.has(node as object)) return;
    if (depth > WALK_MAX_DEPTH) throw new RangeError('command nests too deeply to describe');
    spend(1);
    seen.add(node as object);
    if (Array.isArray(node)) {
        for (const child of node) walk(child, visit, nested, seen, depth + 1);
        return;
    }
    const record = node as Record<string, any>;
    visit(record, nested);
    const inner = nested || record.type === 'CommandExpansion' || record.type === 'ProcessSubstitution';
    for (const child of Object.values(record)) walk(child, visit, inner, seen, depth + 1);
    if ('text' in record && !Object.prototype.hasOwnProperty.call(record, 'parts')) walk(record.parts, visit, inner, seen, depth + 1);
}

/** A command line the guard can't parse the way bash will run it; callers treat it as unreadable and block. */
export class ShellParseError extends Error {
    /** What unbash read of the line, when its own parse finished. */
    script?: any;
    /** Where the character that stopped the reading is in the line, when that is known. */
    at?: number;
}

// ShellParseErrors with a refusal of their own.
export const EXPANSION_QUOTE = 'a quote inside a parameter expansion';
export const DOLLAR_QUOTE = "a $' inside double quotes";
const UNREAD_WORD = 'a word the parser can end somewhere other than bash does';

// unbash reads a heredoc delimiter by its first character, so `E"O"F`, `'E'OF` or `"E\OF"` give it a different
// delimiter from bash's and it reads the commands after the body as more body.
const SHELL_METACHARS = ' \t\n;&|<>()';
const HEREDOC_REWRITES_MAX = 32;

/**
 * The delimiter bash takes from the heredoc word starting at `i`: the word with its quotes removed and nothing
 * expanded, quoted when any part of it is. Null for a word whose expansion or continuation this does not model.
 */
function bashHeredocDelimiter(src: string, i: number): { delimiter: string; quoted: boolean; end: number } | null {
    if (src[i] === '#') return null;
    let delimiter = '';
    let quoted = false;
    let j = i;
    while (j < src.length && !SHELL_METACHARS.includes(src[j])) {
        const c = src[j];
        if (c === "'") {
            const close = src.indexOf("'", j + 1);
            if (close < 0) return null;
            delimiter += src.slice(j + 1, close);
            quoted = true;
            j = close + 1;
        } else if (c === '"') {
            let k = j + 1;
            for (; k < src.length && src[k] !== '"'; k++) {
                if (src[k] === '$' || src[k] === '`') return null;
                if (src[k] === '\\') {
                    const next = src[k + 1];
                    if (next === undefined || next === '\n') return null;
                    if ('"\\$`'.includes(next)) {
                        delimiter += next;
                        k++;
                        continue;
                    }
                }
                delimiter += src[k];
            }
            if (k >= src.length) return null;
            quoted = true;
            j = k + 1;
        } else if (c === '\\') {
            const next = src[j + 1];
            if (next === undefined || next === '\n') return null;
            delimiter += next;
            quoted = true;
            j += 2;
        } else if (c === '`' || (c === '$' && /^[('"{[]/.test(src[j + 1] ?? ''))) {
            return null;
        } else {
            delimiter += c;
            j++;
        }
    }
    return j === i || delimiter.includes('\n') ? null : { delimiter, quoted, end: j };
}

/** Where the heredoc word of redirect `r` starts in `src`, past its operator and any blanks. */
function heredocWordStart(src: string, r: any): number | null {
    const op = src.indexOf('<<', r.pos);
    if (op < 0 || op >= r.end) return null;
    let i = op + (r.operator === '<<-' ? 3 : 2);
    while (src[i] === ' ' || src[i] === '\t') i++;
    return i;
}

/** The heredoc redirects of a script outside its command substitutions, whose offsets index the script's own text. */
function heredocRedirects(node: unknown, out: any[] = [], seen = new WeakSet<object>(), depth = 0): any[] {
    if (!node || typeof node !== 'object' || seen.has(node as object)) return out;
    if (depth > WALK_MAX_DEPTH) throw new ShellParseError('command nests too deeply to read');
    seen.add(node as object);
    const record = node as Record<string, any>;
    if (depth > 0 && (record.type === 'CommandExpansion' || record.type === 'ProcessSubstitution')) return out;
    if ((record.operator === '<<' || record.operator === '<<-') && typeof record.pos === 'number') out.push(record);
    for (const child of Object.values(record)) heredocRedirects(child, out, seen, depth + 1);
    return out;
}

// A heredoc operator (`<<`, `<<-`), not a here-string (`<<<`).
const HEREDOC_OPERATOR = /(?<!<)<<(?!<)/;

/**
 * Whether unbash left a heredoc's redirect out of the tree: it drops the redirects of a command with no name and no
 * assignment (`<<EOF`, `>f <<EOF`) and of a coproc, so a heredoc on one of those is never checked. Only such a node
 * whose own source span holds a heredoc operator counts — a bare `>f` beside an unrelated heredoc or here-string does
 * not.
 */
function dropsRedirects(node: unknown, src: string, seen = new WeakSet<object>(), depth = 0): boolean {
    if (!node || typeof node !== 'object' || seen.has(node as object)) return false;
    if (depth > WALK_MAX_DEPTH) throw new ShellParseError('command nests too deeply to read');
    seen.add(node as object);
    const r = node as Record<string, any>;
    if (depth > 0 && (r.type === 'CommandExpansion' || r.type === 'ProcessSubstitution')) return false;
    const nameless = r.type === 'Command' && !r.name && !r.prefix?.length && !r.suffix?.length && !r.redirects?.length;
    if ((r.type === 'Coproc' || nameless) && typeof r.pos === 'number' && typeof r.end === 'number'
        && HEREDOC_OPERATOR.test(src.slice(r.pos, r.end))) return true;
    return Object.values(r).some(child => dropsRedirects(child, src, seen, depth + 1));
}

/** The first heredoc in `script` (parsed from `src`) whose delimiter unbash read differently from bash, or null. */
function misreadHeredoc(script: unknown, src: string): { start: number; bash: ReturnType<typeof bashHeredocDelimiter> } | null {
    for (const r of heredocRedirects(script).sort((a, b) => a.pos - b.pos)) {
        const start = heredocWordStart(src, r);
        if (start === null) throw new ShellParseError('a heredoc operator the guard cannot locate');
        const bash = bashHeredocDelimiter(src, start);
        if (!bash || bash.delimiter !== String(r.target?.text ?? '') || bash.quoted !== Boolean(r.heredocQuoted) || bash.end !== r.end) {
            return { start, bash };
        }
        if (!bash.quoted && continuationMisread(String(r.content ?? ''), bash.delimiter, r.operator === '<<-')) return { start, bash: null };
    }
    return null;
}

/**
 * Whether bash ends an unquoted heredoc somewhere other than where unbash did. Bash joins a line ending in an unescaped
 * backslash to the next before comparing it with the delimiter; unbash compares physical lines. So a joined line can
 * end the body early, and a body whose last line is continued runs on past unbash's delimiter line.
 */
function continuationMisread(body: string, delimiter: string, stripTabs: boolean): boolean {
    const lines = body.split('\n');
    if (lines.at(-1) === '') lines.pop();
    for (let i = 0; i < lines.length; i++) {
        let line = lines[i];
        let joined = false;
        while (endsInContinuation(line)) {
            if (i + 1 >= lines.length) return true;
            line = line.slice(0, -1) + lines[++i];
            joined = true;
        }
        if (joined && (line === delimiter || (stripTabs && line.replace(/^\t+/, '') === delimiter))) return true;
    }
    return false;
}

function endsInContinuation(line: string): boolean {
    let n = 0;
    while (n < line.length && line[line.length - 1 - n] === '\\') n++;
    return n % 2 === 1;
}

/** The delimiter written so unbash reads it as bash does, in exactly `length` characters, or null when it can't be. */
function canonicalDelimiter(delimiter: string, quoted: boolean, length: number): string | null {
    const forms = quoted
        ? [`'${delimiter}'`, ...(delimiter && ![...SHELL_METACHARS, "'", '"'].some(c => delimiter.includes(c)) ? [`\\${delimiter.replace(/\\/g, '\\\\')}`] : [])]
        : [];
    const form = forms.filter(f => f.length <= length && !(f.startsWith("'") && delimiter.includes("'"))).sort((a, b) => a.length - b.length)[0];
    return form === undefined ? null : ' '.repeat(length - form.length) + form;
}

/**
 * Parse a command line as bash reads it. A heredoc delimiter unbash misreads is rewritten in place, at the same
 * length so every offset still indexes the caller's text, and the line parsed again. Throws ShellParseError when
 * the delimiter can't be determined or rewritten (inside a command substitution, unbash parses it lazily from its
 * own text), so the caller blocks instead of trusting a parse that hides commands.
 */
export function parseShell(command: string): any {
    // Bash 5.2 rejects this as a bad substitution, and unbash reads a command in it.
    if (/\$\{[\s|]/.test(command)) throw new ShellParseError('a ${ } holding a command');
    unreadSubstitution = false;
    parseBudget = PARSE_BUDGET;
    const read: { script?: any } = {};
    let src = command;
    try {
        for (let round = 0; ; round++) {
            try {
                const script = readShell(src, read);
                if (unreadSubstitution) throw new ShellParseError('a $( ) the guard cannot read the way bash does');
                return script;
            } catch (e) {
                if (!(e instanceof ShellParseError)) throw e;
                e.script = read.script;
                if (e.message !== DOLLAR_QUOTE || e.at === undefined || round >= DOLLAR_REWRITES_MAX) throw e;
                // The $ is text, and unbash opens a string at it, so it reads a text character of the same length.
                src = `${src.slice(0, e.at)}¤${src.slice(e.at + 1)}`;
            }
        }
    } finally {
        parseBudget = Infinity;
    }
}

const DOLLAR_REWRITES_MAX = 32;
// Nodes and characters one line's checks may visit; a real command spends a small part of it.
const PARSE_BUDGET = 20_000_000;
let parseBudget = Infinity;

function spend(n: number): void {
    parseBudget -= n;
    if (parseBudget < 0) throw new ShellParseError('a line too complex to read');
}

function readShell(command: string, read: { script?: any }): any {
    if (!command.includes('<<')) return wholeParse((read.script = parse(command)), command);
    let src = command;
    for (let round = 0; round <= HEREDOC_REWRITES_MAX; round++) {
        const ast: any = (read.script = parse(src));
        const misread = misreadHeredoc(ast, src);
        if (!misread) {
            if (dropsRedirects(ast, src)) throw new ShellParseError('a heredoc on a command the parser drops redirects from');
            checkNestedHeredocs(ast);
            return wholeParse(ast, src);
        }
        const { start, bash } = misread;
        if (!bash) throw new ShellParseError('a heredoc delimiter the guard cannot read the way bash does');
        const form = canonicalDelimiter(bash.delimiter, bash.quoted, bash.end - start);
        if (form === null) throw new ShellParseError('a heredoc delimiter the guard cannot read the way bash does');
        src = src.slice(0, start) + form + src.slice(bash.end);
    }
    throw new ShellParseError('too many heredocs to read');
}

/**
 * `script`, when it accounts for everything bash runs from `src`; throws ShellParseError when not. unbash can stop
 * reading partway through a line, or through a substitution, without an error, and bash still runs the rest. bash also
 * joins a line continuation before it reads `$(`, and reads a `$((` whose first paren closes early as a command
 * substitution, where unbash keeps literal text or arithmetic.
 */
function wholeParse(script: any, src: string): any {
    if (/[$<>](?:\\\n)+/.test(src)) throw new ShellParseError('a line continuation right after $, < or >');
    for (let at = src.indexOf('$(('); at >= 0; at = src.indexOf('$((', at + 1)) {
        if (!readsAsArithmetic(src.slice(at), 2)) throw new ShellParseError('arithmetic bash reads as a command substitution');
    }
    covers(script, src);
    const bodies = new Set(heredocRedirects(script).map(r => r.body).filter(Boolean));
    const targets = new Set<unknown>();
    const patterns = new Set<unknown>();
    let error: string | null = null;
    try {
        walk(script, (n, nested) => {
            if (Array.isArray(n.errors) && n.errors.length) error ??= String(n.errors[0].message);
            if (bodies.has(n)) return;
            const text = typeof n.text === 'string' ? n.text : '';
            if (n.operator && n.target) targets.add(n.target);
            if (n.operator && n.right) patterns.add(n.right);
            if (n.operator && n.body) bodies.add(n.body);
            // unbash gives a redirect's target, and an expansion's operand (which has no span), without its quotes.
            if (n.type === undefined ? 'text' in n && n.end > n.pos : n.type === 'Assignment' && /^\w+\[/.test(text)) {
                const raw = !nested ? src.slice(n.pos, n.end) : targets.has(n) ? (n.parts?.map((p: any) => p.text).join('') ?? text) : text;
                const substitutions = (n.parts ?? []).filter((p: any) => p.type === 'ProcessSubstitution').length;
                const misread = misreadWord(raw, n.type === undefined && !patterns.has(n), substitutions);
                if (misread) {
                    throw Object.assign(new ShellParseError(misread.why), nested || misread.at === undefined ? {} : { at: n.pos + misread.at });
                }
            }
            // unbash can end an expansion's text early and lose what follows; bash's own reading ends it at the last `))`.
            if (n.type === 'ArithmeticExpansion' && text.startsWith('$((') && !(readsAsArithmetic(text, 2) && text.endsWith('))') && closesAt(text, 2) === text.length - 2)) {
                throw new ShellParseError('arithmetic the parser ends early');
            }
            // unbash reads a word that spans lines the way it reads a heredoc body: blind to quotes and to `<(`.
            // A heredoc inside the word is read by the substitution's own check; this quote scan can't model its body.
            if (text.includes('\n') && misreadAcrossLines(text, !text.includes('<<'))) {
                throw new ShellParseError('a multi-line word the parser reads differently from bash');
            }
            // unbash keeps a subscript as plain text, so a substitution in one is never read.
            const open = (n.type === 'Assignment' ? text.match(/^[A-Za-z_]\w*\[/) : n.type === 'ParameterExpansion' ? text.match(/^\$\{[#!]?[A-Za-z_]\w*\[/) : null)?.[0].length;
            if (open !== undefined && /\$\(|`|[<>]\(/.test(subscriptAt(text, open))) throw new ShellParseError('a substitution inside an array subscript');
            if (n.type !== 'CommandExpansion' && n.type !== 'ProcessSubstitution') return;
            // Inside backticks bash drops the backslash of \$, \` and \\ before parsing; unbash's offsets index that text.
            covers(n.script, text.startsWith('`') ? text.slice(1, -1).replace(/\\([$`\\])/g, '$1') : text.slice(2, -1));
        });
    } catch (e) {
        throw e instanceof RangeError ? new ShellParseError(e.message) : e;
    }
    if (error) throw new ShellParseError(error);
    return script;
}

/**
 * Whether reading `text` the way unbash reads a heredoc body would lose a command bash runs: an unquoted `<(` or `>(`,
 * which that reading drops, or a `$(` or backtick inside single quotes, which that reading opens and can close past a
 * real substitution beside it.
 */
function misreadAcrossLines(text: string, checkQuoted: boolean): boolean {
    let quote: "'" | '"' | null = null;
    let quoted = false;
    let real = false;
    for (let k = 0; k < text.length; k++) {
        const c = text[k];
        const opens = c === '`' || (c === '$' && text[k + 1] === '(');
        if (quote === "'") {
            if (c === "'") quote = null;
            else if (opens) quoted = true;
        } else if (c === '\\') {
            k++;
        } else if (opens) {
            real = true;
        } else if (quote === '"') {
            if (c === '"') quote = null;
        } else if (c === "'" || c === '"') {
            quote = c;
        } else if ((c === '<' || c === '>') && text[k + 1] === '(') {
            return true;
        }
    }
    return checkQuoted && quoted && real;
}

/**
 * Why bash can end `text`, a word or an assignment to an array element, somewhere other than where unbash did; null when
 * they agree. Bash reads a `'` in a double-quoted `${…}` as a quote and a POSIX shell reads it as text, a backslash
 * escapes a quote inside `$'…'`, and `$'` inside double quotes opens nothing.
 */
function misreadWord(text: string, word: boolean, substitutions: number): { why: string; at?: number } | null {
    const open: Array<{ closer: '"' | '}'; quoted: boolean }> = [];
    for (let k = 0; k < text.length; k++) {
        const c = text[k];
        const next = text[k + 1];
        const top = open.at(-1);
        if (c === '\\' || (c === '$' && next === '$')) {
            k++;
        } else if (c === top?.closer) {
            open.pop();
        } else if (c === '"') {
            open.push({ closer: '"', quoted: true });
        } else if (c === '$' && next === '{') {
            open.push({ closer: '}', quoted: top?.quoted ?? false });
            k++;
        } else if (c === '$' && next === '(') {
            k = next === text[k + 2] && readsAsArithmetic(text.slice(k + 1), 1)
                ? k + 1 + closesAt(text.slice(k + 1), 1) + 1
                : substitutionClose(text, k + 2);
            if (k < 0 || k >= text.length) return { why: UNREAD_WORD };
        } else if (!top && next === '(' && '<>=?*+@!'.includes(c)) {
            if ((c === '<' || c === '>') && --substitutions < 0) return { why: UNREAD_WORD };
            k = substitutionClose(text, k + 2);
            if (k < 0 || k >= text.length) return { why: UNREAD_WORD };
        } else if (c === '$' && next === '[') {
            k = bracketEnd(text, k + 1, [], 0);
            if (k < 0) return { why: UNREAD_WORD };
        } else if (word && !top && SHELL_METACHARS.includes(c)) {
            return { why: UNREAD_WORD };
        } else if (c === '`') {
            k = backtickEnd(text, k);
            if (k < 0) return { why: UNREAD_WORD };
        } else if (c === "'" || (c === '$' && next === "'")) {
            if (open.some(o => o.closer === '}' && (o.quoted || c === '$'))) return { why: EXPANSION_QUOTE };
            if (top?.quoted && c === '$') return { why: DOLLAR_QUOTE, at: k };
            if (top?.quoted) continue;
            k = c === '$' ? ansiCQuoteEnd(text, k + 1) : text.indexOf("'", k + 1);
            if (k < 0) return { why: UNREAD_WORD };
        }
    }
    return open.length ? { why: UNREAD_WORD } : null;
}

/** The text of the subscript opening at `start`, up to its matching `]`; nested brackets and quoted text don't close it. */
function subscriptAt(text: string, start: number): string {
    let depth = 1;
    for (let k = start; k < text.length; k++) {
        const c = text[k];
        if (c === '\\') k++;
        else if (c === "'" || c === '"') {
            const close = text.indexOf(c, k + 1);
            if (close < 0) return text.slice(start);
            k = close;
        } else if (c === '[') depth++;
        else if (c === ']' && --depth === 0) return text.slice(start, k);
    }
    return text.slice(start);
}

/** Index of the `)` closing the paren at `open`, counting as readsAsArithmetic does; -1 when it doesn't close. */
function closesAt(text: string, open: number): number {
    let depth = 0;
    for (let k = open; k < text.length; k++) {
        spend(1);
        const c = text[k];
        if (c === "'" || c === '"') {
            const close = text.indexOf(c, k + 1);
            if (close < 0) return -1;
            k = close;
        } else if (c === '(') {
            depth++;
        } else if (c === ')' && --depth === 0) {
            return k;
        }
    }
    return -1;
}

/** Whether bash reads the `((` whose second paren is at `open` in `text` as arithmetic: that paren must close just before a `)`. */
function readsAsArithmetic(text: string, open: number): boolean {
    let depth = 0;
    for (let k = open; k < text.length; k++) {
        spend(1);
        const c = text[k];
        if (c === '\\' && text[k + 1] === '\n') {
            k++;
            continue;
        }
        if (c === '\\' || c === '`') return false;
        if (c === "'" || c === '"') {
            // A paren inside quotes would need bash's own quote matching to count.
            const close = text.indexOf(c, k + 1);
            if (close < 0 || /[()]/.test(text.slice(k + 1, close))) return false;
            k = close;
        } else if (c === '(') {
            depth++;
        } else if (c === ')' && --depth === 0) {
            return text[k + 1] === ')';
        }
    }
    return false;
}

/**
 * Throws ShellParseError unless the spans of `script`'s nodes and what lies between them account for all of `src`.
 * unbash's statement ends are not reliable (a redirect on an inner group shortens them), so the spans are every
 * command, word and redirect it built. Between them there may only be blanks, `;`, line continuations, comments and,
 * after a line's end, the bodies of that line's heredocs in order.
 */
function covers(script: any, src: string): void {
    const spans: Array<[number, number]> = [];
    const seen = new WeakSet<object>();
    const collect = (node: unknown, depth: number): void => {
        if (!node || typeof node !== 'object' || seen.has(node as object)) return;
        if (depth > WALK_MAX_DEPTH) throw new ShellParseError('command nests too deeply to read');
        seen.add(node as object);
        const r = node as Record<string, any>;
        if (depth > 0 && typeof r.pos === 'number' && typeof r.end === 'number' && r.end > r.pos) spans.push([r.pos, r.end]);
        if (r.type === 'ArithmeticCommand' && !readsAsArithmetic(src.slice(r.pos, r.end), 1)) {
            throw new ShellParseError('arithmetic bash reads as a subshell');
        }
        // A word's parts and a substitution's script are placed relative to their own text.
        for (const [key, child] of Object.entries(r)) if (key !== 'parts' && key !== 'script' && key !== 'parent') collect(child, depth + 1);
    };
    collect(script, 0);
    spans.sort((a, b) => a[0] - b[0]);
    const merged: Array<[number, number]> = [];
    for (const [pos, end] of spans) {
        const last = merged.at(-1);
        if (last && pos <= last[1]) last[1] = Math.max(last[1], end);
        else merged.push([pos, end]);
    }
    const heredocs = heredocRedirects(script).sort((a, b) => a.pos - b.pos);
    const pending: Array<{ body: string; delimiter: string; tabs: boolean }> = [];
    let i = 0;
    const between = (end: number): boolean => {
        while (i < end) {
            const c = src[i];
            if (c === ' ' || c === '\t' || c === ';') {
                i++;
            } else if (c === '\\' && src[i + 1] === '\n') {
                i += 2;
            } else if (c === '#' && startsComment(src, i)) {
                const eol = src.indexOf('\n', i);
                i = eol < 0 ? src.length : eol;
            } else if (c === '\n') {
                i++;
                for (const h of pending.splice(0)) {
                    if (!src.startsWith(h.body, i)) return false;
                    i += h.body.length;
                    // bash ends a body the input ends without its delimiter line there, with a warning.
                    if (i === src.length) continue;
                    if (h.tabs) while (src[i] === '\t') i++;
                    if (!src.startsWith(h.delimiter, i)) return false;
                    i += h.delimiter.length;
                    if (i < src.length && src[i++] !== '\n') return false;
                }
            } else {
                return false;
            }
        }
        return true;
    };
    for (const [pos, end] of merged) {
        if (end <= i) continue;
        if (pos < i || !between(pos)) throw new ShellParseError('text the parser skipped');
        // A heredoc body read off the line's end runs past `pos` when unbash made the body a word of its own.
        if (i > pos) {
            if (end > i) throw new ShellParseError('text the parser skipped');
            continue;
        }
        i = end;
        for (const r of heredocs) {
            if (r.pos < pos || r.pos >= end) continue;
            let eol = src.indexOf('\n', r.end);
            while (eol > 0 && src[eol - 1] === '\\') eol = src.indexOf('\n', eol + 1);
            if (eol >= 0 && eol < end) continue;
            const start = heredocWordStart(src, r);
            const word = start === null ? null : bashHeredocDelimiter(src, start);
            if (!word) throw new ShellParseError('a heredoc operator the guard cannot locate');
            pending.push({ body: String(r.content ?? ''), delimiter: word.delimiter, tabs: r.operator === '<<-' });
        }
    }
    if (!between(src.length) || pending.length) throw new ShellParseError('text the parser skipped');
}

/** Whether bash starts a comment at the `#` at `i`: after a blank, `;` or newline, a line continuation between not counting. */
function startsComment(src: string, i: number): boolean {
    let p = i;
    while (p >= 2 && src[p - 1] === '\n' && src[p - 2] === '\\') p -= 2;
    return p === 0 || ' \t\n;&|'.includes(src[p - 1]);
}

// unbash 2.2.0 finds the `)` closing a `$(` or `<(` without reading heredocs or comments, so a quote or paren in a
// body or comment moves it; bash reads neither for that `)`. Its scan is run with each blanked, and its text taken from
// the real source. Where that scan still closes somewhere other than bash's reading, the text is scanned as written.
// unbash 6 reads bodies itself and lacks these internals, so on any other version nothing is wrapped.
const UNBASH_BODY_BLIND_VERSION = '2.2.0';

// Set when a substitution holding a heredoc or comment can't be read the way bash reads it, so parseShell refuses.
let unreadSubstitution = false;

async function readSubstitutionsPastHeredocBodies(): Promise<void> {
    let lexer: any;
    try {
        const entry = import.meta.resolve('unbash');
        const pkg = await import(new URL('../package.json', entry).href, { with: { type: 'json' } });
        if ((pkg.default ?? pkg).version !== UNBASH_BODY_BLIND_VERSION) return;
        lexer = (await import(new URL('./lexer.js', entry).href)).Lexer;
    } catch {
        return;
    }
    const scan = lexer?.prototype?.extractBalanced;
    const ansi = lexer?.prototype?.readAnsiCQuoted;
    if (typeof scan !== 'function' || typeof ansi !== 'function') return;
    // unbash never returns from a $' that a backslash at the end of the text leaves open.
    lexer.prototype.readAnsiCQuoted = function (this: { src: string; pos: number }): string {
        if (!this.src.endsWith('\\') || ansiCQuoteEnd(this.src, this.pos - 1) >= 0) return ansi.call(this);
        unreadSubstitution = true;
        const text = this.src.slice(this.pos);
        this.pos = this.src.length;
        return text;
    };
    lexer.prototype.extractBalanced = function (this: { src: string; pos: number }): string {
        const src = this.src;
        const start = this.pos;
        if (src.indexOf('<<', start) < 0 && src.indexOf('#', start) < 0) return scan.call(this);
        const blanks: Array<[number, number]> = [];
        const end = substitutionEnd(src, start, blanks, 0);
        if (end < 0) unreadSubstitution = true;
        if (end < 0 || end >= src.length || !blanks.length) return scan.call(this);
        this.src = blanked(src, blanks);
        let inner: string;
        try {
            inner = scan.call(this);
        } finally {
            this.src = src;
        }
        if (start + inner.length === end) return src.slice(start, end);
        this.pos = start;
        return scan.call(this);
    };
}

/** `src` with each span blanked to spaces, its newlines and every offset kept. */
function blanked(src: string, spans: Array<[number, number]>): string {
    let out = '';
    let at = 0;
    for (const [from, to] of [...spans].sort((x, y) => x[0] - y[0])) {
        out += src.slice(at, from) + src.slice(from, to).replace(/[^\n]/g, ' ');
        at = to;
    }
    return out + src.slice(at);
}

/**
 * Index of the `)` closing the `$(` whose text starts at `start` in `src`, as bash reads it: `src.length` when the
 * input ends first, -1 for text this reading does not model.
 */
export function substitutionClose(src: string, start: number): number {
    return substitutionEnd(src, start, [], 0);
}

/**
 * substitutionClose, also adding the span of each heredoc body and comment inside the substitution to `blanks`.
 */
function substitutionEnd(src: string, start: number, blanks: Array<[number, number]>, depth: number): number {
    if (depth > WALK_MAX_DEPTH) return -1;
    let pending: Array<{ delimiter: string; tabs: boolean }> = [];
    let parens = 1;
    // The paren depth of each open `case`, where a `)` closes a pattern instead.
    const cases: number[] = [];
    for (let i = start; i < src.length; i++) {
        spend(1);
        const c = src[i];
        if (c === '\\') {
            i++;
        } else if (c === '$' && src[i + 1] === "'") {
            i = ansiCQuoteEnd(src, i + 1);
            if (i < 0) return -1;
        } else if (c === '$' && (src[i + 1] === '{' || src[i + 1] === '[')) {
            i = bracketEnd(src, i + 1, blanks, depth);
            if (i < 0) return -1;
        } else if (c === "'") {
            i = src.indexOf("'", i + 1);
            if (i < 0) return -1;
        } else if (c === '`') {
            i = backtickEnd(src, i);
            if (i < 0) return -1;
        } else if (c === '"') {
            i = doubleQuoteEnd(src, i, blanks, depth);
            if (i < 0) return -1;
        } else if (c === '#' && (startsComment(src, i) || src[i - 1] === '(')) {
            const eol = src.indexOf('\n', i);
            blanks.push([i, eol < 0 ? src.length : eol]);
            i = (eol < 0 ? src.length : eol) - 1;
        } else if (c === '(' && src[i + 1] === '(' && readsAsArithmetic(src.slice(i), 1)) {
            i += closesAt(src.slice(i), 1) + 1;
        } else if (c === '(') {
            parens++;
        } else if (c === ')') {
            if (cases.at(-1) !== parens && --parens === 0) return i;
        } else if (/^case(?=[\s;&|()]|$)/.test(src.slice(i, i + 5)) && commandStart(src, i, start)) {
            cases.push(parens);
            i += 3;
        } else if (cases.length && /^esac(?=[\s;&|()]|$)/.test(src.slice(i, i + 5)) && commandStart(src, i, start)) {
            cases.pop();
            i += 3;
        } else if (c === '<' && src[i + 1] === '<' && src[i + 2] !== '<' && src[i - 1] !== '<') {
            const tabs = src[i + 2] === '-';
            let w = i + (tabs ? 3 : 2);
            while (src[w] === ' ' || src[w] === '\t') w++;
            const word = bashHeredocDelimiter(src, w);
            if (!word) return -1;
            pending.push({ delimiter: word.delimiter, tabs });
            i = word.end - 1;
        } else if (c === '\n' && pending.length) {
            let p = i + 1;
            for (const h of pending) {
                const bodyStart = p;
                for (;;) {
                    const eol = src.indexOf('\n', p);
                    const raw = src.slice(p, eol < 0 ? src.length : eol);
                    const line = h.tabs ? raw.replace(/^\t+/, '') : raw;
                    if (line === h.delimiter) {
                        blanks.push([bodyStart, p]);
                        p = eol < 0 ? src.length : eol + 1;
                        break;
                    }
                    // Inside $( ), bash 5.2 also ends a body at a line that starts with the delimiter and holds a `)`,
                    // and reads the rest of that line as commands.
                    if (line.startsWith(h.delimiter) && line.includes(')')) return -1;
                    if (eol < 0) {
                        blanks.push([bodyStart, src.length]);
                        p = src.length;
                        break;
                    }
                    p = eol + 1;
                }
            }
            pending = [];
            i = p - 1;
        }
    }
    return src.length;
}

/** Whether the word at `i` is where bash reads a command, so a reserved word there is one. */
function commandStart(src: string, i: number, start: number): boolean {
    let p = i;
    while (p > start && (src[p - 1] === ' ' || src[p - 1] === '\t')) p--;
    if (src[p - 1] === '(' && src[p - 2] === '=') return false;
    if (p === start || ';&|(\n'.includes(src[p - 1])) return true;
    return /(?:^|[\s;&|(])(?:do|then|else|elif|\{|!)$/.test(src.slice(Math.max(start, p - 6), p));
}

/** Index of the `"` closing the one at `open`, reading each substitution inside it whole; -1 when it can't be read. */
function doubleQuoteEnd(src: string, open: number, blanks: Array<[number, number]>, depth: number): number {
    for (let k = open + 1; k < src.length; k++) {
        const c = src[k];
        if (c === '\\') {
            k++;
        } else if (c === '"') {
            return k;
        } else if (c === '`') {
            k = backtickEnd(src, k);
            if (k < 0) return -1;
        } else if (c === '$' && src[k + 1] === '(') {
            k = src[k + 2] === '(' && readsAsArithmetic(src.slice(k + 1), 1)
                ? k + 1 + closesAt(src.slice(k + 1), 1) + 1
                : substitutionEnd(src, k + 2, blanks, depth + 1);
            if (k < 0 || k >= src.length) return -1;
        }
    }
    return -1;
}

/**
 * Index of the `}` or `]` closing the `${` or `$[` whose bracket is at `open`, reading quotes and substitutions inside
 * it whole; -1 when it can't be read. Bash reads no comment or reserved word there, and a `${…}` ends at its first
 * `}` outside a nested `${`, so `${v:-{x}}` is `{x` and a literal `}`.
 */
function bracketEnd(src: string, open: number, blanks: Array<[number, number]>, depth: number): number {
    const [opener, closer] = src[open] === '{' ? ['{', '}'] : ['[', ']'];
    let level = 1;
    for (let k = open + 1; k < src.length; k++) {
        const c = src[k];
        if (c === '\\') {
            k++;
        } else if (c === "'") {
            k = src.indexOf("'", k + 1);
            if (k < 0) return -1;
        } else if (c === '"') {
            k = doubleQuoteEnd(src, k, blanks, depth);
            if (k < 0) return -1;
        } else if (c === '`') {
            k = backtickEnd(src, k);
            if (k < 0) return -1;
        } else if (c === '$' && src[k + 1] === '(') {
            k = substitutionEnd(src, k + 2, blanks, depth + 1);
            if (k < 0 || k >= src.length) return -1;
        } else if (c === '$' && src[k + 1] === opener) {
            level++;
            k++;
        } else if (c === '$' && (src[k + 1] === "'" || src[k + 1] === (opener === '{' ? '[' : '{'))) {
            // Bash reads a $'…', or the other bracket kind, inside here as a unit, and unbash misreads both.
            return -1;
        } else if (c === opener && opener === '[') {
            // Bash nests a bare `[` inside `$[…]`, but inside `${…}` only another `${`.
            level++;
        } else if (c === closer && --level === 0) {
            return k;
        }
    }
    return -1;
}

/** Index of the backtick closing the one at `open`, or -1. */
function backtickEnd(src: string, open: number): number {
    for (let k = open + 1; k < src.length; k++) {
        if (src[k] === '\\') k++;
        else if (src[k] === '`') return k;
    }
    return -1;
}

/** Index of the `'` closing the `$'…'` string whose opening quote is at `open`, or -1. */
function ansiCQuoteEnd(src: string, open: number): number {
    for (let k = open + 1; k < src.length; k++) {
        if (src[k] === '\\') k++;
        else if (src[k] === "'") return k;
    }
    return -1;
}

/** Throws when a heredoc inside a command substitution has a delimiter unbash misread; those can't be rewritten. */
function checkNestedHeredocs(ast: unknown): void {
    try {
        walk(ast, visitSubstitution);
    } catch (e) {
        throw e instanceof RangeError ? new ShellParseError(e.message) : e;
    }
}

function visitSubstitution(n: any): void {
    if (n.type !== 'CommandExpansion' && n.type !== 'ProcessSubstitution') return;
    const text = String(n.text ?? '');
    const backtick = text.startsWith('`');
    const inner = backtick ? text.slice(1, -1) : text.slice(2, -1);
    if (HEREDOC_OPERATOR.test(inner) && dropsRedirects(n.script, inner)) {
        throw new ShellParseError('a heredoc on a command the parser drops redirects from');
    }
    if (!heredocRedirects(n.script).length) return;
    // bash removes backslashes inside backticks before parsing, so their offsets don't index the written text.
    if ((backtick && inner.includes('\\')) || misreadHeredoc(n.script, inner)) {
        throw new ShellParseError('a heredoc inside a command substitution whose delimiter the guard cannot read the way bash does');
    }
}

function catFileOf(script: any): string | null {
    const commands: any[] = [];
    walk(script, n => { if (n.type === 'Command') commands.push(n); });
    if (commands.length !== 1) return null;
    const [cmd] = commands;
    const args = (cmd.suffix || []).map((s: any) => String(s.text ?? s.value ?? ''));
    if (cmd.name?.text !== 'cat' || args.length !== 1 || (cmd.prefix || []).length) return null;
    return /^\/[^\s'"$`\\]*$/.test(args[0]) ? args[0] : null;
}

const ANSI_C_ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', "'": "'", '"': '"', '\\': '\\', a: '\x07', e: '\x1b' };

/** Index just past the `)` that closes the `$(` or `(` starting at `open`. */
function closeParen(text: string, open: number): number {
    let depth = 0;
    for (let i = open; i < text.length; i++) {
        if (text[i] === '(') depth++;
        else if (text[i] === ')' && --depth === 0) return i + 1;
    }
    return text.length;
}

/**
 * Evaluate a word's source text the way bash would, substituting variables the
 * command provably set. `keepQuotes` keeps quote characters for display of a
 * whole command line. Anything only known at run time is left as written and
 * listed in `unresolved`.
 */
export function evalWord(
    text: string,
    view: ShellView,
    pos: number,
    keepQuotes = false,
    // Take an unquoted value whole instead of leaving it unresolved for word splitting: right for a reader of the
    // words joined back together, such as the text echo or printf emits.
    joinSplit = false,
    // Stands in `value` for each expansion only known at run time, so a SQL reader sees where one was; alone, it is a word
    // with a `${…}` whose end can't be read. A reader must take any word touching it as unknown.
    placeholder?: string,
): { value: string; unresolved: string[] } {
    const unresolved: string[] = [];
    const note = (s: string) => { const c = clip(s, 40); if (!unresolved.includes(c)) unresolved.push(c); };
    let out = '';
    let i = 0;
    let quote: '' | '"' = '';
    const dollar = (): void => {
        const rest = text.slice(i);
        const simple = rest.match(/^\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/);
        if (simple) {
            const value = view.valueAt(simple[1] ?? simple[2], pos);
            // Unquoted, the shell splits a value on whitespace into several words.
            if (value?.kind === 'text' && (quote === '"' || joinSplit || !/\s/.test(value.value)) && out.length + value.value.length <= RESOLVE_MAX_CHARS) {
                out += value.value;
            } else { out += placeholder ?? simple[0]; note(simple[0]); }
            i += simple[0].length;
            return;
        }
        let end: number;
        if (rest.startsWith('$(')) {
            end = closeParen(text, i + 1);
            if (placeholder !== undefined) {
                const close = rest.startsWith('$((') && readsAsArithmetic(rest, 2) ? i + closesAt(rest, 2) + 1 : substitutionClose(text, i + 2);
                if (close < 0 || close >= text.length) {
                    note(text.slice(i, end));
                    out = placeholder;
                    i = text.length;
                    return;
                }
                end = close + 1;
            }
        }
        else if (rest.startsWith('${')) {
            const c = text.indexOf('}', i);
            end = c < 0 ? text.length : c + 1;
            if (placeholder !== undefined) {
                const close = bracketEnd(text, i + 1, [], 0);
                // Bash takes a `'` inside a double-quoted `${…}` literally, and bracketEnd as a quote.
                if (close < 0 || (close !== c && quote === '"' && text.slice(i, close).includes("'"))) {
                    note(text.slice(i, end));
                    out = placeholder;
                    i = text.length;
                    return;
                }
                end = close + 1;
            }
        }
        else if (/^\$[0-9#?$!*@-]/.test(rest)) end = i + 2;
        else { out += '$'; i++; return; }
        out += placeholder ?? text.slice(i, end);
        note(text.slice(i, end));
        i = end;
    };
    while (i < text.length) {
        const c = text[i];
        if (quote === '"') {
            if (c === '"') { quote = ''; if (keepQuotes) out += c; i++; }
            else if (c === '\\' && text[i + 1] === '\n') i += 2;
            else if (c === '\\' && i + 1 < text.length && '"\\$`'.includes(text[i + 1])) { if (keepQuotes) out += c; out += text[i + 1]; i += 2; }
            else if (c === '$') dollar();
            else if (c === '`') { const e = text.indexOf('`', i + 1); const end = e < 0 ? text.length : e + 1; out += placeholder ?? text.slice(i, end); note(text.slice(i, end)); i = end; }
            else { out += c; i++; }
        } else if (c === '$' && text[i + 1] === "'") {
            let j = i + 2;
            let literal = '';
            while (j < text.length && text[j] !== "'") {
                if (text[j] === '\\' && j + 1 < text.length) {
                    const esc = text[j + 1];
                    const hex = esc === 'x' ? text.slice(j + 2).match(/^[0-9a-fA-F]{1,2}/)?.[0] : undefined;
                    if (hex) {
                        literal += String.fromCharCode(parseInt(hex, 16));
                        j += 2 + hex.length;
                        continue;
                    }
                    literal += ANSI_C_ESCAPES[esc] ?? `\\${esc}`;
                    j += 2;
                } else literal += text[j++];
            }
            out += keepQuotes ? text.slice(i, Math.min(text.length, j + 1)) : literal;
            i = j + 1;
        } else if (c === "'") {
            const e = text.indexOf("'", i + 1);
            const end = e < 0 ? text.length : e;
            out += keepQuotes ? text.slice(i, Math.min(text.length, end + 1)) : text.slice(i + 1, end);
            i = end + 1;
        } else if (c === '"' || (c === '$' && text[i + 1] === '"')) {
            if (c === '$') i++;
            quote = '"';
            if (keepQuotes) out += '"';
            i++;
        } else if (c === '\\' && text[i + 1] === '\n') {
            i += 2;
        } else if (c === '\\' && i + 1 < text.length) {
            if (keepQuotes) out += c;
            out += text[i + 1];
            i += 2;
        } else if (c === '$') dollar();
        else if (c === '`') { const e = text.indexOf('`', i + 1); const end = e < 0 ? text.length : e + 1; out += placeholder ?? text.slice(i, end); note(text.slice(i, end)); i = end; }
        else { out += c; i++; }
    }
    return { value: out, unresolved };
}

// Only a shell builtin can change the calling shell's variables; an external
// program runs in its own process. So a command keeps variables trusted only if
// it is not a builtin, or is one of these, which never assign.
const BASH_BUILTINS = new Set([
    'alias', 'bg', 'bind', 'break', 'builtin', 'caller', 'cd', 'command', 'compgen', 'complete', 'compopt',
    'continue', 'declare', 'dirs', 'disown', 'echo', 'enable', 'eval', 'exec', 'exit', 'export', 'false', 'fc',
    'fg', 'getopts', 'hash', 'help', 'history', 'jobs', 'kill', 'let', 'local', 'logout', 'mapfile', 'popd',
    'printf', 'pushd', 'pwd', 'read', 'readarray', 'readonly', 'return', 'set', 'shift', 'shopt', 'source',
    'suspend', 'test', 'times', 'trap', 'true', 'type', 'typeset', 'ulimit', 'umask', 'unalias', 'unset', 'wait',
    '.', ':', '[',
]);
const NON_ASSIGNING_BUILTINS = new Set([
    'cd', 'echo', 'exit', 'false', 'help', 'jobs', 'kill', 'pwd', 'return', 'shift', 'times', 'true', 'type',
    'ulimit', 'umask', ':',
]);
// Nodes that may assign any variable: a function body runs wherever it is
// called, and arithmetic or a coproc can set names the text does not spell out.
const ASSIGNING_NODES = new Set(['Function', 'ArithmeticCommand', 'ArithmeticFor', 'ArithmeticExpansion', 'Coproc', 'TestCommand']);
// Variables the shell sets itself, so an assignment does not decide their value.
const SHELL_MANAGED = /^(?:RANDOM|SRANDOM|SECONDS|LINENO|EPOCHSECONDS|EPOCHREALTIME|BASHPID|UID|EUID|PPID|PWD|OLDPWD|HISTCMD|_|IFS|BASH_\w*|BASH)$/;
// Past this, resolving variables is not worth its cost on a hostile command.
const RESOLVE_MAX_CHARS = 64 * 1024;

interface VarEvent {
    /** `*` for a builtin that may change any variable. */
    name: string;
    /** -1 inside a command substitution: it taints the name everywhere. */
    pos: number;
    value: ShellValue;
    /** An assignment inside an `&&` chain only holds for the rest of that chain. */
    scope?: [number, number];
}

const NO_VARIABLES: ShellView = { commands: [], valueAt: () => undefined, commandAt: () => undefined };

/** Remove a word's shell quoting without expanding anything: `"a $X"` → `a $X`. */
export function shellUnquote(text: string): string {
    return evalWord(text, NO_VARIABLES, 0).value;
}


// Nothing on the command list runs a file. A note is a text format outside any dot-path, since tools read dot-paths as
// configuration: a Markdown file under .claude/commands can hold shell lines.
const NOTE_FILE = /^(?!(?:.*\/)?\.[^./])[\w@%+=:,./-]+\.(?:md|txt|log)$/;
const NOTE_LINE_COMMANDS = new Set(['cat', 'cd', 'echo', 'true', ':', 'mkdir', 'date', 'ls', 'head', 'tail', 'wc']);

/** The quoted heredoc of a step whose only writes are to note files, or null. */
function storedHeredoc(node: any, command: string): any {
    const heredoc = node.redirects.find((r: any) => r.operator === '<<' || r.operator === '<<-');
    if (!heredoc?.heredocQuoted) return null;
    const writes = node.redirects.filter((r: any) => r !== heredoc);
    if (!writes.every((r: any) => r.operator === '>' || r.operator === '>>')) return null;
    const files = writes.map((r: any) => command.slice(r.target.pos, r.target.end)).filter((f: string) => f !== '/dev/null');
    return files.length && files.every((f: string) => NOTE_FILE.test(f)) ? heredoc : null;
}

/**
 * `command` with the body removed from each quoted heredoc written to a note file, for the checks that scan raw text:
 * a saved note quoting a command is not that command. It applies only when every step on the line comes from a short
 * list that runs no file, with no substitution left once the bodies are gone. Anything else returns unchanged, whole:
 * a heredoc that feeds a pipe, shell or client still reads as commands.
 */
export function withoutStoredHeredocs(command: string): string {
    if (!HEREDOC_OPERATOR.test(command)) return command;
    let script: any;
    try {
        script = parseShell(command);
    } catch {
        return command;
    }
    const steps = (script?.commands ?? []).flatMap((s: any) => (s.command?.type === 'AndOr' ? s.command.commands : [s.command]));
    if (!steps.every((n: any) => n?.type === 'Command' && !n.prefix.length && NOTE_LINE_COMMANDS.has(n.name?.text))) return command;
    let text = command;
    for (const node of [...steps].reverse()) {
        const heredoc = storedHeredoc(node, command);
        if (!heredoc) continue;
        const start = command.indexOf('\n', heredoc.end) + 1;
        if (!command.startsWith(`${heredoc.content}${heredoc.target?.text}`, start)) return command;
        text = text.slice(0, start) + text.slice(start + heredoc.content.length);
    }
    return /\\\n|\$[({]|`|[<>]\(/.test(text) ? command : text;
}

/**
 * Parse `command` into its simple commands and the variables it provably sets.
 * Only a top-level assignment counts, alone or in an `&&` chain (then only for
 * the rest of that chain). One in a subshell, group, branch, loop, pipeline,
 * background job or after `||`, an append, or a loop variable makes the
 * variable `runtime` from there on, and so does any later builtin that is not
 * known to leave variables alone. A function definition anywhere turns
 * resolution off.
 */
export function viewShell(command: string): ShellView {
    const events: VarEvent[] = [];
    const commands: ShellCommand[] = [];
    const empty: ShellView = { commands, valueAt: () => undefined, commandAt: () => undefined };
    let ast: any;
    try {
        ast = parseShell(command);
    } catch {
        return empty;
    }
    try {
        return collect(ast);
    } catch {
        // A pathologically deep command; describe nothing rather than throw.
        commands.length = 0;
        return empty;
    }

    function collect(ast: any): ShellView {
        const tooLong = command.length > RESOLVE_MAX_CHARS;
        const valueAt = (name: string, pos: number): ShellValue | undefined => {
            if (tooLong || pos < 0 || SHELL_MANAGED.test(name)) return { kind: 'runtime' };
            let latest: VarEvent | undefined;
            for (const e of events) {
                if (e.pos < 0 && (e.name === name || e.name === '*')) return { kind: 'runtime' };
                if ((e.name === name || e.name === '*') && e.pos < pos && (!latest || e.pos >= latest.pos)) latest = e;
            }
            if (!latest) return undefined;
            if (latest.name === '*' || (latest.scope && (pos < latest.scope[0] || pos > latest.scope[1]))) return { kind: 'runtime' };
            return latest.value;
        };
        const view: ShellView = {
            commands,
            valueAt,
            commandAt: pos => (pos < 0 ? undefined : commands.find(c => c.pos === pos)),
        };

        const valueOf = (word: any, pos: number): ShellValue => {
            const parts: any[] = word?.parts;
            if (Array.isArray(parts) && parts.length === 1 && parts[0]?.type === 'CommandExpansion') {
                const path = catFileOf(parts[0].script);
                return path ? { kind: 'file', path } : { kind: 'runtime' };
            }
            const r = evalWord(String(word?.text ?? ''), view, pos);
            // A value longer than any command line can only come from self-concatenation (doubling); it is not resolved.
            return r.unresolved.length || r.value.length > RESOLVE_MAX_CHARS ? { kind: 'runtime' } : { kind: 'text', value: r.value };
        };

        const sound = new Map<any, [number, number] | undefined>();
        for (const entry of ast.commands ?? []) {
            if (entry?.background) continue;
            const node = entry?.type === 'Statement' ? entry.command : entry;
            const chained = node?.type === 'AndOr' && (node.operators ?? []).every((op: string) => op === '&&');
            const chain = chained ? node.commands : node?.type === 'Command' ? [node] : [];
            chain.forEach((c: any, i: number) => {
                if (c?.type !== 'Command') return;
                const scope: [number, number] | undefined = chained && i > 0 ? [node.pos, node.end] : undefined;
                if (!c.name) for (const p of c.prefix ?? []) sound.set(p, scope);
                else if (c.name.text === 'export') sound.set(c, scope);
            });
        }

        // A command substitution's nodes carry offsets relative to the substitution,
        // so they get no position: nothing is resolved inside one, and nothing set
        // inside one is trusted outside it.
        const nodes: Array<{ n: any; nested: boolean }> = [];
        let hasFunction = false;
        walk(ast, (n, nested) => {
            if (n.type === 'Function') hasFunction = true;
            if (n.type === 'Assignment' || n.type === 'Command' || n.type === 'For' || n.type === 'Select' || ASSIGNING_NODES.has(n.type)) {
                nodes.push({ n, nested });
            }
        });
        nodes.sort((a, b) => (a.n.pos ?? 0) - (b.n.pos ?? 0));
        const taint = (name: string, pos: number) => events.push({ name, pos, value: { kind: 'runtime' } });
        for (const { n, nested } of nodes) {
            const pos = nested ? -1 : typeof n.pos === 'number' ? n.pos : 0;
            if (ASSIGNING_NODES.has(n.type)) {
                if (!nested) taint('*', pos);
                continue;
            }
            if (n.type === 'For' || n.type === 'Select') {
                const loopVar = n.name?.text;
                if (typeof loopVar === 'string') taint(loopVar, pos);
                continue;
            }
            if (n.type === 'Assignment') {
                if (typeof n.name !== 'string') continue;
                if (nested || !sound.has(n) || n.append) taint(n.name, pos);
                else events.push({ name: n.name, pos, value: valueOf(n.value, pos), scope: sound.get(n) });
                continue;
            }
            if (!n.name) continue;
            const argTexts: string[] = (n.suffix || []).map((x: any) => String(x.text ?? x.value ?? ''));
            const nameText = String(n.name.text ?? n.name.value ?? '');
            const name = String(n.name.value ?? n.name.text ?? '');
            // A command substitution runs in a subshell and cannot change this shell's variables.
            if (!nested && name !== 'export') {
                // Brace expansion and globbing run before lookup: `{eval,…}` and `ev?l` become eval.
                const disguised = !/^[A-Za-z0-9_.\/+:-]+$/.test(nameText);
                const assigns = BASH_BUILTINS.has(name) && !NON_ASSIGNING_BUILTINS.has(name)
                    && !(name === 'printf' && !argTexts.some(t => /^['"]?-[a-zA-Z]*v/.test(t)));
                if (disguised || assigns) taint('*', pos);
            }
            if (name === 'export') {
                for (const text of argTexts) {
                    const m = text.match(/^([A-Za-z_]\w*)(\+?)=([\s\S]*)$/);
                    if (!m) {
                        if (!nested && !/^[A-Za-z_]\w*$/.test(text)) taint('*', pos);
                        continue;
                    }
                    if (nested || !sound.has(n) || m[2]) { taint(m[1], pos); continue; }
                    const r = evalWord(m[3], view, pos);
                    events.push({ name: m[1], pos, value: r.unresolved.length ? { kind: 'runtime' } : { kind: 'text', value: r.value }, scope: sound.get(n) });
                }
            }
            commands.push({ name, argTexts, pos });
        }
        const scan = command.slice(0, RESOLVE_MAX_CHARS);
        // Any expansion beyond a bare `${NAME}` can assign: `${X:=…}`, an arithmetic subscript or offset.
        for (const m of scan.matchAll(/\$\{(?![A-Za-z_]\w*\})|\$\[/g)) taint('*', m.index ?? 0);
        for (const m of scan.matchAll(/\{([A-Za-z_]\w*)\}[<>]/g)) taint(m[1], m.index ?? 0);
        for (const m of scan.matchAll(/\$\(\(|\(\(/g)) taint('*', m.index ?? 0);
        if (hasFunction) taint('*', -1);
        events.sort((a, b) => a.pos - b.pos);
        return view;
    }
}

/** The variable a word names when it is nothing but `$NAME`, `${NAME}` or their double-quoted forms. */
export function soleVariable(text: string): string | null {
    return text.match(/^"?\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))"?$/)?.slice(1).find(Boolean) ?? null;
}

function boundedRead(path: string): string | null {
    let fd: number | undefined;
    try {
        const st = statSync(path);
        if (!st.isFile() || st.size > FILE_MAX_BYTES) return null;
        fd = openSync(path, 'r');
        const buf = Buffer.alloc(FILE_MAX_BYTES + 1);
        const n = readSync(fd, buf, 0, buf.length, 0);
        return n > FILE_MAX_BYTES ? null : buf.subarray(0, n).toString('utf8');
    } catch {
        return null;
    } finally {
        if (fd !== undefined) try { closeSync(fd); } catch { /* already closed */ }
    }
}

/** Read a config file the guard looks inside but never shows. */
export function readConfigFile(path: string): string | null {
    return path.startsWith('/') && !/^\/(?:proc|sys|dev)\//.test(path) ? boundedRead(path) : null;
}

const BODY_EXTENSIONS = new Set(['.html', '.htm', '.txt', '.md', '.eml']);
const SECRET_SEGMENT = /^\.|secret|credential|token|passw|private|key|id_rsa|id_ed25519|id_ecdsa|\.pem$|\.p12$/i;

function bodyRoots(cwd: string | undefined): string[] {
    const home = homedir();
    const roots = ['/workspace', '/tmp', tmpdir()];
    const cwdOk = cwd && cwd.startsWith('/') && cwd !== '/' && !home.startsWith(pathResolve(cwd))
        && !pathResolve(cwd).split(sep).some(seg => SECRET_SEGMENT.test(seg));
    if (cwdOk) roots.push(cwd);
    return roots.map(r => { try { return realpathSync(r); } catch { return r; } });
}

/**
 * Read a message body the command cats from a file, so the approver sees what
 * will be sent. Its content is shown before anyone approves, so only an
 * email-shaped file under a working directory qualifies: never a dotfile, a
 * credential-looking path, or anything a symlink points outside those roots.
 */
/** Whether a path, followed through any symlink, sits under the working directory or the agent's workspace. */
export function inWorkingTree(path: string, cwd?: string): boolean {
    try {
        const real = realpathSync(path);
        return bodyRoots(cwd).some(root => real === root || real.startsWith(`${root}${sep}`));
    } catch {
        return false;
    }
}

/**
 * The account's Gmail signature as the host keeps it in `dir`, a directory the agent can't write or replace; null when
 * the host keeps none for it. A file there that can't be trusted or read is `unreadable`, never taken for no signature.
 */
export function signatureOnFile(account: string | null, dir: string): string | null | { unreadable: string } {
    if (!account) return null;
    const path = `${dir}/${account}.signature.html`;
    let stat: ReturnType<typeof lstatSync>;
    try {
        stat = lstatSync(path);
    } catch (err) {
        const why = (err as NodeJS.ErrnoException)?.code;
        return why === 'ENOENT' ? null : { unreadable: `it could not be checked (${why ?? 'unknown error'})` };
    }
    // A link could point at a file the agent can write.
    if (!stat.isFile()) return { unreadable: 'it is not a regular file' };
    if (stat.size > 64 * 1024) return { unreadable: 'it is larger than 64 KiB' };
    try {
        // The host writes the signature followed by one newline; the rest is compared byte for byte.
        return readFileSync(path, 'utf8').replace(/\n$/, '') || null;
    } catch {
        return { unreadable: 'it could not be read' };
    }
}

/**
 * The account and mailbox the host recorded for the credential bytes with this sha256 (`gwsCredentials`), or null. The
 * host writes `identities.json` (sha256 of a credentials file → its account and primary address) only for credentials
 * it read the mailbox with, so a renamed, copied or replaced file maps to its real account or to nothing.
 */
export function senderOnFile(hash: string | null, dir: string): { account: string; mailbox: string } | null {
    if (hash === null) return null;
    try {
        const path = `${dir}/identities.json`;
        const map = lstatSync(path);
        if (!map.isFile() || map.size > 1024 * 1024) return null;
        const identities = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
        const entry = Object.hasOwn(identities, hash) ? identities[hash] as { account?: unknown; mailbox?: unknown } : null;
        return typeof entry?.account === 'string' && /^[\w.@+-]+$/.test(entry.account)
            && typeof entry.mailbox === 'string' && entry.mailbox.length <= 254
            && /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(entry.mailbox)
            ? { account: entry.account, mailbox: entry.mailbox }
            : null;
    } catch {
        return null;
    }
}

// gws 0.22.5 (auth.rs) loads a credentials file ahead of the login in its config directory (load_credentials_inner), but takes the access
// token from that directory's cache: token_cache.json for a user login unless a proxy variable is set, and
// sa_token_cache.json for a service account, proxy or not. The caches are keyed by scopes alone, so a token cached for
// another account is used in place of the credentials file's own.

/** The config directory gws uses when the command sets none, found as gws 0.22.5 finds it (auth_commands.rs). */
export function defaultGwsConfigDir(cwd?: string, platform: string = process.platform): string {
    const named = process.env.GOOGLE_WORKSPACE_CLI_CONFIG_DIR;
    if (named !== undefined) return pathResolve(cwd ?? '.', named);
    // gws (the dirs crate) takes $HOME before the password database.
    const home = process.env.HOME || homedir();
    const primary = join(home, '.config', 'gws');
    const xdg = process.env.XDG_CONFIG_HOME;
    const config = platform === 'darwin' ? join(home, 'Library', 'Application Support')
        : xdg?.startsWith('/') ? xdg : join(home, '.config');
    const legacy = join(config, 'gws');
    return present(primary) || !present(legacy) ? primary : legacy;
}

function present(path: string): boolean {
    try {
        lstatSync(path);
        return true;
    } catch {
        return false;
    }
}

function absent(error: unknown): boolean {
    const reason = (error as { code?: string }).code;
    return reason === 'ENOENT' || reason === 'ENOTDIR';
}

export interface GwsCredentials {
    /** The login the file holds, which decides the cache gws reads for it; null when it can't be read. */
    kind: 'service_account' | 'user' | null;
    /** sha256 of the file's bytes; null when it can't be read. */
    hash: string | null;
}

export function gwsCredentials(file: string): GwsCredentials {
    try {
        const stat = statSync(file);
        if (!stat.isFile() || stat.size > 64 * 1024) return { kind: null, hash: null };
        const bytes = readFileSync(file);
        const hash = createHash('sha256').update(bytes).digest('hex');
        try {
            const type = (JSON.parse(bytes.toString('utf8')) as { type?: unknown } | null)?.type;
            return { kind: type === 'service_account' ? 'service_account' : 'user', hash };
        } catch {
            return { kind: null, hash };
        }
    } catch {
        return { kind: null, hash: null };
    }
}

/** True when gws refreshes a user login directly through the proxy, without its token cache (auth.rs has_proxy_env). */
export function gwsProxySet(): boolean {
    return Boolean(process.env.http_proxy || process.env.HTTP_PROXY || process.env.https_proxy || process.env.HTTPS_PROXY
        || process.env.all_proxy || process.env.ALL_PROXY);
}

/**
 * The token caches in `dir`, as the kernel resolves it, that gws would send with for credentials of `kind` (null: not
 * known, so both count); null when the gate can't tell. A missing directory holds none. A login there (credentials.enc,
 * client_secret.json) does not count: gws loads the credentials file ahead of it.
 */
export function gwsCachesFor(dir: string, kind: 'service_account' | 'user' | null): string[] | null {
    let real: string;
    try {
        real = realpathSync(dir);
    } catch (error) {
        return absent(error) ? [] : null;
    }
    const names = [
        ...(kind !== 'service_account' && !gwsProxySet() ? ['token_cache.json'] : []),
        ...(kind !== 'user' ? ['sa_token_cache.json'] : []),
    ];
    const held: string[] = [];
    for (const name of names) {
        try {
            lstatSync(join(real, name));
            held.push(name);
        } catch (error) {
            if (!absent(error)) return null;
        }
    }
    return held;
}

/**
 * Why gws would not create `dir` fresh at exactly that path: it already exists, it is not written the way the kernel
 * resolves it (`.`, `..`, a repeated or trailing slash), or a directory on the way is a symlink. Null when it would.
 */
export function freshDirProblem(dir: string): 'exists' | 'indirect' | 'unreadable' | null {
    if (pathResolve(dir) !== dir) return 'indirect';
    try {
        lstatSync(dir);
        return 'exists';
    } catch (error) {
        if ((error as { code?: string }).code !== 'ENOENT') return absent(error) ? 'indirect' : 'unreadable';
    }
    for (let at = dirname(dir); ; at = dirname(at)) {
        try {
            return realpathSync(at) === at ? null : 'indirect';
        } catch (error) {
            if ((error as { code?: string }).code !== 'ENOENT') return 'unreadable';
        }
    }
}

/**
 * The `.env` file gws would load a setting of its own from when run in `cwd`: the nearest one there or above, when it
 * names one, is too large to read here, or can't be read. A token in it outranks the credentials file the command names.
 */
export function gwsDotenv(cwd: string): string | null {
    // gws climbs from the directory the kernel names, so a symlinked one is followed first; nothing runs in one that is gone.
    let start = pathResolve(cwd);
    try {
        start = realpathSync(start);
    } catch (error) {
        if (!absent(error)) return join(start, '.env');
    }
    for (let dir = start; ; dir = dirname(dir)) {
        const file = join(dir, '.env');
        try {
            if (statSync(file).isFile()) {
                const text = boundedRead(file);
                return text === null || /^(?![ \t]*#).*GOOGLE_WORKSPACE_/m.test(text) ? file : null;
            }
        } catch (error) {
            if (!absent(error)) return file;
        }
        if (dir === dirname(dir)) return null;
    }
}

/** `run` given a new empty directory, which is removed after. */
export function inEmptyDir<T>(run: (dir: string) => T): T {
    const dir = mkdtempSync(join(tmpdir(), 'gws-read-'));
    try {
        return run(dir);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

export function readBodyFile(path: string, cwd?: string, extensions: ReadonlySet<string> = BODY_EXTENSIONS): string | null {
    let real: string;
    try {
        real = realpathSync(path);
    } catch {
        return null;
    }
    if (!extensions.has(extname(real).toLowerCase())) return null;
    const root = bodyRoots(cwd).find(r => real.startsWith(r.endsWith(sep) ? r : r + sep));
    if (!root) return null;
    if (real.slice(root.length).split(sep).some(seg => SECRET_SEGMENT.test(seg))) return null;
    return boundedRead(real);
}

const ENTITIES: Record<string, string> = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
    mdash: '—', ndash: '–', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', bull: '•',
};

function decodeEntities(text: string): string {
    return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (whole, ent: string) => {
        if (ent[0] === '#') {
            const n = ent[1] === 'x' || ent[1] === 'X' ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
            return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : whole;
        }
        return ENTITIES[ent.toLowerCase()] ?? whole;
    });
}

/** Render an HTML email body as the plain text a recipient would read. */
export function htmlToText(html: string): string {
    const text = html.slice(0, HTML_MAX_CHARS)
        .replace(/<(script|style|head)\b[\s\S]*?<\/\1>/gi, '')
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_w, attrs: string, label: string) => {
            const href = attrs.match(/\bhref=["']([^"']*)["']/i)?.[1] ?? '';
            const inner = label.replace(/<[^>]*>/g, '').trim();
            return href && inner !== href ? `${inner} (${href})` : inner || href;
        })
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<li\b[^>]*>/gi, '\n• ')
        .replace(/<\/(p|div|h[1-6]|tr|table|ul|ol|blockquote)>/gi, '\n\n')
        .replace(/<(p|div|h[1-6]|tr|table|ul|ol|blockquote)\b[^>]*>/gi, '\n')
        .replace(/<\/(td|th)>/gi, '\t')
        .replace(/<[^>]*>/g, '');
    return decodeEntities(text)
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n[ \t]+/g, '\n')
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim() + (html.length > HTML_MAX_CHARS ? '\n…' : '');
}

/** What one gated step does, in words for an approver who doesn't read commands. */
export interface PlainEffect {
    what: string;
    loss: string;
}

/**
 * The first line of every card: one plain sentence naming what changes, where, and what could be lost for good,
 * above the technical detail. `others` counts the further gated steps the card describes after the first.
 */
export function plainSentence(effect: PlainEffect, others = 0): string {
    const more = others > 0 ? ` The command has ${others} more step${others > 1 ? 's' : ''} like this, described below.` : '';
    return `${effect.what.replace(/[.\s]+$/, '')}; ${effect.loss.replace(/[.\s]+$/, '')}.${more}`;
}

/** Join lines, dropping trailing lines (not cutting mid-line) once over budget. */
export function fitLines(lines: string[], max = CARD_SUMMARY_MAX_CHARS): string {
    const out: string[] = [];
    let used = 0;
    for (const line of lines) {
        const len = line.length + 1;
        if (used + len > max) {
            const room = max - used - 2;
            if (room >= 40) {
                const cut = clip(line, room);
                out.push((cut.match(/`/g) ?? []).length % 2 ? cut + '`' : cut);
            }
            break;
        }
        out.push(line);
        used += len;
    }
    return out.join('\n');
}

await readSubstitutionsPastHeredocBodies();
