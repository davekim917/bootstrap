/**
 * Shared decision + gate logic for the destructive-command guard.
 *
 * This module is PURE LOGIC + the session-DB approval gate. It performs NO process.exit, NO stdin
 * read, and has NO `main()` / self-execution at import time. The Claude Code
 * hook (`block-destructive.ts`) and a future opencode plugin both import from
 * here; each owns its own I/O surface (stdin read, stderr emit, process exit).
 *
 * Three-tier rm protection:
 *   1. Always allow: rm targeting ephemeral dirs (tmp, node_modules, build caches) — checked first
 *   2. Always block: rm targeting /, ~, $HOME, or protected home directories
 *   3. Redirect: all other rm → instructs Claude to use `trash` instead (recoverable)
 *
 * Also always blocks: unlink, shred, truncate, eval, shell -c wrappers,
 *                     find -exec rm, find -delete, xargs rm
 *
 * Infrastructure gates (require user approval, then allow on retry):
 *   Databases: Snowflake, PostgreSQL, MySQL, DuckDB, MongoDB, SQLite, Redis
 *   Cloud: AWS, GCP/gcloud, Azure, DigitalOcean
 *   IaC: Terraform, Pulumi, CDK
 *   Containers: Docker, kubectl, Helm
 *   Platforms: Render, Railway, Fly.io, Heroku, Vercel, Netlify, Supabase
 *   Services: GitHub CLI, Cloudflare/wrangler, Firebase
 *   Data: dbt --full-refresh
 *   System: dd with if=
 *
 * Known limitations:
 *   - Interpreter-based deletion (python -c os.remove, perl -e unlink) is not detected
 *   - On a line where "api.render.com" appears (any case; in the text, or in a word once the shell joins it and fills in
 *     the variables the line sets), every curl, wget, HTTPie and xh call, one under xargs or find included, must be
 *     proven a GET or HEAD with no body, and no shell may take its commands from its input; anything else, and anything
 *     the guard can't read (a variable, a config file or alias named on the line, a word xargs or find fills in, an
 *     HTTPie or xh call naming no method without --ignore-stdin), is refused and pointed at propose_render_change. A
 *     line that never spells "api.render.com" goes through: a URL from a script, a file, xargs input or a variable the
 *     line doesn't set, and a host only a placeholder, curl's URL glob, percent-decoding or IDNA mapping turns into
 *     it. So do the clients' default config files (~/.curlrc, ~/.wgetrc, HTTPie's and xh's), a client run by another
 *     program (busybox, an interpreter) or by a script file, one a changed PATH finds, and an unquoted glob a file name
 *     fills in. Render's own roles are the real control.
 *   - mv, cp /dev/null, and redirect-based truncation (> file) are not in scope
 */
import { accessSync, closeSync, lstatSync, constants as fsConstants, mkdirSync, openSync, readFileSync, readdirSync, readlinkSync, realpathSync, existsSync, renameSync, statSync, unlinkSync, writeFileSync } from 'fs';
import { createHash, randomBytes } from 'crypto';
import { endianness, homedir } from 'os';
import { basename, dirname, join, normalize as pathNormalize, resolve as pathResolve } from 'path';
import { parse } from 'unbash';
import { fileURLToPath } from 'url';
import { accountChangedSince, draftChangedSince, emailGateFields, type AccountBinding, type DraftBinding, type EmailCard, type EmailGateVerdict } from './email-gate-core';
import { editRefusal, expandHome, filePathsFromPatch, firstProtectedPath, GATE_SETTING_FILES, GUARD_ROOTS, normalizeEditPath, realTarget } from './file-protection-core';
import { BREAKS_CODE_BLOCK, CARD_LABEL_MAX_CHARS, CARD_SUMMARY_MAX_CHARS, clip, code, defuse, DOLLAR_QUOTE, evalWord, EXPANSION_QUOTE, fitLines, inline, messageBlock, oneLine, parseShell, plainSentence, readBodyFile, readConfigFile, ShellParseError, shellUnquote, substitutionClose, viewShell, type PlainEffect, withoutStoredHeredocs } from './gate-card-core';

// ── NanoClaw detection ──────────────────────────────────────────────────────
// When running inside a NanoClaw v2 container, gated commands request approval
// via the session DBs mounted at /workspace/{inbound,outbound}.db — the same
// request_bash_gate primitive the email gate uses. The host's bash-gate module
// picks up the outbound system action, delivers an ask_question approval card
// to the configured admin, and writes the decision back to inbound.db's
// `delivered` table. We poll that table here.
//
// v1 used file IPC (NANOCLAW_IPC_DIR/queries/{id}.json + query_responses/);
// v2 deleted that surface. Don't detect via env vars — detect via the DB files
// themselves, since their paths are load-bearing constants in v2's agent-runner
// (see container/agent-runner/src/db/connection.ts).
export const NANOCLAW_OUTBOUND_DB = '/workspace/outbound.db';
export const NANOCLAW_INBOUND_DB = '/workspace/inbound.db';
export const IS_NANOCLAW = existsSync(NANOCLAW_OUTBOUND_DB) && existsSync(NANOCLAW_INBOUND_DB);

// ── Types ────────────────────────────────────────────────────────────────────

/** A command extracted from the AST with wrapper commands (sudo, env, etc.) resolved */
export interface ResolvedCommand {
    name: string;               // resolved command name (e.g., "rm", "aws", "kubectl")
    args: string[];             // argument values after wrapper stripping
    raw: string;                // original text for error messages
    env?: string[];             // NAME=value assignments applied to this command (prefix or `env` wrapper)
    chdir?: string;             // working directory set by an `env -C/--chdir` wrapper
    hasInputRedirect: boolean;  // true if command has << or <<< redirects
    pos?: number;               // source offset when produced by the AST parser
    stdinTexts?: string[];      // heredoc and here-string text fed to this command
    stdinExpanded?: ExpandableWord[]; // the part of stdinTexts bash expands (not a quoted heredoc or '…' here-string)
    stdinFiles?: string[];      // files redirected into this command with `<`
    stdoutFiles?: string[];     // files this command's output is redirected into
    stdoutReplaced?: string;    // the file a lone `>` or `>|` replaces with this command's output
    quotedHeredoc?: string;     // the body of a lone `<<` heredoc whose delimiter is quoted, so nothing in it expands
    stdoutLast?: string;        // where its stdout ends up after all its redirects: a file, or `&N` when duplicated onto fd N
    pipedInput?: PipedInput;    // what its pipeline feeds a command inside `$(…)`, whose offset can't key pipedInto
    argsAreValues?: boolean;    // pos is not this command's own, so its args are expanded from their values, not the view's words
    expandAs?: ResolvedCommand[] | null; // inside `$(…)`: the views its words expand in; null past the cap, so they're unknown
    snowConfigFile?: string;    // a snow step's --config-file, taken off its args: connections then come from that file
    script?: ScriptContext;     // what the whole command line shows, shared by its commands
}

/** Facts about the whole command line that a single step's checks need. */
export interface ScriptContext {
    writes: FileWrite[];        // what echo/printf/cat/tee write to files
    replaced: Replacement[];    // what any other program's output, cp or mv writes to files
    pipedInto: Map<number, PipedInput>; // what the previous stage of a pipeline feeds each command, by command offset
    cds: CdStep[];              // every cd/pushd/popd, in source order
    links: Map<number, ChainLink>; // where each top-level command sits in its &&/|| chain, by command offset
    command: string;            // the whole command line, for resolving variables
    ast?: unknown;              // the parsed line its commands came from
    cwd?: string;               // the directory the command line starts in
    view?: ReturnType<typeof viewShell>; // the parsed variable view of `command`, built on first use
    words?: Map<string, string | null>; // provableWord results by position and text
    paths?: Map<string, string[] | null>; // sqlPathCandidates results by reader position and file
    writesByTarget?: Map<string, FileWrite[]>; // writes by the path as spelled, built once a line has too many to match pairwise
    wordBudget?: number;        // evalWord calls left for this command line before every further word is unprovable
    traceBudget?: number;       // pipe nodes and texts left to trace before a client's input counts as unknown
}

// evalWord calls one command line may spend resolving paths. Each reader re-resolves every write and cd, so without a
// line-wide budget a hostile command multiplies the work by its reader count; no real command needs a tenth of this.
const SQL_WORD_BUDGET = 256;

interface FileWrite {
    writer: ResolvedCommand;
    target: string;             // the path as the writer spells it
    input: PipedInput;
}

interface Replacement {
    writer: ResolvedCommand;
    target: string;             // the path as the writer spells it
    below?: string;             // it may write any file below `target` whose path ends so
}

interface PipedInput {
    texts: string[];            // text echo/printf/cat emit into the pipe
    catFiles: string[];         // files cat reads into it
    from?: PipedInput[];        // inputs whose text and files also flow in
    textFrom?: PipedInput[];    // inputs whose text (not files) also flows in
    emitters?: ResolvedCommand[]; // emitters whose words hold a variable, expanded only when a SQL client traces them
    unknown?: boolean;          // its text can't be worked out (a substitution past the expansion cap), so a reader gates
    opaque?: string[];          // programs before it in the pipeline whose output isn't traced (anything but echo/printf/cat/tee)
}


/**
 * Everything an input carries, following its `from` links. Inputs link to each other instead of copying, because a
 * copy at each nesting level made deep pipelines cost the cube of their depth; each node is visited once.
 */
function flattenInput(root: PipedInput | undefined, script?: ScriptContext): FlatInput {
    if (!root) return { texts: [], catFiles: [] };
    const cached = flattened.get(root);
    if (cached) return cached;
    const texts: string[] = [];
    const catFiles: string[] = [];
    const seen = new Set<PipedInput>();
    const textSeen = new Set<PipedInput>();
    const stack: Array<[PipedInput, boolean]> = [[root, true]];
    let over = false;
    while (stack.length) {
        const [node, withFiles] = stack.pop()!;
        if (withFiles ? seen.has(node) : textSeen.has(node) || seen.has(node)) continue;
        (withFiles ? seen : textSeen).add(node);
        if (!spendTrace(script, 1 + textSize(node.texts) + node.catFiles.length)) {
            over = true;
            break;
        }
        texts.push(...node.texts);
        if (node.unknown) {
            over = true;
            break;
        }
        for (const emitter of node.emitters ?? []) {
            const expanded = expandedEmitter(emitter);
            if (expanded === null) over = true;
            else texts.push(...emittedText(expanded));
        }
        if (over) break;
        if (withFiles) catFiles.push(...node.catFiles);
        for (const next of node.from ?? []) stack.push([next, withFiles]);
        for (const next of node.textFrom ?? []) stack.push([next, false]);
    }
    const result = { texts, catFiles, ...(over ? { over } : {}) };
    flattened.set(root, result);
    return result;
}

interface FlatInput {
    texts: string[];
    catFiles: string[];
    over?: boolean;             // the line's trace budget ran out, so this is incomplete
}

const flattened = new WeakMap<PipedInput, FlatInput>();

/** Charges `n` units to the line's trace budget; false once it is spent. */
/** Shell words to expand, each beside the value it has unexpanded; a heredoc body is expanded as if double-quoted. */
type ExpandableWord = { word: string; plain: string; joinSplit?: boolean; span?: [number, number] };

const heredocWord = (t: string): ExpandableWord => ({ word: `"${t.replace(/(["\\])/g, '\\$1')}"`, plain: t });

/**
 * An unquoted heredoc body as a double-quoted word: in both, a backslash quotes only `$`, a backtick, a backslash and a
 * newline. A `"` is literal in the body, and so is a backslash before one, so both are escaped for the word.
 */
const heredocBodyWord = (t: string): ExpandableWord => ({
    word: `"${t.replace(/\\[\s\S]|"/g, m => (m === '"' ? '\\"' : m === '\\"' ? '\\\\\\"' : m))}"`,
    plain: t,
});

/** Each of `cmd`'s arguments as written (quotes included), when the parsed command line has it. */
function argumentWords(cmd: ResolvedCommand, joinSplit = false): ExpandableWord[] {
    const script = cmd.script;
    if (cmd.pos === undefined || !script || !cmd.args.some(a => /[$`]/.test(a))) return [];
    if (cmd.argsAreValues) return cmd.args.map(a => ({ ...heredocWord(a), joinSplit }));
    script.view ??= viewShell(script.command);
    // Brace expansion turns one written word into several arguments, so the written words are expanded the same way.
    const texts = script.view.commandAt(cmd.pos)?.argTexts
        ?.flatMap(t => (t.includes('{') ? braceExpand(t)?.filter(w => w !== '') ?? [t] : [t]));
    if (!texts || texts.length < cmd.args.length) return [];
    return texts.slice(texts.length - cmd.args.length).map((word, i) => ({ word, plain: cmd.args[i], joinSplit }));
}

/**
 * The value of each word whose provable variables change it (a word without one, or whose variables stay unknown, is
 * left out, and reported to `unresolved` when one stays unknown); null once the line's word or trace budget runs out.
 */
function expandWords(words: ExpandableWord[], cmd: ResolvedCommand): string[] | null {
    const out: string[] = [];
    const script = cmd.script;
    if (cmd.pos === undefined || !script) return out;
    for (const { word, plain, joinSplit } of words) {
        if (!/[$`]/.test(word)) continue;
        script.wordBudget ??= SQL_WORD_BUDGET;
        if (script.wordBudget-- <= 0) return null;
        script.view ??= viewShell(script.command);
        const r = evalWord(word, script.view, cmd.pos, false, joinSplit);
        if (r.value === plain) continue;
        if (!spendTrace(script, r.value.length)) return null;
        out.push(r.value);
    }
    return out;
}

/** An emitter with its arguments and expanded heredoc input after variable expansion, or null over budget. */
function expandedEmitter(cmd: ResolvedCommand): ResolvedCommand | null {
    const words = argumentWords(cmd, true);
    const args = [...cmd.args];
    const values: string[] = [];
    // The argv the command actually gets, word by word: an unquoted value splits into several.
    const argv: string[] = [];
    for (let i = 0; i < words.length; i++) {
        const e = expandWords([words[i]], cmd);
        if (e === null) return null;
        if (e.length) args[i] = e[0];
        const quoted = /^"[\s\S]*"$/.test(words[i].word) || /^'[\s\S]*'$/.test(words[i].word);
        // echo reads options only before its first operand.
        const atOptions = argv.every(t => /^-[neE]+$/.test(t));
        argv.push(...(e.length && !quoted ? e[0].split(/\s+/).filter(Boolean) : [args[i]]));
        // cat and tee name files with their operands; only echo and printf write them as text.
        if (cmd.name !== 'echo' && cmd.name !== 'printf') continue;
        // Only an unquoted value splits, so only there can a leading word become an option echo drops.
        const unquoted = !/^"[\s\S]*"$/.test(words[i].word);
        // Only the options echo takes are dropped: `echo -- x` prints `-- x`, a SQL comment.
        values.push(...e.flatMap(v => (unquoted && atOptions && cmd.name === 'echo' ? [v, v.replace(/^(?:-[neE]+\s+)+/, '')] : [v])));
    }
    // A leading `printf -v NAME` (from one word or several) assigns the output instead of printing it.
    if (cmd.name === 'printf' && /^-v/.test(argv[0] ?? '')) return { ...cmd, args: [], stdinTexts: [] };
    const stdin = expandWords(cmd.stdinExpanded ?? [], cmd);
    // Each value is scanned whole and without leading option words too: an unquoted `-e DROP …` splits into an option
    // and the SQL echo prints, while emittedText would drop the joined word as an option.
    return stdin === null ? null : { ...cmd, args, stdinTexts: [...(cmd.stdinTexts ?? []), ...stdin, ...values] };
}

function spendTrace(script: ScriptContext | undefined, n: number): boolean {
    if (!script) return true;
    script.traceBudget = (script.traceBudget ?? SQL_TRACE_BUDGET) - n;
    return script.traceBudget >= 0;
}

// Characters of SQL text (plus pipe nodes walked) one command line may trace into its SQL clients, counting a text again
// for every client it reaches, since each one scans it. Past it the client's input is unknown and the command gates: no
// real command comes near it, and a crafted one must neither hang the guard nor pass.
const SQL_TRACE_BUDGET = 4_000_000;

function textSize(texts: string[]): number {
    let n = 0;
    for (const t of texts) n += t.length;
    return n;
}

/** A command's place in a top-level list: which chain, which link, and the operators joining the links. */
interface ChainLink {
    chain: number;
    index: number;
    operators: string[];
}

interface CdStep {
    pos: number;
    target: string | undefined;
    scopeEnd?: number;          // where the subshell or pipeline stage it runs in ends; its cd does not outlive that
}

export interface DestructiveMatch {
    pattern: string;
    statement: string;
}

export type GateDecision = 'approved' | 'denied' | 'timeout';

/** A hold the agent can clear itself by rewriting the command, so it is refused with the fix and never takes a card. */
export type AgentFixableCode = 'snow-template' | 'snow-template-include';

/** Outcome of evaluating a bash command against all guard tiers. */
export interface GateEvaluation {
    action: 'allow' | 'block' | 'gate';
    reason?: string;
    /** Set on a block whose reason is the fix for an agent-fixable hold. */
    code?: AgentFixableCode;
}

// ── git-clone destination guard (ADVISORY workflow nudge — NOT a security boundary) ──
// The agent already has RW to every managed dir, so this does NOT prevent
// access; it nudges agents toward the create_worktree / clone_repo MCP tools
// (credential scoping, auto-commit safety, index registration) instead of an
// ad-hoc `git clone`. It blocks a `git clone` whose command text contains a
// literal managed-dir path (incl. clone-to-/tmp-then-`mv` where that path is
// literal). KNOWN, ACCEPTED RESIDUAL BYPASSES (advisory, not airtight):
//   • a bare `git clone <url>` with NO path lands in the cwd (often
//     /workspace/agent) — not caught: no literal managed path in the command;
//   • `git -C <managed> clone`, a renamed git binary, a pre-staged symlink, and
//     `cd <managed>; git clone <url> rel/dir` also evade it.
// Closing these needs cwd+relative-target resolution; deferred. The real
// enforcement is that clone_repo is the sanctioned path. (The sibling
// snowflake-connector guard labels itself the same way.)
//
// SINGLE SOURCE OF TRUTH for all provider adapters (Claude SDK hook, OpenCode
// plugin, Codex runner). The conformance suite pins these verdicts; do not fork
// the policy into a provider adapter.
export const GIT_CLONE_RE = /\bgit\s+clone\b/;
export const GIT_CLONE_MANAGED_DIR_RE = /\/workspace\/(?:agent|worktrees|workgroup|global|extra|thread|plugins)\b/;
export const GIT_CLONE_BLOCK_REASON =
    'Ad-hoc `git clone` into a managed dir (/workspace/{agent,worktrees,workgroup,...}) is blocked. Use the `create_worktree` MCP tool for an existing repo, or `clone_repo` to add a new one. If the clone is ephemeral, keep the entire command within /tmp.';

// ── Snapshot git-mutation guard (ADVISORY) ──
// Repo-store rework: the old canonical paths (/workspace/workgroup/<repo>)
// are read-only browsing snapshots of origin/HEAD, advanced by the host.
// Mutating git commands aimed there ("cd into the canonical and checkout a
// branch") are the stale-tree failure mode the topology exists to kill. The
// RO bind mount is the real enforcement (EROFS); this evaluator exists to
// give a *useful* message instead of a bare filesystem error.
//
// It decides on the git invocation's TARGET, not on the command text: a
// mutating verb blocks only when `-C`, `--git-dir`, `--work-tree`, `GIT_DIR`,
// `GIT_WORK_TREE`, a `worktree` path argument, or a preceding `cd` in the same
// command resolves into a snapshot. A snapshot path passed as a file argument
// (a patch read by `apply`) or quoted inside a heredoc or string body names no
// target. Accepted residual bypasses, as with the git-clone guard: a relative
// `cd` with no earlier absolute one, a standalone `cd` that fails, a target
// held in a variable that is not a literal assignment in the same command, a
// GIT_DIR/GIT_WORK_TREE exported by an earlier command, a shell function whose
// body runs git in the caller's directory, a wrapper nested under `exec`, and
// git run from another language's subprocess.
//
// Deliberately NOT matched: read-only git verbs (log/status/diff/show/...)
// and the shared non-repo dirs below. The .repos mirrors and .rescues archives
// ARE covered — Bash-level git mutations there are never sanctioned.
export const SNAPSHOT_GIT_MUTATION_VERBS = new Set([
    'checkout', 'switch', 'commit', 'reset', 'restore', 'clean', 'merge', 'rebase',
    'cherry-pick', 'stash', 'am', 'apply', 'update-ref', 'branch', 'worktree',
]);
export const SNAPSHOT_ROOT = '/workspace/workgroup';
export const SNAPSHOT_NON_REPO_DIRS = new Set(['.worktrees', 'memory', 'artifacts', 'claims']);
export const SNAPSHOT_GIT_MUTATION_BLOCK_REASON =
    'Git working-tree mutations under /workspace/workgroup/<repo> are blocked: that path is a read-only snapshot of origin/HEAD maintained by the host. Use `create_worktree` and work in /workspace/worktrees/<repo>; shared long-lived checkouts belong under /workspace/workgroup/.worktrees/.';

/** True when `p` resolves inside /workspace/workgroup/<repo> for a repo snapshot. */
export function isSnapshotRepoPath(p: string): boolean {
    if (!p.startsWith('/')) return false;
    // Lexical only: a realpath would follow a mount's symlinks off the root.
    const normalized = pathResolve(p);
    if (!normalized.startsWith(`${SNAPSHOT_ROOT}/`)) return false;
    const first = normalized.slice(SNAPSHOT_ROOT.length + 1).split('/')[0];
    return first !== '' && !SNAPSHOT_NON_REPO_DIRS.has(first);
}

/** What the snapshot guard knows about the shell at a point in the command:
 *  every directory it may be in, every literal value a variable may hold, and
 *  the pushd stack. An empty set means unknown. Branches that may or may not
 *  run are merged as unions, so a mutation is blocked when ANY path reaching
 *  it targets a snapshot. */
interface SnapshotShellState {
    dirs: Set<string>;
    prev: Set<string>;
    vars: Map<string, Set<string>>;
    stack: Set<string>[];
}

function freshShellState(): SnapshotShellState {
    return { dirs: new Set(), prev: new Set(), vars: new Map(), stack: [] };
}

function forkShellState(state: SnapshotShellState): SnapshotShellState {
    return {
        dirs: new Set(state.dirs),
        prev: new Set(state.prev),
        vars: new Map([...state.vars].map(([k, v]) => [k, new Set(v)])),
        stack: state.stack.map(d => new Set(d)),
    };
}

function mergeShellState(into: SnapshotShellState, other: SnapshotShellState): void {
    for (const d of other.dirs) into.dirs.add(d);
    for (const d of other.prev) into.prev.add(d);
    for (const [k, v] of other.vars) {
        const merged = into.vars.get(k) ?? new Set<string>();
        for (const value of v) merged.add(value);
        into.vars.set(k, merged);
    }
    other.stack.forEach((level, i) => {
        if (!into.stack[i]) into.stack[i] = new Set();
        for (const d of level) into.stack[i].add(d);
    });
}

function isLiteralShellValue(value: unknown): value is string {
    return typeof value === 'string' && value !== '' && !value.includes('$') && !value.includes('`');
}

/** Every absolute path `word` may resolve to, relative entries against `bases`. */
function resolveWord(word: string, bases: Set<string>, state: SnapshotShellState): Set<string> {
    const ref = word.match(EXACT_VARIABLE_REFERENCE);
    const variable = ref?.[1] || ref?.[2];
    const values = variable ? [...(state.vars.get(variable) ?? [])] : [word];
    const out = new Set<string>();
    for (const value of values) {
        if (!isLiteralShellValue(value)) continue;
        if (value.startsWith('/')) out.add(pathResolve(value));
        else for (const base of bases) out.add(pathResolve(base, value));
    }
    return out;
}

/** Every directory a git invocation may read its repository or work tree from. */
function gitTargets(cmd: ResolvedCommand, state: SnapshotShellState): Set<string> {
    const targets = new Set<string>();
    const sub = gitSubcommandIndex(cmd.args);
    let dirs = cmd.chdir !== undefined ? resolveWord(cmd.chdir, state.dirs, state) : state.dirs;
    // git resolves --git-dir/--work-tree against the final -C directory, even
    // when they precede it, so every -C is applied first.
    const pathOptions: string[] = [];
    for (let i = 0; i < sub; i++) {
        const arg = cmd.args[i];
        const eq = arg.match(/^--(?:git-dir|work-tree)=(.*)$/);
        if (eq) { pathOptions.push(eq[1]); continue; }
        if (arg === '-C') dirs = resolveWord(cmd.args[i + 1] ?? '', dirs, state);
        else if (arg === '--git-dir' || arg === '--work-tree') pathOptions.push(cmd.args[i + 1] ?? '');
        else continue;
        i += 1;
    }
    const add = (set: Set<string>) => { for (const t of set) targets.add(t); };
    for (const option of pathOptions) add(resolveWord(option, dirs, state));
    for (const assignment of cmd.env ?? []) {
        const [name, ...rest] = assignment.split('=');
        if (name === 'GIT_DIR' || name === 'GIT_WORK_TREE') add(resolveWord(rest.join('='), dirs, state));
    }
    add(dirs);
    if (cmd.args[sub] === 'worktree') {
        for (const arg of cmd.args.slice(sub + 1)) {
            if (!arg.startsWith('-')) add(resolveWord(arg, dirs, state));
        }
    }
    return targets;
}

const SHELL_DECLARATION_BUILTINS = new Set(['export', 'declare', 'typeset', 'readonly', 'local']);

function setShellVariable(state: SnapshotShellState, name: string, value: unknown): void {
    state.vars.set(name, isLiteralShellValue(value) ? new Set([value]) : new Set());
}

/** `exec [-cl] [-a name] cmd args` runs cmd in place of the shell. */
function unwrapExec(cmd: ResolvedCommand): ResolvedCommand | null {
    let i = 0;
    while (i < cmd.args.length && cmd.args[i].startsWith('-')) i += cmd.args[i] === '-a' ? 2 : 1;
    if (i >= cmd.args.length) return null;
    return { ...cmd, name: cmd.args[i].replace(/^.*\//, ''), args: cmd.args.slice(i + 1) };
}

function snapshotMutationIn(cmd: ResolvedCommand, state: SnapshotShellState): boolean {
    if (cmd.name === 'exec') {
        const inner = unwrapExec(cmd);
        return inner ? snapshotMutationIn(inner, state) : false;
    }
    if (cmd.name === 'unset') {
        for (const name of cmd.args) if (!name.startsWith('-')) state.vars.delete(name);
        return false;
    }
    if (SHELL_DECLARATION_BUILTINS.has(cmd.name)) {
        for (const arg of cmd.args) {
            const m = arg.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s);
            if (m) setShellVariable(state, m[1], m[2]);
        }
        return false;
    }
    const operand = cmd.args.find(a => !a.startsWith('-'));
    if (cmd.name === 'cd') {
        const next = cmd.args.includes('-') ? state.prev
            : operand ? resolveWord(operand, state.dirs, state) : new Set<string>();
        state.prev = state.dirs;
        state.dirs = next;
        return false;
    }
    if (cmd.name === 'pushd') {
        state.stack.push(state.dirs);
        state.dirs = operand ? resolveWord(operand, state.dirs, state) : new Set<string>();
        return false;
    }
    if (cmd.name === 'popd') {
        state.dirs = state.stack.pop() ?? new Set<string>();
        return false;
    }
    if (cmd.name !== 'git') return false;
    const verb = cmd.args[gitSubcommandIndex(cmd.args)];
    if (!verb || !SNAPSHOT_GIT_MUTATION_VERBS.has(verb)) return false;
    return [...gitTargets(cmd, state)].some(isSnapshotRepoPath);
}

/** Scripts of the command substitutions anywhere inside an AST node. */
function commandSubstitutionScripts(node: unknown, out: any[] = []): any[] {
    if (!node || typeof node !== 'object') return out;
    if (Array.isArray(node)) {
        for (const child of node) commandSubstitutionScripts(child, out);
        return out;
    }
    const record = node as Record<string, unknown>;
    if (record.script && typeof record.script === 'object') {
        out.push(record.script);
        return out;
    }
    // unbash exposes a word's `parts` as a prototype getter, not an own key.
    commandSubstitutionScripts(record.parts, out);
    for (const value of Object.values(record)) commandSubstitutionScripts(value, out);
    return out;
}

/** Walk the AST in execution order. Subshells, command substitutions and
 *  multi-command pipeline stages run on a copy of the state; each later
 *  element of an `&&`/`||` list may or may not run, so its outcome is merged
 *  in rather than replacing the state. */
function walkSnapshotNode(node: any, state: SnapshotShellState): boolean {
    if (!node) return false;
    if (node.type === 'Command') {
        const words = [node.name, node.prefix, node.suffix, node.redirects];
        if (commandSubstitutionScripts(words).some(script => walkSnapshotNode(script, forkShellState(state)))) return true;
        if (!node.name) {
            for (const a of node.prefix || []) {
                if (a?.type === 'Assignment' && typeof a.name === 'string') setShellVariable(state, a.name, a.value?.value);
            }
            return false;
        }
        const resolved = resolveCommand(node);
        return resolved ? snapshotMutationIn(resolved, state) : false;
    }
    if (node.type === 'Subshell') return walkSnapshotNode(node.body, forkShellState(state));
    if (node.type === 'Pipeline' && (node.commands || []).length > 1) {
        return node.commands.some((c: any) => walkSnapshotNode(c, forkShellState(state)));
    }
    if (node.type === 'AndOr') {
        // An element runs after `&&` only when the one before succeeded, and
        // after `||` only when it failed (a failed command may have changed
        // nothing). The list can stop after any element.
        const elements: any[] = node.commands || [];
        const stops: SnapshotShellState[] = [];
        let input = forkShellState(state);
        for (let i = 0; i < elements.length; i++) {
            const before = forkShellState(input);
            if (walkSnapshotNode(elements[i], input)) return true;
            const failed = forkShellState(before);
            mergeShellState(failed, input);
            const op = node.operators?.[i];
            if (op === '&&') { stops.push(failed); continue; }
            if (op === '||') { stops.push(input); input = failed; continue; }
            stops.push(input, failed);
        }
        const out = freshShellState();
        for (const stop of stops) mergeShellState(out, stop);
        Object.assign(state, out);
        return false;
    }
    // Branches and loop bodies may or may not run: each runs on a copy of the
    // incoming state and every possible outcome is merged back.
    const alternatives = (branches: any[], includeSkip: boolean): boolean => {
        const out = includeSkip ? forkShellState(state) : freshShellState();
        for (const branch of branches) {
            const ran = forkShellState(state);
            if (walkSnapshotNode(branch, ran)) return true;
            mergeShellState(out, ran);
        }
        Object.assign(state, out);
        return false;
    };
    if (node.type === 'If') {
        if (walkSnapshotNode(node.clause, state)) return true;
        return alternatives([node.then, node.else], !node.else);
    }
    if (node.type === 'While') {
        if (walkSnapshotNode(node.clause, state)) return true;
        return alternatives([node.body], true);
    }
    if (node.type === 'For') return alternatives([node.body], true);
    if (node.type === 'Case') return alternatives((node.items || []).map((item: any) => item.body), true);
    if (node.type === 'Function') return walkSnapshotNode(node.body, forkShellState(state));
    for (const child of node.commands || []) if (walkSnapshotNode(child, state)) return true;
    for (const key of ['command', 'body']) {
        if (walkSnapshotNode(node[key], state)) return true;
    }
    return false;
}

export function evaluateSnapshotGitMutation(command: string): { action: 'allow' | 'block'; reason?: string } {
    if (!command) return { action: 'allow' };
    let blocked: boolean;
    try {
        blocked = walkSnapshotNode(parseShell(command), freshShellState());
    } catch (e) {
        const state = freshShellState();
        blocked = fallbackExtract(command).some(cmd => snapshotMutationIn(cmd, state));
        if (e instanceof ShellParseError && e.script) blocked ||= walkSnapshotNode(e.script, freshShellState());
    }
    return blocked ? { action: 'block', reason: SNAPSHOT_GIT_MUTATION_BLOCK_REASON } : { action: 'allow' };
}

/** Verdict for the git-clone guard. Intentionally NARROWER than GateEvaluation
 *  (no `gate`) so every adapter can treat any non-`allow` as a block and never
 *  fail-open on an unexpected verdict. Pure — no I/O. */
export type GitCloneVerdict = { action: 'allow' | 'block'; reason?: string };

export function evaluateGitCloneDestination(command: string): GitCloneVerdict {
    if (!command || !GIT_CLONE_RE.test(withoutStoredHeredocs(command))) return { action: 'allow' };
    if (GIT_CLONE_MANAGED_DIR_RE.test(command)) {
        return { action: 'block', reason: GIT_CLONE_BLOCK_REASON };
    }
    return { action: 'allow' };
}

// ── Self-approval block (ADVISORY → BLOCK) ──
// Ported verbatim from nanoclaw-v2 claude.ts:462-484 (createSelfApprovalBlockHook).
// The bootstrap/plugins/workflow plugin's block-destructive hook gates
// destructive filesystem ops behind a file-based approval at
// `.claude-destructive-gate`. This evaluator prevents the agent from bypassing
// that gate by writing the approval file itself via Bash (`touch
// .claude-destructive-gate`, `echo … > .claude-destructive-gate`, etc.).
// Admin approval must come through the chat channel, not the agent's own
// filesystem writes.
//
// SINGLE SOURCE OF TRUTH for all provider adapters. Pure — no env/IO,
// deterministic on `command`. Verdict shape matches evaluateGitCloneDestination.
export const SELF_APPROVAL_RE = /\.claude-destructive-gate/;
export const SELF_APPROVAL_BLOCK_REASON =
    'Self-approval of destructive operation gates is not allowed. Approval must come from the user via the chat channel, not by writing .claude-destructive-gate yourself.';

export function evaluateSelfApproval(command: string): { action: 'allow' | 'block'; reason?: string } {
    if (!command) return { action: 'allow' };
    if (SELF_APPROVAL_RE.test(command)) {
        return { action: 'block', reason: SELF_APPROVAL_BLOCK_REASON };
    }
    return { action: 'allow' };
}

// ── Block ad-hoc Python snowflake.connector (ADVISORY → BLOCK) ──
// Ported verbatim from nanoclaw-v2 claude.ts:486-512 (createBlockSnowflakeConnectorHook).
// `snow` CLI is gated by destructive-operation controls (and scoped
// credential mounts); the Python connector bypasses those. Only blocks
// direct python execution — grep, echo, pip install, and existing
// scripts that happen to contain the string are unaffected.
//
// This is ADVISORY, not a security boundary. The regex is bypassable
// with base64-decoded source, heredocs, script files, or point-version
// binaries (python3.11). The real mitigation is only mounting Snowflake
// credentials when the snow CLI is actually invoked — a larger arch
// change. In the current model the guard nudges the agent toward `snow
// sql` for normal cases and raises the friction for unintended paths.
//
// Pure — no env/IO, deterministic on `command`.
export const SNOWFLAKE_CONNECTOR_EXEC_RE = /\bpython[23]?\b.*\bsnowflake[._]connector\b/i;
export const SNOWFLAKE_CONNECTOR_BLOCK_REASON =
    "Direct use of Python snowflake.connector is blocked. Use `snow sql` for ad-hoc queries. If `snow` isn't working, report the error rather than falling back to the Python connector.";

export function evaluateSnowflakeConnector(command: string): { action: 'allow' | 'block'; reason?: string } {
    if (!command) return { action: 'allow' };
    if (SNOWFLAKE_CONNECTOR_EXEC_RE.test(withoutStoredHeredocs(command))) {
        return { action: 'block', reason: SNOWFLAKE_CONNECTOR_BLOCK_REASON };
    }
    return { action: 'allow' };
}

// ── Constants ────────────────────────────────────────────────────────────────

const HOME = homedir();

export const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'fish']);

// Command wrappers that should be stripped to find the real command
export const WRAPPERS = new Set([
    'sudo', 'env', 'command', 'builtin', 'nohup', 'time', 'nice', 'timeout', 'gtimeout', 'stdbuf', 'setsid', 'onecli',
    // Package runners execute an arbitrary command too. Without them here,
    // `pnpm exec rm -rf <path>` resolved to name='pnpm' and every destructive
    // check passed — and since `Bash(pnpm exec *)` is commonly allow-listed,
    // that also meant no prompt. A ten-character prefix defeated both layers.
    'pnpm', 'yarn', 'npx', 'bunx',
    'exec',
]);

// Protected home subdirectories — rm targeting anything inside these is blocked
export const PROTECTED_HOME_DIRS = [
    // Personal data
    'Documents', 'Desktop', 'Downloads', 'Library',
    'Pictures', 'Music', 'Movies',
    // Security / credentials
    '.ssh', '.gnupg', '.aws', '.kube', '.docker', '.1password',
    // AI / agent tooling
    '.claude', '.codex', '.agents', '.cursor',
    // Dev environment (painful to rebuild)
    '.nvm', '.cargo', '.npm',
    // App config
    '.config',
];

// Ephemeral dirs where rm is unconditionally allowed
export const SAFE_PATH_PATTERNS = [
    /(?:^|\/)tmp(?:\/|$)/,
    /(?:^|\/)node_modules(?:\/|$)/,
    /(?:^|\/)\.next(?:\/|$)/,
    /(?:^|\/)dist(?:\/|$)/,
    /(?:^|\/)build(?:\/|$)/,
    /(?:^|\/)\.cache(?:\/|$)/,
    /(?:^|\/)out(?:\/|$)/,
    /(?:^|\/)coverage(?:\/|$)/,
    /(?:^|\/)\.turbo(?:\/|$)/,
    /(?:^|\/)__pycache__(?:\/|$)/,
    /(?:^|\/)\.pytest_cache(?:\/|$)/,
    /(?:^|\/)\.mypy_cache(?:\/|$)/,
    /(?:^|\/)storybook-static(?:\/|$)/,
];

// Destructive SQL patterns, anchored to statement-leading. Each pattern fires
// only after string literals, comments, and CTE preambles are stripped (see
// findDestructiveSqlStatement) — so substrings inside `'%DROP TABLE%'` and
// keyword-like identifiers in `"DROP TABLE archive"` do not match.
const DDL_DROP_TARGETS =
    '(?:TABLE|SCHEMA|DATABASE|VIEW|PROCEDURE|FUNCTION|OWNED|TRIGGER|INDEX|MATERIALIZED\\s+VIEW|TAG)';

// Objects an ALTER can name before a policy clause, so `ALTER TABLE policy ...` is a table, not a policy kind.
const POLICY_HOST_OBJECTS =
    '(?:TABLE|VIEW|SCHEMA|DATABASE|TAG|ACCOUNT|USER|ROLE|WAREHOUSE|STAGE|MATERIALIZED|DYNAMIC|EXTERNAL|ICEBERG|EVENT|HYBRID)';

export const DESTRUCTIVE_SQL_PATTERNS: Array<{ rx: RegExp; label: string }> = [
    { rx: new RegExp(`^DROP\\s+${DDL_DROP_TARGETS}\\b`, 'i'), label: 'DROP' },
    { rx: /^TRUNCATE\b(?!\s*\()/i, label: 'TRUNCATE' },
    { rx: /^DELETE\s+FROM\b/i, label: 'DELETE FROM' },
    // A load with PURGE = TRUE deletes the files it loaded from their stage.
    // VALIDATION_MODE loads nothing, so it purges nothing.
    { rx: /^COPY\s+INTO\b(?![\s\S]*\bVALIDATION_MODE\s*=)[\s\S]*\bPURGE\s*=\s*TRUE\b/i, label: 'COPY … PURGE = TRUE' },
    // Replacing any object drops the one there: a database or schema with everything in it, a stage with its files, a
    // role or share with its grants.
    { rx: /^CREATE\s+OR\s+REPLACE\b/i, label: 'CREATE OR REPLACE' },
    { rx: /^INSERT\s+OVERWRITE\b/i, label: 'INSERT OVERWRITE' },
    { rx: /^MERGE\s+INTO\b/i, label: 'MERGE' },
    // After string-strip, a DROP keyword inside a string literal cannot reach
    // this check, so anywhere-in-statement matching is safe.
    { rx: /^ALTER\b[\s\S]*\bDROP\b/i, label: 'ALTER ... DROP' },
    { rx: /^ALTER\b[\s\S]*\bSWAP\s+WITH\b/i, label: 'ALTER ... SWAP WITH' },
    { rx: /^ALTER\b[\s\S]*\bRENAME\s+TO\b/i, label: 'ALTER ... RENAME TO' },
    { rx: /^GRANT\s+OWNERSHIP\b/i, label: 'GRANT OWNERSHIP' },
    // Snowflake names every policy kind `<kind> POLICY` (MASKING, ROW ACCESS, PROJECTION, AGGREGATION, JOIN, ...), or
    // `<kind>_POLICY` as an account or user parameter. A tag carries the masking policies applied through it, and a
    // policy can branch on the tag's value, so setting, unsetting or dropping a tag can expose what it masked. FORCE
    // swaps out the policy already attached; a plain SET with nothing there attaches protection and passes.
    { rx: /^DROP\s+(?:[A-Z]+\s+){1,2}POLICY\b/i, label: 'DROP POLICY' },
    { rx: new RegExp(`^ALTER\\s+(?!${POLICY_HOST_OBJECTS}\\s)(?:[A-Z]+\\s+){1,2}POLICY\\b`, 'i'), label: 'ALTER POLICY' },
    { rx: /^ALTER\b[\s\S]*\bUNSET\s+(?:[A-Z]+\s+){0,2}(?:POLICY|TAG)\b/i, label: 'ALTER ... UNSET POLICY' },
    { rx: /^ALTER\b[\s\S]*\bUNSET\b[\s\S]*\b[A-Z]+_POLICY\b/i, label: 'ALTER ... UNSET POLICY' },
    { rx: /^ALTER\b[\s\S]*\bSET\s+(?:[A-Z]+\s+){1,2}POLICY\b[\s\S]*?(?<![.\w])FORCE\s*(?:,|$)/i, label: 'ALTER ... SET POLICY FORCE' },
    { rx: /^ALTER\b[\s\S]*\bSET\b[\s\S]*\b[A-Z]+_POLICY\s*=/i, label: 'ALTER ... SET POLICY parameter' },
    { rx: /^ALTER\b[\s\S]*\bSET\s+TAG\b/i, label: 'ALTER ... SET TAG' },
];

// Postgres role and privilege changes outlive the data they were made for: a login, a grant or an owner stays after a
// dev table is dropped. Checked only for Postgres clients; Snowflake and the other dialects keep their own rules. A
// statement matching one of these and a destructive pattern reads as the privilege change.
export const PG_PRIVILEGE_SQL_PATTERNS: Array<{ rx: RegExp; label: string }> = [
    { rx: /^CREATE\s+(?:ROLE|GROUP|USER(?!\s+MAPPING\b))\b/i, label: 'CREATE ROLE' },
    { rx: /^ALTER\s+DEFAULT\s+PRIVILEGES\b/i, label: 'ALTER DEFAULT PRIVILEGES' },
    { rx: /^ALTER\s+(?:ROLE|GROUP|USER(?!\s+MAPPING\b))\b/i, label: 'ALTER ROLE' },
    { rx: /^DROP\s+(?:ROLE|GROUP|USER(?!\s+MAPPING\b))\b/i, label: 'DROP ROLE' },
    { rx: /^DROP\s+OWNED\b/i, label: 'DROP OWNED' },
    // A database, tablespace or parameter is shared by the whole cluster, not held by one database.
    { rx: /^GRANT\b[\s\S]*?\bON\s+(?:DATABASE|TABLESPACE|PARAMETER)\b/i, label: 'GRANT ON SHARED OBJECT' },
    { rx: /^REVOKE\b[\s\S]*?\bON\s+(?:DATABASE|TABLESPACE|PARAMETER)\b/i, label: 'GRANT ON SHARED OBJECT' },
    { rx: /^ALTER\s+(?:DATABASE|TABLESPACE)\b[\s\S]*\bOWNER\s+TO\b/i, label: 'ALTER DATABASE OWNER' },
    { rx: /^ALTER\s+POLICY\b/i, label: 'ALTER POLICY' },
    { rx: /^CREATE\s+POLICY\b/i, label: 'CREATE POLICY' },
    // A view's security_invoker and security_barrier decide whose privileges and row policies apply through it.
    { rx: /^ALTER\s+(?:MATERIALIZED\s+VIEW|VIEW|TABLE)\b[\s\S]*\b(?:SET|RESET)\s*\([\s\S]*\bsecurity_(?:invoker|barrier)\b/i, label: 'ALTER VIEW SECURITY' },
    // PostgreSQL's DROP POLICY names no kind; removing a restrictive policy can widen who reads which rows.
    { rx: /^DROP\s+POLICY\b/i, label: 'DROP ROW SECURITY POLICY' },
    { rx: /^ALTER\s+TABLE\b[\s\S]*\bDISABLE\s+ROW\s+LEVEL\s+SECURITY\b/i, label: 'DISABLE ROW LEVEL SECURITY' },
    { rx: /^ALTER\s+TABLE\b[\s\S]*\bNO\s+FORCE\s+ROW\s+LEVEL\s+SECURITY\b/i, label: 'NO FORCE ROW LEVEL SECURITY' },
    { rx: /^ALTER\s+TABLE\b[\s\S]*\bFORCE\s+ROW\s+LEVEL\s+SECURITY\b/i, label: 'FORCE ROW LEVEL SECURITY' },
    { rx: /^ALTER\s+TABLE\b[\s\S]*\bENABLE\s+ROW\s+LEVEL\s+SECURITY\b/i, label: 'ENABLE ROW LEVEL SECURITY' },
    // With no ON, GRANT and REVOKE add or remove a role's membership in another role.
    { rx: /^GRANT\s+(?![\s\S]*\bON\b)/i, label: 'GRANT ROLE' },
    { rx: /^GRANT\s/i, label: 'GRANT' },
    { rx: /^REVOKE\s+(?![\s\S]*\bON\b)/i, label: 'REVOKE ROLE' },
    { rx: /^REVOKE\s/i, label: 'REVOKE' },
    { rx: /^REASSIGN\s+OWNED\b/i, label: 'REASSIGN OWNED' },
    { rx: /^ALTER\b[\s\S]*(?<!\bRENAME\s+(?:COLUMN\s+)?)\bOWNER\s+TO\b/i, label: 'ALTER ... OWNER TO' },
    { rx: /^CREATE\b[\s\S]*?\b(?:FUNCTION|PROCEDURE)\b[\s\S]*\bSECURITY\s+DEFINER\b/i, label: 'SECURITY DEFINER' },
    { rx: /^ALTER\s+(?:FUNCTION|PROCEDURE|ROUTINE)\b[\s\S]*\bSECURITY\s+DEFINER\b/i, label: 'SECURITY DEFINER' },
    { rx: /^ALTER\s+(?:FUNCTION|PROCEDURE|ROUTINE)\b[\s\S]*\bSECURITY\s+INVOKER\b/i, label: 'SECURITY INVOKER' },
];
const PG_SQL_PATTERNS = [...PG_PRIVILEGE_SQL_PATTERNS, ...DESTRUCTIVE_SQL_PATTERNS];
const PG_PRIVILEGE_LABELS = new Set(PG_PRIVILEGE_SQL_PATTERNS.map(p => p.label));
// Roles belong to the whole cluster, not to the database a connection names.
const PG_CLUSTER_ROLE_LABELS = new Set(['CREATE ROLE', 'ALTER ROLE', 'DROP ROLE', 'GRANT ROLE', 'REVOKE ROLE', 'REASSIGN OWNED', 'DROP OWNED', 'GRANT ON SHARED OBJECT', 'ALTER DATABASE OWNER']);

// Control-flow words that can open a statement inside a scripting block
// (Snowflake Scripting, PL/pgSQL, T-SQL). Stripped before matching, so the
// statement they lead into is checked like a top-level one.
// A Snowflake Scripting RESULTSET assignment or ASYNC child job runs the statement in its parentheses.
const BLOCK_LEAD = /^(?:<<\s*[A-Za-z_][\w$]*\s*>>\s*|(?:BEGIN|DECLARE|ELSE|LOOP|DO|REPEAT)\b\s*|(?:EXCEPTION\s+)?(?:IF|ELSEIF|ELSIF|CASE|WHEN)\b[\s\S]*?\bTHEN\b\s*|(?:FOR|WHILE)\b[\s\S]*?\b(?:DO|LOOP)\b\s*|(?:(?:LET\s+)?[A-Za-z_][\w$]*(?:\s+[A-Za-z_][\w$]*)?\s*(?::=|\bDEFAULT\b)\s*)?(?:ASYNC\s*)?\(\s*)/i;
const BLOCK_LEAD_MAX_STRIPS = 16;
// Inside a scripting block a statement can start after any of these, and a lead's condition can hold a CASE expression
// with THENs of its own, so every one is tried as a statement start.
const SCRIPT_BOUNDARY = /\b(?:BEGIN|THEN|ELSE|DO|LOOP|REPEAT)\b/gi;
// The leads a boundary keyword can be followed by that don't end in one themselves: every other lead (IF/CASE/WHEN …
// THEN, FOR/WHILE … DO) ends in a boundary keyword that is tried on its own.
const BOUNDARY_LEAD = /\s*(?:DECLARE\b\s*)?(?:(?:(?:LET\s+)?[A-Za-z_][\w$]*(?:\s+[A-Za-z_][\w$]*)?\s*(?::=|\bDEFAULT\b)\s*)?(?:ASYNC\s*)?\(\s*)*/iy;
const BOUNDARY_WORD = /([A-Za-z]+)\s*(\()?/y;
// A generated CASE mapping can hold thousands of THENs. Each candidate costs a constant-time look at the word after
// it, and only one a statement verb follows is scanned to the end of the statement; past either cap the statement
// holds, so the scan stays linear in its length.
const SCRIPT_CANDIDATES_MAX = 500;
const SCRIPT_STATEMENTS_MAX = 32;
const TOO_COMPLEX = 'SQL too complex to scan';

const UPDATE_LEADING = /^UPDATE\b/i;
const STATEMENT_VERBS = new Set(['UPDATE', ...PG_SQL_PATTERNS.map(p => /^\^([A-Z]+)/.exec(p.rx.source)![1])]);
const HAS_WHERE = /\bWHERE\b/i;

// Cheap superset prefilter — if none of these verbs appear anywhere in the
// SQL arg, no destructive pattern can match. Skips the full strip+scan
// pipeline on SELECT-only queries (the common case).
const SQL_PREFILTER = /\b(?:DROP|TRUNCATE|DELETE|MERGE|UPDATE|INSERT|CREATE|ALTER|EXECUTE|GRANT|REVOKE|REASSIGN|PROCEDURE|DO|PURGE)\b/i;

// Hoisted to module scope — these regexes are matched per-segment / per-call
// inside the SQL scanner; defining them inline would recompile on every
// invocation.
const WITH_LEADING = /^WITH\b/i;
const WITH_PREFIX = /^WITH\s+(?:RECURSIVE\s+)?/i;
const CTE_NAME_AS = /^(?:"\s*"|"[^"]*"|`[^`]*`|[A-Za-z_][\w$]*)\s*(?:\([^)]*\))?\s+AS\s+(?:(?:NOT\s+)?MATERIALIZED\s+)?/i;
// Snowflake's EXECUTE IMMEDIATE, a Postgres DO block, and, inside a DO body, PL/pgSQL's EXECUTE.
const DYNAMIC_SQL = /\b(?:(EXECUTE\s+IMMEDIATE)\b\s*|DO(?:\s+LANGUAGE\s+(\w+))?\s+|(EXECUTE)\b\s*)/gi;
const ROUTINE = /\b(?:(AS\s+PROCEDURE)|CREATE\s+(?:OR\s+REPLACE\s+)?(?:(?:SECURE|TEMP|TEMPORARY)\s+)*(?:PROCEDURE|FUNCTION))\b/gi;
const BODY_AS = /\bAS\s*(?=['$])/gi;
const SQL_BODY_LANGUAGE = /^(?:SQL|PLPGSQL)$/i;
// What may follow the one literal an EXECUTE IMMEDIATE runs; anything else (`||`, a function call) builds the SQL at run
// time. A `//` comment ends it here because snow text holding `//` is scanned again as Snowflake lexes it.
const EXECUTE_IMMEDIATE_END = /^(?:$|;|\)|USING\b|INTO\b|\/\/)/i;
const UNREADABLE_EXECUTE_IMMEDIATE = "EXECUTE IMMEDIATE of SQL the guard can't read";
const UNREADABLE_BODY = "a procedure or DO body the guard can't read";
const PG_UNREADABLE_LABELS = new Set([UNREADABLE_EXECUTE_IMMEDIATE, UNREADABLE_BODY, TOO_COMPLEX]);
const DOLLAR_TAG = /^\$([A-Za-z0-9_]*)\$/;

const STATEMENT_PREVIEW_CHARS = 200;
const SQL_RECURSION_LIMIT = 3;

// MongoDB destructive methods
export const DESTRUCTIVE_MONGO = /(?:\bdropDatabase\b|\.drop\s*\(|\.deleteMany\s*\(|\.remove\s*\()/i;

// SQL CLI name → display label
export const SQL_CLIS: Record<string, string> = {
    psql: 'PostgreSQL', mysql: 'MySQL', duckdb: 'DuckDB',
    sqlite3: 'SQLite', sqlite: 'SQLite',
};

// ── SQL parsing helpers ──────────────────────────────────────────────────────

/**
 * Strip SQL string literals and comments out of `sql`, replacing their
 * contents with spaces of equal length. Length-preserving so the output
 * shares offsets with the input — the caller can split on `;` and trust the
 * boundaries to match the original source.
 *
 * Handles:
 *   - line comments (`-- ...`)
 *   - block comments (`/* ... *\/`, non-nested)
 *   - single-quoted strings with `''` escape
 *   - double-quoted identifiers (Postgres/Snowflake) with `""` escape
 *   - backtick identifiers (MySQL)
 *   - dollar-quoted strings (`$$...$$`, `$tag$...$tag$` — Postgres/Snowflake)
 *
 * Not a real SQL parser. Constructs that produce destructive effects from
 * inside a string literal — the most realistic being EXECUTE IMMEDIATE —
 * are handled separately by findExecuteImmediateLiterals + recursion in
 * findDestructiveSqlStatement.
 */
export function stripSqlLiteralsAndComments(sql: string): string {
    return sqlSkeleton(sql).skeleton;
}

/**
 * stripSqlLiteralsAndComments, plus where the first literal or comment that never closes starts (-1 when every one
 * closes). From there to the end the skeleton is blank, so no statement there was read.
 */
function nestedCommentClose(sql: string, start: number): number {
    let depth = 0;
    for (let i = start; i < sql.length - 1; i++) {
        if (sql[i] === '/' && sql[i + 1] === '*') {
            depth++;
            i++;
        } else if (sql[i] === '*' && sql[i + 1] === '/') {
            if (--depth === 0) return i;
            i++;
        }
    }
    return -1;
}

/** A string literal sqlSkeleton read: where it sits, and its value with quoting and escapes undone. */
type SqlLiteral = { start: number; end: number; value: string };

export function sqlSkeleton(sql: string, backslashEscapes = false, nestedComments = false, keepLiterals = false, literals?: SqlLiteral[]): { skeleton: string; openAt: number } {
    const out: string[] = [];
    let openAt = -1;
    let i = 0;
    while (i < sql.length) {
        const c = sql[i];
        const c2 = sql.slice(i, i + 2);

        if (c2 === '--') {
            const nl = sql.indexOf('\n', i);
            const end = nl < 0 ? sql.length : nl;
            out.push(' '.repeat(end - i));
            i = end;
            continue;
        }
        if (c2 === '/*') {
            // Postgres nests block comments, so its comment ends at the `*/` that closes the first `/*`.
            const close = nestedComments ? nestedCommentClose(sql, i) : sql.indexOf('*/', i + 2);
            if (close < 0) openAt = i;
            const end = close < 0 ? sql.length : close + 2;
            out.push(' '.repeat(end - i));
            i = end;
            continue;
        }
        if (c === "'" || c === '"' || c === '`') {
            const quote = c;
            const start = i;
            // A Postgres E'...' string takes backslash escapes, so `E'\''` is one quote and the string ends after it.
            const escapes = (backslashEscapes && quote !== '`') || (quote === "'" && /[Ee]/.test(sql[i - 1] ?? '') && !/[\w$]/.test(sql[i - 2] ?? ''));
            let closed = false;
            i += 1;
            while (i < sql.length) {
                if (escapes && sql[i] === '\\') {
                    i += 2;
                    continue;
                }
                if (sql[i] === quote && sql[i + 1] === quote) {
                    i += 2; // SQL doubled-quote escape
                    continue;
                }
                if (sql[i] === quote) {
                    i += 1;
                    closed = true;
                    break;
                }
                i += 1;
            }
            if (!closed) openAt = start;
            if (literals && closed && quote === "'") {
                const body = sql.slice(start + 1, i - 1);
                const value = escapes
                    ? body.replace(/\\([\s\S])|''/g, (_all, ch: string | undefined) => (ch === undefined ? "'" : ({ n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' } as Record<string, string>)[ch] ?? ch))
                    : body.replace(/''/g, "'");
                literals.push({ start, end: i, value });
            }
            // Replace whole literal (quotes included) with spaces, length-preserving
            out.push(keepLiterals ? sql.slice(start, i) : quote + ' '.repeat(Math.max(0, i - start - 2)) + quote);
            continue;
        }
        if (c === '$') {
            const m = sql.slice(i).match(DOLLAR_TAG);
            if (m) {
                const tag = m[0];
                const start = i + tag.length;
                const close = sql.indexOf(tag, start);
                if (close >= 0) {
                    const end = close + tag.length;
                    literals?.push({ start: i, end, value: sql.slice(start, close) });
                    out.push(keepLiterals ? sql.slice(i, end) : tag + ' '.repeat(close - start) + tag);
                    i = end;
                    continue;
                }
                // Unclosed dollar-quote — stop parsing as code from here, replace rest with spaces
                openAt = i;
                out.push(' '.repeat(sql.length - i));
                i = sql.length;
                continue;
            }
        }
        out.push(c);
        i += 1;
    }
    return { skeleton: out.join(''), openAt };
}

/**
 * Split a `;`-separated SQL segment (already string-stripped) into the list
 * of bodies that need to be destructiveness-checked. For non-CTE statements
 * this is `[{body: segment, isCTE: false}]`; for CTE-prefixed statements
 * (`WITH x AS (...) [, y AS (...)]* <body>`) it returns each CTE body plus
 * the trailing body, so a Postgres-style destructive CTE like `WITH d AS
 * (DELETE FROM foo RETURNING *) SELECT * FROM d` cannot hide its DELETE
 * behind a SELECT trailer.
 */
export function decomposeSqlSegment(skel: string): Array<{ body: string; isCTE: boolean }> {
    const trimmed = skel.trim();
    if (!WITH_LEADING.test(trimmed)) return [{ body: trimmed, isCTE: false }];

    const bodies: Array<{ body: string; isCTE: boolean }> = [];
    let s = trimmed.replace(WITH_PREFIX, '');

    while (s.length > 0) {
        const nameMatch = s.match(CTE_NAME_AS);
        if (!nameMatch) break;
        s = s.slice(nameMatch[0].length);

        if (s[0] !== '(') break;
        let depth = 1;
        let i = 1;
        while (i < s.length && depth > 0) {
            if (s[i] === '(') depth++;
            else if (s[i] === ')') depth--;
            if (depth > 0) i++;
        }
        if (depth !== 0) break; // unbalanced — bail rather than mis-classify
        bodies.push({ body: s.slice(1, i).trim(), isCTE: true });
        s = s.slice(i + 1).trimStart();

        if (s[0] === ',') {
            s = s.slice(1).trimStart();
            continue;
        }
        break;
    }

    if (s.length > 0) bodies.push({ body: s.trim(), isCTE: false });
    return bodies;
}

export function checkSqlBody(body: string, isCTE: boolean, postgres = false): DestructiveMatch | null {
    const whole = body.trim();
    let trimmed = whole;
    let scripted = false;
    for (let i = 0; i < BLOCK_LEAD_MAX_STRIPS && BLOCK_LEAD.test(trimmed); i++) {
        trimmed = trimmed.replace(BLOCK_LEAD, '').trim();
        scripted = true;
    }
    const found = checkStatement(trimmed, isCTE, postgres);
    if (found || !scripted) return found;
    let candidates = 0;
    let statements = 0;
    for (const m of whole.matchAll(SCRIPT_BOUNDARY)) {
        if (++candidates > SCRIPT_CANDIDATES_MAX) return { pattern: TOO_COMPLEX, statement: whole.slice(0, STATEMENT_PREVIEW_CHARS) };
        BOUNDARY_LEAD.lastIndex = m.index + m[0].length;
        BOUNDARY_LEAD.exec(whole);
        const at = BOUNDARY_LEAD.lastIndex;
        BOUNDARY_WORD.lastIndex = at;
        const word = BOUNDARY_WORD.exec(whole);
        if (!word || word[2] || !STATEMENT_VERBS.has(word[1].toUpperCase())) continue;
        if (++statements > SCRIPT_STATEMENTS_MAX) return { pattern: TOO_COMPLEX, statement: whole.slice(0, STATEMENT_PREVIEW_CHARS) };
        const inner = checkStatement(whole.slice(at), isCTE, postgres);
        if (inner) return inner;
    }
    return null;
}

function checkStatement(trimmed: string, isCTE: boolean, postgres: boolean): DestructiveMatch | null {
    if (!trimmed) return null;
    const preview = trimmed.slice(0, STATEMENT_PREVIEW_CHARS);

    for (const { rx, label } of postgres ? PG_SQL_PATTERNS : DESTRUCTIVE_SQL_PATTERNS) {
        if (rx.test(trimmed)) {
            return { pattern: isCTE ? `CTE-wrapped ${label}` : label, statement: preview };
        }
    }

    // A WHERE inside a subquery still counts as having WHERE — rare false-allow,
    // acceptable since the gate is meant to catch obvious accidents.
    if (UPDATE_LEADING.test(trimmed) && !HAS_WHERE.test(trimmed)) {
        return {
            pattern: isCTE ? 'CTE-wrapped UPDATE without WHERE' : 'UPDATE without WHERE',
            statement: preview,
        };
    }

    return null;
}

interface DynamicBody {
    body: string;
    /** A DO body, or SQL a DO body runs: PL/pgSQL, whose EXECUTE runs a string. */
    plpgsql: boolean;
}

interface UnreadableBody {
    start: number;
    end: number;
    label: string;
}

/**
 * The literal starting at `at` in `sql` and the offset after it, or null when none starts there or it never closes.
 * `decoded` is true when the database would decode a backslash escape in it, so its text is not what runs.
 */
function literalAt(sql: string, at: number, backslash: boolean, quotedDecodes: boolean): { body: string; end: number; decoded: boolean } | null {
    let c = sql[at];
    let start = at;
    let escapes = backslash;
    if ((c === 'E' || c === 'e') && sql[at + 1] === "'") {
        start = at + 1;
        c = "'";
        escapes = true;
    }
    if (c === "'" || c === '"' || c === '`') {
        let i = start + 1;
        while (i < sql.length) {
            if (escapes && sql[i] === '\\') { i += 2; continue; }
            if (sql[i] === c && sql[i + 1] === c) { i += 2; continue; }
            if (sql[i] === c) break;
            i++;
        }
        if (i >= sql.length) return null;
        const raw = sql.slice(start + 1, i);
        return { body: raw.split(c + c).join(c), end: i + 1, decoded: (escapes || (quotedDecodes && c === "'")) && raw.includes('\\') };
    }
    const tag = c === '$' ? sql.slice(at).match(DOLLAR_TAG)?.[0] : undefined;
    if (!tag) return null;
    const close = sql.indexOf(tag, at + tag.length);
    return close < 0 ? null : { body: sql.slice(at + tag.length, close), end: close + tag.length, decoded: false };
}

/**
 * Every body of SQL that `originalSql` runs from a string: an EXECUTE IMMEDIATE literal, a DO block, an anonymous
 * procedure (`WITH p AS PROCEDURE … AS '<body>' CALL p()`), and, in a PL/pgSQL body, an EXECUTE literal. The keyword
 * scan runs against `skeleton` (literals and comments blanked, offsets preserved) and the bodies come from
 * `originalSql`, unescaped. A body the guard can't read, because it is built at run time, written in another
 * language, or carries backslash escapes the database decodes, is returned in `unreadable` up to its statement's end.
 */
export function findExecuteImmediateLiterals(
    originalSql: string,
    skeleton: string,
    { plpgsql = false, backslash = false }: { plpgsql?: boolean; backslash?: boolean } = {},
): { literals: DynamicBody[]; unreadable: UnreadableBody[] } {
    const literals: DynamicBody[] = [];
    const unreadable: UnreadableBody[] = [];
    const statementEnd = (from: number) => {
        const semi = skeleton.indexOf(';', from);
        return semi < 0 ? skeleton.length : semi;
    };
    DYNAMIC_SQL.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = DYNAMIC_SQL.exec(skeleton)) !== null) {
        const isDo = m[1] === undefined && m[3] === undefined;
        if (m[3] !== undefined && !plpgsql) continue;
        const at = m.index + m[0].length;
        // In Snowflake a double-quoted name after EXECUTE IMMEDIATE is a variable, not a literal.
        const quoted = isDo || originalSql[at] === "'" || originalSql[at] === '$' || /^[Ee]'/.test(originalSql.slice(at, at + 2));
        // A DO body is Postgres, whose plain strings take no backslash escapes, whichever reading this is.
        const literal = quoted ? literalAt(originalSql, at, backslash && !isDo, !isDo) : null;
        if (isDo) {
            if (!literal) {
                if (/^[Ee]'/.test(originalSql.slice(at, at + 2))) unreadable.push({ start: m.index, end: statementEnd(m.index), label: UNREADABLE_BODY });
                continue;
            }
            const language = m[2] ?? /^\s*LANGUAGE\s+(\w+)/i.exec(skeleton.slice(literal.end))?.[1];
            if (literal.decoded || (language && !SQL_BODY_LANGUAGE.test(language))) {
                unreadable.push({ start: m.index, end: statementEnd(m.index), label: UNREADABLE_BODY });
                continue;
            }
            literals.push({ body: literal.body, plpgsql: true });
            continue;
        }
        // Snowflake decodes `\x44`, `\u0044` and the like in a quoted literal, so its SQL is not the text the guard reads.
        const readable = literal && !literal.decoded && EXECUTE_IMMEDIATE_END.test(skeleton.slice(literal.end).trimStart());
        if (literal && !literal.decoded) literals.push({ body: literal.body, plpgsql });
        if (!readable) unreadable.push({ start: m.index, end: statementEnd(m.index), label: UNREADABLE_EXECUTE_IMMEDIATE });
    }

    // An anonymous procedure runs its body now. A created routine runs it at a later CALL the guard never sees, so its
    // SQL body is read at creation; a body in another language, which no SQL scan reads, is left to that call.
    const routines = [...skeleton.matchAll(ROUTINE)];
    routines.forEach((r, i) => {
        const runsNow = r[1] !== undefined;
        const end = Math.min(statementEnd(r.index), routines[i + 1]?.index ?? skeleton.length);
        BODY_AS.lastIndex = r.index + r[0].length;
        const as = BODY_AS.exec(skeleton);
        const literal = as && as.index < end ? literalAt(originalSql, as.index + as[0].length, backslash, true) : null;
        const language = /\bLANGUAGE\s+(\w+)/i.exec(skeleton.slice(r.index, end))?.[1];
        if (language && !SQL_BODY_LANGUAGE.test(language)) {
            if (runsNow) unreadable.push({ start: r.index, end, label: UNREADABLE_BODY });
            return;
        }
        if (!literal) {
            const atomic = /\bBEGIN\s+ATOMIC\b/i.exec(skeleton.slice(r.index));
            if (atomic) literals.push({ body: originalSql.slice(r.index + atomic.index + atomic[0].length), plpgsql: false });
            else if (runsNow) unreadable.push({ start: r.index, end, label: UNREADABLE_BODY });
            return;
        }
        if (literal.decoded) {
            unreadable.push({ start: r.index, end, label: UNREADABLE_BODY });
            return;
        }
        literals.push({ body: literal.body, plpgsql: /^PLPGSQL$/i.test(language ?? '') });
    });
    return { literals, unreadable };
}

/**
 * Scan `sql` for a destructive statement and return what tripped the gate,
 * or null. Coverage maps to DESTRUCTIVE_SQL_PATTERNS plus UPDATE-without-WHERE,
 * CTE-wrapped DML, and EXECUTE IMMEDIATE recursion.
 *
 * Known residual gaps (out of scope for syntactic checking):
 *   - destructive verbs inside CREATE PROCEDURE / FUNCTION bodies — creation
 *     is non-destructive; CALL is the dangerous moment, but we can't tell
 *     what a procedure does
 *   - dynamic SQL via PREPARE / EXECUTE bind vars
 *   - `UPDATE ... WHERE 1=1` — syntactically has WHERE; semantically rewrites
 *     everything
 */
/**
 * `snowflake`: `sql` is snow's input as snowLexed reads it exactly, so a dynamic body that reading can't vouch for is
 * also checked for a destructive keyword anywhere in it.
 */
export function findDestructiveSqlStatement(sql: string, depth: number = 0, plpgsql = false, snowflake = false, postgres = false): DestructiveMatch | null {
    if (!SQL_PREFILTER.test(sql)) return null;
    if (depth > SQL_RECURSION_LIMIT) return { pattern: UNREADABLE_EXECUTE_IMMEDIATE, statement: sql.trim().slice(0, STATEMENT_PREVIEW_CHARS) };

    // MySQL and Snowflake read a backslash in a quoted string as an escape, so text holding one is read both ways.
    const readings = sql.includes('\\') ? [false, true] : [false];
    for (const backslash of readings) {
        const skeleton = sqlSkeleton(sql, backslash, postgres).skeleton;
        for (const segment of skeleton.split(';')) {
            for (const { body, isCTE } of decomposeSqlSegment(segment)) {
                const match = checkSqlBody(body, isCTE, postgres);
                if (match) return match;
            }
        }

        const dynamic = findExecuteImmediateLiterals(sql, skeleton, { plpgsql, backslash });
        const opaque = dynamic.unreadable[0];
        if (opaque) {
            return { pattern: opaque.label, statement: sql.slice(opaque.start, opaque.end).trim().slice(0, STATEMENT_PREVIEW_CHARS) };
        }
        for (const literal of dynamic.literals) {
            const lexedBody = snowLexed(literal.body);
            const inner = findDestructiveSqlStatement(literal.body, depth + 1, literal.plpgsql, snowflake, postgres)
                ?? findDestructiveSqlStatement(lexedBody.text, depth + 1, literal.plpgsql, snowflake, postgres)
                ?? (snowflake && !lexedBody.exact ? destructiveKeywordAnywhere(literal.body) : null);
            if (inner) {
                return { pattern: `EXECUTE IMMEDIATE → ${inner.pattern}`, statement: inner.statement };
            }
        }
    }

    return null;
}

const SQL_FILE_MAX_BYTES = 1_000_000;
const SQL_FILES_MAX = 16;
// Options whose value is a file of SQL the client runs.
const SQL_FILE_OPTIONS: Record<string, string[]> = {
    snow: ['-f', '--filename'], psql: ['-f', '--file'], duckdb: ['-f'],
};
// Options naming a file run before the client reads stdin, which it still reads after.
const SQL_PRELUDE_OPTIONS: Record<string, string[]> = { duckdb: ['-init'], sqlite3: ['-init'], sqlite: ['-init'] };
// Short options that take a value, from each client's getopt spec: in a cluster the first of them takes the rest.
const SQL_SHORT_VALUE_OPTIONS: Record<string, string> = { psql: 'cdfFhLopPRTUv', mysql: 'DehPSup', snow: 'cDfopq' };

/** The value-taking short option a cluster such as `-Xc…` ends at (`-dprod` ends at `d`), or null. */
/**
 * Whether snow sql reads SQL from stdin: --stdin, or -i alone or in a cluster of short flags before one that takes a
 * value, or no -q, -f or stdin option at all, since snow then reads a piped stdin as its query.
 */
function snowReadsStdin(args: string[]): boolean {
    const stdinFlag = args.some(a => {
        if (a === '--stdin') return true;
        if (!/^-[A-Za-z]+$/.test(a)) return false;
        const value = clusterValueOption('snow', a);
        return a.slice(1, value ? a.indexOf(value, 1) : a.length).includes('i');
    });
    return stdinFlag || optionValuesAt('snow', args, ['-q', '--query', '-f', '--filename']).length === 0;
}

function clusterValueOption(client: string, word: string): string | null {
    const spec = SQL_SHORT_VALUE_OPTIONS[client];
    if (!spec || !/^-[A-Za-z0-9?]/.test(word)) return null;
    for (const ch of word.slice(1)) {
        if (spec.includes(ch)) return ch;
        if (!/[A-Za-z0-9?]/.test(ch)) return null;
    }
    return null;
}

// Options whose value is SQL. A client given none of them reads SQL from stdin.
const SQL_TEXT_OPTIONS: Record<string, string[]> = {
    snow: ['-q', '--query'], psql: ['-c', '--command'], mysql: ['-e', '--execute'], duckdb: ['-c', '-s'],
};
// Client commands inside SQL text that run another file: snow `!source`/`!load`,
// psql `\i`/`\ir`/`\include`, sqlite `.read`, mysql `source`.
const SQL_INCLUDE = /(?=[!\\.s])(?<=^\s*)(!(?:source|load)|\\(?:ir|include_relative|i|include)|\.read|source)\s+('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|[^\s;]+)/gim;
// psql's \ir and \include_relative resolve a relative name against the including file's directory.
const SQL_INCLUDE_RELATIVE = new Set(['\\ir', '\\include_relative']);

/**
 * Each file the SQL text includes; a relative \ir name is resolved against `includingFile`'s directory. For `snow`, an
 * include that starts a statement once the connector has dropped the comments before it and split on `;` counts too.
 */
function sqlIncludes(text: string, includingFile: string | null, snow = false): string[] {
    const files: string[] = snow ? snowIncludes(text).files : [];
    for (const form of snow ? [text, ...snowStatementLines(text)] : [text]) {
        for (const m of form.matchAll(SQL_INCLUDE)) {
            const raw = m[2];
            const name = /^['"]/.test(raw) ? raw.slice(1, -1).replace(/\\(.)/g, '$1') : raw;
            const file = includingFile && SQL_INCLUDE_RELATIVE.has(m[1]) && !name.startsWith('/') ? join(dirname(includingFile), name) : name;
            if (!files.includes(file)) files.push(file);
        }
    }
    return files;
}

// snow's own reading of a client command: `statement_reader.py` COMMAND_PATTERN, applied to one statement.
const SNOW_COMMAND = /^!(\w+)\s*["']?(.*?)["']?\s*(?:;|$)/i;

/**
 * Each local file a snow `!source` or `!load` in `text` reads, with its path taken as snow takes it: the rest of the
 * statement up to a `;`, one quote trimmed at each end, a trailing `--` or `//` comment dropped. `unclear` is the first
 * path the guard can't read the same way: one holding a quote, backslash, `$`, backtick, block comment, or a `://` that
 * isn't a URL at its start.
 */
function snowIncludes(text: string): { files: string[]; unclear: string | null } {
    const files: string[] = [];
    let unclear: string | null = null;
    for (const form of [text, ...snowStatementLines(text)]) {
        for (const line of form.split('\n')) {
            const m = SNOW_COMMAND.exec(line.trim());
            if (!m || !['source', 'load'].includes(m[1].toLowerCase())) continue;
            const args = m[2].trim();
            if (/^\w+?:\/\//.test(args)) continue;
            if (/['"\\$`]|\/\*|:\/\//.test(args)) {
                unclear ??= args;
                continue;
            }
            const path = args.replace(/(?:--|\/\/)[\s\S]*$/, '').trim();
            if (path && !files.includes(path)) files.push(path);
        }
    }
    return { files, unclear };
}

/**
 * `text` without its comments and with each statement on a line of its own, outside literals, as the connector splits it;
 * every other character stays as written, so an include path reads as snow reads it. Where the guard can't split it
 * exactly, every `;` of the text as written ends a line as well.
 */
function snowStatementLines(text: string): string[] {
    const { text: spliced, exact } = snowLexed(text, true, true);
    let out = '';
    for (let i = 0; i < spliced.length; i++) {
        const quote = spliced[i];
        let to = -1;
        if (spliced.startsWith('$$', i)) {
            const end = spliced.indexOf('$$', i + 2);
            to = end < 0 ? spliced.length : end + 2;
        } else if (quote === "'" || quote === '"') {
            // The connector skips a backslash before the quote or before another backslash.
            let end = i + 1;
            while (end < spliced.length && spliced[end] !== quote) end += spliced[end] === '\\' && [quote, '\\'].includes(spliced[end + 1]) ? 2 : 1;
            to = Math.min(end + 1, spliced.length);
        }
        if (to < 0 && spliced.startsWith(';>', i)) {
            // `;>` ends a statement snow runs asynchronously; the next one starts after it.
            out += ';>\n';
            i++;
        } else if (to < 0 && spliced.startsWith('->>', i)) {
            // Snowflake runs what follows the flow operator as a statement of its own.
            out += ';\n';
            i += 2;
        } else if (to < 0) {
            out += spliced[i] === ';' ? ';\n' : spliced[i];
        } else {
            out += spliced.slice(i, to);
            i = to - 1;
        }
    }
    return exact ? [out] : [out, text.replace(/;>?/g, end => `${end}\n`)];
}
const SNOW_TEMPLATE_UNCHECKED = 'Snowflake SQL with a template can\'t be checked: snow fills it in before it runs, from -D or its config, and the guard does not fill it in. If the SQL uses no snow variables (an & in a string, such as R&D, reads as one), run it with --enable-templating NONE as its only templating option, and snow runs it as written.';
// snow fills an unset name from SnowSQL [variables] in its config, which the line doesn't show, even inside a string literal.
const SNOW_TEMPLATE_MARK = /&|<%|\{\{|\{#/;
const SNOW_TEMPLATE_INCLUDE_FIX = 'Snowflake SQL with a template in an include path (!source, !load) or where a statement starts can\'t be checked: which file or command snow runs depends on how it fills the template. Write the include path and the start of each statement without variables, or run it with --enable-templating NONE as its only templating option, and the guard reads the file as written.';
const SNOW_TEMPLATE_FIX = `${SNOW_TEMPLATE_UNCHECKED} If it uses snow variables or a {# #} comment, write the SQL as Snowflake should receive it, with each value in place of its template, and run that the same way; -D does not make a template checkable. The guard then reads the SQL snow runs, and a read-only query needs no approval. Never write a secret value into the SQL; if it needs one, or you don't know a value, stop and ask.`;

export interface SqlInput {
    texts: string[];            // every SQL text the client could run, as far as the command line shows
    unreadable: string | null;  // a SQL file too large to check, past the include limit, or input past the trace budget
    argCounts?: Map<string, number>; // how many entries of `texts` arrived as the client's own arguments
    templatedInclude?: string | null; // a snow include path, or a statement's first word, holding a template outside NONE
}

/** The value `option` gives in `args[i]`: `-q X`, `--query=X`, or glued `-qX`. */
function optionValueAt(args: string[], i: number, option: string, attached = true): string | undefined {
    const a = args[i];
    if (a === option) return args[i + 1];
    if (!attached) return undefined;
    if (option.startsWith('--')) return a.startsWith(`${option}=`) ? a.slice(option.length + 1) : undefined;
    return a.startsWith(option) && a.length > option.length && !a.startsWith('--') ? a.slice(option.length) : undefined;
}

const SINGLE_DASH_CLIENTS = new Set(['duckdb', 'sqlite3', 'sqlite']);

/** Each value `client` takes for one of `options`, in any spelling: the argument it is in, and how many characters precede it there. */
function optionValuesAt(client: string, args: string[], options: string[]): Array<{ at: number; skip: number }> {
    const attaches = !SINGLE_DASH_CLIENTS.has(client);
    return args.flatMap((a, i) => options.flatMap(o => {
        if (a === o) return [{ at: i + 1, skip: 0 }];
        if (!attaches) return [];
        if (o.startsWith('--')) {
            const [name] = a.split('=', 1);
            if (name !== o && !(client === 'psql' && name.startsWith('--') && psqlLongName(name.slice(2)) === o.slice(2))) return [];
            return [a === name ? { at: i + 1, skip: 0 } : { at: i, skip: name.length + 1 }];
        }
        // The first letter of a cluster that takes a value takes the rest of the word, or the next one.
        const letter = clusterValueOption(client, a) === o[1] ? a.indexOf(o[1], 1) : -1;
        return letter < 0 ? [] : [letter + 1 < a.length ? { at: i, skip: letter + 1 } : { at: i + 1, skip: 0 }];
    })).filter(v => v.at < args.length);
}

// sqlite3 options that take a value, single- or double-dashed.
const SQLITE_VALUE_OPTIONS = new Set(['init', 'cmd', 'separator', 'newline', 'nullvalue', 'mmap', 'heap', 'maxsize', 'vfs', 'escape', 'nonce']);
const SQLITE_TWO_VALUE_OPTIONS = new Set(['lookaside', 'pagecache']);
const SQLITE_FLAGS = new Set(['append', 'ascii', 'bail', 'batch', 'box', 'column', 'csv', 'deserialize', 'echo', 'header', 'noheader', 'help', 'html', 'interactive', 'json', 'line', 'list', 'markdown', 'memtrace', 'nofollow', 'pcachetrace', 'quote', 'readonly', 'safe', 'stats', 'table', 'tabs', 'unsafe-testing', 'utf8', 'version', 'zip']);

/**
 * How many operands (FILENAME, SQL) a sqlite3 command line gives, past its options and their values; 0 when an
 * option is not one listed here, since its arity is unknown and stdin must then be assumed read.
 */
function sqlitePositionals(args: string[]): number {
    let n = 0;
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === '--') return n + args.length - i - 1;
        const option = a.replace(/^--?/, '');
        if (!a.startsWith('-')) n++;
        else if (SQLITE_VALUE_OPTIONS.has(option)) i++;
        else if (SQLITE_TWO_VALUE_OPTIONS.has(option)) i += 2;
        else if (!SQLITE_FLAGS.has(option)) return 0;
    }
    return n;
}

/** An argument, plus the value glued to it when it is an option (`-cSQL`, `--command=SQL`), where SQL would read `--…` as a comment. */
function withOptionValue(a: string): string[] {
    if (/^-[A-Za-z0-9?]./.test(a) && !a.startsWith('--')) {
        // The value may follow other flag letters clustered before its option (`psql -XAtqcSQL`): the first letter that
        // takes SQL (psql -c, mysql -e, snow -q) consumes the rest of the word.
        const out = [a, a.slice(2)];
        const run = a.slice(1).match(/^[A-Za-z0-9?]+/)![0];
        for (const letter of 'ceq') {
            const at = run.indexOf(letter);
            if (at > 0) out.push(a.slice(at + 2));
        }
        return out;
    }
    if (a.startsWith('--') && a.includes('=')) return [a, a.slice(a.indexOf('=') + 1)];
    return [a];
}

/**
 * `text` with its statements where the client or server puts them, when the scanner would read them elsewhere; null when
 * it reads the same ones. It is scanned beside the text as written, never in place of it.
 */
function sqlAsRun(client: string, text: string): string | null {
    // The connector drops a block comment, which joins the words around it, and Snowflake runs both sides of `->>`.
    if (client === 'snow' && /\S\/\*|->>/.test(text)) return snowStatementLines(text)[0];
    // MySQL starts a `--` comment only before a blank; anywhere else it is two minus signs, and the line goes on.
    if (client === 'mysql' && /--[^\s\x00-\x1f]/.test(text)) return text.replace(/-(?=-[^\s\x00-\x1f])/g, '- ');
    return null;
}

/**
 * Every SQL text a SQL client step could run: its arguments (with a glued
 * `-qSQL` or `--query=SQL` value unglued), heredoc and here-string input,
 * `-f` and `<` files, files the SQL itself includes, and snow `-D` template
 * values rendered in. When the SQL arrives from a file or stdin, the text the
 * rest of the command writes (heredocs, echo/printf/tee, `cat`ed files) is
 * included too, since that is where such a file usually comes from.
 */
export function sqlInputOf(cmd: ResolvedCommand): SqlInput {
    const client = cmd.name === 'snow' ? 'snow' : cmd.name;
    const args = client === 'snow' ? cmd.args.slice(1) : cmd.args;
    const fileOptions = SQL_FILE_OPTIONS[client] ?? [];
    const preludeOptions = SQL_PRELUDE_OPTIONS[client] ?? [];
    const preludes: string[] = [];
    const textOptions = SQL_TEXT_OPTIONS[client] ?? [];
    const texts: string[] = [...(cmd.stdinTexts ?? [])];
    // A file option's value names a file (read below), not SQL.
    const fileValue = (i: number) => fileOptions.includes(cmd.args[i - 1] ?? '') || fileOptions.some(o => cmd.args[i].startsWith(o) && cmd.args[i] !== o);
    let expanded: string[] | null = [];
    const argCounts = new Map<string, number>();
    const asArgument = (t: string) => argCounts.set(t, (argCounts.get(t) ?? 0) + 1);
    for (const view of cmd.expandAs === undefined ? [cmd] : cmd.expandAs ?? []) {
        const stdin = expandWords(view.stdinExpanded ?? [], view);
        const words = expandWords(argumentWords(view).filter((_, i) => !fileValue(i)), view);
        if (stdin === null || words === null) {
            expanded = null;
            break;
        }
        expanded.push(...stdin, ...words);
        for (const w of words) for (const t of withOptionValue(w)) asArgument(t);
    }
    if (cmd.expandAs === null) expanded = null;
    let traceOver = expanded === null;
    for (const e of expanded ?? []) texts.push(...withOptionValue(e));
    const files: string[] = [...(cmd.stdinFiles ?? [])];
    let sqlInArgs = false;
    // Expanded argument text is not stdin: only a heredoc, here-string or `<` file is.
    let readsStdin = Boolean(cmd.stdinTexts?.length) || files.length > 0;

    // duckdb and sqlite3 spell long options with one dash (`-csv`) and never glue a value on, so only an exact word counts.
    const attaches = !SINGLE_DASH_CLIENTS.has(client);
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        for (const t of withOptionValue(a)) {
            texts.push(t);
            asArgument(t);
        }
        for (const o of fileOptions) {
            const v = optionValueAt(args, i, o, attaches);
            if (v !== undefined) files.push(v);
            // `-Xf FILE`: a single-letter file option clustered after flags takes the rest of the word, or the next one.
            const at = /^-[a-z]$/i.test(o) && !a.startsWith(o) && clusterValueOption(client, a) === o[1] ? a.indexOf(o[1], 1) : -1;
            if (at > 0) {
                const value = a.slice(at + 1) || args[i + 1];
                if (value !== undefined) files.push(value);
            }
        }
        for (const o of preludeOptions) {
            const v = optionValueAt(args, i, o, attaches);
            if (v !== undefined) preludes.push(v);
        }
        for (const o of textOptions) {
            if (optionValueAt(args, i, o, attaches) !== undefined) sqlInArgs = true;
            // `-XcSQL`: a single-letter text option clustered after flags still takes the SQL.
            if (/^-[a-z]$/i.test(o) && clusterValueOption(client, a) === o[1]) sqlInArgs = true;
        }
    }
    // An include path is followed only as written: under NONE it is the file snow opens; under any other mode a template in
    // it, or where a statement starts, decides which file or command snow runs, and that is refused rather than guessed.
    const templating = client === 'snow' ? snowTemplating(cmd) : [];
    const snowNone = client === 'snow' && !templating.some(t => t === 'JINJA' || t === 'ALL')
        && (({ legacy, standard }) => !legacy && !standard)(snowTemplateSyntaxes(cmd));
    let templatedInclude: string | null = null;
    const follow = (text: string, includingFile: string | null) => {
        if (client === 'snow' && !snowNone) {
            const start = [text, ...snowStatementLines(text)].flatMap(form => form.split('\n'))
                .map(line => line.trim().split(/\s+/)[0]).find(word => SNOW_TEMPLATE_MARK.test(word));
            if (start !== undefined) templatedInclude ??= start;
        }
        for (const path of sqlIncludes(text, includingFile, client === 'snow')) {
            if (client === 'snow' && !snowNone && SNOW_TEMPLATE_MARK.test(path)) templatedInclude ??= path;
            else pending.push(path);
        }
    };
    if (client === 'snow' && snowReadsStdin(args)) readsStdin = true;
    if (client === 'psql' || client === 'mysql' || client === 'snow' || (client === 'duckdb' && sqlInArgs)) {
        if (!sqlInArgs && files.length === 0) readsStdin = true;
    } else if (!((client === 'sqlite3' || client === 'sqlite') && sqlitePositionals(args) >= 2)) {
        // sqlite3 [OPTIONS] [FILENAME [SQL]]: given SQL as an operand it runs that and never reads stdin.
        readsStdin = true;
    }
    // `/dev/stdin` names the client's own stdin; stat-ing it in the guard would find the guard's.
    const namesStdin = (f: string) => {
        const paths = f === '-' ? null : sqlPathCandidates(f, cmd);
        return !!paths?.length && paths.every(p => STDIN_PATH.test(fdLinkTarget(p)));
    };
    const fileReadsStdin = files.some(f => f === '-' || namesStdin(f));
    if (fileReadsStdin) readsStdin = true;
    // A cat in a directory the line leaves open is listed once for each it may run in; one of those files is enough.
    const catFiles: string[] = [];
    const isThere = (f: string) => !!sqlPathCandidates(f, cmd)?.some(path => existsSync(path));
    const catReads = (f: string) => catFiles.includes(f) && catFiles.some(o => basename(o) === basename(f) && isThere(o));
    // Other files beside the one naming stdin don't stop the client reading it.
    if (readsStdin && (fileReadsStdin || !files.length) && !(cmd.stdinTexts?.length)) {
        const piped = flattenInput(cmd.pipedInput ?? (cmd.pos === undefined ? undefined : cmd.script?.pipedInto.get(cmd.pos)), cmd.script);
        if (piped.over || !spendTrace(cmd.script, textSize(piped.texts) + piped.catFiles.length)) traceOver = true;
        else {
            texts.push(...piped.texts);
            files.push(...piped.catFiles);
            catFiles.push(...piped.catFiles);
        }
    }

    // A file behind `--file` cut short is read as well as what its stdin may hold.
    if (client === 'psql') files.push(...optionValuesAt(client, args, ['--file']).map(v => args[v.at].slice(v.skip)).filter(f => f !== '-' && !files.includes(f)));

    // Read each file, plus any text the command writes to it first; follow
    // includes found in what is read, up to a fixed number of files.
    let unreadable: string | null = traceOver ? 'its piped input' : null;
    const commandFiles = new Set(files);
    const pending = [...preludes, ...files];
    for (const t of [...texts]) follow(t, null);
    const seen = new Set<string>();
    while (pending.length && seen.size < SQL_FILES_MAX) {
        const f = pending.shift()!;
        if (seen.has(f)) continue;
        seen.add(f);
        if (f === '/dev/null' || (commandFiles.has(f) && namesStdin(f))) continue;
        const candidates = sqlPathCandidates(f, cmd);
        if (candidates === null) unreadable ??= `${f}, ${SQL_PATH_UNPROVEN}`;
        const writes = writesTo(f, cmd);
        if (writes === null) {
            unreadable ??= f;
            continue;
        }
        // A file that isn't there may be generated on the line by a writer the guard doesn't model (cp, curl, a script).
        // A written-out path keeps running on every client but snow and psql, where `-` is psql's own stdin.
        const named = /[$`]/.test(f) || (commandFiles.has(f) && cmd.name === 'snow') || (cmd.name === 'psql' && f !== '-' && !catReads(f));
        if (candidates && !writes.length && named && !isThere(f)) {
            unreadable ??= `${f}, ${SQL_PATH_MISSING}`;
        }
        // The text in the file now says nothing about what will run once a program the guard doesn't follow has written it.
        if ((cmd.name === 'snow' || cmd.name === 'psql') && replacedBefore(f, cmd)) unreadable ??= `${f}, ${SQL_PATH_REPLACED}`;
        for (const written of writes.map(w => flattenInput(w, cmd.script))) {
            if (written.over || !spendTrace(cmd.script, textSize(written.texts) + written.catFiles.length)) {
                unreadable ??= f;
                break;
            }
            for (const t of written.texts) {
                texts.push(t);
                follow(t, null);
            }
            pending.push(...written.catFiles);
        }
        for (const { path, content } of readSqlFiles(f, cmd)) {
            if (content === 'too-large') {
                unreadable ??= f;
                continue;
            }
            if (content === 'not-a-file') {
                unreadable ??= `${f}, ${SQL_PATH_NOT_FILE}`;
                continue;
            }
            if (!spendTrace(cmd.script, content.length)) {
                unreadable ??= f;
                continue;
            }
            texts.push(content);
            follow(content, path);
        }
    }
    const movedDir = cmd.name === 'psql' ? texts.some(t => PSQL_CD.test(t))
        : (client === 'sqlite3' || client === 'sqlite' || client === 'duckdb') ? texts.some(t => SQLITE_CD.test(t))
        : false;
    if (movedDir && texts.some(t => sqlIncludes(t, null).some(f => !f.startsWith('/')))) {
        // The client ran `\cd`/`.cd`, so a relative include resolves from a directory the guard can't know.
        unreadable ??= 'a relative include after the client changed its own directory';
    }
    const unclearInclude = client === 'snow' ? texts.map(t => snowIncludes(t).unclear).find(u => u !== null) : undefined;
    if (unclearInclude) unreadable ??= `${unclearInclude}, an include path the guard can't read as snow does`;
    if (pending.length) unreadable ??= pending[0];
    texts.push(...texts.map(t => sqlAsRun(client, t)).filter(t => t !== null));
    return { texts, unreadable, argCounts, templatedInclude };
}
const sqlInputs = new WeakMap<ResolvedCommand, SqlInput>();

/** sqlInputOf, once per step: a second read would spend the line's trace budget again. */
function sqlInputFor(cmd: ResolvedCommand): SqlInput {
    let input = sqlInputs.get(cmd);
    if (!input) sqlInputs.set(cmd, (input = sqlInputOf(cmd)));
    return input;
}

/**
 * A program a SQL client's input makes it run.
 * - mode 'check': `shells` holds the exact command line(s) it hands to a shell; each is judged as a command typed
 *   at the top level, from `server` false, so a tier-1 command there blocks and a gated one gates.
 * - mode 'block': what it runs is not fully on the line (a client :variable, piped query output, an editor, a loaded
 *   extension, a server-side program, a quoted form the client rebuilds itself). The guard can't read it, so the step
 *   blocks and approval can't clear it — the same rule as a shell taking its command from a variable.
 * `server`: the program runs on the database server, on its own host.
 */
interface ClientProgram { via: string; mode: 'check' | 'block'; shells: string[]; server?: boolean }

const checkProg = (via: string, shell: string): ClientProgram => ({ via, mode: 'check', shells: [shell] });
const blockProg = (via: string, server = false): ClientProgram => ({ via, mode: 'block', shells: [], server });

/** A SQL client step's programs, and whether its input moves the client's own directory before running them. */
interface ClientRuns { programs: ClientProgram[]; movesDir: boolean; relativeInclude: boolean }

// psql `\cd` and sqlite `.cd` move the client's own directory, which every later shell escape starts from.
const PSQL_CD = /\\cd(?=[\s\\]|$)/;
const SQLITE_CD = /^[ \t]*\.cd\b/m;

// A psql backslash command's name runs to whitespace or the next backslash (psqlscanslash.l). Plain file writes
// (`\o FILE`, `\copy … TO 'FILE'`) are not here: the guard does not gate a shell `>` either.
const PSQL_PROGRAM_COMMAND = /\\(!|o|out|g|gx|w|write|setenv|e|edit|ef|ev)(?=[\s\\]|$)/g;
const PSQL_PIPING_COMMANDS = new Set(['o', 'out', 'g', 'gx', 'w', 'write']);
const PSQL_BACKSLASH_COMMAND = /\\[^\s\\]/;
// psql substitutes a :variable, :'variable' or :"variable" in a backslash command's arguments and in backquotes.
const PSQL_VARIABLE = /:['"]?[\w\u0080-\uffff]/;
// mysql dispatches on the one character after a backslash, and its shell escape runs what follows the first space.
const MYSQL_SHELL_ESCAPE = /\\![^\n]*/g;
// mysql reads a long-form client command (`system`) at a statement start, so after a newline or `;`; `\P`/`\e` anywhere.
const MYSQL_SYSTEM = /(?:^|;)[ \t]*system\b[ \t]*([^\n]*)/gim;
const MYSQL_PROGRAM_COMMAND = /\\[Pe](?=\s|$)|(?:^|;)[ \t]*(?:pager|edit)\b/im;
// sqlite3 (and the duckdb shell built from it) takes a dot-command's name by prefix: `.sh` is `.shell`. Its
// `.output`/`.once` strip quotes and skip options before a `|` (shell.c.in, dotCmdOutput), so any `|` is a pipe.
const SQLITE_DOT_COMMAND = /^[ \t]*\.([A-Za-z_]+)([^\n]*)$/gm;
const SQLITE_EDIT_FUNCTION = /\bedit\s*\(/i;
const SQL_GAP = String.raw`(?:\s|/\*[\s\S]*?\*/|--[^\n]*\n)+`;
// COPY … PROGRAM followed by the program as a plain single-quoted literal; group 1 absent for any other spelling
// (an E'…' or dollar-quoted string, a concatenation, a bare word), which the guard then can't read.
const COPY_PROGRAM = new RegExp(String.raw`\b(?:TO|FROM)${SQL_GAP}PROGRAM\b(${SQL_GAP}'((?:[^']|'')*)')?`, 'gi');

const isPrefixOf = (name: string, full: string) => name.length > 0 && full.startsWith(name);

function sqliteDotPrograms(text: string, argument: boolean): ClientProgram[] {
    const out: ClientProgram[] = [];
    // An argument that is a dot-command is one command over the whole argument: sqlite splits its words on any
    // whitespace, newlines included (shell.c.in, parseDotCmdArgs). Input it reads line by line.
    const whole = argument ? /^\s*\.([A-Za-z_]+)([\s\S]*)$/.exec(text) : null;
    for (const m of whole ? [whole] : text.matchAll(SQLITE_DOT_COMMAND)) {
        const [name, rest] = [m[1], m[2].replace(/\s+/g, ' ')];
        const via = `.${name}`;
        if (name.startsWith('s') && (isPrefixOf(name, 'shell') || isPrefixOf(name, 'system'))) {
            // sqlite joins the dot-command's own tokens into the shell string, resolving quotes and backslashes itself
            // (shell.c.in, parseDotCmdArgs); only an unquoted argument reaches the shell as written.
            out.push(/['"\\]/.test(rest) || !rest.trim() ? blockProg(via) : checkProg(via, rest.trim()));
        } else if (((isPrefixOf(name, 'output') || isPrefixOf(name, 'once')) && rest.includes('|'))
            || name === 'excel' || name === 'www' || isPrefixOf(name, 'load')
            || ((isPrefixOf(name, 'import') || (name.length >= 3 && isPrefixOf(name, 'read'))) && rest.includes('|'))) {
            out.push(blockProg(via));
        }
    }
    if (SQLITE_EDIT_FUNCTION.test(text)) out.push(blockProg('edit()'));
    return out;
}

function psqlPrograms(text: string, argument: boolean): ClientProgram[] {
    const out: ClientProgram[] = [];
    // A -c value that doesn't start with a backslash goes to the server unread (startup.c, ACT_SINGLE_QUERY).
    if (argument && !text.startsWith('\\')) return out;
    // psql runs a -c value that starts with a backslash as one backslash command reading the whole value
    // (startup.c, ACT_SINGLE_SLASH); files and stdin it reads line by line.
    for (const unit of psqlSlashUnits(text, argument)) {
        for (const m of unit.matchAll(PSQL_PROGRAM_COMMAND)) {
            const name = m[1];
            const rest = unit.slice((m.index ?? 0) + m[0].length);
            if (name === '!') out.push(rest.trim() ? checkProg('\\!', rest.trim()) : blockProg('\\!'));
            else if (!PSQL_PIPING_COMMANDS.has(name)) out.push(blockProg(`\\${name}`));
            else if (rest.includes('|') || PSQL_VARIABLE.test(rest)) out.push(blockProg(`\\${name} |`));
        }
        // A backslash command's arguments run what backquotes enclose (psqlscanslash.l, xslashbackquote).
        const slash = unit.search(PSQL_BACKSLASH_COMMAND);
        if (slash < 0) continue;
        const spans = unit.slice(slash).split('`');
        // psql substitutes :variables inside backquotes, so a span naming one runs a value the line doesn't show.
        for (let i = 1; i < spans.length; i += 2) {
            out.push(i === spans.length - 1 || PSQL_VARIABLE.test(spans[i]) ? blockProg('backquote') : checkProg('backquote', spans[i]));
        }
    }
    return out;
}

function mysqlPrograms(text: string, args: string[]): ClientProgram[] {
    const out: ClientProgram[] = [];
    for (const m of text.matchAll(MYSQL_SHELL_ESCAPE)) {
        const space = m[0].search(/[ \t]/);
        const shell = space < 0 ? '' : m[0].slice(space).trim();
        out.push(shell ? checkProg('\\!', shell) : blockProg('\\!'));
    }
    for (const m of text.matchAll(MYSQL_SYSTEM)) out.push(m[1].trim() ? checkProg('system', m[1].trim()) : blockProg('system'));
    if (MYSQL_PROGRAM_COMMAND.test(text) || args.some(a => /^--pager(?:=|$)/.test(a))) out.push(blockProg('pager or editor'));
    return out;
}

// A bare :name psql substitutes and lexes again (psqlscan.l, variable_char); `::` is a cast, not a variable.
const PSQL_BARE_VAR = /(?<!:):([A-Za-z0-9_\u0080-\uffff]+)/g;

/**
 * The units psql reads backslash commands from: a -c value that starts with a backslash is one command over the whole
 * value (startup.c, ACT_SINGLE_SLASH), another -c value goes to the server unread, and files and stdin go line by line.
 * Lines are scanned whole, literals and comments included: a guard that mis-lexes psql's quoting would hide a real
 * command, so a backslash command spelled inside a SQL string blocks as well.
 */
function psqlSlashUnits(text: string, argument: boolean): string[] {
    return argument ? (text.startsWith('\\') ? [text] : []) : text.split('\n');
}

// Variables psql fills from the server or the connection, whose text the line doesn't show.
const PSQL_SERVER_VARIABLES = new Set(['LAST_ERROR_MESSAGE', 'LAST_ERROR_SQLSTATE', 'SQLSTATE', 'SERVER_VERSION_NAME', 'DBNAME', 'USER', 'HOST', 'PORT', 'ENCODING']);
const PSQL_VALUE_REF = /:['"]?([A-Za-z0-9_\u0080-\uffff]+)/g;
// psql's short options that take no value (startup.c getopt string) may precede -v in one cluster.
const PSQL_SET_CLUSTER = /^-[aAbeEHlnqsSwWxXz?01]*v([\s\S]*)$/;

/** Every `name=value` psql's arguments set: -v, --set, --variable and their unambiguous long prefixes. */
function psqlArgAssignments(args: string[]): string[] {
    const out: string[] = [];
    args.forEach((a, i) => {
        const long = /^--([a-z-]+)(=([\s\S]*))?$/.exec(a);
        if (long) {
            const name = long[1];
            if (name.length >= 2 && ('set'.startsWith(name) || 'variable'.startsWith(name))) out.push(long[2] ? long[3] : args[i + 1] ?? '');
            return;
        }
        const short = PSQL_SET_CLUSTER.exec(a);
        if (short) out.push(short[1] || (args[i + 1] ?? ''));
    });
    return out;
}

/**
 * Whether psql input could run a backslash command through a variable: a bare :name whose value can carry a
 * backslash, or whose value the line doesn't show (\gset, \getenv, \prompt, backquotes, server text), directly or
 * through another variable it names. A plain -c value goes to the server unsubstituted, so it doesn't count; file and
 * stdin text is scanned whole, so a :name inside a literal or a backslash command's arguments counts too.
 */
function psqlVariableProgram(input: SqlInput, args: string[]): boolean {
    const refs = new Set([...input.texts].filter(t => readsAsInput(input, t)).flatMap(t => [...t.matchAll(PSQL_BARE_VAR)].map(m => m[1])));
    if (!refs.size) return false;
    const values = new Map<string, string[]>();
    const unknown = new Set<string>(PSQL_SERVER_VARIABLES);
    const prefixes: string[] = [];
    const define = (name: string, value: string) => values.set(name, [...(values.get(name) ?? []), value]);
    for (const value of psqlArgAssignments(args)) {
        const eq = value.indexOf('=');
        if (eq > 0) define(value.slice(0, eq), value.slice(eq + 1));
    }
    for (const unit of input.texts.flatMap(t => readingsOf(input, t).flatMap(argument => psqlSlashUnits(t, argument)))) {
        for (const m of unit.matchAll(/\\set[ \t]+(['"]?)([^\s'"\\]+)\1([^\n]*)/g)) define(m[2], m[3]);
        // psql substitutes variables and runs backquotes in the prefix (psqlscanslash.l), so only a plain word is known.
        for (const m of unit.matchAll(/\\gset(?:[ \t]+([^\s\\]+))?/g)) prefixes.push(/^(['"]?)([A-Za-z0-9_\u0080-\uffff]*)\1$/.exec(m[1] ?? '')?.[2] ?? '');
        for (const m of unit.matchAll(/\\getenv[ \t]+(['"]?)([^\s'"\\]+)/g)) unknown.add(m[2]);
        for (const m of unit.matchAll(/\\prompt\b([^\n]*)/g)) for (const w of m[1].match(/[^\s'"\\]+/g) ?? []) unknown.add(w);
    }
    const carries = new Set<string>();
    const carriesBackslash = (name: string) => unknown.has(name) || carries.has(name) || prefixes.some(p => name.startsWith(p));
    for (let grew = true; grew;) {
        grew = false;
        for (const [name, vs] of values) {
            if (carries.has(name)) continue;
            if (vs.some(v => /[\\`]/.test(v) || [...v.matchAll(PSQL_VALUE_REF)].some(r => carriesBackslash(r[1])))) {
                carries.add(name);
                grew = true;
            }
        }
    }
    return [...refs].some(carriesBackslash);
}

/** How the client reads `text`: as its own argument, as file or stdin input, or both when it arrived both ways. */
function readingsOf(input: SqlInput, text: string): boolean[] {
    const asArgument = input.argCounts?.get(text) ?? 0;
    if (asArgument === 0) return [false];
    return input.texts.filter(t => t === text).length > asArgument ? [true, false] : [true];
}

const readsAsInput = (input: SqlInput, text: string) => readingsOf(input, text).includes(false);

const clientRuns = new WeakMap<ResolvedCommand, ClientRuns>();

/** Every program a SQL client step runs from what it reads: shell escapes, pipes, editors and COPY … PROGRAM. */
function clientRunsOf(cmd: ResolvedCommand): ClientRuns {
    const cached = clientRuns.get(cmd);
    if (cached) return cached;
    const runs: ClientRuns = { programs: [], movesDir: false, relativeInclude: false };
    if (SQL_CLIS[cmd.name]) {
        const input = sqlInputFor(cmd);
        if (cmd.name === 'psql' && psqlVariableProgram(input, cmd.args)) {
            runs.programs.push(blockProg(':variable'));
        }
        for (const text of new Set(input.texts)) {
            for (const argument of readingsOf(input, text)) {
                if (cmd.name === 'psql') runs.programs.push(...psqlPrograms(text, argument));
                else if (cmd.name === 'mysql') runs.programs.push(...mysqlPrograms(text, cmd.args));
                else runs.programs.push(...sqliteDotPrograms(text, argument));
            }
            if ((cmd.name === 'psql' && PSQL_CD.test(text)) || (cmd.name !== 'psql' && cmd.name !== 'mysql' && SQLITE_CD.test(text))) runs.movesDir = true;
            if (/\bCOPY\b/i.test(text)) {
                for (const m of text.matchAll(COPY_PROGRAM)) {
                    // psql's \copy runs its program on this host; plain COPY runs it on the server.
                    const lineStart = text.lastIndexOf('\n', m.index ?? 0) + 1;
                    const client = copyIsClientSide(text.slice(lineStart, m.index));
                    const via = client ? '\\copy … PROGRAM' : 'COPY … PROGRAM';
                    // A server-side program runs on another host; a non-plain literal (E'…', dollar-quoted) is a form
                    // the guard can't read. Either way it can't be checked, so it blocks.
                    if (!client || m[1] === undefined) runs.programs.push(blockProg(via, !client));
                    else runs.programs.push(checkProg(via, m[2].replace(/''/g, "'")));
                }
            }
        }
    }
    if (SQL_CLIS[cmd.name]) runs.relativeInclude = sqlInputFor(cmd).texts.some(t => sqlIncludes(t, null, cmd.name === 'snow').some(f => !f.startsWith('/')));
    clientRuns.set(cmd, runs);
    return runs;
}

/**
 * Whether a `TO/FROM PROGRAM` belongs to psql's `\copy`, which runs it on this host: its line starts with `\copy`
 * and names COPY nowhere else before it. Any other shape is read as a server-side COPY, which blocks.
 */
function copyIsClientSide(before: string): boolean {
    return /^\s*\\copy\b/i.test(before) && (before.match(/copy/gi)?.length ?? 0) === 1;
}

const CLIENT_SHELL_DEPTH_MAX = 4;
let clientShellDepth = 0;
// One top-level evaluation judges the same nested line many times (each tier visits each step); this keeps the cost
// linear in the distinct lines rather than exponential in the nesting depth.
let clientShellVerdicts: Map<string, GateEvaluation> | null = null;

/**
 * The verdict for a shell command line a SQL client runs from `dir`: exactly the verdict that command would get typed
 * at the top level, so it carries every tier the top-level pass does (hard blocks, the conflict-staging block, rm,
 * and the gated tier) with no parallel copy of them here. Too-deep nesting can't be read, so it blocks.
 */
function clientShellVerdict(text: string, dir: string | undefined): GateEvaluation {
    if (clientShellDepth >= CLIENT_SHELL_DEPTH_MAX) {
        return { action: 'block', reason: 'It nests SQL clients running shell commands too deeply for the guard to read. Run the command directly.' };
    }
    const key = `${clientShellDepth}\0${dir ?? ''}\0${text}`;
    const cached = clientShellVerdicts?.get(key);
    if (cached) return cached;
    clientShellDepth++;
    try {
        const at = dir === undefined ? {} : { cwd: dir };
        // The gated tier returns before the rm tier, and the caller's approval replay can't reach this nested line,
        // so read the block tiers on their own first: a later blocked rm must not hide behind an earlier gate.
        const blocked = evaluateBashCommand(text, { ...at, skipGate: true });
        const verdict = blocked.action === 'block' ? blocked : evaluateBashCommand(text, at);
        clientShellVerdicts?.set(key, verdict);
        return verdict;
    } finally {
        clientShellDepth--;
    }
}

/**
 * Every directory a SQL client's shell escape may start from, or null when the line doesn't prove it (the escape then
 * blocks). A server-side program, or a client that moved its own directory with `\cd`/`.cd`, has no knowable
 * directory and is handled before this.
 */
function shellDirectories(cmd: ResolvedCommand): string[] | null {
    // A step find, xargs or git builds has no place on the parsed line, and `-execdir`/`submodule foreach` run it
    // elsewhere again; a step inside $(…) may follow a cd in the same substitution, which the line's cds don't place.
    if (!cmd.script || cmd.chdir === EACH_MATCH_DIR || cmd.chdir === EACH_SUBMODULE_DIR) return null;
    if (cmd.pos === undefined && cmd.script.cds.some(step => step.pos < 0)) return null;
    return sqlPathCandidates('.', cmd);
}

/**
 * The strongest verdict a SQL client step earns for the programs it runs: a block reason (which survives the approval
 * replay, since it is returned from the hard-block tier), or else a gate reason, or null. One evaluator judges each
 * readable shell command; an unreadable program blocks.
 */
// A nested program's gate can't say which of a client's programs needs it, so it takes the production gate.
const CLIENT_PROGRAM_GATE = 'runs a client program that needs approval';

function clientProgramVerdict(cmd: ResolvedCommand): { block?: string; gate?: string } {
    let gate: string | undefined;
    const runs = clientRunsOf(cmd);
    if (runs.movesDir && runs.relativeInclude) {
        return { block: `${cmd.name} reads a file by a relative path after the client changed its own directory (\cd/.cd), so the guard can't tell what that file runs. Run the command from a shell instead.` };
    }
    for (const program of runs.programs) {
        if (program.mode === 'block') {
            if (program.server) return { block: `${cmd.name}: ${program.via} runs a shell command on the database server, which the guard can't read. Run it from a shell instead.` };
            return { block: `${cmd.name}: ${program.via} runs a program the guard can't read (its command comes from a variable, piped input, an editor, or a form the client rebuilds). Run the command from a shell instead.` };
        }
        // A client that moved its own directory leaves the escape's directory unknowable, so a relative path in it
        // can't be located: the program is unreadable and blocks.
        if (runs.movesDir) return { block: `${cmd.name} ${program.via} runs after the client changed its own directory (\cd/.cd), so the guard can't tell where it runs. Run the command from a shell instead.` };
        const dirs = shellDirectories(cmd);
        if (dirs === null) return { block: `${cmd.name} ${program.via} runs after a directory change the guard can't resolve, so it can't tell where the command runs. Run the command from a shell instead.` };
        for (const shell of program.shells) {
            for (const dir of dirs) {
                const v = clientShellVerdict(shell, dir);
                if (v.action === 'block') return { block: `${cmd.name} ${program.via} runs a blocked command. ${v.reason}` };
                if (v.action === 'gate') gate ??= `${cmd.name} ${program.via} ${CLIENT_PROGRAM_GATE}. ${v.reason}`;
            }
        }
    }
    return gate === undefined ? {} : { gate };
}

/** Why a SQL client step is blocked for a program it runs that the guard can't read, or that is blocked on its own. */
function clientProgramBlock(cmd: ResolvedCommand): string | null {
    return clientProgramVerdict(cmd).block ?? null;
}

/** Why a SQL client step needs approval for a program it runs, or null. */
function clientProgramGate(cmd: ResolvedCommand): string | null {
    const v = clientProgramVerdict(cmd);
    return v.block ?? v.gate ?? null;
}

const SQL_PATH_CANDIDATES_MAX = 8;
// Past this many directory changes or file writes before a reader, a path is treated as unprovable: matching every
// write against every cd is quadratic, and no real command comes near it.
const SQL_PATH_STEPS_MAX = 64;
const PIPE_NESTING_MAX = 64;

/**
 * The text of every file a SQL client step could open for `file`: one per
 * directory it could run in. Missing files and directories are skipped (a
 * missing one is usually written earlier in the same command, whose text
 * sqlInputOf scans), and so is a path the command line does not prove. A
 * device, pipe or socket hands the client text the guard can't read first.
 */
function readSqlFiles(file: string, cmd: ResolvedCommand): Array<{ path: string; content: string | 'too-large' | 'not-a-file' }> {
    if (!file || file === '-') return [];
    const out: Array<{ path: string; content: string | 'too-large' | 'not-a-file' }> = [];
    for (const path of sqlPathCandidates(file, cmd) ?? []) {
        if (path === '/dev/null') continue;
        if (FD_PATH.test(fdLinkTarget(path))) {
            out.push({ path, content: 'not-a-file' });
            continue;
        }
        try {
            const st = statSync(path);
            if (st.isDirectory()) continue;
            if (!st.isFile()) {
                out.push({ path, content: 'not-a-file' });
                continue;
            }
            out.push({ path, content: st.size > SQL_FILE_MAX_BYTES ? 'too-large' : readFileSync(path, 'utf-8') });
        } catch {
            continue;
        }
    }
    return out;
}
/**
 * Every absolute path `file` can name when the step runs, or null when the
 * command line does not prove it (a variable without a provable value, a glob,
 * or a cd whose target or effect cannot be known). A top-level cd narrows the
 * directory only when the step follows it in an unbroken && chain, where its
 * success is implied; otherwise the step may run in either directory.
 */
function provableWord(text: string, cmd: ResolvedCommand, pos: number): string | null {
    if (!/[$`]/.test(text)) return /[*?[{]/.test(text) || text.startsWith('~') ? null : text;
    const script = cmd.script;
    if (!script || pos < 0) return null;
    const key = `${pos}\0${text}`;
    script.words ??= new Map();
    if (script.words.has(key)) return script.words.get(key)!;
    script.wordBudget ??= SQL_WORD_BUDGET;
    let value: string | null = null;
    if (script.wordBudget > 0) {
        script.wordBudget--;
        script.view ??= viewShell(script.command);
        const r = evalWord(text, script.view, pos);
        value = r.unresolved.length || /[$`*?[{]/.test(r.value) ? null : r.value;
    }
    script.words.set(key, value);
    return value;
}

/**
 * What the command line writes to the file `reader` names as `file`: a write
 * spelled the same way, or one whose possible absolute paths meet the
 * reader's (each resolved from its own command's directory and variables).
 */
/** Null when more writes to the file precede the reader than can be checked (appends all count). */
function writesTo(file: string, reader: ResolvedCommand): PipedInput[] | null {
    if (!file || file === '-') return [];
    let readerPaths: Set<string> | undefined;
    const out: PipedInput[] = [];
    const script = reader.script;
    const all = script?.writes ?? [];
    const before = (w: FileWrite) => w.writer.pos === undefined || reader.pos === undefined || w.writer.pos < reader.pos;
    if (all.length > SQL_PATH_STEPS_MAX && script) {
        if (!script.writesByTarget) {
            script.writesByTarget = new Map();
            for (const w of all) {
                const key = samePath(w.target);
                const list = script.writesByTarget.get(key);
                if (list) list.push(w);
                else script.writesByTarget.set(key, [w]);
            }
        }
        const prior = (script.writesByTarget.get(samePath(file)) ?? []).filter(before);
        return prior.length > SQL_PATH_STEPS_MAX ? null : prior.map(w => w.input);
    }
    for (const w of all) {
        if (!before(w)) continue;
        if (samePath(w.target) === samePath(file)) {
            out.push(w.input);
            continue;
        }
        readerPaths ??= new Set(sqlPathCandidates(file, reader) ?? []);
        if ((sqlPathCandidates(w.target, w.writer) ?? []).some(p => readerPaths!.has(p))) out.push(w.input);
    }
    return out;
}

/** Whether a program whose output the guard doesn't follow writes the file `reader` names as `file` before it runs. */
function replacedBefore(file: string, reader: ResolvedCommand): boolean {
    const all = reader.script?.replaced ?? [];
    const paths = all.length > SQL_PATH_STEPS_MAX ? null : sqlPathCandidates(file, reader);
    return all.some(w => {
        if (w.writer.pos !== undefined && reader.pos !== undefined && w.writer.pos >= reader.pos) return false;
        const targets = paths && sqlPathCandidates(w.target, w.writer);
        if (!paths || !targets) return samePath(w.target) === samePath(file);
        return targets.some(t => paths.some(p => p === t || (w.below !== undefined && p.startsWith(t.replace(/\/?$/, '/')) && p.endsWith(w.below))));
    });
}

// The same SQL is often read by every psql on a long line; its skeleton is computed once.
const metaSkeletons = new Map<string, string>();
function metaSkeleton(sql: string): string {
    let skeleton = metaSkeletons.get(sql);
    if (skeleton === undefined) {
        if (metaSkeletons.size > 64) metaSkeletons.clear();
        // A blanked comment or literal keeps its line breaks, so the skeleton's lines are the text's lines.
        const blanked = sqlSkeleton(sql, false, true).skeleton;
        const kept: string[] = [];
        for (let i = 0; i < blanked.length; i++) kept.push(sql[i] === '\n' ? '\n' : blanked[i]);
        metaSkeletons.set(sql, (skeleton = kept.join('')));
    }
    return skeleton;
}

const SQL_PATH_UNPROVEN = "a path the command line doesn't prove";
const SQL_PATH_MISSING = "a file that isn't there yet";
const SQL_PATH_REPLACED = 'a file another program on the line writes first';
const SQL_PATH_NOT_FILE = 'a device, pipe or socket, not a file';
const STDIN_PATH = /^\/(?:dev\/stdin|dev\/fd\/0|proc\/(?:self|thread-self)\/fd\/0)$/;
// A process's own file descriptors: the guard's differ from the client's, so their names alone decide.
const FD_PATH = /^\/(?:dev\/(?:stdin|stdout|stderr|fd\/\d+)|proc\/(?:self|thread-self|\d+)(?:\/task\/\d+)?\/fd\/\d+)$/;
const FD_LINK_HOPS = 16;

/** `path` normalized, following symlinks until one names a descriptor path, which is never followed further. */
function fdLinkTarget(path: string): string {
    let p = pathNormalize(path);
    for (let hop = 0; hop < FD_LINK_HOPS && !FD_PATH.test(p); hop++) {
        try {
            if (!lstatSync(p).isSymbolicLink()) break;
            p = pathNormalize(pathResolve(dirname(p), readlinkSync(p)));
        } catch {
            break;
        }
    }
    return p;
}

function sqlPathCandidates(file: string, cmd: ResolvedCommand): string[] | null {
    const script = cmd.script;
    if (!script || cmd.pos === undefined) return resolvePathCandidates(file, cmd);
    const key = `${cmd.pos}\0${cmd.chdir ?? ''}\0${file}`;
    script.paths ??= new Map();
    if (!script.paths.has(key)) script.paths.set(key, resolvePathCandidates(file, cmd));
    return script.paths.get(key)!;
}

function resolvePathCandidates(file: string, cmd: ResolvedCommand): string[] | null {
    const script = cmd.script;
    const provable = (text: string, pos: number) => provableWord(text, cmd, pos);
    const target = provable(file, cmd.pos ?? -1);
    if (target === null) return null;
    if (target.startsWith('/')) return [target];

    if ((script?.cds.length ?? 0) > SQL_PATH_STEPS_MAX) return null;
    let dirs = [script?.cwd ?? currentWorkingDir()];
    const here = cmd.pos === undefined ? undefined : script?.links.get(cmd.pos);
    for (const step of script?.cds ?? []) {
        if (step.pos < 0) continue;
        // A reader inside $(…) carries no position, so every cd is a possible prior one and none is implied.
        if (cmd.pos !== undefined && step.pos >= cmd.pos) continue;
        const next = step.target !== undefined ? provable(step.target, step.pos) : null;
        if (next === null) return null;
        const moved = dirs.map(d => (next.startsWith('/') ? next : join(d, next)));
        const link = script?.links.get(step.pos);
        const implied = !!link && !!here && link.chain === here.chain && link.index < here.index
            && here.operators.slice(link.index, here.index).every(op => op === '&&');
        dirs = implied ? moved : [...new Set([...dirs, ...moved])];
        if (dirs.length > SQL_PATH_CANDIDATES_MAX) return null;
    }
    if (cmd.chdir !== undefined) {
        const chdir = provable(cmd.chdir, cmd.pos ?? -1);
        if (chdir === null) return null;
        dirs = dirs.map(d => (chdir.startsWith('/') ? chdir : join(d, chdir)));
    }
    return dirs.map(d => join(d, target));
}

// Platform CLIs → destructive subcommand verbs
export const PLATFORM_DESTRUCTIVE: Record<string, Set<string>> = {
    render:  new Set(['delete', 'down', 'destroy']),
    railway: new Set(['delete', 'down', 'destroy', 'remove']),
    fly:     new Set(['delete', 'destroy']),
    flyctl:  new Set(['delete', 'destroy']),
    doctl:   new Set(['delete', 'destroy']),
};

// Render's command tree, from `render <command> --help` (v2.22). Each entry lists the flags that command takes
// besides the global -o/--output, --confirm and -h/--help, with whether each takes a value. A `read` needs no
// approval; a `menu` read can open an interactive menu or form that deploys or runs an editor, so it needs an
// explicit plain output; a `proof` change may run free on a resource listed as dev or lab. Every other command, flag,
// spelling or word is a production change.
type RenderFlags = Record<string, 'value' | 'switch'>;
type RenderEntry = { kind: 'read' | 'menu' | 'proof'; flags: RenderFlags };
const LOG_FLAGS: RenderFlags = {
    '--direction': 'value', '--end': 'value', '--host': 'value', '--instance': 'value', '--level': 'value', '--limit': 'value',
    '--method': 'value', '--path': 'value', '--resources': 'value', '--start': 'value', '--status-code': 'value', '--tail': 'switch',
    '--task-id': 'value', '--task-run-id': 'value', '--text': 'value', '--type': 'value',
};
const SERVICE_LIST_FLAGS: RenderFlags = { '--environment-ids': 'value', '--include-previews': 'switch' };
const DATASTORE_LIST_FLAGS: RenderFlags = { '--environment': 'value', '--project': 'value' };
const DATASTORE_GET_FLAGS: RenderFlags = { ...DATASTORE_LIST_FLAGS, '--include-sensitive-connection-info': 'switch' };
const LOCAL_WORKFLOW_FLAGS: RenderFlags = { '--local': 'switch', '--port': 'value' };
const read = (flags: RenderFlags = {}): RenderEntry => ({ kind: 'read', flags });
const menu = (flags: RenderFlags = {}): RenderEntry => ({ kind: 'menu', flags });
const proof = (flags: RenderFlags = {}): RenderEntry => ({ kind: 'proof', flags });
const RENDER_COMMANDS = new Map<string, RenderEntry>([
    ['logs', read(LOG_FLAGS)], ['whoami', read()], ['workspaces', read()], ['workspace', read()], ['workspace set', read()],
    ['help', read()], ['docs', read()], ['login', read()], ['logout', read()], ['skills', read()], ['skills list', read({ '--scope': 'value' })],
    ['projects', menu()], ['environments', menu()],
    ['services', menu(SERVICE_LIST_FLAGS)], ['services list', menu(SERVICE_LIST_FLAGS)], ['services instances', read()],
    ['deploys', menu()], ['deploys list', menu()], ['jobs', menu()], ['jobs list', menu()],
    ['postgres', menu()], ['postgres list', read(DATASTORE_LIST_FLAGS)], ['postgres get', read(DATASTORE_GET_FLAGS)],
    ['keyvalues', menu()], ['keyvalues list', read(DATASTORE_LIST_FLAGS)], ['keyvalues get', read(DATASTORE_GET_FLAGS)],
    ['workflows', menu()], ['workflows list', menu()], ['workflows tasks', menu()], ['workflows tasks list', menu(LOCAL_WORKFLOW_FLAGS)],
    ['workflows tasks runs', menu()], ['workflows tasks runs list', read({ ...LOCAL_WORKFLOW_FLAGS, '--task': 'value' })],
    ['workflows tasks runs show', read(LOCAL_WORKFLOW_FLAGS)], ['workflows versions', menu()], ['workflows versions list', menu()],
    ['blueprints', read()], ['blueprints validate', read({ '--workspace': 'value' })],
    ['services update', proof({ '--auto-deploy': 'switch' })],
    ['restart', proof()], ['deploys create', proof({ '--clear-cache': 'switch', '--commit': 'value', '--image': 'value', '--wait': 'switch' })],
    ['deploys cancel', proof()], ['jobs create', proof({ '--plan-id': 'value', '--start-command': 'value' })], ['jobs cancel', proof()],
    ['services delete', proof()], ['postgres delete', proof()], ['postgres suspend', proof()], ['postgres resume', proof()],
    ['keyvalues delete', proof()], ['keyvalues suspend', proof()], ['keyvalues resume', proof()],
]);
// Commands whose words after them are filters or local CLI state, never a subcommand.
const RENDER_OPEN_READS = new Set(['logs', 'whoami', 'workspaces', 'workspace', 'projects', 'environments', 'help', 'docs', 'login', 'logout', 'skills']);
const RENDER_ALIASES = new Map([['pg', 'postgres'], ['kv', 'keyvalues'], ['keyvalue', 'keyvalues'], ['service', 'services']]);
const RENDER_SHORT = new Map([['o', '--output'], ['r', '--resources'], ['e', '--environment-ids'], ['w', '--workspace']]);
const RENDER_GLOBAL: RenderFlags = { '--output': 'value', '--confirm': 'switch' };
const RENDER_PLAIN_OUTPUT = new Set(['json', 'yaml', 'text']);
const RENDER_EXPANDS = /[[\]*?{}$`~]/;
export const RENDER_RESOURCE_ID_RE = /^[a-z]{3}-[a-z0-9]{20}(?:-[a-z])?$/;
export const RENDER_CHANGE_REASON = 'Production change on Render';
const RENDER_DEV_HOLD = 'Held on dev Render resource';
const RENDER_READ_HOLD = 'Render read held';
const RENDER_DATASTORE_DELETE = /^(?:postgres|keyvalues) delete$/;
// `render services --help` shows its usage as `render services [subcommand]`: the CLI reads `list` as an argument to
// `services`, whose children include update and delete, so `services list` is not a leaf there.
const RENDER_NOT_LEAF = new Set(['services list']);

// Every command path of the Render CLI the agent image installs, as `scripts/render-cli-tree.sh` prints it run in that
// image. A word the CLI doesn't know there is not a command: it only errors, prints help, or (after `services`) is
// ignored, so a line naming one is refused with a pointer to the help instead of carded as a production change.
export const RENDER_CLI_VERSION = '2.28.0';
export const RENDER_CLI_TREE: ReadonlySet<string> = new Set([
    'blueprints', 'blueprints validate', 'completion', 'completion bash', 'completion fish', 'completion powershell',
    'completion zsh', 'deploys', 'deploys cancel', 'deploys create', 'deploys list', 'docs', 'ea', 'ea objects',
    'ea objects delete', 'ea objects get', 'ea objects list', 'ea objects put', 'ea sandboxes', 'ea sandboxes copy',
    'ea sandboxes create', 'ea sandboxes exec', 'ea sandboxes list', 'ea sandboxes snapshots',
    'ea sandboxes snapshots create', 'ea sandboxes snapshots delete', 'ea sandboxes snapshots get',
    'ea sandboxes snapshots list', 'ea sandboxes stop', 'ea sandbox-groups', 'ea sandbox-groups list',
    'environments', 'help', 'jobs', 'jobs cancel', 'jobs create', 'jobs list', 'keyvalues', 'keyvalues create',
    'keyvalues delete', 'keyvalues get', 'keyvalues list', 'keyvalues resume', 'keyvalues suspend',
    'keyvalues update', 'kv-cli', 'login', 'logout', 'logs', 'pgcli', 'postgres', 'postgres create',
    'postgres delete', 'postgres get', 'postgres list', 'postgres resume', 'postgres suspend', 'postgres update',
    'projects', 'psql', 'restart', 'services', 'services create', 'services delete', 'services instances',
    'services update', 'skills', 'skills install', 'skills list', 'skills remove', 'skills update', 'ssh', 'whoami',
    'workflows', 'workflows cancel', 'workflows create', 'workflows dev', 'workflows init', 'workflows list',
    'workflows start', 'workflows tasks', 'workflows tasks list', 'workflows tasks runs',
    'workflows tasks runs cancel', 'workflows tasks runs list', 'workflows tasks runs show',
    'workflows tasks runs start', 'workflows versions', 'workflows versions list', 'workflows versions release',
    'workspace', 'workspace current', 'workspaces', 'workspace set',
]);
const RENDER_KNOWN = new Set([...RENDER_CLI_TREE, ...RENDER_COMMANDS.keys()]);

/** Null once a shell expansion, `--` or a flag outside the table comes first: what follows can't be read as a command. */
export function renderUnknownCommand(args: string[]): string | null {
    const written: string[] = [];
    let node = '';
    let flags: RenderFlags = RENDER_GLOBAL;
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === '--' || RENDER_EXPANDS.test(a)) return null;
        if (a === '-h' || a === '--help') continue;
        if (a.startsWith('-') && a !== '-') {
            const at = a.startsWith('--') ? a.indexOf('=') : -1;
            const flag = a.startsWith('--') ? (at < 0 ? a : a.slice(0, at)) : RENDER_SHORT.get(a[1]);
            const arity = flag && Object.hasOwn(flags, flag) ? flags[flag] : undefined;
            if (!arity) return null;
            if (arity === 'value' && (a.startsWith('--') ? at < 0 : a.length === 2)) {
                const value = args[++i];
                if (value === undefined || RENDER_EXPANDS.test(value)) return null;
            }
            continue;
        }
        let word = node === '' ? RENDER_ALIASES.get(a) ?? a : a === 'ls' ? 'list' : a;
        if (node === 'workflows' && word === 'runs') word = 'tasks runs';
        const next = node === '' ? word : `${node} ${word}`;
        written.push(a);
        if (!RENDER_KNOWN.has(next)) return written.join(' ');
        node = next;
        if (![...RENDER_KNOWN].some(c => c.startsWith(`${node} `))) return null;
        flags = { ...RENDER_GLOBAL, ...RENDER_COMMANDS.get(node)?.flags };
    }
    return null;
}

/** Whether nothing in the CLI's tree sits below `command`, so a word after it can only be an operand or a flag. */
function renderLeaf(command: string): boolean {
    return !RENDER_NOT_LEAF.has(command) && ![...RENDER_KNOWN].some(c => c.startsWith(`${command} `));
}

/**
 * The read command and the flag the CLI rejects, when a read with no subcommand under it carries a flag outside its
 * table: the CLI stops at "unknown flag" and runs nothing. Null once a shell expansion or `--` comes before that flag,
 * or for a command that can change something, whose flag table is not kept complete.
 */
export function renderUnknownFlag(args: string[]): { command: string; flag: string } | null {
    const words: string[] = [];
    let command: string | null = null;
    let flags: RenderFlags = RENDER_GLOBAL;
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === '--' || RENDER_EXPANDS.test(a)) return null;
        if (a === '-h' || a === '--help') continue;
        if (!a.startsWith('-') || a === '-') {
            words.push(command === null ? RENDER_ALIASES.get(a) ?? a : a);
            continue;
        }
        const at = a.startsWith('--') ? a.indexOf('=') : -1;
        const flag = a.startsWith('--') ? (at < 0 ? a : a.slice(0, at)) : RENDER_SHORT.get(a[1]) ?? a.slice(0, 2);
        if (flag === '--help' || flag === '-h') return null;
        if (command === null && !(flag in RENDER_GLOBAL)) {
            command = renderCommandOf([...words]);
            if (command === null) return null;
            flags = { ...RENDER_GLOBAL, ...RENDER_COMMANDS.get(command)!.flags };
        }
        const arity = Object.hasOwn(flags, flag) ? flags[flag] : undefined;
        if (!arity) {
            const kind = command === null ? undefined : RENDER_COMMANDS.get(command)!.kind;
            return command !== null && kind !== 'proof' && renderLeaf(command) ? { command, flag } : null;
        }
        if (arity === 'value' && (a.startsWith('--') ? at < 0 : a.length === 2)) {
            const value = args[++i];
            if (value === undefined || RENDER_EXPANDS.test(value)) return null;
        }
    }
    return null;
}

/** The refusal for a read the CLI would reject for an unknown flag, naming the flag it likely meant. */
function renderUnknownFlagFix(found: { command: string; flag: string }): string {
    const known = Object.keys({ ...RENDER_GLOBAL, ...RENDER_COMMANDS.get(found.command)!.flags });
    const meant = known.find(k => k === found.flag.replace(/s$/, '') || k === `${found.flag}s`);
    const hint = meant ? ` Did you mean \`${meant}\`?` : '';
    return `\`render ${found.command}\` has no flag \`${found.flag}\` (Render CLI ${RENDER_CLI_VERSION}): the CLI stops with "unknown flag" and runs nothing.${hint} \`render ${found.command} --help\` lists its flags.`;
}

/**
 * Whether a word the shell expands can stand after `command`. It may become any number of words, flags included, so it
 * is read only after a read whose command path is already complete: one with no subcommand left for it to become.
 */
function renderExpansionSafe(command: string): boolean {
    return RENDER_COMMANDS.get(command)!.kind !== 'proof' && !RENDER_NOT_LEAF.has(command)
        && ![...RENDER_COMMANDS.keys()].some(c => c.startsWith(`${command} `));
}

interface RenderShape {
    command: string;
    entry: RenderEntry;
    operands: string[];
    output: string | undefined;
    help: boolean;
    expanded: boolean;
    /** The output flag in force was given after the last expanded word, so no expansion can override it. */
    outputAfterExpansion: boolean;
}

/**
 * A render line read word by word against its own command's flags: the command its leading words name (aliases
 * resolved; only global flags may come before them), the words after it, and the output it asked for. Null when any
 * word is unaccounted for: a command or flag outside the table, a flag spelling it doesn't take, a word the shell
 * expands, or a `--` passthrough.
 */
function renderShape(args: string[]): RenderShape | null {
    const words: string[] = [];
    const values = new Map<string, string>();
    let help = false;
    let flagsFor: RenderFlags = RENDER_GLOBAL;
    let command: string | null = null;
    let expandedAt = -1;
    let outputAt = -1;
    const resolve = (): boolean => {
        if (command !== null) return true;
        command = renderCommandOf(words);
        if (command === null) return false;
        flagsFor = { ...RENDER_GLOBAL, ...RENDER_COMMANDS.get(command)!.flags };
        return true;
    };
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === '--') return null;
        if (RENDER_EXPANDS.test(a)) {
            if (!resolve() || !renderExpansionSafe(command!)) return null;
            expandedAt = i;
            words.push(a);
            continue;
        }
        if (a === '-h' || a === '--help') {
            help = true;
            continue;
        }
        if (!a.startsWith('-') || a === '-') {
            words.push(command === null ? RENDER_ALIASES.get(a) ?? a : a);
            continue;
        }
        const at = a.startsWith('--') ? a.indexOf('=') : -1;
        const flag = a.startsWith('--') ? (at < 0 ? a : a.slice(0, at)) : RENDER_SHORT.get(a[1]);
        if (!flag) return null;
        if (command === null && !(flag in RENDER_GLOBAL) && !resolve()) return null;
        const arity = Object.hasOwn(flagsFor, flag) ? flagsFor[flag] : undefined;
        if (!arity) return null;
        if (arity === 'switch') {
            if (!a.startsWith('--') || (at >= 0 && !['true', 'false'].includes(a.slice(at + 1)))) return null;
            continue;
        }
        const value = a.startsWith('--') ? (at < 0 ? args[++i] : a.slice(at + 1)) : a.length > 2 ? a.slice(2).replace(/^=/, '') : args[++i];
        if (value === undefined) return null;
        if (RENDER_EXPANDS.test(value)) {
            if (command === null || !renderExpansionSafe(command)) return null;
            expandedAt = i;
        }
        if (flag === '--output') outputAt = i;
        values.set(flag, value);
    }
    if (!resolve()) return null;
    const found: string = command!;
    return {
        command: found,
        entry: RENDER_COMMANDS.get(found)!,
        operands: words.slice(found.split(' ').length),
        output: values.get('--output'),
        help,
        expanded: expandedAt >= 0,
        outputAfterExpansion: outputAt > expandedAt,
    };
}

/** The longest known command the leading words name, with `ls` read as `list`; null when they name none. */
function renderCommandOf(words: string[]): string | null {
    const path = words.map((w, i) => (i > 0 && w === 'ls' ? 'list' : w));
    if (path[0] === 'workflows' && path[1] === 'runs') path.splice(1, 1, 'tasks', 'runs');
    for (let n = Math.min(path.length, 4); n > 0; n--) {
        const command = path.slice(0, n).join(' ');
        if (RENDER_COMMANDS.has(command)) {
            words.splice(0, words.length - (path.length - n), ...path.slice(0, n));
            return command;
        }
    }
    return null;
}

/** A command path from the CLI's tree followed only by help flags: the CLI prints that command's help and runs nothing. */
function renderHelpOnly(args: string[]): boolean {
    const at = args.findIndex(a => a.startsWith('-'));
    return at > 0 && args.slice(at).every(a => a === '-h' || a === '--help') && RENDER_KNOWN.has(args.slice(0, at).join(' '));
}

/** The read a line's leading words name, when they name one with nothing below it in the CLI's tree; null otherwise. */
function renderLeadRead(args: string[]): string | null {
    const end = args.findIndex(a => a.startsWith('-') || RENDER_EXPANDS.test(a));
    const words = (end < 0 ? args : args.slice(0, end)).map((a, i) => (i === 0 ? RENDER_ALIASES.get(a) ?? a : a));
    const command = renderCommandOf(words);
    if (command === null || RENDER_COMMANDS.get(command)!.kind === 'proof') return null;
    if (renderLeaf(command)) return command;
    if (args.some(a => RENDER_EXPANDS.test(a))) return null;
    const parent = RENDER_NOT_LEAF.has(command) ? command.split(' ')[0] : command;
    const children = new Set([...RENDER_KNOWN].filter(c => c.startsWith(`${parent} `)).map(c => c.slice(parent.length + 1).split(' ')[0]));
    return args.some(a => children.has(a === 'ls' ? 'list' : a)) && !RENDER_NOT_LEAF.has(command) ? null : command;
}

export function renderChangeReason(args: string[]): string | null {
    if (args.every(a => ['-h', '--help', '-v', '--version'].includes(a)) || renderHelpOnly(args)) return null;
    const shape = renderShape(args);
    // An expanded word could hold --help=false, so help ends the check only on a line with none.
    if (shape?.help && !shape.expanded) return null;
    if (shape && shape.entry.kind !== 'proof') {
        const subcommand = !RENDER_OPEN_READS.has(shape.command.split(' ')[0]) && shape.operands.length > 0
            && [...RENDER_COMMANDS.keys()].some(c => c.startsWith(`${shape.command} `));
        if (!subcommand) {
            if (shape.entry.kind === 'read' || (RENDER_PLAIN_OUTPUT.has(shape.output ?? '') && shape.outputAfterExpansion)) return null;
            const where = shape.expanded ? ', after the last variable,' : '';
            return `${RENDER_READ_HOLD}: render ${shape.command} is a read, but with no plain output it can open an interactive menu that deploys. Add -o json (or yaml/text)${where} to read it without approval.`;
        }
    }
    const lead = shape ? null : renderLeadRead(args);
    if (lead) return `${RENDER_READ_HOLD}: render ${lead} is a read, but the guard can't account for every word on the line, so it can't rule out a different command.`;
    const words = shape?.command ?? args.filter(a => !a.startsWith('-')).slice(0, 3).join(' ');
    return `${RENDER_CHANGE_REASON} (render ${words || args.join(' ')}).`;
}

/**
 * A command's options as its own option table declares them: each short letter's long name, and how each long option
 * takes its value. `true`: from `=VALUE`, the rest of a short cluster, or else the next word. `'attached'`: only from
 * `=VALUE` or the rest of a cluster, as getopt reads an optional argument. `false`: none. `expand`: `--expand-NAME` is
 * NAME (curl). `getoptLong`: a `--` word is matched in lower case against every name, a one-letter one included, as
 * Perl's Getopt::Long reads it with bundling.
 */
type OptionTable = { short: Record<string, string>; long: Record<string, boolean | 'attached'>; expand?: boolean; getoptLong?: boolean };
const valued = (...names: string[]): Record<string, boolean> => Object.fromEntries(names.map(n => [n, true]));
const flags = (...names: string[]): Record<string, boolean> => Object.fromEntries(names.map(n => [n, false]));
const attached = (...names: string[]): Record<string, 'attached'> => Object.fromEntries(names.map(n => [n, 'attached' as const]));

/**
 * `options` under their long names, each with its value and the index of the word that holds it; `optionNames` each
 * option as written, without its value; `operands` with the index of each; `unknown` each option the table doesn't name.
 */
type ParsedOptions = { options: Array<[name: string, value: string | undefined, at: number]>; optionNames: string[]; operands: string[]; operandAt: number[]; unknown: string[] };

/**
 * `args` read the way getopt, git's parse-options, argparse and curl read them. A short option sits alone or in a cluster
 * (`-sSXPOST`, `-qc`), and one that takes a value takes the rest of its word. A long one may be cut to a unique prefix
 * (curl 8.5.0 takes one, 8.23.0 only the whole name) and takes `=VALUE`; `--no-NAME` is the negation of NAME and
 * takes no value. An option the table doesn't name takes nothing, so the word after it is still read as an operand.
 * `--` or `--end-of-options` ends the options, and so does the first operand when `stopAtOperand` (git's
 * PARSE_OPT_STOP_AT_NON_OPTION).
 */
function parseOptions(args: string[], table: OptionTable, stopAtOperand = false): ParsedOptions {
    const parsed: ParsedOptions = { options: [], optionNames: [], operands: [], operandAt: [], unknown: [] };
    const operand = (i: number) => {
        parsed.operands.push(args[i]);
        parsed.operandAt.push(i);
    };
    const names = table.getoptLong ? [...Object.keys(table.long), ...Object.keys(table.short)] : Object.keys(table.long);
    const fold = (name: string) => (table.getoptLong && name.length > 1 ? name.toLowerCase() : name);
    const longName = (name: string) => (Object.prototype.hasOwnProperty.call(table.long, name) ? name : table.short[name]);
    const lookup = (written: string): string | undefined => {
        const key = table.getoptLong ? written.toLowerCase() : written;
        const exact = names.find(n => fold(n) === key);
        if (exact !== undefined) return longName(exact);
        const prefixed = names.filter(n => fold(n).startsWith(key));
        return prefixed.length === 1 ? longName(prefixed[0]) : undefined;
    };
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === '--' || a === '--end-of-options' || (stopAtOperand && !(a.length > 1 && a.startsWith('-')))) {
            for (let k = a.startsWith('--') ? i + 1 : i; k < args.length; k++) operand(k);
            break;
        }
        if (a.startsWith('--')) {
            const eq = a.indexOf('=');
            const written = a.slice(2, eq < 0 ? undefined : eq);
            parsed.optionNames.push(`--${written}`);
            const name = lookup(written) ?? (table.expand && written.startsWith('expand-') ? lookup(written.slice(7)) : undefined);
            if (name !== undefined) {
                if (eq >= 0) parsed.options.push([name, a.slice(eq + 1), i]);
                else if (table.long[name] === true) {
                    parsed.options.push([name, args[i + 1], i + 1]);
                    i++;
                } else parsed.options.push([name, undefined, i]);
            } else if (written.startsWith('no-') && lookup(written.slice(3)) !== undefined) {
                parsed.options.push([`no-${lookup(written.slice(3))}`, undefined, i]);
            } else parsed.unknown.push(`--${written}`);
        } else if (a.length > 1 && a.startsWith('-')) {
            let k = 1;
            for (; k < a.length; k++) {
                const name = table.short[a[k]];
                if (name === undefined) {
                    parsed.unknown.push(`-${a[k]}`);
                    continue;
                }
                const takes = table.long[name];
                if (!takes) {
                    parsed.options.push([name, undefined, i]);
                    continue;
                }
                if (k + 1 < a.length) parsed.options.push([name, a.slice(k + 1), i]);
                else if (takes === true) {
                    parsed.options.push([name, args[i + 1], i + 1]);
                    i++;
                } else parsed.options.push([name, undefined, i]);
                break;
            }
            parsed.optionNames.push(a.slice(0, k + 1));
        } else operand(i);
    }
    return parsed;
}

/** The short options in `table` that take their value from the next word when nothing follows them. */
function valueLetters(table: OptionTable): string {
    return Object.keys(table.short).filter(letter => table.long[table.short[letter]] === true).join('');
}

// curl 8.23.0's aliases[] (src/tool_getparam.c): an option of type ARG_STRG, ARG_FILE, ARG_SECS or ARG_UNUM takes a value.
const CURL_OPTIONS: OptionTable = {
    expand: true,
    short: { '#': 'progress-bar', '0': 'http1.0', '1': 'tlsv1', '2': 'sslv2', '3': 'sslv3', '4': 'ipv4', '6': 'ipv6',
        ':': 'next', A: 'user-agent', B: 'use-ascii', C: 'continue-at', D: 'dump-header', E: 'cert', F: 'form',
        G: 'get', H: 'header', I: 'head', J: 'remote-header-name', K: 'config', L: 'location', M: 'manual', N: 'buffer',
        O: 'remote-name', P: 'ftp-port', Q: 'quote', R: 'remote-time', S: 'show-error', T: 'upload-file',
        U: 'proxy-user', V: 'version', X: 'request', Y: 'speed-limit', Z: 'parallel', a: 'append', b: 'cookie',
        c: 'cookie-jar', d: 'data', e: 'referer', f: 'fail', g: 'globoff', h: 'help', i: 'show-headers',
        j: 'junk-session-cookies', k: 'insecure', l: 'list-only', m: 'max-time', n: 'netrc', o: 'output',
        p: 'proxytunnel', q: 'disable', r: 'range', s: 'silent', t: 'telnet-option', u: 'user', v: 'verbose',
        w: 'write-out', x: 'proxy', y: 'speed-time', z: 'time-cond' },
    long: {
        ...valued('abstract-unix-socket', 'alt-svc', 'aws-sigv4', 'cacert', 'capath', 'cert', 'cert-type', 'ciphers',
            'config', 'connect-timeout', 'connect-to', 'continue-at', 'cookie', 'cookie-jar', 'create-file-mode',
            'crlfile', 'curves', 'data', 'data-ascii', 'data-binary', 'data-raw', 'data-urlencode', 'delegation',
            'dns-interface', 'dns-ipv4-addr', 'dns-ipv6-addr', 'dns-servers', 'doh-url', 'dump-header', 'ech',
            'egd-file', 'engine', 'etag-compare', 'etag-save', 'expect100-timeout', 'form', 'form-string',
            'ftp-account', 'ftp-alternative-to-user', 'ftp-method', 'ftp-port', 'ftp-ssl-ccc-mode',
            'happy-eyeballs-timeout-ms', 'haproxy-clientip', 'header', 'help', 'hostpubmd5', 'hostpubsha256', 'hsts',
            'httpsig-algo', 'httpsig-headers', 'httpsig-key', 'httpsig-keyid', 'interface', 'ip-tos', 'ipfs-gateway',
            'json', 'keepalive-cnt', 'keepalive-time', 'key', 'key-type', 'knownhosts', 'krb', 'krb4', 'libcurl',
            'limit-rate', 'local-port', 'login-options', 'mail-auth', 'mail-from', 'mail-rcpt', 'max-filesize',
            'max-redirs', 'max-time', 'netrc-file', 'noproxy', 'oauth2-bearer', 'output', 'output-dir', 'parallel-max',
            'parallel-max-host', 'pass', 'pinnedpubkey', 'preproxy', 'proto', 'proto-default', 'proto-redir', 'proxy',
            'proxy-cacert', 'proxy-capath', 'proxy-cert', 'proxy-cert-type', 'proxy-ciphers', 'proxy-crlfile',
            'proxy-header', 'proxy-key', 'proxy-key-type', 'proxy-pass', 'proxy-pinnedpubkey', 'proxy-service-name',
            'proxy-tls13-ciphers', 'proxy-tlsauthtype', 'proxy-tlspassword', 'proxy-tlsuser', 'proxy-user', 'proxy1.0',
            'pubkey', 'quote', 'random-file', 'range', 'rate', 'referer', 'request', 'request-target', 'resolve',
            'retry', 'retry-delay', 'retry-max-time', 'sasl-authzid', 'service-name', 'sigalgs', 'socks4', 'socks4a',
            'socks5', 'socks5-gssapi-service', 'socks5-hostname', 'speed-limit', 'speed-time', 'ssl-sessions', 'stderr',
            'telnet-option', 'tftp-blksize', 'time-cond', 'tls-max', 'tls13-ciphers', 'tlsauthtype', 'tlspassword',
            'tlsuser', 'trace', 'trace-ascii', 'trace-config', 'unix-socket', 'upload-file', 'upload-flags', 'url',
            'url-query', 'user', 'user-agent', 'variable', 'vlan-priority', 'write-out'),
        ...flags('alpn', 'anyauth', 'append', 'basic', 'buffer', 'ca-native', 'cert-status', 'clobber', 'compressed',
            'compressed-ssh', 'create-dirs', 'crlf', 'digest', 'disable', 'disable-eprt', 'disable-epsv',
            'disallow-username-in-url', 'doh-cert-status', 'doh-insecure', 'dump-ca-embed', 'eprt', 'epsv', 'fail',
            'fail-early', 'fail-with-body', 'false-start', 'follow', 'form-escape', 'ftp-create-dirs', 'ftp-pasv',
            'ftp-pret', 'ftp-skip-pasv-ip', 'ftp-ssl', 'ftp-ssl-ccc', 'ftp-ssl-control', 'ftp-ssl-reqd', 'get',
            'globoff', 'haproxy-protocol', 'head', 'http0.9', 'http1.0', 'http1.1', 'http2', 'http2-prior-knowledge',
            'http3', 'http3-only', 'ignore-content-length', 'include', 'insecure', 'ipv4', 'ipv6',
            'junk-session-cookies', 'keepalive', 'list-only', 'location', 'location-trusted', 'mail-rcpt-allowfails',
            'manual', 'metalink', 'mptcp', 'negotiate', 'netrc', 'netrc-optional', 'next', 'npn', 'ntlm', 'ntlm-wb',
            'out-null', 'parallel', 'parallel-immediate', 'path-as-is', 'post301', 'post302', 'post303', 'progress-bar',
            'progress-meter', 'proxy-anyauth', 'proxy-basic', 'proxy-ca-native', 'proxy-digest', 'proxy-http2',
            'proxy-http3', 'proxy-insecure', 'proxy-negotiate', 'proxy-ntlm', 'proxy-ssl-allow-beast',
            'proxy-ssl-auto-client-cert', 'proxy-tlsv1', 'proxytunnel', 'raw', 'remote-header-name', 'remote-name',
            'remote-name-all', 'remote-time', 'remove-on-error', 'retry-all-errors', 'retry-connrefused', 'sasl-ir',
            'sessionid', 'show-error', 'show-headers', 'silent', 'skip-existing', 'socks5-basic', 'socks5-gssapi',
            'socks5-gssapi-nec', 'ssl', 'ssl-allow-beast', 'ssl-auto-client-cert', 'ssl-no-revoke', 'ssl-reqd',
            'ssl-revoke-best-effort', 'sslv2', 'sslv3', 'styled-output', 'suppress-connect-headers', 'tcp-fastopen',
            'tcp-nodelay', 'test-duphandle', 'test-event', 'tftp-no-options', 'tls-earlydata', 'tlsv1', 'tlsv1.0',
            'tlsv1.1', 'tlsv1.2', 'tlsv1.3', 'tr-encoding', 'trace-ids', 'trace-time', 'use-ascii', 'verbose',
            'version', 'wdebug', 'xattr'),
    },
};
// GNU Wget 1.24.5's option_data[] (src/main.c): an OPT_VALUE option, or one with a required argument, takes a value. A
// boolean's optional argument comes only after `=`.
const WGET_OPTIONS: OptionTable = {
    short: { '4': 'inet4-only', '6': 'inet6-only', A: 'accept', B: 'base', D: 'domains', E: 'html-extension',
        F: 'force-html', H: 'span-hosts', I: 'include-directories', K: 'backup-converted', L: 'relative',
        N: 'timestamping', O: 'output-document', P: 'directory-prefix', Q: 'quota', R: 'reject', S: 'server-response',
        T: 'timeout', U: 'user-agent', V: 'version', X: 'exclude-directories', Y: 'proxy__compat', a: 'append-output',
        b: 'background', c: 'continue', d: 'debug', e: 'execute', h: 'help', i: 'input-file', k: 'convert-links',
        l: 'level', m: 'mirror', n: 'no', o: 'output-file', p: 'page-requisites', q: 'quiet', r: 'recursive',
        t: 'tries', v: 'verbose', w: 'wait', x: 'force-directories' },
    long: {
        ...valued('accept', 'accept-regex', 'append-output', 'base', 'bind-address', 'bind-dns-address', 'body-data',
            'body-file', 'ca-certificate', 'ca-directory', 'certificate', 'certificate-type', 'compression', 'config',
            'connect-timeout', 'crl-file', 'cut-dirs', 'default-page', 'directory-prefix', 'dns-servers', 'dns-timeout',
            'domains', 'dot-style', 'egd-file', 'exclude-directories', 'exclude-domains', 'execute', 'follow-tags',
            'ftp-password', 'ftp-user', 'header', 'hsts-file', 'http-passwd', 'http-password', 'http-user',
            'ignore-tags', 'include-directories', 'input-file', 'input-metalink', 'level', 'limit-rate', 'load-cookies',
            'local-encoding', 'rejected-log', 'max-redirect', 'metalink-index', 'method', 'no', 'output-document',
            'output-file', 'password', 'pinnedpubkey', 'post-data', 'post-file', 'prefer-family', 'preferred-location',
            'ciphers', 'private-key', 'private-key-type', 'progress', 'proxy__compat', 'proxy-passwd', 'proxy-password',
            'proxy-user', 'quota', 'random-file', 'read-timeout', 'referer', 'regex-type', 'reject', 'reject-regex',
            'remote-encoding', 'retry-on-http-error', 'save-cookies', 'secure-protocol', 'start-pos', 'timeout',
            'tries', 'use-askpass', 'user', 'user-agent', 'wait', 'waitretry', 'warc-dedup', 'warc-file', 'warc-header',
            'warc-max-size', 'warc-tempdir'),
        ...flags('adjust-extension', 'ask-password', 'auth-no-challenge', 'background', 'backup-converted', 'backups',
            'cache', 'check-certificate', 'clobber', 'continue', 'convert-file-only', 'convert-links',
            'content-disposition', 'content-on-error', 'cookies', 'debug', 'delete-after', 'directories', 'dns-cache',
            'dont-remove-listing', 'follow-ftp', 'force-directories', 'force-html', 'ftp-stmlf',
            'ftps-clear-data-connection', 'ftps-fallback-to-ftp', 'ftps-implicit', 'ftps-resume-ssl', 'glob', 'help',
            'host-directories', 'hsts', 'html-extension', 'htmlify', 'http-keep-alive', 'https-only', 'ignore-case',
            'ignore-length', 'inet4-only', 'inet6-only', 'iri', 'keep-badhash', 'keep-session-cookies',
            'metalink-over-http', 'mirror', 'netrc', 'no-clobber', 'no-config', 'no-parent', 'page-requisites',
            'parent', 'passive-ftp', 'preserve-permissions', 'show-progress', 'protocol-directories', 'proxy', 'quiet',
            'random-wait', 'recursive', 'relative', 'remove-listing', 'report-speed', 'restrict-file-names',
            'retr-symlinks', 'retry-connrefused', 'retry-on-host-error', 'save-headers', 'server-response',
            'span-hosts', 'spider', 'strict-comments', 'timestamping', 'if-modified-since', 'unlink',
            'trust-server-names', 'use-server-timestamps', 'verbose', 'version', 'warc-cdx', 'warc-compression',
            'warc-digests', 'warc-keep-log', 'wdebug', 'xattr'),
    },
};
// HTTPie 3.2.4's options (httpie/cli/definition.py): one stored from the command line, not a constant, takes a value.
const HTTPIE_OPTIONS: OptionTable = {
    short: { A: 'auth-type', F: 'follow', I: 'ignore-stdin', P: 'history-print', S: 'stream', a: 'auth', b: 'body',
        c: 'continue', d: 'download', f: 'form', h: 'headers', j: 'json', m: 'meta', o: 'output', p: 'print',
        q: 'quiet', s: 'style', v: 'verbose', x: 'compress' },
    long: {
        ...valued('boundary', 'raw', 'pretty', 'style', 'response-charset', 'response-mime', 'format-options', 'print',
            'history-print', 'output', 'session', 'session-read-only', 'auth', 'auth-type', 'proxy', 'max-redirects',
            'max-headers', 'timeout', 'verify', 'ssl', 'ciphers', 'cert', 'cert-key', 'cert-key-pass',
            'default-scheme'),
        ...flags('json', 'form', 'multipart', 'compress', 'no-unsorted', 'no-sorted', 'unsorted', 'sorted', 'headers',
            'meta', 'body', 'verbose', 'all', 'stream', 'download', 'continue', 'quiet', 'ignore-netrc', 'offline',
            'follow', 'check-status', 'path-as-is', 'chunked', 'ignore-stdin', 'help', 'manual', 'version', 'traceback',
            'debug'),
    },
};
// xh 0.26.3's options (src/cli.rs): one that holds a value, not a flag or a count, takes it.
const XH_OPTIONS: OptionTable = {
    short: { '4': 'ipv4', '6': 'ipv6', A: 'auth-type', F: 'follow', I: 'ignore-stdin', P: 'history-print', S: 'stream',
        V: 'version', a: 'auth', b: 'body', c: 'continue', d: 'download', f: 'form', h: 'headers', j: 'json', m: 'meta',
        o: 'output', p: 'print', q: 'quiet', s: 'style', v: 'verbose', x: 'compress' },
    long: {
        ...valued('raw', 'pretty', 'format-options', 'style', 'response-charset', 'response-mime', 'print',
            'history-print', 'output', 'session', 'session-read-only', 'auth-type', 'auth', 'bearer',
            'unstable-m-sig-id', 'unstable-m-sig-key', 'unstable-m-sig-alg', 'unstable-m-sig-comp', 'max-redirects',
            'timeout', 'proxy', 'verify', 'cert', 'cert-key', 'ssl', 'default-scheme', 'http-version', 'resolve',
            'interface', 'unix-socket', 'generate'),
        ...flags('json', 'form', 'multipart', 'headers', 'body', 'meta', 'verbose', 'debug', 'all', 'quiet', 'stream',
            'compress', 'download', 'continue', 'ignore-netrc', 'offline', 'check-status', 'follow', 'native-tls',
            'https', 'ipv4', 'ipv6', 'ignore-stdin', 'curl', 'curl-long', 'help', 'version'),
    },
};
const CLIENT_OPTIONS: Record<string, OptionTable> = {
    curl: CURL_OPTIONS, wget: WGET_OPTIONS, http: HTTPIE_OPTIONS, https: HTTPIE_OPTIONS, xh: XH_OPTIONS, xhs: XH_OPTIONS,
};

/**
 * The indexes of the words an HTTP client sends its request to: curl's operands and `--url` values, wget's operands,
 * and the first operand of HTTPie and xh, or the second as well when the first could be the method word they take ahead
 * of the URL (letters only, or a word the shell fills in). Their later operands are request items.
 */
function clientUrlSlots(client: string, args: string[]): number[] {
    const { options, operandAt } = parseOptions(args, CLIENT_OPTIONS[client]);
    if (client === 'curl') return [...operandAt, ...options.filter(([name]) => name === 'url').map(([, , at]) => at)];
    if (client === 'wget') return operandAt;
    const [first, second] = operandAt;
    if (first === undefined) return [];
    return second !== undefined && /^[A-Za-z]+$|[$`]/.test(args[first]) ? [first, second] : [first];
}

const RENDER_API_CLIENTS = new Map<string, OptionTable>([
    ['curl', CURL_OPTIONS], ['wget', WGET_OPTIONS], ['http', HTTPIE_OPTIONS], ['https', HTTPIE_OPTIONS],
    ['xh', XH_OPTIONS], ['xhs', XH_OPTIONS], ['xhttps', XH_OPTIONS],
]);
// curl's single-letter options that take a value: in a bundle like -sSXDELETE, the first one owns the rest of the word.
const CURL_VALUE_LETTERS = valueLetters(CURL_OPTIONS);
// curl's long options whose value is free text, so a value can look like a flag. The list is the common ones, not all.
const CURL_TEXT_OPTIONS = /^--(?:data(?:-\w+)?|json|form(?:-string)?|header|output|cookie|user-agent|referer)$/;
const READ_METHOD = /^(?:GET|HEAD)$/i;
// The data curl's -G sends as a query instead of a body (curl 8.5.0 moves --json too); a form or an upload stays a body.
const CURL_QUERY_DATA = new Set(['data', 'data-ascii', 'data-binary', 'data-raw', 'data-urlencode', 'json']);
const CURL_BODY = new Set(['form', 'form-string', 'upload-file']);
const WGET_BODY = new Set(['post-data', 'post-file', 'body-data', 'body-file']);
// Where curl, wget, HTTPie and xh look for a config file, which can set a method or a body.
const HTTP_CLIENT_CONFIG_VARS = 'HOME|XDG_CONFIG_HOME|CURL_HOME|WGETRC|SYSTEM_WGETRC|HTTPIE_CONFIG_DIR|XH_CONFIG_DIR';
const HTTP_CLIENT_CONFIG_SET = new RegExp(String.raw`(?:^|[^\w$])(${HTTP_CLIENT_CONFIG_VARS})\+?=|\b(?:read|mapfile|readarray|printf\s+-v)\b[^\n;&|]*?\b(${HTTP_CLIENT_CONFIG_VARS})\b`);
// HTTPie's and xh's request item separators. The earliest in an item decides its kind, the longest of those starting there.
const ITEM_SEPARATORS = ['==@', '=@', ':=@', ':@', '==', ':=', '=', '@', ':'];
const BODY_ITEM_SEPARATORS = new Set(['=', '=@', ':=', ':=@', '@']);

/** A client's word as it receives it; `unread` when it holds a double-quoted expansion the line doesn't set. */
type ClientWord = { value: string; unread: boolean };

/**
 * A client's words, or null when the shell can make them other words: an expansion outside double quotes splits on
 * IFS, which the line can set to any character, and an xargs or find step takes words from its input or its matches.
 */
function clientWords(cmd: ResolvedCommand, values: string[], oneWordFills = false): ClientWord[] | null {
    const written = writtenArgTexts(cmd);
    const known = values.every((value, i) => (written[i] !== undefined ? !splitsIntoWords(written[i])
        : !/[$\x60]/.test(value) && !(cmd.pos === undefined && value.includes(FILLED) && !oneWordFills)));
    const filled = (value: string) => cmd.pos === undefined && value.includes(FILLED);
    return known ? values.map((value, i) => ({ value, unread: (written[i] !== undefined && /[$\x60]/.test(value) && expands(written[i])) || filled(value) })) : null;
}

/**
 * Each argument as written, where the guard can line the words up: from the parsed line, or from the step's own text
 * for a step inside `$(…)`, which has no place on the line. Empty when no argument holds an expansion.
 */
function writtenArgTexts(cmd: ResolvedCommand): string[] {
    const words = argumentWords(cmd);
    if (words.length || cmd.pos !== undefined || !cmd.script || cmd.argsAreValues || !cmd.args.some(a => /[$\x60]/.test(a))) return words.map(w => w.word);
    let texts: string[];
    try {
        texts = viewShell(cmd.raw).commandAt(0)?.argTexts?.slice(-cmd.args.length) ?? [];
    } catch {
        return [];
    }
    const bare = (t: string) => t.replace(/['"\\]/g, '');
    return texts.length === cmd.args.length && texts.every((t, i) => bare(t) === bare(cmd.args[i])) ? texts : [];
}

/** Whether a written word expands anything: a `$` or backtick, unescaped and outside single quotes. */
function expands(word: string): boolean {
    let quote: string | null = null;
    for (let i = 0; i < word.length; i++) {
        const ch = word[i];
        if (quote === "'") {
            if (ch === "'") quote = null;
        } else if (ch === '\\') i++;
        else if (ch === '"') quote = quote ? null : '"';
        else if (ch === "'" && !quote) quote = "'";
        else if (ch === '$' || ch === '\x60') return true;
    }
    return false;
}

/** Where the first part of a word the guard can't read starts: an expansion, or a placeholder xargs or find fills in. */
const unreadAt = (value: string): number => value.search(/[$\x60]|\{\}/);

/** Whether a word holding an expansion the guard can't read is still pinned to one role: its written start can't make it an option. */
const pinnedUnread = (value: string): boolean => {
    const start = value.slice(0, unreadAt(value));
    return start !== '' && !start.startsWith('-');
};

function itemSeparator(item: string): string | null {
    let found: string | null = null;
    let at = Infinity;
    for (const sep of ITEM_SEPARATORS) {
        const i = item.indexOf(sep);
        if (i >= 0 && (i < at || (i === at && sep.length > found!.length))) [found, at] = [sep, i];
    }
    return found;
}

/** Why one curl line isn't proven to send only reads, or null. */
function curlUnproven(parsed: ParsedOptions, words: ClientWord[]): string | null {
    const config = parsed.options.find(([name]) => name === 'config' || name === 'variable');
    if (config) return config[0] === 'config' ? 'it reads options from a config file (--config)' : '--variable sets values the guard does not read';
    const expand = parsed.optionNames.find(n => n.startsWith('--expand-'));
    if (expand) return `${expand} fills in a value the guard does not read`;
    // Each --next starts a transfer with its own method, body and URLs. Option order, not word index, places an option,
    // since a short cluster can hold options on both sides of -:.
    const transfers: ParsedOptions['options'][] = [[]];
    for (const option of parsed.options) {
        if (option[0] === 'next') transfers.push([]);
        else transfers[transfers.length - 1].push(option);
    }
    const nextAt = parsed.options.filter(([name]) => name === 'next').map(([, , at]) => at);
    for (const [t, options] of transfers.entries()) {
        const operands = parsed.operandAt.filter(at => nextAt.filter(n => n < at).length === t);
        const method = options.filter(([name]) => name === 'request').at(-1);
        if (method && words[method[2]]?.unread) return 'its method is in a variable';
        if (method && !READ_METHOD.test(method[1] ?? '')) return `it sends ${method[1] ?? 'no method'}`;
        const query = options.filter(([name]) => name === 'get' || name === 'no-get').at(-1)?.[0] === 'get';
        const body = options.find(([name]) => CURL_BODY.has(name) || (CURL_QUERY_DATA.has(name) && !query));
        if (body) return `--${body[0]} sends a body`;
        if (operands.some(at => words[at].unread && !pinnedUnread(words[at].value))) return 'a variable can stand for an option';
    }
    return null;
}

/** Why one wget line isn't proven to send only a read, or null. */
function wgetUnproven(parsed: ParsedOptions, words: ClientWord[]): string | null {
    const startup = parsed.options.find(([name]) => name === 'config' || name === 'execute');
    if (startup) return `--${startup[0]} runs wgetrc commands, which can set a method or a body`;
    const body = parsed.options.find(([name]) => WGET_BODY.has(name));
    if (body) return `--${body[0]} sends a body`;
    const method = parsed.options.filter(([name]) => name === 'method').at(-1);
    if (method && words[method[2]]?.unread) return 'its method is in a variable';
    if (method && !READ_METHOD.test(method[1] ?? '')) return `it sends ${method[1] ?? 'no method'}`;
    return parsed.operandAt.some(at => words[at].unread && !pinnedUnread(words[at].value)) ? 'a variable can stand for an option' : null;
}

/** Why one HTTPie or xh line isn't proven to send only a read, or null. A method word, if any, comes before the URL. */
function httpieUnproven(cmd: ResolvedCommand, parsed: ParsedOptions, words: ClientWord[]): string | null {
    const raw = parsed.options.find(([name]) => name === 'raw' || name === 'multipart');
    if (raw) return `--${raw[0]} sends a body`;
    const [first, ...rest] = parsed.operandAt;
    if (first === undefined) return null;
    // HTTPie and xh take the first of several operands as the method when it is all letters.
    const { value: lead, unread: leadUnread } = words[first];
    const methodWord = rest.length > 0 && (leadUnread ? /^[A-Za-z]*$/.test(lead.slice(0, unreadAt(lead))) : /^[A-Za-z]+$/.test(lead));
    const [url, ...items] = methodWord ? rest : [first, ...rest];
    if (methodWord && leadUnread) return 'its method is in a variable';
    if (methodWord && !READ_METHOD.test(lead)) return `it sends ${lead.toUpperCase()}`;
    if (words[url].unread && !pinnedUnread(words[url].value)) return 'a variable can stand for an option';
    for (const at of items) {
        const { value, unread } = words[at];
        // A literal header or query separator before the variable keeps the item one; anything else can become a field.
        if (unread && !/^[^=:@\\]+(?::[^=@]|==)/.test(value.slice(0, unreadAt(value)))) return 'a variable can make an item a body field';
        if (!unread && value.includes('\\')) return 'an item escapes a character, which the guard does not read';
        if (!unread && BODY_ITEM_SEPARATORS.has(itemSeparator(value) ?? '')) return 'a request item is a body field';
    }
    // HTTPie and xh send what reaches their input as the body, whatever the method. With no method word they send a POST
    // whenever their input is not a terminal, which an agent's shell input usually isn't.
    // xh takes the last of --ignore-stdin and --no-ignore-stdin; HTTPie is read the same way.
    if (parsed.options.filter(([name]) => name === 'ignore-stdin' || name === 'no-ignore-stdin').at(-1)?.[0] === 'ignore-stdin') return null;
    if (!methodWord) return 'it names no method, so it sends a POST when its input is not a terminal: write GET before the URL, or add --ignore-stdin';
    const fed = cmd.hasInputRedirect || !!cmd.stdinFiles?.length || cmd.pipedInput !== undefined || (cmd.pos !== undefined && !!cmd.script?.pipedInto.has(cmd.pos));
    if (fed) return 'its input is sent as the body';
    return inputKnown(cmd) ? null : "the guard can't tell what reaches its input, which it sends as the body; add --ignore-stdin";
}

/**
 * Whether nothing but the step's own redirects and pipe can reach its input: it sits only in lists and pipelines, and
 * none of those carries an input redirect. A step inside $(...), a group, a loop or a branch has no such proof.
 */
function inputKnown(cmd: ResolvedCommand): boolean {
    if (cmd.pos === undefined || !cmd.script) return false;
    let tree: any;
    try {
        tree = parseShell(cmd.script.command);
    } catch {
        return false;
    }
    const fromInput = (node: any) => (node.redirects ?? []).some((r: any) => String(r.operator ?? '').startsWith('<'));
    const reach = (node: any, plain: boolean): boolean | null => {
        if (!node || typeof node !== 'object') return null;
        if (Array.isArray(node)) {
            for (const child of node) {
                const found = reach(child, plain);
                if (found !== null) return found;
            }
            return null;
        }
        if (node.type === 'Command' && node.pos === cmd.pos) return plain;
        const keeps = plain && (node.type === undefined || (PLAIN_LINE_NODES.has(node.type) && (node.type === 'Command' || !fromInput(node))));
        for (const child of Object.values(node)) {
            const found = reach(child, keeps);
            if (found !== null) return found;
        }
        return null;
    };
    return reach(tree, true) === true;
}

/** What on the line can change which program runs under the client's name, or the config it reads, or null. */
function clientContextUnproven(cmd: ResolvedCommand, line: string): string | null {
    const config = HTTP_CLIENT_CONFIG_SET.exec(line);
    if (config) return `the line sets ${config[1] ?? config[2]}, which can point it at another config file`;
    let tree: any;
    try {
        tree = parseShell(line);
    } catch {
        return "the guard can't read the line around it";
    }
    const defines = (node: any): boolean => !!node && typeof node === 'object' && (Array.isArray(node) ? node.some(defines)
        : (node.type === 'Function' && RENDER_API_CLIENTS.has(line.slice(node.name?.pos, node.name?.end))) || Object.values(node).some(defines));
    if (defines(tree)) return `the line defines a function named ${cmd.name}`;
    const steps = extractCommands(line);
    if (steps.some(c => c.name === 'alias' && c.args.some(a => RENDER_API_CLIENTS.has(a.split('=')[0])))) return `the line defines an alias named after an HTTP client`;
    return steps.some(c => c.name === 'source' || c.name === '.') ? 'the line sources a file, which can change it' : null;
}

/** Why one HTTP client on a line naming api.render.com isn't proven to send only GET or HEAD requests with no body, or null. */
function renderApiClientUnproven(cmd: ResolvedCommand, line: string, oneWordFills = false): string | null {
    const table = RENDER_API_CLIENTS.get(cmd.name);
    if (!table) return null;
    const emitted = expandedEmitter(cmd);
    const words = emitted && clientWords(cmd, emitted.args, oneWordFills);
    if (!words) return 'a variable, or a word xargs or find fills in, can add options or a body to it';
    const context = clientContextUnproven(cmd, line);
    if (context) return context;
    const parsed = parseOptions(words.map(w => w.value), table);
    if (parsed.unknown.length) return `the guard does not know its option ${parsed.unknown[0]}`;
    // An option that takes a value, last on the line, names its value one past the last word: there is none to read.
    const padded = [...words, { value: '', unread: true }];
    return cmd.name === 'curl' ? curlUnproven(parsed, padded) : cmd.name === 'wget' ? wgetUnproven(parsed, padded) : httpieUnproven(cmd, parsed, padded);
}

/** Whether a shell, with no -c, takes the commands it runs from its input. */
function shellReadsInput(cmd: ResolvedCommand): boolean {
    if (!SHELLS.has(cmd.name) || shellScript(cmd.name, cmd.args)) return false;
    const spec = SHELL_VALUE_OPTIONS[cmd.name] ?? SHELL_VALUE_OPTIONS.bash;
    for (let i = 0; i < cmd.args.length; i++) {
        const a = cmd.args[i];
        // A script under /dev or /proc is a descriptor or the shell's own input, which the guard can't read.
        if (a === '--') return i + 1 >= cmd.args.length || /^\/(?:dev|proc)\//.test(cmd.args[i + 1]);
        if (!/^[-+]/.test(a)) return /^\/(?:dev|proc)\//.test(a);
        if (/^-[A-Za-z]*s/.test(a)) return true;
        if (a.startsWith('--') ? spec.long.has(a) : spec.short.includes(a[a.length - 1])) i++;
    }
    return true;
}

/**
 * Why a line naming api.render.com is refused, or null. Wherever on the line the name sits, every HTTP client the line runs,
 * one under xargs or find included, must be proven to send only GET or HEAD requests with no body, and no shell on it
 * may take its commands from its input; the guard doesn't try to tell which client the name reaches.
 */
function renderApiLineReason(commands: ResolvedCommand[], line: string): string | null {
    type LineStep = { cmd: ResolvedCommand; via?: string; oneWordFills: boolean; tooDeep?: boolean };
    // Each step with the xargs or find that runs it. Under xargs -I or find -exec, {} stands for one word the input or a
    // match fills in, wherever in a word it sits.
    const collect = (cmd: ResolvedCommand, via: string | undefined, oneWordFills: boolean, depth: number): LineStep[] => {
        const runs = execRuns(cmd);
        if (runs.length && depth >= EXEC_NESTING_MAX) return [{ cmd, via, oneWordFills, tooDeep: true }];
        return [{ cmd, via, oneWordFills }, ...runs.flatMap(({ via: how, inner, tail }) => {
            const inside = innerSteps(inner, tail);
            const fills = how.startsWith('find') || (how === 'xargs' && xargsReplaceString(cmd.args) !== null);
            return inside === RUNS_VARIABLE ? [] : inside.flatMap(step => collect(step, via ?? how, fills, depth + 1));
        })];
    };
    const all = commands.flatMap(cmd => collect(cmd, undefined, false, 0));
    // The name counts in the line's text, and in a word once the shell has joined its quotes, escapes and braces and filled
    // in the variables the line sets.
    const names = (text: string) => /api\.render\.com/i.test(text);
    const mayName = ({ cmd }: LineStep) => cmd.args.some(names) || !!expandedEmitter(cmd)?.args.some(names);
    if (!names(line) && !all.some(mayName)) return null;
    for (const { cmd, via, oneWordFills, tooDeep } of all) {
        const why = tooDeep ? 'it nests xargs or find too deeply for the guard to follow'
            : shellReadsInput(cmd) ? 'it runs commands from its input, which the guard can\'t read'
            : renderApiClientUnproven(cmd, line, oneWordFills);
        if (why) return via ? `${via} runs a refused request. ${renderApiRefusal(cmd.name, why)}` : renderApiRefusal(cmd.name, why);
    }
    return null;
}

function renderApiRefusal(program: string, why: string): string {
    const client = RENDER_API_CLIENTS.has(program) && program !== 'curl' && program !== 'wget';
    return `Raw Render API request refused: this line names api.render.com, and ${program} on it may send something other than a GET or HEAD (${why}). `
        + 'Make a Render change with the mcp__nanoclaw__propose_render_change tool, which shows an approval card, instead of retrying it in another form; '
        + 'for one that tool does not take, such as deleting, suspending or creating a service or database, ask the operator. '
        + `A read runs when it is a GET or HEAD with no body, no config file, and no variable in its method or outside double quotes${client ? ', with GET named before the URL' : ''}.`;
}

const RENDER_RESOURCE_ID_IN_TEXT = new RegExp(String.raw`(?<![a-z0-9-])[a-z]{3}-[a-z0-9]{20}(?:-[a-z])?(?![a-z0-9-])`, 'g');

function renderResourceIds(args: string[]): string[] {
    return args.flatMap(a => a.match(RENDER_RESOURCE_ID_IN_TEXT) ?? []);
}

// ── Path helpers ─────────────────────────────────────────────────────────────

export function expandPath(p: string): string {
    return p
        .replace(/^~(?=\/|$)/, HOME)
        .replace(/^\$\{?HOME\}?(?=\/|$)/, HOME);
}

export function normalizePath(p: string): string {
    const expanded = expandPath(p);
    const resolved = pathResolve(expanded);
    try {
        return realpathSync(resolved);
    } catch {
        return resolved;
    }
}

export function isProtectedAbsolutePath(abs: string): boolean {
    if (/^\/+$/.test(abs)) return true;
    if (/^\/(?:usr|etc|System|private\/etc|bin|sbin|opt\/homebrew|var|Library|Applications)(?:\/|$)/.test(abs)) return true;
    if (abs === HOME || abs === HOME + '/') return true;
    for (const dir of PROTECTED_HOME_DIRS) {
        const prefix = `${HOME}/${dir}`;
        if (abs === prefix || abs.startsWith(prefix + '/')) return true;
    }
    return false;
}

export function isProtectedPath(p: string): boolean {
    if (/^~\/?$/.test(p) || /^\$\{?HOME\}?\/?$/.test(p) || /^\/+$/.test(p)) return true;
    if (/^~\/\*$/.test(p) || /^\$\{?HOME\}?\/\*$/.test(p)) return true;
    if (/^\/\*/.test(p) || /^\.\.(?:\/|$)/.test(p)) return true;
    return isProtectedAbsolutePath(normalizePath(p));
}

export function isSafePath(p: string): boolean {
    const normalized = normalizePath(p);
    return SAFE_PATH_PATTERNS.some(pat => pat.test(normalized));
}

// ── AST helpers ──────────────────────────────────────────────────────────────

/**
 * Walk an unbash AST node and collect every Command node bash could run: in a
 * list, pipeline, condition (`if`/`while`/`until`), case arm, loop, function,
 * group or coproc, and inside any `$(…)`, backticks or `<(…)` wherever a word
 * can hold one: a command name, argument, assignment value or array element,
 * redirect target, unquoted heredoc body, `${x:-…}` operand, `[[ ]]` operand,
 * `$(( ))`, `(( ))` or case subject.
 */
export function walkCommandNodes(node: any, out: any[] = []): any[] {
    if (!node || typeof node !== 'object') return out;
    switch (node.type) {
        case 'Command':
            out.push(node);
            hostCommands.push(node);
            try {
                walkPartsForSubstitutions(node.name, out);
                for (const s of (node.suffix || [])) walkPartsForSubstitutions(s, out);
                for (const p of (node.prefix || [])) {
                    walkPartsForSubstitutions(p?.value, out);
                    for (const w of (p?.array || [])) walkPartsForSubstitutions(w, out);
                }
                walkRedirectsForCommands(node.redirects, out);
            } finally {
                hostCommands.pop();
            }
            return out;
        case 'Statement':
            walkCommandNodes(node.command, out);
            walkRedirectsForCommands(node.redirects, out);
            return out;
        case 'If':
        case 'While':
            walkCommandNodes(node.clause, out);
            walkCommandNodes(node.then, out);
            walkCommandNodes(node.body, out);
            walkCommandNodes(node.else, out);
            return out;
        case 'Case':
            walkPartsForSubstitutions(node.word, out);
            for (const item of (node.items || [])) {
                for (const w of (item?.pattern || [])) walkPartsForSubstitutions(w, out);
                walkCommandNodes(item?.body, out);
            }
            return out;
        case 'TestCommand':
            walkTestExpression(node.expression, out);
            return out;
        case 'ArithmeticCommand':
            collectCommandsInText(String(node.body ?? ''), out);
            return out;
        case 'ArithmeticFor':
            for (const e of [node.initialize, node.test, node.update]) walkArithmeticExpression(e, out);
            walkCommandNodes(node.body, out);
            return out;
        default:
            for (const w of (node.wordlist || [])) walkPartsForSubstitutions(w, out);
            for (const child of (node.commands || [])) walkCommandNodes(child, out);
            walkCommandNodes(node.body, out);
            walkCommandNodes(node.command, out);
            walkRedirectsForCommands(node.redirects, out);
            return out;
    }
}

// Command nodes found inside a substitution. unbash gives them offsets relative
// to the substitution, so they must not be matched against top-level offsets.
const NESTED_COMMAND_NODES = new WeakSet<object>();
// The substitution script each nested command node sits directly in.
const SUBSTITUTION_OF = new WeakMap<object, object>();
// The outermost command whose words hold each substitution script; its offset is where the substitution runs.
const SUBSTITUTION_HOST = new WeakMap<object, any>();
// Each substitution script's own text, which its nested offsets index.
const SUBSTITUTION_TEXT = new WeakMap<object, string>();
// Substitutions per command line whose variables are expanded against their own text; past it only the host's apply.
const SUBSTITUTION_VIEWS_MAX = 16;
const hostCommands: any[] = [];

function addNestedCommands(script: any, commands: any[]): void {
    if (script && typeof script === 'object' && hostCommands.length && !SUBSTITUTION_HOST.has(script)) SUBSTITUTION_HOST.set(script, hostCommands[0]);
    for (const inner of walkCommandNodes(script)) {
        // A node a deeper substitution already claimed sits directly in that one, not in this script.
        if (!NESTED_COMMAND_NODES.has(inner)) {
            NESTED_COMMAND_NODES.add(inner);
            if (script && typeof script === 'object') SUBSTITUTION_OF.set(inner, script);
        }
        commands.push(inner);
    }
}

/**
 * Give each SQL client inside a `$(…)` what the pipeline it heads in that substitution feeds it, then drop every nested
 * command's offset: offsets there are relative to the substitution, so the top-level map can neither hold nor be
 * matched against them. Only the substitution's own pipelines are read (by node, not offset), so each is visited once.
 */
function traceSubstitutionPipes(nested: Array<[any, ResolvedCommand]>, command: string): void {
    const byNode = new Map<any, ResolvedCommand>(nested);
    let views = 0;
    const inSub = new Map<object, ResolvedCommand[]>();
    for (const [n, c] of nested) {
        const owner = SUBSTITUTION_OF.get(n);
        if (!owner) continue;
        const list = inSub.get(owner);
        if (list) list.push(c);
        else inSub.set(owner, [c]);
    }
    const done = new Set<object>();
    for (const [node, cmd] of nested) {
        if (!SQL_CLIS[cmd.name] && cmd.name !== 'snow') continue;
        const sub: any = SUBSTITUTION_OF.get(node);
        if (!sub || done.has(sub)) continue;
        done.add(sub);
        const hostPos = SUBSTITUTION_HOST.get(sub)?.pos;
        const text = SUBSTITUTION_TEXT.get(sub);
        // Variables set inside the substitution expand against its own text, at the emitter's own offset.
        const withinCap = ++views <= SUBSTITUTION_VIEWS_MAX;
        const local = text && withinCap
            ? ({ writes: [], replaced: [], pipedInto: new Map(), cds: [], links: new Map(), command: text } as ScriptContext)
            : null;
        const hostView = typeof hostPos === 'number' && withinCap
            ? ({ writes: [], replaced: [], pipedInto: new Map(), cds: [], links: new Map(), command: command.slice(0, hostPos) } as ScriptContext)
            : null;
        // A client's own words expand like an emitter's: against the substitution's text, and against the line before it
        // unless the substitution assigns the variable first.
        for (const c of inSub.get(sub) ?? []) {
            if ((!SQL_CLIS[c.name] && c.name !== 'snow') || !holdsVariable(c)) continue;
            if (!withinCap) {
                c.expandAs = null;
                continue;
            }
            c.expandAs = [];
            if (local && c.pos !== undefined) c.expandAs.push({ ...c, script: local });
            if (hostView && typeof hostPos === 'number' && !assignsInside(text?.slice(0, c.pos ?? 0), c)) {
                c.expandAs.push({ ...c, pos: hostPos, argsAreValues: true, script: hostView });
            }
        }
        // A relative `cd`/`pushd` earlier in the substitution moves where its `cat` files are read from.
        const catDir = new Map<ResolvedCommand, string>();
        let dir: string | null | undefined;
        for (const c of inSub.get(sub) ?? []) {
            if (typeof dir === 'string') catDir.set(c, dir);
            if (c.name !== 'cd' && c.name !== 'pushd') continue;
            const target = c.args.length === 1 && !/[$`*?]|^[+-]/.test(c.args[0]) ? c.args[0] : null;
            dir = target === null || dir === null ? null : target.startsWith('/') ? target : join(dir ?? '', target);
        }
        // A `cd` may fail and the shell runs on, so a relative file may be read from either directory.
        const catFilesOf = (up: ResolvedCommand) => {
            const at = catDir.get(up);
            return catOperands(up).flatMap(f => (at && !f.startsWith('/') ? [join(at, f), f] : [f]));
        };
        const pipelines: any[] = [];
        pipelinesIn(sub, pipelines, 0);
        for (const pipeline of pipelines) {
            const stages = pipeline.commands || [];
            for (let i = 1; i < stages.length; i++) {
                const input: PipedInput = { texts: [], catFiles: [], from: [], textFrom: [], emitters: [] };
                for (const up of commandsIn(stages[i - 1], 0).map(n => byNode.get(n)).filter((c): c is ResolvedCommand => !!c)) {
                    if (!TEXT_EMITTERS.has(up.name) || up.stdoutFiles?.length) continue;
                    input.texts.push(...emittedText(up));
                    if (up.name === 'cat') input.catFiles.push(...catFilesOf(up));
                    if (up.pipedInput) (up.name === 'cat' || up.name === 'tee' ? input.from! : input.textFrom!).push(up.pipedInput);
                    if (!holdsVariable(up)) continue;
                    // Past the view cap its variables can't be expanded, so what it prints is unknown.
                    if (!withinCap) input.unknown = true;
                    // Variables set before the substitution expand where the command holding it starts, read from the
                    // line up to there (the full line's view counts any assignment inside a substitution as unknown),
                    // unless the substitution assigns them itself first, which shadows the outer value.
                    if (hostView && typeof hostPos === 'number' && !assignsInside(text?.slice(0, up.pos ?? 0), up)) {
                        input.emitters!.push({ ...up, pos: hostPos, argsAreValues: true, script: hostView });
                    }
                    if (local && up.pos !== undefined) input.emitters!.push({ ...up, script: local });
                }
                for (const down of commandsIn(stages[i], 0).map(n => byNode.get(n)).filter((c): c is ResolvedCommand => !!c)) {
                    down.pipedInput = down.pipedInput ? { texts: [], catFiles: [], from: [down.pipedInput, input] } : input;
                }
            }
        }
    }
    for (const [, cmd] of nested) delete cmd.pos;
}

/** The substitution text before `cmd` assigns a variable its words reference. */
function assignsInside(text: string | undefined, cmd: ResolvedCommand): boolean {
    if (!text) return false;
    const names = [...cmd.args, ...(cmd.stdinExpanded ?? []).map(w => w.plain)].flatMap(t => [...t.matchAll(/\$\{?([A-Za-z_]\w*)/g)].map(m => m[1]));
    return names.some(name => new RegExp(`(?:^|[\\s;&|(])(?:export\\s+|local\\s+|declare\\s+)?${name}=`).test(text));
}

/** The command nodes a pipeline stage runs: itself, or those inside a group, subshell or compound stage. */
function commandsIn(node: any, depth: number, out: any[] = []): any[] {
    if (!node || typeof node !== 'object' || depth > PIPE_NESTING_MAX) return out;
    if (Array.isArray(node)) {
        for (const child of node) commandsIn(child, depth, out);
        return out;
    }
    if (node.type === 'Command') {
        out.push(node);
        return out;
    }
    for (const child of [node.commands, node.command, node.clause, node.then, node.else, node.body]) commandsIn(child, depth + 1, out);
    for (const item of node.items || []) commandsIn(item?.body, depth + 1, out);
    return out;
}

/** Every pipeline in a substitution's own command lists, including those inside if/loop/case bodies and groups. */
function pipelinesIn(node: any, out: any[], depth: number): void {
    if (!node || typeof node !== 'object' || depth > PIPE_NESTING_MAX) return;
    if (Array.isArray(node)) {
        for (const child of node) pipelinesIn(child, out, depth);
        return;
    }
    // A pipeline's compound stages can hold pipelines of their own (`… | { cat f | psql; }`), so keep descending.
    if (node.type === 'Pipeline') out.push(node);
    if (node.type === 'Command') return;
    for (const child of [node.commands, node.command, node.clause, node.then, node.else, node.body]) pipelinesIn(child, out, depth + 1);
    for (const item of node.items || []) pipelinesIn(item?.body, out, depth + 1);
}

/** Walk a word's parts (computed lazily by unbash) to find the commands inside `$(…)`, backticks and `<(…)` */
export function walkPartsForSubstitutions(node: any, commands: any[]): void {
    if (!node || typeof node !== 'object') return;
    if (['CommandExpansion', 'ProcessSubstitution', 'CommandSubstitution', 'Backtick'].includes(node.type)) {
        const sub = node.script ?? node.body ?? node.command;
        const text = typeof node.text === 'string' ? node.text : '';
        if (sub && typeof sub === 'object' && text) SUBSTITUTION_TEXT.set(sub, text.startsWith('`') ? text.slice(1, -1) : text.slice(2, -1));
        addNestedCommands(sub, commands);
    }
    if (node.type === 'ArithmeticExpansion') collectCommandsInText(String(node.text ?? ''), commands);
    if (node.type === 'ParameterExpansion') {
        walkPartsForSubstitutions(node.operand, commands);
        walkPartsForSubstitutions(node.slice?.offset, commands);
        walkPartsForSubstitutions(node.slice?.length, commands);
        walkPartsForSubstitutions(node.replace?.pattern, commands);
        walkPartsForSubstitutions(node.replace?.replacement, commands);
    }
    for (const part of (node.parts || [])) {
        walkPartsForSubstitutions(part, commands);
    }
}

function walkRedirectsForCommands(redirects: any, commands: any[]): void {
    for (const r of (redirects || [])) {
        walkPartsForSubstitutions(r?.target, commands);
        // An unquoted heredoc body is expanded like a double-quoted word.
        if ((r?.operator === '<<' || r?.operator === '<<-') && !r.heredocQuoted) {
            collectCommandsInText(String(r.content ?? ''), commands);
        }
    }
}

function walkTestExpression(expr: any, commands: any[]): void {
    if (!expr || typeof expr !== 'object') return;
    walkPartsForSubstitutions(expr.operand?.type ? null : expr.operand, commands);
    walkPartsForSubstitutions(expr.left?.type ? null : expr.left, commands);
    walkPartsForSubstitutions(expr.right?.type ? null : expr.right, commands);
    for (const sub of [expr.operand, expr.left, expr.right, expr.expression]) {
        if (sub?.type) walkTestExpression(sub, commands);
    }
}

function walkArithmeticExpression(expr: any, commands: any[]): void {
    if (!expr || typeof expr !== 'object') return;
    if (expr.type === 'ArithmeticWord') collectCommandsInText(String(expr.value ?? ''), commands);
    for (const sub of [expr.left, expr.right, expr.operand, expr.test, expr.consequent, expr.alternate, expr.expression]) {
        walkArithmeticExpression(sub, commands);
    }
}

/**
 * Commands inside every `$(…)` and backtick span of raw text that bash expands
 * but unbash leaves unparsed: an unquoted heredoc body, `$(( ))`, `(( ))`.
 * Each span is parsed as its own script.
 */
function collectCommandsInText(text: string, commands: any[]): void {
    if (!text.includes('$(') && !text.includes('`')) return;
    for (const inner of substitutionSpans(text)) {
        try {
            addNestedCommands(parseShell(inner), commands);
        } catch (e) {
            if (e instanceof ShellParseError) unreadScript ??= e;
            // An unparsable span cannot be inspected; its text still reaches the regex fallback below, and each
            // substitution inside it is read on its own.
            commands.push(...fallbackExtract(inner).map(c => ({ __resolved: c })));
            collectCommandsInText(inner, commands);
        }
    }
}

/**
 * Where the inner text of each `$(…)` (not `$((`) and backtick span in `text` starts and ends, outermost first. With
 * `quoted`, `text` is a shell word, and nothing inside its single quotes is a substitution.
 */
function substitutionRanges(text: string, quoted = false): Array<[number, number]> {
    const ranges: Array<[number, number]> = [];
    let double = false;
    for (let i = 0; i < text.length; i++) {
        if (text[i] === '\\') { i++; continue; }
        if (quoted && text[i] === '"') { double = !double; continue; }
        if (quoted && text[i] === "'" && !double) {
            const close = text.indexOf("'", i + 1);
            if (close < 0) break;
            i = close;
            continue;
        }
        if (text[i] === '`') {
            const close = text.indexOf('`', i + 1);
            if (close === -1) break;
            ranges.push([i + 1, close]);
            i = close;
            continue;
        }
        if (text[i] === '$' && text[i + 1] === '(') {
            if (text[i + 2] === '(') { i += 2; continue; }
            const close = substitutionClose(text, i + 2);
            // Text bash's reading can't place is checked whole, to its end, rather than skipped.
            if (close < 0 || close >= text.length) {
                ranges.push([i + 2, text.length]);
                break;
            }
            ranges.push([i + 2, close]);
            i = close;
        }
    }
    return ranges;
}

/** The inner text of each `$(…)` (not `$((`) and backtick span in `text`, outermost first. */
function substitutionSpans(text: string): string[] {
    return substitutionRanges(text).map(([start, end]) => text.slice(start, end));
}

/** Split an `env -S` string into words the way GNU env does: whitespace and
 *  `\_` separate, quotes group, `\c` and a word-initial `#` end the string.
 *  Null for what cannot be resolved statically (`$` expansion, an unknown
 *  escape): the caller must then refuse rather than guess. */
function splitEnvString(text: string): string[] | null {
    const words: string[] = [];
    let word = '';
    let inWord = false;
    let quote: '"' | "'" | null = null;
    const ESCAPED: Record<string, string> = { t: '\t', n: '\n', v: '\v', f: '\f', r: '\r' };
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (ch === '\\') {
            const next = text[++i];
            if (next === undefined) return null;
            if (quote === "'") {
                if (next === '\\' || next === "'") word += next; else word += ch + next;
                continue;
            }
            if (next === 'c') break;
            if (next === '_') {
                if (quote === '"') { word += ' '; continue; }
                if (inWord) { words.push(word); word = ''; inWord = false; }
                continue;
            }
            if (next in ESCAPED) word += ESCAPED[next];
            else if ('\\"\'#$ '.includes(next)) word += next;
            else return null;
            inWord = true;
            continue;
        }
        if (quote === "'") {
            if (ch === "'") quote = null; else word += ch;
            continue;
        }
        if (ch === '$') return null;
        if (quote === '"') {
            if (ch === '"') quote = null; else word += ch;
            continue;
        }
        if (ch === '"' || ch === "'") { quote = ch; inWord = true; continue; }
        if (ch === '#' && !inWord) break;
        if (/\s/.test(ch)) {
            if (inWord) { words.push(word); word = ''; inWord = false; }
            continue;
        }
        word += ch;
        inWord = true;
    }
    if (quote) return null;
    if (inWord) words.push(word);
    return words;
}

/**
 * The command a wrapper chain finally runs (sudo, env, nice, timeout, exec, npx, pnpm exec, …), with the env
 * assignments and `env -C` directory picked up on the way. Shared by the top-level resolver and by the commands
 * xargs and find -exec run, so a wrapper is unwrapped the same way wherever it appears.
 */
export function stripWrappers(word: string, rest: string[]): { name: string; args: string[]; env: string[]; chdir?: string } {
    let name = commandName(word);
    let args = rest;
    let chdir: string | undefined;
    const env: string[] = [];
    // Resolve through wrapper commands
    while (WRAPPERS.has(name) && args.length > 0) {
        let skip = 0;

        if (name === 'sudo') {
            // Skip flags. A short option (or cluster such as `-nu`) ending in a value-taking letter consumes the next
            // word; `--opt=value` forms are one word.
            while (skip < args.length && args[skip].startsWith('-') && args[skip] !== '--') {
                const dir = sudoChdir(args[skip], args[skip + 1]);
                if (dir !== undefined) chdir = chdir === undefined || dir.startsWith('/') ? dir : `${chdir}/${dir}`;
                skip += optionWords(args[skip], 'aCcDghpRrTtUu', SUDO_LONG_VALUE_OPTIONS, SUDO_LONG_FLAGS);
            }
            if (args[skip] === '--') skip += 1;
            // `sudo [options] [VAR=value]... command`, like env.
            while (skip < args.length && /^\w+=/.test(args[skip])) env.push(args[skip++]);
        } else if (name === 'env') {
            // Skip flags and VAR=val assignments, keeping the assignments.
            // `-u NAME` and `-C DIR` take the next argument; `-S STRING` IS the
            // command line, split on whitespace.
            while (skip < args.length && (args[skip].startsWith('-') || /^\w+=/.test(args[skip]))) {
                const a = args[skip];
                if (/^\w+=/.test(a)) env.push(a);
                if (a === '-S' || a === '--split-string' || /^(?:-S.|--split-string=)/.test(a)) {
                    const inline = a.startsWith('--split-string=') ? a.slice('--split-string='.length)
                        : a.length > 2 && a.startsWith('-S') ? a.slice(2) : null;
                    const words = splitEnvString(inline ?? args[skip + 1] ?? '');
                    if (words === null) {
                        // Unresolvable: refuse it the way eval is refused.
                        name = 'eval';
                        args = [];
                        break;
                    }
                    args = [...args.slice(0, skip), ...words, ...args.slice(skip + (inline === null ? 2 : 1))];
                    continue;
                }
                const dir = a === '-C' || a === '--chdir' ? args[skip + 1]
                    : a.startsWith('--chdir=') ? a.slice('--chdir='.length)
                    : /^-C./.test(a) ? a.slice(2) : undefined;
                if (dir !== undefined) chdir = chdir === undefined || dir.startsWith('/') ? dir : `${chdir}/${dir}`;
                skip += a === '-u' || a === '--unset' || a === '-C' || a === '--chdir' ? 2 : 1;
            }
        } else if (name === 'nice') {
            while (skip < args.length && args[skip].startsWith('-') && args[skip] !== '--') {
                skip += args[skip] === '-n' || args[skip] === '--adjustment' ? 2 : 1;
            }
            if (args[skip] === '--') skip += 1;
        } else if (name === 'timeout' || name === 'gtimeout') {
            while (skip < args.length && args[skip].startsWith('-') && args[skip] !== '--') {
                skip += optionWords(args[skip], 'ks', TIMEOUT_LONG_VALUE_OPTIONS, TIMEOUT_LONG_FLAGS);
            }
            if (args[skip] === '--') skip += 1;
            skip += 1;
        } else if (name === 'command' || name === 'builtin') {
            while (skip < args.length && args[skip].startsWith('-') && args[skip] !== '--') skip += 1;
            if (args[skip] === '--') skip += 1;
        } else if (name === 'pnpm' || name === 'yarn') {
            // Only `exec`/`dlx` run an arbitrary command. `pnpm run <script>`
            // executes a package.json script whose body is not on this command
            // line, so there is nothing here to resolve — leave it alone.
            while (skip < args.length && args[skip].startsWith('-')) skip += 1;
            if (!(skip < args.length && (args[skip] === 'exec' || args[skip] === 'dlx'))) break;
            skip += 1;
        } else if (name === 'exec') {
            // `exec -a NAME` sets argv[0]; -c and -l take nothing, and the three cluster (`-ca NAME`).
            while (skip < args.length && args[skip].startsWith('-') && args[skip] !== '--') {
                skip += optionWords(args[skip], 'a');
            }
            if (args[skip] === '--') skip += 1;
        } else if (name === 'onecli') {
            // `onecli run [options] [--] <command>` runs the command with credentials injected; nothing else does.
            // onecli takes the first word that is not one of its own options as the command, `--` or not.
            if (args[0] !== 'run') break;
            const split = args.indexOf('--');
            if (split >= 0) skip = split + 1;
            else {
                skip = 1;
                while (skip < args.length && args[skip].startsWith('-')) skip += args[skip] === '--agent' || args[skip] === '--gateway' ? 2 : 1;
            }
        } else if (name === 'npx' || name === 'bunx') {
            // The command follows the flags; -p/--package takes a value.
            while (skip < args.length && args[skip].startsWith('-')) {
                skip += args[skip] === '-p' || args[skip] === '--package' ? 2 : 1;
            }
        } else if (name === 'stdbuf') {
            // -i/-o/-e MODE (and --input/--output/--error) take a value.
            while (skip < args.length && args[skip].startsWith('-') && args[skip] !== '--') {
                skip += optionWords(args[skip], 'ioe', new Set(['--input', '--output', '--error']));
            }
            if (args[skip] === '--') skip += 1;
        } else if (name === 'setsid') {
            while (skip < args.length && args[skip].startsWith('-') && args[skip] !== '--') skip += 1;
            if (args[skip] === '--') skip += 1;
        } else if (name === 'nohup' || name === 'time') {
            // GNU time's -o FILE and -f FORMAT (and --output/--format) take the next word.
            while (skip < args.length && args[skip].startsWith('-') && args[skip] !== '--') {
                skip += name === 'time' ? optionWords(args[skip], 'of', new Set(['--output', '--format']), new Set(['--append', '--verbose', '--portability', '--quiet'])) : 1;
            }
            if (args[skip] === '--') skip += 1;
        }

        if (skip >= args.length) break;

        name = commandName(args[skip]);
        args = args.slice(skip + 1);
    }
    return { name, args, env, ...(chdir !== undefined ? { chdir } : {}) };
}

const BRACE_EXPANSION_MAX = 1024;

/**
 * The words bash makes of `text` by brace expansion (`{a,b}`, `{1..3}`, `x{a,b}y`, nested), still quoted; null when
 * it would make more than BRACE_EXPANSION_MAX. Quoted, escaped and `${` braces are left alone, as bash leaves them.
 */
function braceExpand(text: string): string[] | null {
    const out: string[] = [];
    const walk = (s: string): boolean => {
        for (let i = 0; i < s.length; i++) {
            const c = s[i];
            if (c === '\\') { i++; continue; }
            if (c === "'") { i = s.indexOf("'", i + 1); if (i < 0) break; continue; }
            if (c === '"') { for (i++; i < s.length && s[i] !== '"'; i++) if (s[i] === '\\') i++; continue; }
            if (c !== '{' || s[i - 1] === '$') continue;
            const commas: number[] = [];
            let depth = 0, end = -1;
            for (let j = i + 1; j < s.length && end < 0; j++) {
                const d = s[j];
                if (d === '\\') { j++; continue; }
                if (d === "'") { j = s.indexOf("'", j + 1); if (j < 0) break; continue; }
                if (d === '"') { for (j++; j < s.length && s[j] !== '"'; j++) if (s[j] === '\\') j++; continue; }
                if (d === '{' && s[j - 1] !== '$') depth++;
                else if (d === '}') { if (depth === 0) end = j; else depth--; }
                else if (d === ',' && depth === 0) commas.push(j);
            }
            if (end < 0) break;
            const inner = s.slice(i + 1, end);
            let alts: string[] | null = null;
            if (commas.length) {
                alts = [];
                let from = i + 1;
                for (const k of [...commas, end]) { alts.push(s.slice(from, k)); from = k + 1; }
            } else {
                const m = inner.match(/^(-?\d+|[A-Za-z])\.\.(-?\d+|[A-Za-z])(?:\.\.(-?\d+))?$/);
                const numeric = m && /\d/.test(m[1]) && /\d/.test(m[2]);
                if (m && (numeric || (/^[A-Za-z]$/.test(m[1]) && /^[A-Za-z]$/.test(m[2])))) {
                    const a = numeric ? Number(m[1]) : m[1].charCodeAt(0), b = numeric ? Number(m[2]) : m[2].charCodeAt(0);
                    if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || !Number.isSafeInteger(Number(m[3] ?? 1))) return false;
                    const step = Math.abs(Number(m[3] ?? 1)) || 1;
                    if (Math.abs(b - a) / step >= BRACE_EXPANSION_MAX) return false;
                    const width = numeric && /^-?0\d/.test(m[1] + ' ' + m[2]) ? Math.max(m[1].length, m[2].length) : 0;
                    alts = [];
                    for (let v = a; a <= b ? v <= b : v >= b; v += a <= b ? step : -step) {
                        alts.push(numeric ? (v < 0 ? '-' + String(-v).padStart(width - 1, '0') : String(v).padStart(width, '0')) : String.fromCharCode(v));
                    }
                }
            }
            if (!alts) continue;
            const pre = s.slice(0, i), post = s.slice(end + 1);
            for (const alt of alts) if (!walk(pre + alt + post)) return false;
            return true;
        }
        out.push(s);
        return out.length <= BRACE_EXPANSION_MAX;
    };
    return walk(text) ? out : null;
}

/** A word as the arguments bash passes for it: brace-expanded, then unquoted. Null when expansion is too large to follow. */
function wordArgs(word: any): string[] | null {
    // The parser marks only some brace expansions (not one holding quotes), so every word with a `{` is tried.
    const text = String(word?.text ?? '');
    if (!text.includes('{')) return [wordValue(word)];
    const words = braceExpand(text);
    if (words && words.length === 1 && words[0] === text) return [wordValue(word)];
    // An unquoted empty alternative makes no word, as in bash; a quoted one (`''`) still does.
    return words && words.filter(w => w !== '').map(w => shellUnquote(w));
}

/** Resolve a Command AST node: strip wrapper commands, extract name + args */
export function resolveCommand(node: any): ResolvedCommand | null {
    if (!node.name) return null;

    const env: string[] = (node.prefix || [])
        .filter((p: any) => p?.type === 'Assignment' && typeof p.name === 'string')
        .map((p: any) => `${p.name}=${p.value?.value ?? p.value?.text ?? ''}`);
    const expanded = [node.name, ...(node.suffix || [])].map(wordArgs);
    // Bash runs what brace expansion makes, the command name included; past the cap it is refused the way eval is.
    const blocked = expanded.some(w => w === null);
    const words = blocked ? ['eval'] : (expanded as string[][]).flat();
    const first = blocked || expanded[0]!.length !== 1 || expanded[0]![0] !== wordValue(node.name) ? words[0] ?? '' : node.name.value || '';
    const stripped = stripWrappers(first, words.slice(1));
    const { name, args, chdir } = stripped;
    env.push(...stripped.env);

    // Check for input redirects (<<, <<<) on the original Command node
    const hasInputRedirect = (node.redirects || []).some((r: any) =>
        ['<<', '<<<', '<<-'].includes(r.operator)
    );
    const stdinTexts: string[] = [];
    const stdinExpanded: ExpandableWord[] = [];
    const stdinFiles: string[] = [];
    const stdoutFiles: string[] = [];
    let stdoutLast: string | undefined;
    const outputs: any[] = [];
    const inputs: any[] = [];
    for (const r of (node.redirects || [])) {
        const onStdout = r?.fileDescriptor === undefined || r?.fileDescriptor === 1;
        if (onStdout && /^(?:>|>>|>\||&>|&>>|<>|>&)$/.test(r?.operator ?? '')) outputs.push(r);
        if (/^(?:<<|<<-|<<<|<|<>)$/.test(r?.operator ?? '')) inputs.push(r);
        if (['>', '>>', '>|', '&>', '&>>'].includes(r?.operator) && onStdout) {
            stdoutFiles.push(wordValue(r.target));
            stdoutLast = wordValue(r.target);
        }
        if (r?.operator === '<>' && r?.fileDescriptor === 1) stdoutLast = wordValue(r.target);
        if (r?.operator === '>&' && onStdout) {
            const target = wordValue(r.target);
            stdoutLast = /^(?:\d+|-)$/.test(target) ? `&${target}` : target;
        }
        if (r?.operator === '<<' || r?.operator === '<<-') {
            stdinTexts.push(String(r.content ?? ''));
            if (!r.heredocQuoted) stdinExpanded.push(heredocBodyWord(String(r.content ?? '')));
        } else if (r?.operator === '<<<') {
            stdinTexts.push(wordValue(r.target));
            if (!String(r.target?.text ?? '').startsWith("'")) stdinExpanded.push({ ...heredocWord(wordValue(r.target)), span: [r.target?.pos, r.target?.end] });
        }
        else if (r?.operator === '<' || r?.operator === '<>') stdinFiles.push(wordValue(r.target));
    }

    // Reconstruct raw text for error messages
    const rawParts = [node.name.text || node.name.value, ...(node.suffix || []).map((s: any) => s.text || s.value)];

    return {
        name,
        args,
        raw: rawParts.join(' '),
        env,
        ...(chdir !== undefined ? { chdir } : {}),
        hasInputRedirect,
        pos: typeof node.pos === 'number' ? node.pos : undefined,
        ...(stdinTexts.length ? { stdinTexts } : {}),
        ...(stdinExpanded.length ? { stdinExpanded } : {}),
        ...(stdinFiles.length ? { stdinFiles } : {}),
        ...(stdoutFiles.length ? { stdoutFiles } : {}),
        ...(stdoutLast !== undefined ? { stdoutLast } : {}),
        ...(outputs.length === 1 && (outputs[0].operator === '>' || outputs[0].operator === '>|') ? { stdoutReplaced: wordValue(outputs[0].target) } : {}),
        ...(inputs.length === 1 && inputs[0].operator === '<<' && inputs[0].heredocQuoted && (inputs[0].fileDescriptor === undefined || inputs[0].fileDescriptor === 0)
            ? { quotedHeredoc: String(inputs[0].content ?? '') } : {}),
    };
}

/**
 * A word's value with its quotes removed. unbash leaves a multi-line quoted word
 * unsplit, quotes included, so `"select 1;\ndrop table t"` would otherwise reach
 * the SQL scanner as one quoted identifier and hide the DROP.
 */
function wordValue(word: any): string {
    const value = String(word?.value ?? word?.text ?? '');
    return typeof word?.text === 'string' && word.text === value && /['"\\]/.test(value) ? shellUnquote(value) : value;
}

/**
 * A command name as bash runs it. Bash drops an unquoted backslash before looking the name up, so `\rm` (the usual way
 * to skip an `rm -i` alias) and `r\m` both run `rm`, and a backslash-newline joins the lines; the parser leaves both in.
 */
function unescapeCommandWord(word: string): string {
    return word.replace(/\\\n/g, '').replace(/\\(.)/gs, '$1');
}

/** A command word as the rules match it: unescaped, and by basename, so `/bin/rm`, `/opt/homebrew/bin/rm` and `\rm` are all `rm`. */
export function commandName(word: string): string {
    return unescapeCommandWord(word).replace(/^.*\//, '');
}

/** The directory a sudo option word sets with `-D DIR`, `-DDIR`, a cluster ending in D, or `--chdir[=DIR]`. */
function sudoChdir(arg: string, next: string | undefined): string | undefined {
    if (arg.startsWith('--')) {
        const [name, value] = arg.includes('=') ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg, next];
        return name.length > 4 && '--chdir'.startsWith(name) ? value : undefined;
    }
    const at = [...arg.slice(1)].findIndex(c => 'aCcDghpRrTtUu'.includes(c)) + 1;
    if (at === 0 || arg[at] !== 'D') return undefined;
    return at === arg.length - 1 ? next : arg.slice(at + 1);
}

const TIMEOUT_LONG_VALUE_OPTIONS = new Set(['--signal', '--kill-after']);
const TIMEOUT_LONG_FLAGS = new Set(['--preserve-status', '--foreground', '--verbose']);
const SUDO_LONG_FLAGS = new Set(['--login', '--preserve-env', '--non-interactive', '--background', '--shell', '--stdin',
    '--set-home', '--edit', '--list', '--validate', '--remove-timestamp', '--reset-timestamp', '--askpass', '--bell',
    '--help', '--version']);
const SUDO_LONG_VALUE_OPTIONS = new Set(['--user', '--group', '--close-from', '--chdir', '--host', '--prompt', '--chroot',
    '--role', '--type', '--command-timeout', '--other-user', '--auth-type', '--login-class']);

// `--eof[=END]` takes its value only attached, so a bare `--eof` is a flag.
// `--max-lines[=N]`, `--eof[=END]` and `--replace[=R]` take a value only when attached.
const XARGS_LONG_VALUE_OPTIONS = new Set(['--arg-file', '--delimiter', '--max-args', '--max-procs', '--max-chars',
    '--process-slot-var']);
const XARGS_LONG_FLAGS = new Set(['--null', '--interactive', '--no-run-if-empty', '--verbose', '--exit', '--open-tty',
    '--show-limits', '--max-lines', '--eof', '--replace', '--help', '--version']);

/**
 * How many words a command's option takes, read the way getopt does: in a short cluster such as `-0a` or `-nu`, the
 * first letter in `valueLetters` takes the rest of the word as its value (`-uroot`), or the next word when it is last.
 */
function optionWords(arg: string, valueLetters: string, longValueOptions?: Set<string>, longFlags?: Set<string>): 1 | 2 {
    if (arg.startsWith('--')) {
        // getopt_long takes an exact name first (`--login` is not `--login-class`), then any unambiguous abbreviation
        // (`--arg-f`); a prefix of a value-taking option takes one.
        if (arg.includes('=') || !longValueOptions || longFlags?.has(arg)) return 1;
        if (longValueOptions.has(arg)) return 2;
        return [...longValueOptions].some(o => o.startsWith(arg) && arg.length > 2) ? 2 : 1;
    }
    for (let i = 1; i < arg.length; i++) {
        if (valueLetters.includes(arg[i])) return i === arg.length - 1 ? 2 : 1;
    }
    return 1;
}

/** The command xargs runs and its arguments, past xargs's own options (`-0`, `-I{}`, `-n 1`, `--max-procs=4`, …). */
function xargsCommand(args: string[]): string[] {
    let i = 0;
    while (i < args.length && args[i].startsWith('-')) {
        const a = args[i];
        if (a === '--') return args.slice(i + 1);
        i += optionWords(a, 'adEIJLnPRsS', XARGS_LONG_VALUE_OPTIONS, XARGS_LONG_FLAGS);
    }
    return args.slice(i);
}

const RUNS_RM = 'runs rm';

/**
 * Why the command xargs or find -exec runs is blocked, or null. A shell it runs with `-c` is judged by the commands
 * in its script, not refused outright as a top-level `sh -c` is: `xargs -I{} sh -c 'grep … {}'` is routine, while
 * `xargs sh -c 'rm "$@"'` still deletes.
 */
function innerHardBlock(inner: ResolvedCommand | null): string | null {
    const steps = innerSteps(inner);
    if (steps === RUNS_VARIABLE) return RUNS_VARIABLE;
    for (const cmd of steps) {
        const reason = cmd.name === 'rm' ? RUNS_RM : checkHardBlock(cmd);
        if (reason) return reason;
    }
    return null;
}

/**
 * The commands `inner` runs: itself, or the commands of the script it runs as a shell with `-c`. With `appended`,
 * xargs adds the words it reads after the written ones, so a positional parameter past them reads as `{}`.
 */
function innerSteps(inner: ResolvedCommand | null, appended = false): ResolvedCommand[] | typeof RUNS_VARIABLE {
    if (!inner) return [];
    const script = SHELLS.has(inner.name) ? shellScript(inner.name, inner.args) : null;
    if (!script) return [inner];
    const steps: ResolvedCommand[] = [];
    for (const nested of extractCommands(script.text)) {
        // A command taken from a parameter is whatever xargs reads from input or find matches, which cannot be known.
        if (nested.name.includes('$')) return RUNS_VARIABLE;
        const args = expandPositional(inner.name, nested.args, inner.args.slice(script.rest), appended);
        const step = args ? { ...nested, args } : nested;
        // A command the script runs starts in the shell's own directory (an `env -C` wrapper on the shell).
        steps.push(inner.chdir !== undefined && step.chdir === undefined ? { ...step, chdir: inner.chdir } : step);
    }
    return steps;
}

// The word that stands for what xargs reads or find matches, wherever it lands in the command they run: xargs's
// replace string, find's `{}`, and the words xargs appends all become it.
const FILLED = '{}';
// xargs appends any number of words, so its tail is several: enough for the values a wrapper's written options still
// take (`timeout -s`, `env -C`, `sudo -u`) and then the command, which the first marker left over names.
const FILLED_TAIL = [FILLED, FILLED, FILLED, FILLED];
// Where -execdir and -okdir run the command: only the matches decide it.
const EACH_MATCH_DIR = 'the directory of each match';
const EACH_SUBMODULE_DIR = 'each submodule';

/**
 * What xargs, or each find -exec/-execdir/-ok/-okdir, runs: the option that runs it and the command it runs, with
 * FILLED where its input or a match goes. `tail`: xargs appends what it reads, or find's `{} +` the matches, so a
 * FILLED word may be several and more may follow the last; otherwise each FILLED word is exactly one.
 */
function execRuns(cmd: ResolvedCommand): Array<{ via: string; inner: ResolvedCommand | null; tail?: boolean }> {
    if (cmd.name === 'xargs') {
        const words = xargsCommand(cmd.args);
        const replace = xargsReplaceString(cmd.args);
        const max = replace === null ? xargsMaxArgs(cmd.args) : null;
        // -n hands each run at most that many words, one to a slot; otherwise any number may follow.
        const tail = max === null ? FILLED_TAIL : FILLED_TAIL.slice(0, max);
        const filled = replace !== null ? words.map(w => w.split(replace).join(FILLED)) : words.length ? [...words, ...tail] : [];
        return [{ via: 'xargs', inner: innerCommand(filled, cmd), tail: replace === null && (max === null || max > FILLED_TAIL.length) }];
    }
    if (cmd.name === 'git') return submoduleForeach(cmd);
    if (cmd.name !== 'find') return [];
    const runs: Array<{ via: string; inner: ResolvedCommand | null; tail: boolean }> = [];
    for (let i = 0; i < cmd.args.length; i++) {
        if (!['-exec', '-execdir', '-ok', '-okdir'].includes(cmd.args[i])) continue;
        // The command runs up to its `;`, or a `+` right after `{}`; what follows is find's own expression.
        const end = cmd.args.findIndex((a, j) => j > i && (a === ';' || (a === '+' && cmd.args[j - 1] === '{}')));
        const inner = innerCommand(cmd.args.slice(i + 1, end < 0 ? undefined : end), cmd);
        if (inner && cmd.args[i].endsWith('dir') && inner.chdir === undefined) inner.chdir = EACH_MATCH_DIR;
        runs.push({ via: `find ${cmd.args[i]}`, inner, tail: cmd.args[end] === '+' });
        if (end > i) i = end;
    }
    return runs;
}

/** `git submodule [opts] foreach [--recursive] CMD…`: git joins CMD's words and runs them with `sh -c` in each submodule. */
function submoduleForeach(cmd: ResolvedCommand): Array<{ via: string; inner: ResolvedCommand | null }> {
    let i = gitSubcommandIndex(cmd.args);
    if (cmd.args[i] !== 'submodule') return [];
    for (i++; cmd.args[i]?.startsWith('-'); i++);
    if (cmd.args[i] !== 'foreach') return [];
    for (i++; ['--recursive', '--quiet', '-q', '--'].includes(cmd.args[i]); i++);
    const words = cmd.args.slice(i);
    if (!words.length) return [];
    return [{ via: 'git submodule foreach', inner: { name: 'sh', args: ['-c', words.join(' ')], raw: cmd.raw, env: [], chdir: EACH_SUBMODULE_DIR, hasInputRedirect: false } }];
}

/** The string xargs replaces with its input (`-I R`, `-J R`, `-i`/`--replace` → `{}`), or null when it appends instead. */
/**
 * How many words xargs hands each run when -n (--max-args) bounds it, or null. Of -n and -L, the one given last wins, and
 * -L (--max-lines, -l) bounds lines, each of which can hold several words: a key and its value.
 */
function xargsMaxArgs(args: string[]): number | null {
    let max: number | null = null;
    for (const [name, value] of parseOptions(args, XARGS_OPTIONS, true).options) {
        if (name === 'max-args') max = /^[1-9]\d*$/.test(value ?? '') ? Number(value) : null;
        else if (name === 'max-lines' || name === 'L') max = null;
    }
    return max;
}

// GNU findutils 4.9.0's xargs options, from its --help, with BSD's -J, -R and -S; -E, -I, -L and those three are short
// only. It stops at its command.
const XARGS_OPTIONS: OptionTable = {
    short: { 0: 'null', a: 'arg-file', d: 'delimiter', E: 'E', e: 'eof', I: 'I', i: 'replace', J: 'J', L: 'L', l: 'max-lines',
        n: 'max-args', o: 'open-tty', P: 'max-procs', p: 'interactive', R: 'R', r: 'no-run-if-empty', S: 'S', s: 'max-chars',
        t: 'verbose', x: 'exit' },
    long: {
        ...valued('arg-file', 'delimiter', 'max-args', 'max-procs', 'max-chars', 'process-slot-var', 'E', 'I', 'J', 'L', 'R', 'S'),
        ...attached('eof', 'replace', 'max-lines'),
        ...flags('null', 'open-tty', 'interactive', 'no-run-if-empty', 'show-limits', 'verbose', 'exit', 'help', 'version'),
    },
};

function xargsReplaceString(args: string[]): string | null {
    for (let i = 0; i < args.length && args[i].startsWith('-') && args[i] !== '--'; i += optionWords(args[i], 'adEIJLnPRsS', XARGS_LONG_VALUE_OPTIONS, XARGS_LONG_FLAGS)) {
        const a = args[i];
        if (a.startsWith('--')) {
            const [name, value] = [a.slice(2).split('=')[0], a.includes('=') ? a.slice(a.indexOf('=') + 1) : ''];
            if (name.length > 1 && 'replace'.startsWith(name)) return value || '{}';
            continue;
        }
        // In a cluster, a letter that takes a value swallows the rest: `-dI` sets the delimiter to `I`.
        for (let k = 1; k < a.length; k++) {
            if (a[k] === 'i') return a.slice(k + 1) || '{}';
            if (a[k] === 'I' || a[k] === 'J') return a.slice(k + 1) || args[i + 1] || '{}';
            if ('adELnPRsS'.includes(a[k])) break;
        }
    }
    return null;
}

// Words that make a command need approval under checkGatedCommand's rules: an operation (with the words that lead to
// it), a modifier, or text a client runs. A word filled in at run time is tried as each, so a rule whose words are
// missing here lets xargs input or a find match choose them unseen; runtime-words.test.ts holds every rule to it.
const RUNTIME_PROBES: string[][] = [
    ['push', '--force'], ['clean'], ['alias.x', '!x'], ['--no-dry-run'], ['--force'], ['-f'], ['--delete'], ['-d'], ['--mirror'], ['--prune'],
    ['+main'], [':main'],
    ['destroy'], ['delete'], ['apply', '-auto-approve'], ['-auto-approve'], ['uninstall'], ['remove'], ['drain'], ['cordon'],
    ['rm'], ['rb'], ['rmi'], ['system', 'prune'], ['volume', 'rm'], ['s3', 'rm'], ['ec2', 'terminate-instances'],
    ['repo', 'delete'], ['db', 'reset'], ['pg:reset'], ['sites:delete'], ['projects:delete'], ['firestore:delete'],
    ['hosting:disable'], ['run', '--full-refresh'], ['--full-refresh'], ['if=/dev/zero'], ['FLUSHALL'], ['db.x.drop()'],
    ['x; DROP TABLE x'], ['-c', 'x; DROP TABLE x'], ['sql', '-q', 'DROP TABLE x'],
    ...[...new Set(Object.values(PLATFORM_DESTRUCTIVE).flatMap(verbs => [...verbs]))].map(verb => [verb]),
];
// A filled word may complete an operation another word starts (`system {}`), so every run of words in a probe is one.
const RUNTIME_FILLS = [...new Map(RUNTIME_PROBES.flatMap(probe => probe.flatMap((_, i) => probe.slice(i).map((__, j) => probe.slice(i, i + j + 1))))
    .map(words => [words.join('\0'), words])).values()];
const RUNTIME_PROBE_WORDS = [...new Set(RUNTIME_PROBES.flat())];

/** Each way to fill `args`' FILLED words from RUNTIME_PROBES, with the words it put there; `several` as execRuns' `tail`. */
function* runtimeFills(args: string[], several: boolean): Generator<{ args: string[]; words: string }> {
    for (let i = 0; i < args.length; i++) {
        if (args[i] === FILLED) {
            for (const fill of several ? RUNTIME_FILLS : RUNTIME_PROBE_WORDS.map(word => [word])) {
                yield { args: [...args.slice(0, i), ...fill, ...args.slice(i + 1)], words: fill.join(' ') };
            }
        } else if (args[i].includes(FILLED)) {
            // Part of a word (`FLUSH{}`, `select … {}`) can complete a probe word around the written text, or hold one.
            const [before, after] = [args[i].slice(0, args[i].indexOf(FILLED)), args[i].slice(args[i].lastIndexOf(FILLED) + FILLED.length)];
            for (const word of RUNTIME_PROBE_WORDS) {
                const around = word.length >= before.length + after.length && word.toLowerCase().startsWith(before.toLowerCase())
                    && word.toLowerCase().endsWith(after.toLowerCase());
                for (const filled of around ? [word, args[i].split(FILLED).join(word)] : [args[i].split(FILLED).join(word)]) {
                    yield { args: [...args.slice(0, i), filled, ...args.slice(i + 1)], words: filled };
                }
            }
        }
    }
}

const holdsFilled = (cmd: ResolvedCommand): boolean =>
    cmd.chdir === EACH_MATCH_DIR || [cmd.name, ...cmd.args, ...(cmd.env ?? []), cmd.chdir ?? ''].some(w => w.includes(FILLED));

/** A shell without `-c`: its options and the operand naming the script file it runs, not that script's arguments. */
function shellFileWords(shell: ResolvedCommand): string[] {
    const spec = SHELL_VALUE_OPTIONS[shell.name] ?? SHELL_VALUE_OPTIONS.bash;
    for (let i = 0; i < shell.args.length; i++) {
        const a = shell.args[i];
        if (a === '--') return shell.args.slice(0, i + 2);
        if (!/^[-+]/.test(a)) return shell.args.slice(0, i + 1);
        if (a.startsWith('--') ? spec.long.has(a) : spec.short.includes(a[a.length - 1])) i++;
    }
    return shell.args;
}

/**
 * What a word filled in at run time decides in `step` that makes what it runs unknowable, or null: the command it
 * runs (its name, its environment, or find's expression), the script a shell runs, or arguments that make it need
 * approval when it doesn't otherwise. `several` as execRuns' `tail`.
 */
function runtimeReach(step: ResolvedCommand, several: boolean): string | null {
    if (!holdsFilled(step)) return null;
    if (step.name.includes(FILLED) || step.env?.some(e => e.includes(FILLED))) return 'takes the command it runs';
    if (step.name === 'find' && step.args.some(a => a.includes(FILLED))) return "takes find's expression";
    if (SHELLS.has(step.name) && !shellScript(step.name, step.args) && shellFileWords(step).some(a => a.includes(FILLED))) {
        return `supplies ${step.name}'s script`;
    }
    if (checkGatedCommand(step)) return null;
    for (const fill of runtimeFills(step.args, several)) {
        if (checkGatedCommand({ ...step, args: fill.args })) return `can fill in "${fill.words}" for ${step.name}`;
    }
    return null;
}

// xargs or find nested inside each other past this depth are not followed; no real command nests them twice.
const EXEC_NESTING_MAX = 4;

/** Every command xargs or find -exec runs that needs approval, with why; each gets its own exemption check. */
// `runtime`: xargs input or a find match decides the step or where it acts, so no static exemption can apply to it.
// `moves`: the directory changes the script makes before the step, which decide where it runs.
type InnerGate = { step: ResolvedCommand; reason: string; code?: AgentFixableCode; runtime?: boolean; moves?: ResolvedCommand[] };

function innerGatedSteps(cmd: ResolvedCommand, depth = 0): InnerGate[] {
    const gated: InnerGate[] = [];
    for (const { via, inner, tail } of execRuns(cmd)) {
        const steps = innerSteps(inner, tail);
        if (steps === RUNS_VARIABLE) continue;
        const moves: ResolvedCommand[] = [];
        for (const step of steps) {
            if (DIRECTORY_CHANGERS.has(step.name)) {
                moves.push(step);
                continue;
            }
            const at = moves.length ? [...moves] : undefined;
            const reach = via === 'git submodule foreach' ? null : runtimeReach(step, tail ?? false);
            if (reach) {
                gated.push({ step: { ...step, pos: undefined }, reason: `${via} ${reach} from ${via === 'xargs' ? 'its input' : 'the files it matches'}, so what it runs can't be checked. Write it in the command.`, runtime: true });
                continue;
            }
            if (step.name === 'xargs' || step.name === 'find') {
                if (depth >= EXEC_NESTING_MAX) {
                    gated.push({ step: { ...step, pos: undefined }, reason: `${via} nests xargs or find too deeply for the guard to follow. Run the inner command directly.` });
                    continue;
                }
                gated.push(...innerGatedSteps(step, depth + 1).map(g => ({ ...g, reason: `${via} runs ${g.reason}`, moves: [...moves, ...(g.moves ?? [])] })));
            }
            const hold = gatedHold(step);
            // The step's offset, if any, is into the inner script, not the command line the card reads from.
            if (hold) gated.push({ step: { ...step, pos: undefined }, reason: `${via} runs a command that needs approval. ${hold.reason}`, code: hold.code, moves: at, runtime: holdsFilled(step) || at?.some(holdsFilled) });
        }
    }
    return gated;
}

const RUNS_VARIABLE = 'Its shell script takes the command to run from a variable, so what it runs cannot be checked. Name the command in the script.';

/**
 * `words` with the script's positional parameters filled in from the words written after the script, or null when
 * none is used. Bourne shells number them from `$0`; fish passes every one as `$argv`.
 */
function expandPositional(shell: string, words: string[], positional: string[], appended: boolean): string[] | null {
    const fish = shell === 'fish';
    const all = fish ? positional : positional.slice(1);
    const one = fish ? /\$argv\[(\d+)\]/g : /\$(\d)|\$\{(\d+)\}/g;
    let used = false;
    const out = words.flatMap(word => {
        if (fish ? /^\$argv$/.test(word) : /^\$\{?[@*]\}?$/.test(word)) {
            used = true;
            return all;
        }
        return [word.replace(one, (_m, a: string | undefined, b: string | undefined) => {
            used = true;
            const n = Number(a ?? b);
            return positional[fish ? n - 1 : n] ?? (appended ? FILLED : '');
        })];
    });
    return used ? out : null;
}

/** Options that take a value in each shell's own argument parsing; bash's `-C` (noclobber) takes none, fish's does. */
const SHELL_VALUE_OPTIONS: Record<string, { short: string; long: Set<string>; flags?: Set<string> }> = {
    bash: { short: 'oO', long: new Set(['--rcfile', '--init-file']) },
    fish: {
        short: 'CdDofp',
        long: new Set(['--init-command', '--debug', '--debug-output', '--debug-stack-frames', '--features', '--profile',
            '--profile-startup']),
        flags: new Set(['--interactive', '--login', '--no-config', '--no-execute', '--print-rusage-self', '--private',
            '--help', '--version']),
    },
};

/**
 * A shell's inline script (`-c SCRIPT`, fish's `--command=SCRIPT`) and the index where its positional words start,
 * or null. Only the shell's leading options count: a script file operand (or `--`) ends them, and what follows is
 * the script's arguments (`bash deploy.sh -xc v` runs deploy.sh). A Bourne shell's `-c` is a flag, and the script is
 * its first operand after any further options (`bash -c -x SCRIPT`); fish's `-c` takes the next word.
 */
export function shellScript(shell: string, args: string[]): { text: string; rest: number } | null {
    const values = SHELL_VALUE_OPTIONS[shell] ?? { short: 'o', long: new Set<string>() };
    const atScript = (i: number) => {
        const at = args[i] === '--' ? i + 1 : i;
        return at < args.length ? { text: args[at], rest: at + 1 } : null;
    };
    let inline = false;
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === '--' || !/^[-+]/.test(a)) return inline ? atScript(i) : null;
        if (a.startsWith('--')) {
            const [name, value] = a.split(/=(.*)/s);
            if (shell === 'fish' && name.length > 2 && '--command'.startsWith(name)) {
                return value !== undefined ? { text: value, rest: i + 1 } : atScript(i + 1);
            }
            i += optionWords(a, '', values.long, values.flags) - 1;
            continue;
        }
        // fish reads a cluster getopt-style: a value option takes the rest of it, or the next word. A Bourne shell
        // takes each value option's value from the next unread word and goes on reading the cluster (`bash -Oc x S`).
        const option = i;
        for (let k = 1; k < a.length; k++) {
            if (a[k] === 'c' && a[0] === '-') {
                if (shell === 'fish') return k < a.length - 1 ? { text: a.slice(k + 1), rest: i + 1 } : atScript(i + 1);
                inline = true;
                continue;
            }
            if (!values.short.includes(a[k])) continue;
            if (shell !== 'fish') i++;
            else {
                if (k === a.length - 1) i = option + 1;
                break;
            }
        }
    }
    return null;
}

/**
 * The command line a tool call's `command` argument runs. A harness wraps a line as [shell, '-lc', script], so the
 * script is the line. Any other array is shell-quoted rather than bare-joined, because each word has to stay one word:
 * `psql -c DROP TABLE t` reads as no SQL at all. A value that is neither of these throws, for the adapter to fail
 * closed: reading it as no command would turn the guard off for that call.
 */
export function commandLineOf(command: unknown): string {
    if (typeof command === 'string') return command;
    if (!command) return '';
    if (!Array.isArray(command) || command.some(word => typeof word !== 'string')) {
        throw new Error('BLOCKED: Command guard failed closed: `command` is not a string or an array of strings.');
    }
    const words: string[] = command;
    const shell = basename(words[0] ?? '');
    const script = SHELLS.has(shell) ? shellScript(shell, words.slice(1)) : null;
    if (script && script.rest === words.length - 1) return script.text;
    return words.map(w => /^[\w@%+=:,./-]+$/.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`).join(' ');
}

/** The command `words` (a command word and its arguments, as xargs or find -exec take them) runs, past any wrapper. */
function innerCommand(words: string[], outer: ResolvedCommand): ResolvedCommand | null {
    const [first, ...rest] = words;
    if (first === undefined) return null;
    const { name, args, env, chdir } = stripWrappers(first, rest);
    return { name, args, raw: outer.raw, env, ...(chdir !== undefined ? { chdir } : {}), hasInputRedirect: false };
}

/**
 * Parse command string into resolved commands. Falls back to regex splitting if parser fails. A line parseShell can't
 * read as bash will gets unbash's own reading as well as the regex split, so the hard blocks that name a command
 * on it keep their own reason rather than the generic unreadable-line one.
 */
export function extractCommands(command: string): ResolvedCommand[] {
    try {
        return commandsOf(parseShell(command), command);
    } catch (e) {
        if (!(e instanceof ShellParseError)) return fallbackExtract(command);
        unreadScript ??= e;
        let unchecked: ResolvedCommand[] = [];
        try {
            if (e.script) unchecked = commandsOf(e.script, command);
        } catch {
            // The regex split below is all there is.
        }
        return [...unchecked, ...fallbackExtract(command)];
    }
}

/**
 * snow's own options before its command (the CLI reference's root table). `--config-file` is moved off the arguments
 * into `snowConfigFile`, so every check reads the command from the first word; an eager option (help, version, info,
 * completion) prints and exits, so a step holding one is left as written.
 */
function withSnowCommandFirst(cmd: ResolvedCommand): ResolvedCommand {
    if (cmd.name !== 'snow' || !cmd.args[0]?.startsWith('-')) return cmd;
    const eager = /^(?:--version|--info|--install-completion|--show-completion|--help|-h)$/;
    let i = 0;
    let config: string | undefined;
    while (i < cmd.args.length && cmd.args[i].startsWith('-')) {
        const a = cmd.args[i];
        if (eager.test(a)) return cmd;
        if (a === '--config-file' && i + 1 < cmd.args.length) { config = cmd.args[i + 1]; i += 2; continue; }
        if (a.startsWith('--config-file=')) { config = a.slice('--config-file='.length); i++; continue; }
        break;
    }
    if (config === undefined) return cmd;
    cmd.args = cmd.args.slice(i);
    cmd.snowConfigFile = config;
    return cmd;
}

function commandsOf(ast: any, command: string): ResolvedCommand[] {
    const nodes = walkCommandNodes(ast);
    const nested: Array<[any, ResolvedCommand]> = [];
    const commands = nodes.map(node => {
        if (node.__resolved) return node.__resolved as ResolvedCommand;
        const resolved = resolveCommand(node);
        const cmd = resolved && withSnowCommandFirst(resolved);
        if (cmd && NESTED_COMMAND_NODES.has(node)) nested.push([node, cmd]);
        return cmd;
    }).filter((c): c is ResolvedCommand => c !== null);
    traceSubstitutionPipes(nested, command);
    const script = scriptContextOf(ast, commands, command);
    script.ast = ast;
    for (const cmd of commands) cmd.script = script;
    return commands;
}

const TEXT_EMITTERS = new Set(['echo', 'printf', 'cat', 'tee']);
const SILENT_PROGRAMS = new Set(['sleep', 'true', 'false', ':']);

/** A program that writes nothing to stdout, so a pipeline stage holding it adds no text the client reads. */
function printsNothing(cmd: ResolvedCommand, line: string): boolean {
    if (!SILENT_PROGRAMS.has(cmd.name) || cmd.args.some(a => a.startsWith('--'))) return false;
    // A function, alias or hashed path of the same name, or a moved PATH for the one that isn't a builtin, can print.
    const name = cmd.name.replace(/[.*+?^${}()|[\]\\:]/g, '\\$&');
    if (new RegExp(`(?:^|[\\s;&|(){}])(?:function\\s+)?${name}\\s*\\(\\s*\\)|\\bfunction\\s+${name}(?:\\s|$)|\\b(?:alias|enable|hash)\\b`).test(line)) return false;
    return cmd.name !== 'sleep' || !/\bPATH\b/.test(line);
}

/** The files cat reads, a relative one resolved against the directory an `env -C` wrapper ran it in. */
function catOperands(cmd: ResolvedCommand): string[] {
    const files = cmd.args.filter(a => !a.startsWith('-'));
    return cmd.chdir ? files.map(f => (f.startsWith('/') ? f : join(cmd.chdir!, f))) : files;
}

function samePath(path: string): string {
    return path.replace(/^(?:\.\/)+/, '');
}

/** An emitter's words or heredoc input hold a variable or command substitution, so its text may change when expanded. */
function holdsVariable(cmd: ResolvedCommand): boolean {
    return [...cmd.args, ...(cmd.stdinExpanded ?? []).map(w => w.plain)].some(t => /[$`]/.test(t));
}

/** The text an emitter writes to stdout or its files (not counting what a pipe feeds it). */
function emittedText(cmd: ResolvedCommand): string[] {
    const operands = cmd.args.filter(a => !a.startsWith('-'));
    if (cmd.name === 'cat' || cmd.name === 'tee') return [...(cmd.stdinTexts ?? [])];
    if (cmd.name === 'echo') {
        const text = operands.join(' ');
        return [...(cmd.stdinTexts ?? []), text, ...(text.includes('\\') ? [renderEscapes(text)] : [])];
    }
    if (cmd.name !== 'printf') return [...(cmd.stdinTexts ?? []), operands.join(' ')];
    return [...(cmd.stdinTexts ?? []), operands.join(' '), ...operands, renderPrintf(operands)];
}


const PRINTF_DIRECTIVE = /%(?:%|[-+ #0]*(?:\d+|\*)?(?:\.(?:\d+|\*))?[sbqdiouxXcfFeEgGaA])/g;

/** printf's output for a format and its arguments, reusing the format until the arguments run out. */
function renderPrintf(operands: string[]): string {
    const [format = '', ...values] = operands;
    let out = '';
    let next = 0;
    do {
        out += format.replace(PRINTF_DIRECTIVE, d => (d === '%%' ? '%' : values[next++] ?? ''));
    } while (next > 0 && next < values.length && out.length < 100_000);
    return renderEscapes(out);
}

/** The newline and tab escapes `echo -e` and printf render; scanned beside the raw text, so it can only add a match. */
function renderEscapes(text: string): string {
    return text.replace(/\\n/g, '\n').replace(/\\t/g, '\t');
}

/**
 * What the whole command line shows about where text and directories go: the
 * text each file is written with, what each pipeline stage feeds the next,
 * each command's place in its &&/|| chain, and the cds.
 */
/**
 * The end of the innermost subshell or pipeline stage around each command of the script, by the command's offset. bash
 * runs those in a child process, so a cd there ends with it.
 */
function childShellEnds(node: any, end?: number, out = new Map<number, number>()): Map<number, number> {
    if (Array.isArray(node)) {
        for (const item of node) childShellEnds(item, end, out);
        return out;
    }
    if (!node || typeof node !== 'object') return out;
    if (node.type === 'Command') {
        if (end !== undefined && typeof node.pos === 'number') out.set(node.pos, end);
        return out;
    }
    if (node.type === 'Pipeline' && Array.isArray(node.commands) && node.commands.length > 1) {
        for (const stage of node.commands) childShellEnds(stage, typeof stage?.end === 'number' ? stage.end : end, out);
        return out;
    }
    const inner = node.type === 'Subshell' && typeof node.end === 'number' ? node.end : end;
    for (const key of ['commands', 'command', 'body', 'clause', 'then', 'else']) childShellEnds(node[key], inner, out);
    if (Array.isArray(node.items)) for (const item of node.items) childShellEnds(item?.body, inner, out);
    return out;
}

function scriptContextOf(ast: any, commands: ResolvedCommand[], command: string): ScriptContext {
    const byPos = new Map<number, ResolvedCommand>();
    for (const c of commands) if (c.pos !== undefined) byPos.set(c.pos, c);
    const pipedInto = new Map<number, PipedInput>();
    const links = new Map<number, ChainLink>();
    let chains = 0;

    const pipeline = (node: any): any[] => (node?.type === 'Pipeline' ? node.commands || [] : [node]);
    const stageCommands = (node: any): ResolvedCommand[] =>
        walkCommandNodes(node).map(n => (typeof n.pos === 'number' ? byPos.get(n.pos) : undefined)).filter((c): c is ResolvedCommand => !!c);
    const visitLink = (node: any, chain: number, index: number, operators: string[], depth: number) => {
        const stages = pipeline(node?.type === 'Statement' ? node.command : node);
        stages.forEach((stage: any, i: number) => {
            if (stage?.type === 'Command' && typeof stage.pos === 'number') {
                links.set(stage.pos, { chain, index, operators });
            } else {
                visitCompound(stage, depth);
            }
            if (i === 0) return;
            const input: PipedInput = { texts: [], catFiles: [], from: [], textFrom: [], emitters: [] };
            for (const up of stageCommands(stages[i - 1])) {
                if (!TEXT_EMITTERS.has(up.name) && !up.stdoutFiles?.length && !printsNothing(up, command)) (input.opaque ??= []).push(up.name);
                if (!TEXT_EMITTERS.has(up.name) || up.stdoutFiles?.length) continue;
                const fed = up.pos === undefined ? undefined : pipedInto.get(up.pos);
                input.texts.push(...emittedText(up));
                if (holdsVariable(up)) input.emitters!.push(up);
                if (up.name === 'cat') input.catFiles.push(...catOperands(up));
                if (fed) (up.name === 'cat' || up.name === 'tee' ? input.from! : input.textFrom!).push(fed);
            }
            for (const down of stageCommands(stage)) {
                if (down.pos === undefined) continue;
                const inner = pipedInto.get(down.pos);
                pipedInto.set(down.pos, inner ? { texts: [], catFiles: [], from: [inner, input] } : input);
            }
        });
    };
    const visit = (node: any, depth: number) => {
        if (!node) return;
        if (node.type === 'Statement') return visit(node.command, depth);
        if (node.type === 'Script' || node.type === 'CompoundList') return (node.commands || []).forEach((c: any) => visit(c, depth));
        const chain = chains++;
        if (node.type === 'AndOr') {
            (node.commands || []).forEach((link: any, i: number) => visitLink(link, chain, i, node.operators || [], depth));
        } else {
            visitLink(node, chain, 0, [], depth);
        }
    };
    // Lists inside if/while/for/case bodies, groups, subshells and functions: their pipelines feed text like top-level ones.
    // Past PIPE_NESTING_MAX levels the pipes inside are left untraced: each level re-walks its subtree, and no real
    // command nests anywhere near that deep.
    const visitCompound = (node: any, depth: number) => {
        if (!node || node.type === 'Command' || depth >= PIPE_NESTING_MAX) return;
        for (const child of [node.clause, node.then, node.else, node.body, node.command]) visit(child, depth + 1);
        for (const item of node.items || []) visit(item?.body, depth + 1);
    };
    visit(ast, 0);

    const writes: FileWrite[] = [];
    for (const cmd of commands) {
        if (!TEXT_EMITTERS.has(cmd.name)) continue;
        const operands = cmd.name === 'cat' ? catOperands(cmd) : cmd.args.filter(a => !a.startsWith('-'));
        const fed = (cmd.name === 'tee' || cmd.name === 'cat') && cmd.pos !== undefined ? pipedInto.get(cmd.pos) : undefined;
        const input: PipedInput = {
            texts: emittedText(cmd),
            ...(holdsVariable(cmd) ? { emitters: [cmd] } : {}),
            catFiles: cmd.name === 'cat' ? operands : [],
            ...(fed ? { from: [fed] } : {}),
        };
        for (const target of [...(cmd.stdoutFiles ?? []), ...(cmd.name === 'tee' ? operands : [])]) {
            writes.push({ writer: cmd, target, input });
        }
    }
    const replaced = commands.flatMap((cmd): Replacement[] => {
        const redirected = TEXT_EMITTERS.has(cmd.name) ? [] : (cmd.stdoutFiles ?? []).map(target => ({ writer: cmd, target }));
        if (cmd.name !== 'cp' && cmd.name !== 'mv') return redirected;
        const into = lastFlag(cmd.args, ['-t', '--target-directory']);
        const sources = cmd.args.filter(a => !a.startsWith('-') && a !== into);
        const target = into ?? sources.pop();
        if (target === undefined) return redirected;
        // Into a directory a source keeps its name, and may be a directory itself; a glob or a variable can be any name with its ending.
        return [...redirected, { writer: cmd, target }, ...sources.map(s => basename(s)).map(name => /[*?\]}$`]/.test(name)
            ? { writer: cmd, target, below: name.replace(/^.*[*?\]}$`]\w*/, '') }
            : { writer: cmd, target: join(target, name), below: '' })];
    });
    const childEnds = childShellEnds(ast);
    const cds = commands
        .filter(c => c.name === 'cd' || c.name === 'pushd' || c.name === 'popd')
        .map(c => ({
            pos: c.pos ?? -1,
            ...(c.pos !== undefined && childEnds.has(c.pos) ? { scopeEnd: childEnds.get(c.pos) } : {}),
            // `pushd DIR` changes directory like `cd DIR`; `pushd +N`/`-N` rotates the stack to a directory unknown here.
            target: (c.name === 'cd' || c.name === 'pushd') && c.args.length === 1 && !/^(?:-|[+-]\d+)$/.test(c.args[0]) ? c.args[0] : undefined,
        }));
    return { writes, replaced, pipedInto, cds, links, command };
}

/** Regex-based fallback for when the AST parser fails */
export function fallbackExtract(command: string): ResolvedCommand[] {
    return command
        .split(/(?:;|&&|\|\||\||\n)\s*/)
        .map(s => s.trim())
        .filter(Boolean)
        .map(seg => {
            const env: string[] = [];
            let rest = seg;
            let assignment: RegExpMatchArray | null;
            while ((assignment = rest.match(/^(\w+=\S*)\s+/))) {
                env.push(assignment[1]);
                rest = rest.slice(assignment[0].length);
            }
            const normalized = normalizeCommandFallback(rest);
            const parts = normalized.split(/\s+/);
            return {
                name: commandName(parts[0] || ''),
                args: parts.slice(1),
                raw: seg,
                env,
                hasInputRedirect: /<<<?\s/.test(seg),
            };
        });
}

/** Fallback wrapper stripping (regex-based, used only when parser fails) */
export function normalizeCommandFallback(s: string): string {
    let prev = '';
    let curr = s;
    while (prev !== curr) {
        prev = curr;
        curr = curr
            .replace(/^sudo\s+/, '')
            .replace(/^env(?:\s+(?:-\S+|\w+=\S+))*\s+/, '')
            .replace(/^(?:command|builtin)\s+/, '')
            .replace(/^\/(?:usr\/(?:local\/)?)?bin\//, '')
            .replace(/^(?:nohup|time)\s+/, '')
            .replace(/^nice(?:\s+-n\s+\S+)?\s+/, '')
            .replace(/^(?:timeout|gtimeout)\s+\S+\s+/, '');
    }
    return curr;
}

// ── Provenance for rm of mktemp variables ───────────────────────────────────

const EXACT_VARIABLE_REFERENCE = /^\$(?:([A-Za-z_][A-Za-z0-9_]*)|\{([A-Za-z_][A-Za-z0-9_]*)\})$/;
const SAFE_MKTEMP_SENTINEL = '/tmp/.bootstrap-mktemp-provenance';

/** Collect Assignment nodes without assuming a particular unbash container shape. */
function collectAssignmentNodes(node: unknown, out: any[], seen = new WeakSet<object>()): void {
    if (!node || typeof node !== 'object') return;
    if (seen.has(node as object)) return;
    seen.add(node as object);

    if (Array.isArray(node)) {
        for (const child of node) collectAssignmentNodes(child, out, seen);
        return;
    }

    const record = node as Record<string, unknown>;
    if (record.type === 'Assignment') out.push(node);
    for (const child of Object.values(record)) {
        collectAssignmentNodes(child, out, seen);
    }
}

/** True only for the narrow, known-safe assignment form: name=$(mktemp). */
function isZeroArgumentMktempAssignment(assignment: any): boolean {
    let parts = assignment?.value?.parts;
    if (!Array.isArray(parts) || parts.length !== 1) return false;

    // Quoting the substitution does not change its provenance.
    if (parts[0]?.type === 'DoubleQuoted') parts = parts[0].parts;
    if (!Array.isArray(parts) || parts.length !== 1) return false;

    const expansion = parts[0];
    if (expansion?.type !== 'CommandExpansion') return false;

    const nodes = walkCommandNodes(expansion.script);
    if (nodes.length !== 1 || (nodes[0].prefix || []).length !== 0) return false;
    const resolved = resolveCommand(nodes[0]);
    return resolved?.name === 'mktemp' && resolved.args.length === 0;
}

/**
 * Shell builtins can mutate a variable without producing an Assignment AST
 * node. Fail closed for the common mutation forms and for sourced scripts,
 * whose effects cannot be known statically.
 */
function hasPotentialVariableMutation(fragment: string, variable: string): boolean {
    const escaped = variable.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return [
        new RegExp(`\\b(?:export|declare|typeset|local|readonly)\\b[^\\n;]*\\b${escaped}\\s*=`),
        new RegExp(`\\b(?:unset|read|readarray|mapfile)\\b[^\\n;]*\\b${escaped}\\b`),
        new RegExp(`\\bprintf\\b[^\\n;]*\\s-v\\s+${escaped}\\b`),
        new RegExp(`\\bfor\\s+${escaped}\\b`),
        new RegExp(`\\$\\{${escaped}(?::?=)`),
        /(?=[s.])(?<=^|[;&|]\s*|\n\s*)(?:source|\.)\s+/m,
    ].some(rx => rx.test(fragment));
}

/**
 * Map each top-level rm command's source offset to variables that are proven
 * to still contain a path created by zero-argument mktemp.
 *
 * This is deliberately narrow. The assignment and rm must both be top-level,
 * the assignment must be exactly `name=$(mktemp)` (optionally quoted), the
 * default mktemp directory must be ephemeral, and no intervening mutation may
 * occur. Anything the static analysis cannot prove remains blocked.
 */
function findEphemeralMktempVariables(command: string): Map<number, Set<string>> {
    const result = new Map<number, Set<string>>();

    try {
        const ast: any = parseShell(command);
        const tmpDir = process.env.TMPDIR || '/tmp';
        if (!isSafePath(tmpDir)) return result;

        const topLevelCommands = (ast.commands || [])
            .map((entry: any) => entry?.type === 'Statement' ? entry.command : entry)
            .filter((node: any) => node?.type === 'Command');

        const safeAssignments = new Set<any>();
        for (const node of topLevelCommands) {
            const prefix = node.prefix || [];
            if (!node.name && prefix.length === 1 &&
                (node.suffix || []).length === 0 && (node.redirects || []).length === 0 &&
                prefix[0]?.type === 'Assignment' && isZeroArgumentMktempAssignment(prefix[0])) {
                safeAssignments.add(prefix[0]);
            }
        }

        const assignments: any[] = [];
        collectAssignmentNodes(ast, assignments);
        assignments.sort((a, b) => (a.pos ?? -1) - (b.pos ?? -1));

        for (const node of topLevelCommands) {
            const resolved = resolveCommand(node);
            if (resolved?.name !== 'rm' || typeof resolved.pos !== 'number') continue;

            const proven = new Set<string>();
            for (const arg of resolved.args) {
                const match = arg.match(EXACT_VARIABLE_REFERENCE);
                const variable = match?.[1] || match?.[2];
                if (!variable) continue;

                const latest = assignments
                    .filter(a => a.name === variable && typeof a.pos === 'number' && a.pos < resolved.pos!)
                    .at(-1);
                if (!latest || !safeAssignments.has(latest)) continue;

                // A command-local TMPDIR override changes where zero-argument
                // mktemp writes; fail closed rather than trying to execute the
                // shell's environment semantics statically.
                if (/\bTMPDIR\s*=/.test(command.slice(0, latest.pos))) continue;

                const between = command.slice(latest.end ?? latest.pos, resolved.pos);
                if (hasPotentialVariableMutation(between, variable)) continue;
                proven.add(variable);
            }

            if (proven.size > 0) result.set(resolved.pos, proven);
        }
    } catch {
        // Parser failure already falls back conservatively for command
        // extraction; variable provenance must fail closed as well.
    }

    return result;
}

function resolveEphemeralRmArgs(cmd: ResolvedCommand, proven: ReadonlySet<string>): ResolvedCommand {
    if (proven.size === 0) return cmd;
    return {
        ...cmd,
        args: cmd.args.map(arg => {
            const match = arg.match(EXACT_VARIABLE_REFERENCE);
            const variable = match?.[1] || match?.[2];
            return variable && proven.has(variable) ? SAFE_MKTEMP_SENTINEL : arg;
        }),
    };
}

// ── Lab-scoped exemption ─────────────────────────────────────────────────────
// In a Lab session — a wiring whose channel instructions profile is `lab`, which
// the host projects into the container as NANOCLAW_INSTRUCTIONS_PROFILE
// (nanoclaw-v2 src/container-runner.ts) — a destructive action aimed at a LAB
// TARGET must neither hold for approval nor be denied. A lab exists to be torn
// down and rebuilt; an approval card on every `DROP SCHEMA` defeats the point.
//
// TWO predicates must BOTH hold. The session predicate alone is never enough:
// being in a lab room does not exempt a command aimed at production. The
// target predicate reads the RESOLVED command (post wrapper-stripping) and fails
// CLOSED — an unrecognized family, or a target constructed at runtime
// (`psql "$URL"`, a variable-built repo path), is NOT a lab target and stays
// gated.
//
// Deliberately NOT exempted:
//   • tier-1 hard blocks (eval, shell -c, find -exec rm, xargs rm, shred, dd,
//     truncate). A `sh -c` wrapper hides the real target from the target
//     predicate, so exempting tier 1 would dismantle the target matching itself.
//   • `snow sql` — Snowflake has no lab tenant, so every Snowflake statement
//     stays gated even in a lab session.
//   • non-LAB repos, non-`lab-` Render services, and prod/dev databases, in the
//     lab room or anywhere else.

/** The instructions-profile name that marks a Lab session. */
export const LAB_INSTRUCTIONS_PROFILE = 'lab';

// WHICH GitHub org owns lab repos, and which non-`LAB-*` repos are
// lab-writable, is deployment data, not source. It lives in an untracked
// `lab-scope.local.json` — `{"org": "<github-org>", "extraRepos": ["<REPO>"]}` —
// read from BOOTSTRAP_LAB_SCOPE_FILE when that is set (and then ONLY from there),
// else from the plugin repo root this module sits under (a runtime running the
// repo in place), else from the NanoClaw container mount of that repo, else from
// the checkout an installed copy of the plugin came from, as the runtime that
// installed it records it (a copy has no repo root above it).
//
// No readable, valid file means no lab org: no repo reference is then a lab
// target, and every such command stays gated. A missing or malformed file can
// only make the guard stricter, never looser.
export interface LabScope {
    org: string;
    extraRepos: string[];
}

export const LAB_SCOPE_FILE_ENV = 'BOOTSTRAP_LAB_SCOPE_FILE';
const LAB_SCOPE_FILE = 'lab-scope.local.json';
const GITHUB_OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const GITHUB_REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;
// `https://[user[:token]@]github.com[:port]/`, `ssh://git@github.com/`,
// `git://github.com/`, scp-style `git@github.com:`, and GitHub's SSH-over-443
// host `ssh.github.com`.
const GITHUB_REMOTE_PREFIX =
    '(?:(?:https?|ssh|git|git\\+ssh):\\/\\/(?:[^\\s/@]+@)?(?:ssh\\.)?github\\.com(?::\\d+)?\\/|[A-Za-z0-9_.-]+@(?:ssh\\.)?github\\.com:)';

/** Parse a lab-scope file's text. Null when anything about it is unusable. */
export function parseLabScope(text: string): LabScope | null {
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch {
        return null;
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const { org, extraRepos = [] } = raw as { org?: unknown; extraRepos?: unknown };
    if (typeof org !== 'string' || !GITHUB_OWNER_RE.test(org)) return null;
    if (!Array.isArray(extraRepos)) return null;
    if (!extraRepos.every((r) => typeof r === 'string' && GITHUB_REPO_RE.test(r))) return null;
    return { org, extraRepos: extraRepos as string[] };
}

/**
 * Where an untracked deployment file lives: the path in `envVar` when that is set
 * (and then only there), else the plugin repo root above this module, else the
 * NanoClaw container mount of that repo, else the checkout this copy was installed
 * from. When the record of that checkout can't be used, a path that reads as
 * unreadable: a file the guard can't find is not one that isn't there.
 */
function deploymentFilePath(fileName: string, envVar: string): string | null {
    const explicit = process.env[envVar];
    if (explicit !== undefined) return explicit || null;
    let repoRoot: string | null = null;
    try {
        repoRoot = fileURLToPath(new URL(`../../../../${fileName}`, import.meta.url));
    } catch {
        repoRoot = null;
    }
    const installedFrom = GUARD_ROOTS.roots.map(root => join(root, fileName));
    for (const candidate of [repoRoot, `/workspace/plugins/bootstrap/${fileName}`, ...installedFrom]) {
        if (candidate && mayExist(candidate)) return candidate;
    }
    // Nothing can be opened below a file, so this never reads as absent.
    return GUARD_ROOTS.unread === undefined ? null : join(fileURLToPath(import.meta.url), fileName);
}

/** False only when a lookup finds nothing there: a path that can't be looked up may still hold a file. */
function mayExist(path: string): boolean {
    try {
        statSync(path);
        return true;
    } catch (e) {
        const code = (e as NodeJS.ErrnoException)?.code;
        return code !== 'ENOENT' && code !== 'ENOTDIR';
    }
}

/** A deployment file's text (`deploymentFilePath`): null when there is no file, 'unreadable' when there is one it can't read. */
function readDeploymentFile(file: string | null): string | null | 'unreadable' {
    if (!file) return null;
    try {
        return readFileSync(file, 'utf-8');
    } catch (e) {
        return (e as NodeJS.ErrnoException)?.code === 'ENOENT' ? null : 'unreadable';
    }
}

function labScopePath(): string | null {
    return deploymentFilePath(LAB_SCOPE_FILE, LAB_SCOPE_FILE_ENV);
}

function escapeRegexLiteral(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

interface CompiledLabScope {
    /** A whole value naming `<org>/<lab repo>` on GitHub; null without a lab org. */
    repoRef: RegExp | null;
    /** `worktrees/<lab repo>` path segment. */
    worktreeSegment: RegExp;
    /** Exactly `<org>/LAB-*` — the only repos `gh repo delete` may skip approval for. */
    ghDeletable: RegExp | null;
}

let labScopeCache: { key: string; compiled: CompiledLabScope } | null = null;

/**
 * Lab scope in force right now. Re-read on every call and keyed on the file's
 * CONTENT, never frozen at module scope and never keyed on metadata: a narrowed
 * file must take effect even when its size and mtime happen to match.
 */
function currentLabScope(): CompiledLabScope {
    const file = labScopePath();
    let key = 'none';
    let text: string | null = null;
    if (file) {
        try {
            text = readFileSync(file, 'utf-8');
            key = `${file}\0${text}`;
        } catch {
            key = `${file}\0unreadable`;
            text = null;
        }
    }
    if (labScopeCache?.key === key) return labScopeCache.compiled;

    const scope = text === null ? null : parseLabScope(text);
    // The OWNER half is pinned to that lab org inside the pattern itself, not only
    // in a follow-up comparison, so `other-org/LAB-APP` cannot match at all.
    //
    // Every pattern is case-INSENSITIVE. GitHub repo names are case-insensitive
    // and lab repos get renamed between casings, so agents still hold older URLs
    // that redirect to the current names. Refusing those spellings would gate the
    // exact commands the exemption exists to free.
    const extra = scope ? scope.extraRepos.map((r) => `|${escapeRegexLiteral(r)}`).join('') : '';
    const repoName = `(?:LAB-[A-Z0-9-]+${extra})`;
    const org = scope ? escapeRegexLiteral(scope.org) : null;
    const compiled: CompiledLabScope = {
        repoRef: org
            ? new RegExp(`^(?:${GITHUB_REMOTE_PREFIX})?(${org})\\/(${repoName})(?:\\.git)?\\/?$`, 'i')
            : null,
        worktreeSegment: new RegExp(`(?:^|\\/)worktrees\\/${repoName}(?:\\/|$)`, 'i'),
        ghDeletable: org ? new RegExp(`^(${org})\\/(LAB-[A-Z0-9-]+)$`, 'i') : null,
    };
    labScopeCache = { key, compiled };
    return compiled;
}

/**
 * PREDICATE 1 — lab session.
 *
 * Read at call time, never cached at module scope: the core is imported once per
 * adapter process and the tests flip this env between cases.
 */
export function isLabSession(): boolean {
    return process.env.NANOCLAW_INSTRUCTIONS_PROFILE === LAB_INSTRUCTIONS_PROFILE;
}

/** Name of a lab repo `value` references (`<org>/<repo>`), or null. Accepts a
 *  bare `org/repo` or a github.com URL (https, ssh, git, scp-style) whose path
 *  is exactly that repo — the same path on any other host is not a lab repo.
 *  Always null without a lab org. */
export function labRepoRefName(value: string): string | null {
    if (!value) return null;
    const { repoRef } = currentLabScope();
    const m = repoRef?.exec(value);
    return m ? `${m[1]}/${m[2]}` : null;
}

/** True when `value` references a LAB-* or configured extra repo under that lab org. */
export function isLabRepoRef(value: string): boolean {
    return labRepoRefName(value) !== null;
}

// A worktree checkout dir is named for its repo (`<worktrees>/APP`), and the host
// bind-mounts the same directory twice — at /workspace/worktrees and at its own
// host path (nanoclaw-v2 src/container-runner.ts). Matching the `worktrees/<repo>`
// SEGMENT rather than a /workspace-anchored prefix covers both mounts with one
// pattern. Case-insensitive for the same reason as the repo-reference pattern: a
// clone taken before a rename keeps its old casing on disk.

/**
 * True when `p` sits inside a LAB-* or configured extra repo worktree checkout,
 * under either the /workspace mount or the host-path alias mount.
 *
 * Tested against the NORMALIZED path only. Matching the raw string would let
 * `/workspace/worktrees/LAB-APP/../APP` read as a lab path and delete the prod
 * checkout next door.
 */
export function isLabWorktreePath(p: string): boolean {
    if (!p) return false;
    return currentLabScope().worktreeSegment.test(normalizePath(p));
}

/** process.cwd() throws when the cwd has been unlinked; a guard must not die on it. */
function currentWorkingDir(): string {
    try {
        return process.cwd();
    } catch {
        return '';
    }
}

// ── git target resolution ────────────────────────────────────────────────────

const GIT_GLOBAL_VALUE_OPTS = new Set(['-C', '-c', '--config-env', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--attr-source', '--super-prefix', '--shallow-file']);
// Commands both installs add beside git's own: their git packages put contrib's subtree and sh-prompt, and the
// sh-i18n--envsubst helper, in the exec path (/usr/lib/git-core), where git runs them ahead of an alias. Its
// remote-http, remote-https, remote-ftp and remote-ftps helpers stay out, since a helper can push what it reads on stdin,
// and so does a git-<name> program on PATH (git-filter-repo rewrites history).
const GIT_INSTALLED_COMMANDS = ['subtree', 'sh-prompt', 'sh-i18n--envsubst'];
// Git 2.51.0's own commands, which it runs ahead of an alias of the same name: the git-<name> entries of
// command-list.txt, the builtins in git.c's commands[] table, and the Makefile's SCRIPT_SH and SCRIPT_LIB, at tag v2.51.0.
// Only those that both the agent container's git (2.39.5) and this host's (2.43.0) can run are kept, since git runs an
// alias for a name its install lacks: `git --list-cmds=builtins` and the git-<name> files in the exec path and on PATH.
const GIT_COMMANDS = new Set([
    'add', 'am', 'annotate', 'apply', 'archive', 'bisect', 'blame', 'branch', 'bugreport',
    'bundle', 'cat-file', 'check-attr', 'check-ignore', 'check-mailmap', 'check-ref-format', 'checkout',
    'checkout--worker', 'checkout-index', 'cherry', 'cherry-pick', 'clean', 'clone', 'column', 'commit',
    'commit-graph', 'commit-tree', 'config', 'count-objects', 'credential', 'credential-cache',
    'credential-cache--daemon', 'credential-store', 'daemon', 'describe',
    'diagnose', 'diff', 'diff-files', 'diff-index', 'diff-tree', 'difftool', 'difftool--helper',
    'fast-export', 'fast-import', 'fetch', 'fetch-pack', 'filter-branch', 'fmt-merge-msg', 'for-each-ref',
    'for-each-repo', 'format-patch', 'fsck', 'fsck-objects', 'fsmonitor--daemon', 'gc', 'get-tar-commit-id', 'grep',
    'hash-object', 'help', 'hook', 'http-backend', 'http-fetch', 'http-push', 'imap-send', 'index-pack', 'init',
    'init-db', 'instaweb', 'interpret-trailers', 'log', 'ls-files', 'ls-remote', 'ls-tree', 'mailinfo', 'mailsplit',
    'maintenance', 'merge', 'merge-base', 'merge-file', 'merge-index', 'merge-octopus', 'merge-one-file', 'merge-ours',
    'merge-recursive', 'merge-recursive-ours', 'merge-recursive-theirs', 'merge-resolve', 'merge-subtree', 'merge-tree',
    'mergetool', 'mergetool--lib', 'mktag', 'mktree', 'multi-pack-index', 'mv', 'name-rev', 'notes',
    'pack-objects', 'pack-redundant', 'pack-refs', 'patch-id', 'pickaxe', 'prune', 'prune-packed', 'pull', 'push',
    'quiltimport', 'range-diff', 'read-tree', 'rebase', 'receive-pack', 'reflog', 'remote', 'remote-ext',
    'remote-fd', 'repack', 'replace', 'request-pull', 'rerere', 'reset', 'restore', 'rev-list', 'rev-parse',
    'revert', 'rm', 'send-pack', 'sh-i18n', 'sh-setup', 'shell', 'shortlog', 'show', 'show-branch',
    'show-index', 'show-ref', 'sparse-checkout', 'stage', 'stash', 'status', 'stripspace', 'submodule',
    'submodule--helper', 'switch', 'symbolic-ref', 'tag', 'unpack-file', 'unpack-objects', 'update-index',
    'update-ref', 'update-server-info', 'upload-archive', 'upload-archive--writer', 'upload-pack', 'var',
    'verify-commit', 'verify-pack', 'verify-tag', 'version', 'web--browse', 'whatchanged', 'worktree', 'write-tree',
    ...GIT_INSTALLED_COMMANDS,
]);
// URL and scp-style (`git@github.com:org/repo`) remotes.
const REPO_URL_RE = /^(?:(?:https?|ssh|git|git\+ssh|file):\/\/|[A-Za-z0-9_.-]+@[A-Za-z0-9_.-]+:)/;
// A bare `org/repo` positional. Only consulted in the REMOTE position, so a
// branch named `feature/x` in a refspec position is never mistaken for a repo.
const ORG_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\.git)?$/;

/** Index of the git subcommand in `args`, skipping git's global options. */
function gitSubcommandIndex(args: string[]): number {
    let i = 0;
    while (i < args.length) {
        if (GIT_GLOBAL_VALUE_OPTS.has(args[i])) { i += 2; continue; }
        if (args[i].startsWith('-')) { i += 1; continue; }
        break;
    }
    return Math.min(i, args.length);
}

/** git's global options before the subcommand, without the values of those that take one. */
function gitGlobalOptions(args: string[]): string[] {
    const options: string[] = [];
    for (let i = 0; i < gitSubcommandIndex(args); i++) {
        options.push(args[i]);
        if (GIT_GLOBAL_VALUE_OPTS.has(args[i])) i++;
    }
    return options;
}

// A bare --exec-path prints the path and exits; with `=` it sets the path instead.
const GIT_PRINT_OPTIONS = new Set(['--help', '-h', '--version', '-v', '--html-path', '--man-path', '--info-path', '--exec-path']);

/** git prints and exits without running the subcommand: a global option before it, or `--help` right after it. */
function gitOnlyPrints(args: string[]): boolean {
    const sub = gitSubcommandIndex(args);
    // git turns `git <word> --help` into `git help <word>` before it looks the word up. Its own commands print usage for
    // `-h`, which an alias would take as one more argument.
    return args[sub + 1] === '--help' || (args[sub + 1] === '-h' && GIT_COMMANDS.has(args[sub] ?? ''))
        || gitGlobalOptions(args).some(a => GIT_PRINT_OPTIONS.has(a) || a.startsWith('--list-cmds='));
}

/**
 * A variable that moves where git config is written: the value the command's own prefix gives it, undefined when
 * `line` never names it, or null when it is set some other way. An export, an assignment and a subshell read alike from
 * here, and the prefix overrides them all. `line` is the whole command line, since an export there reaches a command
 * that xargs or find runs, and quotes are dropped because bash drops them from a name (`export GIT_'DIR'=…`).
 */
function gitLocationEnv(cmd: ResolvedCommand, name: string, line: string): string | undefined | null {
    const own = (cmd.env ?? []).findLast(e => e.startsWith(`${name}=`));
    if (own !== undefined) return own.slice(name.length + 1);
    return new RegExp(`\\b${name}\\b`).test(line.replace(/['"\\]/g, '')) ? null : undefined;
}

/**
 * Where a `git config` or `git remote` write lands, by git v2.51.0's rules: the `--file` or `GIT_CONFIG` file, else the
 * repository's own and shared git directories, found from `dir`, the directory the `-C` options leave git in. Null for
 * the user's or the machine's config, and when the line doesn't fix it: a word the shell fills in where a path or an
 * option goes, a `..`, `--bare`, `--blob`, a directory that isn't there yet, or a location variable set off the command.
 */
function gitConfigDestinations(cmd: ResolvedCommand, cwd: string, line: string): { files: string[]; dir: string } | null {
    // chdir(2) follows a link before a `..`, which path.resolve would cancel out without looking.
    const path = (base: string, word: string | undefined): string | null => {
        const value = word === undefined ? null : provableWord(word, cmd, cmd.pos ?? -1);
        return value === null || value.split('/').includes('..') ? null : physicalPath(pathResolve(base, value));
    };
    if (gitLocationEnv(cmd, 'GIT_COMMON_DIR', line) !== undefined) return null;
    const at = gitSubcommandIndex(cmd.args);
    let dir: string | null = physicalPath(cwd);
    let gitDir = gitLocationEnv(cmd, 'GIT_DIR', line);
    for (let i = 0; i < at && dir !== null; i++) {
        const a = cmd.args[i];
        if (unresolvedWord(a)) return null;
        if (a === '-C') dir = path(dir, cmd.args[++i]);
        else if (a === '--git-dir') gitDir = cmd.args[++i];
        else if (a.startsWith('--git-dir=')) gitDir = a.slice('--git-dir='.length);
        // --bare points GIT_DIR at the directory git is in when it reads the option, which a later -C doesn't move.
        else if (a === '--bare') return null;
        // An option's value the shell fills in, unquoted, can split into more options: `-c $(…)` may hold `--git-dir=…`.
        else if (GIT_GLOBAL_VALUE_OPTS.has(a) && unresolvedWord(cmd.args[++i] ?? '')) return null;
    }
    if (dir === null || !isDirectory(dir)) return null;
    if (cmd.args[at] === 'clone') {
        const { options, optionNames, operands } = parseOptions(cmd.args.slice(at + 1), GIT_CLONE_OPTIONS);
        if (gitConfigOptionUnknown({ optionNames, operands }) || options.some(([, value]) => value !== undefined && unresolvedWord(value))) return null;
        const bare = options.some(([name]) => name === 'bare' || name === 'mirror');
        const name = operands[1] ?? (operands[0] === undefined ? undefined : cloneDirectoryName(operands[0], bare));
        const target = name === undefined ? null : path(dir, name);
        if (target === null || !isDirectory(dirname(target))) return null;
        const files = [target];
        for (const [option, value] of options) {
            if (option !== 'separate-git-dir') continue;
            const gitDir = path(dir, value);
            if (gitDir === null) return null;
            files.push(gitDir);
        }
        return { files, dir };
    }
    if (cmd.args[at] === 'config') {
        const parsed = parseGitConfig(cmd.args.slice(at + 1));
        if (gitConfigOptionUnknown(parsed)) return null;
        let file: string | null | undefined;
        for (const [name, value] of parsed.options) {
            if (name === 'global' || name === 'system' || name === 'blob') return null;
            if (name !== 'file' && value !== undefined && unresolvedWord(value)) return null;
            if (name === 'file' || name === 'no-file') file = value;
        }
        file ??= gitLocationEnv(cmd, 'GIT_CONFIG', line);
        if (file !== undefined) {
            const target = file === null ? null : path(dir, file);
            return target === null || !isDirectory(dirname(target)) ? null : { files: [target], dir };
        }
    }
    if (gitDir === null) return null;
    let dirs: ReturnType<typeof gitDirsOf>;
    try {
        const named = gitDir === undefined ? undefined : path(dir, gitDir);
        dirs = named === undefined ? gitDirsOf(dir) : named === null ? null : gitDirsAt(named);
    } catch {
        dirs = null;
    }
    return dirs && { files: [dirs.gitDir, dirs.commonDir], dir };
}

/** The directory `git clone` makes from its source when none is named, as builtin/clone.c's git_url_basename picks it. */
function cloneDirectoryName(source: string, bare: boolean): string | undefined {
    const trimmed = source.replace(/\/+$/, '').replace(/\/?\.git$/, '').replace(/\/+$/, '');
    const name = trimmed.slice(Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf(':')) + 1).replace(/\.bundle$/, '');
    return name === '' ? undefined : bare ? `${name}.git` : name;
}

function isDirectory(path: string): boolean {
    try {
        return statSync(path).isDirectory();
    } catch {
        return false;
    }
}

// Commands that create, move, link, unpack or remove files, so one of them on the line can put a repository, a `.git`
// file or a link where git looks for config. sed writes only with -i.
const PATH_WRITERS = new Set(['mkdir', 'ln', 'mv', 'cp', 'rsync', 'tar', 'unzip', 'install', 'touch', 'truncate', 'tee', 'dd', 'sed', 'trash', 'rm', 'rmdir', 'unlink']);
const GIT_PATH_WRITERS = new Set(['worktree', 'init', 'clone', 'submodule']);

/**
 * The paths the steps of `line` may write, as written: what its redirects open, and the words of its path writers,
 * the steps that xargs and find run included. Null when one of them may write somewhere the line doesn't name as an
 * absolute path: a relative path, a word the shell fills in, `git worktree`, `init`, `clone` or `submodule`, or patch.
 */
function lineWrites(line: string, depth = 0, self?: ResolvedCommand): string[] | null {
    const written: string[] = [];
    let steps: ResolvedCommand[];
    try {
        steps = extractCommands(line);
        written.push(...lineRedirectWrites(line, steps[0]?.script?.ast).map(w => w.target).filter(t => !DISCARD_TARGETS.has(t)));
    } catch {
        return null;
    }
    for (const step of steps) {
        if (self && step.pos !== undefined && step.pos === self.pos && step.name === self.name) continue;
        const more = stepWrites(step, depth);
        if (more === null) return null;
        written.push(...more);
    }
    return written.every(t => t.startsWith('/') && !unresolvedWord(t)) ? written : null;
}

function stepWrites(step: ResolvedCommand, depth: number): string[] | null {
    if (step.name === 'patch' || (step.name === 'git' && GIT_PATH_WRITERS.has(step.args[gitSubcommandIndex(step.args)] ?? ''))) return null;
    const writes = PATH_WRITERS.has(step.name) && (step.name !== 'sed' || step.args.some(a => /^(?:-[a-zA-Z]*i|--in-place)/.test(a)));
    // A path can sit in an option's own word: `--target-directory=DIR`, `-tDIR`, `-CDIR`, `-dDIR`, `-fFILE`, dd's `of=FILE`.
    const written = !writes ? [] : step.args.flatMap(a => a.startsWith('-')
        ? (/^--[^=]+=(.+)$/.exec(a) ?? /^-[a-zA-Z]*?[tCdf](.+)$/.exec(a))?.slice(1) ?? []
        : [a.replace(/^(?:if|of)=/, '')]);
    for (const { inner } of execRuns(step)) {
        if (!inner) continue;
        if (depth >= EXEC_NESTING_MAX) return null;
        const script = SHELLS.has(inner.name) ? shellScript(inner.name, inner.args) : null;
        const more = script ? lineWrites(script.text, depth + 1) : SHELLS.has(inner.name) ? null : stepWrites(inner, depth + 1);
        if (more === null) return null;
        written.push(...more);
    }
    return written;
}

/**
 * A write at `t` can move a config write found from `p`: it is `p` or a directory above it, a path under it, or the
 * `.git` that git looks for in a directory above it.
 */
function movesConfigWrite(t: string, p: string): boolean {
    if (t.split('/').includes('..')) return true;
    const within = (a: string, b: string) => a === b || a.startsWith(b.endsWith('/') ? b : `${b}/`);
    return [pathResolve(t), physicalPath(t)].some(w => {
        if (within(p, w) || within(w, p)) return true;
        for (let a = p; ; a = dirname(a)) {
            if (within(w, join(a, '.git'))) return true;
            if (a === dirname(a)) return false;
        }
    });
}

/** The command moves git's exec path, where git finds its own script commands and `git-<name>` programs. */
function gitMovesExecPath(cmd: ResolvedCommand): boolean {
    return gitGlobalOptions(cmd.args).some(a => a.startsWith('--exec-path=')) || !!cmd.env?.some(e => e.startsWith('GIT_EXEC_PATH='));
}

/**
 * The alias git may run, or null. git runs its own commands ahead of an alias of the same name; any other word is an
 * alias, whatever config defined it, or a `git-<name>` program the guard doesn't look for.
 */
function gitAlias(cmd: ResolvedCommand): string | null {
    const sub = cmd.args[gitSubcommandIndex(cmd.args)];
    return sub === undefined || /[$`]/.test(sub) || GIT_COMMANDS.has(sub) || gitOnlyPrints(cmd.args) ? null : sub;
}

// Config that makes a later, ordinary-looking git command do something else: an alias, a push that mirrors or follows
// configured refspecs, or a program git runs for ssh or paging. core.hooksPath is refused outright (gitHookBypassReason).
const GIT_RISKY_CONFIG_KEY_RE = /^(?:alias\..+|remote\..+\.(?:mirror|push)|core\.(?:sshcommand|pager))$/i;
// `-c core.pager=cat`, or an empty pager, runs nothing but cat.
const GIT_PAGER_RUNS_NOTHING = /^core\.pager=(?:cat)?$/i;
const GIT_RISKY_CONFIG_SECTION_RE = /^(?:alias|remote(?:\..+)?|core)$/i;
const GIT_EXEC_PATH_MOVED = 'git with its exec path moved runs whatever that directory holds in place of its own commands, or an alias where one is missing. Run git with its installed exec path.';
const GIT_NOT_OWN_COMMAND = "is not one of git's own commands, so git runs it as an alias";
// Programs often installed as `git <name>`, and git's transport helpers. Their work can't be written out as another command.
const GIT_PROGRAMS = new Set(['lfs', 'filter-repo', 'remote-http', 'remote-https', 'remote-ftp', 'remote-ftps']);
// Words written after git by mistake that deserve a better hint. Refusing a word runs nothing, so no alias or program of
// that name has to be looked for.
const GIT_SLIPS = new Map([
    ['git', '`git git` repeats the word git, so git looks for an alias or git-git program named git; with none, it errors. Drop the extra `git` and run the command you meant.'],
    ['rg', '`git rg` is not a git command. Search with `git grep`, or run `rg` on its own.'],
]);
const GIT_RISKY_CONFIG = 'This sets git config (an alias, a remote\'s mirror or push refspecs, core.sshCommand or core.pager) that makes a later, ordinary-looking git command run something else: any command, a mirror push or a force-push. Get approval, or run the command it stands for directly.';

/** The command sets risky git config: with `-c`, `git config`, `git remote add --mirror`, `git clone` or its env. */
function gitSetsRiskyConfig(cmd: ResolvedCommand): boolean {
    if (cmd.name === 'git' && gitOnlyPrints(cmd.args)) return false;
    if (envSetsGitConfig(cmd.env ?? [], GIT_RISKY_CONFIG_KEY_RE)) return true;
    if (cmd.name !== 'git') return false;
    const risky = configKeyIs(GIT_RISKY_CONFIG_KEY_RE);
    const sets = (a: string, fromEnv: boolean) => risky(a) && (fromEnv || !GIT_PAGER_RUNS_NOTHING.test(a));
    if (gitOptionsSetConfig(cmd.args, sets)) return true;
    const i = gitSubcommandIndex(cmd.args);
    const rest = cmd.args.slice(i + 1);
    switch (cmd.args[i]) {
        case 'config': return gitConfigWrites(rest, GIT_RISKY_CONFIG_KEY_RE, GIT_RISKY_CONFIG_SECTION_RE, false);
        case 'remote': {
            // `git remote [-v] add …`: git remote's own options come before its subcommand.
            const verb = rest.findIndex(a => !a.startsWith('-'));
            return rest[verb] === 'add' && parseOptions(rest.slice(verb + 1), GIT_REMOTE_ADD_OPTIONS).options.some(([n]) => n === 'mirror');
        }
        case 'clone': return parseOptions(rest, GIT_CLONE_OPTIONS).options.some(([n]) => n === 'mirror')
            || gitCloneConfig(rest).some(value => sets(value, false));
        default: return false;
    }
}

// GNU parallel 20231122's options (Ubuntu noble's package), from options_completion_hash, each under every name it goes
// by. It reads them with Getopt::Long's bundling and require_order.
const PARALLEL_OPTIONS: OptionTable = {
    getoptLong: true,
    short: { '0': 'null', B: 'B', C: 'col-sep', D: 'debug', E: 'E', H: 'H', I: 'I', J: 'profile', L: 'L',
        M: 'controlmaster', N: 'max-replace-args', P: 'max-procs', S: 'sshlogin', T: 'T', U: 'U', V: 'version', W: 'W',
        X: 'X', Y: 'Y', a: 'arg-file', d: 'delimiter', e: 'eof', g: 'g', h: 'help', i: 'replace', j: 'max-procs',
        k: 'keep-order', l: 'max-lines', m: 'm', n: 'max-args', o: 'open-tty', p: 'interactive', q: 'quote',
        r: 'no-run-if-empty', s: 'max-chars', t: 'verbose', u: 'ungroup', v: 'v', x: 'exit' },
    long: {
        ...valued('debug', 'sql', 'sql-master', 'sqlmaster', 'sql-worker', 'sqlworker', 'sql-and-worker',
            'sqlandworker', 'joblog', 'jl', 'results', 'result', 'res', 'parens', 'rpl', 'I', 'extensionreplace', 'er',
            'U', 'basenamereplace', 'bnr', 'dirnamereplace', 'dnr', 'basenameextensionreplace', 'bner', 'seqreplace',
            'slotreplace', 'delay', 'ssh-delay', 'sshdelay', 'load', 'nice', 'tag-string', 'tagstring', 'ctag-string',
            'ctagstring', 'sshlogin', 'sshloginfile', 'slf', 'ssh', 'transfer-file', 'transferfile', 'transfer-files',
            'transferfiles', 'tf', 'return', 'trc', 'basefile', 'bf', 'template', 'tmpl', 'B', 'work-dir', 'workdir',
            'wd', 'W', 'rsync-opts', 'rsyncopts', 'tmpdir', 'tempdir', 'use-compress-program', 'compress-program',
            'usecompressprogram', 'compressprogram', 'use-decompress-program', 'decompress-program',
            'usedecompressprogram', 'decompressprogram', 'H', 'total-jobs', 'totaljobs', 'total', 'arg-sep', 'argsep',
            'arg-file-sep', 'argfilesep', 'trim', 'env', 'profile', 'linkinputsource', 'xapplyinputsource',
            'halt-on-error', 'haltonerror', 'halt', 'limit', 'memfree', 'memsuspend', 'retries', 'timeout', 'term-seq',
            'termseq', 'max-procs', 'maxprocs', 'jobs', 'delimiter', 'max-chars', 'maxchars', 'arg-file', 'argfile',
            'E', 'process-slot-var', 'processslotvar', 'max-args', 'maxargs', 'max-replace-args', 'maxreplaceargs',
            'col-sep', 'colsep', 'L', 'min-version', 'minversion', 'semaphore-timeout', 'semaphoretimeout', 'st',
            'semaphore-name', 'semaphorename', 'id', 'recstart', 'recend', 'block-size', 'blocksize', 'block',
            'block-timeout', 'blocktimeout', 'bt', 'header', 'shard', 'bin', 'group-by', 'groupby', 'filter', '_parset',
            'shell-completion', 'shellcompletion', '_test'),
        ...attached('replace', 'eof', 'max-lines', 'maxlines'),
        ...flags('xargs', 'm', 'X', 'v', 'resume', 'resume-failed', 'resumefailed', 'retry-failed', 'retryfailed',
            'silent', 'keep-order', 'keeporder', 'no-keep-order', 'nokeeporder', 'nok', 'no-k', 'group', 'g', 'ungroup',
            'latest-line', 'latestline', 'll', 'line-buffer', 'line-buffered', 'linebuffer', 'linebuffered', 'lb',
            'tmux', 'tmux-pane', 'tmuxpane', 'null', 'quote', 'plus', 'noswap', 'max-line-length-allowed',
            'maxlinelengthallowed', 'number-of-cpus', 'numberofcpus', 'number-of-sockets', 'numberofsockets',
            'number-of-cores', 'numberofcores', 'number-of-threads', 'numberofthreads',
            'use-sockets-instead-of-threads', 'usesocketsinsteadofthreads', 'use-cores-instead-of-threads',
            'usecoresinsteadofthreads', 'use-cpus-instead-of-cores', 'usecpusinsteadofcores', 'shell-quote',
            'shellquote', 'shell_quote', 'tag', 'ctag', 'color', 'colour', 'color-failed', 'colour-failed',
            'colorfailed', 'colourfailed', 'color-fail', 'colour-fail', 'colorfail', 'colourfail', 'cf', 'onall',
            'nonall', 'filter-hosts', 'filterhosts', 'filter-host', 'controlmaster', 'transfer', 'cleanup', 'ctrl-c',
            'ctrlc', 'no-ctrl-c', 'no-ctrlc', 'noctrlc', 'compress', 'open-tty', 'tty', 'T', 'dry-run', 'dryrun', 'dr',
            'progress', 'eta', 'bar', 'shuf', 'recordenv', 'record-env', 'session', 'plain', 'tollef', 'gnu', 'link',
            'xapply', 'will-cite', 'willcite', 'nn', 'nonotice', 'no-notice', 'no-run-if-empty', 'norunifempty', 'csv',
            'help', 'interactive', 'verbose', 'version', 'show-limits', 'showlimits', 'exit', 'semaphore', 'fg', 'bg',
            'wait', 'shebang', 'hashbang', '_pipe-means-argfiles', 'Y', 'skip-first-line', 'skipfirstline', '_bug',
            '_unsafe', 'pipe', 'spreadstdin', 'round-robin', 'roundrobin', 'round', 'regexp', 'regex', 'remove-rec-sep',
            'removerecsep', 'rrs', 'output-as-files', 'outputasfiles', 'files', 'output-as-files0', 'outputasfiles0',
            'files0', 'cat', 'fifo', 'pipe-part', 'pipepart', 'tee', 'hgrp', 'hostgrp', 'hostgroup', 'hostgroups',
            'embed'),
    },
};
// -n and -N set how many arguments one run takes. -m, -X and --xargs put several in one, and so do -L, -l and -s, which
// the man page says imply -X.
const PARALLEL_ARG_COUNTS = new Set(['max-args', 'maxargs', 'max-replace-args', 'maxreplaceargs']);
const PARALLEL_SEVERAL = new Set(['m', 'X', 'xargs', 'L', 'max-lines', 'maxlines', 'max-chars', 'maxchars']);

// Runners the guard doesn't read the command of, which fill in its words from their input or their `:::` lists.
const UNREAD_RUNNERS = new Set(['parallel', 'sem']);

/**
 * git config whose words a runner fills in where the guard can't see them: under parallel, or with a variable that a
 * `read`, `mapfile` or `readarray` on the line sets from its input (`… | while read k v; do git config "$k" "$v"; done`).
 * xargs and find are read through RUNTIME_PROBES instead.
 */
function runsGitConfigUnseen(cmd: ResolvedCommand): boolean {
    if (UNREAD_RUNNERS.has(cmd.name)) {
        // Its command, given as words or one string, runs through a shell up to the first `:::` or `::::` list.
        const at = cmd.args.findIndex(a => commandName(a) === 'git' || /(?:^|[\s;&|(`])git\s/.test(a));
        if (at < 0) return false;
        const end = cmd.args.findIndex((a, i) => i > at && /^::::?\+?$/.test(a));
        const text = cmd.args.slice(at, end < 0 ? undefined : end).join(' ');
        // A replacement string is quoted into one word, and -n 1 or -N 1 passes one argument a run. A larger -n or -N,
        // an option that implies -X, or a `{= … =}` expression can put several in one.
        let several = text.includes('{=');
        for (const [name, value] of parseOptions(cmd.args.slice(0, at), PARALLEL_OPTIONS).options) {
            if (PARALLEL_ARG_COUNTS.has(name)) several ||= value !== '1';
            else if (PARALLEL_SEVERAL.has(name)) several = true;
        }
        const placeholder = /\{[^{}\s]*\}/g;
        let steps: ResolvedCommand[];
        try {
            steps = extractCommands(placeholder.test(text) ? text.replace(placeholder, FILLED) : `${text} ${FILLED}`);
        } catch {
            return true;
        }
        return steps.some(step => gitConfigFillRisky(step, several));
    }
    if (cmd.name !== 'git' || cmd.args[gitSubcommandIndex(cmd.args)] !== 'config' || !cmd.args.some(a => a.includes('$'))) return false;
    const names = [...inputVariables(cmd.script?.command ?? cmd.raw)].filter(n => /^[A-Za-z_][A-Za-z0-9_]*$/.test(n));
    if (!names.length) return false;
    const read = new RegExp(`\\$(?:\\{(?:${names.join('|')})(?![A-Za-z0-9_])[^}]*\\}|(?:${names.join('|')})(?![A-Za-z0-9_]))`, 'g');
    const args = cmd.args.map(a => a.replace(read, FILLED));
    // A variable held in quotes stays one argument; unquoted, or as "${a[@]}", it splits into words.
    const words = argumentWords(cmd);
    const several = args.some((a, i) => a !== cmd.args[i] && !(words.length === args.length && staysOneWord(words[i].word)));
    return args.some((a, i) => a !== cmd.args[i]) && gitConfigFillRisky({ ...cmd, args }, several);
}

/**
 * git config with FILLED where a runner puts words it reads, judged as xargs's are: risky when some fill from
 * RUNTIME_PROBES makes it a risky write, with `several` when one FILLED may stand for several words. Reads (`--get`,
 * `--list`, `get`, `list`) stay reads.
 */
function gitConfigFillRisky(step: ResolvedCommand, several: boolean): boolean {
    if (step.name !== 'git' || step.args[gitSubcommandIndex(step.args)] !== 'config') return false;
    return gitSetsRiskyConfig(step) || runtimeReach(step, several) !== null;
}

// bash 5.2's read and mapfile (readarray) options, from `help read` and `help mapfile`: single letters only.
const READ_OPTIONS: OptionTable = {
    short: Object.fromEntries([...'adeiNnprstu'].map(c => [c, c])),
    long: { ...valued('a', 'd', 'i', 'n', 'N', 'p', 't', 'u'), ...flags('e', 'r', 's') },
};
const MAPFILE_OPTIONS: OptionTable = {
    short: Object.fromEntries([...'dnOstuCc'].map(c => [c, c])),
    long: { ...valued('d', 'n', 'O', 's', 'u', 'C', 'c'), ...flags('t') },
};

/** The variables that `read`, `mapfile` or `readarray` on `line` set from their input. */
function inputVariables(line: string): Set<string> {
    const names = new Set<string>();
    let steps: ResolvedCommand[];
    try {
        steps = extractCommands(line);
    } catch {
        return names;
    }
    for (const step of steps) {
        const table = step.name === 'read' ? READ_OPTIONS : step.name === 'mapfile' || step.name === 'readarray' ? MAPFILE_OPTIONS : null;
        if (table === null) continue;
        const { options, operands } = parseOptions(step.args, table);
        // `read -a NAME` reads into the array it names.
        for (const [option, value] of options) if (option === 'a' && value) names.add(value);
        if (step.name === 'read') for (const name of operands.length ? operands : ['REPLY']) names.add(name);
        else names.add(operands.at(-1) ?? 'MAPFILE');
    }
    return names;
}

/** What `git clone <rest>` writes into the new repository's config: its -c and --config values. */
function gitCloneConfig(rest: string[]): string[] {
    return parseOptions(rest, GIT_CLONE_OPTIONS).options.flatMap(([name, value]) => (name === 'config' && value !== undefined ? [value] : []));
}

// The option tables of builtin/config.c, builtin/clone.c and builtin/remote.c's `add` at git v2.51.0.
const GIT_CONFIG_OPTIONS: OptionTable = {
    short: { f: 'file', t: 'type', z: 'null', l: 'list', e: 'edit' },
    long: {
        ...valued('file', 'blob', 'type', 'value', 'url', 'default', 'comment'),
        ...flags('global', 'system', 'local', 'worktree', 'bool', 'int', 'bool-or-int', 'bool-or-str', 'path', 'expiry-date',
            'null', 'name-only', 'show-origin', 'show-scope', 'show-names', 'includes', 'all', 'regexp', 'fixed-value', 'append',
            'get', 'get-all', 'get-regexp', 'get-urlmatch', 'replace-all', 'add', 'unset', 'unset-all', 'rename-section',
            'remove-section', 'list', 'edit', 'get-color', 'get-colorbool'),
    },
};
const GIT_CLONE_OPTIONS: OptionTable = {
    short: { v: 'verbose', q: 'quiet', n: 'no-checkout', l: 'local', s: 'shared', j: 'jobs', o: 'origin', b: 'branch', u: 'upload-pack', c: 'config', 4: 'ipv4', 6: 'ipv6' },
    long: {
        ...valued('jobs', 'template', 'reference', 'reference-if-able', 'origin', 'branch', 'revision', 'upload-pack', 'depth',
            'shallow-since', 'shallow-exclude', 'separate-git-dir', 'ref-format', 'config', 'server-option', 'bundle-uri', 'filter'),
        ...flags('verbose', 'quiet', 'progress', 'reject-shallow', 'no-checkout', 'bare', 'naked', 'mirror', 'local', 'no-hardlinks',
            'shared', 'recurse-submodules', 'recursive', 'dissociate', 'single-branch', 'tags', 'shallow-submodules',
            'also-filter-submodules', 'remote-submodules', 'sparse', 'ipv4', 'ipv6'),
    },
};
const GIT_REMOTE_ADD_OPTIONS: OptionTable = {
    short: { f: 'fetch', t: 'track', m: 'master' },
    long: { ...valued('track', 'master'), ...flags('fetch', 'tags', 'mirror') },
};

// git config's subcommands at v2.51.0 (builtin/config.c), named only as the first word after `config`: `list` and `edit`
// parse options anywhere, the rest only before their first operand. Without one, the legacy form also stops there.
const GIT_CONFIG_SUBCOMMANDS: Record<string, boolean> = { list: false, edit: false, get: true, set: true, unset: true, 'rename-section': true, 'remove-section': true };

/** `git config <args>` read as git v2.51.0 reads it: its subcommand, if the first word names one, then its options. */
function parseGitConfig(args: string[]): { subcommand?: string } & ParsedOptions {
    const subcommand = Object.prototype.hasOwnProperty.call(GIT_CONFIG_SUBCOMMANDS, args[0]) ? args[0] : undefined;
    const parsed = parseOptions(subcommand ? args.slice(1) : args, GIT_CONFIG_OPTIONS, subcommand ? GIT_CONFIG_SUBCOMMANDS[subcommand] : true);
    return { subcommand, ...parsed };
}

/** Value of `git -C <path>` / `--work-tree <path>`, which relocates the
 *  effective working directory. */
function gitRelocatedDir(args: string[]): string | null {
    for (let i = 0; i < args.length - 1; i++) {
        if (args[i] === '-C' || args[i] === '--work-tree') return args[i + 1];
    }
    return null;
}

/** First positional after the subcommand — the remote for push/fetch/pull. */
function gitRemoteArg(args: string[]): string | null {
    for (let j = gitSubcommandIndex(args) + 1; j < args.length; j++) {
        if (args[j].startsWith('-')) continue;
        return args[j];
    }
    return null;
}

function labGitTarget(cmd: ResolvedCommand, cwd: string, line: string): string | null {
    // An alias, or a program from a moved exec path, can act on any checkout or remote, whichever one it is run in.
    if (gitAlias(cmd) !== null || gitMovesExecPath(cmd)) return null;
    const sub = cmd.args[gitSubcommandIndex(cmd.args)];
    // A write to git config is a lab repository's own only when every file it can land in is in a lab checkout, and no
    // other step on the line can move it there from elsewhere. Every step counts, since a pipeline or `&` runs them at
    // once. A clone writes into the checkout it makes, whatever its source.
    if (sub === 'config' || sub === 'remote' || sub === 'clone') {
        const into = gitConfigDestinations(cmd, cwd, line);
        if (!into?.files.every(isLabWorktreePath)) return null;
        const written = lineWrites(line, 0, cmd);
        if (written === null || written.some(t => [into.dir, ...into.files].some(p => movesConfigWrite(t, p)))) return null;
        if (sub === 'config') return into.files[0];
    }
    // git clean touches only its work tree; its words (an `-e` pattern, a pathspec) name no repository.
    if (sub === 'clean') {
        // An exported GIT_WORK_TREE or GIT_DIR elsewhere on the line can move the work tree; only the command's own
        // prefix (which overrides an export) is known.
        const own = (cmd.env ?? []).some(e => e.startsWith('GIT_WORK_TREE='));
        if (!own && /\bGIT_(?:WORK_TREE|DIR)\b/.test(cmd.script?.command ?? cmd.raw)) return null;
        const tree = gitEffectiveDir(cmd.args, cmd.env);
        const dir = tree === undefined ? cwd : pathResolve(cwd, tree);
        return isLabWorktreePath(dir) ? dir : null;
    }
    // An explicit repo URL anywhere in the command decides on its own, and ALL
    // of them must be lab repos — a lab cwd does not launder a push to a prod URL.
    const urls = cmd.args.filter(a => REPO_URL_RE.test(a));
    if (urls.length > 0) {
        return urls.every(isLabRepoRef) ? labRepoRefName(urls[0]) : null;
    }

    // A bare `org/repo` in the remote position decides the same way.
    const remote = gitRemoteArg(cmd.args);
    if (remote && ORG_REPO_RE.test(remote)) {
        return isLabRepoRef(remote) ? labRepoRefName(remote) : null;
    }

    // Bare remote name (`origin`, `upstream`) or none: the checkout decides.
    const effectiveCwd = gitRelocatedDir(cmd.args) ?? cwd;
    return isLabWorktreePath(effectiveCwd) ? effectiveCwd : null;
}

// ── SQL target resolution ────────────────────────────────────────────────────

// `snow` is absent on purpose: Snowflake has no lab tenant.
const LAB_SQL_CLIS = new Set(['psql', 'pg_dump', 'pg_restore', 'pg_dumpall', 'mysql', 'mysqldump']);
const LAB_DB_NAME_RE = /^lab[-_]/i;
// Render Postgres hostnames look like `dpg-xxxx-a.virginia-postgres.render.com`,
// so the reliable lab signals are the DATABASE and USER names, not the host.
const CONNECTION_URI_RE =
    /\b(?:postgres(?:ql)?|mysql|mysqlx|mariadb):\/\/(?:([^:@/\s]*)(?::[^@/\s]*)?@)?([^/?#:\s]*)(?::\d+)?(?:\/([^?#\s]*))?/i;
const SQL_HOST_FLAGS = new Set(['-h', '--host']);
const SQL_USER_FLAGS = new Set(['-U', '--username']);
const SQL_DB_FLAGS = new Set(['-d', '--dbname']);

/**
 * Whether psql SQL may act outside the one database the connection names, which no database-scoped waiver covers: a
 * backslash meta-command anywhere outside a literal (\connect, \gexec, \! and \i among them, at a line's start or
 * after SQL), a statement on a whole database (CREATE, ALTER or DROP DATABASE, a rename included), a role or other
 * object the whole cluster holds, or SQL the scanner can't read (an EXECUTE it can't follow). A waiver is an allowlist:
 * anything else keeps its card.
 */
function psqlLeavesDatabase(text: string, depth = 0, meta = true): string | null {
    for (const s of psqlStatementTexts(text)) {
        const found = destructiveStatements(s, 0, true, false, true).find(st => PG_CLUSTER_ROLE_LABELS.has(st.pattern) || PG_UNREADABLE_LABELS.has(st.pattern));
        if (found) return found.pattern;
    }
    const skeleton = metaSkeleton(withoutCopyData(text));
    if (meta && depth === 0 && skeleton.includes('\\')) return 'a psql meta-command';
    const shared = /\b(?:(?:CREATE|ALTER|DROP)\s+(?:DATABASE|TABLESPACE)|(?:COMMENT|SECURITY\s+LABEL(?:\s+FOR\s+\S+)?)\s+ON\s+(?:DATABASE|TABLESPACE|ROLE))\b/i.exec(skeleton);
    if (shared) {
        const end = skeleton.indexOf(';', shared.index);
        // Comments go, so one can't seem to swallow the statement after it on the card; literals and quoted names stay.
        const shown = sqlSkeleton(withoutCopyData(text), false, true, true).skeleton;
        return shown.slice(shared.index, end < 0 ? undefined : end).replace(/\s+/g, ' ').trim().slice(0, STATEMENT_PREVIEW_CHARS);
    }
    // A DO or function body runs as SQL too, so it is read with the same predicate.
    if (depth >= SQL_RECURSION_LIMIT) return null;
    for (const m of text.matchAll(/\$([A-Za-z_]\w*)?\$([\s\S]*?)\$\1\$/g)) {
        const inner = psqlLeavesDatabase(m[2], depth + 1, meta);
        if (inner) return inner;
    }
    return null;
}

/** psqlLeavesDatabase over the SQL a psql step's input holds, as far as the guard reads it; `meta` counts meta-commands. */
function changesClusterRoles(cmd: ResolvedCommand, meta = true): boolean {
    if (cmd.name === 'pg_restore') {
        // --create restores into the database the archive names, not the one -d connects to.
        const opts = pgRestoreOptions(cmd.args);
        return opts === null || opts.some(([o]) => o === '--create' || o === '-C');
    }
    return cmd.name === 'psql' && psqlLeavingStatement(cmd, meta) !== null;
}

/** The first statement in a psql step's SQL, -v values included as the write check reads them, that leaves its database. */
function psqlLeavingStatement(cmd: ResolvedCommand, meta = true): string | null {
    const texts = sqlInputFor(cmd).texts;
    return [...texts, ...psqlVariableValues(cmd, texts)].map(t => psqlLeavesDatabase(t, 0, meta)).find(l => l !== null) ?? null;
}

function labSqlTarget(cmd: ResolvedCommand): string | null {
    const { args } = cmd;
    if (cmd.name === 'mysql') {
        const db = mysqlDatabase(args);
        if (db === undefined || !args.includes(`--database=${db}`) || args.some(a => a === '-D' || /^-[^-]*D/.test(a) || a === '--database')) return null;
        return LAB_DB_NAME_RE.test(db) && !mysqlLeavesDatabase(cmd, db) ? db : null;
    }
    if (cmd.name === 'psql' || cmd.name === 'pg_restore') {
        // Without -X a psqlrc file runs first, and it can \connect to another database.
        if (cmd.name === 'psql' && !args.some(a => a === '--no-psqlrc' || /^-[A-Za-z]*X/.test(a))) return null;
        // The database decides, named the ways main read it: -d or --dbname, or a connection string. A plain operand
        // never named a Lab database there, and pg_restore's operand is its archive.
        const { database, hidden, named, conninfo } = libpqTarget(args, cmd.env ?? []);
        if (hidden !== undefined || !(named === 'option' || (named === 'operand' && conninfo && cmd.name === 'psql'))) return null;
        return database !== undefined && LAB_DB_NAME_RE.test(database) ? database : null;
    }
    // The database the step selects decides. A Lab-named user or host can reach any database, so neither proves one.
    let db: string | undefined;
    const fromConnection = (value: string): string | undefined => {
        const uri = CONNECTION_URI_RE.exec(value);
        if (uri) return uri[3] || undefined;
        return /\b(?:dbname|database)=([^\s'"]+)/i.exec(value)?.[1];
    };
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        const eq = a.match(/^(?:--dbname|--database)=(.+)$/);
        if (eq) {
            db = fromConnection(eq[1]) ?? eq[1];
            continue;
        }
        if (SQL_DB_FLAGS.has(a) || a === '-D' || a === '--database') {
            const v = args[i + 1];
            if (v !== undefined && !v.startsWith('-')) db = fromConnection(v) ?? v;
            i++;
            continue;
        }
        if (SQL_HOST_FLAGS.has(a) || SQL_USER_FLAGS.has(a)) {
            i++;
            continue;
        }
        db = fromConnection(a) ?? db;
    }
    return db !== undefined && LAB_DB_NAME_RE.test(db) ? db : null;
}

// mysql's short options that take a value; -p takes one only attached.
const MYSQL_SHORT_VALUES = 'DehPSu';
const MYSQL_LONG_VALUES = new Set(['--database', '--execute', '--host', '--port', '--socket', '--user', '--default-character-set', '--login-path',
    '--defaults-file', '--defaults-extra-file', '--init-command', '--pager', '--prompt', '--tee', '--protocol', '--bind-address']);

/**
 * The database mysql uses: its first operand, which overrides -D and --database, else the last of those. Undefined
 * for a long option the guard can't place, whose value could be read as the operand.
 */
function mysqlDatabase(args: string[]): string | undefined {
    let option: string | undefined;
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === '--') return args[i + 1] ?? option;
        if (a.startsWith('--')) {
            const eq = a.indexOf('=');
            const name = eq < 0 ? a : a.slice(0, eq);
            const value = eq < 0 ? (MYSQL_LONG_VALUES.has(name) ? args[++i] : undefined) : a.slice(eq + 1);
            if (eq < 0 && !MYSQL_LONG_VALUES.has(name) && !/^--(?:no-|skip-|disable-|enable-)?[a-z-]+$/.test(name)) return undefined;
            if (name === '--database') option = value;
            continue;
        }
        if (a.length > 1 && a.startsWith('-')) {
            for (let j = 1; j < a.length; j++) {
                if (!MYSQL_SHORT_VALUES.includes(a[j])) {
                    if (a[j] === 'p') break;
                    continue;
                }
                const value = j + 1 < a.length ? a.slice(j + 1) : args[++i];
                if (a[j] === 'D') option = value;
                break;
            }
            continue;
        }
        return a;
    }
    return option;
}

/**
 * Whether MySQL SQL may act outside the default database -D selects, which sets only the default: any qualified name
 * (db.table, or a quoted name the skeleton blanks, whose dot stays), a USE, CONNECT or SOURCE, a client command
 * (\u and the rest), or a statement on a whole database or schema. An allowlist, like the psql one: anything else, or
 * input the guard can't read, keeps its card.
 */
function mysqlLeavesDatabase(cmd: ResolvedCommand, db: string): boolean {
    const input = sqlInputFor(cmd);
    if (input.unreadable) return true;
    // The texts include every argument; only -e's value is SQL, so the others (a dotted host among them) are left out.
    const notSql = new Set(cmd.args.filter((a, i) => !/^(?:-e|--execute)$/.test(cmd.args[i - 1] ?? '') && !/^(?:-e.|--execute=)/.test(a)));
    return input.texts.filter(t => !notSql.has(t)).some(text => {
        const skeleton = stripSqlLiteralsAndComments(text);
        // Any qualifier other than the selected database, a table.column included, keeps the card; so does a quoted one
        // the skeleton blanks, whose dot stays with nothing written before it.
        const qualifiers = [...skeleton.matchAll(/(\S*?)\s*\.\s*[A-Za-z_$`]/g)].map(m => /([\w$]+)$/.exec(m[1])?.[1]);
        if (qualifiers.some(q => q !== db)) return true;
        return /\b(?:CREATE|ALTER|DROP)\s+TABLESPACE\b/i.test(skeleton) || skeleton.includes('\\')
            || /(?:^|;)\s*(?:USE|CONNECT|SOURCE)\b/i.test(skeleton) || /\b(?:CREATE|ALTER|DROP|RENAME)\s+(?:DATABASE|SCHEMA)\b/i.test(skeleton);
    });
}

// ── Platform / service target resolution ─────────────────────────────────────

const LAB_RESOURCE_RE = /^lab-/;

/**
 * The one resource a render command acts on, when `accepts` vouches for it and for every resource id the line names.
 * Only a `proof` command qualifies (one that acts on the resource it names and runs no other program), read word by
 * word against its own flags, with exactly one operand.
 */
function renderProvenTarget(cmd: ResolvedCommand, accepts: (resource: string) => boolean): string | null {
    const shape = renderShape(cmd.args);
    if (shape?.entry.kind !== 'proof' || shape.output === 'interactive' || shape.help) return null;
    if (shape.operands.length !== 1 || !accepts(shape.operands[0])) return null;
    return renderResourceIds(cmd.args).every(accepts) ? shape.operands[0] : null;
}

function labRenderTarget(cmd: ResolvedCommand): string | null {
    return renderProvenTarget(cmd, r => LAB_RESOURCE_RE.test(r) && !RENDER_RESOURCE_ID_RE.test(r));
}

// `gh repo delete` is exempt for LAB-* under that lab org ONLY. A configured
// extra repo is deliberately not deletable without approval: it is lab-writable,
// not lab-disposable — its name does not start with `LAB-`, so the
// case-insensitive `ghDeletable` pattern still refuses it.
function labGhTarget(cmd: ResolvedCommand): string | null {
    const target = cmd.args[2];
    if (!target) return null;
    const { ghDeletable } = currentLabScope();
    return ghDeletable?.test(target) ? target : null;
}

/**
 * PREDICATE 2 — lab target.
 *
 * Returns the matched target's name (used in the stderr log line) or null.
 * Fails CLOSED: every family it does not recognize, and every target it cannot
 * read literally out of the resolved command, returns null and stays gated.
 */
export function labTargetOf(cmd: ResolvedCommand, cwd: string = currentWorkingDir(), line = cmd.script?.command ?? cmd.raw): string | null {
    switch (cmd.name) {
        case 'git':
            return labGitTarget(cmd, cwd, line);
        case 'render':
            return labRenderTarget(cmd);
        case 'gh':
            return cmd.args[0] === 'repo' && cmd.args[1] === 'delete' ? labGhTarget(cmd) : null;
        default:
            return LAB_SQL_CLIS.has(cmd.name) && !changesClusterRoles(cmd) ? labSqlTarget(cmd) : null;
    }
}

/** Boolean form of labTargetOf. */
export function isLabTarget(cmd: ResolvedCommand, cwd: string = currentWorkingDir()): boolean {
    return labTargetOf(cmd, cwd) !== null;
}

function logLabScope(message: string): void {
    console.error(`lab-scope: ${message}`);
}

// ── Dev-scope exemption ──────────────────────────────────────────────────────
// Destructive SQL aimed only at databases the operator lists as dev runs without
// approval, in every session: an approval prompt for every scratch-table DROP
// teaches the approver to click yes on the ones that matter. Which databases, on
// which Snowflake connection, is deployment data in an untracked
// `dev-scope.local.json`, found like lab-scope.local.json:
//   {"snowflake": [{"connection": "<name>", "databases": ["<dev db>", …]}]}
// No readable, valid file exempts nothing.
//
// The exemption is by database, never by whole connection: a "dev" connection
// commonly shares its account and role with prod, so only the target's database
// says what a statement can reach. It fails closed: the command must be a bare
// `snow sql` with a literal `-c`/`--connection` and only flags known not to change
// account, identity, role or config; nothing in the command may assign, export
// or source anything; and every destructive statement must name its target fully
// qualified inside a listed database, with no variables, templating, scripting
// blocks, IDENTIFIER() or EXECUTE IMMEDIATE.

export const DEV_SCOPE_FILE_ENV = 'BOOTSTRAP_DEV_SCOPE_FILE';
const DEV_SCOPE_FILE = 'dev-scope.local.json';
const SNOWFLAKE_NAME_RE = /^[A-Za-z0-9_.-]{1,128}$/;

export interface DevLogin {
    user: string;
    account: string;
    verifiedUntil?: string;
}

export interface DevScope {
    snowflake: Array<{ connection: string; databases: string[]; login?: DevLogin; dbtAccounts?: string[] }>;
    render?: { resources: string[] };
    standingGrants?: Record<string, string[]>;
    ownRoles?: Record<string, string[]>;
}

/**
 * Statement classes an operator can grant a connection's role standing permission for, card-free, in the dev-scope
 * file as `"standingGrants": { "<connection>": ["CREATE DATABASE", …] }`. `account-admin` is the whole recoverable
 * administration class: databases, schemas, warehouses, roles, tasks and notification integrations created or altered,
 * grants and revokes between roles and to shares, shares and reader accounts. `"ownRoles": { "<connection>": [role] }`
 * names the roles a connection may switch to with USE ROLE without leaving its grant.
 */
export const STANDING_GRANT_CLASSES = new Set(['account-admin', 'CREATE DATABASE', 'CREATE WAREHOUSE', 'ALTER WAREHOUSE', 'CREATE SHARE',
    'ALTER SHARE ADD ACCOUNTS', 'CREATE MANAGED ACCOUNT', 'GRANT USAGE TO SHARE', 'GRANT SELECT TO SHARE', 'GRANT REFERENCE_USAGE TO SHARE']);

/** The standing-grant classes one statement (as a skeleton) needs; null when it is none of them. */
function standingGrantClasses(skeleton: string): string[] | null {
    const s = skeleton.trim().replace(/\s+/g, ' ');
    if (DATA_BEARING_ADMIN.test(s)) return null;
    if (/^CREATE (?:TRANSIENT )?DATABASE (?!ROLE\b)/i.test(s)) return ['CREATE DATABASE'];
    if (/^CREATE WAREHOUSE\b/i.test(s)) return ['CREATE WAREHOUSE'];
    if (/^ALTER WAREHOUSE\b/i.test(s)) return ['ALTER WAREHOUSE'];
    if (/^CREATE SHARE\b/i.test(s)) return ['CREATE SHARE'];
    if (/^ALTER SHARE (?:IF EXISTS )?\S+ ADD ACCOUNTS?\b/i.test(s)) return ['ALTER SHARE ADD ACCOUNTS'];
    if (/^CREATE MANAGED ACCOUNT\b/i.test(s)) return ['CREATE MANAGED ACCOUNT'];
    const grant = /^GRANT ([A-Z_][A-Z_ ,]*?) ON .+ TO SHARE \S+$/i.exec(s);
    if (grant) return grant[1].split(',').map(p => `GRANT ${p.trim().toUpperCase()} TO SHARE`);
    return null;
}

// Statements that copy or move data while they look like administration: a clone, a refresh from a primary, replication.
// RESUME starts a task's stored statement, and FROM BACKUP SET restores a database's data.
const DATA_BEARING_ADMIN = /\b(?:CLONE|REFRESH|REPLICA\s+OF|(?:ENABLE|DISABLE)\s+(?:REPLICATION|FAILOVER)|PRIMARY|FROM\s+BACKUP\s+SET)\b|^\s*ALTER\s+TASK\b[\s\S]*\bRESUME\b/i;

/**
 * The statement a task (or alert, pipe) runs, after its top-level AS, as text and skeleton; null when it has none:
 * an ALTER TASK that only suspends, resumes or sets a property.
 */
function taskBody(text: string, skeleton: string): { text: string; skeleton: string } | null {
    const at = skeleton.search(/\bAS\b/i);
    return at < 0 ? null : { text: text.slice(at + 2), skeleton: skeleton.slice(at + 2) };
}

/** The object a write or destructive statement names: writeTarget's, or the table a DELETE, TRUNCATE or MERGE acts on. */
function bodyTarget(text: string): { kind: string; parts: string[] } | null {
    const found = writeTarget(text);
    if (found) return found;
    const m = /^\s*(?:DELETE\s+FROM|TRUNCATE\s+(?:TABLE\s+)?(?:IF\s+EXISTS\s+)?|MERGE\s+INTO)\s+((?:"(?:[^"]|"")+"|[A-Za-z0-9_$]+)(?:\.(?:"(?:[^"]|"")+"|[A-Za-z0-9_$]+))*)(?![\w$."]|\s*,)/i.exec(oneLine(text));
    const parts = m?.[1].match(/"(?:[^"]|"")+"|[^.]+/g)?.map(snowflakeIdentifier) ?? [];
    return m && parts.every(p => p !== null) ? { kind: 'table', parts: parts as string[] } : null;
}

/** Whether a statement (as a skeleton) is in the account-admin standing-grant class. */
function accountAdminStatement(skeleton: string): boolean {
    const s = skeleton.trim().replace(/\s+/g, ' ');
    if (DATA_BEARING_ADMIN.test(s)) return false;
    return /^(?:CREATE|ALTER) (?:TRANSIENT )?(?:DATABASE|SCHEMA|WAREHOUSE|ROLE|TASK|SHARE|NOTIFICATION INTEGRATION|DATABASE ROLE)\b/i.test(s)
        || /^CREATE MANAGED ACCOUNT\b/i.test(s)
        || /^GRANT .+ TO (?:DATABASE )?(?:ROLE|SHARE) \S+(?: WITH GRANT OPTION)?$/i.test(s)
        || /^REVOKE .+ FROM (?:DATABASE )?(?:ROLE|SHARE) \S+(?: (?:CASCADE|RESTRICT))?$/i.test(s);
}

/** Parse a dev-scope file's text. Null when anything about it is unusable. */
export function parseDevScope(text: string): DevScope | null {
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch {
        return null;
    }
    const entries = (raw as { snowflake?: unknown } | null)?.snowflake;
    if (!Array.isArray(entries)) return null;
    // Two entries of one name would let the guard and the verifier each read a different one.
    if (new Set(entries.map(e => e?.connection)).size !== entries.length) return null;
    for (const e of entries) {
        if (!e || typeof e !== 'object' || typeof e.connection !== 'string' || !SNOWFLAKE_NAME_RE.test(e.connection)) return null;
        if (!Array.isArray(e.databases) || e.databases.length === 0
            || !e.databases.every((d: unknown) => typeof d === 'string' && /^[A-Za-z_][A-Za-z0-9_$]{0,254}$/.test(d))) {
            return null;
        }
        if (e.dbtAccounts !== undefined && (!Array.isArray(e.dbtAccounts) || !e.dbtAccounts.every((a: unknown) => typeof a === 'string' && /^[A-Za-z0-9._-]{1,255}$/.test(a)))) {
            return null;
        }
        if (e.login !== undefined) {
            const l = e.login;
            if (!l || typeof l !== 'object' || typeof l.user !== 'string' || !SNOWFLAKE_NAME_RE.test(l.user)
                || typeof l.account !== 'string' || !SNOWFLAKE_NAME_RE.test(l.account)
                || (l.verifiedUntil !== undefined && typeof l.verifiedUntil !== 'string')) {
                return null;
            }
        }
    }
    const scope: DevScope = { snowflake: entries as DevScope['snowflake'] };
    const grants = (raw as { standingGrants?: unknown }).standingGrants;
    if (grants !== undefined) {
        if (!grants || typeof grants !== 'object' || Array.isArray(grants)) return null;
        for (const [connection, classes] of Object.entries(grants)) {
            if (!SNOWFLAKE_NAME_RE.test(connection) || !Array.isArray(classes)
                || !classes.every((c: unknown) => typeof c === 'string' && STANDING_GRANT_CLASSES.has(c))) {
                return null;
            }
        }
        scope.standingGrants = grants as Record<string, string[]>;
    }
    const own = (raw as { ownRoles?: unknown }).ownRoles;
    if (own !== undefined) {
        if (!own || typeof own !== 'object' || Array.isArray(own)) return null;
        for (const [connection, roles] of Object.entries(own)) {
            if (!SNOWFLAKE_NAME_RE.test(connection) || !Array.isArray(roles)
                || !roles.every((r: unknown) => typeof r === 'string' && /^[A-Za-z_][A-Za-z0-9_$]{0,254}$/.test(r))) {
                return null;
            }
        }
        scope.ownRoles = own as Record<string, string[]>;
    }
    const render = (raw as { render?: unknown }).render;
    if (render === undefined) return scope;
    const resources = (render as { resources?: unknown } | null)?.resources;
    if (!Array.isArray(resources) || resources.length === 0
        || !resources.every((r: unknown) => typeof r === 'string' && RENDER_RESOURCE_ID_RE.test(r))) {
        return null;
    }
    return { ...scope, render: { resources: resources as string[] } };
}

/** The words of a render command as the shell passes them, or null when the guard can't line them up with the script. */
function renderWords(cmd: ResolvedCommand): any[] | null {
    const script = cmd.script;
    if (!script || cmd.pos === undefined) return null;
    let node: any;
    try {
        node = walkCommandNodes(parseShell(script.command)).find(n => n.pos === cmd.pos);
    } catch {
        return null;
    }
    const words: any[] = node?.suffix ?? [];
    return words.length === cmd.args.length && words.every((w, i) => wordValue(w) === cmd.args[i]) ? words : null;
}

/** A quoted word that holds no expansion is plain text the remote side reads, so its `$` or `*` is no reason to hold. */
function renderLiteralArgs(cmd: ResolvedCommand): string[] {
    const words = renderWords(cmd);
    if (!words) return cmd.args;
    return cmd.args.map((arg, i) => {
        const parts: any[] = words[i].parts ?? [];
        const literal = parts.length > 0 && parts.every(part => part?.type === 'SingleQuoted'
            || (part?.type === 'DoubleQuoted' && (part.parts ?? []).every((inner: any) => inner?.type === 'Literal')));
        return literal ? arg.replace(new RegExp(RENDER_EXPANDS.source, 'g'), '_') : arg;
    });
}

/** A read of a listed resource the command table can't take: help on it, its deploy or job list, or one line of SQL. */
function renderDevRead(args: string[], listed: Set<string>): string | null {
    const [command, second, third, ...rest] = args;
    if (args.length === 3 && RENDER_KNOWN.has(command) && listed.has(second) && /^(?:-h|--help)$/.test(third)) return second;
    const output = (flag: string, value?: string) => /^(?:-o|--output)$/.test(flag) && RENDER_PLAIN_OUTPUT.has(value ?? '');
    if ((command === 'deploys' || command === 'jobs') && second === 'list' && listed.has(third)) {
        for (let i = 0; i < rest.length; i += 2) {
            if (!output(rest[i], rest[i + 1]) && !(rest[i] === '--limit' && /^\d+$/.test(rest[i + 1] ?? ''))) return null;
        }
        return third;
    }
    if (command !== 'psql' || !listed.has(second)) return null;
    const flags = args.slice(2);
    let sql = 0;
    for (let i = 0; i < flags.length; i += 2) {
        const value = flags[i + 1];
        // psql runs a backslash command as its own program, so only plain SQL counts.
        if (/^(?:-c|--command)$/.test(flags[i]) && value !== undefined && !value.includes('\\')) sql++;
        else if (!output(flags[i], value)) return null;
    }
    return sql === 1 ? second : null;
}

/** Whether this is the line's only command: anything else there can change what it reads, or take what it prints and act on it. */
function runsAlone(cmd: ResolvedCommand): boolean {
    const line = cmd.script?.command;
    return line !== undefined && !changesShellState(line) && extractCommands(line).length === 1;
}

/** Whether what runs can differ from what the line shows: a path or prefix, an earlier change on the line, or SQL that runs a program. */
// Clients that read PGPASSWORD only as libpq's password.
const PG_DIRECT_CLIENTS = new Set(['psql', 'dropdb', 'createdb', 'pg_dump', 'pg_dumpall', 'pg_restore']);

function programCanDiffer(cmd: ResolvedCommand): boolean {
    const line = cmd.script?.command;
    // For a direct Postgres client PGPASSWORD only authenticates, so setting it, as a prefix or by export, leaves the
    // program where it is. Any other client may read it, or a name beside it, differently.
    const authOnly = (assignments: string[]) => PG_DIRECT_CLIENTS.has(cmd.name) ? assignments.every(a => /^PGPASSWORD=/.test(a)) : !assignments.length;
    if (line === undefined) return true;
    // Only what runs before the step can change it, judged by position in the whole parse; a loop runs its body again,
    // so there the whole line counts.
    const looped = /\b(?:for|while|until)\b/.test(line);
    const after = cmd.pos === undefined || looped ? Infinity : cmd.pos + cmd.raw.length;
    const before = (c: ResolvedCommand) => looped || cmd.pos === undefined || c.pos === undefined || c.pos < cmd.pos;
    return !authOnly(cmd.env ?? []) || new RegExp(`(?:^|\\s)\\S*/${cmd.name}\\s`).test(cmd.raw)
        || changesShellState(line, name => name === 'PGPASSWORD' && PG_DIRECT_CLIENTS.has(cmd.name), after) || extractCommands(line).some(c => before(c) && ENVIRONMENT_CHANGERS.has(c.name) && !(c.name === 'export' && c.args.length > 0 && authOnly(c.args)))
        || cmd.args.some(a => a.search(COPY_PROGRAM) >= 0);
}

function renderDevTarget(cmd: ResolvedCommand): string | null {
    // An assignment, `env`, `sudo`, a package runner or a path can run another render, or this one against another host.
    if (!RENDER_UNDER_SAFE_WRAPPERS_RE.test(cmd.raw) || cmd.env?.length) return null;
    // Render keeps no backup of a deleted datastore, so even a listed dev one keeps its card.
    if (RENDER_DATASTORE_DELETE.test(renderShape(cmd.args)?.command ?? '')) return null;
    const listed = new Set(currentDevScope()?.render?.resources ?? []);
    if (renderPsqlPrivilegeChange(cmd.args)) return null;
    const args = renderLiteralArgs(cmd);
    const accepts = (r: string) => listed.has(r);
    const unread = args.some(a => RENDER_EXPANDS.test(a)) || programCanDiffer(cmd) || (cmd.args[0] === 'psql' && !runsAlone(cmd));
    const read = unread ? null : renderDevRead(args, listed);
    const target = read && renderResourceIds(args).every(accepts) ? read : renderProvenTarget({ ...cmd, args }, accepts);
    return target ? `render resource ${target}` : null;
}

/** A role or privilege change in render psql's SQL, which keeps its card even on a listed dev database. */
function renderPsqlPrivilegeChange(args: string[]): string | null {
    if (args[0] !== 'psql') return null;
    for (const word of args.slice(2)) {
        const sql = word.replace(/^(?:--command=|-c)/, '');
        // A grant on the dev database's own objects stays waived; a role, which the whole cluster holds, does not, and
        // nor does SQL the scanner can't read (EXECUTE format(…), a body in another language), which may change one.
        const leaves = psqlLeavesDatabase(sql);
        if (leaves) return leaves;
    }
    return null;
}

/** Whether each word the guard can't read is quoted SQL for render psql: anywhere else it can be, or split into, another target or flag. */
function renderExpansionsAreSql(cmd: ResolvedCommand): boolean {
    if (!cmd.args.some(a => RENDER_EXPANDS.test(a))) return true;
    const words = renderWords(cmd);
    const quoted = (part: any) => part?.type === 'SingleQuoted' || part?.type === 'DoubleQuoted';
    return !!words && cmd.args.every((a, i) => !RENDER_EXPANDS.test(a)
        || (cmd.args[0] === 'psql' && /^(?:-c|--command)$/.test(cmd.args[i - 1] ?? '') && !a.startsWith('$') && !a.includes('@') && !!words[i].parts?.length && words[i].parts.every(quoted)));
}

/** The listed dev resources a held step acts on, when every resource it names is listed; null names no dev resource it can be sure of. */
/** Whether every psql backslash command in a word is \copy loading a named file, which runs no program. */
function onlyCopiesFromFiles(word: string): boolean {
    const metas = [...word.matchAll(/\\([A-Za-z!?]+)/g)];
    return metas.length > 0 && metas.every(m => m[1].toLowerCase() === 'copy')
        && word.split('\n').filter(l => l.includes('\\')).every(l =>
            /^\s*\\copy\s+[^\\]*?\bfrom\s+(?!program\b|p?stdin\b)(?:'[^'\\]*'|"[^"\\]*"|[^\s;'"\\]+)[^\\]*$/i.test(l));
}

function renderDevHeld(cmd: ResolvedCommand, psqlrcAllowed = false): string[] | null {
    // A PGPASSWORD prefix is the one assignment that leaves the step where it is.
    const raw = (cmd.env ?? []).every(e => /^PGPASSWORD=/.test(e)) ? cmd.raw.replace(/^(?:PGPASSWORD=(?:'[^']*'|"(?:[^"\\]|\\.)*"|[^\s'"]+)\s+)+/, '') : cmd.raw;
    if (!raw.startsWith(`${cmd.name} `) || programCanDiffer(cmd) || !renderEnvironmentProven(cmd, cmd.script?.command)) return null;
    const listed = new Set(currentDevScope()?.render?.resources ?? []);
    const ids = [...new Set(renderResourceIds(cmd.args))];
    if (!ids.length || !ids.every(id => listed.has(id))) return null;
    // `--` hands psql or ssh its own arguments, and a backslash runs a program, so either can leave the named resource.
    if (cmd.args.some(a => a === '--' || (a.includes('\\') && !(cmd.name === 'psql' && onlyCopiesFromFiles(a))))) return null;
    if (cmd.name === 'render') {
        if (!renderExpansionsAreSql(cmd)) return null;
        const shape = renderShape(cmd.args);
        return (shape ? shape.entry.kind === 'proof' && shape.operands.length === 1 : !RENDER_EXPANDS.test(cmd.args[0]) && listed.has(cmd.args[1])) ? ids : null;
    }
    return pgStaysOnListedHost(cmd, ids, psqlrcAllowed) ? ids : null;
}

const isListedPgHost = (host: string | undefined, ids: string[]): boolean =>
    ids.some(id => !!host?.startsWith(`${id}.`) && /^[a-z0-9-]+-postgres\.render\.com$/.test(host.slice(id.length + 1)));

/**
 * Whether every SQL file a psql step reads with -f is readable and holds no backslash command other than \copy from a
 * named file: a file's \connect or \! would leave the listed host, as on the line.
 */
function readsOnlyPlainFiles(cmd: ResolvedCommand): boolean {
    if (!cmd.args.some(a => /^-[A-Za-z]*f/.test(a) || a.startsWith('--file'))) return false;
    const input = sqlInputFor(cmd);
    return !input.unreadable && input.texts.every(t => !t.includes('\\') || onlyCopiesFromFiles(t));
}

/** Whether a listed database is the client's one target, read as strictly as the scratch Postgres exemption reads it. */
function pgStaysOnListedHost(cmd: ResolvedCommand, ids: string[], psqlrcAllowed: boolean): boolean {
    if (cmd.chdir !== undefined || LIBPQ_REDIRECT_ENV.some(k => LIVE_LOCAL_PG_HOST.env[k] !== undefined)) return false;
    // A double-quoted \copy that loads a named file keeps its backslash, and is still one literal word.
    const literalWord = (w: string, i: number) => isLiteralShellWord(w)
        || (cmd.name === 'psql' && /^"[^"$`]*"$/.test(w) && onlyCopiesFromFiles(cmd.args[i]));
    if (!writtenArgs(cmd)?.every(literalWord)) return false;
    const target = cmd.name === 'psql' ? psqlTarget(cmd.args, readsOnlyPlainFiles(cmd)) : cmd.name === 'dropdb' ? dropdbTarget(cmd.args) : cmd.name === 'pg_restore' ? pgRestoreTarget(cmd.args) : null;
    return !!target && (psqlrcAllowed || target.noPsqlrc) && isListedPgHost(target.host, ids);
}

const renderDeletesDatastore = (cmd: ResolvedCommand): boolean =>
    cmd.name === 'dropdb' || RENDER_DATASTORE_DELETE.test(renderShape(cmd.args)?.command ?? '');

type GatedStep = { cmd: ResolvedCommand; reason: string; outer: ResolvedCommand };

/** What a step held on listed dev resources says instead of calling itself production. */
function renderDevHoldReason(cmd: ResolvedCommand, reason: string): string {
    const psqlLeaves = cmd.name === 'psql' && reason.includes(SQL_WRITE)
        ? psqlLeavingStatement(cmd, false) : null;
    const ids = reason.includes(RENDER_CHANGE_REASON) || psqlLeaves ? renderDevHeld(cmd) : null;
    if (!ids) return reason;
    const privilege = cmd.name === 'render' ? renderPsqlPrivilegeChange(cmd.args) : psqlLeaves;
    const why = renderDeletesDatastore(cmd) ? 'Render keeps no backup of a deleted datastore'
        : privilege && PG_CLUSTER_ROLE_LABELS.has(privilege) ? `it changes roles or objects the whole cluster holds (${privilege}), not only this database`
        : privilege === '\\connect' ? 'its SQL connects to another database (\\connect), which the listing does not cover'
        : privilege && !PG_UNREADABLE_LABELS.has(privilege) ? `its SQL acts outside this database (${privilege}), which the listing does not cover`
        : privilege ? `it runs SQL the guard can't read (${privilege}), which could change roles or privileges`
        : "the guard can't confirm what this form does there";
    return `${RENDER_DEV_HOLD} ${ids.join(', ')}: ${why}.`;
}

/** The refusal for a psql that only -X keeps off the dev hold: a card would leave the agent waiting on a person for a fix of its own. */
function renderDevPsqlFix(cmd: ResolvedCommand): string | null {
    if (cmd.name !== 'psql' || !onlyListedRender(cmd) || cmd.args.some(a => a === '--no-psqlrc' || /^-[A-Za-z]*X/.test(a))) return null;
    const ids = [...new Set(renderResourceIds(cmd.args))];
    return `Add -X: psql on dev database ${ids.join(', ')} is read as dev only with -X (--no-psqlrc), since a psqlrc file can connect somewhere other than the -h shown. Run the same command again with -X added.`;
}

/**
 * Why a render proof command on a listed dev resource is refused rather than carded: its only obstacle is a variable or
 * command substitution the guard can't read, which writing out clears. Null when anything else stands in the way, or
 * when a word is literal text (a single-quoted `$`), which no rewrite can drop.
 */
function renderDevExpansionFix(cmd: ResolvedCommand): string | null {
    const script = cmd.script;
    if (!script || !cmd.args.some(a => RENDER_EXPANDS.test(a))) return null;
    const words = renderWords(cmd);
    if (!words) return null;
    script.view ??= viewShell(script.command);
    const unread: string[] = [];
    const args: string[] = [];
    for (let i = 0; i < cmd.args.length; i++) {
        if (!RENDER_EXPANDS.test(cmd.args[i])) {
            args.push(cmd.args[i]);
            continue;
        }
        let written = '';
        for (const part of words[i].parts ?? []) {
            if (part?.type === 'Literal' || part?.type === 'SingleQuoted') {
                written += String(part.value ?? '');
                continue;
            }
            // Unquoted, an expansion can split into several words, a second operand or a flag among them.
            if (part?.type !== 'DoubleQuoted') return null;
            for (const inner of part.parts ?? []) {
                if (inner?.type === 'Literal') {
                    written += String(inner.value ?? '');
                    continue;
                }
                const text = String(inner?.text ?? '');
                // "$@" and "${a[@]}" stay several words inside quotes.
                if (text.includes('@')) return null;
                if (!evalWord(`"${text}"`, script.view, words[i].pos).unresolved.length) return null;
                if (!unread.includes(text)) unread.push(text);
                // `_` can't appear in a resource id, so a written-out operand never reads as a listed one.
                written += '_';
            }
        }
        args.push(written);
    }
    const listed = new Set(currentDevScope()?.render?.resources ?? []);
    const target = renderProvenTarget({ ...cmd, args }, r => listed.has(r));
    if (target === null) return null;
    const named = unread.map(u => `\`${clip(u, 80)}\``).join(', ');
    return `${target} is listed as dev, but ${named} can't be read before the command runs, so the guard can't see what it does. Write the value out (a secret belongs in the service's environment instead) and it runs without approval.`;
}

function currentDevScope(): DevScope | null {
    const file = deploymentFilePath(DEV_SCOPE_FILE, DEV_SCOPE_FILE_ENV);
    if (!file) return null;
    try {
        return parseDevScope(readFileSync(file, 'utf-8'));
    } catch {
        return null;
    }
}

// The only `snow sql` options an exempt command may carry: none of them changes
// the account, user, role, credentials, config or the SQL that runs.
const SNOW_SQL_VALUE_FLAGS = new Set(['-c', '--connection', '-q', '--query', '--format', '--warehouse', '--enable-templating']);
const SNOW_SQL_BARE_FLAGS = new Set(['--silent', '--verbose', '--debug', '--enhanced-exit-codes']);
// Wrappers that leave the command's user and environment alone (`sudo` and `env` do not, so they never qualify).
const SAFE_WRAPPERS_PREFIX = String.raw`^(?:(?:g?timeout\s+\d+(?:\.\d+)?[smhd]?|nohup|time)\s+)*`;
const SNOW_UNDER_SAFE_WRAPPERS_RE = new RegExp(`${SAFE_WRAPPERS_PREFIX}snow\\s`);
const RENDER_UNDER_SAFE_WRAPPERS_RE = new RegExp(`${SAFE_WRAPPERS_PREFIX}render\\s`);
// Commands that change what a later command sees: its environment, or code it sources.
const ENVIRONMENT_CHANGERS = new Set(['export', 'set', 'source', '.', 'declare', 'typeset', 'env', 'eval', 'readonly', 'local', 'alias', 'unset', 'read', 'mapfile', 'readarray', 'getopts', 'let', 'trap']);

// The `set` options that only make this shell stop on an error or an unset name. Every other one can reach a later
// command: `-a` exports what is assigned, `-k` hands it assignments written among its arguments, `-x` expands PS4.
const SET_ERROR_OPTIONS = new Set(['errexit', 'nounset', 'pipefail']);

/** True when `set`'s arguments are only `-e`, `-u` and `-o` with one of SET_ERROR_OPTIONS, each turned on or off. */
function setsOnlyErrorOptions(args: string[]): boolean {
    if (!args.length) return false;
    for (let i = 0; i < args.length; i++) {
        const m = args[i].match(/^[-+]([eu]*)(o?)$/);
        if (!m || (!m[1] && !m[2])) return false;
        if (m[2] && !SET_ERROR_OPTIONS.has(args[++i] ?? '')) return false;
    }
    return true;
}

/** `printf -v NAME` and `wait -p NAME` assign the variable they name. */
function setsVariableByOption(cmd: ResolvedCommand): boolean {
    return (cmd.name === 'printf' && cmd.args.some(a => /^-v/.test(a))) || (cmd.name === 'wait' && cmd.args.some(a => /^-[a-z]*p/.test(a)));
}

/**
 * True when the command line assigns a variable (by assignment word, loop, arithmetic or a `${name:=value}` default),
 * defines a function, or can't be parsed to tell. A function can take the name of the command an exemption reads, and
 * run something else under it.
 */
function changesShellState(command: string, harmless: (name: string) => boolean = () => false, from = Infinity): boolean {
    const found = (node: unknown): boolean => {
        if (!node || typeof node !== 'object') return false;
        if (Array.isArray(node)) return node.some(found);
        // A node that starts at or past `from` runs after the step asking, so it can't change that step.
        const pos = (node as { pos?: unknown }).pos;
        if (typeof pos === 'number' && pos >= from) return false;
        const type = (node as { type?: unknown }).type;
        const name = (node as { name?: unknown }).name;
        if (type === 'Assignment' && typeof name === 'string' && harmless(name)) return false;
        if (type === 'Assignment' || type === 'For' || type === 'Select' || type === 'Function' || type === 'ArithmeticCommand' || type === 'ArithmeticFor') return true;
        return Object.values(node).some(found);
    };
    // A word's parts are not walked here, so an expansion that assigns is found in the text.
    if (/\$\{[^}]*?=|\$\(\(/.test(command)) return true;
    try {
        return found(parseShell(command));
    } catch {
        return true;
    }
}

/** Snowflake folds an unquoted identifier to upper case and keeps a quoted one as written. */
function snowflakeIdentifier(part: string): string | null {
    const quoted = part.match(/^"((?:[^"]|"")+)"$/);
    if (quoted) return quoted[1].replace(/""/g, '"');
    return /^[A-Za-z_][A-Za-z0-9_$]*$/.test(part) ? part.toUpperCase() : null;
}

/**
 * True when the SQL snow renders holds a template, which the guard never fills in, -D or not: under LEGACY `&{ }` or a bare
 * `&name` (`&&` escapes, but `&&{` reopens as `&{`), under STANDARD `<% %>`, and under either a Jinja comment `{# #}`,
 * which both strip. `read` rewrites each reading before it is matched.
 */
function unfilledSnowTemplate(text: string, cmd: ResolvedCommand, read: (sql: string) => string = sql => sql): boolean {
    // JINJA and ALL render the whole input before the split, which none of the readings below follows.
    if (snowTemplating(cmd).some(t => t === 'JINJA' || t === 'ALL')) return true;
    const { legacy, standard } = snowTemplateSyntaxes(cmd);
    if (!legacy && !standard) return false;
    // A block comment right after `&`, `<` or `{` can join a template once snow drops it, wherever the guard's lexer
    // would place that comment, so it counts as one.
    if (/[&<{]\/\*/.test(text)) return true;
    return [...snowTemplateReadings(text, cmd), text].some(reading => {
        const sql = read(reading);
        const rest = legacy ? sql.replace(/&&/g, '') : sql;
        return sql.includes('{#') || (legacy && (/&&\{/.test(sql) || /&\{|&[A-Za-z_]/.test(rest))) || (standard && rest.includes('<%'));
    });
}

/**
 * The texts snow may fill templates in under LEGACY or STANDARD, which render each statement after the split. Unless
 * --retain-comments keeps them, the connector drops comments in that split (a block comment leaves nothing, a line
 * comment its newline), so a template inside one never runs, and that comment-free text is the one reading. Otherwise
 * both the text as written and that reading count: when the guard can't split the text as the connector does, a `://`
 * keeps a `--` or `/*` after it in its word, a dropped block comment joins the text around it, or a statement starts
 * with `!`, whose line snow renders with its comments.
 */
function snowTemplateReadings(text: string, cmd: ResolvedCommand): string[] {
    const spliced = snowLexed(text, true);
    const exact = spliced.exact && !text.includes('://') && !/(?=!)(?<=(?:^|;)\s*)!/m.test(spliced.text)
        && !cmd.args.some(a => a.startsWith('--retain-comments'));
    return exact ? [spliced.text] : [text, spliced.text];
}

// The options of snow sql that take no value, so a word after one is an option of its own.
const SNOW_SQL_NO_VALUE_FLAGS = new Set([...SNOW_SQL_BARE_FLAGS, '-i', '--stdin', '-v', '-x', '--temporary-connection', '--retain-comments', '--single-transaction', '--local-only', '--no-prompt-exit-repl']);

/**
 * The template syntaxes snow fills on this command. A value snow refuses, NONE or ALL beside another, or an
 * --enable-templating that could be the value of the option before it, reads as the default.
 */
function snowTemplateSyntaxes(cmd: ResolvedCommand): { legacy: boolean; standard: boolean } {
    const values = snowTemplating(cmd);
    const placed = cmd.args.every((a, i) => {
        if (a !== '--enable-templating' && !a.startsWith('--enable-templating=')) return true;
        const before = cmd.args[i - 1] ?? '';
        return !before.startsWith('-') || before.includes('=') || SNOW_SQL_NO_VALUE_FLAGS.has(before);
    });
    const known = placed && values.length > 0 && values.every(v => ['LEGACY', 'STANDARD', 'JINJA', 'ALL', 'NONE'].includes(v));
    if (known && values.every(v => v === 'NONE')) return { legacy: false, standard: false };
    if (!known || values.includes('ALL') || values.includes('NONE')) return { legacy: true, standard: true };
    return { legacy: values.includes('LEGACY'), standard: values.includes('STANDARD') };
}

/** The values given to every `--enable-templating` option, upper-cased. */
function snowTemplating(cmd: ResolvedCommand): string[] {
    const values: string[] = [];
    for (let i = 0; i < cmd.args.length; i++) {
        const v = optionValueAt(cmd.args, i, '--enable-templating');
        if (v !== undefined) values.push(...v.toUpperCase().split(','));
    }
    return values;
}

const SNOW_OBJECT_NAME = String.raw`((?:"(?:[^"]|"")+"|[A-Za-z0-9_$]+)(?:\.(?:"(?:[^"]|"")+"|[A-Za-z0-9_$]+))*)`;

/** The fully qualified object a destructive statement acts on, as Snowflake identifiers. */
function statementTarget(pattern: string, statement: string): { kind: string; parts: string[] } | null {
    const s = oneLine(statement.slice(0, STATEMENT_MAX_CHARS));
    const name = SNOW_OBJECT_NAME;
    const m =
        pattern === 'DROP' ? s.match(new RegExp(String.raw`^DROP\s+(MATERIALIZED\s+VIEW|\w+)\s+(?:IF\s+EXISTS\s+)?` + name + String.raw`\s*(?:CASCADE|RESTRICT)?\s*$`, 'i'))
        : pattern === 'TRUNCATE' ? s.match(new RegExp(String.raw`^TRUNCATE\s+(?:(TABLE)\s+)?(?:IF\s+EXISTS\s+)?` + name + String.raw`\s*$`, 'i'))
        : pattern === 'DELETE FROM' ? s.match(new RegExp(String.raw`^DELETE\s+FROM()\s+` + name + String.raw`(?:\s|$)`, 'i'))
        : pattern === 'CREATE OR REPLACE' ? s.match(new RegExp(String.raw`^CREATE\s+OR\s+REPLACE\s+((?:(?:TEMP|TEMPORARY|EXTERNAL|MATERIALIZED|TRANSIENT|SECURE)\s+)*\w+)\s+(?:IF\s+NOT\s+EXISTS\s+)?` + name + String.raw`(?:\s|\(|$)`, 'i'))
        : pattern === 'INSERT OVERWRITE' ? s.match(new RegExp(String.raw`^INSERT\s+OVERWRITE\s+(?:INTO\s+)?(?:(TABLE)\s+)?(?!INTO\s)` + name + String.raw`(?:\s|\(|$)`, 'i'))
        : pattern === 'MERGE' ? s.match(new RegExp(String.raw`^MERGE\s+INTO()\s+` + name + String.raw`(?:\s|$)`, 'i'))
        : pattern === 'ALTER ... DROP' ? s.match(new RegExp(String.raw`^ALTER\s+(\w+)\s+(?:IF\s+EXISTS\s+)?` + name + String.raw`\s`, 'i'))
        : pattern === 'UPDATE without WHERE' ? s.match(new RegExp(String.raw`^UPDATE()\s+` + name + String.raw`\s`, 'i'))
        : null;
    if (!m) return null;
    const parts = snowObjectParts(m[2]);
    return parts && { kind: (m[1] || 'table').toLowerCase().replace(/\s+/g, ' '), parts };
}

// Options a trusted dev login may carry: they choose the SQL, its defaults and output, never the account, user,
// credentials or config.
const TRUSTED_LOGIN_VALUE_FLAGS = new Set(['-c', '--connection', '-q', '--query', '-f', '--filename', '-D', '--variable', '--env', '--enable-templating', '-o', '--option', '--database', '--dbname', '--schema', '--schemaname', '--role', '--rolename', '--warehouse', '--format']);
const TRUSTED_LOGIN_BARE_FLAGS = new Set(['-i', '--stdin', '--silent', '-v', '--verbose', '--debug', '--enhanced-exit-codes', '--retain-comments', '--single-transaction']);
// A verification older than this is not trusted, whatever date it names.
const DEV_LOGIN_MAX_HORIZON_MS = 3 * 24 * 60 * 60 * 1000;

const TRUSTED_CONNECTION_KEYS = new Set(['account', 'user', 'role', 'warehouse', 'database', 'schema', 'authenticator', 'private_key_path', 'private_key_file']);

/**
 * True when a connection key is one the trusted login may carry. NanoClaw stages every connection with
 * `session_parameters = { QUERY_TAG = "…" }`; a query tag only labels the session's queries, so a table holding that
 * one string is allowed and any other session parameter is not.
 */
function trustedConnectionEntry(key: string, value: unknown): boolean {
    if (TRUSTED_CONNECTION_KEYS.has(key)) return typeof value === 'string';
    if (key !== 'session_parameters' || !value || typeof value !== 'object' || Array.isArray(value)) return false;
    const params = Object.entries(value as Record<string, unknown>);
    return params.length === 1 && params[0][0].toUpperCase() === 'QUERY_TAG' && typeof params[0][1] === 'string';
}

/**
 * True when the file can't change between this check and snow reading it: it sits on a read-only mount, as the
 * container's staged Snowflake config does. A file the agent's user owns could be rewritten, or made writable, first.
 */
function configLocked(file: string): boolean {
    try {
        accessSync(file, fsConstants.W_OK);
        return false;
    } catch (err) {
        return (err as { code?: unknown }).code === 'EROFS';
    }
}

export const devLoginTestHooks = { configLocked };

/**
 * True when `section`, a connection or dbt output read from the locked `file` in HOME, signs in as `login`, on its
 * account, with a key pair, and a check of that login's grants vouched for it recently. Snowflake then refuses every
 * statement this guard gates outside the dev databases, so no SQL needs reading.
 */
function trustedDevLogin(section: unknown, file: string, login: DevLogin | undefined): boolean {
    if (!login?.verifiedUntil || !section || typeof section !== 'object' || Array.isArray(section)) return false;
    const until = Date.parse(login.verifiedUntil);
    if (!Number.isFinite(until) || until <= Date.now() || until > Date.now() + DEV_LOGIN_MAX_HORIZON_MS) return false;
    try {
        // A link is checked where it points, but could be repointed before the client follows it.
        if (lstatSync(dirname(file)).isSymbolicLink() || lstatSync(file).isSymbolicLink() || !devLoginTestHooks.configLocked(file)) return false;
    } catch {
        return false;
    }
    if (!Object.entries(section).every(([k, v]) => trustedConnectionEntry(k, v))) return false;
    const get = (k: string) => (section as Record<string, string>)[k];
    return get('user')?.toUpperCase() === login.user.toUpperCase()
        && get('account')?.toUpperCase() === login.account.toUpperCase()
        && get('authenticator')?.toUpperCase() === 'SNOWFLAKE_JWT'
        && Boolean(get('private_key_path') ?? get('private_key_file'));
}

// Environment names that decide which config, binary or code snow runs with.
// EXECIGNORE is not inherited, but this shell's PATH search for `snow` skips what it names.
const SNOW_ENVIRONMENT_NAME = /^(?:HOME|PATH|EXECIGNORE|SNOWFLAKE_\w*|PYTHON\w*|LD_\w+)$/;
// The other names snowflake-cli 3.34 and its connector read: their own, cloud identity, TLS and CA, and requests' proxy
// variables in either case. A plain assignment reaches snow only when the shell already exports the name; a variable
// the line sets for a -f path is refused these too.
const SNOW_CONNECTOR_NAME = /^(?:TMPDIR|NETRC|VIRTUAL_ENV|EDITOR|_?SNOW\w*|SF_\w*|CORTEX_\w+|PRIVATE_KEY\w*|XDG_\w+|SSL\w*|REQUESTS_\w+|CURL_\w+|AWS_\w+|AZURE_\w+|IDENTITY_\w+|MANAGED_IDENTITY\w*|GOOGLE_\w+|PIP_\w+|CONDA_\w+|ARROW_\w+|[A-Za-z]+_[Pp][Rr][Oo][Xx][Yy])$/;
// The same for the render CLI, the psql and ssh it starts, and curl to the Render API.
// PGPASSWORD only authenticates, so it can't move a client to another server; every other PG variable can.
const RENDER_ENVIRONMENT_NAME = /^(?:HOME|PATH|EXECIGNORE|RENDER_\w*|CURL_HOME|XDG_\w+|SSL_\w+|SSH_\w+|PG(?!PASSWORD$)\w+|LD_\w+)$/;
// bash's own variables: an integer one (RANDOM, SECONDS, OPTIND) evaluates an assigned value as arithmetic, which can
// assign any name, and BASH_CMDS/BASH_ALIASES repoint a command.
const BASH_SPECIAL_NAME = /^(?:BASH\w*|RANDOM|SRANDOM|SECONDS|OPTIND|OPTARG|OPTERR|LINENO|HISTCMD|EPOCH\w+|FUNCNAME|FUNCNEST|GROUPS|DIRSTACK|COMP_\w+|IFS|OLDPWD|PWD|SHELLOPTS|PS4|PROMPT_COMMAND|ENV|CDPATH|GLOBIGNORE|HIST\w*|TMOUT|IGNOREEOF|POSIXLY_CORRECT|PPID|UID|EUID|SHLVL)$/;
// bash 5.2's builtins (`compgen -b`). Only a builtin runs inside the shell and can change what a later command inherits;
// any other command is a child process.
const BASH_BUILTINS = new Set(['.', ':', '[', 'alias', 'bg', 'bind', 'break', 'builtin', 'caller', 'cd', 'command', 'compgen', 'complete', 'compopt', 'continue', 'declare', 'dirs', 'disown', 'echo', 'enable', 'eval', 'exec', 'exit', 'export', 'false', 'fc', 'fg', 'getopts', 'hash', 'help', 'history', 'jobs', 'kill', 'let', 'local', 'logout', 'mapfile', 'popd', 'printf', 'pushd', 'pwd', 'read', 'readarray', 'readonly', 'return', 'set', 'shift', 'shopt', 'source', 'suspend', 'test', 'times', 'trap', 'true', 'type', 'typeset', 'ulimit', 'umask', 'unalias', 'unset', 'wait']);
// The builtins that assign no variable and change no lookup (`hash -p` repoints a command, so it is not here).
const NEUTRAL_BUILTINS = new Set(['cd', 'true', ':', 'exit', 'pwd', 'type', 'umask']);

/**
 * True when a word expands nothing that can assign: only `$NAME`, `${NAME}`, command substitutions (a subshell) and
 * literal text. `$(( ))`, `$[ ]` and any other `${…}` form evaluate arithmetic or assign in the current shell.
 */
function assignsNothing(text: string): boolean {
    // bash drops a backslash-newline and expands braces before it expands `$`, so `{$,}[x]` and `$\⏎{x}` can make `$[x]` or `${x}`.
    const words = braceExpand(text.replace(/\\\n/g, ''));
    return !!words && words.every(word => !/\$\(\(|\$\[/.test(word) && ![...word.matchAll(/\$\{/g)].some(m => !/^\$\{[A-Za-z_]\w*\}/.test(word.slice(m.index))));
}

/** A word's text with each single-quoted part, which bash passes as it stands, replaced by `_`; double quotes and escapes kept. */
function withoutSingleQuoted(text: string): string {
    let out = '';
    let double = false;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (c === '\\') {
            out += text.slice(i, i + 2);
            i++;
        } else if (c === '"') {
            double = !double;
            out += c;
        } else if (c === "'" && !double) {
            const close = text.indexOf("'", i + 1);
            if (close < 0) return text;
            out += '_';
            i = close;
        } else {
            out += c;
        }
    }
    return out;
}

/**
 * True when a word stays one argument: nothing outside quotes word-splits or globs, so a value can't smuggle in an
 * option of its own. `"$@"` and `"${a[@]}"` split even inside double quotes.
 */
function staysOneWord(word: string): boolean {
    let quote: string | null = null;
    for (let i = 0; i < word.length; i++) {
        const c = word[i];
        if (quote === "'") {
            if (c === "'") quote = null;
        } else if (c === '\\') {
            i++;
        } else if (quote === '"') {
            if (c === '"') quote = null;
            else if (c === '$' && /^(?:@|\{@|\{[A-Za-z_][A-Za-z0-9_]*\[@\])/.test(word.slice(i + 1))) return false;
        } else if (c === "'" || c === '"') {
            quote = c;
        } else if ('$`*?['.includes(c)) {
            return false;
        }
    }
    return true;
}

/** Whether a plain assignment to `name` stays in this shell: the environment doesn't hold it, `steering` doesn't match it, and bash gives it no meaning of its own. */
function assignableName(name: unknown, steering: RegExp): name is string {
    return typeof name === 'string' && /^[A-Za-z_]\w*$/.test(name)
        && !(name in process.env) && !steering.test(name) && !BASH_SPECIAL_NAME.test(name);
}

/**
 * True when nothing on the line can change the environment `step` (a top-level `snow sql`) inherits. It is decided by
 * what is allowed rather than by listing bash's ways to assign: before the step, in the same shell, only plain
 * assignments to names the environment doesn't hold and a few commands that change no environment; the step's own
 * words expand nothing that assigns. A pipeline's other stages and anything after the step can't reach it.
 */
function stepEnvironmentProven(command: string, step: ResolvedCommand, steering = SNOW_ENVIRONMENT_NAME, compounds = false, oneWord: ReadonlySet<string> = new Set()): boolean {
    type Node = { type?: string; name?: unknown; prefix?: Node[]; suffix?: Node[]; commands?: Node[]; command?: Node; text?: string; index?: unknown; pos?: number; end?: number };
    let script: Node;
    try {
        script = parseShell(command) as Node;
    } catch {
        return false;
    }
    type Redirect = { target?: { text?: string }; content?: string };
    // Redirect targets and here-document bodies are expanded by this shell too.
    // A here-document body expands `$` inside quote marks, so only words lose their single-quoted parts.
    const words = (n: Node) => [...(n.prefix ?? []), ...(n.suffix ?? [])].map(w => withoutSingleQuoted(String(w?.text ?? '')))
        .concat(((n as { redirects?: Redirect[] }).redirects ?? []).flatMap(r => [withoutSingleQuoted(String(r.target?.text ?? '')), String(r.content ?? '')]));
    const variableSafe = (name: unknown): name is string => assignableName(name, steering);
    const assignmentSafe = (a: Node) => a.type === 'Assignment' && variableSafe(a.name) && a.index === undefined && (a as { array?: unknown }).array === undefined
        && assignsNothing(withoutSingleQuoted(String(a.text ?? '')));
    const quiet = (n: Node) => ((n as { redirects?: Array<{ operator?: string; target?: { text?: string } }> }).redirects ?? []).every(r =>
        (['>', '>>', '&>', '&>>'].includes(r.operator ?? '') && r.target?.text === '/dev/null') || (r.operator === '>&' && /^[12]$/.test(r.target?.text ?? '')));
    const runsNothing = (word: unknown) => {
        const text = withoutSingleQuoted(String(word ?? ''));
        return assignsNothing(text) && !/\$\(|`|[<>]\(/.test(text);
    };
    const nameOf = (n: Node) => (n.name as { text?: string } | undefined)?.text;
    // printf is not here: its `-v NAME` and `%n` both assign.
    const printing = (n: Node): boolean => n.type === 'Command' && nameOf(n) === 'echo' && !(n.prefix ?? []).length && quiet(n)
        && (n.suffix ?? []).every(w => runsNothing(w?.text));
    const plainCommand = (n: Node): boolean => {
        const name = nameOf(n);
        return n.type === 'Command' && !(n.prefix ?? []).length && quiet(n) && (n.suffix ?? []).every(w => runsNothing(w?.text))
            && !!name && /^[A-Za-z0-9_./+@%:,-]+$/.test(name) && (!BASH_BUILTINS.has(name) || name === 'true' || name === ':');
    };
    const loop = (st: Node): boolean => {
        const n = st.command as Node & { wordlist?: Node[]; body?: Node };
        return n?.type === 'For' && quiet(st) && variableSafe((n.name as { text?: string } | undefined)?.text)
            && Array.isArray(n.wordlist) && n.wordlist.length > 0 && n.wordlist.every(w => runsNothing(w?.text))
            && n.body?.type === 'CompoundList' && (n.body.commands ?? []).every(b => quiet(b) && !!b.command && (printing(b.command) || plainCommand(b.command)));
    };
    const neutral = (n: Node): boolean => {
        if (n.type === 'Pipeline') return (n.commands?.length ?? 0) > 1;
        if (n.type === 'AndOr') return (n.commands ?? []).every(neutral);
        if (n.type === 'TestCommand') return testReadsOnly((n as { expression?: Node }).expression);
        if (n.type !== 'Command') return false;
        if (printing(n)) return true;
        const name = nameOf(n);
        const args = (n.suffix ?? []).map(w => String(w?.text ?? ''));
        // printf's `-v NAME` and `%n` assign; a format that is neither prints and does nothing else.
        // Literal words only, so no value set earlier on the line can turn into an option or a format.
        const literal = (a: string) => staysOneWord(a) && !/[$`]/.test(withoutSingleQuoted(a));
        // A login-less or Render step reads only its own line, as on main, so there an output command's words may hold a
        // $(…), which runs in a subshell; nothing it prints assigns.
        const data = (a: string) => (compounds ? assignsNothing(withoutSingleQuoted(a)) : runsNothing(a));
        if (name === 'echo' && compounds) return !(n.prefix ?? []).length && quiet(n) && args.every(data);
        // printf takes `-v NAME` only first, and `%n` only from its format; the words after a literal format are data.
        if (name === 'printf') {
            return !(n.prefix ?? []).length && quiet(n) && args.length > 0 && literal(args[0])
                && !shellUnquote(args[0]).startsWith('-') && !/%[^a-zA-Z%]*n/.test(shellUnquote(args[0])) && args.slice(1).every(data);
        }
        // `-v` reads a subscript as arithmetic, which can assign; the other tests only compare.
        if (name === '[' || name === 'test') {
            if ((n.prefix ?? []).length || !quiet(n)) return false;
            if (args.every(a => literal(a) && shellUnquote(a) !== '-v')) return true;
            // A value in double quotes stays one operand. With a literal unary operator first, or a literal binary one
            // between two operands (bash then compares, whatever the first holds; `[` reads -eq operands as plain integers),
            // it can't become -v.
            const words = name === '[' ? (shellUnquote(args.at(-1) ?? '') === ']' ? args.slice(0, -1) : null) : args;
            const quoted = (a: string) => /^"[^"]*"$/.test(a) && runsNothing(a);
            const operand = (a: string) => quoted(a) || (literal(a) && shellUnquote(a) !== '-v');
            // A leading literal `!` negates the test that follows and changes nothing about how it reads.
            if (words && words.length > 1 && literal(words[0]) && shellUnquote(words[0]) === '!') words.shift();
            if (!words) return false;
            if (words.length === 2) return literal(words[0]) && /^-[bcdefghknprstuwxzGLNOS]$/.test(shellUnquote(words[0])) && operand(words[1]);
            return words.length === 3 && literal(words[1]) && /^(?:=|==|!=|<|>|-(?:eq|ne|lt|le|gt|ge|nt|ot|ef))$/.test(shellUnquote(words[1])) && operand(words[0]) && operand(words[2]);
        }
        // Before a direct Postgres client, an export of PGPASSWORD only supplies its password.
        if (name === 'export') {
            return PG_DIRECT_CLIENTS.has(step.name) && !(n.prefix ?? []).length && quiet(n) && args.length > 0
                && args.every(a => /^PGPASSWORD=/.test(a) && assignsNothing(withoutSingleQuoted(a)));
        }
        if (name === 'set') {
            return !(n.prefix ?? []).length && !((n as { redirects?: unknown[] }).redirects ?? []).length
                && setsOnlyErrorOptions((n.suffix ?? []).map(w => String(w?.text ?? '')));
        }
        if (!(n.prefix ?? []).every(assignmentSafe)) return false;
        const neutralName = name === undefined
            || (/^[A-Za-z0-9_./+@%:,-]+$/.test(name) && (!BASH_BUILTINS.has(name) || NEUTRAL_BUILTINS.has(name)));
        return neutralName && words(n).every(assignsNothing);
    };
    // `[[ ]]` neither splits nor globs its words. Its file and string tests only compare; -v and the arithmetic
    // comparisons (-eq and the rest) evaluate their operands, which can assign.
    const testReadsOnly = (e: Node | undefined): boolean => {
        const t = e as (Node & { operator?: string; operand?: Node; left?: Node; right?: Node; expression?: Node }) | undefined;
        if (!t) return false;
        if (t.type === 'TestNot' || t.type === 'TestGroup') return testReadsOnly(t.operand ?? t.expression);
        if (t.type === 'TestAnd' || t.type === 'TestOr' || t.type === 'TestLogical') return testReadsOnly(t.left) && testReadsOnly(t.right);
        const word = (w: Node | undefined) => w !== undefined && runsNothing(w.text);
        if (t.type === 'TestUnary') return /^-[abcdefghknprstuwxzGLNOS]$/.test(t.operator ?? '') && word(t.operand);
        if (t.type === 'TestBinary') return /^(?:=|==|!=|=~|<|>|-nt|-ot|-ef)$/.test(t.operator ?? '') && word(t.left) && word(t.right);
        return false;
    };
    // A compound's redirects sit on its statement, and this shell expands them before the step runs.
    const expandsSafely = (n: Node) => ((n as { redirects?: Redirect[] }).redirects ?? []).every(r =>
        assignsNothing(withoutSingleQuoted(String(r.target?.text ?? ''))) && assignsNothing(String(r.content ?? '')));
    // A list of statements: those before the one holding the step change nothing, and that one reaches it.
    const sequence = (list: Node[]): boolean => {
        const statements = list.map(st => st.command ?? st);
        const at = statements.findIndex(holds);
        return at >= 0 && list.slice(0, at).every((st, i) => expandsSafely(st) && (loop(st) || neutral(statements[i])))
            && expandsSafely(list[at]) && expandsSafely(statements[at]) && reaches(statements[at]);
    };
    const holds = (n: Node) => typeof n.pos === 'number' && typeof n.end === 'number' && n.pos <= step.pos! && step.pos! < n.end;
    // The step itself, or a stage of a pipeline, reached through `&&`/`||` lists whose earlier members are neutral.
    const reaches = (n: Node): boolean => {
        if (n.type === 'Command') {
            return n.pos === step.pos && words(n).every(assignsNothing)
                && (n.suffix ?? []).every(w => staysOneWord(String(w?.text ?? '')) || [...oneWord].some(v => ['$' + v, '${' + v + '}'].includes(String(w?.text))));
        }
        if (n.type === 'Pipeline') {
            return (n.commands ?? []).some(st => {
                const c = st.command ?? st;
                return (c.type === 'Command' || compounds) && holds(c) && expandsSafely(st) && expandsSafely(c) && reaches(c);
            });
        }
        if (!quiet(n)) return false;
        // A subshell or group runs its list in turn, as the line does; an `if` first runs its condition.
        const body = (n as { body?: Node }).body;
        if (!compounds) return n.type === 'AndOr' && andOr(n);
        if ((n.type === 'Subshell' || n.type === 'BraceGroup') && body?.type === 'CompoundList') return sequence(body.commands ?? []);
        if (n.type === 'If') {
            const branches = n as { clause?: Node; then?: Node; else?: Node };
            if (!branches.clause || holds(branches.clause)) return false;
            const branch = [branches.then, branches.else].find(b => b && holds(b));
            if (!branch || !(branches.clause.commands ?? []).every(st => neutral(st.command ?? st))) return false;
            return branch.type === 'If' ? reaches(branch) : sequence(branch.commands ?? []);
        }
        return n.type === 'AndOr' && andOr(n);
    };
    const andOr = (n: Node): boolean => {
        const members = n.commands ?? [];
        const at = members.findIndex(holds);
        return at >= 0 && members.slice(0, at).every(neutral) && reaches(members[at]);
    };
    if (step.pos === undefined) return false;
    // `{NAME}>file` stores the new descriptor's number in NAME, in this shell when the command is a builtin or compound.
    const namesDescriptor = (node: unknown): boolean => !!node && typeof node === 'object'
        && ((node as { variableName?: unknown }).variableName !== undefined || Object.values(node).some(namesDescriptor));
    if (namesDescriptor(script)) return false;
    return sequence(script.commands ?? []);
}

/** True when nothing on the line can change the environment a Render dev step, or the psql, ssh or curl it is, inherits. */
function renderEnvironmentProven(cmd: ResolvedCommand, line: string | undefined): boolean {
    return line !== undefined && stepEnvironmentProven(line, cmd, RENDER_ENVIRONMENT_NAME, true);
}

/** The connection a `snow sql` step names, when every option it carries is one a trusted dev login may take. */
function trustedLoginConnection(cmd: ResolvedCommand): string | null {
    let connection: string | null = null;
    for (let i = 1; i < cmd.args.length; i++) {
        const a = cmd.args[i];
        const [flag, inline] = a.startsWith('--') && a.includes('=') ? [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]
            : /^-[fDo]./.test(a) ? [a.slice(0, 2), a.slice(2)] : [a, undefined];
        if (TRUSTED_LOGIN_BARE_FLAGS.has(flag) && inline === undefined) continue;
        if (!TRUSTED_LOGIN_VALUE_FLAGS.has(flag)) return null;
        const value = inline ?? cmd.args[++i];
        if (value === undefined) return null;
        if (flag === '-c' || flag === '--connection') {
            if (connection !== null || !SNOWFLAKE_NAME_RE.test(value)) return null;
            connection = value;
        }
    }
    return connection;
}

/**
 * The dev database a `snow sql` command is exempt under, or null. `commands` and
 * `command` are the whole command line, so anything set up around the call counts.
 */
export const DEV_ONLY_LOGIN = 'dev-only login';

// Snowflake opens a transaction with BEGIN TRANSACTION or BEGIN WORK, each with an optional NAME, as with START
// TRANSACTION. A bare BEGIN can open a Snowflake Scripting block instead, so it is not one of them.
// Read on the statement's skeleton, where a quoted name is blanked.
const SNOW_TRANSACTION_BEGIN = /^BEGIN\s+(?:TRANSACTION|WORK)(?:\s+NAME\s*(?:[A-Za-z_][\w$]*|"[^"\n]*"))?$/i;
const SNOW_BLOCK_BEGIN = /\bBEGIN\b/i;
const SNOW_INDIRECT_SQL = /[$&]|<%|\{#|\bIDENTIFIER\s*\(|\bEXECUTE\b|\bDECLARE\b|\bCALL\b|(?=D)(?<=^\s*)DO\b|[!\\]\w/im;

/**
 * Whether a `snow sql` step's SQL has a BEGIN that can open a Snowflake Scripting block: one outside literals and comments
 * that is not a whole statement opening a transaction. A literal or comment that never closes is read as it stands.
 */
function snowBlockBegin(texts: string[]): boolean {
    return texts.some(text => {
        const { skeleton, openAt } = sqlSkeleton(text);
        if (openAt >= 0) return SNOW_BLOCK_BEGIN.test(text);
        return skeleton.split(';').some(statement => SNOW_BLOCK_BEGIN.test(statement) && !SNOW_TRANSACTION_BEGIN.test(statement.trim()));
    });
}

/** Shape checks a dev `snow sql` step is judged without, to tell whether they alone hold it. Never part of a verdict. */
type SnowShapeWaiver = { variables?: boolean; scripting?: boolean };

/** `text` with each part the shell takes literally blanked in place: single-quoted and `$'…'` text, and escaped characters. */
function shellExpandable(text: string): string {
    let out = '';
    let double = false;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (c === '\\') {
            out += i + 1 < text.length ? '  ' : ' ';
            i++;
        } else if (c === '"') {
            double = !double;
            out += c;
        } else if (!double && (c === "'" || (c === '$' && text[i + 1] === "'"))) {
            let close = c === '$' ? i + 2 : i + 1;
            while (close < text.length && text[close] !== "'") close += c === '$' && text[close] === '\\' ? 2 : 1;
            close = Math.min(close, text.length - 1);
            out += ' '.repeat(close - i + 1);
            i = close;
        } else {
            out += c;
        }
    }
    return out;
}

/**
 * The variables the line may set around a dev `snow sql` step: each set once, by an assignment that is a statement of its
 * own before the step, to a value that can't split, glob or expand, under a name the environment doesn't hold and snow
 * doesn't read, and used only as the step's -f path or as a file its output goes to. The shell exports none of them, so
 * none reaches snow, and the guard reads the -f path through the same assignment. Null when the line sets any other.
 * `anyUse` also takes a variable used elsewhere or not at all, to tell when that use is all that holds the step.
 */
function snowLineVariables(step: ResolvedCommand, command: string, anyUse = false): Set<string> | null {
    type Node = { type?: string; pos?: number; end?: number; command?: Node; commands?: Node[]; prefix?: Node[]; suffix?: Node[]; name?: unknown;
        text?: string; background?: boolean; operator?: string; target?: Node; redirects?: Node[]; append?: unknown; index?: unknown; array?: unknown };
    let script: Node;
    try {
        script = parseShell(command) as Node;
    } catch {
        return null;
    }
    const assignments: Node[] = [];
    const statements = script.commands ?? [];
    const at = statements.findIndex(st => step.pos !== undefined && st.pos! <= step.pos && step.pos < st.end!);
    const after = at < 0 ? Infinity : statements[at].end!;
    collectAssignmentNodes(at < 0 ? script : statements.slice(0, at + 1), assignments);
    const names = new Set<string>();
    const checked = () => changesShellState(command, name => names.has(name), after) ? null : names;
    if (!assignments.length) return checked();
    const own = statements.find(st => st.command?.type === 'Command' && st.command.pos === step.pos)?.command;
    if (!own || step.pos === undefined) return null;
    const suffix = own.suffix ?? [];
    const paths = suffix.filter((_, i) => /^(?:-f|--filename)$/.test(suffix[i - 1]?.text ?? ''));
    const read: Array<[number, number]> = [];
    const expandable = shellExpandable(command);
    for (const r of own.redirects ?? []) {
        if (r.target && ['>', '>>', '>|', '&>', '&>>'].includes(r.operator ?? '')) read.push([r.target.pos!, r.target.end!]);
    }
    for (const a of assignments) {
        const name = a.name;
        if (!assignableName(name, SNOW_ENVIRONMENT_NAME) || SNOW_CONNECTOR_NAME.test(name) || names.has(name) || a.append || a.index !== undefined || a.array !== undefined) return null;
        names.add(name);
        const holder = statements.find(st => st.pos! <= a.pos! && a.pos! < st.end!);
        const set = holder?.command;
        if (!holder || holder.background || holder.end! > own.pos! || set?.type !== 'Command' || set.name !== undefined || (set.suffix ?? []).length
            || !(set.prefix ?? []).includes(a)) return null;
        const value = String(a.text ?? '').slice(name.length + 1);
        if (!/^[\w./@%+,:=-]+$/.test(/^(['"])(.*)\1$/.exec(value)?.[2] ?? value)) return null;
        // A -f word is read through the variable only when it is that expansion alone; written any other way, the guard
        // still reads it through the assignment while bash may pass other text, so the variable can't be cleared.
        const mention = new RegExp('\\$\\{?[#!]?' + name + '(?!\\w)');
        const exact = (w: Node) => ['$' + name, '${' + name + '}'].some(e => w.text === e || w.text === `"${e}"`);
        if (paths.some(w => mention.test(String(w.text ?? '')) && !exact(w))) return null;
        if (anyUse) continue;
        const spans = [...read, ...paths.filter(exact).map((w): [number, number] => [w.pos!, w.end!])];
        const uses = [...expandable.matchAll(new RegExp(mention.source, 'g'))];
        if (!uses.length || uses.some(u => !spans.some(([start, end]) => start <= u.index! && u.index! < end))) return null;
    }
    return checked();
}

/**
 * A top-level `snow sql` step whose connection and SQL the line shows plainly: one written-out connection, only the
 * options that change neither the account, user, role nor SQL, nothing on the line that changes its environment, no
 * templating, and SQL that splits as snow splits it with nothing run indirectly. Null for anything else.
 */
function plainSnowSql(cmd: ResolvedCommand, commands: ResolvedCommand[], command: string, files = false, shapes = false, waive: SnowShapeWaiver = {}): { connection: string; texts: string[] } | null {
    if (cmd.name !== 'snow' || cmd.args[0] !== 'sql' || cmd.snowConfigFile !== undefined) return null;
    if ((cmd.env ?? []).length || cmd.chdir !== undefined || !SNOW_UNDER_SAFE_WRAPPERS_RE.test(cmd.raw)) return null;
    if (Object.keys(process.env).some(k => k.toUpperCase().startsWith('SNOWFLAKE_'))) return null;
    // A standing grant keeps the stricter reading: no variable on the line, and no BEGIN at all.
    const variables = shapes ? snowLineVariables(cmd, command, waive.variables) : new Set<string>();
    if (variables === null || commands.some(c => ENVIRONMENT_CHANGERS.has(c.name) || setsVariableByOption(c)) || (!shapes && changesShellState(command))) return null;
    if (!stepEnvironmentProven(command, cmd, SNOW_ENVIRONMENT_NAME, true, variables)) return null;
    let connection: string | undefined;
    for (let i = 1; i < cmd.args.length; i++) {
        const a = cmd.args[i];
        const [flag, inline] = a.startsWith('--') && a.includes('=') ? [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)] : [a, undefined];
        if (SNOW_SQL_BARE_FLAGS.has(flag) && inline === undefined) continue;
        if (!SNOW_SQL_VALUE_FLAGS.has(flag) && !(files && (flag === '-f' || flag === '--filename'))) return null;
        const value = inline ?? cmd.args[++i];
        if (value === undefined) return null;
        if (flag === '-c' || flag === '--connection') {
            if (connection !== undefined || !SNOWFLAKE_NAME_RE.test(value)) return null;
            connection = value;
        }
    }
    if (connection === undefined || snowTemplating(cmd).some(t => t !== 'NONE')) return null;
    if (cmd.stdinTexts?.length || cmd.stdinFiles?.length) return null;
    // The input the step's own checks read, so reading it again spends no second trace budget.
    const input = sqlInputFor(cmd);
    if (input.unreadable) return null;
    // Every word is read as SQL too; a variable's own word is only ever the -f path snowLineVariables allows it to be.
    const paths = new Set([...variables].flatMap(v => ['$' + v, '${' + v + '}']));
    const texts: string[] = [];
    for (const arg of input.texts) {
        if (paths.has(arg)) continue;
        if (!splitsLikeSnow(arg)) return null;
        const text = shapes && arg.includes('--') ? sqlSkeleton(arg, false, false, true).skeleton : arg;
        if (SNOW_INDIRECT_SQL.test(text)) return null;
        texts.push(text);
    }
    if (!waive.scripting && (shapes ? snowBlockBegin(texts) : texts.some(t => SNOW_BLOCK_BEGIN.test(t)))) return null;
    return { connection, texts };
}

/**
 * The standing grants a top-level `snow sql` step runs under, when every statement that writes or sends data out is a
 * class the dev-scope file grants its connection's role. A role switch or a destructive statement voids it.
 */
function standingGrantOf(cmd: ResolvedCommand, commands: ResolvedCommand[], command: string): string | null {
    const scope = currentDevScope();
    const grants = scope?.standingGrants;
    if (!grants) return null;
    // A file the guard reads is judged like SQL on the line; one it can't read leaves the input unreadable.
    const plain = plainSnowSql(cmd, commands, command, true);
    const held = new Set(plain ? grants[plain.connection] ?? [] : []);
    if (!plain || !held.size) return null;
    // Roles as Snowflake stores them: an unquoted name is stored upper-cased, so a mixed-case entry matches only its quoted name.
    const own = new Set(scope?.ownRoles?.[plain.connection] ?? []);
    const SHARE_EGRESS_LABELS = new Set(['a share', 'a grant to a share', 'a reader account']);
    const used = new Set<string>();
    // Whether a grant covers the statement, or it only reads. A task's body is a statement of its own.
    const covers = (text: string, skeleton: string, depth: number): boolean => {
        if (findDestructiveSqlStatement(text)) return false;
        const egress = egressIn(text);
        if (egress === 'unreadable') return false;
        // Of what sends data out, only a share and a reader account are administration a grant can hold.
        if (egress && !SHARE_EGRESS_LABELS.has(egress.pattern)) return false;
        if (!egress && !writeStatements(text).length) return true;
        const classes = standingGrantClasses(skeleton);
        if (classes?.every(c => held.has(c))) {
            for (const c of classes) used.add(c);
            return true;
        }
        if (!held.has('account-admin') || !accountAdminStatement(skeleton)) return false;
        if (/^\s*(?:CREATE|ALTER)\s+(?:OR\s+REPLACE\s+)?TASK\b/i.test(skeleton)) {
            const body = taskBody(text, skeleton);
            // CREATE TASK always has a body; ALTER TASK has one only when it changes what the task runs.
            if (!body && /^\s*CREATE\b/i.test(skeleton)) return false;
            if (body && (depth > 0 || !covers(body.text, body.skeleton, depth + 1))) return false;
        }
        used.add('account-admin');
        return true;
    };
    for (const arg of plain.texts) {
        for (const { text, skeleton } of sqlStatements(arg)) {
            if (!skeleton.trim()) continue;
            // The skeleton blanks a quoted name, so the role is read from the text: unquoted it folds to upper case, quoted it is exact.
            const role = /^\s*USE\s+ROLE\s+(?:"([^"]+)"|([A-Za-z_][A-Za-z0-9_$]*))\s*;?\s*$/i.exec(text);
            if (role && /^\s*USE\s+ROLE\b/i.test(skeleton) && own.has(role[1] ?? role[2].toUpperCase())) continue;
            if (/^\s*USE\s+(?:SECONDARY\s+)?ROLES?\b/i.test(skeleton)) return null;
            if (!covers(text, skeleton, 0)) return null;
        }
    }
    return used.size ? `standing grant ${[...used].join(', ')} on snowflake connection ${plain.connection}` : null;
}

export function devScopeTargetOf(cmd: ResolvedCommand, commands: ResolvedCommand[], command: string, topLevel = true, waive: SnowShapeWaiver = {}): string | null {
    if (cmd.name === 'render') return topLevel && renderEnvironmentProven(cmd, command) ? renderDevTarget(cmd) : null;
    if (cmd.name !== 'snow' || cmd.args[0] !== 'sql' || cmd.snowConfigFile !== undefined) return null;
    const scope = currentDevScope();
    if (!scope) return null;
    if ((cmd.env ?? []).length || cmd.chdir !== undefined || !SNOW_UNDER_SAFE_WRAPPERS_RE.test(cmd.raw)) return null;
    // snow inherits this process's environment, where SNOWFLAKE_* can repoint a named connection.
    if (Object.keys(process.env).some(k => k.toUpperCase().startsWith('SNOWFLAKE_'))) return null;
    const changers = commands.filter(c => ENVIRONMENT_CHANGERS.has(c.name) || setsVariableByOption(c));
    // stepEnvironmentProven reads every statement before the step itself, so only the trusted path may keep an error-option `set`.
    if (!changers.every(c => c.name === 'set' && !c.env?.length && setsOnlyErrorOptions(c.args))) return null;

    // An xargs or find step's words are not the ones read here.
    const trusted = topLevel ? trustedLoginConnection(cmd) : null;
    const trustedEntry = trusted === null ? undefined : scope.snowflake.find(e => e.connection === trusted);
    if (trustedEntry && !trustedEntry.connection.includes('.') && stepEnvironmentProven(command, cmd)
        && trustedDevLogin(snowConnectionSection(trustedEntry.connection), snowConnectionsFile(), trustedEntry.login)) {
        return `snowflake connection ${trustedEntry.connection}, ${DEV_ONLY_LOGIN} ${trustedEntry.login!.user}`;
    }
    const plain = plainSnowSql(cmd, commands, command, true, true, waive);
    const entry = plain && scope.snowflake.find(e => e.connection === plain.connection);
    if (!plain || !entry) return null;
    const fromFile = cmd.args.some(a => /^(?:-f|--filename)(?:=|$)/.test(a));
    if (fromFile && plain.texts.some(t => findDestructiveSqlStatement(t))) return null;

    const allowed = new Set(entry.databases.map(d => d.toUpperCase()));
    let matched = false;
    for (const arg of plain.texts) {
        const destructive = findDestructiveSqlStatement(arg) ? destructiveStatements(arg) : [];
        const writes = writeStatements(arg).filter(w => !destructive.some(d => d.text === w.text));
        if (!destructive.length && !writes.length && !findDestructiveSqlStatement(arg)) continue;
        for (const st of [...destructive, ...writes]) {
            const target = destructive.includes(st) ? statementTarget(st.pattern, st.statement) : writeTarget(st.text);
            if (!target || !devStatementTargets(st, target, allowed)) return null;
            // A load that purges deletes files from whatever stage it reads, which the table's name says nothing about.
            if (/\bPURGE\s*=\s*TRUE\b/i.test(st.skeleton) && !COPY_VALIDATION_ONLY.test(topLevelOf(st.skeleton))) return null;
            // A task, alert or pipe runs a statement of its own, which its name says nothing about. Creating one or changing
            // what it runs has that statement judged too; RESUME starts whatever it already holds, so it keeps its card.
            // Dropping, suspending or setting a property starts nothing, as on main.
            // Suspending or resuming an alert, and pausing or unpausing a pipe, ran card-free on main and keep doing so.
            // An identifier part is a quoted name (blanked to spaces in the skeleton) or an unquoted one.
            const ident = String.raw`(?:"[^"]*"|[^\s".;]+)(?:\.(?:"[^"]*"|[^\s".;]+))*`;
            const pauses = (target.kind === 'alert' && new RegExp(String.raw`^\s*ALTER\s+ALERT\s+(?:IF\s+EXISTS\s+)?${ident}\s+(?:SUSPEND|RESUME)\s*;?\s*$`, 'i').test(st.skeleton))
                || (target.kind === 'pipe' && new RegExp(String.raw`^\s*ALTER\s+PIPE\s+(?:IF\s+EXISTS\s+)?${ident}\s+SET\s+PIPE_EXECUTION_PAUSED\s*=\s*(?:TRUE|FALSE)\s*;?\s*$`, 'i').test(st.skeleton));
            if (!pauses && /^(?:task|alert|pipe)$/.test(target.kind) && /^\s*(?:CREATE|ALTER)\b/i.test(st.skeleton)) {
                if (/\bRESUME\s*;?\s*$/i.test(st.skeleton)) return null;
                const body = target.kind === 'task' ? taskBody(st.text, st.skeleton) : null;
                if (!body && (target.kind !== 'task' || /^\s*CREATE\b/i.test(st.skeleton) || /\bMODIFY\b/i.test(st.skeleton))) return null;
                if (body) {
                    if (egressIn(body.text)) return null;
                    for (const w of [...destructiveStatements(body.text), ...writeStatements(body.text)]) {
                        const inner = bodyTarget(w.text);
                        if (!inner || /^(?:task|alert|pipe)$/.test(inner.kind) || !devStatementTargets(w, inner, allowed)) return null;
                    }
                }
            }
            matched = true;
        }
    }
    return matched ? `snowflake connection ${entry.connection}, database ${entry.databases.join('/')}` : null;
}

const SNOW_DEV_HOLD = 'Held on dev Snowflake connection';

/** Whether a `snow sql` step is held only for what its SQL does: a write or a destructive statement. */
function snowSqlReason(reason: string): boolean {
    return reason.startsWith(`Snowflake ${SQL_WRITE} (`) || reason.startsWith('Destructive Snowflake SQL detected (');
}

/**
 * The reason a `snow sql` write on a listed dev connection gives when only how the line is written holds it: a variable
 * the line sets and uses elsewhere or not at all, or a bare BEGIN. It names that and how to write the step so it runs
 * without approval. Anything else that holds it (a target, the environment, an export, a name snow reads) leaves
 * `reason` as it is. Wording only: the verdict is devScopeTargetOf's.
 */
function snowDevHoldReason(cmd: ResolvedCommand, commands: ResolvedCommand[], command: string, reason: string): string {
    if (cmd.name !== 'snow' || cmd.args[0] !== 'sql' || sqlEgressOf(cmd)) return reason;
    // Only the SQL reasons, and none the production route reads from the text, which the new reason would drop.
    if (!snowSqlReason(reason) || onProduction({ cmd, reason, outer: cmd })) return reason;
    const waived = { variables: true, scripting: true };
    const plain = plainSnowSql(cmd, commands, command, true, true, waived);
    if (!plain || devScopeTargetOf(cmd, commands, command, true, waived) === null) return reason;
    const variables = snowLineVariables(cmd, command) === null ? [...snowLineVariables(cmd, command, true) ?? []] : [];
    const held = [];
    if (variables.length) {
        held.push(`the line sets ${variables.map(code).join(', ')}, and a dev step runs without approval only when each variable the line sets `
            + 'is used just as its -f path or the file its output goes to. Drop the assignment, write the value out, '
            + `or use the variable only there (F=/path/query.sql; snow sql -c ${plain.connection} -f "$F" > "$F.out.json")`);
    }
    if (snowBlockBegin(plain.texts)) {
        held.push('its SQL has a bare BEGIN, which can open a Snowflake Scripting block, and a block always needs approval. '
            + 'If the statements need no block, open the transaction with BEGIN TRANSACTION (or START TRANSACTION) and end it with COMMIT; '
            + 'then it runs without approval when every write is in a listed dev database');
    }
    return held.length ? `${SNOW_DEV_HOLD} ${plain.connection}: ${held.join('. Also, ')}.` : reason;
}

// ── Local scratch Postgres exemption ─────────────────────────────────────────
// Destructive psql against a throwaway Postgres the session started in its own
// container runs without approval. A loopback address or a /tmp socket proves
// nothing on its own: an `ssh -L`, socat, `render psql`, kubectl port-forward or a
// forwarded unix socket each put a remote database behind one, and libpq, psql and
// the shell each have ways to connect somewhere other than the -h a command shows.
// So the exemption accepts only a command whose connection needs no emulation of
// them, and procfs must show every listener it reaches held only by postgres
// running from a cluster the scratch-postgres helper started under /tmp: a postgres on
// loopback can as well be a volume-backed database with real data, and any other
// cluster has a login that can reach one. Anything else, or anything unreadable, holds.
// `localhost`, an omitted port, connection strings and psqlrc files are refused
// rather than resolved: NSS, the client build, libpq's own parser and psql's
// binary-relative startup files decide them, not anything the guard can read.
// A change made by another process between this check and psql connecting is not
// ruled out. Tier-1 hard blocks are never exempted.

/**
 * What the local-Postgres exemption reads from the host it runs on; tests supply fixtures. Each read is null when
 * the path can't be read. A directory or link that no longer exists reads as empty instead: a process that exited, or
 * a descriptor closed while its directory was listed (the listing's own, for one), holds no socket.
 */
export interface LocalPgHost {
    platform: string;
    env: Record<string, string | undefined>;
    readFile(path: string): string | null;
    readDir(path: string): string[] | null;
    readLink(path: string): string | null;
}

function readOr<T>(read: () => T, gone: T | null): T | null {
    try {
        return read();
    } catch (e) {
        return (e as NodeJS.ErrnoException).code === 'ENOENT' ? gone : null;
    }
}

const LIVE_LOCAL_PG_HOST: LocalPgHost = {
    platform: process.platform,
    env: process.env,
    readFile: (p) => readOr(() => readFileSync(p, 'utf-8'), null),
    readDir: (p) => readOr(() => readdirSync(p), []),
    readLink: (p) => readOr(() => readlinkSync(p), ''),
};

const PG_CLIENT_UNDER_SAFE_WRAPPERS_RE: Record<string, RegExp> = Object.fromEntries(
    ['psql', 'dropdb', 'pg_restore'].map(name => [name, new RegExp(`${SAFE_WRAPPERS_PREFIX}(?:/[^\\s'"$\`\\\\]*/)?${name}\\s`)]),
);
// What else the line may run. Not printf (`-v` assigns), sort (`-o`) or tee, which write; and not a second psql, whose
// `\!` could stop the checked postgres and start a forwarder before this one connects.
const LOCAL_PG_LINE_COMMANDS = new Set(['cd', 'pushd', 'popd', 'echo', 'cat', 'head', 'tail', 'grep', 'wc', 'true']);
// POSIXLY_CORRECT stops psql's getopt at the first operand, so options after it are not read the way psqlTarget reads them.
const LIBPQ_REDIRECT_ENV = ['PGHOSTADDR', 'PGSERVICE', 'PGSERVICEFILE', 'PGSYSCONFDIR', 'POSIXLY_CORRECT'];
const FILE_WRITE_REDIRECTS = new Set(['>', '>>', '>|', '&>', '&>>', '<>']);
// Any expansion on the line holds, heredoc bodies included: `${v:=…}` and `$((v=…))` assign, and the parser exposes a
// substitution's script only through a getter that a walk of the tree never reaches, so a write inside one is unseen.
const LINE_EXPANSION_RE = /[$`]|[<>]\(/;
// Node types of a line of plain commands joined by pipes, `&&`, `||` or `;`. Loops, conditionals, subshells, groups,
// functions and assignments are anything else, and hold.
const PLAIN_LINE_NODES = new Set(['Script', 'Statement', 'Command', 'Pipeline', 'AndOr']);

const PSQL_SHORT_FLAGS = 'XqtA1eabEnwWx';
// The long psql flags the scratch-postgres helper passes through; it refuses any other.
const SCRATCH_PG_LONG_FLAGS = new Set(['--no-psqlrc', '--quiet', '--tuples-only', '--no-align', '--single-transaction', '--echo-queries', '--echo-all', '--echo-errors', '--echo-hidden', '--no-readline', '--no-password', '--expanded', '--csv']);
const PSQL_SHORT_VALUES: Record<string, string> = { c: '--command', d: '--dbname', h: '--host', p: '--port', U: '--username', v: '--set' };
const PSQL_LONG_FLAGS = new Set(['--no-psqlrc', '--quiet', '--tuples-only', '--no-align', '--single-transaction', '--echo-queries', '--echo-all', '--echo-errors', '--echo-hidden', '--no-readline', '--no-password', '--password', '--expanded', '--csv']);
const PSQL_LONG_VALUES = new Set(['--command', '--dbname', '--host', '--port', '--username', '--set', '--variable']);
const DROPDB_SHORT_FLAGS = 'eifwW';
const DROPDB_SHORT_VALUES: Record<string, string> = { h: '--host', p: '--port', U: '--username' };
const DROPDB_LONG_FLAGS = new Set(['--echo', '--interactive', '--force', '--no-password', '--password', '--if-exists']);
const DROPDB_LONG_VALUES = new Set(['--host', '--port', '--username']);

/** True when the shell passes `text` (one argument as written) through unchanged: no expansion, glob or escape. */
function isLiteralShellWord(text: string): boolean {
    for (let i = 0; i < text.length; i++) {
        if (text[i] === "'") {
            i = text.indexOf("'", i + 1);
            if (i < 0) return false;
        } else if (text[i] === '"') {
            const end = text.indexOf('"', i + 1);
            if (end < 0 || /[$`\\]/.test(text.slice(i + 1, end))) return false;
            i = end;
        } else if ('$`\\*?[{~()'.includes(text[i])) {
            return false;
        }
    }
    return true;
}

/** `cmd`'s arguments as the command line writes them, or null when the parse doesn't have them. */
function writtenArgs(cmd: ResolvedCommand): string[] | null {
    const script = cmd.script;
    if (cmd.pos === undefined || !script || cmd.argsAreValues) return null;
    script.view ??= viewShell(script.command);
    const texts = script.view.commandAt(cmd.pos)?.argTexts;
    return texts && texts.length >= cmd.args.length ? texts.slice(texts.length - cmd.args.length) : null;
}

/** True when every node of the parsed line is a plain command or what joins them; false when it can't be parsed. */
function isPlainLine(command: string): boolean {
    const plain = (node: unknown): boolean => {
        if (!node || typeof node !== 'object') return true;
        if (Array.isArray(node)) return node.every(plain);
        const type = (node as { type?: unknown }).type;
        return (typeof type !== 'string' || PLAIN_LINE_NODES.has(type)) && Object.values(node).every(plain);
    };
    try {
        return plain(parseShell(command));
    } catch {
        return false;
    }
}

/** True when the command line redirects any output into a file other than /dev/null, or can't be parsed to tell. */
function mayWriteFiles(command: string): boolean {
    const writes = (node: unknown): boolean => {
        if (!node || typeof node !== 'object') return false;
        if (Array.isArray(node)) return node.some(writes);
        const r = node as { operator?: unknown; target?: { value?: unknown } };
        if (typeof r.operator === 'string' && r.target) {
            const target = r.target.value;
            if (FILE_WRITE_REDIRECTS.has(r.operator) && target !== '/dev/null') return true;
            if (r.operator === '>&' && !(typeof target === 'string' && /^\d+$/.test(target))) return true;
        }
        return Object.values(node).some(writes);
    };
    try {
        return writes(parseShell(command));
    } catch {
        return true;
    }
}

/**
 * The host and port psql connects to, read the way psql reads its options: the last of a repeated option wins, and
 * whether -X skips the startup files. Null when an option is one the guard doesn't place, no -c gives the SQL, or the
 * dbname is a connection string libpq would expand.
 */
function psqlTarget(args: string[], files = false): { host?: string; port?: string; noPsqlrc: boolean } | null {
    const last = new Map<string, string>();
    const positionals: string[] = [];
    let commands = 0;
    let noPsqlrc = false;
    const take = (option: string, value: string) => {
        if (option === '--command' || option === '--file') commands++;
        else last.set(option, value);
    };
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === '--') {
            positionals.push(...args.slice(i + 1));
            break;
        }
        if (a.startsWith('--')) {
            const eq = a.indexOf('=');
            const option = eq < 0 ? a : a.slice(0, eq);
            if (eq < 0 && PSQL_LONG_FLAGS.has(option)) {
                if (option === '--no-psqlrc') noPsqlrc = true;
                continue;
            }
            const value = eq < 0 ? args[++i] : a.slice(eq + 1);
            if (!(PSQL_LONG_VALUES.has(option) || (files && option === '--file')) || value === undefined) return null;
            take(option, value);
            continue;
        }
        if (a.length > 1 && a.startsWith('-')) {
            for (let j = 1; j < a.length; j++) {
                if (PSQL_SHORT_FLAGS.includes(a[j])) {
                    if (a[j] === 'X') noPsqlrc = true;
                    continue;
                }
                const option = PSQL_SHORT_VALUES[a[j]] ?? (files && a[j] === 'f' ? '--file' : undefined);
                const value = j + 1 < a.length ? a.slice(j + 1) : args[++i];
                if (!option || value === undefined) return null;
                take(option, value);
                break;
            }
            continue;
        }
        positionals.push(a);
    }
    if (commands === 0) return null;
    // Without -d, psql takes the first operand as the dbname (later ones as the username, or ignored). libpq expands a
    // dbname holding `=` or a URI prefix, and what that holds overrides -h and -p.
    const dbname = last.get('--dbname') ?? positionals[0];
    if (dbname !== undefined && (dbname.includes('=') || /^postgres(?:ql)?:\/\//.test(dbname))) return null;
    return { host: last.get('--host'), port: last.get('--port'), noPsqlrc };
}

/**
 * The host and port dropdb connects to, read the way it reads its options (the last of a repeated option wins). Null
 * when an option is one the guard doesn't place (`--maintenance-db` takes a connection string), or the line names
 * anything but one plain database.
 */
function dropdbTarget(args: string[]): { host?: string; port?: string; noPsqlrc: boolean } | null {
    const last = new Map<string, string>();
    const positionals: string[] = [];
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === '--') {
            positionals.push(...args.slice(i + 1));
            break;
        }
        if (a.startsWith('--')) {
            const eq = a.indexOf('=');
            const option = eq < 0 ? a : a.slice(0, eq);
            if (eq < 0 && DROPDB_LONG_FLAGS.has(option)) continue;
            const value = eq < 0 ? args[++i] : a.slice(eq + 1);
            if (!DROPDB_LONG_VALUES.has(option) || value === undefined) return null;
            last.set(option, value);
            continue;
        }
        if (a.length > 1 && a.startsWith('-')) {
            for (let j = 1; j < a.length; j++) {
                if (DROPDB_SHORT_FLAGS.includes(a[j])) continue;
                const option = DROPDB_SHORT_VALUES[a[j]];
                const value = j + 1 < a.length ? a.slice(j + 1) : args[++i];
                if (!option || value === undefined) return null;
                last.set(option, value);
                break;
            }
            continue;
        }
        positionals.push(a);
    }
    if (positionals.length !== 1 || !/^[A-Za-z0-9_.-]+$/.test(positionals[0])) return null;
    return { host: last.get('--host'), port: last.get('--port'), noPsqlrc: true };
}

/** A /proc/net/tcp{,6} address in network byte order as hex; the kernel prints each 32-bit word in host order. */
function procNetAddress(hex: string): string {
    if (endianness() === 'BE') return hex.toLowerCase();
    return (hex.match(/.{8}/g) ?? []).map(w => w.match(/../g)!.reverse().join('')).join('').toLowerCase();
}

// Listening addresses a connection to each loopback address can reach, per /proc/net file, in network byte order.
const LOOPBACK_LISTENERS: Record<string, Array<[string, Set<string>]>> = {
    '127.0.0.1': [
        ['/proc/net/tcp', new Set(['7f000001', '00000000'])],
        ['/proc/net/tcp6', new Set(['0'.repeat(32), '00000000000000000000ffff00000000', '00000000000000000000ffff7f000001'])],
    ],
    '::1': [['/proc/net/tcp6', new Set(['0'.repeat(31) + '1', '0'.repeat(32)])]],
};

/** Inodes of the TCP sockets listening where `address`:`port` connects; null when a table can't be read. */
function tcpListenerInodes(host: LocalPgHost, address: string, port: number): string[] | null {
    const inodes: string[] = [];
    for (const [file, accepts] of LOOPBACK_LISTENERS[address]) {
        const table = host.readFile(file);
        if (table === null) return null;
        for (const line of table.split('\n').slice(1)) {
            const f = line.trim().split(/\s+/);
            const local = f[1]?.match(/^([0-9A-Fa-f]+):([0-9A-Fa-f]{4})$/);
            if (!local || f[3] !== '0A' || parseInt(local[2], 16) !== port) continue;
            if (accepts.has(procNetAddress(local[1]))) inodes.push(f[9]);
        }
    }
    return inodes;
}

/** Inodes of the unix sockets listening at `path`; null when the table can't be read. */
function unixListenerInodes(host: LocalPgHost, path: string): string[] | null {
    const table = host.readFile('/proc/net/unix');
    if (table === null) return null;
    const inodes: string[] = [];
    for (const line of table.split('\n').slice(1)) {
        const m = line.match(/^\s*[0-9A-Fa-f]+:\s+\S+\s+\S+\s+([0-9A-Fa-f]+)\s+\S+\s+\S+\s+(\d+)\s(.*)$/);
        // __SO_ACCEPTCON: a listening socket, not a connection accepted from it, which shows the same path.
        if (m && m[3] === path && (parseInt(m[1], 16) & 0x10000) !== 0) inodes.push(m[2]);
    }
    return inodes;
}

/** The pids holding each socket inode; null unless every process's descriptors could be read. */
function socketHolders(host: LocalPgHost, inodes: Set<string>): Map<string, string[]> | null {
    const pids = host.readDir('/proc');
    if (pids === null) return null;
    const holders = new Map<string, string[]>();
    for (const pid of pids.filter(p => /^\d+$/.test(p))) {
        const fds = host.readDir(`/proc/${pid}/fd`);
        if (fds === null) return null;
        for (const fd of fds) {
            const link = host.readLink(`/proc/${pid}/fd/${fd}`);
            if (link === null) return null;
            const inode = link.match(/^socket:\[(\d+)\]$/)?.[1];
            if (inode && inodes.has(inode)) holders.set(inode, [...(holders.get(inode) ?? []), pid]);
        }
    }
    return holders;
}

function isPostgresProcess(host: LocalPgHost, pid: string): boolean {
    if (host.readFile(`/proc/${pid}/comm`)?.trim() === 'postgres') return true;
    const exe = host.readLink(`/proc/${pid}/exe`);
    return exe !== null && basename(exe.replace(/ \(deleted\)$/, '')) === 'postgres';
}

// The pg_hba.conf scratch-pg writes: only its NOSUPERUSER login role connects, so the server itself refuses dblink,
// postgres_fdw, COPY ... PROGRAM and server file access however the SQL is put together. Text checks on the SQL can't
// promise that (EXECUTE of a concatenated string, \gexec), so a cluster with any other pg_hba.conf, a test harness's
// superuser cluster included, gets no exemption. The files are trusted as written: a cluster built to imitate them,
// or a pg_hba.conf swapped after a reload, passes. The exemption stops a mistaken drop, not a deliberate forgery.
// `all` and the other user-column keywords match more than one role, so they are never the scratch role.
const SCRATCH_PG_HBA_RE = /^# scratch-pg: only the scratch role logs in\nlocal all ((?!(?:all|sameuser|samerole|samegroup|replication|public|none)\b)[a-z_][a-z0-9_]{0,62}) trust\nhost all \1 127\.0\.0\.1\/32 trust\nlocal all all reject\nhost all all all reject\n$/;

/**
 * The data directory of a postgres process when it is a cluster scratch-pg started, else null: under /tmp (scratch
 * that goes with the container), with scratch-pg's pg_hba.conf and its state file beside it naming the same role.
 * The postmaster changes into its data directory at start and its children inherit that, so the cwd names it.
 */
function scratchDataDir(host: LocalPgHost, pid: string): string | null {
    const cwd = host.readLink(`/proc/${pid}/cwd`);
    if (!cwd?.startsWith('/tmp/') || basename(cwd) !== 'data') return null;
    const role = host.readFile(`${cwd}/pg_hba.conf`)?.match(SCRATCH_PG_HBA_RE)?.[1];
    if (!role) return null;
    const state = host.readFile(`${dirname(cwd)}/state`);
    return state?.split('\n').includes(`role=${role}`) ? cwd : null;
}

/** "<endpoint> (postgres pid N, data <dir>)" when only scratch postgres holds every listener in `inodes`, else null. */
function postgresListening(host: LocalPgHost, endpoint: string, inodes: string[] | null): string | null {
    if (!inodes?.length || inodes.some(i => !/^[1-9]\d*$/.test(i))) return null;
    const holders = socketHolders(host, new Set(inodes));
    if (!holders) return null;
    const pids = new Set<string>();
    const dataDirs = new Set<string>();
    for (const inode of inodes) {
        const held = holders.get(inode);
        if (!held?.length) return null;
        for (const pid of held) {
            const dataDir = isPostgresProcess(host, pid) ? scratchDataDir(host, pid) : null;
            if (!dataDir) return null;
            pids.add(pid);
            dataDirs.add(dataDir);
        }
    }
    return `${endpoint} (postgres pid ${[...pids].join(', ')}, data ${[...dataDirs].join(', ')})`;
}

/**
 * The local scratch Postgres a top-level psql command is exempt against, or null. `commands` and `command` are the
 * whole command line, so anything set up around the call counts. `assumeNoPsqlrc` asks whether the command would be
 * exempt with -X added, which is all that tells the agent how to rerun it without approval.
 */
export function localPgTargetOf(
    cmd: ResolvedCommand,
    commands: ResolvedCommand[],
    command: string,
    host: LocalPgHost = LIVE_LOCAL_PG_HOST,
    assumeNoPsqlrc = false,
): string | null {
    const underWrappers = PG_CLIENT_UNDER_SAFE_WRAPPERS_RE[cmd.name];
    if (!underWrappers || host.platform !== 'linux') return null;
    if ((cmd.env ?? []).length || cmd.chdir !== undefined || !underWrappers.test(cmd.raw)) return null;
    // Each neighbour by its own name with no wrapper: `npx cat` resolves to cat but runs a package.
    const plain = (c: ResolvedCommand) => LOCAL_PG_LINE_COMMANDS.has(c.name) && (c.raw === c.name || c.raw.startsWith(`${c.name} `));
    if (!commands.every(c => c === cmd || plain(c)) || LINE_EXPANSION_RE.test(command)) return null;
    if (!isPlainLine(command) || mayWriteFiles(command)) return null;
    if (LIBPQ_REDIRECT_ENV.some(k => host.env[k] !== undefined)) return null;
    const written = writtenArgs(cmd);
    if (!written || !written.every(isLiteralShellWord) || cmd.args.some(a => a.includes('\\'))) return null;

    const target = cmd.name === 'psql' ? psqlTarget(cmd.args)
        : cmd.name === 'dropdb' ? dropdbTarget(cmd.args)
        : pgRestoreWrites(cmd.args) ? pgRestoreTarget(cmd.args) : null;
    if (!target || (!target.noPsqlrc && !assumeNoPsqlrc)) return null;
    if (!target.host || !target.port || !/^\d{1,5}$/.test(target.port)) return null;
    const port = Number(target.port);
    if (port < 1 || port > 65535) return null;

    if (target.host.startsWith('/')) {
        const dir = target.host.replace(/(.)\/+$/, '$1');
        // libpq splits a host list on commas and tries each entry.
        if ((dir !== '/tmp' && !dir.startsWith('/tmp/')) || dir.includes(',') || pathNormalize(dir) !== dir) return null;
        const socket = `${dir}/.s.PGSQL.${port}`;
        return postgresListening(host, socket, unixListenerInodes(host, socket));
    }
    if (target.host !== '127.0.0.1' && target.host !== '::1') return null;
    return postgresListening(host, `${target.host}:${port}`, tcpListenerInodes(host, target.host, port));
}

// ── Local scratch Redis exemption ────────────────────────────────────────────
// FLUSHALL or FLUSHDB against a throwaway redis-server the session started in its own container runs without approval.
// It is read as strictly as the scratch Postgres exemption: the same plain line with no expansion, and procfs must show
// every listener on the port bound to loopback only and held only by a system redis binary whose data directory (redis
// changes into it at start) is under /tmp. A redis on every address, or one saving to a mounted directory, can hold
// data that outlives the container; an ssh, socat or renamed binary on the port can reach any redis. A change made by
// another process between this check and redis-cli connecting is not ruled out.

// Where a distribution installs redis-server; on Debian it is a link to redis-check-rdb, which /proc/<pid>/exe shows.
const SYSTEM_REDIS_EXES = new Set(['/usr/bin/redis-server', '/usr/bin/redis-check-rdb', '/usr/local/bin/redis-server']);
// /proc/net addresses, network byte order, that only a connection from inside this network namespace reaches.
const LOOPBACK_ONLY_ADDRESSES: Record<string, Set<string>> = {
    '/proc/net/tcp': new Set(['7f000001']),
    '/proc/net/tcp6': new Set(['0'.repeat(31) + '1', '00000000000000000000ffff7f000001']),
};

/** The port of `redis-cli [-h 127.0.0.1|::1] -p <port> [-n <db>] FLUSHALL|FLUSHDB [ASYNC|SYNC]`, else null. */
function redisFlushTarget(args: string[]): { host: string; port: number } | null {
    let host = '127.0.0.1';
    let port: string | undefined;
    let i = 0;
    for (; i < args.length && args[i].startsWith('-'); i += 2) {
        const value = args[i + 1];
        if (value === undefined) return null;
        if (args[i] === '-h') host = value;
        else if (args[i] === '-p') port = value;
        else if (args[i] !== '-n' || !/^\d{1,5}$/.test(value)) return null;
    }
    const rest = args.slice(i).map(a => a.toUpperCase());
    if (!['FLUSHALL', 'FLUSHDB'].includes(rest[0]) || rest.length > 2 || (rest[1] && !['ASYNC', 'SYNC'].includes(rest[1]))) return null;
    if ((host !== '127.0.0.1' && host !== '::1') || !port || !/^\d{1,5}$/.test(port)) return null;
    const n = Number(port);
    return n >= 1 && n <= 65535 ? { host, port: n } : null;
}

/** "<endpoint> (redis pid N, data <dir>)" when every listener on `port` is loopback-only scratch redis, else null. */
function redisListening(host: LocalPgHost, endpoint: string, port: number): string | null {
    const inodes: string[] = [];
    for (const [file, loopback] of Object.entries(LOOPBACK_ONLY_ADDRESSES)) {
        const table = host.readFile(file);
        if (table === null) return null;
        for (const line of table.split('\n').slice(1)) {
            const f = line.trim().split(/\s+/);
            const local = f[1]?.match(/^([0-9A-Fa-f]+):([0-9A-Fa-f]{4})$/);
            if (!local || f[3] !== '0A' || parseInt(local[2], 16) !== port) continue;
            if (!loopback.has(procNetAddress(local[1]))) return null;
            inodes.push(f[9]);
        }
    }
    if (!inodes.length || inodes.some(i => !/^[1-9]\d*$/.test(i))) return null;
    const holders = socketHolders(host, new Set(inodes));
    if (!holders) return null;
    const pids = new Set<string>();
    const dirs = new Set<string>();
    for (const inode of inodes) {
        const held = holders.get(inode);
        if (!held?.length) return null;
        for (const pid of held) {
            const cwd = host.readLink(`/proc/${pid}/cwd`);
            if (!SYSTEM_REDIS_EXES.has(host.readLink(`/proc/${pid}/exe`) ?? '')) return null;
            if (!cwd?.startsWith('/tmp/') || pathNormalize(cwd) !== cwd) return null;
            pids.add(pid);
            dirs.add(cwd);
        }
    }
    return `${endpoint} (redis pid ${[...pids].join(', ')}, data ${[...dirs].join(', ')})`;
}

/** The local scratch redis a top-level `redis-cli … FLUSHALL|FLUSHDB` is exempt against, or null. */
export function localRedisTargetOf(
    cmd: ResolvedCommand,
    commands: ResolvedCommand[],
    command: string,
    host: LocalPgHost = LIVE_LOCAL_PG_HOST,
): string | null {
    if (cmd.name !== 'redis-cli' || host.platform !== 'linux') return null;
    if ((cmd.env ?? []).length || cmd.chdir !== undefined || !cmd.raw.startsWith('redis-cli ')) return null;
    const plain = (c: ResolvedCommand) => LOCAL_PG_LINE_COMMANDS.has(c.name) && (c.raw === c.name || c.raw.startsWith(`${c.name} `));
    if (!commands.every(c => c === cmd || plain(c)) || LINE_EXPANSION_RE.test(command)) return null;
    if (!isPlainLine(command) || mayWriteFiles(command)) return null;
    const written = writtenArgs(cmd);
    if (!written || !written.every(isLiteralShellWord) || cmd.args.some(a => a.includes('\\'))) return null;
    const target = redisFlushTarget(cmd.args);
    return target ? redisListening(host, `${target.host}:${target.port}`, target.port) : null;
}

const LOCAL_PG_URI_RE = /^postgres(?:ql)?:\/\/(?:([A-Za-z0-9_.-]+)(:[^@/?#\s'"]*)?@)?(localhost|127\.0\.0\.1|\[::1\]):(\d{1,5})\/([A-Za-z0-9_.-]+)$/;
const LOCAL_PG_HOST_LOCALHOST_RE = /(^|\s)(-h\s*|--host[=\s]\s*)(['"]?)localhost\3(?=\s|;|&|\||$)/g;

/**
 * The psql line rewritten into the form the scratch-Postgres exemption reads, when a connection URI or `localhost`,
 * neither of which the guard resolves, is all that keeps it from the exemption; null otherwise. The rewrite is
 * returned only after the unchanged exemption accepts it, so a hint never names a command that still needs approval.
 * A password in the URI is left out of the rewrite.
 */
export function localPgRewriteOf(
    cmd: ResolvedCommand,
    command: string,
    host: LocalPgHost = LIVE_LOCAL_PG_HOST,
): { line: string; endpoint: string; via: 'a connection string' | '`localhost`'; pgpass?: string } | null {
    if (cmd.name !== 'psql') return null;
    const addX = !cmd.args.some(a => a === '--no-psqlrc' || /^-[A-Za-z]*X/.test(a));
    const candidates: Array<{ line: string; via: 'a connection string' | '`localhost`'; pgpass?: string }> = [];
    const uris = cmd.args
        .map(a => a.replace(/^(?:--dbname=|-d)(?=postgres)/, ''))
        .filter(a => /^postgres(?:ql)?:\/\//.test(a));
    if (uris.length === 1) {
        const m = LOCAL_PG_URI_RE.exec(uris[0]);
        if (!m) return null;
        const [, user, password, uriHost, port, db] = m;
        const at = command.indexOf(uris[0]);
        const quote = command[at - 1];
        const quoted = (quote === "'" || quote === '"') && command[at + uris[0].length] === quote;
        const start = quoted ? at - 1 : at;
        const end = at + uris[0].length + (quoted ? 1 : 0);
        const addrs = uriHost === 'localhost' ? ['127.0.0.1', '::1'] : [uriHost.replace(/^\[|\]$/g, '')];
        for (const addr of addrs) {
            const flags = `${db}${addX ? ' -X' : ''} -h ${addr} -p ${port}${user ? ` -U ${user}` : ''}`;
            // libpq matches a ~/.pgpass line on the host exactly as given, so the line names the rewritten address.
            const pgpass = password === undefined ? undefined : `${addr}:${port}:${db}:${user ?? '*'}:<password>`;
            candidates.push({ line: command.slice(0, start) + flags + command.slice(end), via: 'a connection string', pgpass });
        }
    } else if (uris.length === 0) {
        const hits = [...command.matchAll(LOCAL_PG_HOST_LOCALHOST_RE)];
        if (hits.length !== 1) return null;
        for (const addr of ['127.0.0.1', '::1']) {
            const line = command.replace(LOCAL_PG_HOST_LOCALHOST_RE, (_m, lead: string, flag: string) => `${lead}${flag}${addr}${addX ? ' -X' : ''}`);
            candidates.push({ line, via: '`localhost`' });
        }
    } else return null;
    for (const candidate of candidates) {
        const rewritten = extractCommands(candidate.line);
        const psqls = rewritten.filter(c => c.name === 'psql');
        if (psqls.length !== 1) continue;
        const endpoint = localPgTargetOf(psqls[0], rewritten, candidate.line, host);
        if (endpoint !== null) return { ...candidate, endpoint };
    }
    return null;
}

const SCRATCH_PG = '/app/skills/scratch-postgres/scratch-pg';
const LOCAL_PG_HOST_RE = /^(?:localhost|127(?:\.\d{1,3}){3}|::1|\[::1\]|0\.0\.0\.0)$/i;
const PG_URI_HOSTS_RE = /^postgres(?:ql)?:\/\/(?:[^@/?#]*@)?([^/?#]*)/;
const PG_CONNINFO_HOST_RE = /(?:^|\s)host(?:addr)?\s*=\s*'?([^\s']+)/g;
const PG_PLAIN_DB_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function isRemotePgHost(host: string): boolean {
    return host !== '' && !host.startsWith('/') && !LOCAL_PG_HOST_RE.test(host);
}

/**
 * For a top-level psql or dropdb outside the scratch exemption: null when the line writes out a database server
 * outside this container (an -h, a postgres:// URL, a host= connection string or a PGHOST prefix, each as a literal),
 * which goes to an approver as before. Otherwise the line reaches a server the guard can't name, through a variable,
 * libpq's defaults or a loopback address it couldn't prove is scratch, and the returned text refuses it with both ways
 * forward: the scratch-pg helper for a scratch database, a written-out host for a real one.
 */
export function unresolvedPgTargetFix(cmd: ResolvedCommand): string | null {
    if (cmd.name !== 'psql' && cmd.name !== 'dropdb') return null;
    const written = writtenArgs(cmd);
    // Without the words as written (a brace expansion moved them), the parsed value decides, which keeps the approver.
    const literal = (i: number) => written === null || isLiteralShellWord(written[i]);
    for (const assignment of cmd.env ?? []) {
        const m = assignment.match(/^PGHOST(?:ADDR)?=(.*)$/);
        if (m && !/[$`]/.test(m[1]) && m[1].split(',').some(isRemotePgHost)) return null;
    }
    let explicitDb: string | undefined;
    let positionalDb: string | undefined;
    const sql: string[] = [];
    const otherValue = cmd.name === 'psql'
        ? new RegExp(`^(?:-[${PSQL_SHORT_FLAGS}]*[UpvfoLPTFR]|--(?:username|port|set|variable|file|output|log-file|pset|table-attr|field-separator|record-separator)=?)(.*)$`)
        : new RegExp(`^(?:-[${DROPDB_SHORT_FLAGS}]*[pU]|--(?:username|port)=?)(.*)$`);
    // The psql options scratch-pg accepts carry into the suggested line as written: -1 and ON_ERROR_STOP decide
    // whether a failed statement rolls back the ones before it.
    const kept: string[] = [];
    const spelledAt = (at: number) => written?.[at] ?? `'${cmd.args[at].replace(/'/g, `'\\''`)}'`;
    for (let i = 0; i < cmd.args.length; i++) {
        const a = cmd.args[i];
        if (cmd.name === 'psql' && (new RegExp(`^-[${PSQL_SHORT_FLAGS}]+$`).test(a) || SCRATCH_PG_LONG_FLAGS.has(a))) {
            kept.push(spelledAt(i));
            continue;
        }
        const value = (option: RegExp): { text: string; at: number } | null => {
            const m = a.match(option);
            if (!m) return null;
            if (m[1]) return { text: m[1], at: i };
            return i + 1 < cmd.args.length ? { text: cmd.args[i + 1], at: i + 1 } : null;
        };
        const host = value(new RegExp(`^(?:-[${cmd.name === 'psql' ? PSQL_SHORT_FLAGS : DROPDB_SHORT_FLAGS}]*h|--host=?)(.*)$`));
        if (host) {
            if (literal(host.at) && host.text.split(',').some(isRemotePgHost)) return null;
            i = host.at;
            continue;
        }
        const command = cmd.name === 'psql' ? value(new RegExp(`^(?:-[${PSQL_SHORT_FLAGS}]*c|--command=?)(.*)$`)) : null;
        if (command) {
            // The SQL as the shell spelled it, so a $VAR in it still expands when the suggested line runs.
            const spelled = written && (command.at === i + 1 ? written[command.at] : written[i].replace(new RegExp(`^(?:-[${PSQL_SHORT_FLAGS}]*c|--command=)`), ''));
            sql.push(spelled || `'${command.text.replace(/'/g, `'\\''`)}'`);
            i = command.at;
            continue;
        }
        const other = value(otherValue);
        if (other) {
            if (cmd.name === 'psql' && /^(?:-v|--set|--variable)/.test(a)) kept.push(...(other.at === i ? [spelledAt(i)] : [spelledAt(i), spelledAt(other.at)]));
            i = other.at;
            continue;
        }
        const maintenance = cmd.name === 'dropdb' ? value(/^--maintenance-db=?(.*)$/) : null;
        const explicit = maintenance ?? value(/^(?:-d|--dbname=?)(.*)$/);
        const named = explicit ?? (a.startsWith('-') ? null : { text: a, at: i });
        if (!named) continue;
        const text = named.text;
        // The host as written: a URL whose password comes from a variable still names its host.
        // `--opt=value` writes the option and its value as one word; the value alone is what libpq reads.
        const word = named.at === i && text !== a ? text : (written?.[named.at] ?? text);
        const shown = word.replace(/^(['"])([^]*)\1$/, '$2');
        // A URL's host list (`h1:p1,h2:p2`) and every host= or hostaddr= of a connection string: libpq may use any.
        const uriHosts = shown.match(PG_URI_HOSTS_RE)?.[1].split(',').map(h => h.replace(/^\[([^\]]*)\].*$|:\d*$/, '$1')) ?? [];
        // Every `@host` too: libpq's userinfo runs to the last @, which can hide the host a simple reading finds.
        const atHosts = shown.startsWith('postgres') ? [...shown.matchAll(/@(\[[^\]]*\]|[^:/?#,@]+)/g)].map(m => m[1].replace(/^\[|\]$/g, '')) : [];
        const queryHosts = shown.startsWith('postgres')
            ? [...shown.matchAll(/[?&](?:host|hostaddr)=([^&#]*)/gi)].flatMap(m => m[1].split(','))
            : [];
        const shownHosts = [...uriHosts, ...atHosts, ...queryHosts, ...[...shown.matchAll(PG_CONNINFO_HOST_RE)].flatMap(m => m[1].split(','))];
        if (shownHosts.some(h => !/[$`\\]/.test(h) && isRemotePgHost(h))) return null;
        const db = PG_PLAIN_DB_RE.test(text) ? text : (written?.[named.at] ?? text).match(/\/([A-Za-z_][A-Za-z0-9_]*)['"]?$/)?.[1];
        if (explicit && !maintenance) explicitDb = db ?? explicitDb;
        else if (!explicit) positionalDb ??= db;
        if (named.at > i) i = named.at;
    }
    const target = explicitDb ?? positionalDb ?? '<db>';
    const line = cmd.name === 'dropdb'
        ? `${SCRATCH_PG} dropdb ${target}`
        : [`${SCRATCH_PG} psql ${target}`, ...kept, sql.length ? sql.map(s => `-c ${s}`).join(' ') : "-c '<sql>'"].join(' ');
    return [
        `this ${cmd.name} reaches a database the guard can't name, through a variable, libpq's defaults or a local address it couldn't prove is a scratch Postgres, so it is refused instead of sent for approval.`,
        `If it is a scratch Postgres in this container, run it through the scratch-postgres helper, which needs no approval (it starts one under /tmp first if none is running: ${SCRATCH_PG} start):`,
        line,
        `If a test harness started its own Postgres, start that cluster with ${SCRATCH_PG} start --port <port> --role <the harness's user> instead and point the harness at it; its drops then need no approval.`,
        `If it is a real database, write its host out in the command and keep the password out of it: -h <host> -p <port> -U <user> -d <db>, with the password in ~/.pgpass or PGPASSWORD="$VAR", or a postgres:// URL whose host is written out and whose password stays in a variable. That goes to a person for approval.`,
    ].join('\n');
}

// ── Git hook bypass ──────────────────────────────────────────────────────────
// A repo's commit and push hooks are where its own gates run — the public
// boundary scan, formatting, parity. An agent that trips one fixes the finding;
// it never switches the hook off. Every way of switching hooks off is refused:
// `--no-verify` (and `git commit -n`), a `core.hooksPath` override on the
// command line or through the environment, a `core.hooksPath` write, and the
// husky skip variables. Reading `core.hooksPath` stays allowed.
export const GIT_HOOK_BYPASS_REASON =
    'Skipping or disabling git hooks is not allowed: a hook is the repo\'s own gate. Fix what it reports, then commit or push normally.';
const GIT_NO_VERIFY_LONG_RE = /^--no-veri(?:f|fy)?$/;
const GIT_NO_VERIFY_SUBCOMMANDS = new Set(['commit', 'push', 'merge', 'am', 'rebase', 'cherry-pick', 'revert', 'pull']);
// core.hooksPath switches every hook off; bootstrap.boundaryChecker points this
// repo's hooks at the public-boundary checker (empty or unset skips the scan).
const GIT_HOOK_CONFIG_KEY_RE = /^(?:core\.hookspath|bootstrap\.boundarychecker)$/i;
const GIT_HOOK_CONFIG_SECTION_RE = /^(?:core|bootstrap)$/i;
// `git commit` short options that take a value: the rest of a cluster (or the
// next argument) is that value, never another flag.
const GIT_COMMIT_VALUE_SHORT = new Set(['m', 'F', 'C', 'c', 't', 'u', 'S']);
const GIT_COMMIT_VALUE_LONG = new Set([
    '--message', '--file', '--author', '--date', '--reuse-message', '--reedit-message',
    '--template', '--fixup', '--squash', '--cleanup', '--trailer', '--pathspec-from-file',
]);
type GitConfigMode = 'read' | 'write' | 'unset' | 'remove' | 'rename';
// What each of git config's action options does with the names after it.
const GIT_CONFIG_MODES: Record<string, GitConfigMode> = {
    'replace-all': 'write', add: 'write', unset: 'unset', 'unset-all': 'unset', 'remove-section': 'remove', 'rename-section': 'rename',
    get: 'read', 'get-all': 'read', 'get-regexp': 'read', 'get-urlmatch': 'read', list: 'read', 'get-color': 'read', 'get-colorbool': 'read',
};

function envDisablesHooks(env: string[]): boolean {
    return env.some((entry) => /^HUSKY=0$/.test(entry) || /^HUSKY_SKIP_HOOKS=/.test(entry))
        || envSetsGitConfig(env, GIT_HOOK_CONFIG_KEY_RE);
}

/** An assignment in `env` that hands git config (GIT_CONFIG_PARAMETERS or GIT_CONFIG_KEY_<n>) whose key `key` matches. */
function envSetsGitConfig(env: string[], key: RegExp): boolean {
    return env.some((entry) => {
        const m = /^GIT_CONFIG_(KEY_\d+|PARAMETERS)=([\s\S]*)$/i.exec(entry);
        if (!m) return false;
        if (m[1].toUpperCase() !== 'PARAMETERS') return key.test(m[2]);
        // GIT_CONFIG_PARAMETERS holds quoted `'key'='value'` or `'key=value'` pairs.
        return m[2].split(/['"\s=]+/).some((word) => key.test(word));
    });
}

const EXPORTERS = new Set(['export', 'declare', 'typeset']);

/** An export, declare or typeset that hands git risky config, or names a config key whose value the line doesn't show. */
function exportsRiskyConfig(cmd: ResolvedCommand): boolean {
    return cmd.args.some((arg) => {
        const m = /^(GIT_CONFIG_(?:KEY_\d+|PARAMETERS))(?:=([\s\S]*))?$/.exec(arg);
        if (!m) return false;
        const value = m[2] ?? provableWord(`$${m[1]}`, cmd, cmd.pos ?? -1);
        return value === null || /[$`]/.test(value) || envSetsGitConfig([`${m[1]}=${value}`], GIT_RISKY_CONFIG_KEY_RE);
    });
}

/**
 * A `-c key=value` or `--config-env key=ENVVAR` before git's subcommand that `sets` picks; `fromEnv` when the value is
 * the named variable's.
 */
function gitOptionsSetConfig(args: string[], sets: (assignment: string, fromEnv: boolean) => boolean): boolean {
    for (let i = 0; i < gitSubcommandIndex(args); i++) {
        const arg = args[i];
        if ((arg === '-c' || arg === '--config-env') && sets(args[i + 1] ?? '', arg !== '-c')) return true;
        if (arg.startsWith('-c') && arg.length > 2 && sets(arg.slice(2), false)) return true;
        if (arg.startsWith('--config-env=') && sets(arg.slice('--config-env='.length), true)) return true;
    }
    return false;
}

const configKeyIs = (key: RegExp) => (assignment: string): boolean =>
    (COMMAND_SUBSTITUTION_RE.test(assignment) ? substitutionWords(assignment) : [assignment]).some(a => key.test(a.split('=')[0] ?? ''));

// A command substitution's output can split into any number of words, so in an option's value the words it shows stand in
// for what it may add: `--type $(printf 'path alias.x')` may hand git the key alias.x. Quotes are dropped from them.
const COMMAND_SUBSTITUTION_RE = /\$\(|`/;
const substitutionWords = (value: string): string[] => value.replace(/['"\\]/g, '').split(/[\s$()`;|&<>]+/).filter(Boolean);

function gitCommitSkipsHooks(args: string[]): boolean {
    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg === '--') return false;
        if (GIT_NO_VERIFY_LONG_RE.test(arg)) return true;
        if (arg.startsWith('--')) {
            if (GIT_COMMIT_VALUE_LONG.has(arg)) i += 1;
            continue;
        }
        if (arg.startsWith('-') && arg.length > 1) {
            const letters = arg.slice(1);
            for (let j = 0; j < letters.length; j++) {
                const letter = letters[j];
                if (letter === 'n') return true;
                if (GIT_COMMIT_VALUE_SHORT.has(letter)) {
                    // A value-taking letter ends the cluster; a bare one takes the next arg.
                    if (j === letters.length - 1 && letter !== 'u' && letter !== 'S') i += 1;
                    break;
                }
            }
        }
    }
    return false;
}

/**
 * `git config <args>` writes config whose key `key`, or section `section`, matches: sets it, renames a section to it,
 * or, with `removals`, unsets, removes or renames it away.
 */
function gitConfigWrites(args: string[], key: RegExp, section: RegExp, removals = true): boolean {
    const { subcommand, options, optionNames, operands } = parseGitConfig(args);
    // git config takes ONE action option; a later one replaces an earlier one and
    // `--no-<action>` clears it, leaving the positional form to decide.
    let mode: GitConfigMode | null = null;
    for (const [name] of options) {
        // An editor session can rewrite any key unseen.
        if (name === 'edit') return true;
        if (Object.prototype.hasOwnProperty.call(GIT_CONFIG_MODES, name)) mode = GIT_CONFIG_MODES[name];
        else if (name.startsWith('no-') && Object.prototype.hasOwnProperty.call(GIT_CONFIG_MODES, name.slice(3))) mode = null;
    }
    // A command substitution in an option's value may add options and names, so its words join the operands.
    const substituted = options.flatMap(([, value]) => (value !== undefined && COMMAND_SUBSTITUTION_RE.test(value) ? [substitutionWords(value)] : []));
    // A word the guard can't resolve in an option slot leaves the operands' positions unknown, so every operand is read
    // as if it might be the key.
    const shifted = substituted.length > 0 || gitConfigOptionUnknown({ optionNames, operands });
    // An option whose name the line doesn't show may be any of them, --unset or --add among them.
    const optionUnknown = substituted.length > 0 || optionNames.some(unresolvedWord);
    const candidates = [...operands, ...substituted.flat()];
    const matches = (s: string | undefined) => section.test(s ?? '');
    // Every form names the key first; what follows is a value or a value-pattern.
    const isKey = () => (shifted ? candidates.some((p) => key.test(p)) : key.test(operands[0] ?? ''));
    // A rename to the section adds its keys; removing it, or renaming it away, drops them.
    const renames = () => (shifted ? candidates.some(matches) : matches(operands[1]) || (removals && matches(operands[0])));
    const removes = () => removals && (shifted ? candidates.some(matches) : matches(operands[0]));
    switch (subcommand) {
        case 'edit': return true;
        case 'rename-section': return renames();
        case 'remove-section': return removes();
        case 'unset': return removals && isKey();
        case 'set': return (operands.length > 1 || optionUnknown) && isKey();
        case 'get':
        case 'list': return false;
    }
    if (mode === 'rename') return renames();
    if (mode === 'remove') return removes();
    if (!isKey()) return false;
    if (mode === 'unset') return removals;
    // Every write takes a value after the key: one name alone is read, unless an option the line doesn't show may change that.
    if (operands.length < 2 && !optionUnknown) return false;
    // `git config --get <key> <value-pattern>` is a read with a filter.
    return mode !== 'read';
}

/** A shell word the guard keeps unexpanded: a variable, a command substitution, a glob, a brace or a leading tilde. */
const unresolvedWord = (word: string): boolean => /[$`*?[{]/.test(word) || word.startsWith('~');

/**
 * A word the guard can't resolve to a literal stands where `git config` may read an option: an option written with an
 * expansion, or such a word before the first literal operand, which may expand to nothing or to an option. An option's
 * value is never such a word.
 */
function gitConfigOptionUnknown({ optionNames, operands }: Pick<ParsedOptions, 'optionNames' | 'operands'>): boolean {
    const firstLiteral = operands.findIndex((o) => !unresolvedWord(o));
    return optionNames.some(unresolvedWord) || operands.slice(0, firstLiteral < 0 ? undefined : firstLiteral).some(unresolvedWord);
}

/** Reason to refuse `cmd` because it skips or disables git hooks, or null. */
export function gitHookBypassReason(cmd: ResolvedCommand): string | null {
    if (cmd.name === 'export' && envDisablesHooks(cmd.args)) return GIT_HOOK_BYPASS_REASON;
    if (cmd.name !== 'git') return null;
    if (envDisablesHooks(cmd.env ?? [])) return GIT_HOOK_BYPASS_REASON;

    if (gitOptionsSetConfig(cmd.args, configKeyIs(GIT_HOOK_CONFIG_KEY_RE))) return GIT_HOOK_BYPASS_REASON;

    const sub = gitSubcommandIndex(cmd.args);
    const subcommand = cmd.args[sub];
    const rest = cmd.args.slice(sub + 1);
    // `commit` is parsed with its argument roles (`-m --no-verify` is a message).
    if (subcommand === 'commit') return gitCommitSkipsHooks(rest) ? GIT_HOOK_BYPASS_REASON : null;
    if (subcommand && GIT_NO_VERIFY_SUBCOMMANDS.has(subcommand) && rest.some((a) => GIT_NO_VERIFY_LONG_RE.test(a))) {
        return GIT_HOOK_BYPASS_REASON;
    }
    if (subcommand === 'config' && gitConfigWrites(rest, GIT_HOOK_CONFIG_KEY_RE, GIT_HOOK_CONFIG_SECTION_RE)) {
        return GIT_HOOK_BYPASS_REASON;
    }
    if (subcommand === 'clone' && gitCloneConfig(rest).some(configKeyIs(GIT_HOOK_CONFIG_KEY_RE))) return GIT_HOOK_BYPASS_REASON;
    return null;
}

// ── Hard block checks ────────────────────────────────────────────────────────

/** Returns block reason if the command is unconditionally blocked, null otherwise */
export function checkHardBlock(cmd: ResolvedCommand): string | null {
    // find -exec rm (and any other blocked command it runs) / find -delete
    // find -exec rm and xargs rm, and anything else they run that is blocked on its own
    for (const { via, inner } of execRuns(cmd)) {
        const reason = innerHardBlock(inner);
        if (reason === RUNS_RM) return `${via === 'xargs' ? 'xargs' : 'find -exec'} rm is not allowed. Use trash for file deletion.`;
        if (reason) return `${via} runs a blocked command. ${reason}`;
    }
    const client = clientProgramBlock(cmd);
    if (client) return client;
    const onecliTokens = onecliTokenReason(cmd);
    if (onecliTokens) return onecliTokens;
    if (cmd.name === 'find' && cmd.args.includes('-delete')) {
        return 'find -delete permanently deletes files. Use trash instead.';
    }

    // Shell -c / here-string wrappers — bypass vectors for all other checks
    if (SHELLS.has(cmd.name)) {
        if (shellScript(cmd.name, cmd.args) || cmd.hasInputRedirect) {
            return 'Shell inline execution (shell -c, here-strings) is not allowed. Run commands directly.';
        }
    }

    const hookBypass = gitHookBypassReason(cmd);
    if (hookBypass) return hookBypass;

    const applyPatch = applyPatchProtectionReason(cmd);
    if (applyPatch) return applyPatch;
    const shellWrite = shellWriteProtectionReason(cmd);
    if (shellWrite) return shellWrite;
    const gateSetting = gateSettingReason(cmd);
    if (gateSetting) return gateSetting;

    // Simple dangerous commands
    if (cmd.name === 'eval') return 'eval is not allowed. Run commands directly.';
    if (cmd.name === 'unlink') return 'unlink permanently deletes files. Use: trash <path>';
    if (cmd.name === 'shred') return 'shred permanently destroys file content. Use: trash <path>';
    if (cmd.name === 'truncate') return 'truncate destroys file content.';

    return null;
}

/**
 * Codex runs a shell `apply_patch` itself and reports it to hooks as a shell
 * command, so the file-protection check on its edit tool never sees it. A patch
 * the guard cannot read (from a file, a pipe, or a variable) is refused too.
 */
const APPLY_PATCH_COMMANDS = new Set(['apply_patch', 'applypatch']);

// `command -v`/`-V` only looks the name up; the wrapper stripping leaves it looking like a run.
const COMMAND_LOOKUP = /(?:^|[\s;&|(])command\s+(?:-[a-zA-Z]+\s+)*-[a-zA-Z]*[vV]\b/;

function movedDir(dir: string | undefined, target: string | undefined): string | undefined {
    if (target !== undefined) target = expandHome(target);
    if (target === undefined || (!dir && !target.startsWith('/'))) return undefined;
    return target.startsWith('/') ? target : `${dir}/${target}`;
}

/**
 * The shell's directory at offsets of the line, asked in increasing order; undefined once a cd can't be followed. A cd
 * before the offset moves it, unless it ran in a subshell or pipeline stage the offset is outside, or inside a `$(…)`.
 */
function directoryTracker(script: ScriptContext | undefined, start: string | undefined): (pos: number) => string | undefined {
    const cds = (script?.cds ?? []).filter(step => step.pos >= 0);
    const scopes: Array<{ end: number; dir: string | undefined }> = [];
    let dir = start;
    let next = 0;
    const leave = (at: number) => {
        while (scopes.length && scopes[scopes.length - 1].end <= at) dir = scopes.pop()!.dir;
    };
    return pos => {
        for (; next < cds.length && cds[next].pos < pos; next++) {
            const step = cds[next];
            leave(step.pos);
            if (step.scopeEnd !== undefined && scopes[scopes.length - 1]?.end !== step.scopeEnd) scopes.push({ end: step.scopeEnd, dir });
            dir = movedDir(dir, step.target);
        }
        leave(pos);
        return dir;
    };
}

/**
 * The directories something at `pos` may run in. Inside a `$(…)`, which has no offset on the line, that is the starting
 * directory or the one any cd inside a substitution moves to.
 */
function directoriesAt(script: ScriptContext | undefined, start: string | undefined, pos: number | undefined, at = directoryTracker(script, start)): Array<string | undefined> {
    if (pos !== undefined) return [at(pos)];
    const nested = (script?.cds ?? []).filter(step => step.pos < 0 && step.target !== undefined);
    return [start, ...nested.map(step => movedDir(start, step.target))];
}

/** The directories a command may run in: the shell's, after the cds before it. */
function commandDirs(cmd: Pick<ResolvedCommand, 'chdir' | 'pos' | 'script'>): Array<string | undefined> {
    return directoriesAt(cmd.script, cmd.chdir ?? cmd.script?.cwd, cmd.pos);
}

/** The refusal for the first of `paths` that is protected in any of `dirs`. */
function protectedIn(paths: string[], dirs: Array<string | undefined>): string | null {
    for (const dir of dirs) {
        const path = firstProtectedPath(paths, dir);
        if (path) return editRefusal(path, dir);
    }
    return null;
}

function applyPatchProtectionReason(cmd: ResolvedCommand): string | null {
    if (!APPLY_PATCH_COMMANDS.has(cmd.name)) return null;
    if (COMMAND_LOOKUP.test(cmd.raw)) return null;
    if (process.env.SKIP_FILE_PROTECTION === '1') return null;
    const unreadable = `${cmd.name} with a patch the file-protection guard cannot read is not allowed. Use the apply_patch tool, or give the patch as its only input in a quoted heredoc (<<'EOF').`;
    // The executable reads an argument before stdin, and a later redirect or a pipe replaces the heredoc, so the
    // patch is read only from one literal argument with no other input, or from one heredoc with no argument.
    const piped = cmd.pipedInput !== undefined || (cmd.pos !== undefined && (cmd.script?.pipedInto.has(cmd.pos) ?? false));
    const stdinTexts = cmd.stdinTexts ?? [];
    if ((cmd.stdinFiles?.length ?? 0) > 0 || piped) return unreadable;
    let patch: string;
    let expanded: boolean;
    if (cmd.args.length === 1 && stdinTexts.length === 0) {
        [patch] = cmd.args;
        // Only a word that is one single-quoted string is literal; any other quoting can expand.
        const words = argumentWords(cmd);
        expanded = /[$`]/.test(patch) && !(words.length === 1 && /^'[^']*'$/.test(words[0].word));
    } else if (cmd.args.length === 0 && stdinTexts.length === 1) {
        [patch] = stdinTexts;
        expanded = (cmd.stdinExpanded?.length ?? 0) > 0;
    } else {
        return unreadable;
    }
    const paths = filePathsFromPatch(patch);
    if (paths.length === 0 || (expanded && (cmd.args.length === 1 || paths.some(p => /[$`\\]/.test(p))))) return unreadable;
    return protectedIn(paths, commandDirs(cmd));
}

// ── File protection for shell writes ────────────────────────────────────────

const UNREADABLE_WRITES = "file-protection — the guard can't read which files this command line writes, so it is refused. Run it as simpler separate commands.";

// util-linux 2.39.3's su and procps-ng 4.0.4's watch options, from their --help. watch stops at its command.
const SU_OPTIONS: OptionTable = {
    short: { m: 'preserve-environment', p: 'preserve-environment', w: 'whitelist-environment', g: 'group', G: 'supp-group', l: 'login',
        c: 'command', f: 'fast', s: 'shell', P: 'pty', h: 'help', V: 'version' },
    long: {
        ...valued('whitelist-environment', 'group', 'supp-group', 'command', 'session-command', 'shell'),
        ...flags('preserve-environment', 'login', 'fast', 'pty', 'help', 'version'),
    },
};
const WATCH_OPTIONS: OptionTable = {
    short: { b: 'beep', c: 'color', C: 'no-color', d: 'differences', e: 'errexit', g: 'chgexit', q: 'equexit', n: 'interval', p: 'precise',
        r: 'no-rerun', t: 'no-title', w: 'no-wrap', x: 'exec', h: 'help', v: 'version' },
    long: {
        ...valued('equexit', 'interval'),
        ...attached('differences'),
        ...flags('beep', 'color', 'no-color', 'errexit', 'chgexit', 'precise', 'no-rerun', 'no-title', 'no-wrap', 'exec', 'help', 'version'),
    },
};
// GNU sed 4.9's and GNU coreutils 9.4's cp and mv options, from their --help.
const SED_OPTIONS: OptionTable = {
    short: { n: 'quiet', e: 'expression', f: 'file', i: 'in-place', l: 'line-length', E: 'regexp-extended', r: 'regexp-extended', s: 'separate', u: 'unbuffered', z: 'null-data' },
    long: {
        ...valued('expression', 'file', 'line-length'),
        ...attached('in-place'),
        ...flags('quiet', 'silent', 'debug', 'follow-symlinks', 'posix', 'regexp-extended', 'separate', 'sandbox', 'unbuffered', 'null-data',
            'help', 'version'),
    },
};
const CP_OPTIONS: OptionTable = {
    short: { a: 'archive', f: 'force', i: 'interactive', l: 'link', L: 'dereference', n: 'no-clobber', P: 'no-dereference', R: 'recursive',
        r: 'recursive', s: 'symbolic-link', S: 'suffix', t: 'target-directory', T: 'no-target-directory', v: 'verbose', x: 'one-file-system' },
    long: {
        ...valued('no-preserve', 'sparse', 'suffix', 'target-directory'),
        ...attached('backup', 'preserve', 'reflink', 'update', 'context'),
        ...flags('archive', 'attributes-only', 'copy-contents', 'debug', 'force', 'interactive', 'link', 'dereference', 'no-clobber',
            'no-dereference', 'parents', 'recursive', 'remove-destination', 'strip-trailing-slashes', 'symbolic-link',
            'no-target-directory', 'verbose', 'one-file-system', 'help', 'version'),
    },
};
const MV_OPTIONS: OptionTable = {
    short: { f: 'force', i: 'interactive', n: 'no-clobber', S: 'suffix', t: 'target-directory', T: 'no-target-directory', v: 'verbose', Z: 'context' },
    long: {
        ...valued('suffix', 'target-directory'),
        ...attached('backup', 'update'),
        ...flags('debug', 'force', 'interactive', 'no-clobber', 'no-copy', 'strip-trailing-slashes', 'no-target-directory', 'verbose',
            'context', 'help', 'version'),
    },
};

/** The files `sed` edits in place: its operands after the script, when -i or --in-place is given. */
function sedInPlaceFiles(args: string[]): string[] {
    const { options, operands } = parseOptions(args, SED_OPTIONS);
    if (!options.some(([o]) => o === 'in-place')) return [];
    const scriptGiven = options.some(([o]) => o === 'expression' || o === 'file');
    // BSD sed takes the backup suffix as the next word, so `-i ''` leaves an empty operand before the script.
    const rest = !scriptGiven && operands[0] === '' ? operands.slice(1) : operands;
    return scriptGiven ? rest : rest.slice(1);
}

/** Whether `path` names a directory, or might: relative with no known directory to place it in. */
function mayBeDirectory(path: string, dir: string | undefined): boolean {
    if (path.endsWith('/') || path === '.' || path === '..') return true;
    if (!path.startsWith('/') && dir === undefined) return true;
    try {
        return statSync(pathResolve(dir ?? '/', path)).isDirectory();
    } catch {
        return false;
    }
}

/** The files cp or mv writes, and the ones mv removes: a target directory gets each source's name. */
function copyMoveWrites(cmd: ResolvedCommand, dir: string | undefined): { dest: string[]; into: string[]; sources: string[] } {
    const { options, operands } = parseOptions(cmd.args, cmd.name === 'mv' ? MV_OPTIONS : CP_OPTIONS);
    const target = options.find(([o]) => o === 'target-directory')?.[1];
    const sources = target === undefined ? operands.slice(0, -1) : operands;
    const dest = target ?? operands[operands.length - 1];
    if (dest === undefined || !sources.length) return { dest: [], into: [], sources: [] };
    const intoDir = target !== undefined || sources.length > 1
        || (!options.some(([o]) => o === 'no-target-directory') && mayBeDirectory(dest, dir));
    return { dest: [dest], into: intoDir ? sources.map(s => join(dest, basename(s))) : [], sources };
}

const OPERAND_WRITERS = new Set(['tee', 'sponge', 'dd', 'sed', 'cp', 'mv', 'ln', 'install', 'rsync', 'rm', 'rmdir', 'trash', 'trash-put', 'unlink',
    'shred', 'truncate', 'chmod', 'chown', 'chgrp', 'git', 'find', 'tar', 'unzip', 'patch', 'perl', 'awk', 'gawk', 'less']);
const REMOVERS = new Set(['rm', 'rmdir', 'trash', 'trash-put', 'unlink', 'shred']);
// git subcommands that rewrite files in the work tree.
const GIT_TREE_WRITERS = new Set(['checkout', 'switch', 'restore', 'rm', 'clean', 'stash', 'reset', 'apply', 'am', 'merge', 'pull', 'rebase',
    'cherry-pick', 'revert', 'mv', 'checkout-index', 'read-tree']);
// Options that change neither what a pull or merge brings in nor how.
const UPDATE_QUIET = /^(?:-q|--quiet|-v|--verbose|--stat|-n|--no-stat|--no-edit|--ff-only)$/;

/**
 * Whether a pull or merge only lands the upstream that was reviewed: a pull naming no remote or refspec, or a
 * fast-forward merge of origin/main or the branch's upstream, with no git configuration given on the line, which can
 * point the remote or the branch elsewhere.
 */
function landsUpstream(cmd: ResolvedCommand, at: number, sub: string, rest: string[]): boolean {
    if (cmd.args.slice(0, at).some(a => a === '-c' || /^--(?:config-env|git-dir|work-tree)\b/.test(a)) || (cmd.env ?? []).some(e => /^(?:GIT_|HOME=|XDG_CONFIG_HOME=)/.test(e))
        || /(?:^|[\s;&|("'])(?:GIT_\w*|HOME|XDG_CONFIG_HOME)["']?=/.test(cmd.script?.command ?? cmd.raw)) return false;
    const named = rest.filter(a => !a.startsWith('-'));
    if (rest.some(a => a.startsWith('-') && !UPDATE_QUIET.test(a))) return false;
    if (sub === 'pull') return named.length === 0;
    return rest.includes('--ff-only') && named.length === 1 && /^(?:origin\/main|@\{u(?:pstream)?\})$/.test(named[0]);
}
const UPDATE_REFUSAL = 'file-protection — the live guard takes only the upstream that was reviewed. Run plain `git pull --ff-only` in it, with no remote or branch, no -c, --git-dir or --work-tree option, and no GIT_* or HOME setting on the line; for anything else, edit a worktree and open a PR.';
// find's options that act on what it finds.
const FIND_ACTIONS = /^-(?:delete|exec|execdir|ok|okdir|fprint0?|fprintf|fls)$/;

interface OperandWrite {
    path: string;
    /** The command removes the path, and so anything under it. */
    removes?: boolean;
    /** The command fills the directory with files the guard can't see: a recursive copy, a sync or an extraction. */
    fills?: boolean;
    /** Judged only for whether it reaches the checkout or a gate's settings, not by its own name. */
    reachOnly?: boolean;
    /** The path is linked to, and a write through the link reaches it. */
    linked?: 'symbolic' | 'hard';
}

/** The value of option `name` (`--name=v`, `--name v`, `-xv` or `-x v` for a short one) in `args`, each time it is given. */
function optionValues(args: string[], short: string | null, long: string | null): string[] {
    const out: string[] = [];
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === '--') break;
        if (long && a === `--${long}` && args[i + 1] !== undefined) out.push(args[++i]);
        else if (long && a.startsWith(`--${long}=`)) out.push(a.slice(long.length + 3));
        else if (short && a === `-${short}` && args[i + 1] !== undefined) out.push(args[++i]);
        else if (short && a.startsWith(`-${short}`) && !a.startsWith('--') && a.length > 2) out.push(a.slice(2));
    }
    return out;
}

/** The work tree a git command changes, and where its subcommand starts. */
function gitTree(cmd: ResolvedCommand): { tree: string; at: number } {
    let tree = '.';
    const set = (dir: string) => { tree = dir.startsWith('/') || tree === '.' ? dir : join(tree, dir); };
    for (const e of cmd.env ?? []) if (e.startsWith('GIT_WORK_TREE=')) set(e.slice('GIT_WORK_TREE='.length));
    let i = 0;
    for (; i < cmd.args.length && cmd.args[i].startsWith('-'); i += GIT_GLOBAL_VALUE_OPTS.has(cmd.args[i]) ? 2 : 1) {
        const a = cmd.args[i];
        if (a === '-C' && cmd.args[i + 1] !== undefined) set(cmd.args[i + 1]);
        else if (a.startsWith('--work-tree=')) set(a.slice('--work-tree='.length));
        else if (a === '--work-tree' && cmd.args[i + 1] !== undefined) { set(cmd.args[i + 1]); i++; }
        else if (a === '-c' && /^core\.worktree=/i.test(cmd.args[i + 1] ?? '')) set(cmd.args[i + 1].slice('core.worktree='.length));
    }
    return { tree, at: i };
}

/** The files a git command writes: its work tree or the paths it names there, and an --output file. */
function gitWrites(cmd: ResolvedCommand): OperandWrite[] {
    const { tree, at } = gitTree(cmd);
    const sub = cmd.args[at];
    const rest = cmd.args.slice(at + 1);
    const output = [...optionValues(rest, null, 'output'), ...(sub === 'format-patch' ? optionValues(rest, 'o', 'output-directory') : [])];
    const out = output.map(path => ({ path: path.startsWith('/') ? path : join(tree, path) }));
    if (!GIT_TREE_WRITERS.has(sub)) return out;
    if (sub === 'stash' && /^(?:list|show)$/.test(rest[0] ?? '')) return out;
    if (sub === 'reset' && !rest.some(a => /^--(?:hard|merge|keep)$/.test(a))) return out;
    if (sub === 'clean' && rest.some(a => a === '--dry-run' || /^-[a-z]*n/.test(a))) return out;
    if (sub === 'apply' && rest.some(a => /^--(?:check|stat|numstat|summary)$/.test(a))) return out;
    if (sub === 'read-tree' && !rest.includes('-u')) return out;
    if ((sub === 'pull' || sub === 'merge') && landsUpstream(cmd, at, sub, rest)) return out;
    // A pathspec limits what clean, checkout, restore and rm change; without one, and for the rest, they take the whole tree.
    const valued = /^(?:-e|--exclude|-s|--source|-b|-B|--orphan|-m|--message)$/;
    const named = sub === 'checkout' ? (rest.includes('--') ? rest.slice(rest.indexOf('--') + 1) : [])
        : ['clean', 'restore', 'rm'].includes(sub) ? operandsOf(rest.filter((_a, j) => !valued.test(rest[j - 1] ?? ''))) : [];
    const paths = named.length ? named.map(p => (p.startsWith('/') ? p : join(tree, p))) : [tree];
    return [...out, ...paths.map(path => ({ path, removes: sub === 'clean' || sub === 'rm' }))];
}

/** The script, or the files, perl or awk edits in place, or nothing when it doesn't. */
function inPlaceFiles(cmd: ResolvedCommand): string[] {
    const perl = cmd.name === 'perl';
    if (perl ? !cmd.args.some(a => /^-[a-zA-Z]*i/.test(a) && !a.startsWith('--')) : !optionValues(cmd.args, 'i', 'include').some(v => /^inplace\b/.test(v))) return [];
    const valued = perl ? /^-[eEIMmx]$/ : /^-[fvFie]$|^--(?:file|assign|field-separator|include|source)$/;
    const program = perl ? /^-[a-zA-Z]*[eE]/ : /^-[fe]|^--(?:file|source)/;
    const operands = cmd.args.filter((a, j) => !a.startsWith('-') && !valued.test(cmd.args[j - 1] ?? ''));
    return cmd.args.some(a => program.test(a)) ? operands : operands.slice(1);
}

/** The files a command writes, moves or deletes through its operands. */
function operandWrites(cmd: ResolvedCommand, dir: string | undefined): OperandWrite[] {
    const writes = (paths: string[], removes = false): OperandWrite[] => paths.filter(Boolean).map(path => ({ path, removes }));
    const operands = operandsOf(cmd.args);
    if (cmd.name === 'tee' || cmd.name === 'sponge' || cmd.name === 'truncate') return writes(operands);
    if (REMOVERS.has(cmd.name)) return writes(operands, true);
    if (cmd.name === 'chmod' || cmd.name === 'chown' || cmd.name === 'chgrp') {
        return writes(cmd.args.some(a => a.startsWith('--reference')) ? operands : operands.slice(1));
    }
    if (cmd.name === 'dd') return writes(cmd.args.filter(a => a.startsWith('of=')).map(a => a.slice(3)));
    if (cmd.name === 'sed') return writes(sedInPlaceFiles(cmd.args));
    if (cmd.name === 'perl' || cmd.name === 'awk' || cmd.name === 'gawk') return writes(inPlaceFiles(cmd));
    if (cmd.name === 'less') return writes([...optionValues(cmd.args, 'o', 'log-file'), ...optionValues(cmd.args, 'O', 'LOG-FILE')]);
    if (cmd.name === 'cp' || cmd.name === 'install') {
        const { dest, into } = copyMoveWrites({ ...cmd, name: 'cp' }, dir);
        const recursive = cmd.name === 'cp' && cmd.args.some(a => a === '--recursive' || a === '--archive' || (/^-[a-zA-Z]*[rRa]/.test(a) && !a.startsWith('--')));
        // -T copies into the destination itself, which then holds what the source held.
        const noTarget = cmd.args.some(a => a === '--no-target-directory' || (/^-[a-zA-Z]*T/.test(a) && !a.startsWith('--')));
        return [...dest.map(path => ({ path, fills: recursive && noTarget })), ...into.map(path => ({ path, fills: recursive }))];
    }
    if (cmd.name === 'ln') {
        // A link is a way to write its source later, so the source counts as written through it.
        const target = optionValues(cmd.args, 't', 'target-directory')[0];
        const sources = target === undefined && operands.length > 1 ? operands.slice(0, -1) : operands;
        const linked = cmd.args.some(a => a === '--symbolic' || /^-[a-zA-Z]*s/.test(a)) ? 'symbolic' : 'hard';
        const { dest, into } = copyMoveWrites({ ...cmd, name: 'cp' }, dir);
        return [...writes([...dest, ...into]), ...sources.map(path => ({ path, linked }) as OperandWrite)];
    }
    if (cmd.name === 'mv') {
        // A move into a directory adds to it; only what is moved away is removed.
        const { dest, into, sources } = copyMoveWrites(cmd, dir);
        return [...writes([...dest, ...into]), ...writes(sources, true)];
    }
    if (cmd.name === 'rsync') {
        const local = operands.filter(o => !/^[^/]*:/.test(o));
        const dest = operands[operands.length - 1];
        if (operands.length < 2 || !local.includes(dest)) return [];
        const removes = cmd.args.some(a => a.startsWith('--delete') || a === '--remove-source-files');
        // A source ending in / sends what it holds; otherwise the directory itself, under its own name.
        const into = operands.slice(0, -1).map(s => (/\/\.?$/.test(s) ? dest : join(dest, basename(s))));
        return [...writes([dest], removes), ...into.map(path => ({ path, fills: true, removes, reachOnly: true })), ...(cmd.args.includes('--remove-source-files') ? writes(local.slice(0, -1), true) : [])];
    }
    if (cmd.name === 'find') {
        // What -exec runs is judged as a command of its own.
        const files = cmd.args.filter((a, j) => /^-f(?:print0?|printf|ls)$/.test(cmd.args[j - 1] ?? ''));
        if (!cmd.args.includes('-delete')) return writes(files);
        const end = cmd.args.findIndex(a => /^[-(!]/.test(a));
        const starts = cmd.args.slice(0, end < 0 ? cmd.args.length : end);
        return [...writes(files), ...writes(starts.length ? starts : ['.'], true)];
    }
    if (cmd.name === 'tar') {
        const first = cmd.args[0] ?? '';
        const extract = cmd.args.some(a => a === '--extract' || a === '--get' || (/^-[a-zA-Z]*x/.test(a) && !a.startsWith('--'))) || (/^[a-zA-Z]+$/.test(first) && first.includes('x'));
        return extract ? [{ path: optionValues(cmd.args, 'C', 'directory').at(-1) ?? '.', fills: true }] : [];
    }
    if (cmd.name === 'unzip') {
        if (cmd.args.some(a => /^-[a-zA-Z]*[ltvZpcz]/.test(a))) return [];
        return [{ path: optionValues(cmd.args, 'd', null).at(-1) ?? '.', fills: true }];
    }
    if (cmd.name === 'patch') {
        if (cmd.args.some(a => a === '--dry-run')) return [];
        const into = optionValues(cmd.args, 'd', 'directory').at(-1) ?? '.';
        const valued = /^-[pdioDBFgrVxYzF]$|^--(?:strip|directory|input|output|reject-file|prefix|suffix)$/;
        const named = cmd.args.filter((a, j) => !a.startsWith('-') && !valued.test(cmd.args[j - 1] ?? '')).slice(0, 1);
        return writes([into, ...optionValues(cmd.args, 'o', 'output'), ...named.map(p => (p.startsWith('/') ? p : join(into, p)))]);
    }
    if (cmd.name === 'git') return gitWrites(cmd);
    return [];
}

// Commands that only read a file they are given, or print their words.
const FILE_READERS = new Set(['cat', 'head', 'tail', 'less', 'more', 'grep', 'egrep', 'fgrep', 'rg', 'jq', 'stat', 'ls', 'wc', 'diff', 'sha256sum', 'md5sum', 'cmp',
    'echo', 'printf', '[', '[[', 'test', 'readlink', 'realpath', 'basename', 'dirname', 'file']);
const GIT_READERS = new Set(['diff', 'log', 'show', 'blame']);
/** The gates' settings files this guard reads. */
const gateSettingPaths = () => [deploymentFilePath(LAB_SCOPE_FILE, LAB_SCOPE_FILE_ENV), deploymentFilePath(DEV_SCOPE_FILE, DEV_SCOPE_FILE_ENV),
    deploymentFilePath(MERGE_SCOPE_FILE, MERGE_SCOPE_FILE_ENV), deploymentFilePath(SEND_SCOPE_FILE, SEND_SCOPE_FILE_ENV),
    deploymentFilePath(RESPONSE_SECRETS_FILE, RESPONSE_SECRETS_FILE_ENV)].filter((p): p is string => p !== null);
// A glob, or a value the shell fills in that the guard could not.
const OPEN_WORD = /[*?[]|\$|`/;
const SHELL_FILLED = /\$\{[^}]*\}|\$\w+|\$\([^)]*\)|`[^`]*`/g;

/** A glob or shell word as a pattern for one path segment: anything the shell fills in may be anything. */
function segmentPattern(word: string): RegExp {
    const glob = word.replace(SHELL_FILLED, '*').replace(/['"\\]/g, '');
    const parts = glob.split(/(\[[^\]]*\]|\*|\?)/);
    return new RegExp(`^${parts.map(p => (p === '*' ? '.*' : p === '?' || /^\[.*\]$/.test(p) ? '.' : p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('')}$`);
}

/**
 * Whether the segments of a path that holds a glob or a value the line doesn't set can name `target`, a path inside it,
 * or, for a removal, a directory above it. Each such segment stands for one segment, as a glob does.
 */
function segmentsReach(pattern: string[], target: string[], removes: boolean): boolean {
    for (const [i, segment] of pattern.entries()) {
        if (i >= target.length) return true;
        if (!(OPEN_WORD.test(segment) ? segmentPattern(segment).test(target[i]) : segment === target[i])) return false;
    }
    return pattern.length === target.length || removes;
}

/**
 * Whether a path a command writes, moves or deletes from `dir` may reach the live guard or a gate's settings: by
 * removing a directory that holds one, or through a glob or a value the guard can't resolve to a safe place.
 */
function mayReachGuarded(write: OperandWrite, dir: string | undefined, locations: string[]): boolean {
    const path = expandHome(write.path);
    // Like protectedIn, a relative path with no known directory is left alone.
    if (dir === undefined && !path.startsWith('/')) return false;
    const full = path.startsWith('/') ? path : `${dir}/${path}`;
    if (!OPEN_WORD.test(full)) {
        const resolved = normalizeEditPath(full);
        const paths = [resolved, realTarget(resolved)];
        return locations.some(l => paths.some(p => (!!write.removes || !!write.fills) && (l.startsWith(`${p}/`) || (!!write.fills && l === p))));
    }
    if (GUARD_ROOTS.unread) return true;
    const segments = (s: string) => s.split('/').filter(Boolean);
    const pattern = segments(normalizeEditPath(full.replace(SHELL_FILLED, '*')));
    if (locations.some(l => segmentsReach(pattern, segments(l), !!write.removes || !!write.fills))) return true;
    // In a directory the guard can't name, a name written out or globbed that may be a gate's settings may be the real one.
    const name = path.slice(path.lastIndexOf('/') + 1);
    return !/[$`]/.test(name) && OPEN_WORD.test(path.slice(0, path.lastIndexOf('/') + 1)) && GATE_SETTING_FILES.some(f => segmentPattern(name).test(f));
}

/** Whether a link to `source` would let a later write through it reach a gate's settings, or the checkout for a hard link. */
function linkReachesGuarded(write: OperandWrite, dirs: Array<string | undefined>, settings: string[]): boolean {
    if (write.linked === 'hard' && protectedIn([write.path], dirs)) return true;
    return dirs.some(dir => {
        const path = expandHome(write.path);
        if (dir === undefined && !path.startsWith('/')) return false;
        const full = normalizeEditPath(path, dir);
        if (!OPEN_WORD.test(full)) return GATE_SETTING_FILES.includes(basename(realTarget(full))) || GATE_SETTING_FILES.includes(basename(full));
        return mayReachGuarded({ path: full }, dir, settings);
    });
}

/** The refusal for a command other than a plain read that names a gate's settings file; null when it doesn't. */
function gateSettingReason(cmd: ResolvedCommand): string | null {
    if (process.env.SKIP_FILE_PROTECTION === '1' || FILE_READERS.has(cmd.name)) return null;
    if (cmd.name === 'find' && !cmd.args.some(a => FIND_ACTIONS.test(a))) return null;
    if (cmd.name === 'git') {
        let i = 0;
        while (i < cmd.args.length && cmd.args[i].startsWith('-')) i += GIT_GLOBAL_VALUE_OPTS.has(cmd.args[i]) ? 2 : 1;
        if (GIT_READERS.has(cmd.args[i])) return null;
    }
    const words = argumentWords(cmd);
    for (const [i, arg] of cmd.args.entries()) {
        const values = words[i] ? expandWords([words[i]], cmd) : null;
        for (const word of values?.length ? [...values, arg] : [arg]) {
            // An assignment names a file for whatever reads the variable, not for this command.
            if (/\s/.test(word) || /^[A-Za-z_]\w*=/.test(word)) continue;
            const named = GATE_SETTING_FILES.find(f => word === f || word.endsWith(`/${f}`) || word.includes(`/${f}.`) || word.startsWith(`${f}.`));
            if (named) return `file-protection — '${word}' names ${named}, a gate's settings: a command may only read it (cat, grep, diff, git show …). Its owner changes it.`;
        }
    }
    return null;
}

/** The file-protection refusal for a command that writes a protected file through its operands, or null. */
function shellWriteProtectionReason(cmd: ResolvedCommand): string | null {
    if (process.env.SKIP_FILE_PROTECTION === '1' || !OPERAND_WRITERS.has(cmd.name)) return null;
    const dirs = commandDirs(cmd);
    const words = argumentWords(cmd);
    const args = cmd.args.map((a, i) => {
        const values = OPEN_WORD.test(a) && words[i] ? expandWords([words[i]], cmd) : null;
        return values?.length === 1 ? values[0] : a;
    });
    const all = operandWrites({ ...cmd, args }, dirs[0]);
    const links = all.filter(w => w.linked);
    const writes = all.filter(w => !w.linked);
    const refusal = protectedIn(writes.filter(w => !w.reachOnly).map(w => w.path), dirs);
    if (refusal) return cmd.name === 'git' && /live guard or its source/.test(refusal) && /^(?:pull|merge)$/.test(cmd.args[gitTree(cmd).at] ?? '') ? UPDATE_REFUSAL : refusal;
    const open = writes.filter(w => w.removes || w.fills || OPEN_WORD.test(w.path));
    const settings = open.length || links.length
        ? [...gateSettingPaths(), ...GUARD_ROOTS.roots.flatMap(root => GATE_SETTING_FILES.map(f => join(root, f)))] : [];
    const locations = [...GUARD_ROOTS.roots, ...settings];
    const reached = open.find(w => dirs.some(dir => mayReachGuarded(w, dir, locations)));
    if (reached) return `file-protection — ${cmd.name} may change '${reached.path}', which may hold or reach the live guard or a gate's settings. Name a path written out, away from them.`;
    const link = links.find(w => linkReachesGuarded(w, dirs, settings));
    return link ? `file-protection — ln links '${link.path}', a protected file or one that may be, so a later write through the link would change it. Its owner changes it.` : null;
}

const WRITING_REDIRECTS = new Set(['>', '>>', '>|', '&>', '&>>', '<>', '>&']);

/**
 * The script's own statements and compound commands, whose redirects (`{ …; } > f`, `done >> f`) apply to everything
 * inside them. walkCommandNodes yields only simple commands; this follows the same structural fields.
 */
function compoundNodes(node: unknown, out: any[] = []): any[] {
    if (Array.isArray(node)) {
        for (const item of node) compoundNodes(item, out);
        return out;
    }
    if (!node || typeof node !== 'object') return out;
    const value = node as Record<string, unknown>;
    if (value.type === 'Command') return out;
    out.push(value);
    for (const key of ['commands', 'command', 'body', 'clause', 'then', 'else']) compoundNodes(value[key], out);
    if (Array.isArray(value.items)) for (const item of value.items) compoundNodes((item as { body?: unknown })?.body, out);
    return out;
}

/**
 * Every file a redirect on the line may write, on any file descriptor: on a simple command anywhere bash runs one
 * (inside `$(…)`, backticks and process substitutions too), on a compound command, and on a command with no name,
 * whose redirects unbash leaves out of the tree (`> f`). `pos` is the redirect's offset in the line, absent inside a
 * substitution, where offsets are the substitution's own. `parsed` is the line's tree when the caller already has it.
 * Throws when the line, or a redirect in it, can't be read.
 */
export function lineRedirectWrites(command: string, parsed?: unknown): Array<{ target: string; pos?: number }> {
    const ast: any = parsed ?? parseShell(command);
    const commands = walkCommandNodes(ast);
    const scripts = new Set<object>([ast]);
    for (const node of commands) {
        const owner = SUBSTITUTION_OF.get(node);
        if (owner) scripts.add(owner);
    }
    const holders: Array<[any, object | undefined]> = [
        ...commands.map((node): [any, object | undefined] => [node, SUBSTITUTION_OF.get(node)]),
        ...[...scripts].flatMap(s => compoundNodes(s).map((node): [any, object | undefined] => [node, s === ast ? undefined : s])),
    ];
    const writes: Array<{ target: string; pos?: number }> = [];
    for (const [node, owner] of holders) {
        let redirects = Array.isArray(node.redirects) ? node.redirects : [];
        const nameless = node.type === 'Command' && !node.name && !node.prefix?.length && !node.suffix?.length && !redirects.length;
        if (nameless && typeof node.pos === 'number' && typeof node.end === 'number') {
            const text = owner ? SUBSTITUTION_TEXT.get(owner) : command;
            const span = text?.slice(node.pos, node.end).trim();
            if (span) {
                try {
                    redirects = walkCommandNodes(parseShell(`: ${span}`))[0]?.redirects ?? [];
                } catch {
                    throw new Error('a redirect on a command with no name that cannot be read');
                }
            }
        }
        for (const r of redirects) {
            if (!WRITING_REDIRECTS.has(r?.operator) || !r.target) continue;
            if (r.target.parts?.length === 1 && r.target.parts[0]?.type === 'ProcessSubstitution') continue;
            const target = wordValue(r.target);
            // `>&2` and `>&-` duplicate or close a descriptor; any other `>&` target is a file.
            if (r.operator === '>&' && /^(?:\d+|-)$/.test(target)) continue;
            const pos = owner === undefined && !nameless && typeof r.pos === 'number' ? r.pos : owner === undefined ? node.pos : undefined;
            writes.push({ target, ...(typeof pos === 'number' ? { pos } : {}) });
        }
    }
    return writes;
}

/**
 * The file-protection refusal for a line whose redirects write a protected file, or null. A line whose redirects can't
 * be read is refused, with the parse refusal when that is why.
 */
function redirectProtectionReason(command: string, commands: ResolvedCommand[], cwd: string): string | null {
    if (process.env.SKIP_FILE_PROTECTION === '1') return null;
    let writes: Array<{ target: string; pos?: number }>;
    try {
        writes = lineRedirectWrites(command, commands[0]?.script?.ast).filter(w => w.target && !DISCARD_TARGETS.has(w.target));
    } catch {
        return shellParseProblem(command) ?? UNREADABLE_WRITES;
    }
    const script = commands[0]?.script;
    const at = directoryTracker(script, cwd);
    // In source order, so a line of many cds and redirects costs their sum, not their product.
    const ordered = [...writes.filter(w => w.pos === undefined), ...writes.filter(w => w.pos !== undefined).sort((a, b) => a.pos! - b.pos!)];
    let locations: string[] | undefined;
    for (const write of ordered) {
        const dirs = directoriesAt(script, cwd, write.pos, at);
        // A value set earlier on the line is read as the operand writers read it.
        let target = write.target;
        if (script && write.pos !== undefined && /[$`]/.test(target)) {
            const read = evalWord(target, (script.view ??= viewShell(script.command)), write.pos);
            target = read.value;
        }
        const refusal = protectedIn([target], dirs);
        if (refusal) return refusal;
        if (!OPEN_WORD.test(target)) continue;
        locations ??= [...GUARD_ROOTS.roots, ...gateSettingPaths()];
        if (dirs.some(dir => mayReachGuarded({ path: target }, dir, locations!))) {
            return `file-protection — a redirect may write '${target}', which may reach the live guard or a gate's settings. Name a path written out, away from them.`;
        }
    }
    return null;
}

// ── Self-matching kills ──────────────────────────────────────────────────────

/** pgrep/pkill options that take a value, either as the next argument or attached to the short flag. */
const PGREP_VALUE_SHORT = new Set(['d', 'g', 'G', 'P', 's', 't', 'u', 'U', 'F', 'r', 'O', 'q']);
const PGREP_VALUE_LONG = new Set([
    '--delimiter', '--pgroup', '--group', '--parent', '--session', '--terminal', '--euid', '--uid',
    '--pidfile', '--signal', '--ns', '--nslist', '--cgroup', '--env', '--runstates', '--older', '--queue',
]);
/** pkill's `-9`, `-KILL`, `-SIGTERM`: a signal, not a cluster of short options. */
const PKILL_SIGNAL_ARG = /^-(?:\d+|SIG[A-Z0-9+-]+|[A-Z][A-Z0-9+-]+)$/;

interface PgrepArgs {
    /** `-f`/`--full`: match the whole command line, including the shell that runs this command. */
    full: boolean;
    ignoreCase: boolean;
    /** `-A`/`--ignore-ancestors` (procps-ng 4): the calling shell is excluded, so the pattern may match it. */
    ignoreAncestors: boolean;
    pattern: string | undefined;
}

function parsePgrepArgs(args: string[]): PgrepArgs {
    const parsed: PgrepArgs = { full: false, ignoreCase: false, ignoreAncestors: false, pattern: undefined };
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === '--') {
            parsed.pattern ??= args[i + 1];
            break;
        }
        if (a.startsWith('--')) {
            const name = a.split('=')[0];
            if (name === '--full') parsed.full = true;
            if (name === '--ignore-case') parsed.ignoreCase = true;
            if (name === '--ignore-ancestors') parsed.ignoreAncestors = true;
            if (PGREP_VALUE_LONG.has(name) && !a.includes('=')) i += 1;
            continue;
        }
        if (a.startsWith('-') && a.length > 1) {
            if (PKILL_SIGNAL_ARG.test(a)) continue;
            for (let j = 1; j < a.length; j++) {
                const flag = a[j];
                if (flag === 'f') parsed.full = true;
                if (flag === 'i') parsed.ignoreCase = true;
                if (flag === 'A') parsed.ignoreAncestors = true;
                if (PGREP_VALUE_SHORT.has(flag)) {
                    if (j === a.length - 1) i += 1;
                    break;
                }
            }
            continue;
        }
        parsed.pattern ??= a;
    }
    return parsed;
}

/**
 * Whether a `-f` pattern, as pgrep/pkill would compile it, matches `ownText`: the calling shell's command line, which
 * contains this command verbatim. An expression JavaScript cannot compile counts as matching, so the check fails closed.
 */
function isSelfMatchingFullPattern(cmd: ResolvedCommand, ownText: string): boolean {
    const { full, ignoreCase, ignoreAncestors, pattern } = parsePgrepArgs(cmd.args);
    if (!full || ignoreAncestors || pattern === undefined) return false;
    try {
        return new RegExp(pattern, ignoreCase ? 'i' : '').test(ownText);
    } catch {
        return true;
    }
}

const SELF_KILL_REASON =
    'matches the full command line of every process, including the shell running this command, so it can kill ' +
    "its own caller. Write the pattern so its own text cannot match it, e.g. a bracket class: pkill -f '[s]erver.js', " +
    'or add -A (--ignore-ancestors) where procps-ng supports it.';

/** The commands inside a `$(...)` or backtick argument, which the argument walker leaves as text. */
function substitutionCommands(arg: string): ResolvedCommand[] {
    const m = arg.match(/^\$\(([\s\S]*)\)$/) ?? arg.match(/^`([\s\S]*)`$/);
    return m ? extractCommands(m[1]) : [];
}

/** pkill -f, or kill fed by pgrep -f, whose pattern also matches the calling shell. */
export function selfMatchingKillReason(commands: ResolvedCommand[], ownText: string): string | null {
    for (const cmd of commands) {
        if (cmd.name === 'pkill' && isSelfMatchingFullPattern(cmd, ownText)) return `pkill -f ${SELF_KILL_REASON}`;
    }
    const fedToKill = commands
        .filter(c => c.name === 'kill')
        .flatMap(c => c.args.flatMap(substitutionCommands));
    const pipedToKill = commands.some(c => c.name === 'xargs' && c.args.includes('kill'))
        || (commands.some(c => c.name === 'kill') && /\|\s*while\s+(?:IFS=\S*\s+)?read\b/.test(ownText));
    if (pipedToKill) fedToKill.push(...commands);
    if (fedToKill.some(c => c.name === 'pgrep' && isSelfMatchingFullPattern(c, ownText))) {
        return `kill fed by pgrep -f ${SELF_KILL_REASON}`;
    }
    return null;
}

// ── Staging everything during a conflicted operation ─────────────────────────

const IN_PROGRESS_MARKERS: ReadonlyArray<[string, string]> = [
    ['MERGE_HEAD', 'merge'],
    ['CHERRY_PICK_HEAD', 'cherry-pick'],
    ['REVERT_HEAD', 'revert'],
    ['rebase-merge', 'rebase'],
    ['rebase-apply', 'rebase'],
];

/** The git dir for `start`: a `.git` directory, or the `gitdir:` a worktree's `.git` file points at. */
function gitDirFor(start: string): string | null {
    let dir = start;
    for (;;) {
        const dotGit = join(dir, '.git');
        try {
            const st = statSync(dotGit);
            if (st.isDirectory()) return dotGit;
            if (st.isFile()) {
                const m = readFileSync(dotGit, 'utf-8').match(/^gitdir:\s*(.+?)\s*$/m);
                if (m) return pathResolve(dir, m[1]);
            }
        } catch { /* no .git here */ }
        const parent = dirname(dir);
        if (parent === dir) return null;
        dir = parent;
    }
}

function operationInGitDir(gitDir: string): string | null {
    for (const [marker, operation] of IN_PROGRESS_MARKERS) {
        if (existsSync(join(gitDir, marker))) return operation;
    }
    return null;
}

export function inProgressGitOperation(dir: string): string | null {
    const gitDir = gitDirFor(dir);
    return gitDir ? operationInGitDir(gitDir) : null;
}

/**
 * The repository a git command acts on: `env -C`, cumulative global `-C`, `--git-dir` and `--work-tree` in either
 * spelling, and `GIT_DIR` / `GIT_WORK_TREE` assignments. Relative values resolve against the final `-C` directory.
 */
function gitRepoTarget(cmd: ResolvedCommand, cwd: string): { gitDir: string | null; workDir: string } {
    let base = cmd.chdir ? pathResolve(cwd || '/', cmd.chdir) : cwd;
    let gitDir: string | null = null;
    let workTree: string | null = null;
    for (const assignment of cmd.env ?? []) {
        const m = assignment.match(/^(GIT_DIR|GIT_WORK_TREE)=(.*)$/);
        if (m?.[1] === 'GIT_DIR') gitDir = m[2];
        if (m?.[1] === 'GIT_WORK_TREE') workTree = m[2];
    }
    const args = cmd.args;
    for (let i = 0; i < args.length && args[i].startsWith('-'); i++) {
        const eq = args[i].match(/^(--git-dir|--work-tree)=(.*)$/);
        const option = eq ? eq[1] : args[i];
        const value = eq ? eq[2] : args[i + 1];
        if (!eq && GIT_GLOBAL_VALUE_OPTS.has(option)) i += 1;
        if (value === undefined) continue;
        if (option === '-C') base = pathResolve(base || '/', value);
        else if (option === '--git-dir') gitDir = value;
        else if (option === '--work-tree') workTree = value;
    }
    const at = (p: string) => pathResolve(base || '/', p);
    return { gitDir: gitDir === null ? null : at(gitDir), workDir: workTree === null ? base : at(workTree) };
}

/** Whether a short-option cluster sets `flag` before reaching an option whose value is attached (`-m"msg"`). */
function clusterSets(arg: string, flag: string, valueFlags: string): boolean {
    if (!/^-[^-]/.test(arg)) return false;
    for (const c of arg.slice(1)) {
        if (c === flag) return true;
        if (valueFlags.includes(c)) return false;
    }
    return false;
}

const STAGE_EVERYTHING_PATHSPECS = new Set(['.', './', ':/', ':/.', '*']);

function stagesEverything(args: string[]): string | null {
    const i = gitSubcommandIndex(args);
    const sub = args[i];
    const rest = args.slice(i + 1);
    if (sub === 'add' || sub === 'stage') {
        const all = rest.find(a => a === '--all' || a === '--update' || STAGE_EVERYTHING_PATHSPECS.has(a)
            || clusterSets(a, 'A', '') || clusterSets(a, 'u', ''));
        return all ? `git ${sub} ${all}` : null;
    }
    if (sub === 'commit') {
        const all = rest.find(a => a === '--all' || clusterSets(a, 'a', 'mFCctSu'));
        return all ? `git commit ${all}` : null;
    }
    return null;
}

/** git add -A / commit -a while a merge, rebase, cherry-pick or revert is in progress stages conflict markers. */
export function stageAllDuringConflictReason(cmd: ResolvedCommand, cwd: string): string | null {
    if (cmd.name !== 'git') return null;
    const form = stagesEverything(cmd.args);
    if (!form) return null;
    const { gitDir, workDir } = gitRepoTarget(cmd, cwd);
    if (!gitDir && !workDir) return null;
    const operation = gitDir ? operationInGitDir(gitDir) : inProgressGitOperation(workDir);
    if (!operation) return null;
    return `${form} during an in-progress ${operation} stages conflicted files with their markers. ` +
        'Stage the resolved paths by name (git add <path>...), or abort the operation.';
}

// ── Gated checks ─────────────────────────────────────────────────────────────

/** True when `-<ch>` is given alone or inside a short-option cluster such as `-uf`, before any value-taking letter in `valueFlags`. */
function hasShortFlag(args: string[], ch: string, valueFlags = ''): boolean {
    return args.some(a => /^-[A-Za-z0-9]/.test(a) && clusterSets(a, ch, valueFlags));
}

// `git push` options that take a value, and the short letters among them.
const GIT_PUSH_VALUE_OPTS = new Set(['-o', '--push-option', '--repo', '--receive-pack', '--exec']);
const GIT_PUSH_SHORT_VALUE_FLAGS = 'o';

/** `git push` arguments with every option value removed, so a value is never read as a flag or refspec. Everything from `--` on is kept: those are operands. */
function pushArgsWithoutValues(args: string[]): string[] {
    const out: string[] = [];
    for (let i = 0; i < args.length; i++) {
        if (args[i] === '--') return [...out, ...args.slice(i)];
        if (GIT_PUSH_VALUE_OPTS.has(args[i])) { i++; continue; }
        out.push(args[i]);
    }
    return out;
}

// AWS CLI global options that take a value; they may come before the service.
const AWS_GLOBAL_VALUE_OPTS = new Set([
    '--profile', '--region', '--output', '--endpoint-url', '--query', '--ca-bundle',
    '--cli-read-timeout', '--cli-connect-timeout', '--color', '--cli-binary-format',
]);

/** `aws [global options] <service> <operation> …` → [service, operation, index of operation in args (-1 when absent)]. */
export function awsServiceAndOperation(args: string[]): [string, string, number] {
    const positional: string[] = [];
    let opIndex = -1;
    for (let i = 0; i < args.length && positional.length < 2; i++) {
        const a = args[i];
        if (!a.startsWith('-')) {
            positional.push(a);
            if (positional.length === 2) opIndex = i;
        } else if (AWS_GLOBAL_VALUE_OPTS.has(a)) i++;
    }
    return [positional[0] ?? '', positional[1] ?? '', opIndex];
}

// A psql backslash command runs to the end of its line. The statement before it may continue past it (`\set` between
// two SQL lines) or end at it (`\g`), so the SQL is also read with each one removed and with each one ending a statement.
const PSQL_BACKSLASH_TO_LINE_END = /\\[^\s\\][^\n]*/g;

/**
 * psql's \gexec runs each value its query returns as a statement, and \password runs ALTER ROLE … PASSWORD; neither
 * leaves SQL the guard can read.
 */
function psqlRoleMeta(input: string): { pattern: string; statement: string } | null {
    // Comments and string literals blanked, so a mention in either reads as nothing.
    const text = metaSkeleton(withoutCopyData(input));
    const password = /\\password\b[^\n]*/.exec(text);
    return password ? { pattern: 'ALTER ROLE', statement: `${password[0].trim()} sets a role's password` } : null;
}

// `COPY … FROM STDIN;` takes the lines after it, up to a line holding only `\.`, as data rather than SQL.
const PSQL_COPY_FROM_STDIN = /\bCOPY\b[^;]*?\bFROM\s+STDIN\b[^;]*;[^\n]*\n/gi;

/**
 * The input without the data of each COPY … FROM STDIN, keeping the statement. A COPY counts only where psql would run
 * it, outside a comment or literal, so a comment that mentions one hides nothing after it.
 */
function withoutCopyData(input: string): string {
    let out = '';
    let rest = input;
    PSQL_COPY_FROM_STDIN.lastIndex = 0;
    for (let m = PSQL_COPY_FROM_STDIN.exec(rest); m; m = PSQL_COPY_FROM_STDIN.exec(rest)) {
        const head = m.index + m[0].length;
        // The skeleton up to the candidate, blanking comments and literals with offsets kept: a COPY inside one is blanked.
        const skeleton = sqlSkeleton(rest.slice(0, head), false, true).skeleton;
        if (!/^COPY\b/i.test(skeleton.slice(m.index))) continue;
        const end = /^\\\.[ \t]*$/m.exec(rest.slice(head));
        if (!end) break;
        out += rest.slice(0, head);
        rest = rest.slice(head + end.index + end[0].length);
        PSQL_COPY_FROM_STDIN.lastIndex = 0;
    }
    return out + rest;
}

function psqlStatementTexts(input: string): string[] {
    const text = withoutCopyData(input);
    if (!text.includes('\\')) return [text];
    // `\\` ends a backslash command's arguments, and SQL may follow it on the same line.
    const separated = text.replace(/\\\\/g, '\n');
    return [text, separated.replace(PSQL_BACKSLASH_TO_LINE_END, ''), separated.replace(PSQL_BACKSLASH_TO_LINE_END, ';')];
}

/** Returns gate reason if the command requires approval, null otherwise */
const CF_DESTRUCTIVE_VERB = /^(?:[a-z]+-)*(?:delete|purge|destroy|remove|reset|revoke|roll|rollback|terminate|clear|rotate|invalidate|replace)(?:[-A-Z][-A-Za-z]*)?$/;

// Disk and memory devices: a write to one overwrites it. The standard streams and /dev/null are not among them.
const DISK_DEVICE = /\/dev\/(?:sd|hd|vd|xvd|nvme|mmcblk|md\d|dm-|loop|nbd|rbd|zd|disk\/|mapper\/|(?:mem|kmem|port|root)\b)/;
// Commands that only read a device's metadata.
const DEVICE_READERS = new Set(['lsblk', 'blkid', 'df', 'ls', 'stat', 'findmnt', 'file', 'smartctl', 'udevadm', 'readlink', 'realpath']);

/**
 * A reason to hold when the command line names a disk device anywhere, unless the whole line is one command that only
 * reads device metadata. A redirect on a group or subshell, an earlier `exec >`, a variable or a quoted path can each
 * aim a write at a device that no single command's arguments or redirects show, so the line is read as a whole, with
 * quotes and backslashes taken out.
 */
function diskDeviceWrite(cmd: ResolvedCommand): string | null {
    const line = (cmd.script?.command ?? '').replace(/["'\\]/g, '');
    if (!DISK_DEVICE.test(line)) return null;
    const quiet = line.replace(/[ \t][12]?>[ \t]*\/dev\/null\b/g, ' ').trim();
    const reader = quiet.split(/[ \t]+/)[0];
    if (!/[;&|<>`$(){}\n\r]/.test(quiet) && DEVICE_READERS.has(reader) && cmd.name === reader) return null;
    return 'This command line names a disk device, and a write to one overwrites it: whatever was on it can\'t be recovered.';
}

export function checkGatedCommand(cmd: ResolvedCommand): string | null {
    return gatedHold(cmd)?.reason ?? null;
}

/** checkGatedCommand's reason, with the code of an agent-fixable hold. */
const AGENT_FIXES: Record<AgentFixableCode, string> = { 'snow-template': SNOW_TEMPLATE_FIX, 'snow-template-include': SNOW_TEMPLATE_INCLUDE_FIX };

function gatedHold(cmd: ResolvedCommand): { reason: string; code?: AgentFixableCode } | null {
    const hold = gatedCommandReason(cmd);
    return hold === null || typeof hold !== 'string' ? hold : { reason: hold };
}

function gatedCommandReason(cmd: ResolvedCommand): string | { reason: string; code: AgentFixableCode } | null {
    const { name, args } = cmd;

    // SQL the shell fills into -c or -q is refused, whatever else the step would be held for.
    const unreadOption = name === 'psql' || name === 'snow' ? unreadSqlExpansion(cmd, false, true) : null;
    if (unreadOption) return unreadSqlReason(name === 'psql' ? 'PostgreSQL' : 'Snowflake', unreadOption);

    const device = diskDeviceWrite(cmd);
    if (device) return device;
    const interpreter = interpreterDbReason(cmd);
    if (interpreter) return interpreter;

    // ── Databases ────────────────────────────────────────────────────────

    // SQL CLIs: scan each arg for the realistic destructive paths an agent can
    // emit. Coverage and false-positive guards live in findDestructiveSqlStatement.
    const sqlDialect = SQL_CLIS[name] ?? (name === 'snow' && args[0] === 'sql' ? 'Snowflake' : null);
    if (sqlDialect) {
        const input = sqlInputFor(cmd);
        if (input.unreadable) return `${sqlDialect} SQL input (${input.unreadable}) can't be checked: too large, too many included files, more text than the guard traces, or not readable before the line runs.`;
        const program = clientProgramGate(cmd);
        if (program) return program;
        if (name === 'snow' && snowTemplating(cmd).some(t => t === 'JINJA' || t === 'ALL')) {
            return 'Snowflake SQL with Jinja templating can\'t be checked: snow renders it into new SQL before it runs.';
        }
        // STANDARD (`<% %>`) and LEGACY (`&{ }`) templating are on by default, and a value -D doesn't give comes from
        // --env, SnowSQL [variables] or project config the line doesn't show.
        if (name === 'snow' && input.texts.some(t => unfilledSnowTemplate(t, cmd))) {
            // A shell expansion such as `${#SQL}` reads as a Jinja comment, but the line is refused for it first.
            const unread = unreadSqlExpansion(cmd);
            if (unread) return unreadSqlReason(sqlDialect, unread);
            return { reason: SNOW_TEMPLATE_UNCHECKED, code: 'snow-template' };
        }
        if (name === 'snow' && input.templatedInclude) return { reason: SNOW_TEMPLATE_INCLUDE_FIX, code: 'snow-template-include' };
        if (name === 'snow' && input.texts.some(t => /!(?:source|load)\s+\w+:\/\//i.test(t))) {
            return 'Snowflake SQL that snow fetches from a URL (!source/!load) can\'t be checked before it runs.';
        }
        const egress = sqlEgressOf(cmd);
        if (egress?.definite) return egress.reason;
        for (const text of input.texts) {
            for (const statements of name === 'psql' ? psqlStatementTexts(text) : name === 'snow' ? [snowTempTablesAsSelect(text)] : [text]) {
                const snow = name === 'snow' ? snowLexed(statements) : null;
                const matched = snow?.exact ? findDestructiveSqlStatement(snow.text, 0, false, true)
                    : findDestructiveSqlStatement(statements) ?? (snow ? destructiveKeywordAnywhere(statements) : null);
                if (matched) {
                    return `Destructive ${sqlDialect} SQL detected (${matched.pattern}) — ${matched.statement}`;
                }
            }
        }
        if (name === 'psql' || name === 'snow') {
            const write = firstSqlWrite(cmd, input.texts);
            if (write) return `${sqlDialect} ${SQL_WRITE} (${write.pattern}) — ${write.statement}`;
            const unread = unreadSqlExpansion(cmd, false);
            if (unread) return unreadSqlReason(sqlDialect, unread);
        }
        // A role or privilege change that is not a write above: a psql meta-command, or a form only Postgres reads.
        for (const text of name === 'psql' ? input.texts : []) {
            const meta = psqlRoleMeta(text);
            if (meta) return `Destructive ${sqlDialect} SQL detected (${meta.pattern}) — ${meta.statement}`;
            for (const statements of psqlStatementTexts(text)) {
                const matched = findDestructiveSqlStatement(statements, 0, false, false, true);
                if (matched) return `Destructive ${sqlDialect} SQL detected (${matched.pattern}) — ${matched.statement}`;
            }
        }
        const unread = unreadSqlExpansion(cmd);
        if (unread) return unreadSqlReason(sqlDialect, unread);
    }

    // MongoDB
    if ((name === 'mongosh' || name === 'mongo') && args.some(a => DESTRUCTIVE_MONGO.test(a))) {
        return 'Destructive MongoDB command detected (drop/deleteMany/remove).';
    }

    // Redis
    if (name === 'redis-cli' && args.some(a => /^(?:FLUSHDB|FLUSHALL)$/i.test(a))) {
        return 'Destructive Redis command detected (FLUSHDB/FLUSHALL).';
    }

    if ((name === 'createuser' || name === 'dropuser') && !['--help', '-?', '--version', '-V'].includes(args[0])) {
        return `${name} ${name === 'createuser' ? 'creates' : 'drops'} a PostgreSQL role, which the whole cluster holds`;
    }
    // dropdb reads help and version only as its first argument; anywhere else they are options or the database.
    if (name === 'dropdb' && !['--help', '-?', '--version', '-V'].includes(args[0])) {
        return 'dropdb drops a whole PostgreSQL database';
    }
    if (name === 'pg_restore' && pgRestoreWrites(args)) {
        const opts = pgRestoreOptions(args) ?? [];
        if (opts.some(([o]) => o === '--clean') && opts.some(([o]) => o === '--create' || o === '-C')) {
            return 'pg_restore --clean --create drops and recreates the whole PostgreSQL database the archive names, which is not the -d one it connects to first; the archive chooses which database it replaces.';
        }
        if (opts.some(([o]) => o === '--create' || o === '-C')) {
            return `pg_restore --create creates the PostgreSQL database the archive names and restores into it; the -d database is only where it connects first: ${SQL_WRITE}.`;
        }
        return opts.some(([o]) => o === '--clean')
            ? 'pg_restore --clean drops each object it restores into a PostgreSQL database before recreating it.'
            : `pg_restore writes into a PostgreSQL database: ${SQL_WRITE}.`;
    }

    // ── Cloud providers ──────────────────────────────────────────────────

    if (name === 'aws') {
        const [service, operation] = awsServiceAndOperation(args);
        if (service === 's3' && ['rm', 'rb'].includes(operation)) {
            return 'Destructive AWS S3 command (rm/rb).';
        }
        if (/^(?:terminate|delete)/.test(operation || '')) {
            return 'Destructive AWS CLI command detected.';
        }
    }
    if (name === 'gcloud' && args.includes('delete')) {
        return 'Destructive gcloud command detected.';
    }
    if (name === 'gsutil' && ['rm', 'rb'].includes(args[0])) {
        return 'Destructive gsutil command (rm/rb).';
    }
    if (name === 'az' && args.includes('delete')) {
        return 'Destructive Azure CLI command detected.';
    }
    if (name === 'doctl' && args.some(a => a === 'delete' || a === 'destroy')) {
        return 'Destructive DigitalOcean CLI command detected.';
    }

    // ── Infrastructure as Code ───────────────────────────────────────────

    if (name === 'terraform') {
        const command = args.find(a => !a.startsWith('-'));
        if (command === 'destroy') return 'Destructive Terraform command (destroy).';
        if (command === 'apply' && args.some(a => /^--?auto-approve(?:=true)?$/.test(a))) {
            return 'Destructive Terraform command (apply -auto-approve).';
        }
    }
    if (name === 'pulumi' && args[0] === 'destroy') return 'Pulumi destroy detected.';
    if (name === 'cdk' && args[0] === 'destroy') return 'CDK destroy detected.';

    // ── Containers / orchestration ───────────────────────────────────────

    if (name === 'kubectl' && kubectlDeletes(args) !== null) {
        return 'Destructive kubectl command.';
    }
    if (name === 'docker') {
        if (['rm', 'rmi'].includes(args[0])) return 'Destructive Docker command.';
        if (args[0] === 'system' && args[1] === 'prune') return 'Destructive Docker command.';
        if (['volume', 'container', 'image'].includes(args[0]) && (args[1] === 'rm' || (args[0] === 'volume' && args[1] === 'prune'))) {
            return 'Destructive Docker command.';
        }
    }
    if (name === 'helm' && ['uninstall', 'delete'].includes(args[0])) {
        return 'Destructive Helm command.';
    }

    // ── Platform CLIs ────────────────────────────────────────────────────

    // Data-driven platform CLIs (shared verb-set lookup)
    const platformVerbs = name === 'render' ? undefined : PLATFORM_DESTRUCTIVE[name];
    if (platformVerbs && args.some(a => platformVerbs.has(a))) {
        return `Destructive ${name} CLI command.`;
    }
    if (name === 'render') {
        const egress = sqlEgressOf(cmd);
        if (egress?.definite) return egress.reason;
        const change = renderChangeReason(args);
        if (change) return change;
    }

    // Platform CLIs with custom logic
    if (name === 'heroku' && args.some(a => a === 'destroy' || a === 'pg:reset' || a.includes(':destroy'))) {
        return 'Destructive Heroku CLI command.';
    }
    if (name === 'vercel' && ['remove', 'rm'].includes(args[0])) {
        return 'Destructive Vercel CLI command.';
    }
    if (name === 'netlify' && args.some(a => a === 'sites:delete')) {
        return 'Destructive Netlify CLI command.';
    }
    if (name === 'supabase') {
        if (args.includes('delete')) return 'Destructive Supabase CLI command.';
        if (args[0] === 'db' && args[1] === 'reset') return 'Destructive Supabase CLI command.';
    }

    // ── Service CLIs ─────────────────────────────────────────────────────

    if (name === 'gh' && args[0] === 'repo' && args[1] === 'delete') {
        return 'Destructive GitHub CLI command (repo delete).';
    }
    if (name === 'wrangler' && args.includes('delete')) {
        return 'Destructive Cloudflare Wrangler command.';
    }
    // `cf <product> [group…] <operation>` is generated from the whole Cloudflare API, so the
    // destructive operations are matched by verb rather than listed. `cli` (search) and `schema`
    // only describe commands; their arguments name an operation without running it.
    if ((name === 'cf' || name === 'cloudflare') && !['cli', 'schema'].includes(args[0])
        && !args.includes('--dry-run') && !args.includes('--help') && !args.includes('-h')) {
        const operation = args.find(a => !a.startsWith('-') && CF_DESTRUCTIVE_VERB.test(a));
        if (operation) return `Destructive Cloudflare cf command (${operation}).`;
    }
    if (name === 'firebase' && args.some(a => ['projects:delete', 'firestore:delete', 'hosting:disable'].includes(a))) {
        return 'Destructive Firebase CLI command.';
    }

    // ── Git (remote history mutation) ────────────────────────────────────
    // (fleet-hardening P2) Raw `git push --force` was the one unclassified
    // history-mutation path: the MCP git_push tool is lease-protected, but a
    // Bash force push was invisible to the matrix, and server-side branch
    // protection is unavailable on free-plan private repos — this gate is the
    // enforcement point. `--force-with-lease`/`--force-if-includes` stay
    // allowed: they refuse to clobber unseen remote work and are the
    // sanctioned recovery path the git_push tool itself uses.
    if (name === 'git') {
        // Skip git's global options so `git -C /x push -f` classifies like `git push -f`.
        const i = gitSubcommandIndex(args);
        if (args[i] === 'push' && !gitOnlyPrints(args)) {
            const pushArgs = pushArgsWithoutValues(args.slice(i + 1));
            const end = pushArgs.indexOf('--');
            const options = end === -1 ? pushArgs : pushArgs.slice(0, end);
            if (options.includes('--force') || hasShortFlag(options, 'f', GIT_PUSH_SHORT_VALUE_FLAGS)) {
                return 'git push --force rewrites remote history. Use --force-with-lease (refuses to clobber unseen work) or get approval.';
            }
            if (options.includes('--mirror')) {
                return 'git push --mirror force-updates every remote ref.';
            }
            if (options.includes('--prune')) {
                return 'git push --prune deletes every remote ref, in the refspecs pushed, that has no local counterpart.';
            }
            // `+refspec` is per-ref force; `:refspec` deletes the remote ref.
            if (options.includes('--delete') || hasShortFlag(options, 'd', GIT_PUSH_SHORT_VALUE_FLAGS) ||
                pushArgs.some(a => (a.startsWith(':') || a.startsWith('+')) && a.length > 1)) {
                return 'git push deleting or force-updating a remote ref (+/: refspec, --delete).';
            }
        }
    }
    // git's own `git-clean` program, run by path from its exec dir, is the same command as `git clean`.
    const cleanArgs = name === 'git' && args[gitSubcommandIndex(args)] === 'clean' ? args.slice(gitSubcommandIndex(args) + 1)
        : name === 'git-clean' ? args
        : null;
    if (cleanArgs) {
        // Gated unless it is a dry run, -f or not: `clean.requireForce=false` lets it delete without -f.
        const clean = parseGitClean(cleanArgs);
        // The exemption holds only for words the shell passes as written: a variable, glob or brace can expand to
        // `--no-dry-run` (an untracked file of that name matches `*`).
        const end = cleanArgs.indexOf('--');
        const literal = cleanArgs.slice(0, end < 0 ? undefined : end).every(a => /^[\w@%+=:,./ -]*$/.test(a));
        const onlyPrints = name === 'git' && gitOnlyPrints(args);
        if (!onlyPrints && ((!clean.dryRun && !clean.help) || !literal)) {
            return 'git clean permanently deletes untracked files (with -x, ignored ones such as .env too). They skip the trash and cannot be recovered.';
        }
    }

    // trash-cli's trash-rm and trash-empty delete from the trash for good: the step past the recoverable `trash` that the
    // rm redirect sends deletions to. trash-rm parses no options (`trash-rm x --help` still deletes x), so it has no
    // exemption. trash-empty passes only when every word is a help, version or dry-run flag or a day count: older
    // releases act on other options before honouring --help (`--trash-dir X --help` empties X).
    if (name === 'trash-rm' || name === 'trash-empty') {
        const readOnlyFlag = (a: string) => a === '-h' || a === '--help' || a === '--version' || a === '--dry-run';
        const readOnly = name === 'trash-empty'
            && args.some(readOnlyFlag)
            && args.every(a => readOnlyFlag(a) || /^\d+$/.test(a));
        if (!readOnly) {
            return name === 'trash-rm'
                ? 'trash-rm permanently deletes the trashed items it matches. They cannot be restored.'
                : 'trash-empty permanently deletes everything in the trash. It cannot be restored.';
        }
    }

    // ── dbt ──────────────────────────────────────────────────────────────

    const dbt = dbtCommandOf(cmd);
    const dbtCommand = dbt ? dbtSubcommand(dbt.args) : undefined;
    if (dbt && ['run', 'build'].includes(dbtCommand ?? '') && dbt.args.some(a => a === '--full-refresh' || a === '-f')) {
        return 'dbt --full-refresh drops and recreates tables.';
    }
    if (dbt && dbtCommand === 'run-operation') {
        const reason = dbtMacroReason(dbt);
        if (reason) return reason;
    }
    if (dbt && dbtCommand === 'test' && dbtStoresFailures(dbt) && !dbt.args.some(a => a === '--help' || a === '-h')) {
        return `dbt test ${DBT_WRITE}.`;
    }
    if (name === 'snow' && !args.some(a => a === '--help' || a === '-h')) {
        // An option before the command that the CLI reference doesn't list hides which command runs.
        if (args[0]?.startsWith('-') && !/^(?:--version|--info|--install-completion|--show-completion)$/.test(args[0])
            && args.some(a => /^(?:sql|stage|git|object)$/.test(a))) {
            return `snow takes an option before its command that the guard doesn't read, so what it runs can't be checked: ${SQL_WRITE}.`;
        }
        const snowStep = snowCommandReason(args);
        if (snowStep) return snowStep;
    }
    // A run-operation whose macros are all read, and found to write nothing the checks above card, runs as on main; only
    // a macro the guard can't read keeps the card.
    if (dbt && dbtCommand && DBT_WRITE_SUBCOMMANDS.has(dbtCommand) && !dbt.args.some(a => a === '--help' || a === '-h')
        && !(dbtCommand === 'run-operation' && dbtMacrosRead(dbt))) {
        return `dbt ${dbtCommand} ${DBT_WRITE}.`;
    }

    // ── dd (disk overwrite) ──────────────────────────────────────────────

    if (name === 'dd' && args.some(a => a.startsWith('if=')) && !ddWritesOnlyHere(cmd)) {
        return 'dd with input file — potential disk overwrite.';
    }

    const override = operatorOverrideFlag(cmd);
    if (override === OVERRIDE_UNCHECKED) {
        return 'This command line names a safety-override flag and has more variable expansions than the guard traces, so it can\'t tell whether the command passes the flag.';
    }
    if (override) {
        return `${OPERATOR_OVERRIDE_LEAD} (${override}): the tool put that check there to stop a run like this, and only a person may decide to go past it.`;
    }

    if (EXPORTERS.has(name) && exportsRiskyConfig(cmd)) return GIT_RISKY_CONFIG;
    if (gitSetsRiskyConfig(cmd) || runsGitConfigUnseen(cmd)) return GIT_RISKY_CONFIG;
    if (name === 'git') {
        if (gitMovesExecPath(cmd)) {
            return GIT_EXEC_PATH_MOVED;
        }
        const alias = gitAlias(cmd);
        if (alias) {
            return `git ${alias} ${GIT_NOT_OWN_COMMAND} or a git-${alias} program, either of which can stand for any command (push --force, clean -fdx). Write out the command it stands for.`;
        }
    }

    return null;
}

// ── Operator override of a safety check ──────────────────────────────────────
// A flag a tool offers so a person can override its own safety check. It is read
// on every command, not a list of tools: the flag means the same on any script.
export const OPERATOR_OVERRIDE_FLAGS = ['--accept-drop', '--allow-drop', '--skip-guard', '--skip-guards', '--no-verify', '--force-publish'];
const OPERATOR_OVERRIDE_LEAD = 'This command overrides a safety check the tool itself applies';
// Their words are patterns to find, so searching for one of these flags is not passing it.
const TEXT_SEARCHERS = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack']);
const GIT_COMMIT_VALUE_CLUSTER = /^-[A-Za-z]*[mFCct]$/;

/** The override flag `cmd` passes, as a whole word or as `--flag=value`; a git commit message is not passing one. */
const OVERRIDE_UNCHECKED = Symbol('override unchecked');

/**
 * Past the expansion budget a variable can't be read, so the command can't be shown free of a flag: it holds when the
 * line names one anywhere, quotes and backslashes taken out.
 */
function overrideFlagNamedOnLine(cmd: ResolvedCommand): boolean {
    const line = (cmd.script?.command ?? cmd.raw).replace(/["'\\]/g, '');
    return OPERATOR_OVERRIDE_FLAGS.some(f => line.includes(f));
}

function operatorOverrideFlag(cmd: ResolvedCommand): string | typeof OVERRIDE_UNCHECKED | null {
    if (TEXT_SEARCHERS.has(cmd.name)) return null;
    const words = argumentWords(cmd, true);
    const commit = cmd.name === 'git' && cmd.args[gitSubcommandIndex(cmd.args)] === 'commit' ? gitSubcommandIndex(cmd.args) : -1;
    for (let i = 0; i < cmd.args.length; i++) {
        const before = cmd.args[i - 1];
        if (commit >= 0 && i > commit + 1 && (GIT_COMMIT_VALUE_LONG.has(before) || GIT_COMMIT_VALUE_CLUSTER.test(before))) continue;
        const expansion = words[i] ? expandWords([words[i]], cmd) : [];
        if (expansion === null && overrideFlagNamedOnLine(cmd)) return OVERRIDE_UNCHECKED;
        const expanded = expansion?.[0];
        // Only a word that is one quoted span keeps its value whole. Any other value is split by IFS, which a script can
        // set to any character, so it passes a flag wherever one stands between non-word characters. That can hold on
        // a flag the command does not pass, but never passes one unseen.
        const quoted = words[i] && /^(?:"(?:[^"\\]|\\[\s\S])*"|'[^']*')$/.test(words[i].word);
        const whole = expanded !== undefined && quoted ? [cmd.args[i], expanded] : [cmd.args[i]];
        const flag = OPERATOR_OVERRIDE_FLAGS.find(f => whole.some(t => t === f || t.startsWith(`${f}=`))
            || (expanded !== undefined && !quoted && new RegExp(`(?:^|[^\\w-])${f}(?:$|[^\\w-])`).test(expanded)));
        if (flag) return flag;
    }
    return null;
}

function overrideStep(cmd: ResolvedCommand, flag: string): StepCard {
    const verbs = cmd.args.filter(a => /^[a-z][\w:-]*$/i.test(a)).slice(0, 2);
    const run = [cmd.name, ...verbs].join(' ');
    return {
        label: `Run ${run} with ${flag}`,
        lines: [`If you approve: it runs with ${code(flag)}, so the tool skips a safety check it applies on its own.`],
        plain: {
            what: `Runs ${code(run)} with ${code(flag)}, which overrides a safety check the tool itself applies`,
            loss: 'the check is there to stop a run like this one, so find out what it would have refused before approving',
        },
    };
}

// The redirects a stdout-only dd may carry: stdout or stderr, written or appended, to /dev/null or a plain relative file.
const DD_LOCAL_REDIRECTS = /^(?:\s+[12]?>>?\s*(?:\/dev\/null|(?!\.\.(?:\/|\s|$))[\w.,+-][\w.,+-]*(?:\/(?!\.\.(?:\/|\s|$))[\w.,+-]+)*))*\s*$/;

/**
 * True when a dd names no `of=` and is the whole command line, followed by nothing but redirects of its own stdout or
 * stderr to /dev/null or a plain relative file. A pipe, a group, a subshell, a function, an earlier `exec >` or a
 * descriptor copy (`1>&2`) can each send its output somewhere the command's own redirects don't show.
 */
function ddWritesOnlyHere(cmd: ResolvedCommand): boolean {
    const { args, script } = cmd;
    if (!script || cmd.chdir) return false;
    if (args.some(a => a.startsWith('of=') || !/^[\w=.,/+:-]+$/.test(a))) return false;
    const line = script.command.trim();
    return line.startsWith(cmd.raw) && DD_LOCAL_REDIRECTS.test(line.slice(cmd.raw.length));
}

// ── Approval description ─────────────────────────────────────────────────────
// The gate verdict above decides; this section only explains it to the human
// who has to approve. It never changes what is gated. The text is plain so it
// reads the same in whatever approval surface the harness uses.

export interface GateCard {
    label: string;
    summary: string;
}

interface StepCard {
    label: string;
    lines: string[];
    dir?: string;
    /** `inDir`: the step acts on files in the directory it runs in, so the plain sentence names it before `note`. */
    plain: PlainEffect & { inDir?: boolean; note?: string };
}

const STATEMENT_MAX_CHARS = 4000;

/**
 * True when Snowflake's connector splits `sql` into the statements the guard's scanner sees. The connector treats `//`
 * as a comment (except in a word holding `://`), `\\` as an escape in quotes, a line starting with `!` as a client
 * command that ends the statement before it, and `;>` as an async statement end; neither it nor Snowflake treats
 * `$tag$` or a backtick as a quote. Snowflake runs each side of a `->>` as a statement. A lone carriage return ends a line when snow reads a file but not in the scanner,
 * and the connector strips U+0085 and U+001C–U+001F as whitespace the scanner keeps.
 * Text holding any of them can hide a statement from the scanner.
 */
function splitsLikeSnow(sql: string): boolean {
    return !/[$`\\\u0085\x1c-\x1f]|\r(?!\n)|\/\/|\/\*|;\s*>|->>|(?=!)(?<=^\s*)!/m.test(sql);
}

// Only spaces and tabs may sit between the words. A comment, literal or line end between them could put part of the
// phrase in code and part outside it.
const SNOWFLAKE_TEMP_TABLE_REPLACE = /\bCREATE[ \t]+OR[ \t]+REPLACE[ \t]+TEMP(?:ORARY)?[ \t]+TABLE\b/gi;

/**
 * `sql` with each replace of a temporary table read as a SELECT of the same length. A Snowflake temporary table shadows
 * a permanent or transient table of the same name for the session and leaves it intact, so replacing one drops only an
 * earlier temporary table. Every other statement is checked exactly as it would be beside a SELECT; other dialects'
 * docs don't say which table a temporary replace drops, so this applies to snow alone.
 */
function snowTempTablesAsSelect(sql: string): string {
    // snow ends a line that starts with ! at its newline, ; or not.
    return sql.replace(SNOWFLAKE_TEMP_TABLE_REPLACE, m => 'SELECT'.padEnd(m.length)).replace(/^([ \t]*!.*)\n/gm, (_m, line: string) => `${line};\n`);
}

const UNANCHORED_DESTRUCTIVE_SQL = [
    ...DESTRUCTIVE_SQL_PATTERNS.map(p => ({ rx: new RegExp(p.rx.source.replace(/^\^/, '\\b'), 'i'), label: p.label })),
    { rx: /\bUPDATE\b[\s\S]*\bSET\b/i, label: 'UPDATE' },
];

/**
 * For text the scanner can't split: the full scan of `sql` as Snowflake lexes it, then a destructive keyword anywhere,
 * inside literals and comments too, and with every comment also read as the whitespace it may stand for between two
 * keywords.
 */
function destructiveKeywordAnywhere(sql: string): DestructiveMatch | null {
    // snow reads a file with universal newlines, where a lone carriage return ends a line; text given inline keeps it.
    const fromFile = sql.replace(/\r(?!\n)/g, '\n');
    return keywordAnywhereIn(sql) ?? (fromFile !== sql ? keywordAnywhereIn(fromFile) : null);
}

function keywordAnywhereIn(sql: string): DestructiveMatch | null {
    const lexed = snowLexed(sql).text;
    const scanned = findDestructiveSqlStatement(lexed);
    if (scanned) return scanned;
    const collapsed = sql.replace(/\/\*[\s\S]*?(?:\*\/|$)|(?:--|\/\/)[^\n]*/g, ' ');
    for (const text of [sql, collapsed, lexed]) {
        for (const { rx, label } of UNANCHORED_DESTRUCTIVE_SQL) {
            const m = rx.exec(text);
            if (m) return { pattern: label, statement: oneLine(text.slice(m.index, m.index + 200)) };
        }
    }
    return null;
}

/**
 * `sql` as Snowflake reads it, in text the scanner reads the same way: each comment (`--`, `//`, `/* *\/`) outside a
 * literal as one space (`spliced`: as nothing, as the connector drops it when it splits statements), a backslash-escaped
 * quote in a `'` literal written doubled, `$$` kept as a quote, and a `$` opening a `$tag$` or a backtick as a space, since
 * Snowflake quotes with neither. Literals are kept, so a comment opener inside one (`'--'`) does not swallow the code
 * after it. `verbatim` keeps every character but the dropped comments as written: a backtick, a `$tag$`, a literal,
 * and a `//` after a `:`, which snow keeps.
 *
 * `exact` is false where this reading may not be Snowflake's, or snow may split the text into other statements than the
 * scanner does: a `$` inside a name, a literal, identifier or comment left open, a `/*` inside a block comment, `//` after a `:` (snow keeps a
 * `://` in a word), a backslash in an identifier or outside a literal, or text snow reads before splitting (a lone
 * carriage return, U+0085 or U+001C–U+001F, `;>`, a line starting with `!`).
 */
function snowLexed(sql: string, spliced = false, verbatim = false): { text: string; exact: boolean } {
    let exact = !/[\u0085\x1c-\x1f]|\r(?!\n)|;\s*>|(?=!)(?<=^\s*)!/m.test(sql);
    let out = '';
    let i = 0;
    while (i < sql.length) {
        const c = sql[i];
        const c2 = sql.slice(i, i + 2);
        let end: number;
        if (c2 === '//' && sql[i - 1] === ':') {
            // The connector reads a `//` after `:` (a URL) as text and goes on reading the line, comments included.
            exact = false;
            out += c2;
            i += 2;
            continue;
        }
        if (c2 === '--' || c2 === '//') {
            const nl = sql.indexOf('\n', i);
            const to = nl < 0 ? sql.length : nl;
            out += spliced ? '' : ' ';
            i = to;
            continue;
        }
        if (c2 === '/*') {
            const close = sql.indexOf('*/', i + 2);
            if (close < 0 || sql.slice(i + 2, close).includes('/*')) exact = false;
            i = close < 0 ? sql.length : close + 2;
            // Dropped, a comment between two words joins them, where the scanner, which reads it as a space, does not.
            if (spliced && /\S/.test(out.slice(-1)) && /\S/.test(sql[i] ?? '')) exact = false;
            out += spliced ? '' : ' ';
            continue;
        }
        // Snowflake allows `$` inside an unquoted name (`a$$b`, `old$where$flag`), where neither quotes.
        if (c === '$' && /[\w$]/.test(sql[i - 1] ?? '')) exact = false;
        if (c2 === '$$') {
            const close = sql.indexOf('$$', i + 2);
            if (close < 0) exact = false;
            end = close < 0 ? sql.length : close + 2;
        } else if (c === "'" || c === '"') {
            // A backslash-escaped quote is written doubled, so the scanner that reads this output pairs quotes the same way.
            let literal = c;
            end = i + 1;
            while (end < sql.length && sql[end] !== c) {
                if (c === "'" && sql[end] === '\\' && end + 1 < sql.length) {
                    literal += sql[end + 1] === "'" ? "''" : sql.slice(end, end + 2);
                    end += 2;
                } else {
                    if (sql[end] === '\\') exact = false;
                    literal += sql[end++];
                }
            }
            if (end >= sql.length) exact = false;
            out += verbatim ? sql.slice(i, end + 1) : literal + (end < sql.length ? c : '');
            i = Math.min(end + 1, sql.length);
            continue;
        } else if (c === '`' || (c === '$' && DOLLAR_TAG.test(sql.slice(i)))) {
            out += verbatim ? c : ' ';
            i++;
            continue;
        } else {
            if (c === '\\') exact = false;
            end = i + 1;
        }
        out += sql.slice(i, end);
        i = end;
    }
    return { text: out, exact };
}

/** A destructive statement as the description reads it. `statement` is what the gate saw, for decisions keyed on it. */
interface FoundStatement extends DestructiveMatch {
    /** The statement from its verb on, past leading whitespace, comments and block words such as BEGIN. */
    text: string;
    /** `text` with literals and comments blanked, offsets matching. */
    skeleton: string;
    /** False when a literal or comment in it never closes, or it comes from a guessed reading of the input. */
    parsed: boolean;
}

/** Where a statement's verb starts in its skeleton segment, past whitespace and block words such as BEGIN or IF … THEN. */
function statementStart(segment: string): number {
    const skip = (at: number) => at + segment.slice(at).length - segment.slice(at).trimStart().length;
    let at = skip(0);
    for (let i = 0; i < BLOCK_LEAD_MAX_STRIPS; i++) {
        const m = BLOCK_LEAD.exec(segment.slice(at));
        if (!m?.[0]) break;
        at = skip(at + m[0].length);
    }
    return at;
}

function sqlStatements(
    sql: string,
    outerParsed = true,
    { skeleton, openAt } = sqlSkeleton(sql),
): Array<{ segment: string; original: string; text: string; skeleton: string; parsed: boolean }> {
    const out = [];
    let offset = 0;
    for (const segment of skeleton.split(';')) {
        const end = offset + segment.length;
        const start = offset + statementStart(segment);
        out.push({
            segment,
            original: sql.slice(offset, end).trim(),
            text: sql.slice(start, end).trimEnd(),
            skeleton: skeleton.slice(start, end).trimEnd(),
            parsed: outerParsed && (openAt < 0 || end <= openAt),
        });
        offset = end + 1;
    }
    return out;
}

function destructiveStatements(sql: string, depth = 0, outerParsed = true, plpgsql = false, postgres = false): FoundStatement[] {
    if (!SQL_PREFILTER.test(sql)) return [];
    if (depth > SQL_RECURSION_LIMIT) {
        const text = sql.trim();
        return [{ pattern: UNREADABLE_EXECUTE_IMMEDIATE, statement: text, text, skeleton: stripSqlLiteralsAndComments(text), parsed: false }];
    }
    const found: FoundStatement[] = [];
    const lexed = sqlSkeleton(sql, false, postgres);
    for (const { segment, original, text, skeleton, parsed } of sqlStatements(sql, outerParsed, lexed)) {
        for (const { body, isCTE } of decomposeSqlSegment(segment)) {
            const match = checkSqlBody(body, isCTE, postgres);
            if (match) {
                found.push({ pattern: match.pattern, statement: original, text, skeleton, parsed });
                break;
            }
        }
    }
    const dynamic = findExecuteImmediateLiterals(sql, lexed.skeleton, { plpgsql });
    for (const { start, end, label } of dynamic.unreadable) {
        const text = sql.slice(start, end).trimEnd();
        found.push({ pattern: label, statement: text.trim(), text, skeleton: lexed.skeleton.slice(start, start + text.length), parsed: false });
    }
    for (const literal of dynamic.literals) {
        found.push(...destructiveStatements(literal.body, depth + 1, outerParsed && lexed.openAt < 0, literal.plpgsql, postgres));
    }
    return found;
}

// ── Database access from interpreter code ────────────────────────────────────
// Code run by an interpreter can reach a database through a driver, or by launching psql or snow, where no SQL client
// step shows. Its string literals go through the same SQL readers; SQL the code builds or loads, and every target (a
// connection the code opens), can't be read, so a write or a statement the guard can't see takes the card.

const INTERPRETERS = /^(?:python(?:\d+(?:\.\d+)?)?|pypy3?|node(?:js)?|bun|deno|tsx|ts-node(?:-esm)?|esno|ruby|perl)$/;
const INTERPRETER_RUNNERS = new Set(['uv', 'poetry', 'pipenv', 'pdm', 'rye', 'hatch']);
const PY_DRIVER_MODULE = /^(?:snowflake(?:\.connector|\.snowpark)?|psycopg2?|asyncpg|pg8000|sqlalchemy|databricks\.sql)(?:\.|$)/;
const JS_DRIVERS = /^(?:pg|postgres|snowflake-sdk|knex|kysely|@neondatabase\/serverless|@vercel\/postgres|slonik|pg-promise|duckdb)$/;
// Launching a client whose first word is written in the call, or a command list that starts with one; a list of three
// or more plain words, such as program names, is not a command.
const DB_CLIENT_LAUNCH = /\b(?:subprocess\.\w+|os\.(?:system|popen)|check_output|check_call|Popen|exec(?:Sync|File(?:Sync)?)?|spawn(?:Sync)?|Bun\.spawn|Deno\.Command|system)\s*\(\s*(?:\[\s*)?[fr]?['"`](?:psql|snow|pg_restore|dropdb)\b|Bun\.\$`\s*(?:psql|snow)\b|\[\s*['"](?:psql|snow|pg_restore|dropdb)['"]\s*,(?!(?:\s*['"][\w.]+['"]\s*,)+\s*['"][\w.]+['"]\s*,?\s*\])/;
const CODE_LITERAL = /[rRbBfFuU]{0,2}(?:"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\[\s\S])*`)/g;
// A literal that reads as a SQL statement, not prose: its verb is followed by what the statement needs.
const SQL_STATEMENT_SHAPE = /^\s*(?:(?:--[^\n]*\n|\/\*[\s\S]*?\*\/)\s*)*(?:INSERT\s+(?:INTO|OVERWRITE|ALL|FIRST)\b|EXPLAIN\b|REFRESH\s+MATERIALIZED\b|COMMIT\s+PREPARED\b|UPDATE\s+(?:ONLY\s+)?(?:"[^"\n]+"|[^\s"]+)(?:\.(?:"[^"\n]+"|[^\s".]+))*\s+(?:AS\s+\w+\s+|\w+\s+)?SET\b|DELETE\s+FROM\b|MERGE\s+INTO\b|COMMENT\s+(?:IF\s+EXISTS\s+)?ON\b|(?:CREATE|ALTER|DROP|UNDROP)\s+(?:OR\s+REPLACE\s+)?[A-Z]+\b\s+\S|TRUNCATE\s+\S|(?:GRANT|REVOKE)\s+[\s\S]*\b(?:ON|TO|FROM)\b|COPY\s+(?:INTO\s+)?\S+[\s\S]*\b(?:FROM|TO)\b|CALL\s+\S+\s*\(|PUT\s+'?file:|GET\s+@|REMOVE\s+@|EXECUTE\s+IMMEDIATE\b|DO\s+\$|SELECT\b|WITH\b|BEGIN\b)/i;

/** The body of each string literal in `code`, with an f-string's or template's placeholders read as a plain value. */
function codeLiterals(code: string): string[] {
    return codeLiteralsAt(code).map(l => l.body);
}

/** codeLiterals, each with the offset its literal starts at. */
function codeLiteralsAt(code: string): Array<{ body: string; index: number }> {
    return [...code.matchAll(CODE_LITERAL)].map(m => {
        const quote = /("""|'''|["'`])/.exec(m[0])!;
        const prefix = m[0].slice(0, quote.index).toLowerCase();
        const body = m[0].slice(quote.index + quote[1].length, m[0].length - quote[1].length);
        return { body: prefix.includes('f') || quote[1] === '`' ? body.replace(/\$?\{[^{}]*\}/g, 'x') : body, index: m.index! };
    });
}

/** Whether interpreter code opens a database driver, read as code: an import spelled inside a string doesn't count. */
/**
 * Code that launches psql or snow itself. A launch written inside a string is text the code holds, such as a test's
 * sample command, unless the code evaluates strings as code.
 */
function launchesDbClient(code: string): boolean {
    if (!DB_CLIENT_LAUNCH.test(code)) return false;
    if (/\b(?:exec|eval|compile|Function|runInThisContext|runInNewContext)\s*\(|\brunpy\b/.test(code)) return true;
    // A template or f-string runs the code in its placeholders, so it is no hiding place.
    const spans = [...code.matchAll(CODE_LITERAL)]
        .filter(m => !(m[0].includes('${') || (/^[rRbBuU]?[fF]/.test(m[0]) && m[0].includes('{'))))
        .map(m => [m.index!, m.index! + m[0].length] as const);
    const launch = new RegExp(DB_CLIENT_LAUNCH.source, 'g');
    for (const m of code.matchAll(launch)) if (!spans.some(([s, e]) => m.index! > s && m.index! < e)) return true;
    return false;
}

function importsDbDriver(name: string, code: string): boolean {
    if (/^(?:python|pypy)/.test(name)) {
        // `import os; import psycopg2` on one line imports both.
        const source = code.replace(/"""[\s\S]*?"""|'''[\s\S]*?'''/g, '').replace(/;/g, '\n');
        // `import os, psycopg2` names each module it loads; `from x import y` names x.
        for (const m of source.matchAll(/^[ \t]*(?:import[ \t]+([^#\n;]+)|from[ \t]+([\w.]+)[ \t]+import\b)/gm)) {
            const modules = m[1] !== undefined ? m[1].split(',').map(part => part.trim().split(/\s+/)[0]) : [m[2]];
            if (modules.some(mod => PY_DRIVER_MODULE.test(mod))) return true;
        }
        return false;
    }
    // In JavaScript the module is a string, so only one in import or require position names a module.
    for (const m of code.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(['"`])([^'"`\n]+)\1/g)) if (JS_DRIVERS.test(m[2])) return true;
    return false;
}

/** The interpreter a step runs, past a runner such as §uv run§; null for any other step. */
function interpreterOf(cmd: ResolvedCommand): { name: string; args: string[] } | null {
    if (INTERPRETERS.test(cmd.name)) return { name: cmd.name, args: cmd.args };
    if (!INTERPRETER_RUNNERS.has(cmd.name) || cmd.args[0] !== 'run') return null;
    const at = cmd.args.findIndex((a, i) => i > 0 && !a.startsWith('-'));
    return at > 0 && INTERPRETERS.test(cmd.args[at]) ? { name: cmd.args[at], args: cmd.args.slice(at + 1) } : null;
}

/** The code an interpreter step runs: inline, piped or here-doc text, and its script file as written on the line and on disk. */
// The options node (`node --help`, v22) and bun (`bun run --help`, 1.4) document as taking a value, which may be the next
// word and so isn't the script. tsx and ts-node pass node's own.
const NODE_VALUE_OPTIONS = new Set([
    '--allow-fs-read', '--allow-fs-write', '--build-snapshot-config', '--conditions', '--cpu-prof-dir', 
    '--cpu-prof-interval', '--cpu-prof-name', '--debug-port', '--diagnostic-dir', '--disable-proto', 
    '--disable-warning', '--dns-result-order', '--env-file', '--env-file-if-exists', '--eval', 
    '--experimental-config-file', '--experimental-default-type', '--experimental-loader', 
    '--experimental-sea-config', '--experimental-test-isolation', '--heap-prof-dir', '--heap-prof-interval', 
    '--heap-prof-name', '--heapsnapshot-near-heap-limit', '--heapsnapshot-signal', '--icu-data-dir', '--import', 
    '--input-type', '--inspect-port', '--inspect-publish-uid', '--loader', '--localstorage-file', 
    '--max-http-header-size', '--max-old-space-size-percentage', '--network-family-autoselection-attempt-timeout', 
    '--openssl-config', '--redirect-warnings', '--report-dir', '--report-directory', '--report-filename', 
    '--report-signal', '--require', '--run', '--secure-heap', '--secure-heap-min', '--snapshot-blob', 
    '--test-concurrency', '--test-coverage-branches', '--test-coverage-exclude', '--test-coverage-functions', 
    '--test-coverage-include', '--test-coverage-lines', '--test-name-pattern', '--test-reporter', 
    '--test-reporter-destination', '--test-shard', '--test-skip-pattern', '--test-timeout', '--title', 
    '--tls-cipher-list', '--tls-keylog', '--trace-event-categories', '--trace-event-file-pattern', 
    '--trace-require-module', '--unhandled-rejections', '--use-largepages', '--v8-pool-size', 
    '--watch-kill-signal', '--watch-path', '-C', '-e', '-r',
]);
const BUN_VALUE_OPTIONS = new Set([
    '--conditions', '--config', '--console-depth', '--cpu-prof-dir', '--cpu-prof-interval', '--cpu-prof-name', 
    '--cron-period', '--cron-title', '--cwd', '--define', '--disable-warning', '--dns-result-order', '--drop', 
    '--elide-lines', '--env-file', '--eval', '--extension-order', '--feature', '--fetch-preconnect', '--filter', 
    '--heap-prof-dir', '--heap-prof-interval', '--heap-prof-name', '--import', '--inspect', '--inspect-brk', 
    '--inspect-wait', '--install', '--jsx-factory', '--jsx-fragment', '--jsx-import-source', '--jsx-runtime', 
    '--loader', '--main-fields', '--max-http-header-size', '--port', '--preload', '--print', '--redirect-warnings', 
    '--require', '--shell', '--title', '--tsconfig-override', '--unhandled-rejections', '--user-agent', 
    '--watch-kill-signal', '-F', '-c', '-d', '-e', '-l', '-p', '-r',
]);
// Python's options that take a value (`python3 --help`).
const PYTHON_VALUE_OPTIONS = new Set(['-W', '-X', '--check-hash-based-pycs']);

/** Interpreter code from one place, and how a card names that place: a file's path, or a description. */
type CodeSource = { text: string; where: string; path?: string };
type InterpreterCode = { sources: CodeSource[]; unread: boolean };

function interpreterCode(cmd: ResolvedCommand, run: { name: string; args: string[] }): InterpreterCode {
    const sources: CodeSource[] = [];
    let unread = false;
    const said = (where: string) => (text: string) => sources.push({ text, where });
    const fromFiles = (word: string, where: string) => {
        const read = readSqlFiles(word, cmd);
        for (const r of read) if (typeof r.content === 'string') sources.push({ text: r.content, where, path: r.path });
        return read;
    };
    // A card names a file only when the step's code is that one file and nothing else; otherwise each source keeps its
    // description.
    const named = (): InterpreterCode => {
        if (sources.length === 1 && sources[0].path !== undefined) sources[0].where = sources[0].path;
        return { sources, unread };
    };
    // What reaches stdin (a heredoc, a pipe, a `<` file) is the program only when the line gives no script or inline
    // code; with code of its own on the line, stdin is that code's data.
    const stdinCode = () => {
        (cmd.stdinTexts ?? []).forEach(said('the code on stdin'));
        for (const f of cmd.stdinFiles ?? []) fromFiles(f, 'the code on stdin');
        const piped = cmd.pos !== undefined ? cmd.script?.pipedInto.get(cmd.pos) ?? cmd.pipedInput : cmd.pipedInput;
        if (!piped) return;
        const flat = flattenInput(piped, cmd.script);
        flat.texts.forEach(said('the code piped in'));
        if (flat.over) unread = true;
        for (const f of flat.catFiles) fromFiles(f, 'the code piped in');
    };
    const done = (extra: string[] = []): InterpreterCode => {
        extra.forEach(said('the code on the command line'));
        return named();
    };
    const python = /^python|^pypy/.test(run.name);
    const valueOptions = python ? PYTHON_VALUE_OPTIONS : run.name === 'bun' ? BUN_VALUE_OPTIONS : /^(?:node(?:js)?|tsx|ts-node(?:-esm)?)$/.test(run.name) ? NODE_VALUE_OPTIONS : null;
    const inline = /^python|^pypy/.test(run.name) ? ['-c'] : ['-e', '--eval', '-p', '--print', '-E'];
    let script: string | undefined;
    for (let i = 0; i < run.args.length; i++) {
        const a = run.args[i];
        if (inline.includes(a)) return done(run.args[i + 1] !== undefined ? [run.args[i + 1]] : []);
        const glued = inline.map(o => (a.startsWith(o) && o.length === 2 && a.length > 2 ? a.slice(2) : null)).find(v => v !== null);
        if (glued) return done([glued]);
        if (run.name === 'deno' && a === 'eval') return done(run.args.slice(i + 1, i + 2));
        if (a === '-m') {
            unread = true;
            return done();
        }
        // `-` reads the program from stdin and ends the options; what follows is the program's own arguments.
        if (a === '-') { script = '-'; break; }
        if (valueOptions?.has(a)) { i++; continue; }
        if (a.startsWith('-')) continue;
        if ((run.name === 'deno' || run.name === 'bun') && a === 'run' && i === 0) continue;
        script = a;
        break;
    }
    if (script === undefined || script === '-') stdinCode();
    if (script !== undefined && script !== '-') {
        const written = writesTo(script, cmd);
        if (written === null) unread = true;
        else for (const input of written) flattenInput(input, cmd.script).texts.forEach(said('the code this line writes'));
        const read = fromFiles(script, 'the script this line runs');
        if (read.some(r => typeof r.content !== 'string')) unread = true;
        if (!read.length && !written?.length) unread = true;
    }
    return named();
}

/** Line starts of `code`, for turning an offset into a line number. */
function lineStarts(code: string): number[] {
    const starts = [0];
    for (let i = code.indexOf('\n'); i >= 0; i = code.indexOf('\n', i + 1)) starts.push(i + 1);
    return starts;
}

/** A place in interpreter code: the source's name and the 1-based line. */
type CodePlace = { name: string; line: number };

/** Where an offset into code joined from `sources` lies. */
function codeLocation(sources: CodeSource[], offset: number): CodePlace {
    let start = 0;
    for (const s of sources) {
        const end = start + s.text.length;
        if (offset <= end) return { name: s.where, line: lineAt(lineStarts(s.text), offset - start) + 1 };
        start = end + 1;
    }
    return { name: 'the code', line: 1 };
}

/** The 0-based line holding `offset`, given the line starts. */
function lineAt(starts: number[], offset: number): number {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (starts[mid] <= offset) lo = mid;
        else hi = mid - 1;
    }
    return lo;
}

/**
 * Spans of SQL text that a statement can't start in: comments, and quoted strings and names. In the order they occur,
 * so an offset is looked up by binary search.
 */
function sqlQuietSpans(body: string): Array<[number, number]> {
    const spans: Array<[number, number]> = [];
    for (let i = 0; i < body.length; i++) {
        const c = body[i];
        let end = -1;
        if (c === "'" || c === '"') {
            end = body.indexOf(c, i + 1);
            end = end < 0 ? body.length : end + 1;
        } else if (c === '-' && body[i + 1] === '-') {
            end = body.indexOf('\n', i);
            if (end < 0) end = body.length;
        } else if (c === '/' && body[i + 1] === '*') {
            end = body.indexOf('*/', i + 2);
            end = end < 0 ? body.length : end + 2;
        }
        if (end >= 0) {
            spans.push([i, end]);
            i = end - 1;
        }
    }
    return spans;
}

function inSpans(spans: Array<[number, number]>, at: number): boolean {
    let lo = 0;
    let hi = spans.length - 1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (spans[mid][1] <= at) lo = mid + 1;
        else if (spans[mid][0] > at) hi = mid - 1;
        else return true;
    }
    return false;
}

/**
 * The lines before `statement` in `body`: the first place its opening words occur outside comments and quotes, or null
 * when they occur nowhere. Text the code fills in and quoting the reader doesn't know can move it, so a card says "near".
 */
function statementLine(body: string, statement: string): number | null {
    // The preview's length and a short prefix of each word bound the pattern, so a long value can't make it too large.
    const preview = statement.replace(/^(?:\s+|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*/, '').slice(0, STATEMENT_PREVIEW_CHARS);
    const words = preview.split(/\s+/).filter(Boolean).slice(0, 6);
    if (!words.length) return null;
    const needle = new RegExp(words.map(w => w.slice(0, 60).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + (w.length > 60 ? '\\S*' : '')).join('\\s+'), 'g');
    const quiet = sqlQuietSpans(body);
    for (const m of body.matchAll(needle)) if (!inSpans(quiet, m.index!)) return lineAt(lineStarts(body), m.index!);
    return null;
}

/** How a card names a place: the line first, then a name over 40 characters cut to its first and last 18. */
function placeText(place: CodePlace): string {
    const name = place.name.length > 40 ? `${place.name.slice(0, 18)}…${place.name.slice(-18)}` : place.name;
    return `near line ${place.line} of ${name}`;
}

/**
 * How to run the SQL without a card. Only psql and snow sql have their target checked, so code that reaches a database
 * takes a card whatever it connects to: its connections can't be read, and nothing here can stop it opening another.
 */
export function interpreterDbFix(name: string): string {
    return `The guard reads SQL only from psql and snow sql, so ${name} code that writes to a database or sends data out of one takes a card wherever it connects, a scratch Postgres in this container included. For a scratch Postgres, run the SQL with ${SCRATCH_PG} psql <db> -c '<sql>': it runs without approval only when the helper finds its own scratch cluster running on the port it recorded (it checks before connecting, and refuses otherwise) and the SQL holds no backslash. For any other database, run it through psql or snow sql with the host or connection written out, so the guard can check where it goes.`;
}

/** The card's shorter form of interpreterDbFix, added only when the rest of the card fits and it fits whole. */
function interpreterDbCardNote(name: string): string {
    return `${name} code that reaches a database takes a card even against a scratch Postgres. ${SCRATCH_PG} psql <db> -c '<sql>' runs without one only against the helper's own running scratch cluster, which it checks first, and only for SQL with no backslash.`;
}

/** Why an interpreter step that reaches a database needs approval, or null when it reaches none or only reads. */
function interpreterDbReason(cmd: ResolvedCommand): string | null {
    return interpreterDbVerdict(cmd).reason;
}

// One reading per step. The checks that route a card read `reason`, so a file name in it must not steer them;
// `placed` adds where the SQL is, for the card and the verdict only.
type InterpreterDbVerdict = { reason: string | null; placed: string | null };
const interpreterDbVerdicts = new WeakMap<ResolvedCommand, InterpreterDbVerdict>();

function interpreterDbVerdict(cmd: ResolvedCommand): InterpreterDbVerdict {
    let verdict = interpreterDbVerdicts.get(cmd);
    if (verdict === undefined) {
        verdict = readInterpreterDb(cmd);
        interpreterDbVerdicts.set(cmd, verdict);
    }
    return verdict;
}

// The first words with which an interpreter only parses its file or stdin. perl is absent because its -c runs BEGIN
// blocks, and bun because it ignores --check and runs the file.
const PARSE_ONLY_OPTIONS = new Map([
    ['node', new Set(['--check', '-c'])],
    ['nodejs', new Set(['--check', '-c'])],
    ['ruby', new Set(['-c', '-cw', '-wc'])],
]);
const PARSE_ONLY_UNDER_SAFE_WRAPPERS_RE = new RegExp(`${SAFE_WRAPPERS_PREFIX}(?:${[...PARSE_ONLY_OPTIONS.keys()].join('|')})\\s`);
// What makes these interpreters load code first, or makes their name find another program.
const INTERPRETER_PRELOADS = ['NODE_OPTIONS', 'RUBYOPT'];
const INTERPRETER_ENVIRONMENT_NAME = /^(?:PATH|EXECIGNORE|(?:LD|DYLD|NODE)_\w+|RUBY\w*)$/;

/**
 * True when a step's words and the line before it prove that it parses code and runs none: the parse-only option first,
 * then only literal operands. Which program the inherited PATH finds is taken on trust, as for every command the guard
 * names. Any other option keeps the card, because some still run code beside --check: a preload, `--run`, or `--no-check`,
 * which undoes it.
 */
function parsesOnly(cmd: ResolvedCommand): boolean {
    const [option, ...operands] = cmd.args;
    if (!PARSE_ONLY_OPTIONS.get(cmd.name)?.has(option)) return false;
    if (!operands.every(a => a === '-' || /^[\w./@%+:,~][\w./@%+:,~ -]*$/.test(a))) return false;
    if (cmd.env?.length || !PARSE_ONLY_UNDER_SAFE_WRAPPERS_RE.test(cmd.raw)) return false;
    if (INTERPRETER_PRELOADS.some(name => process.env[name])) return false;
    // An empty or relative PATH entry finds another program once the line enters a directory.
    if (!(process.env.PATH ?? '').split(':').every(entry => entry.startsWith('/'))) return false;
    return cmd.script !== undefined && stepEnvironmentProven(cmd.script.command, cmd, INTERPRETER_ENVIRONMENT_NAME, true);
}

/** The SQL an interpreter step's code spells out, each where it is; null when the step runs no code that reaches a database. */
function interpreterSql(cmd: ResolvedCommand): { run: { name: string }; read: InterpreterCode; code: string; sql: Array<{ body: string; at: number | CodePlace }> } | null {
    const run = interpreterOf(cmd);
    if (!run || parsesOnly(cmd)) return null;
    const read = interpreterCode(cmd, run);
    const code = read.sources.map(s => s.text).join('\n');
    // Only SQL the code spells out is judged: SQL it builds, loads from a computed path or can't be read is left alone.
    if (!importsDbDriver(run.name, code) && !launchesDbClient(code)) return null;
    // Each literal keeps the offset it starts at; only the statement a card quotes is located.
    const outer = [...code.matchAll(CODE_LITERAL)];
    const literals: Array<{ body: string; at: number | CodePlace }> = codeLiteralsAt(code).map(l => ({ body: l.body, at: l.index }));
    const nested = outer.flatMap(m => codeLiteralsAt(m[0].slice(1, -1)).map(l => ({ body: l.body, at: m.index! + 1 + l.index })));
    const all = [...literals, ...nested];
    // A .sql file the code opens by a written path is read like one psql or snow is given.
    const sql = [...all, ...all.flatMap(l => clientCommandSql(l.body).map(body => ({ body, at: l.at })))];
    for (const f of all.filter(l => /^[\w./~-]+\.sql$/.test(l.body))) {
        const files = readSqlFiles(expandPath(f.body), cmd);
        for (const r of files) if (typeof r.content === 'string') sql.push({ body: r.content, at: { name: files.length === 1 ? r.path : 'the SQL file the code opens', line: 1 } });
    }
    return { run, read, code, sql };
}

function readInterpreterDb(cmd: ResolvedCommand): InterpreterDbVerdict {
    const none = { reason: null, placed: null };
    const found = interpreterSql(cmd);
    if (!found) return none;
    const { run, read, sql } = found;
    const how = `${run.name} code that reaches a database`;
    const fix = interpreterDbFix(run.name);
    for (const { body, at } of sql) {
        if (!SQL_STATEMENT_SHAPE.test(body)) continue;
        // A location that can't be worked out leaves the reason as it is: the card stays, without the location.
        const both = (statement: string, reason: (where: string) => string): InterpreterDbVerdict => {
            let where: string;
            try {
                const place = typeof at === 'number' ? codeLocation(read.sources, at) : at;
                const lines = statementLine(body, statement);
                where = lines === null ? '' : `, ${placeText({ ...place, line: place.line + lines })}`;
            } catch {
                where = '';
            }
            return { reason: reason(''), placed: reason(where) };
        };
        const egress = egressIn(body);
        if (egress && egress !== 'unreadable') return both(egress.statement, where => `${SQL_EGRESS}: ${how} sends data out (${egress.pattern})${where} — ${egress.statement}. ${fix}`);
        const destructive = findDestructiveSqlStatement(body);
        if (destructive) return both(destructive.statement, where => `Destructive SQL in ${how} (${destructive.pattern})${where} — ${destructive.statement}. ${fix}`);
        const write = writeStatements(body)[0];
        if (write) return both(write.statement, where => `${how} runs ${SQL_WRITE} (${write.pattern})${where} — ${oneLine(write.statement).slice(0, STATEMENT_PREVIEW_CHARS)}. ${fix}`);
    }
    return none;
}

/** A step's reason with where its SQL is, when the reason is the one interpreterDbReason gives the step. */
function placedReason(cmd: ResolvedCommand, reason: string): string {
    if (!/code that reaches a database/.test(reason)) return reason;
    const verdict = interpreterDbVerdict(cmd);
    return verdict.reason === reason ? verdict.placed ?? reason : reason;
}

/** The SQL a psql or snow command written as one string passes with -c, --command, -q or --query. */
function clientCommandSql(literal: string): string[] {
    if (!/^\s*(?:\S*\/)?(?:psql|snow)\b/.test(literal)) return [];
    literal = literal.replace(/\\(["'\\])/g, '$1');
    const out: string[] = [];
    for (const m of literal.matchAll(/(?:^|\s)(?:-c|--command|-q|--query)(?:\s+|=)(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+))/g)) {
        out.push(m[1] !== undefined ? m[1].replace(/\\(.)/g, '$1') : m[2] ?? m[3]);
    }
    return out;
}

// ── Writes, and data leaving the account ─────────────────────────────────────
// Off a target proven dev, SQL that writes at all takes a card, not only SQL that deletes or overwrites. Data that
// leaves the account takes one wherever it runs, dev included, because a dev login can read production tables.

// What unreadSqlExpansion's SQL holds where the shell fills text in.
const UNREAD_EXPANSION = 'UNREADSHELLEXPANSIONQXZ';
/** Statement verbs that write in Postgres or Snowflake. Any other leading word reads, sets the session, or declares. */
const SQL_WRITE_VERBS = new Set(['INSERT', 'UPDATE', 'DELETE', 'MERGE', 'UPSERT', 'CREATE', 'ALTER', 'DROP', 'TRUNCATE', 'GRANT',
    'REVOKE', 'COPY', 'CALL', 'EXECUTE', 'PUT', 'REMOVE', 'RM', 'UNDROP', 'COMMENT', 'REFRESH', 'VACUUM', 'REINDEX', 'CLUSTER',
    'IMPORT', 'LOAD', 'REASSIGN', 'SECURITY']);
const SQL_WRITE_PREFILTER = new RegExp(String.raw`\b(?:${[...SQL_WRITE_VERBS, 'INTO', 'DO', 'ANALYZE', 'ANALYSE', 'PREPARED', 'TASK_DEPENDENTS_ENABLE'].join('|')})\b`, 'i');
export const SQL_WRITE = 'SQL that writes, on a target not proven dev';
export const SQL_EGRESS = 'Data leaving the account';

/** The skeleton with everything inside parentheses blanked, so a clause found in it is the statement's own. */
function topLevelOf(skeleton: string): string {
    let depth = 0;
    let out = '';
    for (const c of skeleton) {
        if (c === '(') depth++;
        out += depth > 0 ? ' ' : c;
        if (c === ')' && depth > 0) depth--;
    }
    return out;
}

/** What a statement (as a skeleton, from its verb on) writes, as a label; null when it only reads. */
function writeLabel(s: string, plpgsql: boolean): string | null {
    const verb = /^([A-Za-z]+)\b/.exec(s)?.[1].toUpperCase();
    if (!verb) return null;
    if (verb === 'EXPLAIN') {
        // EXPLAIN ANALYZE runs the statement it explains; ANALYZE FALSE (or OFF, 0) only plans it.
        const options = /^EXPLAIN\s*\(([^)]*)\)/i.exec(s)?.[1];
        const analyzes = options !== undefined
            ? /\bANALY[SZ]E\b(?!\s*(?:FALSE|OFF|0)\b)/i.test(options)
            : /^EXPLAIN\s+(?:VERBOSE\s+)?ANALY[SZ]E\b/i.test(s);
        if (!analyzes) return null;
        const rest = s.replace(/^EXPLAIN\s*(?:\([^)]*\)\s*|(?:ANALY[SZ]E|VERBOSE)\s+)*/i, '');
        for (const { body, isCTE } of decomposeSqlSegment(rest)) {
            const inner = writeLabel(body, plpgsql);
            if (inner) return `EXPLAIN ANALYZE ${isCTE ? 'CTE-wrapped ' : ''}${inner}`;
        }
        return null;
    }
    // Snowflake: enabling a task graph starts tasks that run their own statements.
    if (/\bSYSTEM\$TASK_DEPENDENTS_ENABLE\s*\(/i.test(s)) return 'SYSTEM$TASK_DEPENDENTS_ENABLE';
    // Postgres: COMMIT PREPARED makes a prepared transaction's writes permanent.
    if (verb === 'COMMIT' && /^COMMIT\s+PREPARED\b/i.test(s)) return 'COMMIT PREPARED';
    // Postgres SELECT … INTO creates a table; in PL/pgSQL, and as Snowflake Scripting's INTO :var, it sets a variable.
    if (verb === 'SELECT') return !plpgsql && /\bINTO\s+(?!:|OUTFILE\b|DUMPFILE\b)\S/i.test(topLevelOf(s)) ? 'SELECT INTO' : null;
    if (!SQL_WRITE_VERBS.has(verb)) return null;
    // The SQL these run is read where it is written, by findExecuteImmediateLiterals.
    if (verb === 'EXECUTE' && (plpgsql || /^EXECUTE\s+IMMEDIATE\b/i.test(s))) return null;
    if (verb === 'COPY' && /\bTO\s+STDOUT\b/i.test(s)) return null;
    // Snowflake's VALIDATION_MODE checks a load and returns rows; it loads nothing.
    if (verb === 'COPY' && COPY_VALIDATION_ONLY.test(topLevelOf(s))) return null;
    if (verb === 'ALTER' && /^ALTER\s+SESSION\b/i.test(s)) return null;
    // A temporary object lives and dies with the session.
    if (verb === 'CREATE' && /^CREATE\s+(?:OR\s+REPLACE\s+)?(?:(?:LOCAL|GLOBAL)\s+)?TEMP(?:ORARY)?\s/i.test(s)) return null;
    if (verb === 'CREATE' || verb === 'ALTER' || verb === 'DROP' || verb === 'UNDROP') {
        const kind = new RegExp(String.raw`^${verb}\s+(?:OR\s+REPLACE\s+)?((?:(?:SECURE|TRANSIENT|EXTERNAL|MATERIALIZED|DYNAMIC|ICEBERG|HYBRID|UNIQUE|RECURSIVE|UNLOGGED|DATABASE)\s+)*[A-Za-z]+)`, 'i').exec(s)?.[1];
        return kind ? `${verb} ${kind.toUpperCase().replace(/\s+/g, ' ')}` : verb;
    }
    return verb;
}

/** checkSqlBody for writes: the statement's own verb, and in a scripting block each statement a boundary word starts. */
function checkWriteBody(body: string, isCTE: boolean, plpgsql: boolean): string | null {
    const whole = body.trim();
    let trimmed = whole;
    let scripted = false;
    for (let i = 0; i < BLOCK_LEAD_MAX_STRIPS && BLOCK_LEAD.test(trimmed); i++) {
        trimmed = trimmed.replace(BLOCK_LEAD, '').trim();
        scripted = true;
    }
    const found = writeLabel(trimmed, plpgsql);
    if (found || !scripted) return found && (isCTE ? `CTE-wrapped ${found}` : found);
    let candidates = 0;
    for (const m of whole.matchAll(SCRIPT_BOUNDARY)) {
        if (++candidates > SCRIPT_CANDIDATES_MAX) return TOO_COMPLEX;
        BOUNDARY_LEAD.lastIndex = m.index + m[0].length;
        BOUNDARY_LEAD.exec(whole);
        const at = BOUNDARY_LEAD.lastIndex;
        BOUNDARY_WORD.lastIndex = at;
        const word = BOUNDARY_WORD.exec(whole);
        if (!word || word[2] || !SQL_WRITE_VERBS.has(word[1].toUpperCase())) continue;
        const inner = writeLabel(whole.slice(at), plpgsql);
        if (inner) return inner;
    }
    return null;
}

/** Every statement in `sql` that writes, with dynamic SQL read where it is written and SQL the guard can't read counted. */
function writeStatements(sql: string, depth = 0, outerParsed = true, plpgsql = false): FoundStatement[] {
    if (!SQL_WRITE_PREFILTER.test(sql)) return [];
    if (depth === 0 && outerParsed && !plpgsql) return memoized(writeMemo, sql, () => writeStatements(sql, -1));
    depth = Math.max(depth, 0);
    if (depth > SQL_RECURSION_LIMIT) {
        const text = sql.trim();
        return [{ pattern: UNREADABLE_EXECUTE_IMMEDIATE, statement: text, text, skeleton: stripSqlLiteralsAndComments(text), parsed: false }];
    }
    const found: FoundStatement[] = [];
    for (const backslash of sql.includes('\\') ? [false, true] : [false]) {
        const lexed = sqlSkeleton(sql, backslash);
        for (const { segment, original, text, skeleton, parsed } of sqlStatements(sql, outerParsed, lexed)) {
            for (const { body, isCTE } of decomposeSqlSegment(segment)) {
                const label = checkWriteBody(body, isCTE, plpgsql);
                if (label) {
                    found.push({ pattern: label, statement: original, text, skeleton, parsed });
                    break;
                }
            }
        }
        const dynamic = findExecuteImmediateLiterals(sql, lexed.skeleton, { plpgsql, backslash });
        for (const { start, end, label } of dynamic.unreadable) {
            const text = sql.slice(start, end).trimEnd();
            found.push({ pattern: label, statement: text.trim(), text, skeleton: lexed.skeleton.slice(start, start + text.length), parsed: false });
        }
        for (const literal of dynamic.literals) found.push(...writeStatements(literal.body, depth + 1, outerParsed && lexed.openAt < 0, literal.plpgsql));
        if (found.length) break;
    }
    return found;
}

// Snowflake's COPY option that validates instead of loading or unloading.
// A skeleton blanks a quoted value, and Snowflake accepts only a RETURN_ mode there, so a quoted one counts.
const COPY_VALIDATION_ONLY = /\bVALIDATION_MODE\s*=\s*(?:RETURN_(?:\d+_ROWS|ERRORS|ALL_ERRORS|ROWS)\b|'[^']*')/i;

// Statements that send data out of the account, matched anywhere in a statement once literals and comments are blanked.
/** An egress statement's rule; a rule that names its own effect, title or undo replaces the card's "data sent out" wording. */
type EgressRule = { rx: RegExp; label: string; title?: string; effect?: string; loss?: string; undo?: string };
const SQL_EGRESS_PATTERNS: EgressRule[] = [
    { rx: /\bCOPY\s+(?:FILES\s+)?INTO\s+(?:@|')/i, label: 'COPY INTO a stage or external location' },
    { rx: /\b(?:CREATE|ALTER)\s+(?:OR\s+REPLACE\s+)?SHARE\b/i, label: 'a share' },
    { rx: /\bGRANT\b[\s\S]*\bTO\s+SHARE\b/i, label: 'a grant to a share' },
    { rx: /\b(?:CREATE|ALTER)\s+(?:OR\s+REPLACE\s+)?MANAGED\s+ACCOUNT\b/i, label: 'a reader account' },
    { rx: /\b(?:CREATE|ALTER)\s+(?:OR\s+REPLACE\s+)?(?:REPLICATION|FAILOVER)\s+GROUP\b|\bENABLE\s+(?:REPLICATION|FAILOVER)\s+TO\s+ACCOUNTS?\b/i, label: 'replication to another account' },
    { rx: /\b(?:CREATE|ALTER)\s+(?:OR\s+REPLACE\s+)?(?:(?:ORGANIZATION|EXTERNAL)\s+)?LISTING\b/i, label: 'a listing' },
    { rx: /\bSYSTEM\$SEND_(?:EMAIL|SNOWFLAKE_NOTIFICATION)\b/i, label: 'an email or notification' },
    { rx: /\b(?:lo_export|pg_file_write)\s*\(/i, label: 'a file written on the database server' },
    { rx: /\bdblink\w*\s*\(/i, label: 'dblink to another server' },
    { rx: /\bCREATE\s+(?:SUBSCRIPTION|PUBLICATION|(?:FOREIGN\s+)?SERVER)\b|\b(?:CREATE|ALTER)\s+USER\s+MAPPING\b/i, label: 'replication or a foreign server' },
    { rx: /\bALTER\s+PUBLICATION\b[\s\S]*\bADD\s+TABLES?\b/i, label: 'a table added to a publication' },
    {
        rx: /\bALTER\s+PUBLICATION\b[\s\S]*\bSET\s+TABLES?\b/i,
        label: "a publication's table list replaced",
        title: "Replace a {dialect} publication's table list",
        effect: 'Replaces the tables the publication sends to its subscribers, which can add tables or remove them',
        loss: 'rows already sent to subscribers stay sent',
        undo: 'set the list back; rows already sent stay sent.',
    },
    // SET (publish = …) and the like decide which changes a publication sends from then on; nothing is sent by the statement itself.
    {
        rx: /\bALTER\s+PUBLICATION\b[\s\S]*\bSET\s*\(/i,
        label: "a change to a publication's settings",
        title: "Change a {dialect} publication's settings",
        effect: 'Changes which future operations the publication sends to its subscribers',
        loss: 'setting the publication back reverses it for operations from then on',
        undo: 'set the publication back with ALTER PUBLICATION … SET (…); operations sent before then stay sent.',
    },
    { rx: /\bALTER\s+PUBLICATION\b[\s\S]*\b(?:ADD|SET)\b/i, label: 'a change to a publication' },
    { rx: /\bCREATE\s+(?:OR\s+REPLACE\s+)?ICEBERG\s+TABLE\b[\s\S]*\bEXTERNAL_VOLUME\b/i, label: 'an Iceberg table on an external volume' },
];
// At a statement's start: Snowflake's GET downloads stage files, and a server-side COPY … TO writes a file or feeds a program.
const SQL_EGRESS_LEADS: EgressRule[] = [
    { rx: /^GET\s+(?:@|')/i, label: 'GET from a stage' },
    { rx: /^COPY\b(?![\s\S]*\bTO\s+STDOUT\b)[\s\S]*?\bTO\s+(?:PROGRAM\b|E?')/i, label: 'COPY … TO a server file or program' },
];

// One line can hand the same text to thousands of client steps; each text is read once.
const SQL_SCAN_MEMO_MAX = 64;
const egressMemo = new Map<string, DestructiveMatch | 'unreadable' | null>();
const writeMemo = new Map<string, FoundStatement[]>();
function memoized<T>(memo: Map<string, T>, key: string, compute: () => T): T {
    if (memo.has(key)) return memo.get(key)!;
    const value = compute();
    if (memo.size >= SQL_SCAN_MEMO_MAX) memo.delete(memo.keys().next().value!);
    memo.set(key, value);
    return value;
}

/** The first statement in `sql` that sends data out of the account, `'unreadable'` when dynamic SQL hides what runs, or null. */
function egressIn(sql: string, depth = 0, plpgsql = false): DestructiveMatch | 'unreadable' | null {
    if (depth === 0 && !plpgsql) return memoized(egressMemo, sql, () => egressIn(sql, -1));
    if (depth > SQL_RECURSION_LIMIT) return 'unreadable';
    depth = Math.max(depth, 0);
    for (const backslash of sql.includes('\\') ? [false, true] : [false]) {
        const lexed = sqlSkeleton(sql, backslash);
        for (const { text, skeleton } of sqlStatements(sql, true, lexed)) {
            // A COPY run with VALIDATION_MODE only checks the load or unload and returns rows; nothing moves.
            if (/^\s*COPY\b/i.test(skeleton) && COPY_VALIDATION_ONLY.test(topLevelOf(skeleton))) continue;
            const hit = SQL_EGRESS_PATTERNS.find(p => p.rx.test(skeleton)) ?? SQL_EGRESS_LEADS.find(p => p.rx.test(skeleton));
            if (hit) return { pattern: hit.label, statement: oneLine(text).slice(0, STATEMENT_PREVIEW_CHARS) };
        }
        const dynamic = findExecuteImmediateLiterals(sql, lexed.skeleton, { plpgsql, backslash });
        if (dynamic.unreadable.length) return 'unreadable';
        for (const literal of dynamic.literals) {
            const inner = egressIn(literal.body, depth + 1, literal.plpgsql);
            if (inner) return inner;
        }
    }
    return null;
}

/** The SQL a client step reads, the way the destructive scan reads it, each with whether snow's lexing was read exactly. */
function sqlReadings(cmd: ResolvedCommand, texts: string[]): Array<{ text: string; exact: boolean }> {
    const out: Array<{ text: string; exact: boolean }> = [];
    for (const text of texts) {
        for (const statements of cmd.name === 'psql' ? psqlStatementTexts(text) : cmd.name === 'snow' ? [snowTempTablesAsSelect(text)] : [text]) {
            if (cmd.name !== 'snow') {
                out.push({ text: statements, exact: true });
                continue;
            }
            const lexed = snowLexed(statements);
            out.push(lexed.exact ? { text: lexed.text, exact: true } : { text: statements, exact: false });
        }
    }
    return out;
}

/**
 * render psql's words from `psql` on, read past the global flags render takes before a command with renderShape's
 * flag tables; null for any other render line. */
function renderPsqlArgs(args: string[]): string[] | null {
    let i = 0;
    for (; i < args.length && args[i].startsWith('-') && args[i] !== '-'; i++) {
        const a = args[i];
        const at = a.startsWith('--') ? a.indexOf('=') : -1;
        const flag = a.startsWith('--') ? (at < 0 ? a : a.slice(0, at)) : RENDER_SHORT.get(a[1]);
        const arity = flag && Object.hasOwn(RENDER_GLOBAL, flag) ? RENDER_GLOBAL[flag] : undefined;
        if (!arity) return null;
        if (arity === 'value' && (a.startsWith('--') ? at < 0 : a.length === 2)) i++;
    }
    return args[i] === 'psql' ? args.slice(i) : null;
}

/** The SQL a `render psql` step passes with -c or --command; null for any other step. */
function renderPsqlTexts(cmd: ResolvedCommand): string[] | null {
    const words = cmd.name === 'render' ? renderPsqlArgs(cmd.args) : null;
    return words && psqlCommandTexts(words);
}

/** The -c and --command values among render psql's words. */
function psqlCommandTexts(args: string[]): string[] {
    return optionValuesAt('psql', args, ['-c', '--command']).map(v => args[v.at].slice(v.skip));
}

type SqlEgress = { definite: true; reason: string } | { definite: false };
const sqlEgresses = new WeakMap<ResolvedCommand, SqlEgress | null>();

/**
 * Whether a Postgres or Snowflake client step sends data out of the account (definite), or runs SQL the guard can't
 * read (not definite): then no dev exemption applies, since what it hides could send data out.
 */
function sqlEgressOf(cmd: ResolvedCommand): SqlEgress | null {
    if (sqlEgresses.has(cmd)) return sqlEgresses.get(cmd)!;
    const found = ((): SqlEgress | null => {
        const render = renderPsqlTexts(cmd);
        const dialect = cmd.name === 'psql' || render ? 'PostgreSQL' : cmd.name === 'snow' && cmd.args[0] === 'sql' ? 'Snowflake' : null;
        if (!dialect) return null;
        let texts = render;
        // What can't be read leaves the egress unknown, but what can is still scanned: known egress is never discarded.
        let hidden = false;
        if (!texts) {
            const input = sqlInputFor(cmd);
            if (input.unreadable) hidden = true;
            const filled: string[] = [];
            if (cmd.name === 'snow') {
                const templating = snowTemplating(cmd);
                if (templating.some(t => t === 'JINJA' || t === 'ALL')) hidden = true;
                // A `<% %>` or `&{ }` template takes its value from -D, config or the environment; a bare `&name` is left
                // alone, since it is mostly text such as `P&L`.
                const read = (t: string) => t.replace(/&(?!\{)/g, ' ');
                if (input.texts.some(t => unfilledSnowTemplate(t, cmd, read))) hidden = true;
                if (input.texts.some(t => /!(?:source|load)\s+\w+:\/\//i.test(t))) hidden = true;
                // A -D or --env value is text snow may put into the SQL, so it is read on its own, as written.
                filled.push(...cmd.args.flatMap((a, i) => /^(?:-D|--variable|--env)$/.test(cmd.args[i - 1] ?? '') && a.includes('=') ? [a.slice(a.indexOf('=') + 1)] : []));
            }
            texts = [...input.texts, ...filled];
        }
        let unreadable = hidden || (!render && unreadSqlExpansion(cmd) !== null);
        if (cmd.name === 'psql') texts = [...texts, ...psqlVariableValues(cmd, texts)];
        for (const { text, exact } of sqlReadings(cmd, texts)) {
            const hit = egressIn(text);
            if (hit === 'unreadable') unreadable = true;
            else if (hit) return { definite: true, reason: `${SQL_EGRESS}: ${dialect} SQL ${egressRule(hit.pattern)?.effect?.replace(/^\w/, c => c.toLowerCase()) ?? 'sends data out'} (${hit.pattern}) — ${hit.statement}` };
            // Text snow lexes differently from the scanner is also read with its literals and comments in place.
            const loose = exact ? undefined : SQL_EGRESS_PATTERNS.find(p => p.rx.test(text));
            if (loose) return { definite: true, reason: `${SQL_EGRESS}: ${dialect} SQL may send data out (${loose.label}) — ${oneLine(text).slice(0, STATEMENT_PREVIEW_CHARS)}` };
        }
        return unreadable ? { definite: false } : null;
    })();
    sqlEgresses.set(cmd, found);
    return found;
}

/**
 * An expansion the guard can't read before the line runs, in the SQL a psql or snow step is handed: a -c/-q value, a
 * here-string or piped text. Its text then isn't the SQL that runs, so neither whether it writes nor whether it sends
 * data out is known.
 */
function unreadSqlReason(dialect: string, unread: string): string {
    return `${dialect} ${SQL_WRITE}: its SQL comes from ${unread}, which the guard can't read before the line runs, so it can't rule out a write.`;
}

// A statement verb that only reads, as the first word of SQL whose rest the shell may fill in.
const READ_LEAD = /^(?:\(\s*)*(?:SELECT|SHOW|DESCRIBE|DESC|LIST|LS|USE|SET|VALUES|TABLE)(?=[\s(*])/i;
// Session settings that change neither who the session is nor what it may do.
const LEAD_SETTING = '(?:statement_timeout|lock_timeout|idle_in_transaction_session_timeout|timezone|search_path|work_mem|application_name|client_min_messages|datestyle|extra_float_digits)';
const LEAD_VALUE = String.raw`(?:[A-Za-z_][\w.]*|-?\d+(?:\.\d+)?|'[^'\\]*')`;
// A whole statement that may come before one with an expansion: it opens a transaction, makes it read-only, or sets one
// of those settings.
const LEAD_STATEMENT = new RegExp(String.raw`^(?:(?:BEGIN|START\s+TRANSACTION)(?:\s+(?:TRANSACTION|WORK))?(?:(?:\s*,\s*|\s+)(?:READ\s+ONLY|ISOLATION\s+LEVEL\s+(?:SERIALIZABLE|REPEATABLE\s+READ|READ\s+COMMITTED|READ\s+UNCOMMITTED)))*`
    + String.raw`|SET\s+TRANSACTION\s+READ\s+ONLY|SET\s+default_transaction_read_only(?:\s*=\s*|\s+TO\s+)(?:on|true|'on'|'true')`
    + String.raw`|SET\s+TIME\s+ZONE\s+${LEAD_VALUE}|SET\s+${LEAD_SETTING}(?:\s*=\s*|\s+TO\s+)${LEAD_VALUE}(?:\s*,\s*${LEAD_VALUE})*)$`, 'i');

/**
 * Whether SQL in which UNREAD_EXPANSION stands where the shell fills text in may hold a statement the guard can't read:
 * anything but one read statement, written out up to the last expansion, after only transaction and plain session
 * statements, with nothing there that could end it or hide what follows (a comment, a backslash command, a ! line).
 */
function startsUnread(cmd: ResolvedCommand, sql: string): boolean {
    const last = sql.lastIndexOf(UNREAD_EXPANSION);
    if (last < 0) return false;
    const before = sql.slice(0, last);
    const leads = before.split(';');
    const own = leads.pop()!;
    return !READ_LEAD.test(own.trimStart()) || leads.some(s => !LEAD_STATEMENT.test(s.trim()) || s.includes(UNREAD_EXPANSION))
        || /--|\/\*|\\|(?:^|\n)[^\S\n]*!/.test(before) || (cmd.name === 'snow' && before.includes('//'));
}

/**
 * The expansion that leaves a psql or snow step's SQL unread, or null. `begins` false: only SQL wholly one plain variable,
 * or built by a command; true: also SQL in which an expansion may begin a statement.
 */
function unreadSqlExpansion(cmd: ResolvedCommand, begins = true, optionsOnly = false): string | null {
    if (cmd.name !== 'psql' && !(cmd.name === 'snow' && cmd.args[0] === 'sql')) return null;
    const script = cmd.script;
    if (!script || cmd.pos === undefined) return null;
    script.view ??= viewShell(script.command);
    return unreadSqlWord(cmd, script, script.view, false, optionsOnly) ?? (begins ? unreadSqlWord(cmd, script, script.view, true, optionsOnly) : null);
}

function unreadSqlWord(cmd: ResolvedCommand, script: ScriptContext, view: ReturnType<typeof viewShell>, begins: boolean, optionsOnly: boolean): string | null {
    // A value spliced into a statement whose verb is written out leaves it readable; SQL built by a command, or with an
    // expansion where a statement's verb would be, is not.
    const plainly = (word: string, pos: number): string | null => {
        const whole = /^"?\$(?:[A-Za-z_]\w*|\{[A-Za-z_]\w*\})"?$/.test(word.trim());
        // Unquoted, a known value still splits into words; the value is what is asked about.
        const unresolved = evalWord(whole && !word.trim().startsWith('"') ? `"${word.trim()}"` : word, view, pos).unresolved;
        const built = unresolved.find(u => u.startsWith('$(') || u.startsWith('`'));
        return built ?? (whole && unresolved.length ? unresolved[0] : null);
    };
    // The parser's value of a here-string keeps the quotes of some words and drops those of others, so its SQL is read
    // from the word as written.
    const fed = (w: ExpandableWord): string => {
        const [start, end] = w.span ?? [0, 0];
        return /<<<[ \t]*$/.test(script.command.slice(0, start)) ? script.command.slice(start, end) : w.word;
    };
    // With `begins`, every text the step may read, in order, read together: one -c or -q value per statement.
    const pieces: Array<{ value: string; unresolved: string[] }> = [];
    const options = new Set<string>();
    const piece = (word: string, pos: number): string => {
        const read = evalWord(word, view, pos, false, true, UNREAD_EXPANSION);
        pieces.push(read);
        return read.value;
    };
    const textOptions = SQL_TEXT_OPTIONS[cmd.name];
    const words = view.commandAt(cmd.pos!)?.argTexts;
    if (words && words.length >= cmd.args.length) {
        const own = words.slice(words.length - cmd.args.length);
        for (const { at, skip } of optionValuesAt(cmd.name, cmd.args, textOptions)) {
            const [word, before] = [own[at], cmd.args[at].slice(0, skip)];
            // Only a value of its own, or after a whole long name and `=`, is judged before the step's other checks.
            if (!begins && !optionsOnly && !(skip ? textOptions.includes(before.slice(0, -1)) : textOptions.includes(cmd.args[at - 1]))) continue;
            const quote = /^["']?/.exec(word)![0];
            const value = word.startsWith(quote + before) ? quote + word.slice(quote.length + skip) : word;
            const found = plainly(value, cmd.pos!);
            if (found) return found;
            if (begins) options.add(piece(value, cmd.pos!));
        }
    }
    const fromOptions = pieces.length;
    if (optionsOnly) {
        const unresolved = pieces.flatMap(p => p.unresolved);
        return unresolved.length && [...options].some(v => startsUnread(cmd, v)) ? unresolved[0] : null;
    }
    // A ${…} holding a quote, backtick or brace, or a backtick, in a heredoc body: where it ends is in doubt.
    const doubtful = (w: ExpandableWord) => /`|\$\{[^}]*["'{]/.test(w.plain);
    const stdin = (w: ExpandableWord, pos: number): string | null => {
        if (!begins) return plainly(w.word, pos);
        const read = evalWord(fed(w), view, pos, false, true, UNREAD_EXPANSION);
        if (read.unresolved.length && doubtful(w)) return read.unresolved[0];
        pieces.push(read);
        return null;
    };
    for (const w of cmd.stdinExpanded ?? []) {
        const found = stdin(w, cmd.pos!);
        if (found) return found;
    }
    // What echo or printf feeds the client through a pipe, and the output of any other program, which isn't traced.
    const readsStdin = cmd.name === 'psql'
        ? !cmd.args.some((a, i) => /^(?:-[A-Za-z]*[cf]|--command|--file)(?:=|$)/.test(a) && !(/^(?:-f|--file)$/.test(a) && cmd.args[i + 1] === '-'))
        : snowReadsStdin(cmd.args.slice(1));
    const printed: string[][] = [];
    const stack = [script.pipedInto.get(cmd.pos!) ?? cmd.pipedInput].filter((p): p is PipedInput => !!p);
    const seen = new Set<PipedInput>();
    while (stack.length && seen.size < PIPE_NESTING_MAX) {
        const node = stack.pop()!;
        if (seen.has(node)) continue;
        seen.add(node);
        if (readsStdin && node.opaque?.length) return `the output of ${node.opaque[0]}`;
        for (const emitter of node.emitters ?? []) {
            const texts = emitter.pos === undefined ? undefined : view.commandAt(emitter.pos)?.argTexts;
            const words = texts?.slice(texts.length - emitter.args.length) ?? [];
            if (!begins) {
                for (const t of words) {
                    const found = plainly(t, emitter.pos!);
                    if (found) return found;
                }
                continue;
            }
            if (emitter.name === 'echo' || emitter.name === 'printf') {
                // echo's and printf's words are SQL only together, as they print them; cat's and tee's name files.
                const read = words.map(t => evalWord(t, view, emitter.pos!, false, true, UNREAD_EXPANSION));
                const args = read.map(r => r.value);
                const from = args.findIndex(a => !(emitter.name === 'echo' ? /^-[neE]+$/ : /^--$/).test(a));
                const operands = from < 0 ? [] : args.slice(from);
                const text = operands.join(' ');
                pieces.push({ value: '', unresolved: read.flatMap(r => r.unresolved) });
                printed.push(emitter.name === 'echo' ? [text, renderEscapes(text)] : [renderPrintf(operands)]);
            }
            for (const w of emitter.stdinExpanded ?? []) {
                const found = emitter.pos === undefined ? null : stdin(w, emitter.pos);
                if (found) return found;
            }
        }
        stack.push(...node.from ?? [], ...node.textFrom ?? []);
    }
    const unresolved = pieces.flatMap(p => p.unresolved);
    if (!unresolved.length) return null;
    // psql runs each -c, and snow each -q, as a command of its own; what stdin holds is read as one text. A command
    // can be traced twice, once against the line and once against its substitution.
    const stdinTexts = [...new Set(pieces.slice(fromOptions).map(p => p.value).filter(Boolean))];
    const readings = [...[...options].map(v => [v]), ...(printed.length ? printed.flatMap(variants => variants.map(v => [...stdinTexts, v])) : [stdinTexts])];
    return readings.some(texts => texts.length && startsUnread(cmd, texts.join(';\n'))) ? unresolved[0] : null;
}

/** Whether a psql or snow step is held only for SQL the shell fills in, and that SQL is in -c or -q. */
function unreadOptionSql(cmd: ResolvedCommand, reason: string): boolean {
    const dialect = cmd.name === 'psql' ? 'PostgreSQL' : 'Snowflake';
    // The early refusal's own reading, in every spelling of -c and -q, before one that other input can answer first.
    const early = unreadSqlExpansion(cmd, false, true);
    if (early !== null && reason === unreadSqlReason(dialect, early)) return true;
    const unread = unreadSqlExpansion(cmd);
    return unread !== null && reason === unreadSqlReason(cmd.name === 'psql' ? 'PostgreSQL' : 'Snowflake', unread) && unreadSqlExpansion(cmd, true, true) !== null;
}

/** The values psql variables hold, set by -v/--set or `\set`: a `:name` in the input runs one as SQL. */
function psqlVariableValues(cmd: ResolvedCommand, texts: string[]): string[] {
    const values = psqlArgAssignments(cmd.args).map(v => v.slice(v.indexOf('=') + 1)).filter(Boolean);
    for (const t of texts) for (const m of t.matchAll(/\\set[ \t]+\S+[ \t]+([^\n]*)/g)) values.push(m[1].replace(/^(['"])([\s\S]*)\1$/, '$2'));
    return values;
}

/** psql backslash commands that write: `\copy … FROM` loads a table, and `\gexec` runs each value a query returns as SQL. */
function psqlMetaWrite(text: string): DestructiveMatch | null {
    // A comment or string literal that mentions a meta-command runs nothing, so only what the skeleton keeps counts.
    const skeleton = metaSkeleton(text).split('\n');
    for (const [i, line] of text.split('\n').entries()) {
        if (!skeleton[i]?.includes('\\')) continue;
        if (/\\gexec\b/.test(line)) return { pattern: '\\gexec', statement: oneLine(line).slice(0, STATEMENT_PREVIEW_CHARS) };
        // \lo_import stores a file as a large object; \lo_unlink deletes one.
        const lo = /\\(lo_import|lo_unlink)\b/i.exec(line);
        if (lo) return { pattern: `\\${lo[1].toLowerCase()}`, statement: oneLine(line).slice(0, STATEMENT_PREVIEW_CHARS) };
        const copy = /^\s*\\copy\s+([\s\S]*)$/i.exec(line);
        if (!copy) continue;
        let rest = copy[1];
        if (rest.startsWith('(')) {
            let depth = 0;
            let i = 0;
            for (; i < rest.length; i++) {
                if (rest[i] === '(') depth++;
                else if (rest[i] === ')' && --depth === 0) break;
            }
            rest = rest.slice(i + 1);
        } else {
            // A table name may be quoted, spaces and all, and schema-qualified.
            rest = rest.replace(/^(?:"(?:[^"]|"")*"|[^\s(."]+)(?:\.(?:"(?:[^"]|"")*"|[^\s(."]+))*\s*(?:\([^)]*\))?/, '');
        }
        if (/^\s*from\b/i.test(rest)) return { pattern: '\\copy FROM', statement: oneLine(line).slice(0, STATEMENT_PREVIEW_CHARS) };
    }
    return null;
}

/** The first write a psql or snow step makes, or null when every statement only reads. */
function firstSqlWrite(cmd: ResolvedCommand, texts: string[]): DestructiveMatch | null {
    if (cmd.name === 'psql') texts = [...texts, ...psqlVariableValues(cmd, texts)];
    if (cmd.name === 'psql') {
        for (const text of texts) {
            const meta = psqlMetaWrite(text);
            if (meta) return meta;
        }
    }
    for (const { text, exact } of sqlReadings(cmd, texts)) {
        const st = writeStatements(text)[0];
        if (st) return { pattern: st.pattern, statement: oneLine(st.statement).slice(0, STATEMENT_PREVIEW_CHARS) };
        if (!exact) {
            // Snow may lex this text differently from the scanner (a `$` inside a name opens no quote for snow), so it is
            // also read with only quotes and comments blanked.
            const loose = text.replace(/'(?:[^'\\]|\\[\s\S]|'')*'|"(?:[^"]|"")*"|--[^\n]*|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, m => ' '.repeat(m.length));
            for (const segment of loose.split(';')) {
                for (const { body, isCTE } of decomposeSqlSegment(segment)) {
                    const label = checkWriteBody(body, isCTE, false);
                    if (label) return { pattern: label, statement: oneLine(segment).slice(0, STATEMENT_PREVIEW_CHARS) };
                }
            }
        }
    }
    return null;
}

/** Why a snow command other than `snow sql` writes or sends data out, or null. */
// The options snow stage copy and snow git copy take, from the Snowflake CLI reference: the ones that take a value.
const SNOW_COPY_VALUE_OPTIONS = new Set(['--parallel', '--connection', '-c', '--environment', '--host', '--port', '--protocol', '--account',
    '--accountname', '--user', '--username', '--password', '--authenticator', '--workload-identity-provider', '--private-key-file',
    '--private-key-path', '--token', '--token-file-path', '--database', '--dbname', '--schema', '--schemaname', '--role', '--rolename',
    '--warehouse', '--mfa-passcode', '--diag-log-path', '--diag-allowlist-path', '--oauth-client-id', '--oauth-client-secret',
    '--oauth-authorization-url', '--oauth-token-request-url', '--oauth-redirect-uri', '--oauth-scope', '--secondary-roles', '--format',
    '--decimal-precision']);
const SNOW_COPY_BARE_OPTIONS = new Set(['--overwrite', '--no-overwrite', '--recursive', '--no-recursive', '--auto-compress',
    '--no-auto-compress', '--refresh', '--no-refresh', '--temporary-connection', '-x', '--enable-diag', '--oauth-disable-pkce',
    '--oauth-enable-refresh-tokens', '--oauth-enable-single-use-refresh-tokens', '--client-store-temporary-credential',
    '--server-session-keep-alive', '--verbose', '-v', '--debug', '--silent', '--enhanced-exit-codes']);

/** A copy's source and destination, past its options; null when an option is one the reference doesn't list. */
function snowCopyOperands(args: string[]): string[] | null {
    const operands: string[] = [];
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === '--') { operands.push(...args.slice(i + 1)); break; }
        if (!a.startsWith('-') || a === '-') { operands.push(a); continue; }
        const name = a.startsWith('--') ? a.split('=')[0] : a.slice(0, 2);
        if (SNOW_COPY_BARE_OPTIONS.has(name) && name === a) continue;
        if (!SNOW_COPY_VALUE_OPTIONS.has(name)) return null;
        // -cprod and --connection=prod carry their value; otherwise it is the next word.
        if (name === a) i++;
    }
    return operands;
}

function snowCommandReason(args: string[]): string | null {
    const [group, sub] = args;
    const onStage = (p: string | undefined) => !!p && /^(?:@|snow:\/\/)/.test(p);
    if ((group === 'stage' || group === 'git') && sub === 'copy') {
        const operands = snowCopyOperands(args.slice(2));
        if (!operands || operands.length !== 2) return `snow ${group} copy takes options the guard doesn't read, so which way it copies can't be told: ${SQL_WRITE}.`;
        const [from, to] = operands;
        if (onStage(to)) return `snow ${group} copy writes to a stage: ${SQL_WRITE}.`;
        if (onStage(from)) return `${SQL_EGRESS}: snow ${group} copy downloads stage files out of the account.`;
        return null;
    }
    if ((group === 'stage' || group === 'git') && sub === 'execute') return `snow ${group} execute runs SQL files from a stage, which the guard can't read: ${SQL_WRITE}.`;
    if ((group === 'stage' && ['create', 'drop', 'remove'].includes(sub)) || (group === 'git' && ['setup', 'drop', 'fetch'].includes(sub)) || (group === 'object' && ['create', 'drop'].includes(sub))) {
        return `snow ${group} ${sub} changes a Snowflake object: ${SQL_WRITE}.`;
    }
    return null;
}

/** The object a write statement names, as Snowflake identifiers, with its kind; null when it names none the guard reads. */
function writeTarget(statement: string): { kind: string; parts: string[] } | null {
    const s = oneLine(statement.slice(0, STATEMENT_MAX_CHARS));
    const name = SNOW_OBJECT_NAME;
    const kinds = String.raw`((?:(?:SECURE|TRANSIENT|EXTERNAL|MATERIALIZED|DYNAMIC|ICEBERG|HYBRID|RECURSIVE)\s+)*(?:FILE\s+FORMAT|\w+))`;
    const end = String.raw`(?:\s|\(|$)`;
    const m = s.match(new RegExp(String.raw`^INSERT\s+(?:OVERWRITE\s+)?INTO()\s+${name}${end}`, 'i'))
        ?? s.match(new RegExp(String.raw`^UPDATE()\s+(?:ONLY\s+)?${name}\s`, 'i'))
        ?? s.match(new RegExp(String.raw`^COPY\s+INTO()\s+${name}${end}`, 'i'))
        ?? s.match(new RegExp(String.raw`^CREATE\s+(?:OR\s+REPLACE\s+)?${kinds}\s+(?:IF\s+NOT\s+EXISTS\s+)?${name}${end}`, 'i'))
        ?? s.match(new RegExp(String.raw`^(?:ALTER|DROP|UNDROP)\s+${kinds}\s+(?:IF\s+EXISTS\s+)?${name}${end}`, 'i'))
        ?? s.match(new RegExp(String.raw`^COMMENT\s+(?:IF\s+EXISTS\s+)?ON\s+${kinds}\s+${name}\s+IS\b`, 'i'));
    if (!m) return null;
    const parts = snowObjectParts(m[2]);
    if (!parts) return null;
    const kind = (m[1] || 'table').toLowerCase().replace(/\s+/g, ' ').replace(/^(?:(?:secure|transient|external|materialized|dynamic|iceberg|hybrid|recursive) )+/, '');
    return { kind, parts };
}

function snowObjectParts(name: string): string[] | null {
    const parts = name.match(/"(?:[^"]|"")+"|[^.]+/g)?.map(snowflakeIdentifier) ?? [];
    if (parts.some(p => p === null)) return null;
    return parts as string[];
}

/** True when a statement's target is a schema, or an object in a schema, named fully inside one of the `allowed` databases. */
function inDevDatabase(target: { kind: string; parts: string[] }, allowed: Set<string>): boolean {
    const needed = target.kind === 'schema' ? 2 : target.kind === 'database' ? 0 : 3;
    return needed !== 0 && target.parts.length === needed && allowed.has(target.parts[0]);
}

const SNOW_SECOND_NAME = new RegExp(String.raw`^${SNOW_OBJECT_NAME}(?=\s|$)`);
const STREAM_SOURCE = /\s(?:ON\s+(?:(?:(?:EXTERNAL|DYNAMIC|ICEBERG|EVENT)\s+)?TABLE|VIEW|STAGE)|CLONE)\s+/i;
const ALTER_DESTINATION = /\b(?:SWAP\s+WITH|RENAME\s+TO)\b\s*/i;

function devStatementTargets(st: FoundStatement, target: { kind: string; parts: string[] }, allowed: Set<string>): boolean {
    if (!inDevDatabase(target, allowed)) return false;
    // Creating the first stream can enable change tracking on its source.
    const stream = target.kind === 'stream' && /^CREATE\b/i.test(st.skeleton);
    const clause = stream ? STREAM_SOURCE.exec(st.skeleton) : /^ALTER\b/i.test(st.skeleton) && ALTER_DESTINATION.exec(st.skeleton);
    if (!clause) return !stream;
    const rest = st.text.slice(clause.index + clause[0].length);
    const name = SNOW_SECOND_NAME.exec(rest)?.[1];
    if (!name || (!stream && name.length !== rest.length)) return false;
    const parts = snowObjectParts(name);
    return parts !== null && inDevDatabase({ kind: target.kind, parts }, allowed);
}

const DBT_WRITE_SUBCOMMANDS = new Set(['run', 'build', 'seed', 'snapshot', 'clone', 'retry', 'run-operation']);
// dbt's global options (dbt-core cli/main.py global_flags, params.py) that take a value; the subcommand-only ones that
// dbt also accepts there are kept for older versions.
const DBT_GLOBAL_VALUE_FLAGS = new Set(['--defer-state', '--deprecated-favor-state', '--deprecated-state', '--indirect-selection',
    '--log-file-max-bytes', '--log-format', '--log-format-file', '--log-level', '--log-level-file', '--log-path', '--partial-parse-file-path',
    '--printer-width', '--profile', '--record-timing-info', '-r', '--state', '--target', '-t', '--warn-error-options', '--profiles-dir',
    '--project-dir', '--target-path']);
const DBT_GLOBAL_BARE_FLAGS = new Set(['-d', '-x', '-q', '-V', '-v', '--version', '--warn-error', ...['cache-selected-only', 'debug', 'defer',
    'fail-fast', 'favor-state', 'log-cache-events', 'macro-debugging', 'partial-parse', 'partial-parse-file-diff', 'populate-cache', 'print',
    'quiet', 'send-anonymous-usage-stats', 'single-threaded', 'show-all-deprecations', 'static-parser', 'use-colors', 'use-colors-file',
    'use-experimental-parser', 'version-check', 'write-json', 'use-fast-test-edges', 'upload-to-artifacts-ingest-api', 'show-resource-report']
    .flatMap(f => [`--${f}`, `--no-${f}`]), '--deprecated-print', '--deprecated-no-print']);
export const DBT_WRITE = 'writes to its dbt target, which is not proven dev';

/**
 * The dbt subcommand a step runs, past dbt's own options. Past an option the guard doesn't know, whose value could be
 * the next word, the first word that names a writing subcommand is taken, so the step keeps its card.
 */
function dbtSubcommand(args: string[]): string | undefined {
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (!a.startsWith('-')) return a;
        const name = a.split('=')[0];
        if (DBT_GLOBAL_BARE_FLAGS.has(a)) continue;
        if (DBT_GLOBAL_VALUE_FLAGS.has(name)) {
            if (name === a) i++;
            continue;
        }
        // -tprod, -rfile: a short value option with its value attached.
        if (/^-[tr]./.test(a)) continue;
        return args.slice(i + 1).find(w => DBT_WRITE_SUBCOMMANDS.has(w) || w === 'test');
    }
    return undefined;
}

/** The target a dbt step names: the last --target, -t, --target= or -t<name>, as click takes the last. */
function dbtTargetFlag(args: string[]): string | undefined {
    let target: string | undefined;
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if ((a === '--target' || a === '-t') && i + 1 < args.length) target = args[++i];
        else if (a.startsWith('--target=')) target = a.slice('--target='.length);
        else if (/^-t[^-]/.test(a)) target = a.slice(2);
    }
    return target;
}

/**
 * A dbt step, including one a Python runner starts (`uv run dbt …`); null for any other step. `bare`: nothing but the
 * runner's `run` comes before dbt, so no runner option (a directory, an env file) changes where it runs or what it reads.
 */
function dbtCommandOf(cmd: ResolvedCommand): (ResolvedCommand & { bare: boolean }) | null {
    // dbt lets one-letter options that take no value share a word with the option after them: `-xt prod` is `-x -t prod`.
    const apart = (args: string[]) => args.flatMap(a => (m => m ? [...m[1]].map(o => `-${o}`).concat(m[2] ? `-${m[2]}` : []) : [a])(/^-([dfhqvVx]+)([a-zA-Z].*)?$/.exec(a)));
    if (cmd.name === 'dbt') return { ...cmd, args: apart(cmd.args), bare: true };
    if (!INTERPRETER_RUNNERS.has(cmd.name)) return null;
    const run = cmd.args.indexOf('run');
    const at = cmd.args.findIndex((a, i) => i > run && /(?:^|\/)dbt$/.test(a));
    return run >= 0 && at > run ? { ...cmd, name: 'dbt', args: apart(cmd.args.slice(at + 1)), bare: run === 0 && at === 1 && cmd.args[1] === 'dbt' } : null;
}

/**
 * The profiles.yml a dbt step run from `cwd` reads, found apart from its project as dbt finds it: --profiles-dir (the
 * last given), then DBT_PROFILES_DIR, then a profiles.yml in the working directory, then ~/.dbt through HOME.
 */
function dbtProfilesFile(cmd: ResolvedCommand, cwd: string): string {
    const named = lastFlag(cmd.args, ['--profiles-dir'])
        ?? cmd.env?.find(e => e.startsWith('DBT_PROFILES_DIR='))?.slice('DBT_PROFILES_DIR='.length) ?? process.env.DBT_PROFILES_DIR;
    if (named) return join(pathResolve(cwd, expandPath(named)), 'profiles.yml');
    if (existsSync(join(cwd, 'profiles.yml'))) return join(cwd, 'profiles.yml');
    return join(process.env.HOME || homedir(), '.dbt', 'profiles.yml');
}

/** The project a dbt step run from `dir` uses: --project-dir (the last given) or DBT_PROJECT_DIR from there, else the nearest one up. */
function dbtProjectDir(cmd: ResolvedCommand, dir: string): string {
    const named = lastFlag(cmd.args, ['--project-dir']) ?? process.env.DBT_PROJECT_DIR;
    return named ? pathResolve(dir, expandPath(named)) : dbtProjectRoot(dir) ?? dir;
}

/** The nearest directory from `dir` up that holds a dbt_project.yml, as dbt finds its project; null when none does. */
function dbtProjectRoot(dir: string): string | null {
    for (let d = dir; ; d = dirname(d)) {
        if (existsSync(join(d, 'dbt_project.yml'))) return d;
        if (dirname(d) === d) return null;
    }
}

/**
 * Whether a dbt test step may store its failures in tables. Any test, or the project, can turn store_failures on in
 * config the guard doesn't read, so only an explicit --no-store-failures rules it out.
 */
function dbtStoresFailures(cmd: ResolvedCommand): boolean {
    return !cmd.args.includes('--no-store-failures');
}

/** Whether the line exports a name `name` matches, or turns on allexport, before a step could inherit it. */
function exportsOnLine(cmd: ResolvedCommand, name: RegExp): boolean {
    const line = cmd.script?.command ?? '';
    if (/\bset\s+-\w*a|\bset\s+-o\s+allexport\b/.test(line)) return true;
    return [...line.matchAll(/\b(?:export|declare\s+-\w*x\w*|typeset\s+-\w*x\w*)\s+([^;&|\n]*)/g)]
        .some(m => m[1].replace(/["'\\]/g, '').split(/\s+/).some(w => name.test(w.split('=')[0])));
}

/** The value Click keeps for a repeated option: the last. */
function lastFlag(args: string[], names: string[]): string | undefined {
    return flagValues(args, names).at(-1);
}

/**
 * The dbt target a step writes to and that output's database, read from the default profiles file; null when any part
 * can't be read, or when the line can move the database: another profiles file, a dbt variable or environment setting
 * that names a database.
 */
function dbtTargetDatabase(cmd: ResolvedCommand, dir: string): { target: string; database: string; account?: string } | null {
    const yaml = (globalThis as { Bun?: { YAML?: { parse(text: string): unknown } } }).Bun?.YAML;
    if (!yaml) return null;
    // HOME moves where dbt finds ~/.dbt/profiles.yml, so it is read like a DBT_ setting.
    if ((cmd.env ?? []).some(e => /^(?:DBT_|HOME=)|DATABASE/i.test(e))) return null;
    // An export earlier on the line (or set -a) hands dbt a setting the step's own words don't show.
    if (exportsOnLine(cmd, /^(?:DBT_\w*|HOME)$/)) return null;
    if (flagValues(cmd.args, ['--vars']).some(v => /database|\bdb\b/i.test(v))) return null;
    const literal = (v: string | undefined) => v === undefined || !/[$`{}*?]/.test(v);
    const projectFlag = lastFlag(cmd.args, ['--project-dir']) ?? process.env.DBT_PROJECT_DIR;
    let targetFlag = dbtTargetFlag(cmd.args) ?? process.env.DBT_TARGET;
    let profileFlag = lastFlag(cmd.args, ['--profile']) ?? process.env.DBT_PROFILE;
    if (![projectFlag, targetFlag, profileFlag].every(literal)) return null;
    const project = dbtProjectDir(cmd, dir);
    // dbt retry reruns the saved invocation: its target, profile and full refresh come from run_results.json.
    if (dbtSubcommand(cmd.args) === 'retry') {
        const saved = dbtSavedRun(cmd, project);
        if (!saved || !['build', 'run', 'seed', 'snapshot', 'test', 'clone', 'compile'].includes(saved.which)) return null;
        if (saved.vars && /database|\bdb\b/i.test(JSON.stringify(saved.vars))) return null;
        targetFlag = typeof saved.target === 'string' ? saved.target : undefined;
        if (saved.profile !== undefined) profileFlag = typeof saved.profile === 'string' ? saved.profile : undefined;
        if (saved.profile !== undefined && profileFlag === undefined) return null;
    }
    const profile = profileFlag ?? readConfigFile(join(project, 'dbt_project.yml'))?.match(/^profile:\s*['"]?([\w.-]+)['"]?\s*(?:#.*)?$/m)?.[1];
    if (!profile) return null;
    // Only the staged ~/.dbt profiles file is trusted: any other the step would read (a flag, DBT_PROFILES_DIR, one in
    // the working directory) leaves the target unproven.
    const file = dbtProfilesFile(cmd, dir);
    if (file !== join(process.env.HOME || homedir(), '.dbt', 'profiles.yml')) return null;
    const text = readConfigFile(file);
    if (!text || text.includes('{{') || text.includes('{%')) return null;
    let doc: any;
    try {
        doc = yaml.parse(text);
    } catch {
        return null;
    }
    const entry = doc?.[profile];
    const target = targetFlag ?? entry?.target;
    const output = typeof target === 'string' ? entry?.outputs?.[target] : undefined;
    if (!output || typeof output !== 'object') return null;
    const { type, database, account } = output as { type?: unknown; database?: unknown; account?: unknown };
    if (type !== 'snowflake' || typeof database !== 'string' || !/^[A-Za-z_][A-Za-z0-9_$]*$/.test(database)) return null;
    return { target, database: database.toUpperCase(), ...(typeof account === 'string' ? { account } : {}) };
}

/**
 * How a dbt step is written so that it signs in as a verified dev login whatever its directory, environment or .env
 * holds: `pinned` when it is written so, `meant` when it isn't but, as far as it shows, would sign in as that login.
 * dbt refuses a second --target after the subcommand, and takes the profiles directory from the command line before
 * anything else. Null when a profile's output for the target is another login's, and for a retry, whose target is the
 * saved run's.
 */
function dbtDevLogin(cmd: ResolvedCommand): { user: string; words: string[]; pinned: boolean; meant: boolean } | null {
    const yaml = (globalThis as { Bun?: { YAML?: { parse(text: string): unknown } } }).Bun?.YAML;
    const scope = currentDevScope();
    const sub = dbtSubcommand(cmd.args);
    if (!yaml || !scope || !sub || sub === 'retry') return null;
    const file = join(process.env.HOME || homedir(), '.dbt', 'profiles.yml');
    let profiles: any[];
    try {
        profiles = Object.values(yaml.parse(readConfigFile(file) ?? '') as object);
    } catch {
        return null;
    }
    const flag = dbtTargetFlag(cmd.args);
    const target = flag ?? profiles[0]?.target;
    const users = new Set(profiles.map(p => p?.outputs?.[target]).filter(o => o !== undefined).map(output => {
        const { type, threads, query_tag, ...connection } = output ?? {};
        return scope.snowflake.find(e => type === 'snowflake' && trustedDevLogin(connection, file, e.login))?.login?.user;
    }));
    const [user] = users;
    if (users.size !== 1 || user === undefined) return null;
    const words = ['--target', target, sub, '--profiles-dir', dirname(file)];
    // The last --profiles-dir counts, so no later word may give another one, nor, beside a variable, any text on the line.
    const rest = cmd.args.slice(words.length);
    const others = rest.some(a => /[$`]/.test(a)) ? [...(cmd.script?.command ?? cmd.raw).matchAll(/--profiles-dir[ =]?["']?([^\s;&|()<>"']*)/g)].map(m => m[1]) : [];
    const pinned = words.every((w, i) => cmd.args[i] === w) && !rest.some(a => /^-(?:-[^=]*)?[$`]/.test(a))
        && [...flagValues(rest, ['--profiles-dir']), ...others].every(d => d === dirname(file));
    const steers = /^(?:HOME|DBT_(?:ENGINE_)?(?:TARGET|PROFILES_DIR))$/;
    // A folder the line doesn't show may hold a project that signs in with a profiles file of its own.
    const meant = !!sqlPathCandidates('.', cmd)?.every(d => dbtProfilesFile(cmd, d) === file)
        && (flag !== undefined || (process.env.DBT_TARGET === undefined && profiles.every(p => p?.target === target)))
        && !cmd.env?.some(e => steers.test(e.split('=')[0])) && !exportsOnLine(cmd, steers);
    return { user, words, pinned, meant };
}

/**
 * The arguments of the run a `dbt retry` replays, from run_results.json under --state or the target path, as RetryTask
 * reads them; null when that file can't be read, or DBT_STATE or the project's target-path could move it.
 */
function dbtSavedRun(cmd: ResolvedCommand, project: string): Record<string, any> | null {
    if (process.env.DBT_STATE !== undefined || /^target-path\s*:/m.test(readConfigFile(join(project, 'dbt_project.yml')) ?? '')) return null;
    const statePath = lastFlag(cmd.args, ['--state']) ?? lastFlag(cmd.args, ['--target-path']) ?? process.env.DBT_TARGET_PATH ?? 'target';
    if (/[$`{}*?]/.test(statePath)) return null;
    try {
        const saved = JSON.parse(readConfigFile(join(pathResolve(project, statePath), 'run_results.json')) ?? '')?.args;
        return saved && typeof saved === 'object' ? saved : null;
    } catch {
        return null;
    }
}

/** The Snowflake CLI's connections file, which it finds through HOME, as Python's expanduser does. */
const snowConnectionsFile = () => join(process.env.HOME || homedir(), '.snowflake', 'connections.toml');

/** A Snowflake CLI connection's section of ~/.snowflake/connections.toml; null when it can't be read. */
function snowConnectionSection(name: string): Record<string, unknown> | null {
    const toml = (globalThis as { Bun?: { TOML?: { parse(text: string): unknown } } }).Bun?.TOML;
    try {
        const section = (toml?.parse(readFileSync(snowConnectionsFile(), 'utf-8')) as Record<string, unknown> | undefined)?.[name];
        return section && typeof section === 'object' && !Array.isArray(section) ? section as Record<string, unknown> : null;
    } catch {
        return null;
    }
}

/** The account a Snowflake CLI connection names in ~/.snowflake/connections.toml; null when it can't be read. */
function snowConnectionAccount(name: string): string | null {
    const account = snowConnectionSection(name)?.account;
    return typeof account === 'string' ? account : null;
}

const accountKey = (a: string) => a.trim().toUpperCase().replace(/\.SNOWFLAKECOMPUTING\.COM$/, '');

/**
 * The listed dev database a dbt step builds in, when every directory it may run from resolves its target to one.
 * dbt writes each model into the target's database unless the project sends it elsewhere, which this doesn't read.
 */
function dbtDevTarget(cmd: ResolvedCommand, dirs: string[] | null, steps: ResolvedCommand[] = []): string | null {
    const scope = currentDevScope();
    if (!scope || !dirs?.length) return null;
    const dev = new Set(scope.snowflake.flatMap(e => e.databases.map(d => d.toUpperCase())));
    // dbt refuses to run outside a project, so a directory the step may run in that holds none writes nothing, unless
    // the line could put a project there first.
    const projectFile = /(?:^|\/)(?:dbt_project|profiles)\.yml$/;
    const mayPlaceProject = steps.some(s => (/^(?:mv|ln|rsync|tar|bsdtar|unzip|7z)$/.test(s.name))
        || (/^(?:cp|install)$/.test(s.name) && s.args.some(a => /^-[A-Za-z]*[rRa]|^--(?:recursive|archive)$/.test(a)))
        || (s.name === 'git' && s.args.some(a => /^(?:clone|worktree|checkout|switch|restore|reset|pull|merge|stash|rebase|cherry-pick|am|apply)$/.test(a)))
        || (s.name === 'dbt' && s.args[0] === 'init')
        || s.args.some(a => projectFile.test(a)))
        || (cmd.script?.writes ?? []).some(w => projectFile.test(w.target));
    const projectFlag = lastFlag(cmd.args, ['--project-dir']) ?? process.env.DBT_PROJECT_DIR;
    const live = projectFlag || mayPlaceProject ? dirs : dirs.filter(d => dbtProjectRoot(d) !== null);
    if (!live.length) return null;
    // A database name is dev only in the account a listed entry is on: its connection's account, or one the entry names.
    const devIn = (t: { database: string; account?: string }) => t.account !== undefined && scope.snowflake.some(e =>
        e.databases.some(d => d.toUpperCase() === t.database)
        && [snowConnectionAccount(e.connection), ...(e.dbtAccounts ?? [])].some(a => a !== null && accountKey(a) === accountKey(t.account!)));
    let found: string | null = null;
    for (const dir of live) {
        const t = dbtTargetDatabase(cmd, dir);
        const here = t && `dbt target ${t.target}, database ${t.database}`;
        if (!t || !dev.has(t.database) || !devIn(t) || (found !== null && found !== here)) return null;
        found = here;
    }
    return found;
}

const PG_RESTORE_VALUE_LETTERS = 'dfFjLnNPStTIhpU';
const PG_RESTORE_FLAG_LETTERS = 'lsvVxacCeOwW1?';
const PG_RESTORE_LONG_VALUES = new Set(['--dbname', '--host', '--port', '--username', '--file', '--format', '--jobs', '--use-list', '--schema',
    '--exclude-schema', '--function', '--superuser', '--table', '--trigger', '--index', '--role', '--section', '--exclude-database']);
const PG_RESTORE_SHORT_NAMES: Record<string, string> = { d: '--dbname', h: '--host', p: '--port', U: '--username', f: '--file', l: '--list', c: '--clean' };

/** pg_restore's options as [option, value] pairs, long names spelled out; null when one can't be placed. */
function pgRestoreOptions(args: string[]): Array<[string, string | undefined]> | null {
    const out: Array<[string, string | undefined]> = [];
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a.startsWith('--')) {
            const eq = a.indexOf('=');
            const name = eq < 0 ? a : a.slice(0, eq);
            out.push([name, PG_RESTORE_LONG_VALUES.has(name) ? (eq < 0 ? args[++i] : a.slice(eq + 1)) : undefined]);
            continue;
        }
        if (a.length > 1 && a.startsWith('-')) {
            for (let j = 1; j < a.length; j++) {
                const name = PG_RESTORE_SHORT_NAMES[a[j]] ?? `-${a[j]}`;
                if (PG_RESTORE_FLAG_LETTERS.includes(a[j])) {
                    out.push([name, undefined]);
                    continue;
                }
                if (!PG_RESTORE_VALUE_LETTERS.includes(a[j])) return null;
                out.push([name, j + 1 < a.length ? a.slice(j + 1) : args[++i]]);
                break;
            }
        }
    }
    return out;
}

/** Whether a pg_restore step writes into a database: it does when it connects (-d), not when it lists or prints the script. */
function pgRestoreWrites(args: string[]): boolean {
    if (['--help', '-?', '--version', '-V'].includes(args[0])) return false;
    const opts = pgRestoreOptions(args);
    if (opts === null) return true;
    return opts.some(([o]) => o === '--dbname') && !opts.some(([o]) => o === '--list');
}

/** The host and port a pg_restore step connects to, for the listed-dev check; null when the database is a connection string. */
function pgRestoreTarget(args: string[]): { host?: string; port?: string; noPsqlrc: boolean } | null {
    const opts = pgRestoreOptions(args);
    if (!opts) return null;
    const last = (o: string) => opts.filter(([n]) => n === o).pop()?.[1];
    const db = last('--dbname');
    if (db === undefined || db.includes('=') || /^postgres(?:ql)?:\/\//.test(db)) return null;
    return { host: last('--host'), port: last('--port'), noPsqlrc: true };
}

// scratch-pg url prints the scratch server's address from its state file without checking what listens there now, so
// restoring through it names nothing proven.
const PG_RESTORE_UNNAMED = "this pg_restore writes into a database the guard can't name, through a variable or libpq's defaults, so it is refused instead of sent for approval. Write the server out in the command and keep the password out of it: -h <host> -p <port> -U <user> -d <db>, with the password in ~/.pgpass or PGPASSWORD=\"$VAR\". That goes to a person for approval, unless it is a listed dev database. For a scratch Postgres, write out the host, port, user and database that `scratch-pg url <db>` prints, on a line with no variables or substitutions: it then runs without approval when scratch-pg's cluster is what listens there, and goes to a person for approval otherwise.";

/** For a pg_restore that writes: a refusal when the line doesn't write out the server it reaches, as unresolvedPgTargetFix does for psql. */
function unresolvedPgRestoreTargetFix(cmd: ResolvedCommand): string | null {
    if (cmd.name !== 'pg_restore' || !pgRestoreWrites(cmd.args)) return null;
    // Only the connection's own words need be literal: a variable archive file names no server, but a variable -d can
    // hold a connection string that overrides -h.
    const literal = (v: string) => !/[$`\\]/.test(v);
    if ((pgRestoreOptions(cmd.args) ?? []).some(([o, v]) => o === '--dbname' && v !== undefined && !literal(v))) return PG_RESTORE_UNNAMED;
    for (const assignment of cmd.env ?? []) {
        const m = assignment.match(/^PGHOST(?:ADDR)?=(.+)$/);
        if (m && literal(m[1])) return null;
    }
    for (const [option, value] of pgRestoreOptions(cmd.args) ?? []) {
        if (value === undefined || !literal(value)) continue;
        if (option === '--host' && value) return null;
        if (option === '--dbname' && (value.match(PG_URI_HOSTS_RE)?.[1] || [...value.matchAll(PG_CONNINFO_HOST_RE)].length)) return null;
    }
    return PG_RESTORE_UNNAMED;
}

/**
 * For a snow step that writes: a refusal when its connection can't be mapped, because it names none (snow's default
 * connection, which config and the environment choose) or names it through an expansion.
 */
function unresolvedSnowConnectionFix(cmd: ResolvedCommand, reason: string): string | null {
    // Whatever the reason a snow sql step is held, a connection the guard can't name can't go to an approver.
    if (cmd.name !== 'snow' || cmd.args[0] !== 'sql' || !reason) return null;
    const written = writtenArgs(cmd);
    let named: string | null = null;
    for (let i = 1; i < cmd.args.length; i++) {
        const a = cmd.args[i];
        if (a === '-x' || a === '--temporary-connection') return null;
        const m = /^(?:-c|--connection)(?:=([\s\S]*))?$/.exec(a) ?? /^-c([\s\S]+)$/.exec(a);
        if (!m) continue;
        const at = m[1] === undefined ? i + 1 : i;
        if (at >= cmd.args.length) return null;
        const word = written?.[at] ?? cmd.args[at];
        named = isLiteralShellWord(word) ? (m[1] ?? cmd.args[at]) : '';
        if (at > i) i++;
    }
    if (named) return null;
    const why = named === null
        ? "names no connection, so it runs on snow's default one, which its config and environment choose"
        : "takes its connection from an expansion the guard can't read";
    return `${reason}: this snow step ${why}, so the guard can't tell which account and login it writes with, and it is refused instead of sent for approval. Write the connection out: snow sql -c <connection> …. A listed dev connection then runs without approval, and any other goes to a person for approval.`;
}

/** What a write statement does, for its card. */
function writeEffect(st: { pattern: string; text: string }, dialect: string, held = false): SqlEffect {
    const target = writeTarget(st.text);
    const object = target ? target.parts.join('.') : null;
    return {
        title: `${st.pattern} in ${dialect}${object ? ` ${object}` : ''}`,
        effect: held ? `Runs ${st.pattern}${object ? ` on ${code(object)}` : ''}: ${code(clip(oneLine(st.text), 160))}.`
            : `Runs ${st.pattern}${object ? ` on ${code(object)}` : ''}, on a target the guard can't prove is dev: ${code(clip(oneLine(st.text), 160))}.`,
        plain: `Changes ${object ? code(object) : 'data'} with ${st.pattern}`,
        note: held ? '(held for how the step is written)' : "(a target the guard can't prove is dev)",
    };
}

/** The egress rule whose label a reason or match names. */
function egressRule(text: string): EgressRule | undefined {
    return [...SQL_EGRESS_PATTERNS, ...SQL_EGRESS_LEADS].find(r => text === r.label || text.includes(`(${r.label})`));
}

/** Each statement in the texts that sends data out, once, in order: every one is named, not only the first. */
function egressEffectsIn(texts: string[], dialect: string): SqlEffect[] {
    const sentOut = new Set<string>();
    const out: SqlEffect[] = [];
    for (const text of texts) {
        for (const seg of [{ text }, ...sqlStatements(text)]) {
            const hit = egressIn(seg.text);
            if (!hit || hit === 'unreadable' || sentOut.has(oneLine(hit.statement))) continue;
            sentOut.add(oneLine(hit.statement));
            out.push(egressEffect({ pattern: hit.pattern, text: hit.statement }, dialect));
        }
    }
    return out;
}

/**
 * The strongest undo a card's statements leave: their own when every one names one, else none for data that has left
 * when any statement sends it out; null when neither applies and the dialect's usual answer stands.
 */
function cardUndo(effects: SqlEffect[], egress: SqlEffect[], place: string): { undo: string; loss: string } | null {
    if (effects.length > 0 && effects.every(e => e.undo)) {
        return { undo: [...new Set(effects.map(e => e.undo!))].join(' '), loss: [...new Set(effects.map(e => e.loss).filter(Boolean))].join('; ') };
    }
    const sent = egress.find(e => !e.undo);
    return sent ? { undo: `none for data that has left the ${place}; it can't be called back.`, loss: sent.loss ?? `data that has left the ${place} can't be called back` } : null;
}

/** What a statement that sends data out does, for its card. */
function egressEffect(hit: { pattern: string; text: string }, dialect: string): SqlEffect {
    const rule = egressRule(hit.pattern);
    const does = rule?.effect ?? 'Sends data out of the account';
    return {
        title: rule?.title?.replace('{dialect}', dialect) ?? `Send ${dialect} data out of the account (${hit.pattern})`,
        effect: `${does} (${hit.pattern}): ${code(clip(oneLine(hit.text), 160))}.`,
        plain: `${does} (${hit.pattern})`,
        loss: rule?.loss ?? "data that has left the account can't be called back",
        undo: rule?.undo,
    };
}

/** The condition after a statement's own WHERE (not one inside parentheses), as written, up to RETURNING. */
function topLevelWhere(text: string, skeleton: string): string | null {
    let depth = 0;
    let flat = '';
    for (let i = 0; i < skeleton.length; i++) {
        const c = skeleton[i];
        if (c === '(') depth++;
        flat += depth > 0 ? ' ' : c;
        if (c === ')' && depth > 0) depth--;
    }
    const where = /\bWHERE\b/i.exec(flat);
    if (!where) return null;
    const returning = /\bRETURNING\b/i.exec(flat.slice(where.index));
    const condition = oneLine(text.slice(where.index + where[0].length, returning ? where.index + returning.index : text.length));
    return condition || null;
}

const SQL_OBJECT = String.raw`([^\s;(]+)`;

/** The WHERE condition the other readings of the input give this same UPDATE or DELETE on `table`, when they agree. */
type WhereElsewhere = (verb: 'UPDATE' | 'DELETE', table: string) => string | null;

interface SqlEffect {
    title: string;
    effect: string;
    plain: string;
    /** Follows the database in the plain sentence. */
    note?: string;
    /** Overrides the dialect's usual answer to what could be lost. */
    loss?: string;
    /** Overrides the card's Undo line when every statement on it has one. */
    undo?: string;
}

function sqlEffect(st: FoundStatement, dialect: string, whereElsewhere: WhereElsewhere): SqlEffect {
    const { pattern } = st;
    const s = oneLine(st.text.slice(0, STATEMENT_MAX_CHARS));
    const unsure = (verb: 'UPDATE' | 'DELETE', table: string, rows: string) => {
        const elsewhere = whereElsewhere(verb, table);
        return `${rows} The guard couldn't fully parse this statement, so it can't tell which rows, and the guard rule below may be misreading it.`
            + (elsewhere ? ` Read another way, it is limited to rows where ${code(clip(elsewhere, 160))}.` : '');
    };
    let m: RegExpMatchArray | null;
    if (pattern === 'DROP' && (m = s.match(new RegExp(String.raw`^DROP\s+(MATERIALIZED\s+VIEW|\w+)\s+(?:IF\s+EXISTS\s+)?` + SQL_OBJECT, 'i')))) {
        const kind = m[1].toLowerCase().replace(/\s+/g, ' ');
        const contents = kind === 'schema' || kind === 'database' ? ' and every table and view in it' : '';
        return {
            title: `Drop ${dialect} ${kind} ${m[2]}`,
            effect: `Deletes the ${kind} ${code(m[2])}${contents}, with all data.`,
            plain: `Deletes the ${kind} ${code(m[2])}${contents} and all its data`,
        };
    }
    if (pattern === 'TRUNCATE' && (m = s.match(new RegExp(String.raw`^TRUNCATE\s+(?:TABLE\s+)?(?:IF\s+EXISTS\s+)?` + SQL_OBJECT, 'i')))) {
        return { title: `Empty ${dialect} table ${m[1]}`, effect: `Deletes every row in ${code(m[1])}.`, plain: `Deletes every row of the table ${code(m[1])}` };
    }
    if (pattern === 'DELETE FROM' && (m = s.match(new RegExp(String.raw`^DELETE\s+FROM\s+` + SQL_OBJECT, 'i')))) {
        const title = `Delete rows from ${dialect} table ${m[1]}`;
        if (!st.parsed) {
            return { title, effect: unsure('DELETE', m[1], `Deletes rows in ${code(m[1])}.`), plain: `Deletes rows from the table ${code(m[1])}`, note: "(the guard couldn't tell which rows)" };
        }
        const where = topLevelWhere(st.text, st.skeleton);
        if (where) return { title, effect: `Deletes the rows in ${code(m[1])} where ${code(clip(where, 200))}.`, plain: `Deletes some rows from the table ${code(m[1])}` };
        return HAS_WHERE.test(st.skeleton)
            ? { title, effect: `Deletes rows in ${code(m[1])} chosen by a condition inside a subquery.`, plain: `Deletes rows from the table ${code(m[1])}` }
            : { title, effect: `Deletes every row in ${code(m[1])} (no WHERE clause).`, plain: `Deletes every row of the table ${code(m[1])}` };
    }
    if (pattern === 'CREATE OR REPLACE' && (m = s.match(new RegExp(String.raw`^CREATE\s+OR\s+REPLACE\s+((?:(?:TEMP|TEMPORARY|EXTERNAL|MATERIALIZED|TRANSIENT|SECURE)\s+)*\w+)\s+(?:IF\s+NOT\s+EXISTS\s+)?` + SQL_OBJECT, 'i')))) {
        const kind = m[1].toLowerCase().replace(/\s+/g, ' ');
        return /table/.test(kind)
            ? {
                title: `Replace ${dialect} ${kind} ${m[2]}`,
                effect: `If ${code(m[2])} already exists, it is dropped with all its rows and recreated from this statement.`,
                plain: `Replaces the table ${code(m[2])}, deleting every row it holds now`,
            }
            : {
                title: `Replace ${dialect} ${kind} ${m[2]}`,
                effect: `Overwrites the existing definition of ${kind} ${code(m[2])}.`,
                plain: `Replaces the ${kind} ${code(m[2])}`,
                loss: 'its old definition is lost unless it is saved somewhere else',
            };
    }
    if (pattern === 'INSERT OVERWRITE' && (m = s.match(new RegExp(String.raw`^INSERT\s+OVERWRITE\s+(?:INTO\s+)?(?:TABLE\s+)?` + SQL_OBJECT, 'i')))) {
        return {
            title: `Overwrite ${dialect} table ${m[1]}`,
            effect: `Deletes every row in ${code(m[1])} and replaces them with the query result.`,
            plain: `Replaces every row of the table ${code(m[1])}`,
        };
    }
    if (pattern === 'MERGE' && (m = s.match(new RegExp(String.raw`^MERGE\s+INTO\s+` + SQL_OBJECT, 'i')))) {
        return {
            title: `Merge into ${dialect} table ${m[1]}`,
            effect: `Inserts, updates or deletes rows in ${code(m[1])} as the MERGE rules say.`,
            plain: `Adds, changes or deletes rows in the table ${code(m[1])}`,
        };
    }
    if (pattern === 'ALTER ... DROP' && (m = s.match(new RegExp(String.raw`^ALTER\s+(\w+)\s+(?:IF\s+EXISTS\s+)?` + SQL_OBJECT + String.raw`[\s\S]*?\bDROP\s+((?:COLUMN|CONSTRAINT|PARTITION)\s+)?(?:IF\s+EXISTS\s+)?([^\s,;]+)`, 'i')))) {
        const what = `${(m[3] ?? '').toLowerCase()}${m[4]}`;
        return {
            title: `Drop ${what} from ${dialect} ${m[1].toLowerCase()} ${m[2]}`,
            effect: `Removes ${code(what)} from ${code(m[2])}; any data it held is deleted.`,
            plain: `Removes ${code(what)} and the data it holds from ${code(m[2])}`,
        };
    }
    if (pattern === 'UPDATE without WHERE' && (m = s.match(new RegExp(String.raw`^UPDATE\s+(?:ONLY\s+)?` + SQL_OBJECT, 'i')))) {
        return st.parsed
            ? {
                title: `Update every row in ${dialect} table ${m[1]}`,
                effect: `Rewrites every row in ${code(m[1])} (no WHERE clause).`,
                plain: `Changes every row of the table ${code(m[1])}`,
            }
            : {
                title: `Update rows in ${dialect} table ${m[1]}`,
                effect: unsure('UPDATE', m[1], `Changes rows in ${code(m[1])}.`),
                plain: `Changes rows in the table ${code(m[1])}`,
                note: "(the guard couldn't tell which rows)",
            };
    }
    if (pattern === 'DROP OWNED') {
        return {
            title: `Drop everything a ${dialect} role owns (DROP OWNED)`,
            effect: `Deletes every object the named roles own in this database, with its data, and revokes their privileges. With CASCADE, objects of other roles that depend on them go too: ${code(clip(s, 160))}.`,
            plain: 'Deletes the tables and other objects a role owns, with their data, and with CASCADE the objects that depend on them',
            loss: "the deleted tables and their data can't be recovered without a backup",
        };
    }
    if (PG_PRIVILEGE_LABELS.has(pattern)) {
        return {
            title: `Change ${dialect} roles or privileges (${pattern})`,
            effect: `Changes who can sign in, or what a role can read or change: ${code(clip(s, 160))}.`,
            plain: 'Changes who can sign in to the database, or what they can read or change',
            loss: 'a login, grant or owner stays in place until someone reverses it',
        };
    }
    return { title: `Run destructive ${dialect} SQL (${pattern})`, effect: `Runs a ${pattern} statement.`, plain: `Runs a ${pattern} statement that can delete or overwrite data` };
}

/** Every value of a flag, in `--flag value` and `--flag=value` forms. */
function flagValues(args: string[], names: string[]): string[] {
    const out: string[] = [];
    for (let i = 0; i < args.length; i++) {
        for (const name of names) {
            if (args[i] === name && i + 1 < args.length) out.push(args[i + 1]);
            else if (name.length > 2 && args[i].startsWith(`${name}=`)) out.push(args[i].slice(name.length + 1));
        }
    }
    return out;
}

function flagValue(args: string[], names: string[]): string | undefined {
    return flagValues(args, names)[0];
}

/** Values following a flag up to the next option: `--select a b c`. */
function flagList(args: string[], names: string[]): string[] {
    const out: string[] = [];
    for (let i = 0; i < args.length; i++) {
        for (const name of names) {
            if (args[i].startsWith(`${name}=`)) out.push(args[i].slice(name.length + 1));
            if (args[i] !== name) continue;
            for (let j = i + 1; j < args.length && !args[j].startsWith('-'); j++) out.push(args[j]);
        }
    }
    return out.flatMap(v => v.split(/[\s,]+/)).filter(Boolean);
}

function databaseParts(cmd: ResolvedCommand): Array<[string, string]> {
    const parts: Array<[string, string]> = [];
    if (cmd.name === 'snow') {
        // -cprod carries its connection attached.
        const conn = flagValue(cmd.args, ['-c', '--connection']) ?? cmd.args.map(a => /^-c([^-][\s\S]*)$/.exec(a)?.[1]).find(v => v !== undefined);
        const role = flagValue(cmd.args, ['--role']);
        const db = flagValue(cmd.args, ['--database', '--dbname']);
        if (conn) parts.push(['connection', conn]);
        if (role) parts.push(['role', role]);
        if (db) parts.push(['database', db]);
    } else if (cmd.name === 'psql') {
        const target = libpqTarget(cmd.args, cmd.env ?? []);
        if (target.verbatim) for (const word of target.verbatim) parts.push(['connects using', word]);
        else {
            for (const host of target.hosts) parts.push(['host', host]);
            if (target.database) parts.push(['database', target.database]);
        }
        if (target.hidden) parts.push(['or a server named in', target.hidden]);
    }
    return parts;
}

/**
 * Every server a psql step can connect to, as libpq reads them: a connection string (a URI or key=value pairs) given
 * as the dbname, with -d or as the first operand, overrides -h; in a URI, host, hostaddr and dbname in the query
 * override the authority and path. A host list (primary,failover) is tried in turn, so each is a target. A dbname
 * holding an unresolved expansion can be a connection string naming any server, which hidden carries.
 */
// psql's option table (startup.c: its getopt string and long options, as psql --help lists them). Letters that take a
// value end a cluster and take the rest of the word, or the next word; the rest take none.
const PSQL_VALUE_LETTERS = 'cdfFhLoPpRTUv';
const PSQL_FLAG_LETTERS = 'aAbeElnqsSHtwWxXz01V?';
const PSQL_LONG_OPTIONS: Record<string, { letter?: string; value: 'none' | 'required' | 'optional' }> = {
    'echo-all': { letter: 'a', value: 'none' }, 'no-align': { letter: 'A', value: 'none' }, 'command': { letter: 'c', value: 'required' },
    'dbname': { letter: 'd', value: 'required' }, 'echo-queries': { letter: 'e', value: 'none' }, 'echo-errors': { letter: 'b', value: 'none' },
    'echo-hidden': { letter: 'E', value: 'none' }, 'file': { letter: 'f', value: 'required' }, 'field-separator': { letter: 'F', value: 'required' },
    'field-separator-zero': { letter: 'z', value: 'none' }, 'host': { letter: 'h', value: 'required' }, 'html': { letter: 'H', value: 'none' },
    'list': { letter: 'l', value: 'none' }, 'log-file': { letter: 'L', value: 'required' }, 'no-readline': { letter: 'n', value: 'none' },
    'single-transaction': { letter: '1', value: 'none' }, 'output': { letter: 'o', value: 'required' }, 'port': { letter: 'p', value: 'required' },
    'pset': { letter: 'P', value: 'required' }, 'quiet': { letter: 'q', value: 'none' }, 'record-separator': { letter: 'R', value: 'required' },
    'record-separator-zero': { letter: '0', value: 'none' }, 'single-step': { letter: 's', value: 'none' }, 'single-line': { letter: 'S', value: 'none' },
    'tuples-only': { letter: 't', value: 'none' }, 'table-attr': { letter: 'T', value: 'required' }, 'username': { letter: 'U', value: 'required' },
    'set': { letter: 'v', value: 'required' }, 'variable': { letter: 'v', value: 'required' }, 'version': { letter: 'V', value: 'none' },
    'no-password': { letter: 'w', value: 'none' }, 'password': { letter: 'W', value: 'none' }, 'expanded': { letter: 'x', value: 'none' },
    'no-psqlrc': { letter: 'X', value: 'none' }, 'help': { value: 'optional' }, 'csv': { value: 'none' },
};

/** The long option a psql word names, by any unambiguous prefix. */
function psqlLongName(name: string): string | undefined {
    const matches = name in PSQL_LONG_OPTIONS ? [name] : Object.keys(PSQL_LONG_OPTIONS).filter(n => n.startsWith(name));
    return matches.length === 1 ? matches[0] : undefined;
}

/**
 * psql's options as glibc's getopt_long reads them: clusters (-Xc SQL), a long option by any unambiguous prefix
 * (--dbn=app), options after operands, and -- ending them; with POSIXLY_CORRECT set, the first operand ends them too.
 * Each -h, -d and -p is kept as written, and the last one given wins. An option psql rejects stops it before it
 * connects, so it adds nothing here.
 */
function psqlOptions(args: string[], posixlyCorrect = false): {
    last: { host?: string; dbname?: string };
    written: Array<{ text: string; dbname?: string }>;
    operands: string[];
} {
    const operands: string[] = [];
    const last: { host?: string; dbname?: string } = {};
    const written: Array<{ text: string; dbname?: string }> = [];
    const take = (letter: string | undefined, value: string, text: string) => {
        if (letter === 'h') last.host = value;
        if (letter === 'd') last.dbname = value;
        if (letter === 'h' || letter === 'p') written.push({ text });
        if (letter === 'd') written.push({ text, dbname: value });
    };
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === '--') {
            operands.push(...args.slice(i + 1));
            break;
        }
        if (posixlyCorrect && !(a.length > 1 && a.startsWith('-'))) {
            operands.push(...args.slice(i));
            break;
        }
        if (a.startsWith('--')) {
            const eq = a.indexOf('=');
            const name = a.slice(2, eq < 0 ? undefined : eq);
            const option = PSQL_LONG_OPTIONS[psqlLongName(name) ?? ''] as (typeof PSQL_LONG_OPTIONS)[string] | undefined;
            if (!option || (option.value === 'none' && eq >= 0)) continue;
            if (option.value === 'required') {
                const value = eq >= 0 ? a.slice(eq + 1) : args[++i];
                if (value !== undefined) take(option.letter, value, eq >= 0 ? a : `${a} ${value}`);
            }
            continue;
        }
        if (a.length > 1 && a.startsWith('-')) {
            for (let j = 1; j < a.length; j++) {
                if (PSQL_VALUE_LETTERS.includes(a[j])) {
                    const attached = a.slice(j + 1);
                    const value = attached !== '' ? attached : args[++i];
                    if (value !== undefined) take(a[j], value, attached !== '' ? a : `${a} ${value}`);
                    break;
                }
                if (!PSQL_FLAG_LETTERS.includes(a[j])) break;
            }
            continue;
        }
        operands.push(a);
    }
    return { last, written, operands };
}

// raw is the value as written, before percent-decoding or unescaping; value is what libpq reads.
/**
 * Whether psql's getopt runs POSIXLY_CORRECT for a step: set in the environment the guard runs in, which the step inherits
 * (as the scratch-Postgres proof reads it), or as a prefix on the step itself.
 */
function psqlPosixlyCorrect(env: string[], host: LocalPgHost = LIVE_LOCAL_PG_HOST): boolean {
    return host.env.POSIXLY_CORRECT !== undefined || env.some(e => e.startsWith('POSIXLY_CORRECT='));
}

type ConnectionParam = { key: string; value: string; raw: string; start: number; end: number };

/**
 * A libpq connection string's key/value pairs, each with where its value sits in the string, in the order libpq reads
 * them (a later one replaces an earlier one, so a URI's query comes after its authority and path); null for a plain
 * database name. A URI's user info gives its password.
 */
function connectionParams(s: string): ConnectionParam[] | null {
    const decode = (v: string) => { try { return decodeURIComponent(v); } catch { return v; } };
    const uri = /^postgres(?:ql)?:\/\/([^/?#]*)(?:\/([^?#]*))?(?:\?([^#]*))?/.exec(s);
    if (uri) {
        const out: ConnectionParam[] = [];
        const authority = s.indexOf('//') + 2;
        const at = uri[1].lastIndexOf('@');
        const colon = at < 0 ? -1 : uri[1].slice(0, at).indexOf(':');
        if (colon >= 0) out.push({ key: 'password', value: decode(uri[1].slice(colon + 1, at)), raw: uri[1].slice(colon + 1, at), start: authority + colon + 1, end: authority + at });
        const hosts = uri[1].slice(at + 1).split(',').map(spec => spec.startsWith('[') ? spec.slice(1, spec.indexOf(']')) : spec.replace(/:\d*$/, ''))
            .map(decode).filter(Boolean);
        if (hosts.length) out.push({ key: 'host', value: hosts.join(','), raw: uri[1].slice(at + 1), start: authority + at + 1, end: authority + uri[1].length });
        const path = authority + uri[1].length + 1;
        if (uri[2]) out.push({ key: 'dbname', value: decode(uri[2]), raw: uri[2], start: path, end: path + uri[2].length });
        if (uri[3] !== undefined) {
            let pos = s.indexOf('?', authority + uri[1].length) + 1;
            for (const pair of uri[3].split('&')) {
                const eq = pair.indexOf('=');
                if (eq > 0) out.push({ key: decode(pair.slice(0, eq)), value: decode(pair.slice(eq + 1)), raw: pair.slice(eq + 1), start: pos + eq + 1, end: pos + pair.length });
                pos += pair.length + 1;
            }
        }
        return out;
    }
    if (!s.includes('=')) return null;
    const out: ConnectionParam[] = [];
    // libpq splits a connection string on ASCII whitespace only (isspace in the C locale), and reads nothing but
    // keyword=value pairs: anything else between them makes it a string libpq refuses, not a connection string.
    // A value is single-quoted or bare; in either, a backslash takes the next character as it is (a space, a quote).
    const pair = /[ \t\n\v\f\r]*(\w+)[ \t\n\v\f\r]*=[ \t\n\v\f\r]*(?:'((?:\\[\s\S]|[^'\\])*)'|((?:\\[\s\S]|[^ \t\n\v\f\r\\])+))[ \t\n\v\f\r]*/y;
    while (pair.lastIndex < s.length) {
        const at = pair.lastIndex;
        const m = pair.exec(s);
        if (!m) return null;
        const raw = m[2] !== undefined ? `'${m[2]}'` : m[3];
        const start = s.indexOf(raw, at + m[0].indexOf('=') + 1);
        out.push({ key: m[1], value: (m[2] ?? m[3]).replace(/\\([\s\S])/g, '$1'), raw, start, end: start + raw.length });
    }
    return out;
}

const isLibpqCredentialKey = (key: string) => LIBPQ_CREDENTIAL_KEYS.includes(key.toLowerCase());

/**
 * Whether a Postgres client step writes a libpq credential out: a password or sslpassword with a written-out value in
 * any of its arguments or environment values that is a connection string, whether or not the client would read it,
 * since its card prints the whole step; or a PG variable for one. Which of them the client uses is the target's
 * business (libpqTarget), not this check's.
 */
/**
 * Whether a string is a complete libpq connection string with a password or sslpassword written out in it. With
 * `templates`, as for SQL data, a placeholder such as <password> is a template's, not a credential.
 */
function conninfoCredential(s: string, templates = false): boolean {
    return (connectionParams(s) ?? []).some(p => isLibpqCredentialKey(p.key) && libpqLiteral(p.raw, p.value) && !(templates && templatePlaceholder(p.value)));
}

// Written out or not is read from the text as written: %24 decodes to $ only for libpq, after the shell is done.
const libpqLiteral = (raw: string, value: string) => value !== '' && !/[$\x60]/.test(raw);

/**
 * Whether SQL holds a string literal that is a connection string with a credential, each literal read by sqlSkeleton's
 * tokenizer (comments hold none; E'…' and dollar quotes are read as Postgres reads them). A live one, the CONNECTION
 * of CREATE or ALTER SUBSCRIPTION or a value in a foreign server's or user mapping's OPTIONS, refuses on any
 * written-out password or sslpassword. Any other literal is stored data: it counts only when it names where it
 * connects, and a template's placeholder there is not a credential (a lone 'sslpassword=x' or a DSN help text is a
 * value like any other).
 */
function sqlConninfoCredential(sql: string, depth = 0): boolean {
    const literals: SqlLiteral[] = [];
    const { skeleton } = sqlSkeleton(sql, false, true, false, literals);
    return literals.some(lit => {
        // A DO block or function body is code: its own literals are read the same way.
        const body = sql[lit.start] === '$' && /\b(?:DO(?:\s+LANGUAGE\s+\w+)?|AS)\s*$/i.test(skeleton.slice(0, lit.start));
        if (body && depth < SQL_RECURSION_LIMIT && sqlConninfoCredential(lit.value, depth + 1)) return true;
        const params = connectionParams(lit.value);
        if (!params) return false;
        const before = skeleton.slice(skeleton.lastIndexOf(';', lit.start) + 1, lit.start);
        const live = /\b(?:CREATE|ALTER)\s+SUBSCRIPTION\b[\s\S]*\bCONNECTION\s*E?$/i.test(before)
            || /\b(?:CREATE|ALTER)\s+(?:SERVER|USER\s+MAPPING)\b[\s\S]*\bOPTIONS\s*\([^)]*$/i.test(before);
        if (live) return conninfoCredential(lit.value);
        return (/^postgres(?:ql)?:\/\//.test(lit.value) || params.some(p => /^(?:host|hostaddr|dbname|user|port|service)$/.test(p.key))) && conninfoCredential(lit.value, true);
    });
}

function libpqCredentialWritten(cmd: ResolvedCommand): boolean {
    if (!PG_DIRECT_CLIENTS.has(cmd.name)) return false;
    const literal = libpqLiteral;
    // Each word whole, the value an option glues on (--dbname=…, -d…), and for psql every dbname its getopt extracts
    // (a cluster such as -Xd<URI>).
    const words = [...cmd.args, ...(cmd.env ?? []).map(e => e.slice(e.indexOf('=') + 1))];
    const extracted = cmd.name === 'psql' ? psqlOptions(cmd.args).written.flatMap(w => (w.dbname === undefined ? [] : [w.dbname])) : [];
    const inputs = [...words.flatMap(w => [w, /^--[^=]+=([\s\S]*)$/.exec(w)?.[1], /^-[A-Za-z]([\s\S]+)$/.exec(w)?.[1]]), ...extracted].filter((v): v is string => v !== undefined);
    if (inputs.some(s => conninfoCredential(s))) return true;
    return (cmd.env ?? []).some(e => {
        const m = /^PG([A-Z]+)=([\s\S]*)$/.exec(e);
        return !!m && isLibpqCredentialKey(m[1]) && literal(m[2], m[2]);
    });
}

/**
 * Every server a psql step can connect to, as libpq reads them: a connection string (a URI or key=value pairs) given
 * as the dbname, with -d or as the first operand, overrides -h; a later parameter replaces an earlier one. A dbname
 * holding an unresolved expansion can be a connection string naming any server, which hidden carries.
 */
function libpqTarget(args: string[], env: string[] = []): { hosts: string[]; hostaddrs: string[]; database?: string; hidden?: string; verbatim?: string[]; named?: 'option' | 'operand'; conninfo: boolean } {
    const { last, written, operands } = psqlOptions(args, psqlPosixlyCorrect(env));
    const list = (v: string | undefined) => (v ?? '').split(',').map(s => s.trim()).filter(Boolean);
    const given = last.dbname ?? operands[0];
    const hidden = given !== undefined && /[$\x60]/.test(given) ? given : undefined;
    const dbname = hidden ? undefined : given;
    const params = dbname === undefined ? null : connectionParams(dbname);
    const lastOf = (k: string) => params?.filter(p => p.key === k).at(-1)?.value;
    const conn = params ? { host: lastOf('host'), hostaddr: lastOf('hostaddr'), dbname: lastOf('dbname') } : null;
    const envHost = env.map(a => /^PGHOST=([^$\x60]*)$/.exec(a)?.[1]).filter((v): v is string => v !== undefined).at(-1);
    const host = conn?.host ?? last.host ?? envHost;
    // A hostaddr, or a host list, pairs entries by position with empty slots that mean something: the card shows the
    // parameters as written rather than read them.
    const paired = conn?.hostaddr !== undefined || env.some(a => a.startsWith('PGHOSTADDR=')) || (host ?? '').split(',').length > 1;
    return {
        hosts: list(host),
        hostaddrs: list(conn?.hostaddr),
        database: conn ? conn.dbname : dbname,
        hidden,
        verbatim: paired ? connectionWords(written, env, last.dbname === undefined ? operands[0] : undefined) : undefined,
        named: given === undefined ? undefined : last.dbname !== undefined ? 'option' : 'operand',
        conninfo: conn !== null,
    };
}

/** The connection parameters a psql step gives, as psqlOptions read them, with each credential key's value withheld. */
function connectionWords(written: Array<{ text: string; dbname?: string }>, env: string[], operand: string | undefined): string[] {
    const withheld = (text: string, value: string) => {
        // The value ends the word as written: -d VALUE, --dbname=VALUE, -dVALUE, or the operand itself.
        const offset = text.length - value.length;
        const secrets = (connectionParams(value) ?? []).filter(p => isLibpqCredentialKey(p.key)).sort((a, b) => b.start - a.start);
        return secrets.reduce((t, p) => t.slice(0, offset + p.start) + '<withheld>' + t.slice(offset + p.end), text);
    };
    const words = [...env.filter(a => /^PG(?:HOST|HOSTADDR|PORT|DATABASE)=/.test(a)), ...written.map(w => (w.dbname === undefined ? w.text : withheld(w.text, w.dbname)))];
    if (operand !== undefined) words.push(withheld(operand, operand));
    return words;
}

function databaseLine(cmd: ResolvedCommand): string | null {
    const all = databaseParts(cmd);
    const using = all.filter(([k]) => k === 'connects using').map(([, v]) => code(v));
    const parts = all.filter(([k]) => k !== 'connects using').map(([k, v]) => `${k} ${code(v)}`);
    if (cmd.name === 'snow' && !all.some(([k]) => k === 'connection')) parts.unshift('default connection');
    const lines = [parts.length ? `Database: ${parts.join(' · ')}` : '', using.length ? `Connects using: ${using.join(' · ')}` : ''].filter(Boolean);
    return lines.length ? lines.join('\n') : null;
}

/** Where a SQL client step runs, in words: "in the PostgreSQL database `app` on `db.example.test`". */
function databasePlace(cmd: ResolvedCommand, dialect: string): string {
    const all = databaseParts(cmd);
    const parts = new Map(all);
    if (cmd.name === 'snow') return `in Snowflake (${parts.has('connection') ? `connection ${code(parts.get('connection')!)}` : 'the default connection'})`;
    const db = parts.get('database');
    if (parts.has('connects using')) return `in a ${dialect} database on the server its connection parameters choose (Connects using, below)`;
    const servers = all.filter(([k]) => k === 'host').map(([, v]) => code(v));
    const hidden = parts.get('or a server named in');
    const on = servers.length ? ` on ${servers.join(' or ')}` : '';
    const named = hidden ? (servers.length ? `, or on a server ${code(hidden)} names` : ` on a server ${code(hidden)} names`) : '';
    return db || servers.length || hidden ? `in the ${dialect} database${db ? ` ${code(db)}` : ''}${on}${named}` : `in a ${dialect} database`;
}

function sqlStep(dialect: string, cmd: ResolvedCommand, held?: string): StepCard {
    // psql may read a backslash command as running to the end of its line, which the gate also checks; a statement
    // only that reading finds was guessed at, not parsed.
    const snowRead = (t: string) => {
        const lexed = snowLexed(t);
        return lexed.exact ? lexed.text : t;
    };
    const readings = sqlInputOf(cmd).texts.flatMap(t => (cmd.name === 'psql' ? psqlStatementTexts(t) : [cmd.name === 'snow' ? snowRead(t) : t]).map((text, i) => ({ text, guessed: i > 0 })));
    const segments = readings.map(r => (SQL_PREFILTER.test(r.text) ? sqlStatements(r.text) : []));
    const writesOf = readings.map(r => writeStatements(r.text));
    // Per reading and target: the statements on that target, and how many of them come before each segment.
    const onTarget = new Map<string, { list: ReturnType<typeof sqlStatements>; before: number[] }>();
    const targetIn = (reading: number, verb: 'UPDATE' | 'DELETE', table: string) => {
        const key = `${reading} ${verb} ${table}`;
        let entry = onTarget.get(key);
        if (!entry) {
            const head = new RegExp(String.raw`^${verb === 'UPDATE' ? 'UPDATE' : String.raw`DELETE\s+FROM`}\s+${table.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=[\s(]|$)`, 'i');
            const list: ReturnType<typeof sqlStatements> = [];
            const before: number[] = [];
            for (const seg of segments[reading]) {
                before.push(list.length);
                if (head.test(seg.skeleton)) list.push(seg);
            }
            onTarget.set(key, (entry = { list, before }));
        }
        return entry;
    };
    // The WHERE every other reading gives the `nth` UPDATE or DELETE on `table`, when each that reads it there parsed it
    // with one and they agree; a reading that parsed it without one means no WHERE is borrowed.
    const wheres = new Map<string, string | null>();
    const whereAt = (verb: 'UPDATE' | 'DELETE', table: string, nth: number): string | null => {
        const key = `${verb} ${table} ${nth}`;
        if (wheres.has(key)) return wheres.get(key)!;
        const found = new Set<string>();
        let vetoed = false;
        readings.forEach(({ guessed }, r) => {
            const st = guessed ? undefined : targetIn(r, verb, table).list[nth];
            if (!st?.parsed) return;
            const where = topLevelWhere(st.text, st.skeleton);
            if (where) found.add(where);
            else vetoed = true;
        });
        const where = !vetoed && found.size === 1 ? [...found][0] : null;
        wheres.set(key, where);
        return where;
    };
    // One statement read several ways is described once, but one that runs twice in a reading is listed twice. The text
    // of one the guard couldn't parse is unreliable past its verb and object, so it repeats any other unparsed statement
    // with the same title.
    const statements: Array<FoundStatement & { effect: SqlEffect; reading: number }> = [];
    const listed = new Map<string, number>();
    readings.forEach(({ text, guessed }, r) => {
        const inReading = new Map<string, number>();
        const segs = segments[r];
        // Statements come in the order of their segments; one run from an EXECUTE IMMEDIATE literal matches none.
        let next = 0;
        for (const st of destructiveStatements(text, 0, true, false, cmd.name === 'psql')) {
            if (cmd.name === 'snow' && st.pattern === 'CREATE OR REPLACE' && !findDestructiveSqlStatement(snowTempTablesAsSelect(st.text))) continue;
            const found = { ...st, parsed: st.parsed && !guessed };
            let at = -1;
            for (let i = next; i < segs.length; i++) {
                if (segs[i].text === st.text && segs[i].skeleton === st.skeleton) {
                    at = i;
                    next = i + 1;
                    break;
                }
            }
            const whereElsewhere: WhereElsewhere = (verb, table) => (at < 0 ? null : whereAt(verb, table, targetIn(r, verb, table).before[at]));
            const effect = sqlEffect(found, dialect, whereElsewhere);
            const key = found.parsed ? `parsed\u0000${found.pattern}\u0000${oneLine(found.text)}` : `unparsed\u0000${effect.title}`;
            const n = (inReading.get(key) ?? 0) + 1;
            inReading.set(key, n);
            if (n <= (listed.get(key) ?? 0)) continue;
            listed.set(key, n);
            statements.push({ ...found, effect, reading: r });
        }
    });
    // Data sent out leads, then what deletes or overwrites, then the other writes.
    const egress: SqlEffect[] = [];
    const writes: SqlEffect[] = [];
    const meta = cmd.name === 'psql' ? sqlInputOf(cmd).texts.map(psqlMetaWrite).find(m => m !== null) : null;
    if (meta) writes.push(writeEffect({ pattern: meta.pattern, text: meta.statement }, dialect));
    // Every write in the first reading that finds writes is listed, so no two statements of one input collapse. The other
    // readings are the same input read another way: they add a write only when its text, with comments and whitespace
    // normalised and literals kept, is new, and it is not on an object the listed statements already change.
    const textKey = (text: string) => text
        .replace(/('(?:[^']|'')*'|"(?:[^"]|"")*"|\$(\w*)\$[\s\S]*?\$\2\$)|--[^\n]*|\/\*[\s\S]*?\*\//g, (_m, quoted) => quoted ?? ' ')
        .replace(/('(?:[^']|'')*'|"(?:[^"]|"")*"|\$(\w*)\$[\s\S]*?\$\2\$)|\s+/g, (_m, quoted) => quoted ?? ' ')
        .trim();
    const objectKey = (text: string) => {
        const target = writeTarget(text);
        const verb = /^\s*([A-Za-z]+)/.exec(text)?.[1]?.toUpperCase() ?? '';
        return target ? `${verb} ${target.kind} ${target.parts.join('.')}` : null;
    };
    const textKeys = new Set<string>();
    const objectKeys = new Set(statements.map(st => objectKey(st.text)).filter((k): k is string => k !== null));
    const primary = writesOf.findIndex(writes => writes.length > 0);
    // A file option's value can reach the readings as text when an expansion shifts the words; it names a file, not SQL.
    const fileArgs = new Set(cmd.args.filter((_, i) => /^(?:-f|--file|--filename)$/.test(cmd.args[i - 1] ?? '')));
    egress.push(...egressEffectsIn(readings.map(r => r.text), dialect));
    writesOf.forEach((found, reading) => {
        if (primary >= 0 && reading > primary) {
            for (const st of found) {
                const byObject = objectKey(st.text);
                if (egressIn(st.text) || fileArgs.has(st.text.trim()) || textKeys.has(textKey(st.text)) || (byObject !== null && objectKeys.has(byObject))) continue;
                textKeys.add(textKey(st.text));
                if (byObject !== null) objectKeys.add(byObject);
                writes.push(writeEffect(st, dialect, held !== undefined));
            }
            return;
        }
        // In the first reading, a statement this card already names as deleting or overwriting is that statement.
        const destructiveHere = new Set(statements.filter(st => st.reading === reading).map(st => oneLine(st.text)));
        const destructiveElsewhere = new Set(statements.filter(st => st.reading !== reading).map(st => objectKey(st.text)).filter((k): k is string => k !== null));
        for (const st of found) {
            if (destructiveHere.has(oneLine(st.text)) || egressIn(st.text) || fileArgs.has(st.text.trim())) continue;
            const byObject = objectKey(st.text);
            // A destructive statement another reading found, on the same object, is this one read another way.
            if (byObject !== null && destructiveElsewhere.has(byObject) && !statements.some(s => s.reading === reading && objectKey(s.text) === byObject)) continue;
            textKeys.add(textKey(st.text));
            if (byObject !== null) objectKeys.add(byObject);
            writes.push(writeEffect(st, dialect, held !== undefined));
        }
    });
    const effects = [...egress, ...statements.map(st => st.effect), ...writes];
    const lines = effects.slice(0, 3).map((effect, i) => `${i === 0 ? 'If you approve:' : 'And:'} ${effect.effect}`);
    // Past the first three, each further kind is still named, so no category of change goes unmentioned.
    if (effects.length > 3) {
        const rest = effects.slice(3);
        lines.push(`And ${rest.length} more: ${clip([...new Set(rest.map(e => e.title))].join('; '), 400)}`);
    }
    const first = effects[0];
    let label = first?.title ?? `Run destructive ${dialect} SQL`;
    if (effects.length > 1) label += ` (+${effects.length - 1} more)`;
    const kinds = egress.length || writes.length ? 'that change or send data' : 'that can delete or overwrite data';
    const more = effects.length > 1 ? `, plus ${effects.length - 1} more statement${effects.length > 2 ? 's' : ''} ${kinds}` : '';
    const plain = first
        ? `${first.plain} ${databasePlace(cmd, dialect)}${first.note ? ` ${first.note}` : ''}${more}`
        : `Runs ${dialect} commands the guard couldn't fully check ${databasePlace(cmd, dialect)}, so it can't say what they change`;
    if (held !== undefined) lines.push(held);
    const undo = cardUndo(effects, egress, dialect === 'Snowflake' ? 'account' : 'database');
    lines.push(undo ? `Undo: ${undo.undo}` : dialect === 'Snowflake'
        ? 'Undo: only through Snowflake Time Travel or UNDROP, and only within the retention window.'
        : 'Undo: only from a backup.');
    const db = databaseLine(cmd);
    if (db) lines.push(db);
    return {
        label,
        lines,
        plain: {
            what: plain,
            loss: undo?.loss ?? first?.loss ?? (dialect === 'Snowflake'
                ? 'only Snowflake Time Travel can bring back what it deletes or overwrites, and only for a limited time'
                : 'only a backup can bring back what it deletes or overwrites'),
        },
    };
}

/**
 * The profile's default target for a dbt step run from `cwd`: its project names the profile (unless `profileOverride`,
 * a retry's saved --profile, does), its profiles file the target.
 */
function defaultDbtTarget(cwd: string | undefined, cmd: ResolvedCommand, profileOverride?: string): string | null {
    if (!cwd) return null;
    const project = readConfigFile(join(dbtProjectDir(cmd, cwd), 'dbt_project.yml'));
    const profile = profileOverride ?? lastFlag(cmd.args, ['--profile']) ?? project?.match(/^profile:\s*['"]?([\w.-]+)/m)?.[1];
    const profiles = readConfigFile(dbtProfilesFile(cmd, cwd));
    if (!profile || !profiles) return null;
    const block = profiles.split(new RegExp(`^${profile.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:\\s*$`, 'm'))[1];
    return block?.split(/^\S/m)[0].match(/(?=t)(?<=^\s+)target:\s*['"]?([\w.-]+)/m)?.[1] ?? null;
}

const DBT_MACRO_MISSING = "a macro that isn't there yet";
const DBT_VALUE_FLAGS = new Set(['--args', '--vars', '--target', '-t', '--profile', '--profiles-dir', '--project-dir', '--target-path', '--log-path']);
const DBT_MACROS_MAX_FILES = 2000;
const JINJA_MACRO = /\{%-?\s*macro\s+(\w+)\s*\([\s\S]*?\{%-?\s*endmacro\s*-?%\}/g;
const JINJA_TAG = /\{%[\s\S]*?%\}|\{\{[\s\S]*?\}\}/g;
const JINJA_STRING = /(["'])((?:\\.|(?!\1)[^\\])*)\1/g;
const DBT_ADAPTER_WRITE = /\badapter\.(?:drop_relation|drop_schema|truncate_relation)\b/;
const SQL_BUILT_DROP = /["']\s*drop\s*["']/i;
const DBT_DRY_RUN_ARG = /(?:^|[{,\s])["']?dry_run["']?\s*:\s*["']?true["']?\s*[,}]/i;
const DBT_FLAT_ARGS = /^\s*\{[^{}[\]$`]*\}\s*$/;

/** The macros a `dbt run-operation` step may name: an option the guard doesn't know could take the next word or not. */
function dbtMacroNames(args: string[]): string[] {
    const names: string[] = [];
    for (let i = args.indexOf('run-operation') + 1; i < args.length; i++) {
        const word = args[i];
        if (DBT_VALUE_FLAGS.has(word)) i++;
        else if (/^[A-Za-z_][\w.]*$/.test(word)) names.push(word.split('.').pop()!);
    }
    return names;
}

/** Every macro definition under the project's macro paths and packages, or null when the project can't be read. */
function dbtProjectMacros(cmd: ResolvedCommand): string[] | null {
    const env = cmd.env?.find(e => e.startsWith('DBT_PROJECT_DIR='))?.slice('DBT_PROJECT_DIR='.length);
    const named = lastFlag(cmd.args, ['--project-dir']) ?? env ?? process.env.DBT_PROJECT_DIR;
    const dirs = sqlPathCandidates(named ?? '.', cmd);
    if (dirs?.length !== 1) return null;
    let dir = dirs[0];
    while (!named && !existsSync(join(dir, 'dbt_project.yml')) && dirname(dir) !== dir) dir = dirname(dir);
    if (!existsSync(join(dir, 'dbt_project.yml'))) return null;
    const project = readConfigFile(join(dir, 'dbt_project.yml')) ?? '';
    // macro-paths as a flow list (`[a, b]`) or a block list (`- a` lines); any other form leaves the macros unread.
    const block = /^macro-paths:[ \t]*(?:#.*)?\n((?:[ \t]+-[ \t]+.*\n?)+)/m.exec(project)?.[1];
    const paths = /^macro-paths:\s*\[(.*)\]\s*$/m.exec(project)?.[1]?.match(/[\w./-]+/g)
        ?? block?.split('\n').map(l => /^[ \t]+-[ \t]+['"]?([\w./-]+)['"]?[ \t]*(?:#.*)?$/.exec(l)?.[1]).filter((p): p is string => !!p)
        ?? (/^macro-paths:/m.test(project) ? null : ['macros']);
    if (!paths) return null;
    const pending = [...paths, 'dbt_packages'].map(p => join(dir, p));
    const macros: string[] = [];
    for (let seen = 0; pending.length; seen++) {
        if (seen > DBT_MACROS_MAX_FILES) return null;
        const path = pending.pop()!;
        try {
            const st = statSync(path);
            if (st.isDirectory()) pending.push(...readdirSync(path).map(n => join(path, n)));
            else if (path.endsWith('.sql') && st.size <= SQL_FILE_MAX_BYTES) macros.push(...readFileSync(path, 'utf-8').match(JINJA_MACRO) ?? []);
        } catch {
            continue;
        }
    }
    return macros;
}

/**
 * What a macro would run, for the SQL scanner. Its statements sit in Jinja strings (`run_query('DROP TABLE t')`), which
 * the scanner reads as data, and in its template text, so each is handed over on its own. This doesn't render Jinja: a
 * statement built by a macro it calls, or from pieces, isn't seen.
 */
function macroSqlTexts(macro: string): string[] {
    const tags = macro.match(JINJA_TAG) ?? [];
    const strings = tags.flatMap(tag => [...tag.matchAll(JINJA_STRING)].map(m => m[2]));
    return [macro.replace(/\{%[\s\S]*?%\}/g, ' ; ').replace(/\{\{[\s\S]*?\}\}/g, 'x'), ...strings];
}

/**
 * The listed dev databases a dbt step's macros may write to: those of the entries on the account its resolved target
 * is on, as the target check scopes them. None when the target or its account can't be read.
 */
function macroDevDatabases(cmd: ResolvedCommand): Set<string> {
    const scope = currentDevScope();
    // dbt refuses to run outside a project, so a directory the step may run in that holds none is not one it writes from.
    const named = lastFlag(cmd.args, ['--project-dir']) ?? process.env.DBT_PROJECT_DIR;
    const dirs = (sqlPathCandidates('.', cmd) ?? []).filter(d => named !== undefined || dbtProjectRoot(d) !== null);
    const targets = dirs.map(d => dbtTargetDatabase(cmd, d));
    const account = targets[0]?.account;
    if (!scope || !targets.length || account === undefined || targets.some(t => t?.account === undefined || accountKey(t.account) !== accountKey(account))) return new Set();
    return devDatabasesOn(account);
}

/** The listed dev databases, on one account when it is given: a name says nothing on another account than the one it is listed for. */
function devDatabasesOn(account?: string): Set<string> {
    return new Set((currentDevScope()?.snowflake ?? [])
        .filter(e => account === undefined || [snowConnectionAccount(e.connection), ...(e.dbtAccounts ?? [])].some(a => a !== null && accountKey(a) === accountKey(account)))
        .flatMap(e => e.databases.map(d => d.toUpperCase())));
}

/** Whether every macro a run-operation names is defined on the line or in the project, so its SQL was read. */
function dbtMacrosRead(cmd: ResolvedCommand): boolean {
    const names = dbtMacroNames(cmd.args);
    if (!names.length) return false;
    const line = cmd.script?.command ?? cmd.raw;
    const defined = new Set([...line.match(JINJA_MACRO) ?? [], ...dbtProjectMacros(cmd) ?? []]
        .map(macro => /^\{%-?\s*macro\s+(\w+)/.exec(macro)?.[1]).filter((n): n is string => !!n));
    return names.every(n => defined.has(n));
}

function dbtMacroReason(cmd: ResolvedCommand): string | null {
    const names = dbtMacroNames(cmd.args);
    if (!names.length) return null;
    const definition = new RegExp(`^\\{%-?\\s*macro\\s+(${names.join('|')})\\s*\\(`);
    const line = cmd.script?.command ?? cmd.raw;
    const project = dbtProjectMacros(cmd);
    const all = [...line.match(JINJA_MACRO) ?? [], ...project ?? []].map(macro => macro.replace(/\{#[\s\S]*?#\}/g, ' '));
    // A macro runs the helpers it calls, so those are read too, however deep, as far as the project defines them.
    const byName = new Map<string, string[]>();
    for (const macro of all) {
        const m = /^\{%-?\s*macro\s+(\w+)\s*\(/.exec(macro);
        if (m) byName.set(m[1], [...(byName.get(m[1]) ?? []), macro]);
    }
    const named = all.filter(macro => definition.test(macro));
    const seen = new Set(names);
    for (let i = 0; i < named.length && named.length <= DBT_MACROS_MAX_FILES; i++) {
        for (const call of named[i].matchAll(/\b(\w+)\s*\(/g)) {
            if (seen.has(call[1]) || !byName.has(call[1])) continue;
            seen.add(call[1]);
            named.push(...byName.get(call[1])!);
        }
    }
    for (const macro of named) {
        const name = /^\{%-?\s*macro\s+(\w+)/.exec(macro)?.[1] ?? names[0];
        for (const text of macroSqlTexts(macro)) {
            const found = text.trim() ? findDestructiveSqlStatement(text) : null;
            if (found) return `dbt macro ${name} runs destructive SQL: ${found.statement}`;
            const egress = text.trim() ? egressIn(text) : null;
            if (egress && egress !== 'unreadable') return `${SQL_EGRESS}: dbt macro ${name} sends data out (${egress.pattern}) — ${egress.statement}`;
            // A macro's SQL names its own tables: a write counts as dev only when it names a listed dev database, and any
            // other write keeps its card even on a dev target.
            const dev = macroDevDatabases(cmd);
            const write = text.trim() ? writeStatements(text).find(w => {
                const t = writeTarget(w.text);
                const needed = t?.kind === 'schema' ? 2 : 3;
                return !t || t.kind === 'database' || /^(?:task|alert|pipe)$/.test(t.kind) || t.parts.length !== needed || !dev.has(t.parts[0]);
            }) : undefined;
            if (write) return `dbt macro ${name} runs SQL that writes (${write.pattern}), ${SQL_WRITE}.`;
        }
        const adapter = DBT_ADAPTER_WRITE.exec(macro)?.[0];
        if (adapter) return `dbt macro ${name} calls ${adapter}.`;
        const [args = '', repeated] = flagValues(cmd.args, ['--args']);
        const dryRun = !repeated && DBT_FLAT_ARGS.test(args) && args.match(/dry_run/gi)?.length === 1 && DBT_DRY_RUN_ARG.test(args);
        if (SQL_BUILT_DROP.test(macro) && !dryRun) {
            return `dbt macro ${name} builds DROP statements, and --args doesn't set dry_run true on the line.`;
        }
    }
    // A macro missing on a line that does nothing else is dbt's own, or a typo, so refusing it would refuse the retry too.
    const others = (cmd.script?.links.size ?? 1) - (cmd.script?.cds.length ?? 0);
    return project && !named.length && others > 1 ? `dbt macro ${names[0]} is ${DBT_MACRO_MISSING}, so what it runs can't be checked.` : null;
}

function dbtStep(cmd: ResolvedCommand, dir: string | undefined): StepCard {
    if (!cmd.args.some(a => a === '--full-refresh' || a === '-f')) {
        const sub = dbtSubcommand(cmd.args) ?? 'run';
        // A retry reruns the saved invocation, so its target and any full refresh are the saved ones when they can be read.
        const saved = sub === 'retry' && dir ? dbtSavedRun(cmd, dbtProjectDir(cmd, dir)) : null;
        const savedTarget = typeof saved?.target === 'string' ? saved.target : undefined;
        const target = sub === 'retry'
            ? savedTarget ?? (saved && dir ? defaultDbtTarget(dir, cmd, typeof saved.profile === 'string' ? saved.profile : undefined) ?? undefined : undefined)
            : dbtTargetFlag(cmd.args) ?? (dir ? dbtTargetDatabase(cmd, dir)?.target : undefined) ?? defaultDbtTarget(dir, cmd) ?? undefined;
        const where = target ? `the dbt target ${code(target)}` : sub === 'retry' ? 'the dbt target of the saved run, which the guard could not read' : "the profile's default dbt target";
        if (saved?.full_refresh) {
            return {
                label: `Rerun the saved dbt ${saved.which ?? 'run'} with --full-refresh on ${target ? `target ${target}` : 'its saved target'}`,
                lines: [`If you approve: dbt retry reruns the failed nodes of the saved ${code(String(saved.which ?? 'run'))} with --full-refresh, dropping and rebuilding each incremental model it reruns in ${where}. Rows that exist only from earlier incremental runs are lost.`],
                plain: { what: `Reruns the saved dbt ${saved.which ?? 'run'} with --full-refresh, rebuilding models from scratch in ${where}`, loss: 'rows that only earlier runs kept are lost for good' },
            };
        }
        const tests = sub === 'test' ? 'may store the failing rows of the tests it selects as tables (a test or the project can turn store_failures on)' : null;
        return {
            label: `Run dbt ${sub} on ${target ? `target ${target}` : "the profile's default target"}`,
            lines: [`If you approve: dbt ${sub} ${tests ?? 'writes the models, seeds or snapshots it selects'} into ${where}, which the guard can't prove is dev.`],
            plain: { what: `Runs dbt ${sub}, writing into ${where}`, loss: "only Snowflake Time Travel can bring back what it overwrites, and only for a limited time" },
        };
    }
    const models = flagList(cmd.args, ['--select', '-s', '--models', '-m']);
    const selector = flagValue(cmd.args, ['--selector']);
    const runtime = models.some(m => m.includes('$') || m.includes(FILLED));
    const what = selector ? `dbt models chosen by selector ${selector}`
        : runtime ? 'dbt models chosen at run time'
        : models.length === 1 ? `dbt model ${models[0]}`
        : models.length > 1 ? `${models.length} dbt models`
        : 'every dbt model in the project';
    const lines = [
        'If you approve: each selected incremental model (and seed) is dropped and rebuilt from source instead of updated in place. Rows that exist only from earlier incremental runs are lost.',
    ];
    if (models.length > 1 && !runtime) lines.push(`Models: ${code(clip(models.join(', '), 400))}`);
    const target = dbtTargetFlag(cmd.args);
    const fallback = target ? null : defaultDbtTarget(dir, cmd);
    lines.push(`dbt target: ${target ? code(target)
        : fallback ? `${code(fallback)} (the profile's default; no \`--target\` given)`
        : "the profile's default (no `--target` given)"}`);
    const empty = cmd.args.includes('--empty');
    if (empty) {
        lines.push('⚠️ `--empty` is set: every model this run builds will have zero rows afterwards.');
    }
    const plainWhat = selector ? `the dbt models chosen by selector ${code(selector)}`
        : runtime ? 'dbt models chosen when the command runs'
        : models.length === 1 ? `the dbt model ${code(models[0])}`
        : models.length > 1 ? `${models.length} dbt models`
        : 'every dbt model in the project';
    const where = target ? `the dbt target ${code(target)}` : fallback ? `the dbt target ${code(fallback)}` : "the profile's default dbt target";
    return {
        label: `Rebuild ${what} from scratch (--full-refresh)`,
        lines,
        plain: {
            what: `Deletes and rebuilds ${plainWhat} from scratch in ${where}${empty ? ', leaving them empty' : ''}`,
            loss: 'rows that only earlier runs kept are lost for good',
        },
    };
}

function gitPushStep(cmd: ResolvedCommand): StepCard {
    const valueOpts = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path']);
    let i = 0;
    let dir: string | undefined;
    while (i < cmd.args.length && cmd.args[i] !== 'push') {
        if (cmd.args[i] === '-C') dir = cmd.args[i + 1];
        i += valueOpts.has(cmd.args[i]) ? 2 : 1;
    }
    const rest = cmd.args.slice(i + 1);
    const positional: string[] = [];
    const flags = new Set<string>();
    let operandsOnly = false;
    for (const a of pushArgsWithoutValues(rest)) {
        if (a === '--' && !operandsOnly) { operandsOnly = true; continue; }
        if (operandsOnly || !a.startsWith('-')) positional.push(a);
        else if (a.startsWith('--')) flags.add(a.split('=')[0]);
        else for (const ch of a.slice(1)) {
            flags.add(`-${ch}`);
            if (GIT_PUSH_SHORT_VALUE_FLAGS.includes(ch)) break;
        }
    }
    const remote = positional[0] ?? 'the upstream remote';
    const refs = positional.slice(1);
    const remoteRef = (spec: string) => { const s = spec.replace(/^\+/, ''); return s.includes(':') ? s.slice(s.indexOf(':') + 1) : s; };
    const refList = (xs: string[]) => xs.map(remoteRef).join(', ');

    if (flags.has('--mirror')) {
        return { dir, label: `Mirror-push every branch and tag to ${remote}`, lines: [
            `If you approve: every branch and tag on ${code(remote)} is made to match this clone. Remote branches and tags that don't exist here are deleted.`,
        ], plain: {
            what: `Makes the shared copy ${code(remote)} match this one exactly, deleting branches and tags that exist only there`,
            loss: 'work that exists only on those is lost for everyone',
        } };
    }
    if (flags.has('--prune')) {
        const scope = refs.length ? `matching ${code(refs.join(' '))}` : 'covered by the push (branches, by default)';
        return { dir, label: `Delete remote refs on ${remote} that don't exist locally (--prune)`, lines: [
            `If you approve: every ref on ${code(remote)} ${scope} with no local counterpart is deleted. That can include tags when the refspec names them; pull requests from deleted branches close.`,
        ], plain: {
            what: `Deletes the branches on the shared copy ${code(remote)} that this copy doesn't have`,
            loss: 'work that exists only on them is lost for everyone, and their pull requests close',
        } };
    }
    const deleted = flags.has('--delete') || flags.has('-d') ? refs : refs.filter(r => r.startsWith(':'));
    if (deleted.length) {
        return { dir, label: `Delete remote branch ${refList(deleted)} on ${remote}`, lines: [
            `If you approve: ${code(refList(deleted))} is deleted on ${code(remote)}. Pull requests from it close, and commits pushed only there are lost unless someone has a copy.`,
        ], plain: {
            what: `Deletes the branch ${code(refList(deleted))} from the shared copy ${code(remote)}`,
            loss: 'work saved only on it is lost unless someone has a copy, and its pull requests close',
        } };
    }
    const forceAll = flags.has('--force') || flags.has('-f');
    const forced = forceAll ? refs : refs.filter(r => r.startsWith('+'));
    const which = flags.has('--all') || flags.has('--branches') ? 'every local branch'
        : flags.has('--tags') ? 'every tag'
        : forced.length ? code(refList(forced)) : 'the current branch';
    const plainWhich = flags.has('--all') || flags.has('--branches') ? 'every branch'
        : flags.has('--tags') ? 'every tag'
        : forced.length ? `the branch ${code(refList(forced))}` : 'the current branch';
    return { dir, label: `Force-push ${which.replace(/`/g, '')} to ${remote}`, lines: [
        `If you approve: ${which} on ${code(remote)} is overwritten with this local history. Commits on the remote that aren't in this copy are discarded for everyone.`,
    ], plain: {
        what: `Overwrites the history of ${plainWhich} on the shared copy ${code(remote)} with this copy's`,
        loss: "work others saved there that this copy doesn't have is lost for everyone",
    } };
}

interface GitCleanArgs { dryRun: boolean; help: boolean; ignored: boolean; onlyIgnored: boolean; dirs: boolean; excluded: string[]; paths: string[] }

/**
 * `git clean`'s arguments read in order, as git's option parser does: the last of `-n`/`--dry-run`/`--no-dry-run`
 * wins, `-e`/`--exclude` take a value, and a long option may be any unambiguous prefix of its name.
 */
function parseGitClean(rest: string[]): GitCleanArgs {
    const out: GitCleanArgs = { dryRun: false, help: false, ignored: false, onlyIgnored: false, dirs: false, excluded: [], paths: [] };
    for (let i = 0; i < rest.length; i++) {
        const a = rest[i];
        if (a === '--') {
            out.paths.push(...rest.slice(i + 1));
            break;
        }
        if (a.startsWith('--')) {
            const [name, value] = [a.slice(2).split('=')[0], a.includes('=') ? a.slice(a.indexOf('=') + 1) : undefined];
            if (name && 'dry-run'.startsWith(name)) out.dryRun = true;
            else if (name.length > 3 && 'no-dry-run'.startsWith(name)) out.dryRun = false;
            else if (name && 'exclude'.startsWith(name)) out.excluded.push(value ?? rest[++i] ?? '');
            else if (name.length > 1 && 'help'.startsWith(name)) out.help = true;
            continue;
        }
        if (!/^-[A-Za-z]/.test(a)) {
            out.paths.push(a);
            continue;
        }
        for (let k = 1; k < a.length; k++) {
            const letter = a[k];
            if (letter === 'n') out.dryRun = true;
            else if (letter === 'h') out.help = true;
            else if (letter === 'x') out.ignored = true;
            else if (letter === 'X') out.onlyIgnored = true;
            else if (letter === 'd') out.dirs = true;
            else if (letter === 'e') {
                out.excluded.push(k < a.length - 1 ? a.slice(k + 1) : rest[++i] ?? '');
                break;
            }
        }
    }
    out.excluded = out.excluded.filter(Boolean);
    return out;
}

/** The directory git runs in after every `-C` (relative ones compose) and `--work-tree`, or undefined when none is given. */
function gitEffectiveDir(args: string[], env: string[] = []): string | undefined {
    let dir: string | undefined;
    // A GIT_WORK_TREE the command sets is the work tree unless --work-tree overrides it.
    let workTree = env.findLast(e => e.startsWith('GIT_WORK_TREE='))?.slice('GIT_WORK_TREE='.length);
    for (let i = 0; i < gitSubcommandIndex(args); i++) {
        const a = args[i];
        if (a === '-C') {
            const next = args[++i] ?? '';
            dir = next.startsWith('/') || dir === undefined ? next : join(dir, next);
        } else if (a === '--work-tree') workTree = args[++i];
        else if (a.startsWith('--work-tree=')) workTree = a.slice('--work-tree='.length);
        else if (GIT_GLOBAL_VALUE_OPTS.has(a)) i++;
    }
    return workTree !== undefined ? (workTree.startsWith('/') || dir === undefined ? workTree : join(dir, workTree)) : dir;
}

function gitCleanStep(cmd: ResolvedCommand): StepCard {
    const { ignored, onlyIgnored, dirs, excluded, paths } = parseGitClean(cmd.args.slice(gitSubcommandIndex(cmd.args) + 1));
    const what = onlyIgnored ? 'ignored files' : ignored ? 'untracked and ignored files' : 'untracked files';
    const where = paths.length ? ` under ${paths.map(code).join(', ')}` : '';
    const lines = [
        // A pathspec matches untracked directories whole, with or without -d.
        `If you approve: all ${what}${dirs || paths.length ? ' and directories' : ''}${where} are deleted, skipping the trash. They cannot be recovered.`,
    ];
    if (ignored || onlyIgnored) lines.push('Ignored files include local secrets and data such as `.env`, caches and build output.');
    // -e adds to the ignore rules: it protects files from a plain or -x clean, and adds to what -X deletes. A leading
    // `!` un-ignores instead, so its effect is the reverse.
    // The last of several -e rules for one pattern wins, as in a .gitignore.
    const last = new Map(excluded.map(p => [p.replace(/^!/, ''), p.startsWith('!')]));
    const negated = [...last].filter(([, neg]) => neg).map(([p]) => p);
    const plain = [...last].filter(([, neg]) => !neg).map(([p]) => p);
    const kept = onlyIgnored ? negated : plain;
    const added = onlyIgnored ? plain : negated;
    if (kept.length) lines.push(`Kept: files matching ${kept.map(code).join(', ')}.`);
    if (added.length) lines.push(`Also deleted: files matching ${added.map(code).join(', ')}, which -e ${onlyIgnored ? 'marks as ignored' : 'un-ignores'}.`);
    const plainWhat = onlyIgnored ? 'the files Git is set to ignore' : 'every file not saved in Git';
    const plainNote = onlyIgnored ? ', which often hold secrets, local data and build output'
        : ignored ? ', including ignored files, which often hold secrets and local data' : '';
    return {
        dir: gitEffectiveDir(cmd.args, cmd.env),
        label: `Permanently delete ${what}${where.replace(/`/g, '')} (git clean)`,
        lines,
        plain: { what: `Permanently deletes ${plainWhat}${where}`, note: plainNote, loss: "they skip the trash and can't be recovered", inDir: true },
    };
}

function awsStep(cmd: ResolvedCommand): StepCard {
    const [service, op, opIndex] = awsServiceAndOperation(cmd.args);
    const operands = cmd.args.slice(opIndex + 1).filter(a => !a.startsWith('-'));
    const lines: string[] = [];
    let label = `AWS ${service} ${op}`;
    let plain: PlainEffect;
    if (service === 's3' && op === 'rm') {
        const recursive = cmd.args.includes('--recursive');
        label = `Delete S3 ${recursive ? 'objects under' : 'object'} ${operands[0] ?? ''}`.trim();
        lines.push(`If you approve: deletes ${recursive ? 'everything under ' : ''}${code(operands[0] ?? '?')}. S3 has no undo unless the bucket has versioning.`);
        plain = {
            what: `Deletes ${recursive ? 'every file under' : 'the file'} ${code(operands[0] ?? '?')} from Amazon S3 cloud storage`,
            loss: "it can't be recovered unless the bucket keeps old versions",
        };
    } else if (service === 's3' && op === 'rb') {
        label = `Delete S3 bucket ${operands[0] ?? ''}`.trim();
        const force = cmd.args.includes('--force');
        lines.push(`If you approve: deletes the bucket ${code(operands[0] ?? '?')}${force ? ' and every object in it' : ''}.`);
        plain = { what: `Deletes the Amazon S3 storage bucket ${code(operands[0] ?? '?')}${force ? ' and every file in it' : ''}`, loss: "this can't be undone" };
    } else {
        const ids: string[] = [];
        cmd.args.forEach((a, k) => {
            if (!/^--[\w-]*(?:id|ids|name|names|arn|arns)$/.test(a)) return;
            const values = [];
            for (let j = k + 1; j < cmd.args.length && !cmd.args[j].startsWith('-'); j++) values.push(cmd.args[j]);
            if (values.length) ids.push(`${a} ${values.join(' ')}`);
        });
        lines.push(`If you approve: runs ${code(op)} against AWS ${service}${ids.length ? ` for ${code(clip(ids.join(' '), 300))}` : ''}. AWS has no undo for delete and terminate calls.`);
        plain = { what: `Deletes or shuts down AWS ${service} resources (${code(op)})`, loss: "AWS can't undo a delete or terminate" };
    }
    const profile = flagValue(cmd.args, ['--profile']);
    if (profile) {
        lines.push(`AWS profile: ${code(profile)}`);
        plain = { ...plain, what: `${plain.what} in the AWS account of profile ${code(profile)}` };
    }
    return { label, lines, plain };
}

const GENERIC_EFFECTS: Record<string, [effect: string, loss: string]> = {
    'terraform destroy': ['Destroys every resource this Terraform state manages.', "the resources and the data in them can't be brought back"],
    'terraform apply': ['Applies changes without showing the plan first; it can create, change or destroy infrastructure.', "anything it destroys can't be brought back"],
    'pulumi destroy': ['Destroys every resource in the stack.', "the resources and the data in them can't be brought back"],
    'cdk destroy': ['Destroys every resource in the stack.', "the resources and the data in them can't be brought back"],
    'kubectl delete': ['Deletes the named Kubernetes resources.', 'data kept only inside them is lost'],
    'kubectl drain': ['Evicts every pod from the node and stops new ones landing there.', 'running work is interrupted, though nothing is deleted and it can be reversed'],
    'kubectl cordon': ['Stops new pods being scheduled on the node.', 'nothing is deleted, and it can be reversed'],
    'docker rm': ['Deletes the containers, with any data not stored in a volume.', 'data not stored in a volume is lost'],
    'docker rmi': ['Deletes the images.', 'they can usually be rebuilt or downloaded again'],
    'docker system': ['Deletes stopped containers, unused networks and dangling images.', "what it removes can't be recovered"],
    'docker volume': ['Deletes the volumes and the data in them.', "the data in them can't be recovered"],
    'helm uninstall': ['Removes the release and every Kubernetes resource it created.', 'data kept only in those resources is lost'],
    'helm delete': ['Removes the release and every Kubernetes resource it created.', 'data kept only in those resources is lost'],
    'gh repo': ['Permanently deletes the GitHub repository.', "its code, issues and pull requests can't be recovered"],
    'trash-rm': ['Permanently deletes every trashed item whose original path or file name matches the pattern in the step below: an absolute path matches every copy trashed from that path, a bare file name every item of that name, and a wildcard more.', "they skip any further recovery and can't be restored"],
    'trash-empty': ['Permanently deletes everything in the trash, or with a number of days, everything trashed longer ago than that.', "what it deletes can't be restored"],
    dd: ['Writes raw bytes to the output target; pointed at a disk, it overwrites it.', "whatever it overwrites can't be recovered"],
    pg_restore: ['Restores the dump into the PostgreSQL database named in the step below, which the guard can\'t prove is dev: it creates objects and loads rows.', 'only a backup can undo it'],
    render: ['Changes the Render service, database or job named in the step below, which is not listed as dev, so treat it as production.', "some changes, such as a deleted database, can't be undone"],
};

/** A held Render read's card: it says the step reads, why it is held, and whether its target is listed as dev. */
/** The resource ids a render step names, split by whether the dev list holds them. */
function renderListing(cmd: ResolvedCommand): { on: string[]; off: string[] } {
    const listed = new Set(currentDevScope()?.render?.resources ?? []);
    const ids = [...new Set(renderResourceIds(cmd.args))];
    return { on: ids.filter(id => listed.has(id)), off: ids.filter(id => !listed.has(id)) };
}

const listedNames = (list: string[]): string => `${list.map(id => code(id)).join(', ')} ${list.length > 1 ? 'are' : 'is'}`;

/** A held Render change's card: a step on listed ids is held for its form, never for being unlisted. */
type RenderTargetClaim = { kind: 'dev' | 'mixed' | 'unproven' | 'unlisted'; on: string[]; off: string[] };

/**
 * What a step's card may say about the dev list. `dev` (or `mixed`) needs the step's one target to be a listed id that
 * the command provably acts on (a `proof` command, or a read `renderDevRead` knows), with nothing on the line able to
 * send it elsewhere; `unlisted` needs no listed id, or such a target that is unlisted. Every other form is `unproven`.
 */
function renderTargetClaim(cmd: ResolvedCommand): RenderTargetClaim {
    const { on, off } = renderListing(cmd);
    let target: string | undefined;
    if (cmd.name === 'render') {
        const literal = renderLiteralArgs(cmd);
        const named = new Set(renderResourceIds(literal));
        target = renderProvenTarget({ ...cmd, args: literal }, r => named.has(r)) ?? renderDevRead(literal, named) ?? undefined;
    }
    if (!on.length || (target !== undefined && RENDER_RESOURCE_ID_RE.test(target) && !on.includes(target))) return { kind: 'unlisted', on, off };
    const proven = target !== undefined && on.includes(target) && !cmd.args.some(a => a.includes('\\'))
        && RENDER_UNDER_SAFE_WRAPPERS_RE.test(cmd.raw) && renderExpansionsAreSql(cmd) && !programCanDiffer(cmd);
    if (!proven) return { kind: 'unproven', on, off };
    return { kind: off.length ? 'mixed' : 'dev', on, off };
}

/** A held Render change's card. The production warning leads, so a long id list can't push it off a clipped card. */
function renderChangeEffect(cmd: ResolvedCommand): [effect: string, loss: string] {
    const [unlisted, loss] = GENERIC_EFFECTS.render;
    const { kind, on, off } = renderTargetClaim(cmd);
    const lead = 'Changes the Render service, database or job named in the step below; treat it as production';
    switch (kind) {
        case 'unlisted':
            return [unlisted, loss];
        case 'unproven':
            return [`${lead}, since the guard can't confirm which resource the step reaches.`, loss];
        case 'mixed':
            return [`${lead}: ${listedNames(off)} not listed as dev, though ${listedNames(on)}.`, loss];
        case 'dev':
            return [`${lead}, since the guard can't confirm this form stays on ${on.map(id => code(id)).join(', ')}, listed as dev.`, loss];
    }
}

function renderReadEffect(cmd: ResolvedCommand, reason: string): [effect: string, loss: string] {
    const { kind, on, off } = renderTargetClaim(cmd);
    const where = kind === 'dev' ? ' Its target is listed as dev.'
        : kind === 'mixed' ? ` Treat it as production: ${listedNames(off)} not listed as dev, though ${listedNames(on)}.`
        : kind === 'unproven' ? " The guard can't confirm which resource it reads, so treat it as production."
        : on.length || off.length ? ' Its target is not listed as dev, so treat it as production.' : '';
    const why = reason.includes('interactive menu')
        ? 'with no plain output (-o json, yaml or text) it can open an interactive menu that deploys'
        : "the guard can't account for every word on the line, so it can't rule out a different command";
    return [`Reads from Render. It is held because ${why}.${where}`, 'approve it only if the step below is the read it looks like'];
}

/** An interpreter step that reaches a database: what it does. How it could have run without a card goes once, at the card's end. */
function interpreterDbEffect(cmd: ResolvedCommand, reason: string): [effect: string, loss: string] {
    const fix = interpreterDbFix(interpreterOf(cmd)?.name ?? cmd.name);
    return [`Runs ${cmd.name} code that can reach a database. ${clip(reason.replace(` ${fix}`, ''), 400)}`, 'what it writes may not be undoable'];
}

function genericStep(cmd: ResolvedCommand, reason: string): StepCard {
    const verbs = cmd.args.filter(a => /^[a-z][\w:-]*$/i.test(a)).slice(0, 2);
    const run = code([cmd.name, ...verbs].join(' '));
    const targets = flagValues(cmd.args, ['-target']);
    const onDev = cmd.name === 'render' && reason.startsWith(RENDER_DEV_HOLD);
    // A hold for SQL that reaches past the listed database says what it reaches.
    const beyond = onDev ? /: ((?:its SQL acts outside|it changes roles or objects)[\s\S]*?)\.?$/.exec(reason)?.[1] : undefined;
    const described: [effect: string, loss: string] | undefined = onDev
        ? [beyond ? `Runs SQL on the Render dev resource named in the step below, and ${beyond}.` : 'Changes the Render dev resource named in the step below.', "some changes, such as a deleted database, can't be undone"]
        : cmd.name === 'render' && reason.includes(RENDER_READ_HOLD)
        ? renderReadEffect(cmd, reason)
        : cmd.name === 'render' && reason.startsWith(SQL_EGRESS)
        ? [`Sends data out of the Render database named in the step below: ${clip(reason.slice(SQL_EGRESS.length + 2), 400)}`, "data that has left the database can't be called back"]
        : cmd.name === 'render'
        ? renderChangeEffect(cmd)
        : cmd.name === 'pg_restore' && reason.startsWith('pg_restore --create')
        ? ['Creates the PostgreSQL database the archive names and restores the dump into it; the -d database in the step below is only where it connects first, so the archive chooses the database it writes.', 'only a backup can undo it']
        : cmd.name === 'pg_restore' && reason.startsWith('pg_restore --clean --create')
        ? ['Drops and recreates the whole PostgreSQL database the archive names; the -d database in the step below is only where it connects first, and the archive chooses which database it replaces.', 'everything in the replaced database is lost unless a backup has it']
        : /code that reaches a database|names a database driver/.test(reason)
        ? interpreterDbEffect(cmd, reason)
        : cmd.name === 'terraform' && targets.length
        ? [`Destroys or changes the targeted resources: ${code(clip(targets.join(', '), 300))}.`, "anything it destroys can't be brought back"]
        : GENERIC_EFFECTS[`${cmd.name} ${cmd.args[0] ?? ''}`] ?? GENERIC_EFFECTS[cmd.name]
            ?? (PLATFORM_DESTRUCTIVE[cmd.name] ? [`Deletes or shuts down the ${cmd.name} resource named in the step below.`, "this can't be undone"] : undefined);
    const plain: PlainEffect = described
        ? { what: `Runs ${run}, which ${described[0].charAt(0).toLowerCase()}${described[0].slice(1)}`, loss: described[1] }
        : { what: `Runs ${run}, which the guard flags as able to delete or overwrite something`, loss: 'it may not be possible to undo' };
    return { label: `Run ${[cmd.name, ...verbs].join(' ')}`, lines: [`If you approve: ${described?.[0] ?? reason}`], plain };
}

const DIRECTORY_CHANGERS = new Set(['cd', 'pushd', 'popd']);

/**
 * The directories a later command may run in, given those it may have started in and a `cd`, `pushd` or `popd`
 * before it; null once one can't be known. The parsed commands drop subshell and branch structure, so a change
 * may not have applied and every directory along the way stays possible.
 */
function directoriesAfter(dirs: string[] | null, change: ResolvedCommand): string[] | null {
    if (dirs === null || change.name === 'popd') return null;
    const operands = change.args.filter(a => a !== '--' && !/^-[LPe@]+$/.test(a));
    const target = operands[0];
    if (operands.length !== 1 || !target || /^[-+~]|[$`*?[]/.test(target)) return null;
    return [...new Set([...dirs, ...dirs.map(d => pathResolve(d, target))])];
}
// ── What still needs an approver ─────────────────────────────────────────────
// The checks above flag far more than anyone has to decide. A flagged step goes to an approver when its verb can
// destroy or overwrite something, whatever kind of thing it names, or when it hands out access or paid resources. A
// step runs when it does neither, when it is on the short list of what loses nothing, or when it is certain to act on
// dev, a temporary table or a transaction it rolls back. SQL the guard can't read is refused with the way to write it
// when it goes to a database not listed as dev.

/** Why a flagged step stays held: for an approver, or because its SQL can't be read. Null when it runs. */
type Hold = 'approve' | 'unread' | null;

const bareLabel = (pattern: string): string => pattern.replace(/^.*(?:→|\bCTE-wrapped|\bEXPLAIN ANALYZE)\s+/, '');
// The clauses ALTER can drop that are rules about the data, not the data.
const DROPS_A_RULE = String.raw`(?:CONSTRAINT|NOT\s+NULL|DEFAULT|UNIQUE|(?:PRIMARY|FOREIGN|CLUSTERING)\s+KEY|SEARCH\s+OPTIMIZATION|(?:ALL\s+)?ROW\s+ACCESS|(?:MASKING|AGGREGATION|PROJECTION|JOIN)\s+POLICY)\b`;
// A dropped part, a column's new type (its values are rewritten) or a new Time Travel length.
const ALTER_LOSES = new RegExp(String.raw`\bDROP\s+(?!${DROPS_A_RULE})|\bALTER\s+(?:COLUMN\s+)?(?:"[^"]*"|(?!(?:TABLE|COLUMN)\b)\S+)\s+(?:SET\s+DATA\s+)?TYPE\b|\b(?:UN)?SET\b[^;]*\b(?:MIN_)?DATA_RETENTION_TIME_IN_DAYS\b|\bDROP\b[^;,]*\bCASCADE\b`, 'i');
// A generated column that becomes an ordinary one keeps its values.
const DROPS_A_GENERATOR = /\bALTER\s+(?:COLUMN\s+)?(?:"[^"]*"|\S+)\s+DROP\s+(?:EXPRESSION|IDENTITY)\b/gi;
// Code, not data: it can be made again. CASCADE can take a column or a materialized view along.
const IS_CODE = String.raw`(?:INDEX|(?:SECURE\s+)?VIEW|TRIGGER|FUNCTION|PROCEDURE|ROUTINE)\b(?![^;]*\bCASCADE\b)`;
const DROPS = new RegExp(String.raw`\bDROP\s+(?!${IS_CODE})[\w"]`, 'i');
const REPLACES = new RegExp(String.raw`\bCREATE\s+OR\s+(?:REPLACE|ALTER)\s+(?!(?:(?:LOCAL|GLOBAL)\s+)?TEMP(?:ORARY)?\s|(?:RECURSIVE\s+|CONSTRAINT\s+)?${IS_CODE})`, 'i');

/** The object a statement acts on, as written. */
const targetOf = (st: FoundStatement) => statementTarget(st.pattern, st.statement) ?? bodyTarget(st.text);

/** How many parts a full name of this kind has; null for a kind that belongs to the account, not to a database. */
function fullNameParts(kind: string): number | null {
    if (/^database$/i.test(kind)) return 1;
    if (/^schema$/i.test(kind)) return 2;
    return /\b(?:account|integration|warehouse|role|user|share|resource|monitor|compute|pool|volume|listing|connection|failover|replication|group)\b/i.test(kind) ? null : 3;
}

/** Whether a statement deletes or overwrites something: a verb that can asks, whatever it names, unless that is code. */
function destroysData({ pattern, skeleton }: FoundStatement): boolean {
    const label = bareLabel(pattern);
    if (/^(?:TRUNCATE|DELETE|UPDATE|INSERT OVERWRITE|REMOVE|RM)\b/.test(label)) return true;
    // The word alone is a piece of SQL put together at run time, which is refused as unread.
    if (/^DROP\b/.test(label)) return DROPS.test(skeleton);
    if (/^(?:COPY|PUT)\b/.test(label)) return /\b(?:PURGE|OVERWRITE)\s*=\s*TRUE\b/i.test(skeleton);
    if (/^MERGE\b/.test(label)) return /\bWHEN\s+(?:MATCHED|NOT\s+MATCHED\s+BY\s+SOURCE)\b/i.test(skeleton);
    if (/^INSERT\b/.test(label)) return /\bON\s+(?:CONFLICT\b[\s\S]*\bDO\s+UPDATE|DUPLICATE\s+KEY)\b/i.test(skeleton);
    if (/^CREATE\b/.test(label)) return REPLACES.test(skeleton);
    // Taking a member out of a group is a REVOKE by another name.
    return /^ALTER\b/.test(label) && !/^\s*ALTER\s+GROUP\b/i.test(skeleton) && ALTER_LOSES.test(skeleton.replace(DROPS_A_GENERATOR, ' '));
}

// What signs someone in or adds to what a login may do. Other properties of a user or role change neither.
const LOGIN_PROPERTY = /\b(?:RSA_PUBLIC_KEY\w*|PASSWORD|ACCESS\s+TOKEN|PAT|DISABLED(?!\s*=\s*TRUE\b)|MINS_TO_UNLOCK|DAYS_TO_EXPIRY|VALID\s+UNTIL|LOGIN|SUPERUSER|CREATEROLE|CREATEDB|REPLICATION|BYPASSRLS|IN\s+(?:ROLE|GROUP)|ADD\s+USER)\b/i;

const ROUTINE_NAME = String.raw`((?:"[^"]+"|[\w$]+)(?:\.(?:"[^"]+"|[\w$]+))*)`;
const STARTS = new RegExp(String.raw`^\s*(?:CALL|EXECUTE\s+TASK)\s+(?!IDENTIFIER\s*\()${ROUTINE_NAME}`, 'i');
const WRITES_PROCEDURE = new RegExp(String.raw`^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(?:(?:SECURE|TEMP|TEMPORARY)\s+)*PROCEDURE\s+${ROUTINE_NAME}\s*\(`, 'i');

/** Whether a statement starts a procedure or a task whose own statements the guard doesn't see: any the same input doesn't write out in SQL under that name. */
function runsUnseen({ pattern, text, skeleton }: FoundStatement, parts: Array<{ skeleton: string; original: string }>): boolean {
    const label = bareLabel(pattern);
    if (!/^CALL\b/.test(label) && !(/^EXECUTE\b/.test(label) && /\bEXECUTE\s+TASK\b/i.test(skeleton))) return false;
    const name = STARTS.exec(text)?.[1].toUpperCase();
    return name === undefined || !parts.some(p => WRITES_PROCEDURE.exec(p.original)?.[1].toUpperCase() === name && !/\bLANGUAGE\s+(?!SQL\b|PLPGSQL\b)/i.test(p.skeleton));
}

/** Whether a statement lets someone in, or lets them do or see more, or takes off or replaces a key. A REVOKE does not count: a GRANT puts it back. */
function givesAccess({ pattern, skeleton }: FoundStatement): boolean {
    const label = bareLabel(pattern);
    if (/^\s*REVOKE\b/i.test(skeleton)) return false;
    if (/\bALTER\s+SECRET\b/i.test(skeleton)) return true;
    if (/^(?:GRANT|REASSIGN OWNED|DISABLE ROW LEVEL|NO FORCE ROW LEVEL|DROP ROW SECURITY POLICY|DROP POLICY|ALTER POLICY|CREATE POLICY)\b/.test(label)) return true;
    if (/^ALTER\b/.test(label) && /\bDROP\s+(?:ALL\s+)?ROW\s+ACCESS\s+POLIC(?:Y|IES)\b/i.test(skeleton)) return true;
    if (/^ALTER\b/.test(label) && /\bOWNER\s+TO\b|\bDEFAULT\s+PRIVILEGES\b[\s\S]*\bGRANT\b/i.test(skeleton)) return true;
    // A policy, or the tag it hangs on, taken off or swapped shows what it hid.
    if (/^ALTER \.\.\. (?:UNSET|SET) POLICY\b/.test(label)) return true;
    if (/\bCREATE\s+(?:OR\s+REPLACE\s+)?USER\b(?!\s+MAPPING)/i.test(skeleton) || /\bALTER\s+(?:API\s+|SECURITY\s+)?INTEGRATION\b[\s\S]*\bROLES?_LIST\b/i.test(skeleton)) return true;
    return /\b(?:CREATE|ALTER)\s+(?:OR\s+REPLACE\s+)?(?:USER|ROLE|GROUP)\b/i.test(skeleton) && LOGIN_PROPERTY.test(skeleton);
}

// Of what sendsData finds, only this reaches another party: a share or listing they can read, or a message.
const REACHES_OTHERS = new Set(['a share', 'a grant to a share', 'a reader account', 'replication to another account', 'a listing', 'an email or notification']);

/** Whether SQL is a rehearsal: one transaction from the first statement to the last, which undoes it. Postgres only: Snowflake commits DDL on its own. */
function rolledBack(sql: string): boolean {
    const bare = stripSqlLiteralsAndComments(sql);
    return /^(?:[\s;]|\\(?:set|timing|echo|pset)\b[^\n]*\n)*(?:BEGIN|START\s+TRANSACTION)\b[^;]*;[\s\S]*;\s*ROLLBACK\s*;?\s*$/i.test(bare)
        && (bare.match(/(?:^|;)\s*(?:COMMIT|END|PREPARE\s+TRANSACTION|ABORT|ROLLBACK)\b(?!\s+(?:\w+\s+)?TO\b)/gi) ?? []).length === 1;
}

/** The temporary tables that are there each time SQL names them: created by a statement of its own, and not yet dropped or gone with their transaction. */
function temporaryTables(sql: string, postgres: boolean): Set<string> {
    // A name that can come to mean another table proves nothing, and SQL run from a string can do that unseen.
    if (/\b(?:RENAME|SWAP|SEARCH_PATH|SET_CONFIG|EXECUTE)\b|\bUSE\s+(?!(?:ROLE|WAREHOUSE|SECONDARY)\b)|\bSET\s+SCHEMA\b|(?:^|;)\s*DO\b/i.test(stripSqlLiteralsAndComments(sql))) return new Set();
    const there = new Set<string>();
    const untilCommit = new Set<string>();
    const elsewhere = new Set([...sql.matchAll(/"([^"]+)"/g)].map(m => m[1].toUpperCase()));
    const created = new Set<string>();
    let transaction = false;
    for (const part of stripSqlLiteralsAndComments(sql).toUpperCase().split(';')) {
        const make = /^\s*(?:BEGIN\s+)?CREATE\s+(?:OR\s+REPLACE\s+)?(?:(?:LOCAL|GLOBAL)\s+)?TEMP(?:ORARY)?\s+TABLE\s+(IF\s+NOT\s+EXISTS\s+)?([\w$.]+)/.exec(part);
        // Snowflake's IF NOT EXISTS is content with a permanent table of that name.
        const name = make && (postgres || !make[1]) ? make[2] : undefined;
        for (const word of part.match(/[\w$]+(?:\.[\w$]+)*/g) ?? []) if (word !== name && !there.has(word)) elsewhere.add(word);
        if (/^\s*(?:BEGIN|START\s+TRANSACTION)\b/.test(part)) transaction = true;
        else if (/^\s*(?:ROLLBACK|ABORT|DISCARD)\b/.test(part)) there.clear();
        if (/^\s*(?:COMMIT|END|ROLLBACK|ABORT)\b/.test(part)) {
            transaction = false;
            for (const gone of untilCommit) there.delete(gone);
            untilCommit.clear();
        }
        const dropped = /^\s*DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?([\w$.]+)/.exec(part)?.[1];
        if (dropped) there.delete(dropped);
        const passing = /\bON\s+COMMIT\s+DROP\b/.test(part);
        if (name === undefined || (passing && !transaction)) continue;
        there.add(name);
        created.add(name);
        if (passing) untilCommit.add(name);
    }
    return new Set([...created].filter(name => !elsewhere.has(name)));
}

/**
 * The hold one text of SQL needs. `onDev` says which statements act only on a listed dev database; `session` is the SQL,
 * before any rewriting, that runs with it on one connection, or null when the connection may change under it.
 */
function sqlHold(sql: string, postgres: boolean, onDev: (st: FoundStatement) => boolean = () => false, session: string | null = sql): Hold {
    // One plain word is a file name or an option's value, not a statement.
    if (/^[\w./~-]+$/.test(sql)) return null;
    // Creating a routine runs nothing in its body, unless the same text goes on to call it.
    const parts = sqlStatements(sql, true, sqlSkeleton(sql, false, postgres));
    const definition = /^\s*(?:CREATE|DROP|ALTER|COMMENT|GRANT|REVOKE)\b/i;
    const called = new Set(parts.filter(p => !definition.test(p.skeleton)).flatMap(p => p.skeleton.match(/(?<![\w$])[\w$]+(?="?\s*\()/g) ?? []).map(n => n.toUpperCase()));
    const defines = (s: { skeleton: string }): boolean => {
        const name = /^\s*CREATE\s+(?:OR\s+(?:REPLACE|ALTER)\s+)?(?:(?:SECURE|TEMP|TEMPORARY)\s+)*(?:FUNCTION|PROCEDURE)\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:[\w$"]+\.)*"?([\w$]+)/i.exec(s.skeleton)?.[1];
        return name !== undefined && !called.has(name.toUpperCase());
    };
    const runs = parts.some(defines) ? parts.filter(s => !defines(s)).map(s => s.original).join(';\n') : sql;
    if (postgres && session !== null && rolledBack(runs)) return null;
    const statements = [...destructiveStatements(runs, 0, true, false, postgres), ...writeStatements(runs)];
    const losing = statements.filter(st => (destroysData(st) || givesAccess(st) || runsUnseen(st, parts)) && !onDev(st));
    const temporary = losing.length && session !== null ? temporaryTables(session, postgres) : new Set<string>();
    if (losing.some(st => {
        const target = bodyTarget(st.text);
        return target?.kind !== 'table' || !temporary.has(target.parts.join('.'));
    })) return 'approve';
    if (parts.some(p => {
        const egress = egressIn(p.original);
        return egress && egress !== 'unreadable' && REACHES_OTHERS.has(egress.pattern);
    })) return 'approve';
    return statements.some(st => PG_UNREADABLE_LABELS.has(bareLabel(st.pattern))) ? 'unread' : null;
}

/** A loss the guard can name goes to an approver, whatever stands unread beside it: the card says what it could not read. */
const strictest = (holds: Hold[]): Hold => holds.includes('approve') ? 'approve' : holds.includes('unread') ? 'unread' : null;

/** The connection a snow step writes out; null when it names none, or names it through an expansion. */
function snowConnectionOf(cmd: ResolvedCommand): string | null {
    const name = cmd.args.flatMap((a, i) => a === '-c' || a === '--connection' ? cmd.args[i + 1] ?? [] : a.startsWith('--connection=') ? a.slice(13) : /^-c./.test(a) ? a.slice(2) : []).pop();
    return name !== undefined && SNOWFLAKE_NAME_RE.test(name) ? name : null;
}

/** For a refused snow step: the verified dev login on the same account, which runs any SQL unread and may see the same tables. */
function readLoginHint(cmd: ResolvedCommand): string {
    const connection = cmd.name === 'snow' ? snowConnectionOf(cmd) : null;
    const account = connection === null ? undefined : snowConnectionSection(connection)?.account;
    const dev = account === undefined ? undefined : currentDevScope()?.snowflake.find(e => e.login && e.connection !== connection
        && snowConnectionSection(e.connection)?.account === account && trustedDevLogin(snowConnectionSection(e.connection), snowConnectionsFile(), e.login));
    return dev ? ` If it only reads, try -c ${dev.connection}: SQL on that login isn't checked.` : '';
}

// A variable that moves the client to another config, account or login.
const SNOW_LOGIN_VARIABLE = /^(?:HOME|XDG_CONFIG_HOME|SNOWFLAKE_\w*)$/;

// A statement that moves a Snowflake session to another database, with the name it moves to.
const MOVES_SESSION = String.raw`\b(?:(?:USE|CREATE)\s+(?:TRANSIENT\s+)?(?:DATABASE\s+("[^"]+"|[\w$]+)|SCHEMA\s+("[^"]+"|[\w$]+)\s*\.)|USE\s+(?!(?:DATABASE|SCHEMA|ROLE|WAREHOUSE|SECONDARY)\b)("[^"]+"|[\w$]+))`;

/** The databases a Snowflake session may be in: each one USE and CREATE name, and the configured one unless a statement of its own leaves it before anything that matters. */
function sessionDatabases(sql: string, configured: string): string[] {
    const moves = [...sqlSkeleton(sql, false, false, true).skeleton.matchAll(new RegExp(MOVES_SESSION, 'gi'))];
    const segments = stripSqlLiteralsAndComments(sql).split(';');
    const moved = segments.findIndex(s => new RegExp(String.raw`^\s*(?:BEGIN\s+)?${MOVES_SESSION}`, 'i').test(s));
    const left = moved >= 0 && !segments.slice(0, moved).some(s => /\b(?:DROP|DELETE|TRUNCATE|UPDATE|MERGE|REPLACE|OVERWRITE|PURGE|REMOVE|RM|ALTER|GRANT)\b/i.test(s));
    return [...moves.map(m => snowObjectParts(m[1] ?? m[2] ?? m[3])?.[0] ?? ''), ...(left ? [] : [configured])];
}

function snowHold(cmd: ResolvedCommand): Hold {
    const connection = snowConnectionOf(cmd);
    // An option that names another login, account or config makes the connection's name say nothing.
    const itself = !/\s--config-file\b/.test(cmd.raw) && !cmd.args.some(a => /^(?:-x$|--(?:temporary-connection|account|user|username|host|config-file|private-key|token|password|authenticator))/.test(a))
        && !(cmd.env ?? []).some(e => SNOW_LOGIN_VARIABLE.test(e.split('=')[0])) && !/(?:^|[;&\n])\s*HOME=/.test(cmd.script?.command ?? '') && !exportsOnLine(cmd, SNOW_LOGIN_VARIABLE)
        && !Object.keys(process.env).some(k => k.toUpperCase().startsWith('SNOWFLAKE_'));
    const entry = itself ? currentDevScope()?.snowflake.find(e => e.connection === connection) : undefined;
    if (entry?.login && trustedDevLogin(snowConnectionSection(entry.connection), snowConnectionsFile(), entry.login)) return null;
    const allowed = new Set(entry?.databases.map(d => d.toUpperCase()));
    const configured = lastFlag(cmd.args, ['--database', '--dbname']) ?? (connection === null ? undefined : snowConnectionSection(connection)?.database);
    const session = typeof configured === 'string' ? configured.toUpperCase() : '';
    /** Whether an object sits in a listed dev database: the one its full name writes out, else each the session may be in. */
    const inDev = (kind: string, name: string[] | null, databases = [session]): boolean => {
        const parts = fullNameParts(kind);
        return parts !== null && !!name?.length && (name.length >= parts ? allowed.has(name[0]) : databases.every(d => allowed.has(d)));
    };
    if (cmd.args[0] !== 'sql') {
        const [group = '', verb, kind = ''] = cmd.args;
        // An option before the command, or a script run from a stage or repository: the guard sees neither the login nor the SQL.
        if (group.startsWith('-') || (/^(?:stage|git)$/.test(group) && verb === 'execute')) return 'unread';
        if (!/^(?:drop|remove)$/.test(verb)) return null;
        const object = group === 'object';
        if (object && /^(?:view|function|procedure)$/.test(kind)) return null;
        // A word after an option may be the option's value, so only a name that can be nothing else counts as dev.
        const [name, ...rest] = cmd.args.slice(object ? 3 : 2).filter((a, i, words) => !a.startsWith('-') && !words[i - 1]?.startsWith('-'));
        const known = name !== undefined && (!rest.length || verb === 'remove');
        return known && inDev(object ? kind : 'stage', snowObjectParts(name.replace(/^@/, '').split('/')[0])) ? null : 'approve';
    }
    const input = sqlInputFor(cmd);
    const unread = Boolean(input.unreadable) || input.templatedInclude !== null || unreadSqlExpansion(cmd) !== null
        || input.texts.some(t => unfilledSnowTemplate(t, cmd) || /!(?:source|load)\s+\w+:\/\//i.test(t));
    const all = input.texts.join(';\n');
    const databases = /\b(?:USE|CREATE)\b/i.test(all) ? sessionDatabases(all, session) : [session];
    const onDev = (st: FoundStatement): boolean => {
        const verb = bareLabel(st.pattern);
        const text = sqlSkeleton(st.text, false, false, true).skeleton;
        if (/^(?:COPY|PUT|REMOVE|RM)\b/.test(verb)) {
            // A load's stage follows FROM; every other form names the stage it writes or empties first.
            const load = verb.startsWith('COPY') && !/^COPY\s+INTO\s+'?@/i.test(text);
            const stage = /(?:\s|\()'?@((?:"[^"]+"|[\w$]+)(?:\.(?:"[^"]+"|[\w$]+))*)/.exec(load ? text.replace(/^[\s\S]*?\bFROM\b/i, '') : text);
            return !!stage && inDev('stage', snowObjectParts(stage[1]), databases);
        }
        if (/^(?:CALL|EXECUTE)\b/.test(verb)) {
            const name = STARTS.exec(text)?.[1];
            return !!name && inDev('procedure', snowObjectParts(name), databases);
        }
        if (/^GRANT\b/.test(verb)) {
            // Only what can sit in no other place than a database: a table, a view or a schema, or all of them in one.
            const object = /\bON\s+(?:(?:ALL|FUTURE)\s+(?:TABLES|VIEWS|SCHEMAS)\s+IN\s+(DATABASE|SCHEMA)|(TABLE|VIEW|SCHEMA))\s+((?:"[^"]+"|[\w$]+)(?:\.(?:"[^"]+"|[\w$]+))*)\s+TO\b/i.exec(text);
            return !!object && inDev(object[1] ?? object[2], snowObjectParts(object[3]), databases);
        }
        const target = targetOf(st);
        return !!target && inDev(target.kind, target.parts, databases);
    };
    // Snowflake can split text differently from the statement reader; a loss only the wider search finds can't be placed.
    const misread = (r: { text: string; exact: boolean }): boolean => !destructiveStatements(r.text).length
        && (r.exact ? findDestructiveSqlStatement(r.text, 0, false, true) : destructiveKeywordAnywhere(r.text)) !== null;
    // `;>` ends a statement that snow runs in the background.
    const readings = sqlReadings(cmd, input.texts).map(r => ({ ...r, text: r.text.replace(/;>/g, ';') }));
    // What a task or alert runs later acts on its own tables, wherever the task itself lives.
    const scheduled = readings.flatMap(r => r.text.split(/(?=(?:^|;)\s*(?:CREATE|ALTER)\s+(?:OR\s+REPLACE\s+)?(?:TASK|ALERT)\b)/i))
        .filter(s => /^[\s;]*(?:CREATE|ALTER)\s+(?:OR\s+REPLACE\s+)?(?:TASK|ALERT)\b/i.test(s))
        .flatMap(s => /\b(?:AS|THEN|ACTION)\s+([\s\S]+)/i.exec(s)?.[1] ?? []);
    return strictest([unread ? 'unread' : null, ...readings.map(r => sqlHold(r.text, false, onDev, all) ?? (misread(r) ? 'unread' as const : null)),
        ...scheduled.map(body => sqlHold(body, false, onDev))]);
}

const LOCAL_SERVER = /^(?:localhost|127\.0\.0\.1|\[?::1\]?|\/.*)?$/;
// psql, dropdb and pg_restore options whose value is not a server: SQL, a file, a variable, a user, an output setting.
const PG_OTHER_VALUE = /^(?:-[A-Za-z0-9]*[cfvoLPFRTUpjntN]|--(?:command|file|set|variable|output|log-file|pset|username|port|jobs|schema|table))$/;

/**
 * The servers a Postgres client's own words and the PG variables on its line name; null when one of them can't be read.
 * An empty list is libpq's default, a server on this machine.
 */
function pgServers(cmd: ResolvedCommand, args = cmd.args): string[] | null {
    const servers: string[] = [];
    let readable = true;
    const read = (value: string, host: boolean) => {
        const text = value.replace(/^(\w+:\/\/)[^/?#]*@/, '$1');
        if (/[$`]/.test(text)) readable = false;
        const url = /^\w+:\/\/([^/?#]*)/.exec(text)?.[1];
        const named = [...text.matchAll(/(?:^|[\s?&])host(?:addr)?\s*=\s*'?([^\s'&]+)/g)].map(m => m[1]);
        servers.push(...(url !== undefined ? [url] : named.length || !host ? [] : [text]).concat(named).flatMap(h => h.split(',')).map(h => h.replace(/:\d+$/, '')));
    };
    for (const m of (cmd.script?.command ?? cmd.raw).matchAll(/\bPG(HOST|HOSTADDR|SERVICE|SERVICEFILE)=(["']?)([^\s;"']+)\2/g)) {
        if (m[1].startsWith('SERVICE')) readable = false;
        else read(m[3], true);
    }
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (PG_OTHER_VALUE.test(a)) { i++; continue; }
        const host = /^(?:-[A-Za-z0-9]*h|--host=?)(.*)$/.exec(a);
        if (host) read(host[1] || (args[++i] ?? ''), true);
        else if (!a.startsWith('-')) read(a, false);
        else if (/^(?:-d.|--(?:dbname|maintenance-db)=)/.test(a)) read(a.replace(/^(?:-d|--[\w-]+=)/, ''), false);
    }
    return readable ? servers : null;
}

/** Whether everything a step names is a Render resource listed as dev, and it names one. A database counts by its whole host name. */
function onlyListedRender(cmd: ResolvedCommand): boolean {
    const listed = new Set(currentDevScope()?.render?.resources ?? []);
    const sql = cmd.name === 'psql' ? sqlInputFor(cmd).texts : renderPsqlTexts(cmd) ?? [];
    const onListed = (servers: string[] | null): boolean => !!servers && servers.every(s => LOCAL_SERVER.test(s) || isListedPgHost(s, [...listed]));
    // \connect can leave the server the step names.
    if (sql.some(t => /\\c(?:onnect)?(?![a-z])/.test(t))) return false;
    if (cmd.name === 'render') {
        const tail = cmd.args.indexOf('--');
        const own = tail < 0 ? cmd.args : cmd.args.slice(0, tail);
        const shell = renderPsqlTexts(cmd) !== null;
        const operands = shell ? own.filter((a, i) => !a.startsWith('-') && a !== 'psql' && !/^(?:-[co]|--(?:command|output))$/.test(own[i - 1] ?? '')) : renderShape(own)?.operands ?? [];
        const beyond = tail < 0 ? [] : pgServers(cmd, cmd.args.slice(tail + 1));
        return operands.length > 0 && operands.every(o => listed.has(o)) && !!beyond?.every(s => LOCAL_SERVER.test(s));
    }
    if (cmd.name === 'psql' || cmd.name === 'dropdb' || cmd.name === 'pg_restore') {
        const servers = pgServers(cmd);
        return onListed(servers) && servers!.some(s => !LOCAL_SERVER.test(s)) && !LIBPQ_REDIRECT_ENV.some(k => LIVE_LOCAL_PG_HOST.env[k] !== undefined);
    }
    const ids = renderResourceIds(cmd.args);
    return ids.length > 0 && ids.every(id => listed.has(id));
}

// A psql backslash command that may reconnect, run a file the guard doesn't follow, or skip lines: any but those that only set, print or copy.
const LEAVES_SESSION = /\\(?!(?:set|unset|timing|echo|qecho|warn|pset|copy|conninfo|d[a-zA-Z]*|[atxlzq])(?![\w])|\\)/;

/** The hold of a step whose client reaches a database server that isn't Snowflake. */
function serverHold(cmd: ResolvedCommand): Hold {
    if (cmd.name === 'dropdb' || cmd.name === 'createuser' || cmd.name === 'dropuser') return 'approve';
    if (cmd.name === 'pg_restore') return cmd.args.includes('--clean') || cmd.args.some(a => /^-[a-zA-Z]*c/.test(a)) ? 'approve' : null;
    const input = cmd.name === 'render' ? null : sqlInputFor(cmd);
    if (!input && cmd.args.some(a => a === '--help' || a === '-h')) return null;
    const texts = input ? [...input.texts, ...psqlVariableValues(cmd, input.texts)].flatMap(psqlStatementTexts) : renderPsqlTexts(cmd) ?? [];
    if (texts.some(t => /^[ \t]*\\password\b|\blo_unlink\b/m.test(t))) return 'approve';
    const unread = texts.some(t => /\\gexec\b/.test(t)) || (input ? Boolean(input.unreadable) || unreadSqlExpansion(cmd) !== null
        : !texts.length || cmd.args.some(a => /^(?:-f|--file)/.test(a)) || texts.some(t => /\\!/.test(t)) || (writtenArgs(cmd) ?? cmd.args).some(w => /[$`]/.test(shellExpandable(w))));
    const oneSession = !(input?.texts ?? texts).some(t => LEAVES_SESSION.test(stripSqlLiteralsAndComments(t)));
    const hold = strictest([unread ? 'unread' : null, ...texts.map(t => sqlHold(t, cmd.name === 'psql' || cmd.name === 'render', undefined, oneSession ? t : null))]);
    // A server in this container holds only what the session put there, so only a loss the guard can name matters.
    return hold === 'unread' && input && pgServers(cmd)?.every(s => LOCAL_SERVER.test(s)) && !process.env.PGHOST ? null : hold;
}

// A database server away from this machine, named by a known provider's domain, a connection string or a host setting.
const REMOTE_SERVER = /(?<![\w.-])([\w.-]{1,253}\.(?:supabase\.(?:co|com)|render\.com|neon\.tech|rds\.amazonaws\.com))\b|\b(?:postgres(?:ql)?|mysql)(?:\+\w+)?:\/\/(?:[^\s'"\/@]*@)?([\w.-]+\.[a-z]\w+)|\bhost['"]?\s*[=:]\s*['"]?([\w-][\w.-]*\.[a-z]\w+)/gi;

/** Whether text names a variable for a production database, such as SHOP_PROD_URL. */
function namesProductionVariable(text: string): boolean {
    return (text.match(/(?<!\w)[A-Z0-9_]{4,80}(?!\w)/g) ?? []).some(w => /(?:^|_)PROD(?:UCTION)?(?:_|$)/.test(w) && /URL|URI|DSN|PG|POSTGRES|DATABASE|DB|HOST|CONN/.test(w));
}

/** Interpreter code is held only when it, or the line that starts it, names a production database and spells out SQL that destroys data or gives access. */
function codeHold(cmd: ResolvedCommand): Hold {
    const { code, sql } = interpreterSql(cmd) ?? { code: '', sql: [] };
    const scope = currentDevScope();
    const line = cmd.script?.command ?? cmd.raw;
    const named = [code, cmd.raw, ...(cmd.env ?? []), ...[...line.matchAll(/(?:^|[\s;&])(?:export\s+)?\w+=\S+/g)].map(m => m[0])].join('\n');
    const connections = [...named.matchAll(/(?:\s-c|['"]-c|--connection|\bconnection(?:_name)?)\W{1,6}([\w.-]+)/g)].map(m => m[1])
        .filter(c => snowConnectionSection(c) !== null && !scope?.snowflake.find(e => e.connection === c)?.login);
    const listed = new Set(scope?.render?.resources ?? []);
    const hosts = [...named.matchAll(REMOTE_SERVER)].map(m => m[1] ?? m[2] ?? m[3]).filter(h => !isListedPgHost(h, [...listed]) && !/\.(?:local|internal|localhost|test)$/i.test(h));
    if (!connections.length && !hosts.length && !namesProductionVariable(named)) return null;
    const dev = new Set(scope?.snowflake.flatMap(e => e.databases.map(d => d.toUpperCase())));
    // A statement naming no table is a word the code looks for, not SQL it runs.
    const onDev = (st: FoundStatement) => {
        const target = targetOf(st);
        return destroysData(st) && (target ? dev.has(target.parts[0]) : !/^EXPLAIN\b/.test(st.pattern));
    };
    return sql.some(s => SQL_STATEMENT_SHAPE.test(s.body) && sqlHold(s.body, !connections.length, onDev) === 'approve') ? 'approve' : null;
}

/** A dbt step is held when its target is production and it rebuilds models there, when a full refresh may be on production, or when it runs a macro found to destroy data. */
function dbtHold(cmd: ResolvedCommand, reason: string, dirs: string[] | null): Hold {
    const command = dbtSubcommand(cmd.args) ?? '';
    const login = dbtDevLogin(cmd);
    // Every project the step may run in has to build in a listed dev database; a folder without a project builds nothing.
    const placed = lastFlag(cmd.args, ['--project-dir']) ?? process.env.DBT_PROJECT_DIR;
    const targets = (dirs ?? []).filter(d => placed ? existsSync(join(dbtProjectDir(cmd, d), 'dbt_project.yml')) : dbtProjectRoot(d) !== null).map(d => dbtTargetDatabase(cmd, d));
    const onDev = (t: { database: string; account?: string } | null) => t !== null && devDatabasesOn(t.account).has(t.database);
    const allDev = targets.length > 0 && targets.every(onDev);
    // A full refresh drops what it rebuilds, seeds included, and a retry may be one, so either runs only on a target certain to be dev.
    if (command === 'retry' || (/^(?:run|build|seed|snapshot|clone)$/.test(command) && (cmd.args.some(a => a === '--full-refresh' || a === '-f') || (cmd.env ?? []).some(v => /^DBT_(?:ENGINE_)?FULL_REFRESH=/.test(v))))) {
        return login?.pinned || login?.meant || allDev ? null : 'approve';
    }
    if (login) return null;
    const dev = new Set(targets.flatMap(t => [...devDatabasesOn(t?.account)]));
    const named = () => dbtTargetFlag(cmd.args) ?? /\bDBT_TARGET=["']?([\w-]+)/.exec([...(cmd.env ?? []), cmd.script?.command ?? ''].join('\n'))?.[1] ?? process.env.DBT_TARGET
        ?? (dirs ?? []).map(d => /^\s*target:\s*(\S+)/m.exec(readConfigFile(dbtProfilesFile(cmd, d)) ?? '')?.[1]).find(Boolean) ?? '';
    const found = /runs destructive SQL: ([\s\S]*)$/.exec(reason)?.[1];
    // On a dev target a macro is held only for a table it names in another database.
    const staysOnDev = (st: FoundStatement) => {
        const target = targetOf(st);
        const parts = target && fullNameParts(target.kind);
        return !target || (parts !== null && (target.parts.length < parts || dev.has(target.parts[0])));
    };
    if (allDev) return found !== undefined && sqlHold(found, false, staysOnDev) === 'approve' ? 'approve' : null;
    // One target that can't be worked out is judged by its name; among several it is not dev.
    if (targets.length < 2 && !targets.some(t => t !== null) && !/prod/i.test(named())) return null;
    if (command !== 'run-operation') return /^(?:run|build|clone)$/.test(command) ? 'approve' : null;
    return (found !== undefined && sqlHold(found, false) === 'approve') || /runs SQL that writes \((?:GRANT|CALL|EXECUTE)\b|builds DROP statements|calls adapter\.(?:drop|truncate)/.test(reason) ? 'approve'
        : reason.includes(DBT_MACRO_MISSING) ? 'unread' : null;
}

// How the other checks say a step deletes or overwrites something. A DuckDB or SQLite file is the session's own.
const DESTROYS = /\bDestructive (?!(?:DuckDB|SQLite) SQL)|(?:Pulumi|CDK) destroy|permanently deletes|names a disk device|--force rewrites remote history|--mirror force-updates/;

const KUBECTL_VERB = /^(?:annotate|api-resources|api-versions|apply|attach|auth|autoscale|certificate|cluster-info|completion|config|cordon|cp|create|debug|delete|describe|diff|drain|edit|events|exec|explain|expose|get|kustomize|label|logs|options|patch|plugin|port-forward|proxy|replace|rollout|run|scale|set|taint|top|uncordon|version|wait)$/;

/** What follows the verb of a kubectl delete; null for any other command. A word after a flag may be the flag's value, so the first verb counts with such words and without them. */
function kubectlDeletes(args: string[]): string[] | null {
    const own = args.includes('--') ? args.slice(0, args.indexOf('--')) : args;
    const verbs = own.flatMap((a, i) => KUBECTL_VERB.test(a) ? [i] : []);
    const at = [verbs[0], verbs.find(i => !own[i - 1]?.startsWith('-'))].find(i => i !== undefined && own[i] === 'delete');
    return at === undefined ? null : own.slice(at + 1);
}
/** Of the steps the checks call destructive, those that lose nothing: a workload its definition brings back, a cache or token withdrawn, a dry run. */
function losesNothing(cmd: ResolvedCommand): boolean {
    if (cmd.args.some(a => /^--dry-?run(?:=(?:client|server|true))?$/.test(a))) return true;
    if (cmd.name === 'kubectl') {
        const rest = kubectlDeletes(cmd.args) ?? [];
        // A word before the kind could be a flag's value, so only these flags may stand there.
        const [first = '', ...others] = rest.join(' ').replace(/^(?:(?:-n|--namespace|-l|--selector) \S+ |--[\w-]+=\S+ |--(?:force|now) )+/, '').split(' ');
        const kinds = [...first.split('/')[0].split(','), ...others.filter(o => o.includes('/') && !o.startsWith('-')).map(o => o.split('/')[0])];
        return kinds.every(k => /^(?:deployments?(?:\.apps)?|deploy|(?:replica|daemon)sets?(?:\.apps)?|rs|ds|pods?|po)$/.test(k))
            && !rest.some(a => /^--all(?:=true)?$/.test(a) || a.split(/[,/]/).some(w => /^(?:pvc|pv|persistentvolume(?:claim)?s?|ns|namespaces?)$/.test(w)));
    }
    if (cmd.name === 'docker') return cmd.args[0] !== 'volume' && !cmd.args.some(a => /^(?:--volumes|-[a-z]*v[a-z]*)$/.test(a));
    if (cmd.name === 'cf' || cmd.name === 'cloudflare') return /^(?:purge-cache|invalidate|revoke[\w-]*)$/.test(cmd.args.find(a => CF_DESTRUCTIVE_VERB.test(a)) ?? '');
    const push = cmd.name === 'git' && cmd.args[gitSubcommandIndex(cmd.args)] === 'push' ? pushArgsWithoutValues(cmd.args.slice(gitSubcommandIndex(cmd.args) + 1)) : [];
    return hasShortFlag(push, 'n', GIT_PUSH_SHORT_VALUE_FLAGS);
}

/** What a step the checks above flagged is held for; null lets it run. */
function holdOf(cmd: ResolvedCommand, reason: string, dirs: string[] | null, runtime = false): Hold {
    if (clientProgramGate(cmd) !== null) return 'approve';
    if (!runtime && onlyListedRender(cmd) && renderDevPsqlFix(cmd) === null) return null;
    if (cmd.name === 'snow') return snowHold(cmd);
    if (cmd.name === 'psql' || cmd.name === 'dropdb' || cmd.name === 'pg_restore' || cmd.name === 'createuser' || cmd.name === 'dropuser' || cmd.name === 'mysql'
        || (cmd.name === 'duckdb' && cmd.args.some(a => a.startsWith('md:'))) || renderPsqlTexts(cmd)) {
        return serverHold(cmd) ?? (runtime ? 'unread' : null);
    }
    const dbt = dbtCommandOf(cmd);
    if (dbt) return dbtHold(dbt, reason, dirs);
    if (interpreterOf(cmd)) return codeHold(cmd);
    if (cmd.name === 'render') return cmd.args.includes('delete') || (cmd.args.includes('create') && cmd.args.some(a => /^(?:services|postgres|pg|keyvalues|kv)$/.test(a))) ? 'approve' : null;
    // With no name or pattern trash-rm only prints its usage.
    if (cmd.name === 'trash-rm' && !cmd.args.some(a => !a.startsWith('-'))) return null;
    if (cmd.name === 'supabase') return cmd.args[0] === 'db' && !cmd.args.some(a => /^--(?:linked|db-url)/.test(a)) ? null : 'approve';
    if (losesNothing(cmd)) return null;
    if (cmd.name === 'git' && /remote ref \(/.test(reason)) return cmd.args.some(a => /^\+./.test(a)) ? 'approve' : null;
    return DESTROYS.test(reason) ? 'approve' : null;
}

/** For a step whose own words offer a way back: the refusal that names it, so nobody is asked to approve the loss. */
function recoverableFix(cmd: ResolvedCommand, reason: string): string | null {
    if (/\bgit clean permanently/.test(reason)) return `${reason} List them with \`git clean -n\`, then move them to the trash with \`trash <path>\`, or set them aside with \`git stash push -u\`.`;
    if (cmd.name === 'git' && /rewrites remote history|--mirror force-updates|remote ref \(/.test(reason)) {
        return 'Refused: a forced push drops commits for good. If the old tip matters, push it to another branch first; then use git push --force-with-lease, which stops when the remote holds work this copy has not seen.';
    }
    return null;
}

const UNREAD_SQL_FIX = "The guard can't read the SQL this step runs, and it goes to a database that isn't listed as dev, so it is refused. Put the SQL in one plain file in an earlier call, with no templates, variables or statements built at run time, and pass its literal path (-f <file>). For statements built from a query, run the query first and save the statements it prints.";

/** How to write a step whose SQL the guard can't read, for a client that takes it another way. */
function unreadFix(cmd: ResolvedCommand): string {
    if (cmd.name === 'snow' && cmd.args[0]?.startsWith('-')) return "The guard can't tell which command this runs, because an option stands before it. Of snow's options only --config-file goes there; put every other one after the command: snow sql <options>.";
    if (cmd.name === 'snow' && snowTemplating(cmd).some(t => t === 'JINJA' || t === 'ALL')) return 'Refused: with Jinja templating on, snow renders the SQL after the guard has read it. Leave out --enable-templating and write the values into the SQL.';
    if (cmd.name === 'render') return "The guard can't read the SQL this step runs, and the database isn't listed as dev, so it is refused. Write the statements out after -c in single quotes, with no variable, substitution or backslash command that runs a program.";
    return UNREAD_SQL_FIX;
}

/**
 * Yield each command the gate decides on, with its reason, in order: gated by
 * checkGatedCommand, held by holdOf, and not exempted as a dev-scope, local scratch Postgres or lab target. evaluateBashCommand
 * gates on the first; the description describes the same ones.
 */
function* gatedSteps(
    commands: ResolvedCommand[],
    command: string,
    cwd: string,
    lab: boolean,
    log: boolean,
    localPg: LocalPgHost = LIVE_LOCAL_PG_HOST,
): Generator<{ cmd: ResolvedCommand; reason: string; outer: ResolvedCommand; moves?: ResolvedCommand[]; fix?: string; code?: AgentFixableCode }> {
    let dirs: string[] | null = [cwd];
    for (const outer of commands) {
        if (DIRECTORY_CHANGERS.has(outer.name)) dirs = directoriesAfter(dirs, outer);
        const outerHold = gatedHold(outer);
        for (const { step: cmd, reason, code, runtime, moves } of outerHold ? [{ step: outer, ...outerHold }] as InnerGate[] : innerGatedSteps(outer)) {
            const word = cmd.name === 'git' ? gitAlias(cmd) : null;
            // A word only known when the line runs could be any of git's commands, so it isn't refused.
            if (word !== null && !/[*?[{]/.test(word) && !GIT_PROGRAMS.has(word)) {
                yield { cmd, reason, outer, moves, fix: GIT_SLIPS.get(word) ?? `git has no command \`${word}\` here. If it is an alias or a program of yours, write out the command it stands for.` };
                continue;
            }
            const hold = holdOf(cmd, reason, cmd === outer ? sqlPathCandidates('.', cmd) : dirs, runtime);
            if (hold === null) continue;
            const recoverable = recoverableFix(cmd, reason);
            if (recoverable !== null) {
                yield { cmd, reason, outer, moves, fix: recoverable };
                continue;
            }
            // A hold the agent can clear by rewriting the step is refused with its fix before any exemption: nothing runs a
            // template the guard can't read, dev login included.
            if (code) {
                yield { cmd, reason, outer, moves, fix: AGENT_FIXES[code], code };
                continue;
            }
            if (runtime) {
                yield { cmd, reason, outer, moves, ...(hold === 'unread' ? { fix: unreadFix(cmd) } : {}) };
                continue;
            }
            if (clientProgramGate(cmd) !== null) {
                yield { cmd, reason, outer, moves };
                continue;
            }
            const standing = cmd === outer ? standingGrantOf(cmd, commands, command) : null;
            if (standing !== null) {
                if (log) console.error(`dev-scope: allowed ${cmd.name} under ${standing}`);
                continue;
            }
            const egress = sqlEgressOf(cmd);
            if (egress?.definite && (cmd !== outer || localPgTargetOf(cmd, commands, command, localPg) === null)) {
                // A target the guard can't name is refused with the fix to write it out, as a write through it is.
                const unnamedPg = cmd === outer ? unresolvedPgTargetFix(cmd) : null;
                const fix = cmd !== outer ? null
                    : unnamedPg !== null ? `${egress.reason}: ${unnamedPg}` : unresolvedSnowConnectionFix(cmd, egress.reason);
                yield fix ? { cmd, reason: egress.reason, outer, moves, fix } : { cmd, reason: egress.reason, outer, moves };
                continue;
            }
            let stepDirs: string[] | null = dirs && cmd.chdir ? dirs.map(d => pathResolve(d, cmd.chdir!)) : dirs;
            for (const move of moves ?? []) stepDirs = directoriesAfter(stepDirs, move);
            // SQL the guard can't read could send data out, so only a verified dev login, which runs any SQL, still covers it.
            // A role, which the whole cluster holds, is never the dev database's own, so a change to one keeps its card there;
            // renderDevHeld already admits only the meta-commands it reads.
            const listedDb = !egress && cmd === outer && reason.includes(SQL_WRITE) && !changesClusterRoles(cmd, false) ? renderDevHeld(cmd) : null;
            const listed = devScopeTargetOf(cmd, commands, command, cmd === outer);
            // A database-listed snow step is exempt only when its SQL is all that holds it; a disk device or anything else
            // checkGatedCommand found first stands.
            const scoped = listed !== null && cmd.name === 'snow' && !listed.includes(DEV_ONLY_LOGIN) && !snowSqlReason(reason) ? null : listed;
            const dbtStepOf = dbtCommandOf(cmd);
            // A dbt macro is held for what the guard read in it, which can be more than a write, so that card stands.
            const dbtLogin = dbtStepOf && /^dbt (?!macro )/.test(reason) ? dbtDevLogin(dbtStepOf) : null;
            const dev = egress ? (scoped?.includes(DEV_ONLY_LOGIN) ? scoped : null)
                : scoped
                ?? (listedDb ? `dev database ${listedDb.join(', ')}` : null)
                ?? (dbtLogin?.pinned ? `dbt target, ${DEV_ONLY_LOGIN} ${dbtLogin.user}` : null)
                ?? (dbtStepOf?.bare && reason === `dbt ${dbtSubcommand(dbtStepOf.args)} ${DBT_WRITE}.` ? dbtDevTarget(dbtStepOf, cmd === outer ? sqlPathCandidates('.', cmd) : stepDirs, commands) : null);
            if (dev !== null) {
                if (log) console.error(`dev-scope: allowed ${cmd.name} against ${dev}`);
                continue;
            }
            if (dbtLogin?.meant) {
                yield { cmd, reason, outer, moves, fix: `${reason} It runs without approval as the dev-only login when its dbt part starts with \`dbt ${dbtLogin.words.join(' ')}\`, with no second --target and no other --profiles-dir on the line.` };
                continue;
            }
            // Only a top-level psql: one xargs or find runs is not the command line the target was read from.
            const local = cmd === outer ? localPgTargetOf(cmd, commands, command, localPg) : null;
            if (local !== null) {
                if (log) console.error(`local-pg: allowed ${cmd.name} against ${local}`);
                continue;
            }
            const redis = cmd === outer ? localRedisTargetOf(cmd, commands, command, localPg) : null;
            if (redis !== null) {
                if (log) console.error(`local-redis: allowed ${cmd.name} against ${redis}`);
                continue;
            }
            if (lab && !egress?.definite) {
                // A step under `env -C`, or after a `cd`, resolves its target (a bare remote, a checkout) from there;
                // it is exempt only if every directory it may be in is.
                let from: string[] | null = dirs && cmd.chdir ? dirs.map(d => pathResolve(d, cmd.chdir!)) : dirs;
                for (const move of moves ?? []) from = directoriesAfter(from, move);
                const target = from && from.every(d => labTargetOf(cmd, d, command) !== null) ? labTargetOf(cmd, from[0], command) : null;
                if (target !== null) {
                    if (log) logLabScope(`allowed ${cmd.name} against lab target ${target}`);
                    continue;
                }
            }
            const withoutPsqlrc = cmd === outer ? localPgTargetOf(cmd, commands, command, localPg, true) : null;
            if (withoutPsqlrc !== null) {
                yield {
                    cmd, reason, outer, moves,
                    fix: `${reason}: psql against the scratch Postgres at ${withoutPsqlrc} runs without approval only with -X (--no-psqlrc), since a psqlrc file can connect somewhere other than the -h shown. Run the same command again with -X added.`,
                };
                continue;
            }
            const psqlFix = cmd === outer ? renderDevPsqlFix(cmd) : null;
            if (psqlFix !== null) {
                yield { cmd, reason, outer, moves, fix: psqlFix };
                continue;
            }
            const rewrite = cmd === outer ? localPgRewriteOf(cmd, command, localPg) : null;
            if (rewrite !== null) {
                const password = rewrite.pgpass
                    ? `\nThe password is left out: add the line ${rewrite.pgpass} to ~/.pgpass (mode 0600), since an environment prefix such as PGPASSWORD= also needs approval.`
                    : '';
                yield {
                    cmd, reason, outer, moves,
                    fix: `${reason}: psql reaches the scratch Postgres at ${rewrite.endpoint} through ${rewrite.via}, which the guard does not resolve, so as written it needs approval. This runs without approval:\n${rewrite.line}${password}`,
                };
                continue;
            }
            const unknown = cmd.name === 'render' ? renderUnknownCommand(cmd.args) : null;
            if (unknown !== null) {
                yield {
                    cmd, reason, outer, moves,
                    fix: `\`render ${unknown}\` isn't a Render CLI command (Render CLI ${RENDER_CLI_VERSION}): the CLI errors, prints its help, or ignores the word. Check \`render --help\`, or use the Render REST API for reads.`,
                };
                continue;
            }
            const unknownFlag = cmd.name === 'render' ? renderUnknownFlag(cmd.args) : null;
            if (unknownFlag !== null) {
                yield { cmd, reason, outer, moves, fix: renderUnknownFlagFix(unknownFlag) };
                continue;
            }
            const devExpansion = cmd === outer && cmd.name === 'render' ? renderDevExpansionFix(cmd) : null;
            if (devExpansion !== null) {
                yield { cmd, reason, outer, moves, fix: devExpansion };
                continue;
            }
            if ((cmd.name === 'snow' || cmd.name === 'psql') && (reason.includes(SQL_PATH_MISSING) || reason.includes(SQL_PATH_REPLACED))) {
                yield { cmd, reason, outer, moves, fix: `${reason} Write the file in one call, then run it in the next with its path written out, and the guard reads it first.` };
                continue;
            }
            // SQL the guard can't read, with no write it can see, goes to an approver whatever the server: only a write it
            // found is refused for a server it can't name.
            const unreadOnly = cmd.name === 'psql' && ((u) => u !== null && reason === unreadSqlReason('PostgreSQL', u))(unreadSqlExpansion(cmd));
            const unresolved = cmd === outer ? unresolvedPgTargetFix(cmd) : null;
            if (unresolved !== null && !unreadOnly) {
                yield { cmd, reason, outer, moves, fix: `${reason}: ${unresolved}` };
                continue;
            }
            const restore = cmd === outer ? unresolvedPgRestoreTargetFix(cmd) : null;
            if (restore !== null) {
                yield { cmd, reason, outer, moves, fix: `${reason} ${restore}` };
                continue;
            }
            const snowConnection = cmd === outer ? unresolvedSnowConnectionFix(cmd, reason) : null;
            if (snowConnection !== null) {
                yield { cmd, reason, outer, moves, fix: snowConnection };
                continue;
            }
            const run = cmd.name === 'psql' ? 'psql -f' : 'snow sql -f';
            if (reason.includes(SQL_PATH_UNPROVEN) && (cmd.name === 'snow' || (cmd.name === 'psql' && reason.startsWith('PostgreSQL SQL input (')))) {
                yield { cmd, reason, outer, moves, fix: `${reason} Write each path out, or set it to a plain value earlier on the same line, as its own step outside any \`&&\` or \`||\` chain, loop or branch (\`cd /path; F=query.sql; ${run} "$F"\`), and the guard reads the files first.` };
                continue;
            }
            if (dbtCommandOf(cmd) && reason.includes(DBT_MACRO_MISSING)) {
                yield { cmd, reason, outer, moves, fix: `${reason} Write the macro in one call, then run it in the next, and the guard reads it first.` };
                continue;
            }
            const unread = unreadOptionSql(cmd, reason) ? null : unreadSqlExpansion(cmd);
            if (unread !== null && reason === unreadSqlReason(cmd.name === 'psql' ? 'PostgreSQL' : 'Snowflake', unread)) {
                yield { cmd, reason, outer, moves, fix: `${cmd.name === 'psql' ? 'psql' : 'Snowflake'} SQL refused: the guard can't read SQL that comes from a variable, a shell substitution or another program's output. Write the SQL to a file in one call (a program can print it there), then run it in the next, with the same connection and its literal path: ${run} <file>. The guard reads the file first.${unresolved === null ? '' : " It can't name the database this connects to either, so if the SQL writes, also write the host out in that line, with no variable: -h <host>."} Never write a secret value into the SQL; if it needs one, or the line already does this, stop and ask.` };
                continue;
            }
            const fix = !unreadOptionSql(cmd, reason) ? hold === 'unread' ? unreadFix(cmd) : undefined
                : cmd.name === 'psql'
                    ? "psql SQL refused: the guard can't read SQL that comes from a variable or a shell substitution in -c. Write the SQL in -c with no variable or substitution, or put it in a file first, in its own call, and pass its literal path: psql -f <file>. Never write a secret value into the SQL; if it needs one, or the line already does this, stop and ask."
                    : "Snowflake SQL refused: the guard can't read SQL that comes from a variable or a shell substitution in -q. Write the SQL in -q with no variable or substitution, or put it in a file first, in its own call, and pass its literal path: snow sql -f <file>. Never write a secret value into the SQL; if it needs one, or the line already does this, stop and ask.";
            yield { cmd, reason: cmd === outer ? snowDevHoldReason(cmd, commands, command, renderDevHoldReason(cmd, reason)) : reason, outer, moves, fix };
        }
    }
}

/**
 * Describe a gated command for its approver: a title naming what will be
 * changed, what approving does, and the exact step that tripped the gate with
 * the variables the command provably sets filled in.
 */
export function describeGate(command: string, reason: string, cwd: string = currentWorkingDir()): GateCard {
    const fallback = {
        label: reason,
        summary: plainSentence({ what: "The guard flagged this command as able to delete or overwrite something but couldn't work out what", loss: 'check the full command before approving' }),
    };
    try {
        const commands = extractCommands(command);
        if (commands[0]?.script) commands[0].script.cwd = cwd;
        const found = [...gatedSteps(commands, command, cwd, isLabSession(), false)];
        if (found.length === 0) return fallback;
        const gated = [...found.filter(s => !heldRead(s)), ...found.filter(heldRead)];
        const view = viewShell(command);

        const evaluated = (cmd: ResolvedCommand, unresolved: Set<string>): ResolvedCommand => {
            const texts = cmd.pos === undefined ? undefined : view.commandAt(cmd.pos)?.argTexts;
            if (!texts || texts.length < cmd.args.length) {
                cmd.args.filter(a => a.includes('$')).forEach(a => unresolved.add(clip(a, 40)));
                return cmd;
            }
            const args = texts.slice(texts.length - cmd.args.length).map(t => {
                const r = evalWord(t, view, cmd.pos!);
                r.unresolved.forEach(u => unresolved.add(u));
                return r.value;
            });
            return { ...cmd, args };
        };
        const cdTo = (dir: string | undefined, next: string): string | undefined =>
            next.includes('$') ? undefined : next.startsWith('/') ? next : dir && join(dir, next);
        // `outer` is the top-level command `target` runs inside (itself, unless xargs or find -exec runs it), and
        // `moves` the `cd`s its script makes before it.
        const directoryBefore = (target: ResolvedCommand, outer: ResolvedCommand, moves: ResolvedCommand[] = []): string | undefined => {
            let dir: string | undefined = cwd;
            for (const c of commands) {
                if (c === outer) break;
                if (c.name !== 'cd' || !c.args[0]) continue;
                dir = cdTo(dir, evaluated(c, new Set()).args[0]);
            }
            dir = target.chdir ?? outer.chdir ?? dir;
            for (const m of moves) dir = m.name === 'cd' && m.args[0] ? cdTo(dir, m.args[0]) : undefined;
            return dir;
        };

        const steps = gated.slice(0, 3).map(({ cmd: raw, reason: why, outer, moves }) => {
            const unresolved = new Set<string>();
            const cmd = evaluated(raw, unresolved);
            const sqlDialect = SQL_CLIS[cmd.name] ?? (cmd.name === 'snow' && cmd.args[0] === 'sql' ? 'Snowflake' : null);
            const dirBefore = directoryBefore(raw, outer, moves);
            const found = why.startsWith(OPERATOR_OVERRIDE_LEAD) ? operatorOverrideFlag(raw) : null;
            const override = typeof found === 'string' ? found : null;
            const step: StepCard =
                override ? overrideStep(cmd, override)
                : sqlDialect ? sqlStep(sqlDialect, cmd, why.startsWith(SNOW_DEV_HOLD) ? why : undefined)
                : dbtCommandOf(cmd) && dbtSubcommand(dbtCommandOf(cmd)!.args) !== 'run-operation' ? dbtStep(dbtCommandOf(cmd)!, dirBefore)
                : cmd.name === 'git-clean' ? gitCleanStep({ ...cmd, args: ['clean', ...cmd.args] })
                : cmd.name === 'git' && [GIT_EXEC_PATH_MOVED, GIT_NOT_OWN_COMMAND, GIT_RISKY_CONFIG].some(r => why.includes(r)) ? genericStep(cmd, why)
                : cmd.name === 'git' ? (cmd.args[gitSubcommandIndex(cmd.args)] === 'clean' ? gitCleanStep(cmd) : gitPushStep(cmd))
                : cmd.name === 'aws' ? awsStep(cmd)
                : genericStep(cmd, placedReason(raw, why));
            const dir = step.dir === undefined ? dirBefore
                : step.dir.startsWith('/') || dirBefore === undefined || !dirBefore.startsWith('/') ? step.dir
                : join(dirBefore, step.dir);
            const shown = raw.pos === undefined ? raw.raw : evalWord(raw.raw, view, raw.pos, true).value;
            const lines = [...step.lines];
            if (dir) lines.push(`Directory: ${code(dir)}`);
            lines.push(`Step needing approval: ${code(clip(oneLine(shown), 320))}`);
            if (unresolved.size) {
                const list = [...unresolved];
                lines.push(`⚠️ ${list.map(code).join(', ')} ${list.length === 1 ? 'is' : 'are'} only known when the command runs, so the value${list.length === 1 ? '' : 's'} above may differ.`);
            }
            if ([raw.name, ...raw.args].some(w => w.includes(FILLED))) lines.push(`⚠️ Part of this step is ${outer.name === 'xargs' ? 'what xargs reads' : 'each file find matches'}, only known when the command runs.`);
            const plain = { what: `${step.plain.what}${step.plain.inDir && dir ? ` in ${code(dir)}` : ''}${step.plain.note ?? ''}`, loss: step.plain.loss };
            return { label: step.label, lines, plain };
        });

        let label = steps[0].label;
        if (gated.length > 1) label += ` + ${gated.length - 1} more destructive step${gated.length > 2 ? 's' : ''}`;
        const lines = [plainSentence(steps[0].plain, gated.length - 1), '', ...steps.flatMap((s, i) => (i === 0 ? s.lines : ['', `Also: ${s.label}`, ...s.lines]))];
        if (gated.length > steps.length) lines.push('', `…and ${gated.length - steps.length} more destructive steps; see the full command.`);
        if (commands.length > gated.length) {
            lines.push('', `Approving runs the whole command (${commands.length} steps), not only the step${gated.length > 1 ? 's' : ''} described here.`);
        }
        const prodChange = (step: GatedStep): boolean => onProduction(step) && !heldRead(step);
        const prodSteps = gated.filter(prodChange);
        if (prodSteps.length && !lines[0].includes('treat it as production')) {
            const claims = prodSteps.map(step => renderTargetClaim(step.cmd).kind);
            lines.unshift(claims.every(kind => kind === 'dev')
                ? "Treat this as production: its target is listed as dev, but the guard can't confirm the step stays on it."
                : claims.every(kind => kind === 'dev' || kind === 'unproven')
                ? "Treat this as production: the guard can't confirm which resource it reaches."
                : 'Treat this as production: its target is not listed as dev.', '');
        }
        lines.push(`Guard rule: ${clip(oneLine(reason), 200)}`);
        const summary = fitLines(lines, CARD_SUMMARY_MAX_CHARS);
        const interpreter = gated.map(step => /code that reaches a database/.test(step.reason) ? interpreterOf(step.cmd) : null).find(run => run !== null);
        const note = interpreter ? `\n\n${interpreterDbCardNote(interpreter.name)}` : '';
        const fits = note && summary === lines.join('\n') && summary.length + note.length <= CARD_SUMMARY_MAX_CHARS;
        return { label: clip(label, CARD_LABEL_MAX_CHARS), summary: fits ? summary + note : summary };
    } catch {
        return fallback;
    }
}

/** The one text a harness's own approval prompt shows: title, blank line, details. */
export function approvalText(card: GateCard): string {
    return card.summary && card.summary !== card.label ? `${card.label}\n\n${card.summary}` : card.label;
}

// ── rm checks ────────────────────────────────────────────────────────────────

/**
 * Apply three-tier rm protection. Returns the full block message (already
 * prefixed with `BLOCKED:`) when the rm should be blocked, or null when it is
 * allowed. The caller is responsible for emitting the message and exiting.
 *
 * `opts.isExtraSafe` widens tier 2 (the ephemeral-path allowlist) for the
 * caller's scope. evaluateBashCommand passes its lab-worktree matcher through it
 * in a Lab session and nothing else does — the default behavior is unchanged.
 */
export function checkRmDecision(
    cmd: ResolvedCommand,
    opts: { isExtraSafe?: (path: string) => boolean } = {},
): string | null {
    const safe = opts.isExtraSafe
        ? (p: string) => isSafePath(p) || opts.isExtraSafe!(p)
        : isSafePath;
    // Separate flags from paths using AST-parsed args
    const flags: string[] = [];
    const paths: string[] = [];
    let endOfFlags = false;

    for (const arg of cmd.args) {
        if (arg === '--') {
            endOfFlags = true;
        } else if (!endOfFlags && arg.startsWith('-')) {
            flags.push(arg);
        } else {
            paths.push(arg);
        }
    }

    const isRecursive = flags.some(f => /^-[^-]*r/i.test(f) || f === '--recursive');
    const isForce = flags.some(f => /^-[^-]*f/.test(f) || f === '--force');

    if (paths.length === 0) {
        return `BLOCKED: '${cmd.raw}' — rm requires an explicit path. Use: trash <path>`;
    }

    // Dangerous wildcards — bare *, ., .. always blocked; ./* and ../* when -r or -f
    const hasDangerousWildcard = paths.some(p => {
        if (p === '*' || p === '.' || p === '..') return true;
        if (isRecursive || isForce) {
            if (p === './*' || p === '../*') return true;
        }
        return false;
    });
    if (hasDangerousWildcard) {
        return `BLOCKED: '${cmd.raw}' — rm with bare wildcard/dot is not allowed. Be explicit about which paths to delete.`;
    }

    // Tier 1: protected paths → hard block (safe ephemeral paths take priority)
    for (const p of paths) {
        if (!safe(p) && isProtectedPath(p)) {
            return `BLOCKED: '${cmd.raw}' — '${p}' is a protected path.`;
        }
    }

    // Tier 2: safe ephemeral paths → allow
    // Tier 3: everything else → redirect to trash (flag only the unsafe paths)
    const unsafePaths = paths.filter(p => !safe(p));
    if (unsafePaths.length > 0) {
        const trashCmd = `trash ${unsafePaths.join(' ')}`;
        return `BLOCKED: rm is not allowed for non-ephemeral paths. Re-run your command using trash instead:\n\n  ${trashCmd}\n\ntrash moves files to the trash, where they can be restored. To remove a file for good, such as a credential that must not stay on disk, trash it and then run trash-rm with its absolute path, which asks for approval. Ephemeral paths (tmp, node_modules, dist, build, .cache, coverage, __pycache__, etc.) are allowed with rm.`;
    }

    return null;
}

/** Why the guard can't read `command` the way bash will run it, so commands it hides go unchecked; null when it can. */
function shellParseProblem(command: string): string | null {
    try {
        parseShell(command);
        return null;
    } catch (e) {
        return e instanceof ShellParseError ? unreadReason(command, e) : null;
    }
}

// The first script or substitution on the line being evaluated that couldn't be read, at any depth.
let unreadScript: ShellParseError | null = null;

function unreadReason(command: string, e: ShellParseError): string {
    if (e.message === EXPANSION_QUOTE) {
        return "Refused: the guard can't read a quote inside a parameter expansion on this line. Assign the quoted text to a variable first, then use the variable.";
    }
    if (e.message === DOLLAR_QUOTE) {
        return "Refused: the guard can't read a $' inside double quotes on this line. Write it as \\$', or put the text in a file.";
    }
    const fix = e.message.includes('heredoc')
        ? "Put a heredoc on a named command (not a bare redirect or coproc), with its delimiter quoted whole ('EOF') or not at all (EOF)."
        : /\$\([^]*<</.test(command)
            ? "A heredoc inside $(…) is one such case: put its delimiter alone on a line and the ) on the next, or give the text on stdin instead, as git commit -F - <<'EOF' or gh … --body-file - <<'EOF'."
            : 'If it is quoted text, such as a commit message, single-quote it or give it from a file (git commit -F <file>, --body-file <file>); otherwise run it as simpler separate commands, or write a long script to a file and run the file.';
    return `The guard can't read this command the way bash will run it (${e.message}), so it can't check what runs after that point. ${fix}`;
}

// ── Literal credentials ──────────────────────────────────────────────────────

export const LITERAL_CREDENTIAL_REASON =
    'This command contains a literal credential. Move it into an environment variable or the gateway, then run it again.';

// A shell expansion: a value with one in it is taken from somewhere else, not written out.
const SHELL_EXPANSION = /[$`]/;

/**
 * Whether a shell word's value is written out: a single-quoted string, or a double-quoted or bare value with no shell
 * expansion in it, and not empty. A path names where a credential is kept, not the credential itself, so it doesn't
 * count unless `pathCounts` (a name that holds the credential itself).
 */
function literalWord(word: string, pathCounts = false): boolean {
    let v: string;
    if (word.startsWith("'")) {
        const end = word.indexOf("'", 1);
        v = end < 0 ? word.slice(1) : word.slice(1, end);
    } else {
        const quoted = word.startsWith('"');
        const end = quoted ? word.indexOf('"', 1) : -1;
        v = quoted ? (end < 0 ? word.slice(1) : word.slice(1, end)) : word.split(/[\s;&|)'"]/)[0];
        if (SHELL_EXPANSION.test(v)) return false;
    }
    return v !== '' && (pathCounts || !/^(?:\/|~\/|\.{1,2}\/)/.test(v));
}

/** Whether SQL text holds a literal here: a quoted string (E'…', U&'…' too) or a dollar-quoted body; never an identifier or $1. */
function sqlLiteral(text: string, dollarQuotes = true): boolean {
    const v = text.replace(/^[EeUu]&?(?=')/, '');
    // Inside a quoted string (an EXECUTE's), a literal is written with doubled quotes: ''secret''.
    const nested = /^''([^']+)''/.exec(v);
    if (nested) return !/\$[A-Za-z_{(]|`/.test(nested[1]);
    if (v.startsWith("'")) {
        const end = v.indexOf("'", 1);
        const body = end < 0 ? v.slice(1) : v.slice(1, end);
        // A $ that a shell would expand (a name, ${…}, $(…)) means the text came unexpanded; $4096 in a SCRAM verifier doesn't.
        return body !== '' && !/\$[A-Za-z_{(]|`/.test(body);
    }
    const tag = dollarQuotes ? /^\$([A-Za-z_]\w*)?\$/.exec(v) : null;
    return !!tag && v.indexOf(tag[0], tag[0].length) > tag[0].length;
}

/** A template's placeholder (%s, {password}, <password>) or a masked value (********, xxxxxx, ••••) stands for a value; it isn't one. */
function templatePlaceholder(value: string): boolean {
    return /^(?:%[a-z]|\{\w*\}|<[^>]*>)$/i.test(value) || /^([*xX•●#])\1{2,}$/u.test(value);
}

/** user:password with a written-out password, or a written-out user with an empty one (a token as the user). */
function literalUserinfo(value: string): boolean {
    const v = value.replace(/^['"]+|['"]+$/g, '');
    const colon = v.indexOf(':');
    if (colon < 0 || SHELL_EXPANSION.test(v)) return false;
    const password = v.slice(colon + 1);
    if (templatePlaceholder(password || v.slice(0, colon))) return false;
    return password === '' ? v.slice(0, colon) !== '' : true;
}

const HEADER_NAME = /\b(?:(?:proxy-)?authorization|(?:x-)?(?:api|auth)[-_]?(?:key|token))\s*:/gi;
const PASSWORD_WORD = /passw(?:or)?d(?:\s|\/\*[\s\S]*?\*\/|--[^\n]*\n)*/gi;
// Options whose value names a file (curl's client key and certificates): the file holds the secret, the option doesn't.
const FILE_VALUED_OPTIONS = new Set(['key', 'cert', 'cacert', 'capath', 'pubkey', 'proxy-key', 'proxy-cert', 'proxy-cacert', 'proxy-capath', 'key-type', 'crlfile']);
const CREDENTIAL_WORDS = ['TOKEN', 'SECRET', 'PASSWORD', 'PASSWD', 'PASS', 'APIKEY', 'PGPASSWORD'];
// The libpq connection keys whose value is a credential: libpqCredentialWritten refuses a literal one, and the card withholds it.
const LIBPQ_CREDENTIAL_KEYS = ['password', 'sslpassword'];

/**
 * Whether a name says it holds a credential: its last _ or - segment is one (AWS_SESSION_TOKEN, client_secret,
 * refresh_token, PGPASSWORD, REDISCLI_AUTH), or it ends in an API, access, secret or private KEY. A word inside a
 * segment never counts, so GIT_ASKPASS, token_type and SORT_KEY don't. Bare KEY, AUTH and PWD name too many other
 * things (a storage key, --auth=trust, the working directory) to count.
 */
function credentialName(name: string): boolean {
    const upper = name.toUpperCase();
    if (upper === 'REDISCLI_AUTH') return true;
    const segments = upper.split(/[_-]+/).filter(Boolean);
    const last = segments[segments.length - 1] ?? '';
    if (CREDENTIAL_WORDS.includes(last)) return true;
    return last === 'KEY' && ['API', 'ACCESS', 'SECRET', 'PRIVATE'].includes(segments[segments.length - 2]);
}

/** A name that holds the credential itself, never a path to it: a password, token or secret. */
const holdsCredentialItself = (name: string): boolean =>
    ['TOKEN', 'SECRET', 'PASSWORD', 'PASSWD', 'PASS', 'PGPASSWORD'].includes(name.toUpperCase().split(/[_-]+/).filter(Boolean).pop() ?? '');

/** Whether text[at…] starts a shell assignment the shell makes: a prefix to a command, or one export or env names. */
function prefixAssignment(text: string, at: number): boolean {
    const before = text.slice(0, at).replace(/\s+$/, '');
    if (before === '' || /[;&|({\n]$/.test(before)) return true;
    if (/\b(?:export|env|local|readonly|(?:declare|typeset)(?:\s+-\w+)*)$/.test(before)) return true;
    // Another assignment word before it on the same command, as in A=1 TOKEN=… cmd; never part of the same word.
    if (!/\s$/.test(text.slice(0, at))) return false;
    const previous = /(\S+)$/.exec(before)?.[1] ?? '';
    return /^[A-Za-z_]\w*\+?=/.test(previous) && prefixAssignment(text, before.length - previous.length);
}

/** Each header value with a credential shape, read within its own word: up to its closing quote, or to unescaped space. */
function literalHeaderValue(text: string): boolean {
    for (const m of text.matchAll(HEADER_NAME)) {
        const at = (m.index ?? 0) + m[0].length;
        const quote = text[(m.index ?? 0) - 1];
        let value: string;
        if (quote === "'" || quote === '"') {
            const end = text.indexOf(quote, at);
            value = end < 0 ? text.slice(at) : text.slice(at, end);
            if (quote === '"' && SHELL_EXPANSION.test(value)) continue;
        } else {
            value = /^(?:\\\s|[^\s'"])*/.exec(text.slice(at))![0];
            if (SHELL_EXPANSION.test(value)) continue;
        }
        // An auth scheme (Bearer, Basic, token) comes before the credential itself.
        const credential = value.replace(/^(?:\\?\s)*(?:(?:Bearer|Basic|Token|Digest|Bot|ApiKey)\b|[A-Za-z]+(?=\\?\s))?(?:\\?\s)*/i, '');
        if (credential.trim() !== '') return true;
    }
    return false;
}

// Each issuer's token by its documented shape: GitHub's (gh?_ and 36 characters, github_pat_ and 82), GitLab's personal
// access token (glpat- and at least 20) and Slack's (numeric segments, then the secret; rotating ones start xoxe).
// A secret of one repeated character (a redacted value, XXXX) is a name. `upper`: the secret is random letters and digits,
// so one without a capital is a name too. Slack's secret is its last segment, after the numeric ones.
const ISSUED_TOKENS: Array<{ prefix: string; body: string; upper?: boolean }> = [
    { prefix: 'gh[pousr]_', body: '[A-Za-z0-9]{36}', upper: true },
    { prefix: 'github_pat_', body: '[A-Za-z0-9]{22}_[A-Za-z0-9]{59}', upper: true },
    { prefix: 'glpat-', body: '[A-Za-z0-9_-]{20,}', upper: true },
    { prefix: 'xox[abp]-', body: String.raw`\d+(?:-\d+){1,2}-[A-Za-z0-9]{6,}` },
    { prefix: String.raw`xoxe(?:\.xox[abp])?-`, body: String.raw`\d+-[A-Za-z0-9]{20,}` },
];
// A token starts a word, or follows = : a quote, a backtick or whitespace; after / or - its prefix is part of a name
// (fix/glpat-…).
const ISSUED_TOKEN_RES = ISSUED_TOKENS.map(t => ({ re: new RegExp(String.raw`(?<=^|[\s=:"'\x60])${t.prefix}(${t.body})(?![A-Za-z0-9_-])`, 'g'), upper: t.upper }));

/** A token an issuer hands out, written out anywhere on the line, in any field. */
function knownPrefixToken(text: string): boolean {
    return ISSUED_TOKEN_RES.some(({ re, upper }) => [...text.matchAll(re)].some(([, body]) => {
        const secret = upper ? body.replace(/[-_]/g, '') : body.split('-').pop()!;
        return new Set(secret).size > 1 && (!upper || /[A-Z]/.test(secret));
    }));
}

/** A URL's user info that writes out a credential: user:password, or a user name that starts the way a token does. */
function literalUrlUserinfo(text: string): boolean {
    for (const m of text.matchAll(/\b([a-z][a-z0-9+.-]*):\/\/([^/@\s]{1,400})@/gi)) {
        // A user name that is a token of its issuer's shape is one, whatever password follows it (masked, a placeholder or
        // a variable).
        const user = m[2].replace(/^['"]+/, '').split(':')[0];
        if (!SHELL_EXPANSION.test(user) && knownPrefixToken(user)) return true;
        if (SHELL_EXPANSION.test(m[2])) continue;
        if (literalUserinfo(m[2])) return true;
    }
    return false;
}

/**
 * A message holds a credential only as a token of its issuer's shape, or in a URL's user info. The card shows the exact
 * text that will be posted, so anything else credential-like is left on it for the approver to reject.
 */
function proseHoldsCredential(text: string): boolean {
    return knownPrefixToken(text) || literalUrlUserinfo(text);
}

/**
 * True when the text writes out a credential: a value, never a reference to one. Each shape names where a credential
 * goes and fires only on a written-out value (literalWord for shell words, sqlLiteral for SQL), so "$VAR", ${VAR},
 * $(cmd), an identifier and $1 never do. On a command line (`command`) the SQL shapes read only quoted strings: a
 * dollar-quote there could be shell variables ($A$B). SQL text the clients read (`any`) gets every shape.
 */
export function containsCredential(text: string, kind: 'command' | 'any' = 'any'): boolean {
    const dollarQuotes = kind === 'any';
    if (literalHeaderValue(text) || knownPrefixToken(text)) return true;
    if (literalUrlUserinfo(text)) return true;
    for (const m of text.matchAll(PASSWORD_WORD)) {
        const at = (m.index ?? 0) + m[0].length;
        const after = text.slice(at);
        // A connection string's or option's password=value, written with nothing around the =.
        // Only as its own word (a conninfo key, a URL query, --password=): PGPASSWORD= and the like are assignments.
        const own = /(?:^|[\s'"?&;]|--)$/.test(text.slice(0, m.index ?? 0));
        // After a SQL keyword it is a column: WHERE password=archived_password compares two columns.
        const sqlColumn = /\b(?:WHERE|AND|OR|NOT|SET|ON|WHEN|HAVING|SELECT)\s+$/i.test(text.slice(0, m.index ?? 0));
        if (own && !sqlColumn && m[0].length === (/passw(?:or)?d/i.exec(m[0])?.[0].length ?? 0) && after.startsWith('=') && literalWord(after.slice(1), true)) return true;
        // An option's name (--password, --no-password): psql's take no value, and the option loop below reads the rest.
        if (/-$/.test(text.slice(0, m.index ?? 0))) continue;
        // SQL's PASSWORD 'x', password = 'x' and the like: the keyword or column as its own word, with space or = before
        // the literal (POSTGRES_PASSWORD',… is a name in some other code).
        if (/[\w$]$/.test(text.slice(0, m.index ?? 0))) continue;
        const assigned = /^\s*\+?=\s*/.exec(after);
        if (!assigned && m[0].length === (/passw(?:or)?d/i.exec(m[0])?.[0].length ?? 0)) continue;
        if (sqlLiteral(assigned ? after.slice(assigned[0].length) : after, dollarQuotes)) return true;
    }
    {
        for (const m of text.matchAll(/\bidentified\s+(?:with\s+\S+\s+)?by\s+(?:password\s+)?/gi)) if (sqlLiteral(text.slice((m.index ?? 0) + m[0].length), dollarQuotes)) return true;
        // A literal compared with or assigned to a credential-named column on one statement; a bare KEY column is a
        // settings key.
        for (const m of text.matchAll(/["`]?(?<!\w)(\w+)["`]?\s*(?:=|<>|!=|(?:\bNOT\s+)?\bLIKE\b|(?:\bNOT\s+)?\bIN\s*\()\s*/gi)) {
            if (credentialName(m[1]) && sqlLiteral(text.slice((m.index ?? 0) + m[0].length), dollarQuotes)) return true;
        }
    }
    // An assignment the shell makes to a credential-named variable, bare (TOKEN=) or not: a prefix, or one export names.
    for (const m of text.matchAll(/(?<![\w-])([A-Za-z_][\w-]*)\+?=/g)) {
        if (!credentialName(m[1]) || !prefixAssignment(text, m.index ?? 0)) continue;
        if (literalWord(text.slice((m.index ?? 0) + m[0].length), holdsCredentialItself(m[1]))) return true;
    }
    // An option named for a credential, given a value; a password option only with =, since psql's takes none.
    for (const m of text.matchAll(/(?:^|[\s'"])--(?!no-)([a-z0-9-]+)(?=(=|\s+)(\S+))/gi)) {
        if (!credentialName(m[1]) || FILE_VALUED_OPTIONS.has(m[1].toLowerCase()) || m[3].startsWith('-')) continue;
        if (m[2] !== '=' && /^(?:password|passwd|pass)$/i.test(m[1])) continue;
        if (literalWord(m[3], holdsCredentialItself(m[1]))) return true;
    }
    // psql -v with a credential-named variable.
    for (const m of text.matchAll(/(?:^|\s)(?:-v|--set|--variable)(?:=|\s+|(?=[A-Za-z_]))['"]?([A-Za-z_]\w*)=(\S*)/g)) {
        if (credentialName(m[1]) && literalWord(m[2], holdsCredentialItself(m[1]))) return true;
    }
    const valueAfter = (rx: RegExp, check: (v: string) => boolean) => [...text.matchAll(rx)].some(m => check(m[1]));
    if (/\bcurl\b/.test(text)) {
        if (valueAfter(/(?:^|[\s'"])(?:-[A-Za-z]*[uU]\s*|--(?:proxy-)?user(?:=|\s+))(\S+)/g, literalUserinfo)) return true;
        if (valueAfter(/--(?:proxy-)?oauth2-bearer(?:=|\s+)(\S+)/g, v => literalWord(v, true))) return true;
    }
    // HTTPie's -a/--auth: user:password, or a bearer token with -A bearer.
    if (/(?:^|[\s;&|(])https?\s/.test(text) && valueAfter(/(?:^|\s)(?:-a|--auth)(?:=|\s+)(\S+)/g, v => literalUserinfo(v) || (!v.includes(':') && literalWord(v, true)))) return true;
    if (/\b(?:mysql|mariadb|mysqldump|mysqladmin)\b/.test(text) && valueAfter(/(?:^|\s)-p(\S+)/g, v => literalWord(v, true))) return true;
    if (/\bredis-cli\b/.test(text) && valueAfter(/(?:^|\s)(?:-a|--pass)(?:\s+|(?=\S))(\S+)/g, v => literalWord(v, true))) return true;
    return false;
}

let lastEvaluated: { command: string; cwd: string; commands: ResolvedCommand[] } | null = null;

/** The command, or SQL its clients read from a file (as the evaluator read them), writes out a credential. */
function carriesCredential(command: string, cwd: string): boolean {
    if (containsCredential(command, 'command')) return true;
    const sqlClient = (cmd: ResolvedCommand) => SQL_CLIS[cmd.name] || (cmd.name === 'snow' && cmd.args[0] === 'sql');
    try {
        // The parse evaluateBashLine just made, whose SQL inputs it has already read (sqlInputFor caches them). A shell a
        // SQL client runs is evaluated inside it and leaves its own, so then the line is parsed again.
        let commands = lastEvaluated?.command === command && lastEvaluated.cwd === cwd ? lastEvaluated.commands : null;
        if (!commands) {
            commands = extractCommands(command);
            if (commands[0]?.script) commands[0].script.cwd = cwd;
        }
        // A SQL client find -exec or xargs runs reads its files too, and its card can quote them.
        const steps = commands.flatMap(c => [c, ...innerGatedSteps(c).map(g => g.step)]);
        if (steps.some(libpqCredentialWritten)) return true;
        // Many steps can read one text, as in a loop over one file: each is scanned once.
        const renderTexts = (cmd: ResolvedCommand) => (cmd.name === 'render' ? psqlCommandTexts(renderPsqlArgs(cmd.args) ?? []) : []);
        const texts = [...new Set(steps.flatMap(cmd => sqlClient(cmd) ? sqlInputFor(cmd).texts : renderTexts(cmd)))];
        const postgres = new Set(steps.flatMap(cmd => cmd.name === 'psql' ? sqlInputFor(cmd).texts : renderTexts(cmd)));
        return texts.some(t => containsCredential(t) || (postgres.has(t) && sqlConninfoCredential(t)));
    } catch {
        return false;
    }
}

/**
 * A command the guard would hold or refuse that writes out a credential is refused with fixed text: neither its card
 * nor its refusal repeats any of it, and nothing is staged. Run with the credential in a variable, it takes the
 * ordinary card. A command that runs without approval is left alone.
 */
function refusingLiteralCredentials(command: string, verdict: GateEvaluation, cwd: string): GateEvaluation {
    if (verdict.action === 'allow' || !carriesCredential(command, cwd)) return verdict;
    return { action: 'block', reason: LITERAL_CREDENTIAL_REASON };
}

/**
 * Replicate main()'s decision ordering against a raw bash command string,
 * WITHOUT the approval-bypass step (that stays in the caller) and without any
 * process.exit / stderr:
 *   (1) hard block (first non-null checkHardBlock) ⇒ block
 *   (2) rm decision (first non-null checkRmDecision) ⇒ block
 *   (3) gated command: any gated step the guard refuses ⇒ block, else the first ⇒ gate
 *   else ⇒ allow
 *
 * Reasons are returned verbatim: hard-block reasons are the bare message
 * (the caller prefixes `BLOCKED: `); gated reasons are the bare gate reason;
 * rm reasons are already prefixed with `BLOCKED:`.
 *
 * `opts.skipGate` skips tier (3). The caller uses this for the post-approval
 * pass, which re-runs tiers (1) and (2) so a refused step in the line stays
 * refused after the gated verb was approved.
 *
 * `opts.cwd` is the working directory the command will run in — supplied by an
 * adapter that has it on its hook input (Claude's `cwd` field), else
 * process.cwd(). The scope predicates below resolve a bare `git push origin`
 * through it, and the conflict hard block finds the repository whose
 * in-progress operation it checks from it.
 *
 * LAB SCOPE (tier 2 and tier 3 only): in a Lab session, a gated verb aimed at a
 * lab target allows instead of holding, and a lab worktree path joins the rm
 * ephemeral allowlist. Tier 1 is never exempted. Both predicates must hold and
 * both fail closed — see "Lab-scoped exemption" above.
 *
 * `opts.localPg` is the host the local scratch Postgres exemption reads procfs
 * and the environment from; adapters leave it unset for the real one.
 */
export function evaluateBashCommand(
    command: string,
    opts: { skipGate?: boolean; cwd?: string; localPg?: LocalPgHost } = {},
): GateEvaluation {
    const cwd = opts.cwd ?? currentWorkingDir();
    if (clientShellVerdicts) return refusingLiteralCredentials(command, evaluateBashLine(command, opts), cwd);
    clientShellVerdicts = new Map();
    unreadScript = null;
    try {
        const verdict = evaluateBashLine(command, opts);
        // What an unread script inside the line runs is as unknown as the rest of an unread line.
        const unread = verdict.action !== 'block' && unreadScript ? { action: 'block' as const, reason: unreadReason(command, unreadScript) } : verdict;
        return refusingLiteralCredentials(command, unread, cwd);
    } finally {
        clientShellVerdicts = null;
    }
}

function evaluateBashLine(
    command: string,
    opts: { skipGate?: boolean; cwd?: string; localPg?: LocalPgHost },
): GateEvaluation {
    const commands = extractCommands(command);
    const ephemeralMktempVariables = findEphemeralMktempVariables(command);
    const lab = isLabSession();
    const cwd = opts.cwd ?? currentWorkingDir();
    if (commands[0]?.script) commands[0].script.cwd = cwd;
    lastEvaluated = { command, cwd, commands };

    // --- Hard block checks (no bypass, ever — lab included) ---
    for (const cmd of commands) {
        const reason = checkHardBlock(cmd) ?? stageAllDuringConflictReason(cmd, cwd);
        if (reason) {
            return { action: 'block', reason };
        }
    }
    const renderApi = renderApiLineReason(commands, command);
    if (renderApi) return { action: 'block', reason: renderApi };
    const redirectWrite = redirectProtectionReason(command, commands, cwd);
    if (redirectWrite) return { action: 'block', reason: redirectWrite };
    const onecliScriptTokens = onecliTokenInScripts(commands, command);
    if (onecliScriptTokens) return { action: 'block', reason: onecliScriptTokens };
    const selfKill = selfMatchingKillReason(commands, command);
    if (selfKill) return { action: 'block', reason: selfKill };
    const merge = noMergeReason(commands, cwd, command);
    if (merge) return { action: 'block', reason: merge };
    // A line the guard can't read the way bash runs it blocks and stays blocked on the approval replay: approval
    // can't clear what could not be read, the same as a shell taking its command from a variable.
    const unreadable = shellParseProblem(command);
    if (unreadable) return { action: 'block', reason: unreadable };
    const responseSecrets = responseSecretsReason(commands, command);
    if (responseSecrets) return { action: 'block', reason: responseSecrets };

    // --- rm-specific checks (three-tier protection) ---
    // Before the gate: a refused rm blocks the line rather than reaching an approval card it could never pass.
    for (const cmd of commands) {
        if (cmd.name === 'rm') {
            const proven = typeof cmd.pos === 'number'
                ? ephemeralMktempVariables.get(cmd.pos) ?? new Set<string>()
                : new Set<string>();
            const resolved = resolveEphemeralRmArgs(cmd, proven);
            let reason = checkRmDecision(resolved);
            if (reason && lab) {
                // Re-decide with lab worktree paths counted as ephemeral. Only
                // logged when it actually changes the outcome.
                const relaxed = checkRmDecision(resolved, { isExtraSafe: isLabWorktreePath });
                if (relaxed === null) {
                    logLabScope(`allowed rm against lab target ${resolved.args.filter(a => !a.startsWith('-')).join(' ')}`);
                }
                reason = relaxed;
            }
            if (reason) {
                return { action: 'block', reason };
            }
        }
    }

    // --- Gated checks ---
    if (!opts.skipGate) {
        // A step the guard refuses outright (one flag short of the scratch-Postgres exemption, a database it can't
        // name) is refused wherever it sits in the line: an earlier gated step must not turn it into an approvable card.
        let first: string | undefined;
        for (const step of gatedSteps(commands, command, cwd, lab, true, opts.localPg)) {
            if (step.fix) return { action: 'block', reason: `${step.fix}${readLoginHint(step.cmd)}`, ...(step.code ? { code: step.code } : {}) };
            first ??= placedReason(step.cmd, step.reason);
        }
        if (first !== undefined) return { action: 'gate', reason: first };
    }

    return { action: 'allow' };
}

// ── Legacy gate-file compatibility ────────────────────────────────────────────
// Current local Claude and Codex adapters use their native `ask` permission
// decision. The agent-writable marker below is retired — see
// `consumeGateApproval`. GATE_DIR itself still hosts the claim files.

export const GATE_DIR = '/tmp/.claude-destructive-gate';

export function computeGateHash(command: string): string {
    return createHash('sha256').update(command).digest('hex').slice(0, 16);
}

export function consumeGateApproval(_command: string): boolean {
    // RETIRED (nanoclaw #858). This used to unlink `<GATE_DIR>/<hash(command)>`
    // and answer true, which made the caller skip the approval gate outright.
    // GATE_DIR is under /tmp — agent-writable — and NOTHING in either tree ever
    // wrote that marker: the only real approval path is the session-DB gate
    // (`runGateRequest`), whose decision the HOST writes to inbound.db. So the
    // read granted nothing legitimate and was a pure self-approval door for any
    // process in the container that could create one file. It now answers false
    // unconditionally. The export stays because NanoClaw's in-tree Codex chain
    // validates its presence at load (codex-hooks/runner.ts `validateGuardCore`)
    // and older container images still call it.
    return false;
}

// ── One approval card per tool call (cross-process claim) ────────────────────
// A Codex tool call dispatches EVERY matched PreToolUse handler, and it does so
// CONCURRENTLY: `execute_handlers_with_metadata` pushes each handler onto a
// `FuturesUnordered` before awaiting any of them, and `should_block` is a plain
// `.any()` over all the results — there is no ordering and no short-circuit on a
// deny (codex-rs 0.154.0 `hooks/src/engine/dispatcher.rs`,
// `hooks/src/events/pre_tool_use.rs`). Measured on a real 0.154.0 run: two
// PreToolUse handlers started 0.7 ms apart and received the SAME `tool_use_id`.
//
// In a NanoClaw container there are two such handlers — the in-tree chain and
// this plugin's `codex-guard.ts` — and both reach the session-DB gate. Without a
// claim, one gated command raises TWO approval cards, each needing its own
// answer. It fails closed (both must approve), but it doubles approval traffic
// on exactly the commands that matter most.
//
// Deduping HERE, at the approval layer, rather than by silencing one chain, is
// what keeps it safe: both chains still evaluate the command in full, so no
// guard's coverage depends on the other running, and a third PreToolUse handler
// would join the same claim rather than add a third card.
//
// The protocol is two files per claim, in a shared /tmp dir, and it has to work
// between separate PROCESSES that start within a millisecond of each other:
//
//   <claim>.lock   created with O_EXCL. Exactly one process wins it and becomes
//                  the OWNER: it stages the request and publishes the id.
//   <claim>        written as `<claim>.tmp` then RENAMED, so it never exists in
//                  a half-written state. Losers read it to learn the owner's
//                  requestId and then poll the same decision.
//
// A loser that never sees `<claim>` appear — the owner crashed, or failed to
// stage — falls back to staging its own request. Two cards is a worse
// experience; no gate at all is a security failure, so the fallback is the
// fail-closed direction.

export const GATE_CLAIM_DIR = `${GATE_DIR}/claims`;

/** The longest wait an adapter may name; the host never keeps a card open longer. */
export const MAX_GATE_WAIT_SECONDS = 60 * 60;
/** What a hook whose adapter names no wait holds out for, and what the host allows a request that names none. */
const UNNAMED_GATE_WAIT_MS = 60 * 60 * 1000;
/** What a hook that filed no wait waited, and so how long the host keeps its card. */
const LEGACY_GATE_WAIT_MS = 60 * 60 * 1000;
/** Too little time left for anyone to answer a card, so none is posted. */
const MIN_GATE_WAIT_MS = 60 * 1000;
let gateDeadlineMs: number | undefined;

/**
 * Named once by an adapter whose runtime kills this hook process no sooner than `seconds` after `startedAtMs`. Every
 * gate the process then raises files and waits only the time left, so a second gate after a long first one still
 * answers before the kill. A runtime that lets the tool run when it kills a hook must never be named from a source
 * other than its own registration; an adapter that never calls this, or names no positive whole number of seconds,
 * waits the hour hooks always waited.
 */
export function nameGateWait(seconds: number, startedAtMs: number): void {
    gateDeadlineMs =
        Number.isSafeInteger(seconds) && seconds > 0 && Number.isFinite(startedAtMs)
            ? startedAtMs + Math.min(seconds, MAX_GATE_WAIT_SECONDS) * 1000
            : undefined;
}

/** The whole milliseconds left for the next gate (a process clock can be fractional): undefined when none was named. */
function namedGateWaitMs(): number | undefined {
    return gateDeadlineMs === undefined ? undefined : Math.floor(gateDeadlineMs - Date.now());
}

/** How long a loser waits for the owner to publish its requestId. */
const CLAIM_PUBLISH_TIMEOUT_MS = 15_000;
const CLAIM_POLL_INTERVAL_MS = 25;
/** Claims older than this are swept; matches the longest gate wait. */
const CLAIM_MAX_AGE_MS = MAX_GATE_WAIT_SECONDS * 1000;

/**
 * Identity of ONE approval card: the tool call, plus which gate is asking.
 *
 * `toolUseId` is what makes two handlers of the same tool call collide and two
 * different tool calls not. `action` is in the key so a single tool call that
 * legitimately needs two DIFFERENT approvals — a destructive gate and an
 * outbound-email gate — still raises one card each rather than collapsing into
 * whichever staged first and answering one question with the other's approval.
 *
 * The COMMAND is deliberately NOT in the key, and leaving it in was a real bug
 * caught before this shipped. The two guards do not see the same command string:
 * NanoClaw's in-tree chain runs its Bash sanitizer FIRST and gates on the
 * rewritten `unset <secret-vars> 2>/dev/null; <original>` form, while this
 * adapter gates on the raw command from the hook input — codex hands every
 * handler the same `input_json`, built once before any of them runs. Keying on
 * the command therefore produced two different keys for one tool call and both
 * guards staged anyway, exactly the behaviour the claim exists to remove. One
 * tool call is one command, so (toolUseId, action) is both sufficient and the
 * only thing the two chains can agree on.
 */
export function gateClaimKey(toolUseId: string, action: string): string {
    return createHash('sha256').update(`${toolUseId}\u0000${action}`).digest('hex').slice(0, 32);
}

/** Remove claim files older than the gate window. Best-effort, never throws. */
function sweepStaleClaims(nowMs: number): void {
    let entries: string[];
    try {
        entries = readdirSync(GATE_CLAIM_DIR);
    } catch {
        return;
    }
    for (const entry of entries) {
        const full = `${GATE_CLAIM_DIR}/${entry}`;
        try {
            if (nowMs - statSync(full).mtimeMs > CLAIM_MAX_AGE_MS) unlinkSync(full);
        } catch {
            // Gone already, or not ours to remove.
        }
    }
}

/**
 * Which `delivered.status` values mean a human has ANSWERED the card.
 *
 * Extracted and exported because this predicate, not the SQLite plumbing around
 * it, is where the bug was: an earlier revision treated the mere PRESENCE of a
 * row as decided, which made every `pending` card — the live, unanswered state —
 * look settled. The DB path is a hardcoded container mount, so the round trip
 * cannot be driven from a unit test; the predicate can, exhaustively.
 *
 * An unknown status is NOT decided: a future status this code has never heard of
 * is more likely a new in-flight state than a new terminal one, and guessing
 * "decided" is the answer that silently duplicates approval cards.
 */
export function isDecidedGateStatus(status: string | null | undefined): boolean {
    return status === 'delivered' || status === 'failed';
}

/**
 * Has this requestId ALREADY been decided?
 *
 * A live peer publishes an id that nothing has answered yet, so a published id
 * that already carries a `delivered` row is not a peer to wait on — it is a past
 * decision being replayed, and honouring it would hand this tool call an
 * approval a human gave to a different command.
 *
 * The claim directory lives under /tmp, which an agent can write to, so this is
 * the one check that cannot be skipped: without it, planting a claim pointing at
 * any previously-approved requestId skips the gate outright. (It also covers the
 * no-attacker case — a `tool_use_id` repeating inside the sweep window would
 * otherwise reuse the earlier decision.)
 *
 * DECIDED means `delivered` or `failed` — NOT `pending`. The host writes a
 * `pending` row the moment it posts the card and leaves it there for the whole
 * decision window (nanoclaw `src/modules/bash-gate/index.ts` →
 * `src/modules/mailbox/ops/delivery.ts`), so `pending` is precisely the state a
 * loser SHOULD wait on. Counting it as decided fails safe but reintroduces the
 * duplicate cards this whole mechanism removes: every loser arriving more than
 * one host poll (~1s) after the owner staged would raise its own card, and a
 * command needing both the destructive and the email gate would raise four.
 * Every other reader agrees — `pollDeliveredTable` below, and nanoclaw's
 * `container/agent-runner/src/db/delivery-acks.ts`, both treat `pending` as
 * unresolved.
 *
 * Unreadable DB, missing table, anything unexpected: answer TRUE. "I could not
 * check" must refuse the shortcut and make the caller stage its own card, never
 * wave it through.
 */
export function gateRequestAlreadyDecided(requestId: string): boolean {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { Database } = require('bun:sqlite') as typeof import('bun:sqlite');
    let db: import('bun:sqlite').Database | undefined;
    try {
        db = new Database(NANOCLAW_INBOUND_DB, { readonly: true });
        db.exec('PRAGMA busy_timeout = 2000');
        const row = db.prepare('SELECT status FROM delivered WHERE message_out_id = ?').get(requestId) as
            | { status?: string }
            | undefined
            | null;
        return isDecidedGateStatus(row?.status);
    } catch {
        return true;
    } finally {
        try {
            db?.close();
        } catch {
            // Nothing left to do.
        }
    }
}

export type GateClaim =
    | { owner: true }
    /** Another process owns the card; poll `requestId` for the shared decision. */
    | { owner: false; requestId: string }
    /** Nobody published in time — stage your own request (fail-closed). */
    | { owner: false; requestId: null };

/**
 * Claim the right to stage the approval card for `key`, or find out who did.
 *
 * The winner MUST follow up with `publishGateClaim` (on a successful stage) or
 * `abandonGateClaim` (on a failure), or every peer waits out
 * CLAIM_PUBLISH_TIMEOUT_MS and stages its own.
 *
 * Any filesystem failure answers `{ owner: true }`: unable to coordinate means
 * behaving exactly as this code did before the claim existed.
 */
export function claimGateRequest(key: string, nowMs: number = Date.now()): GateClaim {
    const lockPath = `${GATE_CLAIM_DIR}/${key}.lock`;
    const claimPath = `${GATE_CLAIM_DIR}/${key}`;
    try {
        mkdirSync(GATE_CLAIM_DIR, { recursive: true });
        sweepStaleClaims(nowMs);
    } catch {
        return { owner: true };
    }

    try {
        closeSync(openSync(lockPath, 'wx'));
        return { owner: true };
    } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== 'EEXIST') return { owner: true };
    }

    // Someone else holds the lock. Wait for them to publish the requestId.
    const deadline = nowMs + CLAIM_PUBLISH_TIMEOUT_MS;
    while (Date.now() < deadline) {
        try {
            const requestId = readFileSync(claimPath, 'utf-8').trim();
            if (requestId) return { owner: false, requestId };
        } catch {
            // Not published yet, or the owner abandoned it — the lock's absence
            // means the latter, and racing for it now would just duplicate the
            // wait, so keep polling until the deadline either way.
        }
        if (!existsSync(lockPath)) break;
        sleepSync(CLAIM_POLL_INTERVAL_MS);
    }
    // One last look: the owner may have published between the final read and
    // the lock disappearing.
    try {
        const requestId = readFileSync(claimPath, 'utf-8').trim();
        if (requestId) return { owner: false, requestId };
    } catch {
        // Genuinely nothing published.
    }
    return { owner: false, requestId: null };
}

/** Publish the owner's requestId, atomically, so losers can poll the same decision. */
export function publishGateClaim(key: string, requestId: string): void {
    const claimPath = `${GATE_CLAIM_DIR}/${key}`;
    try {
        // Written then renamed: a loser must never read a half-written id.
        writeFileSync(`${claimPath}.tmp`, requestId);
        renameSync(`${claimPath}.tmp`, claimPath);
    } catch {
        // A loser falls back to staging its own request — two cards, never none.
    }
}

/** Release a claim the owner could not stage, so a peer can take it over. */
export function abandonGateClaim(key: string): void {
    try {
        unlinkSync(`${GATE_CLAIM_DIR}/${key}.lock`);
    } catch {
        // Never created, or already gone.
    }
}

// ── NanoClaw session-DB approval gate ────────────────────────────────────────
// NOT a side-channel IPC: this rides NanoClaw v2's sole IO surface — the two
// session DBs ("everything is a message"). Direct writes to /workspace/outbound.db
// and polling reads from
// /workspace/inbound.db (both host-managed mounts). Schema stays in sync with
// container/agent-runner/src/db/{connection,messages-out,delivery-acks}.ts in
// the nanoclaw-v2 repo — any schema change there needs a matching change here.

/** Synchronous sleep using Atomics.wait (no busy loop). */
const SLEEP_BUFFER = new Int32Array(new SharedArrayBuffer(4));
export function sleepSync(ms: number): void {
    Atomics.wait(SLEEP_BUFFER, 0, 0, ms);
}

/**
 * A gate's wait written once, as steps: each `yield` is a pause in milliseconds. A hook that runs as its own process
 * drives it with `driveGate`, blocking only itself. A plugin loaded into the agent's server drives it with
 * `driveGateAsync`: a synchronous wait there freezes the server, whose runner stops hearing it and tears it down.
 */
export type GateSteps = Generator<number, GateDecision, void>;

export function driveGate(steps: GateSteps): GateDecision {
    for (let step = steps.next(); ; step = steps.next()) {
        if (step.done) return step.value;
        sleepSync(step.value);
    }
}

export async function driveGateAsync(steps: GateSteps): Promise<GateDecision> {
    for (let step = steps.next(); ; step = steps.next()) {
        if (step.done) return step.value;
        await new Promise((resolve) => setTimeout(resolve, step.value));
    }
}

/**
 * Write a request_bash_gate system action to outbound.db. requestId === id,
 * so the container side can poll `delivered` with that same string to learn
 * whether the admin approved. seq must be odd (container-side convention —
 * host uses even). We compute seq under BEGIN IMMEDIATE to serialize against
 * any concurrent writeMessageOut from the agent-runner process.
 */
export type GateAction = 'request_destructive_gate' | 'request_bash_gate' | 'request_prod_gate' | 'request_send_gate';

/** The host-side handler each gate stages for. NanoClaw's in-tree hooks file the same actions through these names. */
export const DESTRUCTIVE_GATE_ACTION = 'request_destructive_gate' satisfies GateAction;
export const PROD_GATE_ACTION = 'request_prod_gate' satisfies GateAction;
export const EMAIL_GATE_ACTION = 'request_bash_gate' satisfies GateAction;
export const SEND_GATE_ACTION = 'request_send_gate' satisfies GateAction;

/** Where a tool call's shell command runs: the tool's `workdir`, relative to the hook cwd, else the hook cwd. */
export function shellCwdOf(call: { cwd?: unknown; tool_input?: Record<string, unknown> }): string {
    const hookCwd = typeof call.cwd === 'string' ? call.cwd : process.cwd();
    const workdir = call.tool_input?.workdir;
    return typeof workdir === 'string' && workdir ? pathResolve(hookCwd, workdir) : hookCwd;
}

/** What the host is told beside the command: an email's card fields, or the exact text a Slack post delivers. */
/** A Slack post's parts as the payload holds them, for a host card that describes the post instead of showing it. */
export interface PostFields {
    text: string;
    channel?: string;
    notification?: string;
}

export type GateRequestCard = EmailCard & { sendParts?: string[]; textFlattened?: boolean; textInFile?: boolean; postFields?: PostFields };

/**
 * The staged request as the host reads it. `toolUseId` is set only for a gate that joins the shared one-card claim:
 * NanoClaw's in-tree email hook joins a peer's card only when the stored request equals, field for field, the one it
 * would file itself for the same tool call, and that one carries the tool call.
 */
export function gateRequestContent(
    requestId: string,
    label: string,
    summary: string,
    command: string,
    action: GateAction,
    card: GateRequestCard = {},
    toolUseId?: string,
    waitMs?: number,
    deadlineAt?: number,
): string {
    return JSON.stringify({
        action,
        requestId,
        label,
        summary,
        // The host renders a bounded head+tail preview and retains the full
        // command in its approval record. Truncating here would discard final
        // arguments before the approver or audit trail could inspect them.
        command,
        ...(card.pureSend ? { pureSend: true } : {}),
        ...(card.fullSummary !== undefined ? { fullSummary: card.fullSummary } : {}),
        ...(card.wholeEmail !== undefined ? { wholeEmail: card.wholeEmail } : {}),
        ...(card.sendParts !== undefined ? { sendParts: card.sendParts } : {}),
        ...(card.textFlattened ? { textFlattened: true } : {}),
        ...(card.textInFile ? { textInFile: true } : {}),
        ...(card.postFields !== undefined ? { postFields: card.postFields } : {}),
        ...(toolUseId ? { toolUseId } : {}),
        // The host keeps the card open no longer than this; a request without it gets the hour hooks used to wait.
        ...(waitMs !== undefined ? { waitMs } : {}),
        // The instant this hook stops accepting an answer: the host closes the card then, and the hook reads an answer
        // that lands later as a timeout. Peers with their own instant still share one card.
        ...(deadlineAt !== undefined ? { deadlineAt } : {}),
    });
}

/** The email request a gate stages for `verdict`, byte for byte as runEmailGate writes it. */
export function emailGateRequestContent(
    requestId: string,
    verdict: EmailGateVerdict,
    command: string,
    toolUseId?: string,
    waitMs?: number,
    deadlineAt?: number,
): string {
    const { label, summary, card } = emailGateFields(verdict);
    return gateRequestContent(requestId, label, summary, command, EMAIL_GATE_ACTION, card, toolUseId, waitMs, deadlineAt);
}

export function writeGateRequest(
    label: string,
    summary: string,
    command: string,
    action: GateAction = 'request_destructive_gate',
    card: GateRequestCard = {},
    toolUseId?: string,
    waitMs?: number,
    deadlineAt?: number,
): string {
    // Dynamic import so non-NanoClaw environments (plain Claude Code) never
    // touch bun:sqlite — the module is only present under bun runtime.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { Database } = require('bun:sqlite') as typeof import('bun:sqlite');

    const requestId = `gate-${Date.now()}-${randomBytes(4).toString('hex')}`;
    const content = gateRequestContent(requestId, label, summary, command, action, card, toolUseId, waitMs, deadlineAt);

    const outbound = new Database(NANOCLAW_OUTBOUND_DB);
    outbound.exec('PRAGMA busy_timeout = 5000');
    const inbound = new Database(NANOCLAW_INBOUND_DB, { readonly: true });
    inbound.exec('PRAGMA busy_timeout = 5000');
    try {
        outbound.exec('BEGIN IMMEDIATE');
        try {
            const maxOut = (outbound
                .prepare('SELECT COALESCE(MAX(seq), 0) AS m FROM messages_out')
                .get() as { m: number }).m;
            const maxIn = (inbound
                .prepare('SELECT COALESCE(MAX(seq), 0) AS m FROM messages_in')
                .get() as { m: number }).m;
            const max = Math.max(maxOut, maxIn);
            const seq = max % 2 === 0 ? max + 1 : max + 2; // next odd

            outbound
                .prepare(
                    `INSERT INTO messages_out (id, seq, timestamp, kind, content)
                     VALUES ($id, $seq, datetime('now'), 'system', $content)`,
                )
                .run({ $id: requestId, $seq: seq, $content: content });
            outbound.exec('COMMIT');
        } catch (err) {
            try { outbound.exec('ROLLBACK'); } catch { /* ignore */ }
            throw err;
        }
    } finally {
        outbound.close();
        inbound.close();
    }

    return requestId;
}

/**
 * The receipt the host writes when it approves a request: a hash of the request as it read it, so an approval names the
 * exact request it was given. The host hashes the parsed request re-serialized, which for a request this hook or the
 * in-tree one wrote as `JSON.stringify` output is the same bytes.
 */
export function gateReceiptOf(content: string): string {
    return 'gate-v1:' + createHash('sha256').update(JSON.stringify(JSON.parse(content)), 'utf8').digest('hex');
}

/**
 * What a `delivered` row says about a request whose receipt should be `receipt`: null while it is undecided, and
 * 'refused' for an approval whose receipt is missing or names another request.
 */
export function deliveredDecision(
    row: { status?: string; gate_receipt?: string | null } | undefined | null,
    receipt: string,
): 'approved' | 'denied' | 'refused' | null {
    if (row?.status === 'failed') return 'denied';
    if (row?.status !== 'delivered') return null;
    return row.gate_receipt === receipt ? 'approved' : 'refused';
}

/**
 * The host's refusal of a request it posted no card for, which says how to send again rather than that a person
 * declined; null for any other row.
 */
export function hostRefusal(row: { status?: string; error?: string | null } | undefined | null): string | null {
    return row?.status === 'failed' && typeof row.error === 'string' && /^Email send refused before any card:/.test(row.error) ? row.error : null;
}

/**
 * The receipt to expect for a peer's request this hook would wait on: the stored request's own, when it matches the one
 * this hook would file, field for field apart from its id; null otherwise, so the hook stages its own card.
 */
export function peerReceipt(stored: string | null, own: string): string | null {
    if (stored === null) return null;
    try {
        const { requestId: _theirs, deadlineAt: _theirDeadline, ...peer } = JSON.parse(stored) as Record<string, unknown>;
        const { requestId: _ours, deadlineAt: _ourDeadline, ...mine } = JSON.parse(own) as Record<string, unknown>;
        const keys = new Set([...Object.keys(peer), ...Object.keys(mine)]);
        for (const key of keys) if (JSON.stringify(peer[key]) !== JSON.stringify(mine[key])) return null;
        return gateReceiptOf(stored);
    } catch {
        return null;
    }
}

/**
 * peerReceipt for a peer named by a shared claim: also null unless the stored request is the row the claim named and
 * this hook's request names its tool call, since the claim lives in a file any process in the session can write.
 */
export function claimedPeerReceipt(stored: string | null, requestId: string, own: string): string | null {
    if (stored === null) return null;
    try {
        const { requestId: theirs } = JSON.parse(stored) as Record<string, unknown>;
        const { toolUseId } = JSON.parse(own) as Record<string, unknown>;
        if (theirs !== requestId || typeof toolUseId !== 'string' || !toolUseId) return null;
    } catch {
        return null;
    }
    return peerReceipt(stored, own);
}

/**
 * The instant a staged request stops accepting an answer. A request from a hook that files no deadline ends where the
 * host ends its card: the time in its id plus the wait it filed, or the hour such hooks wait.
 */
function filedDeadline(stored: string | null, requestId: string): number {
    let filed: { deadlineAt?: unknown; waitMs?: unknown } = {};
    try {
        filed = (JSON.parse(stored ?? 'null') as typeof filed | null) ?? {};
    } catch {
        // Unreadable: nothing below is filed, so the id and the hour decide.
    }
    if (typeof filed.deadlineAt === 'number' && Number.isFinite(filed.deadlineAt)) return filed.deadlineAt;
    const askedAt = Number(/^gate-(\d+)-/.exec(requestId)?.[1] ?? Number.NaN);
    if (!Number.isFinite(askedAt)) return -Infinity;
    const waitMs = typeof filed.waitMs === 'number' && Number.isFinite(filed.waitMs) && filed.waitMs >= 1
        ? Math.min(Math.floor(filed.waitMs), MAX_GATE_WAIT_SECONDS * 1000)
        : LEGACY_GATE_WAIT_MS;
    return askedAt + waitMs;
}

/** The request a peer staged under `requestId`, as outbound.db holds it; null when it can't be read. */
function stagedRequest(requestId: string): string | null {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { Database } = require('bun:sqlite') as typeof import('bun:sqlite');
    let db: import('bun:sqlite').Database | undefined;
    try {
        db = new Database(NANOCLAW_OUTBOUND_DB, { readonly: true });
        db.exec('PRAGMA busy_timeout = 2000');
        const row = db.prepare('SELECT content FROM messages_out WHERE id = ?').get(requestId) as { content?: unknown } | null | undefined;
        return typeof row?.content === 'string' ? row.content : null;
    } catch {
        return null;
    } finally {
        try {
            db?.close();
        } catch {
            // Nothing left to do.
        }
    }
}

const RECEIPT_REFUSAL = "Refused: the host's approval does not name the request this hook staged (its receipt differs or is missing), so the command was not run. Ask for approval again.";

/**
 * Poll inbound.db's `delivered` table for the host's decision on our
 * requestId. delivered writes come from:
 *   - admin click-through → bash-gate handler writes status='delivered'
 *   - admin rejects / the card's window ends on the host → status='failed'
 *
 * Opening a fresh connection per poll (instead of persisting one) sidesteps
 * cross-mount visibility issues where a long-held SQLite reader can freeze
 * on an early snapshot and never see host writes — the same reason
 * inbound.db forces journal_mode=DELETE.
 */
export function pollDeliveredTable(
    requestId: string,
    timeoutMs: number,
    receipt: string,
    onRefused?: (refusal: string) => void,
): GateDecision {
    return driveGate(pollDeliveredSteps(requestId, Date.now() + timeoutMs, receipt, onRefused));
}

/** Polls until `deadline`, an instant rather than a duration, so no pause before the first poll can move it. */
export function* pollDeliveredSteps(
    requestId: string,
    deadline: number,
    receipt: string,
    onRefused?: (refusal: string) => void,
): GateSteps {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { Database } = require('bun:sqlite') as typeof import('bun:sqlite');

    while (Date.now() < deadline) {
        const db = new Database(NANOCLAW_INBOUND_DB, { readonly: true });
        db.exec('PRAGMA busy_timeout = 2000');
        let decision: ReturnType<typeof deliveredDecision>;
        let refusedBeforeCard: string | null;
        try {
            const row = db
                .prepare('SELECT * FROM delivered WHERE message_out_id = ?')
                .get(requestId) as { status?: string; gate_receipt?: string | null; error?: string | null } | undefined;
            decision = deliveredDecision(row, receipt);
            refusedBeforeCard = hostRefusal(row);
        } catch {
            // Schema mismatch (old session DB, table missing) — treat as
            // denied rather than busy-loop forever against a broken surface.
            db.close();
            return 'denied';
        } finally {
            db.close();
        }
        if (decision === 'refused' || refusedBeforeCard !== null) {
            const refusal = refusedBeforeCard ?? RECEIPT_REFUSAL;
            if (onRefused) onRefused(refusal);
            else process.stderr.write(`${refusal}\n`);
            return 'denied';
        }
        // An answer read at or after the deadline is a timeout: the card has closed by then, and approving late must
        // not release a command the host has already reported as not run.
        if (decision === 'approved' && Date.now() >= deadline) return 'timeout';
        if (decision) return decision;
        yield 500;
    }
    return 'timeout';
}

/**
 * Lower-level NanoClaw session-DB approval gate, parameterized on the gate
 * `action`. Stage an approval request on outbound.db, then poll inbound.db's
 * `delivered` table for the host's decision, for as long as the registration
 * that started this hook names (an hour when it names none).
 *
 * `opts.action` selects the host-side handler the staged request routes to:
 *   - 'request_destructive_gate' — the destructive-command gate (default path).
 *   - 'request_bash_gate'        — the generic bash gate (email gate uses this).
 *   - 'request_prod_gate'        — a production change or a deleted dev datastore; the host counts only an owner's or admin's click.
 *   - 'request_send_gate'        — a Slack post in a person's name; only an owner or admin answers it.
 *
 * Fail-closed: if writeGateRequest throws (session DBs in a broken state),
 * returns 'denied'. The CALLER emits the stderr/exit — this function never
 * touches process.exit so it stays reusable across hooks.
 *
 * `opts.onStageError` (optional) fires with the staging error before the
 * fail-closed 'denied' return, so a caller can reproduce the original
 * "could not stage approval request" message distinct from an admin denial.
 */
export function runGateRequest(
    command: string,
    reason: string,
    opts: {
        action: GateAction;
        onStageError?: (err: unknown) => void;
        // Card title and body. Either one omitted falls back to `reason`.
        label?: string;
        summary?: string;
        // The tool call this gate belongs to (`tool_use_id` from the PreToolUse
        // hook input). When given, concurrently-dispatched guards for the SAME
        // tool call share ONE approval card instead of raising one each — see
        // `claimGateRequest`. Omitted, behaviour is exactly as before.
        toolUseId?: string;
        // The email gate's word on whether the card may leave the command off (EmailGateVerdict), or a post's text.
        card?: GateRequestCard;
        // Hears why an approval that names another request, or none, released nothing.
        onRefused?: (refusal: string) => void;
    },
): GateDecision {
    return driveGate(gateRequestSteps(command, reason, opts));
}

export function* gateRequestSteps(command: string, reason: string, opts: Parameters<typeof runGateRequest>[2]): GateSteps {
    const label = opts.label ?? reason;
    const summary = opts.summary ?? reason;
    const waitMs = namedGateWaitMs();
    if (waitMs !== undefined && waitMs < MIN_GATE_WAIT_MS) return 'timeout';
    const deadlineAt = Date.now() + (waitMs ?? UNNAMED_GATE_WAIT_MS);
    const key = opts.toolUseId ? gateClaimKey(opts.toolUseId, opts.action) : null;
    if (key) {
        const claim = claimGateRequest(key);
        if (!claim.owner && claim.requestId && !gateRequestAlreadyDecided(claim.requestId)) {
            // A peer guard already staged this exact card. Wait on ITS decision
            // so the human answers once and both guards honour that one answer.
            const own = gateRequestContent(claim.requestId, label, summary, command, opts.action, opts.card, opts.toolUseId, waitMs, deadlineAt);
            const stored = stagedRequest(claim.requestId);
            const receipt = claimedPeerReceipt(stored, claim.requestId, own);
            // The card closes at the instant its owner's wait ends; answers after it are not read as approvals here either.
            if (receipt) return yield* pollDeliveredSteps(claim.requestId, Math.min(deadlineAt, filedDeadline(stored, claim.requestId)), receipt, opts.onRefused);
        }
        // Either we own the claim, or nobody published in time. Both stage
        // below; the second case is the fail-closed fallback (two cards beats
        // no gate).
    }

    let requestId: string;
    try {
        requestId = writeGateRequest(label, summary, command, opts.action, opts.card, key ? opts.toolUseId : undefined, waitMs, deadlineAt);
    } catch (err) {
        // If we can't even stage the request, the session DBs are in a broken
        // state. Deny rather than silently allowing — the gate is fail-closed.
        if (key) abandonGateClaim(key);
        opts.onStageError?.(err);
        return 'denied';
    }
    if (key) publishGateClaim(key, requestId);

    const receipt = gateReceiptOf(gateRequestContent(requestId, label, summary, command, opts.action, opts.card, key ? opts.toolUseId : undefined, waitMs, deadlineAt));
    return yield* pollDeliveredSteps(requestId, deadlineAt, receipt, opts.onRefused);
}

/**
 * NanoClaw destructive-command session-DB approval gate. Thin wrapper over
 * runGateRequest with action='request_destructive_gate'.
 *
 * SIGNATURE IS LOAD-BEARING — `(command, reason, onStageError?, toolUseId?, cwd?)`.
 * Existing callers (block-destructive.ts, opencode-guard.ts) pass the
 * onStageError callback as the 3rd positional arg. Do NOT add a positional
 * `action` here; route action selection through runGateRequest instead.
 *
 * `toolUseId` is APPENDED rather than folded into an options object for the same
 * reason: a caller on an older container image passes three arguments and keeps
 * working, and a caller that passes four gets one approval card per tool call
 * even when two guards gate the same command concurrently. `cwd` is appended
 * for the same reason; it lets the description match a lab-scope verdict. `onRefused` too: it hears an approval that
 * names another request, which answers 'denied'.
 */
export function runNanoclawGate(
    command: string,
    reason: string,
    onStageError?: (err: unknown) => void,
    toolUseId?: string,
    cwd?: string,
    onRefused?: (refusal: string) => void,
): GateDecision {
    return driveGate(nanoclawGateSteps(command, reason, onStageError, toolUseId, cwd, onRefused));
}

export const runNanoclawGateAsync = (...args: Parameters<typeof runNanoclawGate>): Promise<GateDecision> =>
    driveGateAsync(nanoclawGateSteps(...args));

export function* nanoclawGateSteps(...[command, reason, onStageError, toolUseId, cwd, onRefused]: Parameters<typeof runNanoclawGate>): GateSteps {
    const action = changesProduction(command, cwd) ? PROD_GATE_ACTION : DESTRUCTIVE_GATE_ACTION;
    return yield* gateRequestSteps(command, reason, { action, onStageError, toolUseId, ...describeGate(command, reason, cwd), onRefused });
}

const heldOnDev = (step: GatedStep): boolean => step.cmd === step.outer && renderDevHeld(step.cmd) !== null;

const heldRead = (step: GatedStep): boolean => step.cmd.name === 'render' && step.reason.includes(RENDER_READ_HOLD);

const onProduction = (step: GatedStep): boolean => step.reason.includes(CLIENT_PROGRAM_GATE)
    || (!heldOnDev(step) && (step.cmd.name === 'render' || step.reason.includes(RENDER_CHANGE_REASON) || /\brender\b/.test(step.cmd.raw)));

/**
 * Whether the gate needs an owner's or admin's click: a step that may change Render production, being a render step or
 * one whose verdict came from a render command it runs (a SQL client's shell escape, inline or from a file), or one that
 * deletes a listed dev datastore. A command the guard cannot read counts if it names render.
 */
export function changesProduction(command: string, cwd: string = currentWorkingDir()): boolean {
    try {
        const commands = extractCommands(command);
        if (commands[0]?.script) commands[0].script.cwd = cwd;
        return [...gatedSteps(commands, command, cwd, isLabSession(), false)].some(step => onProduction(step) || (heldOnDev(step) && renderDeletesDatastore(step.cmd)));
    } catch {
        return /\brender\b/.test(command);
    }
}

/**
 * NanoClaw email session-DB approval gate. Thin wrapper over runGateRequest
 * with action='request_bash_gate' — the same host-side handler the in-tree
 * email gate uses (nanoclaw claude.ts createEmailGateHook).
 *
 * `(command, reason, onStageError?, summary?)` — the first three positionals
 * match runNanoclawGate (load-bearing: existing callers/tests pass onStageError
 * 3rd). The optional 4th `summary` carries evaluateEmailSend's structured card
 * body (from/to/cc/bcc/body); when omitted, the card falls back to `reason` for
 * both label and summary. Threading summary gives OpenCode's approval card the
 * same structured content as Claude's in-tree card (S-QA2 parity). The 6th
 * `card` carries the verdict's own `pureSend`, `fullSummary` and `wholeEmail`: the host leaves
 * the command off the card only when one of the first two is set; `wholeEmail` is for a host that puts the whole message
 * in front of the approver when the card cuts it. The 7th carries the verdict's draft and account bindings: once
 * approved, the account the send would go from is checked again and the draft is re-read, and a change is refused
 * through `onChanged` and answers 'denied'.
 */
export function runEmailGate(
    command: string,
    reason: string,
    onStageError?: (err: unknown) => void,
    summary?: string,
    toolUseId?: string,
    card?: EmailCard,
    draft?: { binding?: DraftBinding; account?: AccountBinding; onChanged: (refusal: string) => void; gwsBin?: string },
): GateDecision {
    return driveGate(emailGateSteps(command, reason, onStageError, summary, toolUseId, card, draft));
}

export const runEmailGateAsync = (...args: Parameters<typeof runEmailGate>): Promise<GateDecision> =>
    driveGateAsync(emailGateSteps(...args));

export function* emailGateSteps(...[command, reason, onStageError, summary, toolUseId, card, draft]: Parameters<typeof runEmailGate>): GateSteps {
    const decision = yield* gateRequestSteps(command, reason, { action: EMAIL_GATE_ACTION, onStageError, summary, toolUseId, card, onRefused: draft?.onChanged });
    if (decision !== 'approved' || !draft) return decision;
    const refusal = (draft.account ? accountChangedSince(draft.account) : null)
        ?? (draft.binding ? draftChangedSince(draft.binding, draft.gwsBin) : null);
    if (refusal === null) return 'approved';
    draft.onChanged(refusal);
    return 'denied';
}

/**
 * NanoClaw approval for a Slack post in a person's name (`evaluateSlackPost`). `send.sendParts` is the exact text, when
 * the command is that one post: a session with no conversation gets a card only when it can show it; `send.textFlattened`
 * marks text rendered from Slack blocks. `payload.binding` is the file the card showed: once approved, a changed or
 * retargeted file refuses the post. That refusal, or an approval that names another request, reaches `onChanged`, and
 * the gate answers 'denied'.
 */
export function runSendGate(
    command: string,
    reason: string,
    onStageError?: (err: unknown) => void,
    summary?: string,
    toolUseId?: string,
    send: { sendParts?: string[]; textFlattened?: boolean; textInFile?: boolean; postFields?: PostFields } & EmailCard = {},
    payload?: { binding?: PayloadBinding; onChanged: (refusal: string) => void },
): GateDecision {
    return driveGate(sendGateSteps(command, reason, onStageError, summary, toolUseId, send, payload));
}

export const runSendGateAsync = (...args: Parameters<typeof runSendGate>): Promise<GateDecision> =>
    driveGateAsync(sendGateSteps(...args));

export function* sendGateSteps(...[command, reason, onStageError, summary, toolUseId, send = {}, payload]: Parameters<typeof runSendGate>): GateSteps {
    const card: GateRequestCard = {
        ...(send.sendParts ? { sendParts: send.sendParts, ...(send.textFlattened ? { textFlattened: true } : {}) } : {}),
        ...(send.pureSend ? { pureSend: true } : {}),
        ...(send.fullSummary !== undefined ? { fullSummary: send.fullSummary } : {}),
        ...(send.wholeEmail !== undefined ? { wholeEmail: send.wholeEmail } : {}),
        ...(send.textInFile ? { textInFile: true } : {}),
        ...(send.postFields ? { postFields: send.postFields } : {}),
    };
    const decision = yield* gateRequestSteps(command, reason, { action: SEND_GATE_ACTION, onStageError, summary, toolUseId, card, onRefused: payload?.onChanged });
    if (decision !== 'approved' || !payload?.binding) return decision;
    const refusal = payloadChangedSince(payload.binding);
    if (refusal === null) return 'approved';
    payload.onChanged(refusal);
    return 'denied';
}

// ── Repositories agents never merge into ─────────────────────────────────────
// Some repositories belong to another team: agents open draft pull requests there and hand them over, and never
// merge or push to a protected branch. Which repositories and branches is deployment data in an untracked
// `merge-scope.local.json`, found like lab-scope.local.json:
//   {"noMerge": {"<org>/<repo>": ["<protected branch>", …]}, "workgroups": ["<workgroup id>", …]}
// No file refuses nothing. A file that can't be read or parsed refuses every merge it can see. A merge or protected
// push the guard can tie to a listed repository is refused everywhere; one it can't read is refused only in the
// workgroups listed (where those repositories are checked out), or everywhere when the file lists none.

export const MERGE_SCOPE_FILE_ENV = 'BOOTSTRAP_MERGE_SCOPE_FILE';
const MERGE_SCOPE_FILE = 'merge-scope.local.json';
const GITHUB_REPO_IN_TEXT_RE = /github\.com(?::\d+)?[/:]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?=[/?#\s]|$)/;
// A word only known when the command runs: a variable, a substitution, or what xargs or find fills in.
const UNKNOWN_WORD_RE = /[$`]|\{\}/;
// `merge-upstream` syncs a fork's branch from its upstream: a merge into the fork.
const API_MERGE_RE = /(?:^|[\s/])repos\/(\S+?)\/(?:pulls\/[^/\s]+\/merge|merges|merge-upstream)\b/;
const HTTP_CLIENTS = new Set(['curl', 'wget', 'http', 'https', 'xh', 'xhs']);
const GRAPHQL_MERGE_RE = /\b(?:mergePullRequest|enablePullRequestAutoMerge|mergeBranch)\b/;

export type MergeScope = Map<string, Set<string>> & { workgroups?: string[] };

/** Parse a merge-scope file's text, keyed by lower-cased `org/repo`. Null when anything about it is unusable. */
export function parseMergeScope(text: string): MergeScope | null {
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch {
        return null;
    }
    const entries = (raw as { noMerge?: unknown } | null)?.noMerge;
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) return null;
    const workgroups = (raw as { workgroups?: unknown }).workgroups;
    if (workgroups !== undefined && !(Array.isArray(workgroups) && workgroups.every(w => typeof w === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(w)))) return null;
    const scope: MergeScope = new Map();
    if (workgroups !== undefined) scope.workgroups = workgroups as string[];
    for (const [repo, branches] of Object.entries(entries)) {
        if (!ORG_REPO_RE.test(repo) || !Array.isArray(branches) || branches.length === 0
            || !branches.every((b: unknown) => typeof b === 'string' && /^[A-Za-z0-9._/-]{1,200}$/.test(b))) {
            return null;
        }
        scope.set(repo.toLowerCase(), new Set(branches as string[]));
    }
    return scope;
}

function currentMergeScope(): MergeScope | null | 'unreadable' {
    const text = readDeploymentFile(deploymentFilePath(MERGE_SCOPE_FILE, MERGE_SCOPE_FILE_ENV));
    return text === null || text === 'unreadable' ? text : parseMergeScope(text) ?? 'unreadable';
}

/** `org/repo` a remote URL, `org/repo` word or GitHub URL names, lower-cased; null for anything else. */
function githubRepoOf(value: string): string | null {
    const url = GITHUB_REPO_IN_TEXT_RE.exec(value);
    if (url) return `${url[1]}/${url[2]}`.toLowerCase();
    return ORG_REPO_RE.test(value) && !REPO_URL_RE.test(value) ? value.replace(/\.git$/, '').toLowerCase() : null;
}

/** `dir` with symlinks resolved as far as it exists, so a link into a checkout is read as that checkout. */
function physicalPath(dir: string): string {
    let existing = pathResolve(dir);
    const rest: string[] = [];
    for (;;) {
        try {
            return join(realpathSync(existing), ...rest);
        } catch {
            const parent = dirname(existing);
            if (parent === existing) return pathResolve(dir);
            rest.unshift(basename(existing));
            existing = parent;
        }
    }
}

/** The git directory and common directory of the checkout containing `dir`, or null. */
function gitDirsOf(dir: string): { gitDir: string; commonDir: string } | null {
    let current = physicalPath(dir);
    for (;;) {
        try {
            return gitDirsAt(join(current, '.git'));
        } catch {
            const parent = dirname(current);
            if (parent === current) return null;
            current = parent;
        }
    }
}

/** The git directory and common directory that a `.git` directory, or a file pointing at one, leads to. Throws when it can't be read. */
function gitDirsAt(dotGit: string): { gitDir: string; commonDir: string } | null {
    const stat = statSync(dotGit);
    let gitDir = dotGit;
    if (stat.isFile()) {
        const pointer = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, 'utf-8'));
        if (!pointer) return null;
        gitDir = pathResolve(dirname(dotGit), pointer[1].trim());
    }
    let commonDir = gitDir;
    try {
        commonDir = pathResolve(gitDir, readFileSync(join(gitDir, 'commondir'), 'utf-8').trim());
    } catch {
        commonDir = gitDir;
    }
    return { gitDir, commonDir };
}

/** The repository a checkout's remote points at, read from its git config. */
function checkoutRemoteRepo(dir: string, remote = 'origin'): string | null {
    const dirs = gitDirsOf(dir);
    if (!dirs) return null;
    let config: string;
    try {
        config = readFileSync(join(dirs.commonDir, 'config'), 'utf-8');
    } catch {
        return null;
    }
    const section = new RegExp(String.raw`^\[remote\s+"${remote.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"\]([^[]*)`, 'm').exec(config);
    const url = section ? /(?=u)(?<=^\s*)url\s*=\s*(.+)$/m.exec(section[1])?.[1].trim() : undefined;
    return url ? githubRepoOf(url) : null;
}

/**
 * Every GitHub repository a checkout's remotes point at. gh picks among them (upstream, then github, then origin),
 * so a command that lets gh choose may reach any of them.
 */
function checkoutRemoteRepos(dir: string): Array<string | null> {
    const dirs = gitDirsOf(dir);
    if (!dirs) return [null];
    let config: string;
    try {
        config = readFileSync(join(dirs.commonDir, 'config'), 'utf-8');
    } catch {
        return [null];
    }
    const names = [...config.matchAll(/^\[remote\s+"([^"]+)"\]/gm)].map(m => m[1]);
    // A branch's pushRemote or the remote.pushDefault may be a URL no named remote holds (gh pr checkout sets one).
    const pushUrls = [...config.matchAll(/(?=p)(?<=^\s*)(?:pushRemote|pushDefault)\s*=\s*(.+)$/gim)].map(m => m[1].trim()).filter(v => !names.includes(v));
    const repos = [...names.map(name => checkoutRemoteRepo(dir, name)), ...pushUrls.map(githubRepoOf)];
    return repos.length ? repos : [null];
}

/**
 * The repositories a push from `dir` also pushes as submodules: `--recurse-submodules=on-demand|only`, or the same in
 * `push.recurseSubmodules`, pushes each submodule's commits to its own remote. Empty when the push does not recurse.
 */
function pushedSubmoduleRepos(args: string[], dir: string): Array<string | null> {
    const flags = args.filter(a => a.startsWith('--recurse-submodules') || a === '--no-recurse-submodules');
    const last = flags.at(-1);
    let mode = last === '--no-recurse-submodules' ? 'no' : last?.split('=')[1];
    for (let i = 0; mode === undefined && i < args.length - 1; i++) {
        if (args[i] === '-c') mode = /^push\.recursesubmodules=(.*)$/i.exec(args[i + 1])?.[1].toLowerCase();
    }
    const dirs = gitDirsOf(dir);
    if (!dirs) return mode === 'on-demand' || mode === 'only' ? [null] : [];
    if (mode === undefined) {
        try {
            mode = /^\[push\]([^[]*)/m.exec(readFileSync(join(dirs.commonDir, 'config'), 'utf-8'))?.[1]
                .match(/(?=r)(?<=^\s*)recurseSubmodules\s*=\s*(\S+)/im)?.[1].toLowerCase();
        } catch {
            mode = undefined;
        }
    }
    if (mode !== 'on-demand' && mode !== 'only') return [];
    let top = physicalPath(dir);
    while (!existsSync(join(top, '.git')) && dirname(top) !== top) top = dirname(top);
    let modules: string;
    try {
        modules = readFileSync(join(top, '.gitmodules'), 'utf-8');
    } catch {
        return [];
    }
    // A relative URL (`../core.git`) names a sibling of the parent's own repository on the same owner.
    const owners = checkoutRemoteRepos(dir).map(r => r?.split('/')[0] ?? null);
    return [...modules.matchAll(/(?=u)(?<=^\s*)url\s*=\s*(.+)$/gm)].flatMap(m => {
        const url = m[1].trim();
        const sibling = /^\.\.\/([\w.-]+?)(?:\.git)?\/?$/.exec(url)?.[1];
        if (url.startsWith('.')) return sibling ? owners.map(o => (o ? `${o}/${sibling}`.toLowerCase() : null)) : [null];
        return [githubRepoOf(url)];
    });
}

/** The branch a checkout has out, or null when detached or unreadable. */
function checkoutBranch(dir: string): string | null {
    const dirs = gitDirsOf(dir);
    if (!dirs) return null;
    try {
        return /^ref:\s*refs\/heads\/(.+)$/m.exec(readFileSync(join(dirs.gitDir, 'HEAD'), 'utf-8'))?.[1].trim() ?? null;
    } catch {
        return null;
    }
}

/**
 * Commands that leave a checkout's branch, remotes and directory as they were, so a merge or push after them can be
 * checked against the checkout on disk. Anything else before it (a switch, a remote change, a clone, a script) leaves
 * them unknown: the guard reads what is on disk, it does not follow what a line does to it. `cd` is followed only
 * through literal directories (directoriesAfter).
 */
const INERT_COMMANDS = new Set(['echo', 'printf', 'true', 'false', 'test', '[', 'pwd', 'ls', 'cat', 'head', 'tail', 'wc', 'grep', 'rg', 'sleep', 'date', 'which', 'export']);
const INERT_GIT = new Set([
    'add', 'commit', 'status', 'log', 'diff', 'show', 'fetch', 'pull', 'rev-parse', 'ls-files', 'tag', 'merge-base', 'describe', 'blame',
    'grep', 'merge', 'archive', 'ls-remote', 'cherry-pick', 'revert', 'reset', 'restore', 'rm', 'mv', 'apply', 'shortlog',
    'rev-list', 'cat-file', 'for-each-ref', 'show-ref', 'check-ignore', 'clean', 'notes',
]);
// gh subcommands that read or act on GitHub without touching the local checkout; any other may (pr checkout, repo clone).
const INERT_GH = new Set(['pr view', 'pr list', 'pr status', 'pr checks', 'pr diff', 'pr create', 'pr edit', 'pr comment', 'pr review', 'pr ready', 'pr close', 'pr reopen', 'repo view', 'api', 'auth', 'issue', 'run', 'workflow', 'search', 'label', 'release', 'secret', 'variable', 'cache', 'gist', 'browse', 'status']);

/** A merge or push the guard checks itself, as opposed to a command that moves the checkout before one. */
function isMergeOrPush(c: ResolvedCommand): boolean {
    if (c.name === 'git') return c.args[gitSubcommandIndex(c.args)] === 'push';
    const g = c.name === 'gh' ? ghArgs(c.args).args : [];
    return (g[0] === 'pr' && g[1] === 'merge') || (g[0] === 'repo' && g[1] === 'sync');
}

function leavesCheckoutAlone(c: ResolvedCommand): boolean {
    if (DIRECTORY_CHANGERS.has(c.name) || INERT_COMMANDS.has(c.name)) return true;
    if (c.name === 'gh') {
        const g = ghArgs(c.args).args;
        return !g[0]?.startsWith('-') && (INERT_GH.has(g[0]) || INERT_GH.has(`${g[0]} ${g[1]}`));
    }
    if (c.name !== 'git' || (c.env ?? []).some(e => /^GIT_(?:DIR|WORK_TREE)=/.test(e))) return false;
    const at = gitSubcommandIndex(c.args);
    const sub = c.args[at];
    if (INERT_GIT.has(sub)) return true;
    const rest = c.args.slice(at + 1);
    if (sub === 'branch') return !rest.some(a => /^-[a-zA-Z]*[mMcC]|^--(?:move|copy)$/.test(a));
    if (sub === 'worktree') return rest[0] === 'list';
    if (sub === 'stash') return rest[0] !== 'branch';
    if (sub === 'remote') {
        const words = rest.filter(a => a !== '-v' && a !== '--verbose');
        return words.length === 0 || ['show', 'get-url'].includes(words[0]);
    }
    if (sub === 'config') return rest.some(a => ['--get', '--get-all', '--get-regexp', '--list', '-l'].includes(a));
    return false;
}

/** Branch names a `git push` writes to, or null when it may write to every branch or the guard can't tell. */
function pushedBranches(args: string[], current: string | null): string[] | null {
    const sub = gitSubcommandIndex(args);
    const rest = args.slice(sub + 1);
    if (rest.some(a => /^--[a-z]/.test(a) && ['all', 'mirror', 'branches'].some(o => o.startsWith(a.slice(2))))) return null;
    const positionals = pushArgsWithoutValues(rest).filter(a => !a.startsWith('-'));
    const refspecs = positionals.slice(1);
    // `--tags` alone pushes tags and no branch.
    if (refspecs.length === 0 && rest.includes('--tags')) return [];
    if (refspecs.length === 0) return current ? [current] : null;
    const names: string[] = [];
    for (const spec of refspecs) {
        // A bare ':' pushes every branch that matches one on the remote.
        if (spec.replace(/^\+/, '') === ':') return null;
        const target = (spec.includes(':') ? spec.slice(spec.indexOf(':') + 1) : spec).replace(/^\+/, '').replace(/^(?:refs\/)?heads\//, '');
        if (target === 'HEAD' || target === '@' || target === '') {
            if (!current) return null;
            names.push(current);
        } else if (/[$`*~^]/.test(target) || UNKNOWN_WORD_RE.test(target) || /^@\{/.test(target)) {
            return null;
        } else {
            names.push(target);
        }
    }
    return names;
}

/** The last value a command gives `name`: its own prefix, else an earlier `export`, else what the session inherited. */
function assignedValue(name: string, cmd: ResolvedCommand, commands: ResolvedCommand[]): string | undefined {
    const pick = (entries: string[]) => entries.map(e => e.startsWith(`${name}=`) ? e.slice(name.length + 1) : undefined).filter((v): v is string => v !== undefined).at(-1);
    return pick(cmd.env ?? []) ?? pick(commands.slice(0, commands.indexOf(cmd)).flatMap(c => c.name === 'export' ? c.args : [])) ?? process.env[name];
}

/** `gh`'s arguments with the inherited `-R`/`--repo` taken out, and the repository it names. */
function ghArgs(args: string[]): { args: string[]; repo: string | undefined } {
    const rest: string[] = [];
    let repo: string | undefined;
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === '-R' || a === '--repo') repo = args[++i];
        else if (a.startsWith('--repo=')) repo = a.slice('--repo='.length);
        else if (/^-R./.test(a)) repo = a.slice(2);
        else rest.push(a);
    }
    return { args: rest, repo };
}

/**
 * Why a command merges into, or pushes to a protected branch of, a repository agents never merge into. The guard
 * checks only what it can read without following the line: a merge or push is checked against the checkout on disk
 * when every command before it leaves that checkout alone, and what xargs, find -exec or git submodule foreach runs
 * is checked with its directory, branch and remotes unknown. Unknown is refused wherever it could reach a listed
 * repository; a push naming only branches no listed repository protects needs none of it and runs.
 */
function noMergeReason(commands: ResolvedCommand[], cwd: string, line: string): string | null {
    const scope = currentMergeScope();
    if (scope === null) return null;
    const refused = (repo: string | null, what: string): string | null => {
        if (scope === 'unreadable') return `${what}: merge-scope.local.json can't be read, so every merge is refused until it's fixed.`;
        if (repo === null || !scope.has(repo)) return null;
        return `${what} in ${repo}, which belongs to another team. Open the pull request as a draft and hand it to them; agents never merge there.`;
    };
    let dirs: string[] | null = [cwd];
    let alone = true;
    const steps: Array<{ cmd: ResolvedCommand; places: Array<string | null>; known: boolean; siblings: ResolvedCommand[]; moved: boolean }> = [];
    let moved = false;
    let inputRun: string | null = null;
    const addRuns = (cmd: ResolvedCommand, depth: number): void => {
        for (const { inner, tail } of execRuns(cmd)) {
            const inside = innerSteps(inner, tail);
            if (inside === RUNS_VARIABLE || depth > 4) {
                inputRun = refused(null, 'A command taken from input') ?? `A command xargs, find or git submodule foreach takes from its input may merge or push, so it is refused while merge-scope.local.json lists repositories. ${SIMPLE_COMMAND}`;
                continue;
            }
            for (const step of inside) {
                steps.push({ cmd: step, places: [null], known: false, siblings: inside, moved: true });
                addRuns(step, depth + 1);
            }
        }
    };
    for (const cmd of commands) {
        if (DIRECTORY_CHANGERS.has(cmd.name)) dirs = directoriesAfter(dirs, { ...cmd, args: cmd.args.map(tildeExpanded) });
        // After a cd the step may run in any of the directories it could have reached; each one is checked.
        const chdir = tildeExpanded(cmd.chdir ?? '.');
        const places: Array<string | null> = dirs && !UNKNOWN_WORD_RE.test(chdir) && !chdir.startsWith('~') ? dirs.map(d => pathResolve(d, chdir)) : [null];
        steps.push({ cmd, places, known: alone, siblings: commands, moved });
        addRuns(cmd, 0);
        if (!leavesCheckoutAlone(cmd)) alone = false;
        if ((cmd.name === 'git' || cmd.name === 'gh') && !leavesCheckoutAlone(cmd) && !isMergeOrPush(cmd)) moved = true;
    }
    // Unknown checkout state is refused only where it can reach a listed repository: a line that names one, runs from a
    // checkout of one, or runs git or gh (which fetch a repository by number or URL) before the merge or push. A file
    // edit or a build before a push in a checkout of no listed repository keeps what is on disk.
    const lower = line.toLowerCase();
    const listed = scope === 'unreadable' || [...scope.keys()].some(repo => lower.includes(repo))
        || steps.some(({ cmd, places }) => places.some(dir => namedCheckouts(cmd, dir).some(d => checkoutRemoteRepos(d).some(r => r !== null && scope.has(r)))));
    // Outside the listed workgroups, what the guard can't read is let through unless the line ties itself to a listed
    // repository; what it can tie to one is refused all the same.
    const lenient = scope !== 'unreadable' && scope.workgroups !== undefined && !listed
        && !scope.workgroups.includes(process.env.NANOCLAW_WORKGROUP_ID ?? '');
    if (lenient && inputRun) return null;
    for (const { cmd, places, known, siblings, moved } of steps) {
        for (const dir of places) {
            const reason = noMergeStepReason(cmd, siblings, dir, scope, refused, line, known || (!listed && !moved && dir !== null), lenient);
            if (reason) return reason;
        }
    }
    return inputRun;
}

const SIMPLE_COMMAND = 'Run the merge or push as a single simple command, from the checkout, with its repository and branch written out.';

/**
 * The repository a REST merge call (`repos/<owner>/<repo>/pulls/<n>/merge`, `…/merges`) in `text` merges into:
 * undefined when it makes none, 'unresolved' when any part is a variable, 'unplaced' when gh's {owner}/{repo}
 * must come from a checkout the guard can't place. gh fills {owner}/{repo} from GH_REPO, else from its checkout.
 */
function apiMergeTarget(
    text: string,
    ghRepo: string | undefined,
    dir: string | null,
    remotesOf: (dir: string) => Array<string | null>,
): Array<string | null> | 'unresolved' | 'unplaced' | undefined {
    // A client may send several requests (curl takes many URLs), so every endpoint on the line is a target.
    const matches = [...text.matchAll(new RegExp(API_MERGE_RE.source, 'g'))];
    if (matches.length === 0) return undefined;
    const out: Array<string | null> = [];
    for (const match of matches) {
        if (UNKNOWN_WORD_RE.test(match[0])) return 'unresolved';
        if (!/\{owner\}|\{repo\}/.test(match[1])) { out.push(match[1].toLowerCase()); continue; }
        if (ghRepo !== undefined && UNKNOWN_WORD_RE.test(ghRepo)) return 'unresolved';
        if (ghRepo === undefined && dir === null) return 'unplaced';
        const fills = ghRepo !== undefined ? [githubRepoOf(ghRepo)] : remotesOf(dir!);
        for (const fill of fills) {
            if (fill === null) { out.push(null); continue; }
            const [owner, repo] = fill.split('/');
            out.push(match[1].replace('{owner}', owner).replace('{repo}', repo).toLowerCase());
        }
    }
    return out;
}

/** The directory a git push runs in from `dir`, after every `-C` before its subcommand; null when unknown. */
/**
 * Every directory a step can name as its checkout: where it runs, and for git each -C, --git-dir and --work-tree it
 * gives, whatever the guard can or can't tell about the state they hold.
 */
/** A literal `~` or `~/…` word as the shell expands it; any other word unchanged. */
function tildeExpanded(word: string): string {
    const home = process.env.HOME || homedir();
    return word === '~' ? home : word.startsWith('~/') ? join(home, word.slice(2)) : word;
}

function namedCheckouts(cmd: ResolvedCommand, dir: string | null): string[] {
    if (dir === null) return [];
    const found = [dir];
    if (cmd.name !== 'git') return found;
    for (const assignment of cmd.env ?? []) {
        const value = /^GIT_(?:DIR|WORK_TREE)=(.+)$/.exec(assignment)?.[1];
        if (value && !UNKNOWN_WORD_RE.test(value)) found.push(pathResolve(dir, tildeExpanded(value)), dirname(pathResolve(dir, tildeExpanded(value))));
    }
    let at = dir;
    const sub = gitSubcommandIndex(cmd.args);
    for (let i = 0; i < sub; i++) {
        const a = cmd.args[i];
        const flag = /^(-C|--git-dir|--work-tree)(?:=(.*))?$/.exec(a);
        if (!flag) continue;
        const given = flag[2] ?? cmd.args[++i];
        const value = given === undefined ? undefined : tildeExpanded(given);
        if (value === undefined || UNKNOWN_WORD_RE.test(value) || value.startsWith('~')) continue;
        const named = pathResolve(at, value);
        if (flag[1] === '-C') at = named;
        found.push(named, dirname(named));
    }
    return found;
}

function gitPushDir(args: string[], dir: string | null): string | null {
    let at = dir;
    const sub = gitSubcommandIndex(args);
    for (let i = 0; i < sub; i++) {
        // git keeps its own directory under --work-tree, so only -C says where the repository is.
        if (/^--(?:git-dir|work-tree)(?:=|$)/.test(args[i])) return null;
        const value = args[i] === '-C' ? tildeExpanded(args[++i] ?? '') : undefined;
        if (value === undefined) continue;
        if (at === null || UNKNOWN_WORD_RE.test(value) || value.startsWith('~')) return null;
        at = pathResolve(at, value);
    }
    return at;
}

const GH_MERGE_VALUE_FLAGS = new Set(['-b', '--body', '-F', '--body-file', '-t', '--subject', '--match-head-commit', '-A', '--author-email']);

/** The pull request a `gh pr merge` names (number, branch or URL), past its own options; undefined for the current branch's. */
function ghMergeSelector(args: string[]): string | undefined {
    for (let i = 0; i < args.length; i++) {
        if (GH_MERGE_VALUE_FLAGS.has(args[i])) i++;
        else if (!args[i].startsWith('-')) return args[i];
    }
    return undefined;
}

/** Why one step merges into, or pushes to a protected branch of, a listed repository when run in `dir`. */
function noMergeStepReason(
    cmd: ResolvedCommand,
    commands: ResolvedCommand[],
    dir: string | null,
    scope: MergeScope | 'unreadable',
    refused: (repo: string | null, what: string) => string | null,
    line: string,
    // Every command before this one left the checkout alone, so its branch and remotes are what is on disk.
    known: boolean,
    // Refuse only what can be tied to a listed repository (noMergeReason).
    lenient: boolean,
): string | null {
    if (dir !== null && !known) dir = null;
    const remotesOf = (d: string): Array<string | null> => checkoutRemoteRepos(d);
    // gh ignores a remote off GitHub, so a checkout is unread only when none of its remotes names a GitHub repository.
    const checked = (repos: Array<string | null>, what: string): string | null => {
        const known = repos.filter((r): r is string => r !== null);
        if (known.length === 0) return scope === 'unreadable' ? refused(null, what) : lenient ? null : `${what}: the guard can't read which repository this checkout points at, so it is refused. Name it with -R <owner>/<repo>.`;
        return known.map(repo => refused(repo, what)).find(Boolean) ?? null;
    };
    const text = cmd.args.join(' ');
    const unresolved = (what: string) => lenient ? null : `${what}: its repository is only known when the command runs, so it is refused. Name the repository literally.`;
    const unplaced = (what: string) => scope === 'unreadable' ? refused(null, what) : lenient ? null : `${what} from a checkout the guard can't read (an earlier command on the line, or a directory it can't place), so it is refused. ${SIMPLE_COMMAND}`;
    const gh = cmd.name === 'gh' ? ghArgs(cmd.args) : null;
    // gh reads its options anywhere, so an option before the subcommand hides which one it is.
    if (gh && !lenient && gh.args[0]?.startsWith('-') && /\b(?:merge|sync|api)\b/.test(text)) return refused(null, 'A gh command with options before its subcommand') ?? `A gh command with options before its subcommand may merge, so it is refused while merge-scope.local.json lists repositories. ${SIMPLE_COMMAND}`;
    // gh treats an empty GH_REPO as unset.
    const ghRepo = assignedValue('GH_REPO', cmd, commands) || undefined;
    if (gh && gh.args[0] === 'pr' && gh.args[1] === 'merge') {
        const selector = ghMergeSelector(gh.args.slice(2));
        const url = selector !== undefined && GITHUB_REPO_IN_TEXT_RE.test(selector) ? selector : undefined;
        const named = [gh.repo, url, ghRepo].filter((v): v is string => v !== undefined);
        if ([...named, selector ?? ''].some(v => UNKNOWN_WORD_RE.test(v))) return unresolved('Merging a pull request');
        if (named.length === 0 && dir === null) return unplaced('Merging a pull request');
        const reason = named.length
            ? named.map(githubRepoOf).map(r => refused(r, 'Merging a pull request')).find(Boolean) ?? null
            : checked(remotesOf(dir!), 'Merging a pull request');
        if (reason) return reason;
    }
    const apiClient = (gh !== null && gh.args[0] === 'api') || HTTP_CLIENTS.has(cmd.name);
    const api = apiClient ? apiMergeTarget(text, ghRepo, dir, remotesOf) : undefined;
    if (api === 'unresolved') return unresolved('Merging through the API');
    // An endpoint written only into a variable (ENDPOINT=repos/…/merge; gh api "$ENDPOINT") is a merge the words don't show.
    if (api === undefined && apiClient && cmd.args.some(a => UNKNOWN_WORD_RE.test(a)) && /repos\/\S+?\/(?:pulls\/[^/\s]+\/merge|merges|merge-upstream)\b/.test(line)) return unresolved('Merging through the API');
    if (api === 'unplaced') return unplaced('Merging through the API');
    const apiReason = api !== undefined ? checked(api, 'Merging through the API') : null;
    if (apiReason) return apiReason;
    // A GraphQL merge picks its pull request by node ID, which names no repository the guard can read.
    if (apiClient && GRAPHQL_MERGE_RE.test(text)) {
        const reason = unresolved('Merging through the GraphQL API');
        if (reason) return reason;
    }
    if (/(?:^|\/)codex-review\.sh$/.test(cmd.name) && cmd.args[0] === 'merge') {
        const assigned = assignedValue('REPO', cmd, commands);
        if (assigned !== undefined && UNKNOWN_WORD_RE.test(assigned)) return unresolved('Merging a pull request');
        if (assigned === undefined && dir === null) return unplaced('Merging a pull request');
        const reason = assigned !== undefined ? refused(githubRepoOf(assigned), 'Merging a pull request') : checked(remotesOf(dir!), 'Merging a pull request');
        if (reason) return reason;
    }
    if (cmd.name === 'git' && cmd.args[gitSubcommandIndex(cmd.args)] === 'push') {
        // GIT_DIR or GIT_WORK_TREE, set on the command, exported earlier or inherited, points git at another repository.
        const relocated = ['GIT_DIR', 'GIT_WORK_TREE'].some(name => assignedValue(name, cmd, commands) !== undefined);
        const pushDir = relocated ? null : gitPushDir(cmd.args, dir);
        // `--repo=<remote>` names the destination only when no positional repository does; git prefers the positional.
        const repoOption = cmd.args.slice(gitSubcommandIndex(cmd.args) + 1).map((a, i, rest) => a === '--repo' ? rest[i + 1] : a.startsWith('--repo=') ? a.slice(7) : undefined).find(v => v !== undefined);
        const positional = gitRemoteArg(pushArgsWithoutValues(cmd.args));
        if (positional === null && repoOption !== undefined && UNKNOWN_WORD_RE.test(repoOption)) return unresolved('Pushing');
        const remote = positional ?? repoOption ?? null;
        if (remote && UNKNOWN_WORD_RE.test(remote)) return unresolved('Pushing');
        if (scope === 'unreadable') return refused(null, 'Pushing');
        // A recursive push also pushes each submodule to its own remote, wherever the parent goes, on a branch the guard
        // can't read.
        for (const sub of pushDir ? pushedSubmoduleRepos(cmd.args, pushDir) : []) {
            if (sub === null) return unplaced('Pushing submodules');
            if (scope.has(sub)) return refused(sub, 'Pushing submodules');
        }
        // The parent's own push to a URL off GitHub reaches no listed repository.
        if (remote && /^(?:[a-z+]+:\/\/|[^@\s]+@)/i.test(remote) && !/github\.com[/:]/i.test(remote)) return null;
        // With no remote named, git picks one from the branch's push or upstream config, so every remote may be it. Any
        // word that is not a URL is a configured remote's name (`team/upstream` included) or a local path, never `org/repo`.
        const repos: Array<string | null> = remote && REPO_URL_RE.test(remote)
            ? [githubRepoOf(remote)]
            : !pushDir ? [null]
            : remote ? [checkoutRemoteRepo(pushDir, remote)] : remotesOf(pushDir);
        const branches = pushedBranches(cmd.args, pushDir ? checkoutBranch(pushDir) : null);
        for (const repo of repos) {
            const protectedHere = repo !== null ? scope.get(repo) : undefined;
            if (protectedHere && (branches === null || branches.some(b => protectedHere.has(b)))) {
                return refused(repo, `Pushing to ${branches === null ? `every branch, or one the guard cannot read. ${SIMPLE_COMMAND}` : branches.join(', ')}`);
            }
            if (repo === null && branches === null) return unplaced('Pushing to a branch the guard cannot read');
            if (repo === null && branches !== null && !lenient) {
                const anywhere = [...scope.entries()].find(([, set]) => branches.some(b => set.has(b)));
                if (anywhere) return refused(anywhere[0], `Pushing to ${branches.join(', ')} from a checkout the guard can't place`);
            }
        }
    }
    if (gh && gh.args[0] === 'repo' && gh.args[1] === 'sync') {
        // `gh repo sync <destination>` updates that repository on GitHub; with none it updates only the local checkout.
        const destination = gh.args.slice(2).find(a => !a.startsWith('-') && !['--branch', '-b', '--source', '-s'].includes(gh.args[gh.args.indexOf(a) - 1]));
        if (destination !== undefined && UNKNOWN_WORD_RE.test(destination)) return unresolved('Syncing a repository');
        const reason = destination !== undefined ? refused(githubRepoOf(destination), 'Syncing a repository') : null;
        if (reason) return reason;
    }
    return null;
}

// ── Responses that carry credentials never reach a file ──────────────────────
// Some APIs return live credentials in ordinary read responses (a vendor's settings endpoints list write keys and
// destination API keys). Which hosts do is deployment data in an untracked `response-secrets.local.json`, found like
// lab-scope.local.json:
//   {"hosts": ["<api host>", …]}
// A line that calls an HTTP client and names a listed host may not write any file: the response is read in memory,
// filtered, and printed. No file refuses nothing; a file that can't be read or parsed treats every host as listed.
// A client counts where bash runs it: as a command, or inside a script a shell, eval, xargs, find -exec or git submodule
// foreach runs. Words echo, printf, cat and tee write are text. Any other command whose own words or input hold a client
// word and a listed host (ssh, docker exec, python) may run them, so that line is refused as one that names the host.
// The guard reads the Bash line only: a fetch inside a script file or a Python or Node program is not seen, nor is a
// file a downstream program writes itself (sed's w, awk's >, a script), nor a response kept in a variable and written
// by a later command, nor a host spelled with percent-encoding or shell escapes, nor an output a client's default
// config file (~/.curlrc, ~/.wgetrc) sets. It catches the habit, not an agent
// working to get round it.

export const RESPONSE_SECRETS_FILE_ENV = 'BOOTSTRAP_RESPONSE_SECRETS_FILE';
const RESPONSE_SECRETS_FILE = 'response-secrets.local.json';
const RESPONSE_HOST_RE = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
const HTTP_CLIENT_WORD_RE = /(?:^|[\s;&|(`'"/])(?:curl|wget|xhs?|https?)(?=$|[\s;&|)`'"])/;
const CLIENT_RUNNERS = new Set(['xargs', 'find', 'parallel']);
const OUTPUT_REDIRECTS = new Set(['>', '>>', '>|', '&>', '&>>']);
const DISCARD_TARGETS = new Set(['/dev/null', '/dev/stdout', '/dev/stderr', '/dev/fd/1', '/dev/fd/2']);
const RESPONSE_WALK_MAX_NODES = 20_000;
const RESPONSE_SCRIPT_DEPTH_MAX = 4;
const RESPONSE_SCRIPT_CHARS_MAX = 256_000;

/** Parse a response-secrets file's text into lower-cased hosts. Null when anything about it is unusable. */
export function parseResponseSecrets(text: string): string[] | null {
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch {
        return null;
    }
    const hosts = (raw as { hosts?: unknown } | null)?.hosts;
    if (!Array.isArray(hosts) || !hosts.every(h => typeof h === 'string' && RESPONSE_HOST_RE.test(h.toLowerCase()))) return null;
    return (hosts as string[]).map(h => h.toLowerCase());
}

function currentResponseSecrets(): string[] | null | 'unreadable' {
    const text = readDeploymentFile(deploymentFilePath(RESPONSE_SECRETS_FILE, RESPONSE_SECRETS_FILE_ENV));
    return text === null || text === 'unreadable' ? text : parseResponseSecrets(text) ?? 'unreadable';
}

function namesHost(text: string, host: string): boolean {
    return new RegExp(`(?<![a-z0-9.-])${escapeRegexLiteral(host)}(?![a-z0-9-]|\\.[a-z0-9])`, 'i').test(text);
}

// Long options that put the response body in a file, by client. `file` takes the file as its value (`-` is stdout),
// `named` always writes one (a WARC prefix, a curl config or wget command that may set an output), `flag` takes no value.
// curl, wget and HTTPie all accept an unambiguous prefix of a long option, and curl 8.3+ an `--expand-` form.
type ClientFileOption = 'file' | 'named' | 'flag';
const CLIENT_FILE_OPTIONS: Record<string, Record<string, ClientFileOption>> = {
    curl: { output: 'file', trace: 'file', 'trace-ascii': 'file', 'remote-name': 'flag', 'remote-name-all': 'flag', config: 'named' },
    wget: { 'output-document': 'file', 'warc-file': 'named', execute: 'named', config: 'named' },
    http: { output: 'file', download: 'flag' },
};
const CLIENT_SHORT_FILE_OPTIONS: Record<string, { value: string; flags: string }> = {
    curl: { value: 'o', flags: 'OK' },
    wget: { value: 'O', flags: 'e' },
    http: { value: 'o', flags: 'd' },
};
const CLIENT_SHORT_VALUE_LETTERS: Record<string, string> = { curl: CURL_VALUE_LETTERS, wget: valueLetters(WGET_OPTIONS), http: valueLetters(HTTPIE_OPTIONS) };

function writesStdout(file: string): boolean {
    return file === '-' || DISCARD_TARGETS.has(file);
}

/** The files an HTTP client's own options write its response to. wget writes one unless told to print or not fetch. */
function clientOutputFiles(client: string, args: string[]): string[] {
    const name = client === 'wget' || client === 'curl' ? client : 'http';
    const long = CLIENT_FILE_OPTIONS[name];
    const short = CLIENT_SHORT_FILE_OPTIONS[name];
    const files: string[] = [];
    let wgetPrints = false;
    let wgetSpider = false;
    const take = (file: string) => {
        if (!writesStdout(file)) files.push(file);
        else if (name === 'wget') wgetPrints = true;
    };
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === '--') break;
        if (a.startsWith('--')) {
            const eq = a.indexOf('=');
            const flag = (eq >= 0 ? a.slice(2, eq) : a.slice(2)).replace(/^expand-(?=.)/, '');
            if (name === 'wget' && flag.length >= 3 && 'spider'.startsWith(flag)) wgetSpider = eq < 0 || /^(?:on|yes|1|true)$/i.test(a.slice(eq + 1));
            if (name === 'wget' && flag === 'no-spider') wgetSpider = false;
            const option = flag.length >= 2 ? Object.keys(long).find(o => o === flag) ?? Object.keys(long).find(o => o.startsWith(flag)) : undefined;
            if (option === undefined) {
                if (name === 'curl' && eq < 0 && CURL_TEXT_OPTIONS.test(`--${flag}`)) i++;
                continue;
            }
            const kind = long[option];
            const value = kind === 'flag' ? '' : eq >= 0 ? a.slice(eq + 1) : args[++i] ?? '';
            if (kind === 'file') take(value);
            else files.push(`<${option}${value ? ` ${value}` : ''}>`);
            continue;
        }
        if (!/^-[^-]/.test(a)) continue;
        for (let c = 1; c < a.length; c++) {
            if (short.flags.includes(a[c])) files.push(`<-${a[c]}>`);
            if (!CLIENT_SHORT_VALUE_LETTERS[name].includes(a[c])) continue;
            const value = a.slice(c + 1) || args[++i] || '';
            if (a[c] === short.value) take(value);
            break;
        }
    }
    if (name === 'wget' && !wgetPrints && !wgetSpider && !files.length) files.push('<remote name>');
    return files;
}

/** The operands a command takes after its options; everything after `--` is one. */
function operandsOf(args: string[]): string[] {
    const end = args.indexOf('--');
    const before = (end >= 0 ? args.slice(0, end) : args).filter(a => a === '-' || !a.startsWith('-'));
    return end >= 0 ? [...before, ...args.slice(end + 1)] : before;
}

/** Every file the line's redirects, tee, dd, sponge and HTTP clients write; null when the line is too big to walk. */
function lineFileWrites(line: string, commands: ResolvedCommand[]): string[] | null {
    const files: string[] = [];
    const pipes = new Set<string>();
    let nodes = 0;
    const seen = new Set<object>();
    const walk = (node: unknown): boolean => {
        if (!node || typeof node !== 'object' || seen.has(node)) return true;
        seen.add(node);
        if (++nodes > RESPONSE_WALK_MAX_NODES) return false;
        const redirects = (node as { redirects?: unknown }).redirects;
        if (Array.isArray(redirects)) {
            for (const r of redirects) {
                const target = r?.target ? wordValue(r.target) : '';
                if (r?.target?.parts?.length === 1 && r.target.parts[0]?.type === 'ProcessSubstitution') {
                    pipes.add(target);
                    continue;
                }
                const writes = OUTPUT_REDIRECTS.has(r?.operator)
                    || (r?.operator === '>&' && !/^(?:\d+|-)$/.test(target))
                    || r?.operator === '<>';
                if (writes) files.push(target);
            }
        }
        for (const child of Object.values(node)) if (!walk(child)) return false;
        return true;
    };
    let ast: unknown;
    try {
        ast = parseShell(line);
    } catch {
        return null;
    }
    if (!walk(ast)) return null;
    for (const cmd of commands) {
        files.push(...(cmd.stdoutFiles ?? []));
        if (cmd.name === 'tee' || cmd.name === 'sponge') files.push(...operandsOf(cmd.args));
        if (cmd.name === 'dd') files.push(...cmd.args.filter(a => a.startsWith('of=')).map(a => a.slice(3)));
        const args = expandedEmitter(cmd)?.args ?? cmd.args;
        if (HTTP_CLIENTS.has(cmd.name)) files.push(...clientOutputFiles(cmd.name, args));
        if (cmd.name === 'wget' && cmd.env?.some(e => e.startsWith('WGETRC='))) files.push('<WGETRC>');
        // A client run by xargs, find -exec, parallel and the like: its words follow its name among the runner's.
        const at = CLIENT_RUNNERS.has(cmd.name) ? args.findIndex(a => HTTP_CLIENTS.has(commandName(a))) : -1;
        if (at >= 0) files.push(...clientOutputFiles(commandName(args[at]), args.slice(at + 1)));
    }
    return files.filter(f => !DISCARD_TARGETS.has(f) && !pipes.has(f));
}

/** What its pipeline feeds `cmd`, or null when that can't be worked out. */
function pipedTexts(cmd: ResolvedCommand): string[] | null {
    const piped = flattenInput(cmd.pipedInput ?? (cmd.pos === undefined ? undefined : cmd.script?.pipedInto.get(cmd.pos)), cmd.script);
    return piped.over ? null : piped.texts;
}

/**
 * The scripts `cmd` has bash run, each with the commands it runs when they are already known: a shell's -c script or
 * the text fed to its stdin, a file the line writes that a shell or `source` reads or that runs as the command, eval's
 * words, and the shell script xargs, find -exec or git submodule foreach runs, with the words they pass it filled in.
 * Null when one can't be worked out.
 */
function scriptsRun(cmd: ResolvedCommand): Array<{ text: string; steps?: ResolvedCommand[] }> | null {
    const scripts: Array<{ text: string; steps?: ResolvedCommand[] }> = [];
    const files: string[] = [];
    if (SHELLS.has(cmd.name) || cmd.name === 'source' || cmd.name === '.') {
        const script = SHELLS.has(cmd.name) ? shellScript(cmd.name, cmd.args) : null;
        if (script) scripts.push({ text: script.text });
        else {
            const piped = pipedTexts(cmd);
            if (piped === null) return null;
            scripts.push(...[...(cmd.stdinTexts ?? []), ...piped].map(text => ({ text })));
            files.push(...operandsOf(cmd.args).slice(0, 1), ...(SHELLS.has(cmd.name) ? cmd.stdinFiles ?? [] : []));
        }
    }
    // Bash runs a file by its own name only when the command word holds a slash; a bare word comes from PATH.
    const path = cmd.raw.split(/\s+/).map(w => w.replace(/^['"]|['"]$/g, '')).find(w => w.includes('/') && commandName(w) === cmd.name);
    if (path) files.push(path);
    for (const file of files) {
        const writes = writesTo(file, cmd);
        if (writes === null) return null;
        for (const input of writes) {
            const written = flattenInput(input, cmd.script);
            if (written.over) return null;
            scripts.push(...written.texts.map(text => ({ text })));
        }
    }
    if (cmd.name === 'eval') scripts.push({ text: cmd.args.join(' ') });
    for (const { inner, tail } of execRuns(cmd)) {
        const script = inner && SHELLS.has(inner.name) ? shellScript(inner.name, inner.args) : null;
        if (!script) continue;
        const steps = innerSteps(inner, tail);
        if (steps === RUNS_VARIABLE) return null;
        scripts.push({ text: script.text, steps });
    }
    return scripts;
}

interface LineFetch {
    calls: boolean;             // an HTTP client runs
    names: boolean;             // one command's words or input hold a client word and a listed host, and it may run them
    writes: string[] | null;    // the files written; null when they can't all be found
}

/**
 * What a line and every script it runs show about HTTP clients and file writes. `listed` says whether a text names a
 * listed host.
 */
function lineFetch(line: string, commands: ResolvedCommand[], listed: (text: string) => boolean, budget: { chars: number }, depth = 0): LineFetch {
    const fetch: LineFetch = { calls: false, names: false, writes: lineFileWrites(line, commands) };
    for (const cmd of commands) {
        const args = expandedEmitter(cmd)?.args ?? cmd.args;
        if (HTTP_CLIENTS.has(cmd.name) || (CLIENT_RUNNERS.has(cmd.name) && args.some(a => HTTP_CLIENTS.has(commandName(a))))) {
            fetch.calls = true;
            continue;
        }
        const scripts = scriptsRun(cmd);
        if (scripts === null || (scripts.length && depth >= RESPONSE_SCRIPT_DEPTH_MAX)) {
            fetch.calls = true;
            fetch.writes = null;
            continue;
        }
        for (const { text, steps } of scripts) {
            budget.chars -= text.length;
            const inner = budget.chars < 0 ? null : lineFetch(text, steps ?? extractCommands(text), listed, budget, depth + 1);
            fetch.calls ||= inner?.calls ?? true;
            fetch.names ||= inner?.names ?? false;
            fetch.writes = inner && inner.writes && fetch.writes ? [...fetch.writes, ...inner.writes] : null;
        }
        // A shell reading a script from a stdin the guard can't see, such as a pipe inside `$( )`: the line is all there is.
        const unseen = SHELLS.has(cmd.name) && !scripts.length && !operandsOf(cmd.args).length;
        if (unseen && HTTP_CLIENT_WORD_RE.test(line) && listed(line)) fetch.names = true;
        if (TEXT_EMITTERS.has(cmd.name) || cmd.name === 'eval') continue;
        const piped = SHELLS.has(cmd.name) ? [] : pipedTexts(cmd);
        const expanded = expandedEmitter(cmd);
        const run = new Set(scripts.map(s => s.text));
        const data = [...args, ...cmd.args, ...(expanded?.stdinTexts ?? []), ...(cmd.stdinTexts ?? []), ...(piped ?? [])].filter(t => !run.has(t)).join('\n');
        if (piped === null || expanded === null || (HTTP_CLIENT_WORD_RE.test(data) && listed(data))) fetch.names = true;
    }
    return fetch;
}

/** Why a line that fetches from a host listed in response-secrets.local.json is refused, or null. */
function responseSecretsReason(commands: ResolvedCommand[], line: string): string | null {
    const scope = currentResponseSecrets();
    if (scope === null) return null;
    const named = [line, ...commands.flatMap(c => c.args)].join('\n');
    const host = scope === 'unreadable' ? 'an API' : scope.find(h => namesHost(named, h));
    if (!host) return null;
    const listed = (text: string) => scope === 'unreadable' || scope.some(h => namesHost(text, h));
    const fetch = lineFetch(line, commands, listed, { chars: RESPONSE_SCRIPT_CHARS_MAX });
    if (!fetch.calls && !fetch.names) return null;
    const writes = fetch.writes;
    if (writes !== null && writes.length === 0) return null;
    const what = writes === null ? 'its file writes cannot all be read' : `it writes ${[...new Set(writes)].slice(0, 3).join(', ')}`;
    const why = scope === 'unreadable'
        ? `${RESPONSE_SECRETS_FILE} can't be read, so every HTTP response is treated as carrying credentials until it's fixed`
        : `responses from ${host} can carry live credentials (${RESPONSE_SECRETS_FILE})`;
    const fix = `Read the response in memory and print only the fields you need, e.g. \`curl -s <url> | jq '[.items[] | {id, name}]' 2>/dev/null\`. `
        + `Write any file in a separate command that does not call the API.`;
    if (fetch.calls) return `Refused: this line calls ${host} and ${what}; ${why}. ${fix}`;
    return `Refused: this line names ${host} and an HTTP client where the guard can't tell a call from text, and ${what}; ${why}. `
        + `To write a note about the call, use the file tool (Write or Edit), not the shell. To fetch, ${fix.charAt(0).toLowerCase()}${fix.slice(1)}`;
}


// ── Slack calls in a person's name ───────────────────────────────────────────
// A OneCLI identity can hold a person's Slack user token, and a Slack Web API call made under it acts as that person.
// Which identities do is deployment data in an untracked `send-scope.local.json`, found like lab-scope.local.json:
//   {"slack": {"workgroups": ["<workgroup id>"], "onecliAgents": ["<onecli agent identifier>" | {"id": …, "person": …}], "operator": …}}
// A native session's operator approves a post as an agent the file maps to nobody, or to the operator; one it maps to
// another person is refused.
// A listed workgroup's sessions run under such an identity; a listed agent is the one an `onecli run --agent` selects.
// No file lists none; a file that can't be read or parsed lists every identity.
// The rule reads the line as written, not as the shell would expand it: a call in a listed workgroup's session, or run
// as a listed agent, on a line that names a Slack API method other than a read waits for the person's OK; one that names
// the Slack API with a method left to the shell is refused, or waits too when it mentions a webhook. Like the database guard, this catches mistakes and ordinary injected
// commands: a program that reads the token itself, a URL built entirely at run time, or a redirect from a URL on
// another host reaches Slack unseen; only the token's scope closes that.

export const SEND_SCOPE_FILE_ENV = 'BOOTSTRAP_SEND_SCOPE_FILE';
const SEND_SCOPE_FILE = 'send-scope.local.json';
// The Slack methods that only read, and conversations.open, which only opens a direct message. Every other one, a method
// Slack adds later included, acts in the token's name.
const SLACK_READ_METHOD = /^(?:(?:[a-z][A-Za-z]*\.)+(?:list|info|history|replies|members|get|getPermalink|getPresence|lookupByEmail|getUploadURLExternal)|search\.[a-z]+|auth\.test|users\.conversations|conversations\.open)$/;
// Where a line reaches the Slack API: its host's /api path, or a variable named for Slack (a base URL, the token).
const SLACK_API_BASE = /slack\.com\.?(?::\d+)?\/+api|\$\{?[A-Za-z0-9_]*slack[A-Za-z0-9_]*(?:[%#:/^,][^}\s]*)?\}?(?=["']?\/)/gi;
// A method name at the start of what follows a base, ended by something no shell expansion starts with.
const SLACK_METHOD_AFTER = /^["']?(?:\/api)?\/([A-Za-z]+(?:\.[A-Za-z]+)+)(?=$|[\s"'?#&;|)<>,\\\]])/;
// A placeholder or an ellipsis where the method goes (`/api/<method>`, `/api/...`): prose about the API, which neither a
// shell nor a program completes.
const SLACK_PLACEHOLDER_AFTER = /^\/+(?:<[^<>\s]*>|\.\.\.|…)/;
// A shell word that is an API path, alone or as curl's --request-target value.
const SLACK_API_PATH = /^(?:--request-target=)?\/api\/([A-Za-z]+(?:\.[A-Za-z]+)+)$/;
// A Slack user token: one written out, or a variable whose name says it holds one. An app configuration token
// (`xoxe.xoxp-…`) manages apps and can't post, and prose that names the prefix is no token.
const SLACK_USER_TOKEN = /(?<![\w.])xoxp-[A-Za-z0-9][A-Za-z0-9-]*|\$\{?[A-Za-z0-9_]*user[A-Za-z0-9_]*token/i;
// A reference to a variable named for Slack.
const SLACK_VARIABLE = /\$\{?[A-Za-z0-9_]*slack[A-Za-z0-9_]*(?:[:%#^,][^}]*\})?\}?/gi;
// The programs whose own text can start onecli: an --agent in that text is theirs.
const PROGRAM_NAMES = /^(?:python\d*(?:\.\d+)?|node(?:js)?|ruby|perl|php|bun|deno|bash|sh|zsh|dash|ksh)$/;
// A method a function on the line takes from one of its positional parameters.
const SLACK_POSITIONAL_METHOD = /^(?:\/api)?\/\$(?:\{([1-9])\}|([1-9]))(?=$|[\s?#&;|)<>,\]\/])/;
const LITERAL_METHOD = /^[A-Za-z]+(?:\.[A-Za-z]+)+$/;
const PAYLOAD_EXTENSIONS = new Set(['.json', '.txt']);
const SLACK_TEXT_MAX_CHARS = 1000;

export interface SendScope {
    slack: {
        workgroups: string[];
        onecliAgents: string[];
        /** The person each mapped agent posts as, by agent id. */
        people: Record<string, string>;
        /** The person each mapped workgroup's sessions post as, by workgroup id. */
        workgroupPeople: Record<string, string>;
        /** The person at this terminal, for a native session. */
        operator?: string;
    };
}

/** Parse a send-scope file's text. Null when anything about it is unusable. */
export function parseSendScope(text: string): SendScope | null {
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch {
        return null;
    }
    const slack = (raw as { slack?: unknown } | null)?.slack as { workgroups?: unknown; onecliAgents?: unknown; operator?: unknown } | undefined;
    const isName = (x: unknown): x is string => typeof x === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(x);
    if (!slack || typeof slack !== 'object' || Array.isArray(slack)) return null;
    // A workgroup or agent is its id, or {"id", "person"} naming whose Slack token its posts use.
    const entries = (v: unknown, people: Record<string, string>): string[] | null => {
        const list = v === undefined ? [] : Array.isArray(v) ? v : null;
        const ids = list?.map(entry => {
            if (isName(entry)) return entry;
            const { id, person, ...rest } = (entry && typeof entry === 'object' && !Array.isArray(entry) ? entry : {}) as Record<string, unknown>;
            if (!isName(id) || !isName(person) || Object.keys(rest).length) return null;
            people[id] = person;
            return id;
        });
        return ids && ids.every(isName) ? ids : null;
    };
    const people: Record<string, string> = {};
    const workgroupPeople: Record<string, string> = {};
    const workgroups = entries(slack.workgroups, workgroupPeople);
    const onecliAgents = entries(slack.onecliAgents, people);
    if (!workgroups || !onecliAgents) return null;
    if (slack.operator !== undefined && !isName(slack.operator)) return null;
    return { slack: { workgroups, onecliAgents, people, workgroupPeople, ...(slack.operator !== undefined ? { operator: slack.operator } : {}) } };
}

function currentSendScope(): SendScope | null | 'unreadable' {
    const text = readDeploymentFile(deploymentFilePath(SEND_SCOPE_FILE, SEND_SCOPE_FILE_ENV));
    return text === null || text === 'unreadable' ? text : parseSendScope(text) ?? 'unreadable';
}

export interface SlackPost {
    /** The Slack method the line names, or 'unknown' when it leaves the method to the shell. */
    method: string;
    /** The listed agent the call runs as, or the `--agent` word whose value the line doesn't fix; null for the session's own identity. */
    onecliAgent: string | null;
    /** True when the line fixes that agent itself: a literal `--agent`, or one a literal assignment on the line fills in. */
    literal: boolean;
    /** True when the call runs under a Slack user token on the line rather than a OneCLI identity or the session's own. */
    userToken?: boolean;
    why: string;
}

/** A OneCLI identity a call runs under, as its `onecli run` selects it. */
interface OnecliSelector {
    pos: number;
    end: number;
    /** The literal `--agent` value; null for the default identity. */
    agent: string | null;
    /** The `--agent` word when the line doesn't fix its value. */
    unresolved?: string;
    dryRun: boolean;
}

/**
 * The one literal value shell variable `name` holds for certain at offset `at`: every value the line assigns it is that literal,
 * nothing else on the line sets it, and a plain assignment or `export` of it ran before `at` in the line's own shell. Bash expands a command's words before applying its prefix assignments, so
 * `NAME=x cmd "$NAME"` reads the value the shell had. Null otherwise.
 */
function lineAssignment(command: string, ast: unknown, name: string, at: number): string | null {
    const values = new Set<string>();
    const re = new RegExp(`(?:^|[\\s;&|(])${name}=(?:'([^']*)'|"([^"$\x60\\\\]*)"|([^\\s;&|()'"$\x60\\\\]*))(?=$|[\\s;&|)])`, 'g');
    let literal = 0;
    for (const m of command.matchAll(re)) {
        values.add(m[1] ?? m[2] ?? m[3] ?? '');
        literal++;
    }
    const [value] = values;
    const assigned = command.match(new RegExp(`(?:^|[\\s;&|(])${name}=`, 'g'))?.length ?? 0;
    if (values.size !== 1 || literal !== assigned || !/^[A-Za-z0-9._-]{1,128}$/.test(value)) return null;
    return !setsOtherwise(ast, name) && assignedBefore(ast, name, at) ? value : null;
}

/** Whether the line sets shell variable `name` other than by a plain assignment: a loop, `+=`, an element, `read`, `unset`. */
function setsOtherwise(ast: unknown, name: string): boolean {
    const seen = new Set<object>();
    const walk = (node: any, depth: number): boolean => {
        if (!node || typeof node !== 'object' || seen.has(node) || depth > 200) return false;
        seen.add(node);
        if ((node.type === 'For' || node.type === 'Select') && node.name?.text === name) return true;
        if (node.type === 'Assignment' && node.name === name && (node.append || node.index !== undefined)) return true;
        if (node.type === 'Command' && ['read', 'unset', 'mapfile', 'readarray', 'getopts', 'printf', 'let'].includes(node.name?.text)
            && (node.suffix ?? []).some((w: any) => typeof w?.text === 'string' && (w.text === name || w.text.startsWith(`${name}=`) || w.text.startsWith(`${name}[`)))) return true;
        return Object.entries(node).some(([key, child]) => key !== 'parent' && walk(child, depth + 1));
    };
    return walk(ast, 0);
}

/**
 * Whether a top-level statement of the line assigns shell variable `name` before offset `at` and certainly runs: a
 * statement of its own, the head of an `&&` or `||` list, or a step of the `&&` chain that leads to `at`. One in
 * the background, a pipe, a subshell, a branch or a loop may not have set it.
 */
function assignedBefore(ast: any, name: string, at: number): boolean {
    const assigns = (node: any): boolean => {
        if (node?.type !== 'Command') return false;
        if (!node.name) return (node.prefix ?? []).some((p: any) => p?.name === name);
        return ['export', 'declare', 'typeset', 'readonly', 'local'].includes(node.name.text)
            && (node.suffix ?? []).some((w: any) => typeof w?.text === 'string' && w.text.startsWith(`${name}=`));
    };
    for (const statement of ast?.commands ?? []) {
        const node = statement?.command;
        if (statement.pos <= at && at < statement.end) {
            if (node?.type !== 'AndOr') return false;
            const parts: any[] = node.commands ?? [];
            const k = parts.findIndex(p => p.pos <= at && at < p.end);
            return k > 0 && (node.operators ?? []).slice(0, k).every((op: string) => op === '&&') && parts.slice(0, k).some(assigns);
        }
        if (statement.pos > at) return false;
        if (!statement.background && (assigns(node) || (node?.type === 'AndOr' && assigns(node.commands?.[0])))) return true;
    }
    return false;
}

/** The literal value of an `--agent` word at offset `at`, filling in a variable the line fixes; null when it doesn't. */
function agentValue(command: string, ast: unknown, word: string, at: number): string | null {
    if (!/[$\x60\\]/.test(word)) return word.replace(/^(['"])(.*)\1$/, '$2');
    const variable = /^"?\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))"?$/.exec(word);
    return variable ? lineAssignment(command, ast, variable[1] ?? variable[2], at) : null;
}

/** Every `onecli run` the line's shell starts, with the span of the command it runs and the identity it selects. */
function onecliSelectors(command: string, ast: unknown): OnecliSelector[] {
    const out: OnecliSelector[] = [];
    const seen = new Set<object>();
    const walk = (node: any, depth: number): void => {
        if (!node || typeof node !== 'object' || seen.has(node) || depth > 200) return;
        seen.add(node);
        if (node.type === 'Command' && typeof node.end === 'number') {
            const words: Array<{ text: string; value: string; pos: number }> = [node.name, ...(node.suffix ?? [])]
                .filter((w: any) => w && typeof w.pos === 'number' && typeof w.text === 'string')
                .map((w: any) => ({ text: w.text, value: typeof w.value === 'string' ? w.value : w.text, pos: w.pos }));
            for (let i = 0; i + 1 < words.length; i++) {
                if (commandName(words[i].value) !== 'onecli' || words[i + 1].value !== 'run') continue;
                const selector: OnecliSelector = { pos: words[i].pos, end: node.end, agent: null, dryRun: false };
                for (let j = i + 2; j < words.length; j++) {
                    const { value, text } = words[j];
                    if (value === '--') break;
                    if (value === '--dry-run') selector.dryRun = true;
                    else if (value === '--gateway') j++;
                    else if (value === '--agent' || value.startsWith('--agent=')) {
                        const raw = value === '--agent' ? words[++j]?.text ?? '' : text.slice(text.indexOf('=') + 1);
                        const agent = agentValue(command, ast, raw, words[j]?.pos ?? node.end);
                        if (agent === null) selector.unresolved = raw.replace(/^(['"])(.*)\1$/, '$2');
                        else selector.agent = agent;
                    } else if (!value.startsWith('-')) break;
                }
                out.push(selector);
            }
        }
        for (const [key, child] of Object.entries(node)) if (key !== 'parent') walk(child, depth + 1);
    };
    walk(ast, 0);
    return out;
}

/**
 * The Slack calls a line makes in a listed person's name, read from the line as written: each place it names the
 * Slack API with a method other than a literal read, uses a variable named for Slack as a URL, or runs curl with a
 * config file. A method a function on the line takes as a parameter is read from the calls the line makes to it. The
 * identity is the one the `onecli run` around the call selects: a listed agent, an `--agent` value the line doesn't fix,
 * or, with no `--agent`, the session's own.
 */
export function gatedSlackPosts(command: string, workgroupId: string | undefined = process.env.NANOCLAW_WORKGROUP_ID): SlackPost[] {
    const at: number[] = [];
    let line = '';
    for (const [i, ch] of [...command].entries()) {
        if (ch === "'" || ch === '"' || ch === '\\') continue;
        at.push(i);
        line += ch;
    }
    const configured = /(?:^|\s)(?:-[^-\s]*K|--(?:expand-)?conf)/.test(line) && /(?:^|[\s/(])curl(?:\s|$)/.test(line);
    if (!/slack/i.test(line) && !configured) return [];
    const scope = currentSendScope();
    if (scope === null) return [];
    const session = scope === 'unreadable' || (workgroupId !== undefined && scope.slack.workgroups.includes(workgroupId));
    // A Slack user token on the line posts as its person, in any workgroup.
    const userToken = SLACK_USER_TOKEN.test(command);
    if (!session && !userToken && !/onecli/.test(line)) return [];
    const listed = (agent: string) => scope === 'unreadable' || scope.slack.onecliAgents.includes(agent);
    // A variable can hold a listed agent unless none is listed.
    const anyListed = scope === 'unreadable' || scope.slack.onecliAgents.length > 0;
    let commands: ResolvedCommand[] = [];
    try {
        parseShell(command);
        commands = extractCommands(command);
    } catch {
        commands = [];
    }
    const ast = commands[0]?.script?.ast;
    const selectors = onecliSelectors(command, ast);
    const nodes = lineCommandNodes(command, ast);
    const within = (spans: Array<[number, number]>, offset: number) => spans.some(([s, e]) => s <= offset && offset < e);
    type Identity = { agent: string | null; literal: boolean; userToken?: boolean };
    const judge = (s: OnecliSelector): Identity | undefined => s.dryRun ? undefined
        : s.unresolved !== undefined ? (session || anyListed ? { agent: s.unresolved, literal: false } : undefined)
        : s.agent !== null ? (listed(s.agent) ? { agent: s.agent, literal: true } : undefined)
        : session ? { agent: null, literal: false } : undefined;
    // A program's own text runs in a child, which sees only the line's exports: a variable named there stays unread.
    const judgeText = (value: string): Identity | undefined => {
        if (!value.startsWith('$')) return listed(value) ? { agent: value, literal: true } : undefined;
        return session || anyListed ? { agent: value, literal: false } : undefined;
    };
    const held = (xs: Array<Identity | undefined>): Identity[] => xs.filter((x): x is Identity => x !== undefined);
    // Of several identities a call may run under, none is the one it uses for certain.
    const unsure = (xs: Identity[]): Identity[] => (new Set(xs.map(x => x.agent)).size > 1 ? xs.map(x => ({ ...x, literal: false })) : xs);
    const words = shellWords(command);
    const assignments = lineAssignments(command, words);
    let fns: LineFunction[] | undefined;
    /**
     * The identities a write at `offset` runs under that are a listed person's: the one its own `onecli run` selects; for
     * a URL a variable on the line holds, those of the calls that use the variable; for a call to a function on the line,
     * those its body's `onecli run`s select; for a program, the `--agent` its own text passes to onecli; else the
     * session's. A write the guard can't place counts under every selector on the line.
     */
    const identitiesAt = (offset: number | undefined, depth = 0): Identity[] => {
        const sessionOwn: Identity[] = session ? [{ agent: null, literal: false }] : [];
        if (offset === undefined) return unsure([...held(selectors.map(judge)), ...sessionOwn]);
        const own = selectors.filter(s => s.pos <= offset && offset < s.end).sort((a, b) => a.end - a.pos - (b.end - b.pos))[0];
        if (own) return held([judge(own)]);
        const assigned = assignments.filter(v => v.start <= offset && offset < v.end).sort((a, b) => a.end - a.start - (b.end - b.start))[0];
        if (assigned && depth < 4) {
            const uses = [...command.matchAll(new RegExp(`\\$\\{?${assigned.name}(?!\\w)`, 'g'))].map(m => m.index!)
                .filter(at => at < assigned.start || at >= assigned.end);
            if (uses.length) return unsure(uses.flatMap(at => identitiesAt(at, depth + 1)));
        }
        fns ??= lineFunctions(command);
        const called = fns.find(f => nodes.some(n => n.name === f.name && !(f.pos <= n.pos && n.pos < f.end) && within(n.spans, offset))
            || f.callSpans.some(([s, e]) => s <= offset && offset < e));
        const inner = called ? selectors.filter(s => called.pos <= s.pos && s.pos < called.end) : [];
        if (inner.length) return unsure(held(inner.map(judge)));
        const program = nodes.filter(n => n.program && within(n.spans, offset)).sort((a, b) => a.end - a.pos - (b.end - b.pos))[0];
        const passed = program ? program.spans.flatMap(([s, e]) => programAgents(command.slice(s, e))) : [];
        if (passed.length) return unsure(held(passed.map(judgeText)));
        return sessionOwn;
    };
    const identitiesFor = (offset: number | undefined): Identity[] => {
        const ids = identitiesAt(offset);
        return ids.length || !userToken ? ids : [{ agent: null, literal: false, userToken: true }];
    };
    // The values a client's options take, and HTTPie's request items: a Slack URL there is data, not a call.
    const data: Array<[number, number]> = [];
    const targets = clientSlackTargets(command, undefined, 0, data);
    data.push(...inertSpans(command));
    const inData = (offset: number) => data.some(([s, e]) => s <= offset && offset < e);
    /**
     * The methods a base URL an assignment holds goes on to at each place the line uses the variable, outside text nothing
     * runs: none when nothing uses it and the line doesn't export it, undefined when the match isn't the whole value or a
     * child process may read it.
     */
    /** Whether an assignment's value is the Slack API base alone, so the method comes from each use of it. */
    const holdsBase = (a: { start: number; end: number }) => /^https?:\/\/(?:[a-z0-9-]+\.)?slack\.com\.?(?::\d+)?\/+api\/*$/i
        .test(command.slice(a.start, a.end).replace(/^[A-Za-z_]\w*(?:\[[^\]=]*\])?\+?=/, '').replace(/['"]/g, ''));
    const useSiteMethods = (start: number, baseEnd: number): Array<string | undefined> | undefined => {
        const a = assignments.find(v => v.start <= start && start < v.end);
        if (!a || command.slice(baseEnd, a.end).replace(/['"/]/g, '') !== '') return undefined;
        const uses = [...command.matchAll(new RegExp(String.raw`\$\{${a.name}(?:[^}]*)\}|\$${a.name}(?![A-Za-z0-9_])`, 'g'))]
            .filter(u => (u.index! < a.start || u.index! >= a.end) && !inData(u.index!));
        // The method is read from the joined path, so a base ending in a slash meets a use with none.
        const slashed = command.slice(baseEnd, a.end).includes('/');
        const joined = (rest: string) => (slashed && !rest.startsWith('/') ? `/${rest}` : rest);
        if (uses.length) return uses.map(u => SLACK_METHOD_AFTER.exec(joined(command.slice(u.index! + u[0].length).replace(/^["']+/, '')))?.[1]);
        // A child process sees only what the line exports: an assignment it doesn't export, and nothing on the line uses,
        // makes no request.
        const statement = command.slice(0, a.start).split(/[;&|(\n]/).pop() ?? '';
        const prefixesCommand = /^[ \t]*[^\s;&|)]/.test(command.slice(a.end)) && !/^[ \t]*[A-Za-z_]\w*\+?=/.test(command.slice(a.end));
        const exported = /\b(?:export|env|declare|typeset|readonly|local)\b/.test(statement) || prefixesCommand
            || /\bset\s+(?:-\w*a|-o\s+allexport)\b/.test(command) || new RegExp(String.raw`\bexport\b[^;&|\n]*\b${a.name}\b`).test(command);
        return exported ? undefined : [];
    };
    const posts: SlackPost[] = [];
    let named = false;
    for (const m of line.matchAll(SLACK_API_BASE)) {
        if (inData(at[m.index!])) continue;
        const end = m.index! + m[0].length;
        if (SLACK_PLACEHOLDER_AFTER.test(line.slice(end))) continue;
        named = true;
        const after = SLACK_METHOD_AFTER.exec(line.slice(end));
        const resolved = after ? undefined : useSiteMethods(at[m.index!], at[end - 1] + 1);
        if (resolved?.every(r => r !== undefined && SLACK_READ_METHOD.test(r))) continue;
        const method = after?.[1] ?? resolved?.find(r => r !== undefined && !SLACK_READ_METHOD.test(r));
        if (method !== undefined && SLACK_READ_METHOD.test(method)) continue;
        const identities = identitiesFor(at[m.index!]);
        if (!identities.length) continue;
        const param = method === undefined ? SLACK_POSITIONAL_METHOD.exec(line.slice(end)) : null;
        if (param) {
            fns ??= lineFunctions(command);
            const fn = fns.filter(f => f.pos < at[m.index!] && at[m.index!] < f.end).sort((a, b) => a.end - a.pos - (b.end - b.pos))[0];
            const given = fn?.methods(Number(param[1] ?? param[2]));
            if (given) {
                const write = given.find(g => !SLACK_READ_METHOD.test(g));
                if (write === undefined) continue;
                for (const { agent, literal, userToken: token } of identities) posts.push({ method: write, onecliAgent: agent, literal, ...(token ? { userToken: true } : {}), why: `the line calls Slack's ${code(write)} through ${code(fn!.name)}` });
                continue;
            }
        }
        for (const { agent, literal, userToken: token } of identities) {
            posts.push({
                method: method ?? 'unknown',
                onecliAgent: agent,
                literal,
                ...(token ? { userToken: true } : {}),
                why: method !== undefined ? `the line calls Slack's ${code(method)}` : `the line names ${code(clip(m[0], 40))} with a method the shell fills in`,
            });
        }
    }
    // A variable named for Slack that an HTTP client sends to is a Slack target; one followed by a path is read as a base
    // above, and one the line sets to the API base is decided at its uses, above.
    for (const target of targets) {
        const name = /^\$\{?([A-Za-z_]\w*)/.exec(target.variable)?.[1];
        if (name !== undefined && assignments.some(a => a.name === name && holdsBase(a))) continue;
        named = true;
        for (const { agent, literal, userToken: token } of identitiesFor(target.at)) {
            posts.push({ method: 'unknown', onecliAgent: agent, literal, ...(token ? { userToken: true } : {}), why: `the line sends to ${code(clip(target.variable, 40))} in ${code(clip(target.word, 60))}` });
        }
    }
    // A request target the call sends in place of its URL's path: curl's --request-target, or a word that is an API path.
    for (const word of named ? words : []) {
        if (inData(word.start)) continue;
        const method = SLACK_API_PATH.exec(word.value)?.[1];
        if (method === undefined || SLACK_READ_METHOD.test(method)) continue;
        for (const { agent, literal, userToken: token } of identitiesFor(word.start)) posts.push({ method, onecliAgent: agent, literal, ...(token ? { userToken: true } : {}), why: `the line names Slack's ${code(method)}` });
    }
    for (const cmd of configured ? commands.filter(c => c.name === 'curl') : []) {
        if (!parseOptions(cmd.args, CURL_OPTIONS).options.some(([name]) => name === 'config')) continue;
        const offset = cmd.pos ?? (offsetsOf(command, cmd.raw).length === 1 ? offsetsOf(command, cmd.raw)[0] : undefined);
        for (const { agent, literal, userToken: token } of identitiesFor(offset)) posts.push({ method: 'unknown', onecliAgent: agent, literal, ...(token ? { userToken: true } : {}), why: 'the line runs curl with a config file the guard does not read' });
    }
    return posts;
}

/**
 * The line's words as the shell splits them, each with where it starts and its text with the quotes taken out. A word
 * ends at whitespace or an operator outside quotes; `(` and `)` split too, so an array's elements are words.
 */
function shellWords(command: string): Array<{ start: number; end: number; value: string }> {
    const out: Array<{ start: number; end: number; value: string }> = [];
    let quote: string | null = null;
    let start = -1;
    let value = '';
    let i = 0;
    const close = () => {
        if (start >= 0) out.push({ start, end: i, value });
        start = -1;
        value = '';
    };
    for (; i < command.length; i++) {
        const ch = command[i];
        // A backslash-newline joins the lines, inside double quotes or none.
        if (ch === '\\' && command[i + 1] === '\n' && quote !== "'") {
            i++;
            continue;
        }
        if (quote) {
            if (ch === quote) quote = null;
            else if (ch === '\\' && quote === '"' && i + 1 < command.length) value += command[++i];
            else value += ch;
            continue;
        }
        if (/[\s;&|()<>]/.test(ch)) {
            close();
            continue;
        }
        if (start < 0) start = i;
        if (ch === "'" || ch === '"') quote = ch;
        else if (ch === '\\' && i + 1 < command.length) value += command[++i];
        else value += ch;
    }
    close();
    return out;
}

/**
 * The heredoc bodies on `text` that no shell runs, each with whether the shell still runs its substitutions (an unquoted
 * delimiter), and the names of the files a shell on `text` runs. A body runs when its own command, or a later one in its
 * pipe, is a shell, ssh, su or source, or when it is written (by a redirection or tee) to a file the line runs.
 */
function shellScripts(text: string): { data: Array<{ start: number; end: number; expands: boolean }>; ran: Set<string> } {
    let ast: any;
    try {
        ast = parseShell(text);
    } catch {
        return { data: [], ran: new Set() };
    }
    const runner = (word: string) => SHELLS.has(basename(word)) || ['ssh', 'su', 'source', '.'].includes(basename(word));
    const wordsOf = (node: any): string[] => [node.name, ...(node.suffix ?? [])].filter(Boolean).map((w: any) => String(w.value ?? w.text ?? ''));
    const bodies: Array<{ start: number; end: number; expands: boolean; runs: boolean; writes: string[] }> = [];
    const ran = new Set<string>();
    const seen = new Set<object>();
    const command = (node: any, piped: boolean) => {
        seen.add(node);
        const words = wordsOf(node);
        const at = words.findIndex(w => runner(w) || w === 'source' || w === '.');
        if (at >= 0) for (const w of words.slice(at + 1)) if (!w.startsWith('-')) ran.add(basename(w));
        if (words[0]?.includes('/')) ran.add(basename(words[0]));
        const writes = [
            ...(node.redirects ?? []).filter((r: any) => ['>', '>>', '>|'].includes(r?.operator)).map((r: any) => basename(String(r.target?.value ?? ''))),
            ...(basename(words[0] ?? '') === 'tee' ? words.slice(1).filter(w => !w.startsWith('-')).map(w => basename(w)) : []),
        ];
        for (const r of node.redirects ?? []) {
            if ((r?.operator !== '<<' && r?.operator !== '<<-') || typeof r.content !== 'string' || !r.content) continue;
            const start = text.indexOf(r.content, node.end);
            if (start >= 0) bodies.push({ start, end: start + r.content.length, expands: !r.heredocQuoted, runs: piped || words.some(runner), writes });
        }
    };
    const walk = (node: any, depth: number): void => {
        if (!node || typeof node !== 'object' || seen.has(node) || depth > 200) return;
        if (node.type === 'Pipeline') {
            const parts: any[] = node.commands ?? [];
            parts.forEach((part, k) => {
                if (part?.type === 'Command') command(part, parts.slice(k + 1).some(later => later?.type === 'Command' && wordsOf(later).some(runner)));
            });
        } else if (node.type === 'Command') command(node, false);
        seen.add(node);
        for (const [key, child] of Object.entries(node)) if (key !== 'parent') walk(child, depth + 1);
    };
    walk(ast, 0);
    return { data: bodies.filter(b => !b.runs && !b.writes.some(w => ran.has(w))), ran };
}

// Commands whose words can still reach a request, past any wrapper: they run them as code, hand them to a command they
// run, or set a variable from them.
const WORD_RUNNERS = new Set(['eval', 'source', '.', 'xargs', 'parallel', 'sem', 'find', 'watch', 'ssh', 'su', 'doas',
    'flock', 'script', 'docker', 'podman', 'kubectl', 'npx', 'bunx', 'uvx', 'pipx', 'npm', 'make', 'awk', 'gawk', 'mawk',
    'sed', 'read', 'mapfile', 'readarray', 'declare', 'typeset', 'local', 'export', 'readonly', 'let', 'alias', 'trap']);

/**
 * The spans of `text` that nothing sends or runs: the words and heredoc bodies of a command that only handles text (echo,
 * printf, grep, cat writing a file, a CLI's arguments), when its output reaches no command that runs or sends it, no
 * function, and no file the line runs or reads as input. A substitution inside one still runs, and is read the same way.
 * A line that doesn't parse has none.
 */
function inertSpans(text: string, depth = 0): Array<[number, number]> {
    let ast: any;
    try {
        ast = parseShell(text);
    } catch {
        return [];
    }
    const commands: any[] = [];
    const functions = new Set<string>();
    const ran = new Set<string>();
    const names = (s: string) => { for (const m of s.matchAll(/[^\s'"`$(){};|&<>=@,]+/g)) ran.add(basename(m[0])); };
    const collect = (node: any, d: number): void => {
        if (!node || typeof node !== 'object' || d > 200) return;
        if (node.type === 'Command') commands.push(node);
        if (node.type === 'Function' && typeof node.name?.text === 'string') functions.add(node.name.text);
        for (const [key, child] of Object.entries(node)) if (key !== 'parent') collect(child, d + 1);
    };
    collect(ast, 0);
    const nameOf = (node: any) => shellUnquote(String(node.name?.text ?? ''));
    const live = (node: any): boolean => {
        const written = nameOf(node);
        if (written === '' || /[/$`]/.test(written) || functions.has(written)) return true;
        const { name, args } = stripWrappers(written, (node.suffix ?? []).map((w: any) => shellUnquote(String(w?.text ?? ''))));
        return WRAPPERS.has(name) || functions.has(name) || HTTP_CLIENTS.has(name) || SHELLS.has(name) || PROGRAM_NAMES.test(name)
            || WORD_RUNNERS.has(name) || (name === 'printf' && args.some(a => /^-[^-]*v/.test(a)));
    };
    // A compound command whose redirect feeds it holds a command that reads it, such as a `while read` loop.
    const holdsLive = (node: any, d = 0): boolean => !!node && typeof node === 'object' && d < 200
        && ((node.type === 'Command' && live(node)) || Object.entries(node).some(([key, child]) => key !== 'parent' && holdsLive(child, d + 1)));
    for (const node of commands) if (live(node)) for (const w of [node.name, ...(node.suffix ?? [])]) names(String(w?.text ?? ''));
    const inputs = (node: any, d: number): void => {
        if (!node || typeof node !== 'object' || d > 200) return;
        for (const r of Array.isArray(node.redirects) ? node.redirects : []) if (r?.operator === '<' && holdsLive(node)) names(String(r.target?.text ?? ''));
        for (const [key, child] of Object.entries(node)) if (key !== 'parent') inputs(child, d + 1);
    };
    inputs(ast, 0);
    const writesRan = (node: any) => (Array.isArray(node.redirects) ? node.redirects : [])
        .some((r: any) => ['>', '>>', '>|', '&>', '&>>'].includes(r?.operator) && ran.has(basename(shellUnquote(String(r.target?.text ?? '')))));
    const sink = (node: any) => node?.type === 'Command' && !live(node)
        && !(basename(nameOf(node)) === 'tee' && (node.suffix ?? []).some((w: any) => ran.has(basename(shellUnquote(String(w?.text ?? ''))))));
    const spans: Array<[number, number]> = [];
    const mark = (start: number, end: number, word: boolean) => {
        let at = start;
        for (const [s, e] of substitutionRanges(text.slice(start, end), word)) {
            spans.push([at, start + s]);
            if (depth < 3) for (const [a, b] of inertSpans(text.slice(start + s, start + e), depth + 1)) spans.push([start + s + a, start + s + b]);
            at = start + e;
        }
        spans.push([at, end]);
    };
    const walk = (node: any, flows: boolean, d: number): void => {
        if (!node || typeof node !== 'object' || d > 200) return;
        if (node.type === 'Function' || writesRan(node)) flows = true;
        if (node.type === 'Pipeline' && Array.isArray(node.commands)) {
            node.commands.forEach((part: any, k: number) => walk(part, flows || !node.commands.slice(k + 1).every(sink), d + 1));
            return;
        }
        if (node.type === 'Command' && !flows && !live(node)) {
            for (const w of node.suffix ?? []) if (typeof w?.pos === 'number' && typeof w?.end === 'number') mark(w.pos, w.end, true);
            for (const r of node.redirects ?? []) {
                if ((r?.operator !== '<<' && r?.operator !== '<<-') || typeof r.content !== 'string' || !r.content) continue;
                const start = text.indexOf(r.content, node.end);
                if (start < 0) continue;
                if (r.heredocQuoted) spans.push([start, start + r.content.length]);
                else mark(start, start + r.content.length, false);
            }
        }
        for (const [key, child] of Object.entries(node)) if (key !== 'parent') walk(child, flows, d + 1);
    };
    walk(ast, false, 0);
    return spans.filter(([s, e]) => e > s);
}

/** Whether the shell may split a word into several or fill it with options: an unquoted expansion, `"$@"` or `"${a[@]}"`. */
function splitsIntoWords(raw: string): boolean {
    let quote: string | null = null;
    for (let i = 0; i < raw.length; i++) {
        const ch = raw[i];
        if (quote === "'") {
            if (ch === "'") quote = null;
        } else if (ch === '\\') i++;
        else if (quote === '"') {
            if (ch === '"') quote = null;
            else if (ch === '$' && /^\$(?:@|\{[!#]?@|\{!?[A-Za-z_]\w*\[@\])/.test(raw.slice(i))) return true;
        } else if (ch === "'" || ch === '"') quote = ch;
        else if (ch === '\x60' || (ch === '$' && /[A-Za-z_{(@*#?!$0-9-]/.test(raw[i + 1] ?? ''))) return true;
    }
    return false;
}

// Where one command ends and the next starts between two words: a list or pipe operator, a parenthesis, a newline.
const COMMAND_BREAK = /[;|()\n]|(?<![<>])&(?!>)/;

/**
 * Each place an HTTP client on `text` sends to a variable named for Slack: a word in one of its URL slots, or any word
 * after one the shell may split, which leaves the slots unread. A variable, array or loop item `text` sets counts where a
 * client uses it, and a function's parameter at each call the line makes. Text a shell runs (a `bash -c` script, a
 * substitution, a heredoc fed to a shell) is read the same way, its finds placed at the word that holds it, or at `base`
 * when `line` is itself such text. `spans` collects the spans of the values a client's options take, and HTTPie's and xh's
 * request items, on `line` itself.
 */
function clientSlackTargets(line: string, base?: number, depth = 0, spans?: Array<[number, number]>): Array<{ at: number; variable: string; word: string }> {
    type Arg = { value: string; raw: string; at: number };
    const found: Array<{ at: number; variable: string; word: string }> = [];
    const inner = (script: string, at: number) => {
        if (depth < 3 && HTTP_CLIENT_WORD_RE.test(script)) found.push(...clientSlackTargets(script, base ?? at, depth + 1));
    };
    // A heredoc no shell runs is data: it is read only for the substitutions an unquoted delimiter lets the shell run.
    const { data, ran } = shellScripts(line);
    let text = line;
    for (const body of data) {
        text = text.slice(0, body.start) + text.slice(body.start, body.end).replace(/[^\n]/g, ' ') + text.slice(body.end);
        if (body.expands) for (const s of substitutionSpans(line.slice(body.start, body.end))) inner(s, body.start);
    }
    const words = shellWords(text);
    const slackVariable = (value: string) => [...value.matchAll(SLACK_VARIABLE)].find(v => value[v.index! + v[0].length] !== '/')?.[0];
    // Each value a variable takes on the line, as the words it becomes: an array's elements, a scalar's or a loop item's
    // one word, which splits as its use does.
    const values = new Map<string, Array<{ array: boolean; parts: Array<{ value: string; raw: string }> }>>();
    const define = (name: string, array: boolean, parts: Array<{ value: string; raw: string }>) => values.set(name, [...(values.get(name) ?? []), { array, parts }]);
    for (const a of lineAssignments(text, words)) {
        const parts = shellWords(text.slice(a.start, a.end));
        const array = text[a.start + parts[0].end] === '(';
        define(a.name, array, array
            ? parts.slice(1).map(p => ({ value: p.value, raw: text.slice(a.start + p.start, a.start + p.end) }))
            : [{ value: parts[0].value.slice(parts[0].value.indexOf('=') + 1), raw: '' }]);
    }
    for (const [i, w] of words.entries()) {
        if (w.value !== 'for' || !/^[A-Za-z_]\w*$/.test(words[i + 1]?.value ?? '') || words[i + 2]?.value !== 'in') continue;
        for (let k = i + 3; k < words.length && !COMMAND_BREAK.test(text.slice(words[k - 1].end, words[k].start)); k++) {
            define(words[i + 1].value, false, [{ value: words[k].value, raw: '' }]);
        }
    }
    let fns: LineFunction[] | undefined;
    // What a function's positional parameter is at each call the line makes, placed at the call.
    const passed = (arg: Arg): Arg[][] => {
        const p = /^\$(?:([1-9])|\{([1-9])\}|[@*]|\{[@*](?::([1-9]))?\})$/.exec(arg.value);
        if (!p || base !== undefined) return [];
        fns ??= lineFunctions(text);
        const fn = fns.filter(f => f.pos <= arg.at && arg.at < f.end).sort((x, y) => x.end - x.pos - (y.end - y.pos))[0];
        const n = Number(p[1] ?? p[2] ?? 0);
        const from = n ? n - 1 : Number(p[3] ?? 1) - 1;
        // A quoted use passes each argument as the call wrote it, so the call's own quoting decides whether it splits.
        return (fn?.calls ?? []).map(call => call.args.slice(from, n ? n : undefined)
            .map((value, k) => ({ value, raw: arg.raw.startsWith('"') ? call.words[from + k] ?? arg.raw : arg.raw, at: call.at })));
    };
    // `${a[@]}` becomes every element; any other index, or none, one of them, which the guard doesn't pick.
    const expand = (arg: Arg, level: number): Arg[][] => {
        const ref = /^\$\{?([A-Za-z_]\w*)(?:\[([^\]]*)\])?\}?$/.exec(arg.value);
        const defs = ref && level < 4 ? values.get(ref[1]) ?? [] : [];
        const every = ref?.[2] === '@' || ref?.[2] === '*';
        const choices = [
            ...defs.flatMap(def => def.array && !every
                ? def.parts.map(p => [{ value: p.value, raw: arg.raw, at: arg.at }])
                : [def.parts.map(p => ({ value: p.value, raw: def.array && arg.raw.startsWith('"') ? p.raw : arg.raw, at: arg.at }))]),
            ...passed(arg),
        ];
        if (!choices.length) return [[arg]];
        // Choices that name a Slack variable go first, so the cap on variants never drops one.
        const slackish = (value: string, level: number): boolean => slackVariable(value) !== undefined
            || (level < 4 && [...value.matchAll(/\$\{?([A-Za-z_]\w*)/g)].some(m => (values.get(m[1]) ?? []).some(def => def.parts.some(p => slackish(p.value, level + 1)))));
        choices.sort((x, y) => Number(y.some(e => slackish(e.value, 0))) - Number(x.some(e => slackish(e.value, 0))));
        return choices.flatMap(elements => {
            let out: Arg[][] = [[]];
            for (const e of elements) out = out.flatMap(o => expand(e, level + 1).map(x => [...o, ...x])).slice(0, 16);
            return out;
        }).slice(0, 16);
    };
    const read = (client: string, args: Arg[]) => {
        let variants: Arg[][] = [[]];
        for (const a of args) variants = variants.flatMap(v => expand(a, 0).map(x => [...v, ...x])).slice(0, 16);
        for (const variant of variants) {
            const slots = new Set(clientUrlSlots(client, variant.map(a => a.value)));
            const blind = variant.findIndex(a => splitsIntoWords(a.raw));
            const hit = variant.find((a, i) => (slots.has(i) || (blind >= 0 && i > blind)) && slackVariable(a.value) !== undefined);
            if (hit) return { at: base ?? hit.at, variable: slackVariable(hit.value)!, word: hit.value };
        }
        return undefined;
    };
    let command: Array<(typeof words)[number] & { target: boolean; writes: boolean }> = [];
    const flush = () => {
        // The client word may follow a wrapper (`onecli run --`, `env`, `timeout 9`) or open a backtick substitution.
        const name = (value: string) => commandName(value.replace(/^[^\x60]*\x60/, ''));
        const at = command.findIndex(w => !w.target && HTTP_CLIENTS.has(name(w.value)));
        const hit = at < 0 ? undefined
            : read(name(command[at].value), command.slice(at + 1).filter(w => !w.target).map(w => ({ value: w.value, raw: text.slice(w.start, w.end), at: w.start })));
        if (hit) found.push(hit);
        if (spans && at >= 0) {
            const client = name(command[at].value);
            const argWords = command.slice(at + 1).filter(w => !w.target);
            const argValues = argWords.map(w => w.value);
            // Past a word the shell may split, which word is which isn't known.
            const known = (k: number) => !argWords.slice(0, k).some(w => splitsIntoWords(text.slice(w.start, w.end)));
            const slots = new Set(clientUrlSlots(client, argValues));
            const parsed = parseOptions(argValues, CLIENT_OPTIONS[client]);
            const held = [
                ...parsed.options.filter(([option, value]) => value !== undefined && option !== 'url' && option !== 'request-target').map(([, , k]) => k),
                ...(client === 'curl' || client === 'wget' ? [] : parsed.operandAt.filter(k => !slots.has(k))),
            ];
            for (const k of held) if (argWords[k] && known(k)) spans.push([argWords[k].start, argWords[k].end]);
        }
        // Text a shell runs: a shell's -c script, eval's words, ssh's remote command, su's -c command, what watch runs, a
        // script written to a file the line runs, and a substitution anywhere outside single quotes. Other quoted text,
        // such as printf's, is data.
        const args = command.filter(w => !w.target);
        const shell = args.findIndex(w => SHELLS.has(name(w.value)));
        const script = shell < 0 ? null : shellScript(name(args[shell].value), args.slice(shell + 1).map(w => w.value));
        if (script) inner(script.text, args[shell + script.rest].start);
        const evaluated = args.findIndex(w => name(w.value) === 'eval');
        if (evaluated >= 0) inner(args.slice(evaluated + 1).map(w => w.value).join(' '), args[evaluated].start);
        const remote = args.findIndex(w => name(w.value) === 'ssh');
        if (remote >= 0) for (const w of args.slice(remote + 1)) inner(w.value, w.start);
        const su = args.findIndex(w => name(w.value) === 'su');
        if (su >= 0) {
            const rest = args.slice(su + 1);
            for (const [option, value, at] of parseOptions(rest.map(w => w.value), SU_OPTIONS).options) {
                if ((option === 'command' || option === 'session-command') && value !== undefined) inner(value, rest[at].start);
            }
        }
        const watched = args.findIndex(w => name(w.value) === 'watch');
        if (watched >= 0) {
            const rest = args.slice(watched + 1);
            const { operandAt } = parseOptions(rest.map(w => w.value), WATCH_OPTIONS, true);
            if (operandAt.length) inner(operandAt.map(k => rest[k].value).join(' '), rest[operandAt[0]].start);
        }
        if (command.some(w => w.writes && ran.has(basename(w.value)))) for (const w of args.slice(1)) inner(w.value, w.start);
        for (const w of command) for (const s of substitutionSpans(withoutSingleQuoted(text.slice(w.start, w.end)))) inner(s, w.start);
        command = [];
    };
    for (const [i, word] of words.entries()) {
        const gap = i ? text.slice(words[i - 1].end, word.start).replace(/\\\n/g, '') : '';
        if (COMMAND_BREAK.test(gap)) flush();
        // A word after a redirection is its file or a heredoc's delimiter, not an argument.
        const target = !COMMAND_BREAK.test(gap) && /[<>]/.test(gap);
        command.push({ ...word, target, writes: target && gap.includes('>') });
    }
    flush();
    return found;
}

/** Each variable assignment on the line, with the span of its value: a word `NAME=…`, `NAME+=…` or `NAME[i]=…`, or an array `NAME=(…)` or `NAME+=(…)`. */
function lineAssignments(command: string, words: Array<{ start: number; end: number; value: string }>): Array<{ name: string; start: number; end: number }> {
    const out: Array<{ name: string; start: number; end: number }> = [];
    for (const word of words) {
        const assign = /^([A-Za-z_]\w*)(?:\[[^\]=]*\])?\+?=/.exec(command.slice(word.start, word.end));
        if (!assign) continue;
        const name = assign[1];
        let end = word.end;
        if (word.value === assign[0] && command[end] === '(') {
            for (let depth = 0, quote: string | null = null; end < command.length; end++) {
                const ch = command[end];
                if (quote) quote = ch === quote ? null : quote;
                else if (ch === "'" || ch === '"') quote = ch;
                else if (ch === '(') depth++;
                else if (ch === ')' && --depth === 0) {
                    end++;
                    break;
                }
            }
        }
        out.push({ name, start: word.start, end });
    }
    return out;
}

/** Every offset at which `text` appears in `command`. */
function offsetsOf(command: string, text: string): number[] {
    const out: number[] = [];
    for (let i = text ? command.indexOf(text) : -1; i >= 0; i = command.indexOf(text, i + 1)) out.push(i);
    return out;
}

/**
 * Each command node of the line: its name, its span, any heredoc body it reads, and whether its text is a program that
 * can start onecli itself: an interpreter's, or a heredoc the line writes to a file an interpreter on the line then runs.
 */
function lineCommandNodes(command: string, ast: unknown): Array<{ name: string; pos: number; end: number; spans: Array<[number, number]>; program: boolean }> {
    type Node = { name: string; pos: number; end: number; spans: Array<[number, number]>; program: boolean; words: string[]; writes: string[] };
    const out: Node[] = [];
    const seen = new Set<object>();
    const walk = (node: any, depth: number): void => {
        if (!node || typeof node !== 'object' || seen.has(node) || depth > 200) return;
        seen.add(node);
        if (node.type === 'Command' && typeof node.pos === 'number' && typeof node.end === 'number') {
            const words: string[] = [node.name, ...(node.suffix ?? [])].map((w: any) => (typeof w?.value === 'string' ? w.value : ''));
            const spans: Array<[number, number]> = [[node.pos, node.end]];
            const writes: string[] = [];
            for (const r of node.redirects ?? []) {
                if ((r?.operator === '>' || r?.operator === '>>' || r?.operator === '>|') && typeof r.target?.value === 'string') writes.push(r.target.value);
                if ((r?.operator !== '<<' && r?.operator !== '<<-') || typeof r.content !== 'string' || !r.content) continue;
                const at = command.indexOf(r.content, node.end);
                if (at >= 0) spans.push([at, at + r.content.length]);
            }
            out.push({ name: words[0], pos: node.pos, end: node.end, spans, words, writes, program: words.some(v => PROGRAM_NAMES.test(v.split('/').pop() ?? '')) });
        }
        for (const [key, child] of Object.entries(node)) if (key !== 'parent') walk(child, depth + 1);
    };
    walk(ast, 0);
    const base = (p: string) => p.split('/').pop() ?? p;
    const ran = new Set(out.filter(n => n.program).flatMap(n => n.words.slice(1).map(base)));
    for (const n of out) if (!n.program && n.spans.length > 1 && n.writes.some(w => ran.has(base(w)))) n.program = true;
    return out.map(({ words: _words, writes: _writes, ...n }) => n);
}

/** The --agent values a program's text passes to onecli, as in a Python argument list; an unquoted one after a comma is the program's own variable. */
function programAgents(text: string): string[] {
    if (!/onecli/.test(text)) return [];
    return [...text.matchAll(/--agent(['"]?)(\s*,\s*|\s*=\s*|\s+)(['"]?)([^\s,'"\])}]+)\3/g)].map(m => (!m[3] && m[2].includes(',') ? `$${m[4]}` : m[4]));
}

interface LineFunction {
    name: string;
    pos: number;
    end: number;
    /** Where calls inside a substitution, which carry no offset of their own, appear. */
    callSpans: Array<[number, number]>;
    /** The method each call gives parameter `n`, or null when a call's is not a literal method or the line runs the function some way the guard can't see. */
    methods(n: number): string[] | null;
    /** The arguments of each call the line makes, as the shell passes them and as written, and where the call is. */
    calls: Array<{ args: string[]; words: string[]; at: number }>;
}

/** The functions a line defines, each with the calls the line makes to it. */
function lineFunctions(command: string): LineFunction[] {
    let commands: ResolvedCommand[];
    try {
        parseShell(command);
        commands = extractCommands(command);
    } catch {
        return [];
    }
    const defs: Array<{ name: string; pos: number; end: number }> = [];
    const seen = new Set<object>();
    const walk = (node: any, depth: number): void => {
        if (!node || typeof node !== 'object' || seen.has(node) || depth > 200) return;
        seen.add(node);
        if (node.type === 'Function' && typeof node.name?.text === 'string' && typeof node.pos === 'number' && typeof node.end === 'number') {
            defs.push({ name: node.name.text, pos: node.pos, end: node.end });
        }
        for (const [key, child] of Object.entries(node)) if (key !== 'parent') walk(child, depth + 1);
    };
    walk(commands[0]?.script?.ast, 0);
    return defs.map(def => {
        const outside = (offset: number) => !(def.pos <= offset && offset < def.end);
        // A call inside a substitution has no offset of its own: it counts when every place its text appears is outside the body.
        const calls = commands.filter(c => c.name === def.name
            && (c.pos !== undefined ? outside(c.pos) : offsetsOf(command, c.raw).length > 0 && offsetsOf(command, c.raw).every(outside)));
        // Every place the line names the function is its definition or one of these calls; an eval, an export or a
        // variable holding the name can run it with other arguments.
        const named = command.split(new RegExp(`(?<![\\w.-])${def.name.replace(/[^\w]/g, '\\$&')}(?![\\w.-])`)).length - 1;
        const callSpans = calls.filter(c => c.pos === undefined)
            .flatMap(c => offsetsOf(command, c.raw).map((at): [number, number] => [at, at + c.raw.length]));
        return {
            ...def,
            callSpans,
            calls: calls.map(c => ({ args: c.args, words: argumentWords(c).map(w => w.word), at: c.pos ?? offsetsOf(command, c.raw).find(outside) ?? def.pos })),
            methods: (n: number) => {
                if (named !== calls.length + 1) return null;
                const given = calls.map(c => c.args[n - 1]);
                return given.every((g): g is string => g !== undefined && LITERAL_METHOD.test(g)) ? given : null;
            },
        };
    });
}

/**
 * The payload file the card showed, by content: an approval covers only that version of it. `written`: the line writes
 * the file itself before the post, so a file still absent when the post is approved is the one the line will write.
 */
export interface PayloadBinding {
    path: string;
    real: string;
    sha256: string;
    written?: boolean;
}

/** Null while a payload file still resolves to the file the card showed and holds that version, else the refusal. */
export function payloadChangedSince(binding: PayloadBinding): string | null {
    let same = false;
    try {
        if (binding.written && !mayExistAsLink(binding.path)) return null;
        same = realpathSync(binding.path) === binding.real
            && createHash('sha256').update(readFileSync(binding.real, 'utf-8')).digest('hex') === binding.sha256;
    } catch {
        same = false;
    }
    return same ? null : `Slack post refused: ${binding.path} changed after the card showed it. Ask for approval again with the same command.`;
}

/** True unless nothing at all, not even a dangling link, is at `path`. */
function mayExistAsLink(path: string): boolean {
    try {
        lstatSync(path);
        return true;
    } catch (e) {
        return (e as NodeJS.ErrnoException)?.code !== 'ENOENT';
    }
}

/** `path` as the file system would resolve it, for a file that may not exist yet; null when its directory doesn't. */
function canonicalPath(path: string): string | null {
    try {
        return mayExistAsLink(path) ? realpathSync(path) : join(realpathSync(dirname(path)), basename(path));
    } catch {
        return null;
    }
}

// The printf escapes a literal payload may use, and what each prints.
const PRINTF_ESCAPES: Record<string, string> = { '\\': '\\', n: '\n', t: '\t', r: '\r', '"': '"' };

/** What printf prints for a format with only `%s` and `%%` directives and one argument per `%s`; null for anything else. */
function literalPrintf([format, ...values]: string[]): string | null {
    let out = '';
    let next = 0;
    for (let i = 0; i < format.length; i++) {
        const ch = format[i];
        if (ch === '%') {
            const directive = format[++i];
            if (directive === '%') out += '%';
            else if (directive === 's' && next < values.length) out += values[next++];
            else return null;
        } else if (ch === '\\') {
            const escaped = PRINTF_ESCAPES[format[++i]];
            if (escaped === undefined) return null;
            out += escaped;
        } else {
            out += ch;
        }
    }
    return next === values.length ? out : null;
}

/**
 * The file a command replaces and the text it writes there, when the line fixes that text: a quoted heredoc fed to
 * `cat`, or a printf with nothing to expand. Null for any other write.
 */
function literalWrite(cmd: ResolvedCommand): { target: string; text: string } | null {
    const target = cmd.stdoutReplaced;
    if (target === undefined || /[$`]/.test(target) || cmd.args.some(a => /[$`]/.test(a))) return null;
    if (cmd.name === 'cat') return !cmd.args.length && cmd.quotedHeredoc !== undefined ? { target, text: cmd.quotedHeredoc } : null;
    if (cmd.name !== 'printf' || !cmd.args.length || cmd.args[0].startsWith('-') || cmd.hasInputRedirect) return null;
    const text = literalPrintf(cmd.args);
    return text === null ? null : { target, text };
}

/** Where each top-level command of the line sits: its statement's &&/|| chain, its place in it, and whether it runs in the background. */
function topLevelCommands(ast: any): Map<number, { chain: number; index: number; operators: string[]; background: boolean }> {
    const out = new Map<number, { chain: number; index: number; operators: string[]; background: boolean }>();
    for (const [chain, statement] of (ast?.type === 'Script' ? ast.commands ?? [] : []).entries()) {
        const node = statement?.type === 'Statement' ? statement.command : statement;
        const background = statement?.background === true;
        const links = node?.type === 'AndOr' ? node.commands ?? [] : [node];
        const operators = node?.type === 'AndOr' ? node.operators ?? [] : [];
        for (const [index, link] of links.entries()) {
            const inner = link?.type === 'Statement' ? link.command : link;
            const command = inner?.type === 'Pipeline' && inner.commands?.length === 1 ? inner.commands[0] : inner;
            if (command?.type === 'Command' && typeof command.pos === 'number') out.set(command.pos, { chain, index, operators, background });
        }
    }
    return out;
}

/** The text a Slack payload shows: its blocks as text when it has them, else its `text` field; null when it can't tell. */
/** Where a Slack message goes, as its payload names it: a channel and, for a reply or an edit, the message it belongs to. */
type SlackDestination = { channel: string; threadTs?: string; ts?: string; broadcast?: boolean } | { notShown: string };

/** The destination a payload's fields name, or why it can't be shown. */
function payloadDestination(fields: Record<string, unknown>): SlackDestination {
    const { channel, thread_ts: threadTs, ts, reply_broadcast: broadcast } = fields;
    if (typeof channel !== 'string') return { notShown: 'the payload names no channel' };
    // The reason is fixed: a rejected value is never repeated on the card, since it may be a secret in the wrong field.
    if (/[$`]/.test(channel)) return { notShown: "the payload's channel is a shell variable, which curl sends as written" };
    if (!/^(?:[CDGUW][A-Z0-9]{8,}|#?[a-z0-9][a-z0-9._-]{0,79})$/.test(channel)) return { notShown: "the payload's channel is not a Slack channel id or name" };
    const stamp = (v: unknown) => v === undefined || (typeof v === 'string' && /^\d+\.\d+$/.test(v));
    if (!stamp(threadTs) || !stamp(ts)) return { notShown: "the payload's thread_ts or ts is not a message timestamp" };
    return { channel, ...(typeof threadTs === 'string' ? { threadTs } : {}), ...(typeof ts === 'string' ? { ts } : {}), ...(broadcast === true ? { broadcast: true } : {}) };
}

/** The destination as the card says it. */
function destinationLine(d: SlackDestination): string {
    if ('notShown' in d) return `Destination not shown: ${d.notShown}.`;
    const kind = /^D/.test(d.channel) ? 'the direct message' : /^[UW]/.test(d.channel) ? 'a direct message to the user'
        : /^G/.test(d.channel) ? 'the private channel or group message' : 'the channel';
    const where = /^[CDGUW][A-Z0-9]{8,}$/.test(d.channel) ? `${kind} ${code(d.channel)}` : `the channel ${code(d.channel.startsWith('#') ? d.channel : `#${d.channel}`)}`;
    return `Destination: ${where}${d.threadTs ? `, in the thread ${code(d.threadTs)}${d.broadcast ? ', also sent to the channel' : ''}` : ''}${d.ts ? `, editing the message ${code(d.ts)}` : ''}.`;
}

/** The destination as sendParts bind it, after the text. */
function destinationParts(d: SlackDestination): string[] {
    if ('notShown' in d) return [];
    return [`channel=${d.channel}`, ...(d.threadTs ? [`thread_ts=${d.threadTs}`] : []), ...(d.ts ? [`ts=${d.ts}`] : []), ...(d.broadcast ? ['reply_broadcast=true'] : [])];
}

function payloadMessage(raw: string): { text: string; notification?: string; exact: boolean; simplified?: boolean; destination: SlackDestination } | null {
    let body: unknown;
    try {
        body = JSON.parse(raw);
    } catch {
        return null;
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
    const fields = body as Record<string, unknown>;
    if (fields.attachments !== undefined) return null;
    if (fields.blocks !== undefined) {
        const text = blocksText(fields.blocks);
        if (text === null) return null;
        // The notification text is shown unless it is exactly the blocks' own characters, with no styling marks added.
        const notification = typeof fields.text === 'string' && fields.text !== blocksText(fields.blocks, false) ? fields.text : undefined;
        const exact = typeof fields.channel === 'string' && Object.keys(fields).every(k => k === 'blocks' || EXACT_SLACK_FIELDS.has(k));
        return { text, exact, simplified: true, destination: payloadDestination(fields), ...(notification !== undefined ? { notification } : {}) };
    }
    if (typeof fields.text !== 'string') return null;
    return { text: fields.text, destination: payloadDestination(fields), exact: typeof fields.channel === 'string' && Object.keys(fields).every(k => EXACT_SLACK_FIELDS.has(k)) };
}

/** Slack blocks as the text a reader sees; null for a block or element this doesn't render. */
function blocksText(blocks: unknown, codeTicks = true): string | null {
    if (!Array.isArray(blocks)) return null;
    type Part = Record<string, unknown>;
    const inline = (elements: unknown): string | null => {
        if (!Array.isArray(elements)) return null;
        let out = '';
        for (const el of elements as Part[]) {
            const s = (k: string) => (typeof el?.[k] === 'string' ? el[k] as string : null);
            // Code styling is written back as the backticks the post was drafted with, so the card shows which text it marks.
            const style = el?.style as Part | undefined;
            const piece = el?.type === 'text' ? (codeTicks && style?.code === true && s('text') !== null ? `\`${s('text')}\`` : s('text'))
                : el?.type === 'link' ? (s('url') === null ? null : s('text') === null ? s('url') : `${s('text')} (${s('url')})`)
                : el?.type === 'user' ? (s('user_id') && `<@${s('user_id')}>`)
                : el?.type === 'channel' ? (s('channel_id') && `<#${s('channel_id')}>`)
                : el?.type === 'usergroup' ? (s('usergroup_id') && `<!subteam^${s('usergroup_id')}>`)
                : el?.type === 'broadcast' ? (s('range') && `<!${s('range')}>`)
                : el?.type === 'emoji' ? (s('name') && `:${s('name')}:`)
                : null;
            if (piece === null) return null;
            out += piece;
        }
        return out;
    };
    const lines: string[] = [];
    for (const block of blocks as Part[]) {
        const text = (block?.text as Part | undefined)?.text;
        if ((block?.type === 'section' || block?.type === 'header') && typeof text === 'string' && block.fields === undefined && block.accessory === undefined) {
            lines.push(text);
            continue;
        }
        if (block?.type !== 'rich_text' || !Array.isArray(block.elements)) return null;
        for (const part of block.elements as Part[]) {
            if (part?.type === 'rich_text_list' && Array.isArray(part.elements)) {
                const indent = '  '.repeat(typeof part.indent === 'number' ? part.indent : 0);
                for (const [n, item] of (part.elements as Part[]).entries()) {
                    const line = inline(item?.elements);
                    if (line === null) return null;
                    const start = typeof part.offset === 'number' ? part.offset : 0;
                    lines.push(`${indent}${part.style === 'ordered' ? `${start + n + 1}.` : '•'} ${line}`);
                }
                continue;
            }
            if (part?.type !== 'rich_text_section' && part?.type !== 'rich_text_preformatted' && part?.type !== 'rich_text_quote') return null;
            const line = inline(part.elements);
            if (line === null) return null;
            lines.push(part.type === 'rich_text_quote' ? line.split('\n').map(l => `> ${l}`).join('\n') : line);
        }
    }
    return lines.join('\n');
}

// What a client reads before its command line: where it is looked up, and the config files it loads by default.
const CLIENT_SETUP_NAMES = /\b(?:PATH|HOME|CURL_HOME|XDG_CONFIG_HOME)=|curlrc/;
const SYSTEM_BIN = /^\/(?:usr\/)?bin\/[^/]+$/;

/** Why curl may not be the program, or may not run with the options, its command line shows; null when it is. */
function curlSetupUnproven(cmd: ResolvedCommand, line: string): string | null {
    const path = cmd.raw.split(/\s+/).map(w => w.replace(/^['"]|['"]$/g, '')).find(w => w.includes('/') && commandName(w) === cmd.name);
    if (path !== undefined && !SYSTEM_BIN.test(path)) return `${code(clip(path, 60))} may be any program`;
    if (CLIENT_SETUP_NAMES.test(line)) return 'the line changes where curl is found or which config file it reads';
    if (cmd.args[0] === '-q' || cmd.args[0] === '--disable') return null;
    const home = process.env.HOME ?? homedir();
    const found = [
        ...(process.env.CURL_HOME ? [join(process.env.CURL_HOME, '.curlrc')] : []),
        join(process.env.XDG_CONFIG_HOME ?? join(home, '.config'), 'curlrc'), join(home, '.curlrc'),
    ].find(mayExist);
    return found ? `curl also reads ${code(found)}, which can add requests` : null;
}

/** True when every cd before `cmd` on the line has to succeed for it to run: in its own &&-chain, ahead of it. */
function cdsRanBefore(cmd: ResolvedCommand): boolean {
    const script = cmd.script;
    if (!script || cmd.pos === undefined) return false;
    const before = script.cds.filter(step => step.pos < cmd.pos!);
    if (!before.length) return true;
    const own = script.links.get(cmd.pos);
    return before.every(step => {
        const link = script.links.get(step.pos);
        return own !== undefined && link !== undefined && step.scopeEnd === undefined && link.chain === own.chain
            && own.operators.slice(link.index, own.index).every(op => op === '&&');
    });
}

/**
 * The text the line writes to the payload before the post, from the writes ahead of it: null when there are none, a
 * reason when one may not write exactly that text to exactly that file before the post reads it.
 */
function writtenPayload(writes: ResolvedCommand[], post: ResolvedCommand, canonical: string): { text: string } | { notShown: string } | null {
    if (!writes.length) return null;
    const top = topLevelCommands(post.script?.ast);
    const own = post.pos === undefined ? undefined : top.get(post.pos);
    let text: string | undefined;
    for (const writer of writes) {
        const write = literalWrite(writer);
        const place = writer.pos === undefined ? undefined : top.get(writer.pos);
        const dirs = commandDirs(writer);
        const target = write && (write.target.startsWith('/') ? write.target : dirs.length === 1 && dirs[0] ? join(dirs[0], write.target) : null);
        if (!write || !target || write.target.split('/').includes('..') || canonicalPath(target) !== canonical) {
            return { notShown: 'another command runs before the post and may change what it sends; post it in a command of its own' };
        }
        // The write has to happen whenever the post does: as a statement of its own, or earlier in the post's &&-chain.
        const runs = own !== undefined && place !== undefined && !place.background && (place.chain === own.chain
            ? own.operators.slice(0, own.index).every(op => op === '&&')
            : place.chain < own.chain && place.operators.length === 0);
        if (!runs) return { notShown: 'the line writes the payload in a step that may not run, or runs beside the post' };
        text = write.text;
    }
    return { text: text! };
}

/**
 * Where each command may run on the line, as the start of each top-level statement that may hold it. A command inside
 * a substitution carries no offset of its own, so every statement its text appears in counts.
 */
function statementPlaces(command: string, commands: ResolvedCommand[]): Map<ResolvedCommand, number[]> {
    const ast = commands[0]?.script?.ast as { type?: string; commands?: Array<{ pos?: number; end?: number }> } | undefined;
    const statements = (ast?.type === 'Script' ? ast.commands ?? [] : [])
        .filter((st): st is { pos: number; end: number } => typeof st?.pos === 'number' && typeof st?.end === 'number');
    const startOf = (offset: number) => statements.find(st => st.pos <= offset && offset < st.end)?.pos;
    const out = new Map<ResolvedCommand, number[]>();
    for (const c of commands) {
        const starts = (c.pos !== undefined ? [c.pos] : offsetsOf(command, c.raw)).map(startOf);
        out.set(c, starts.every((p): p is number => p !== undefined) ? [...new Set(starts)] : []);
    }
    return out;
}

/** What a card can show of a post's message, or why it shows none: only text that binds exactly to what is sent. */
function postMessage(command: string, method: string, opts: { cwd?: string; nanoclaw: boolean }):
    { text: string; notification?: string; exact: boolean; simplified?: boolean; from?: string; written?: boolean; payload?: PayloadBinding; body: string; destination: SlackDestination; alone: boolean } | { notShown: string } {
    const notShown = (reason: string) => ({ notShown: reason });
    if (!EXACT_SLACK_METHODS.has(method)) return notShown(`the guard shows text only for ${[...EXACT_SLACK_METHODS].join(' and ')}`);
    let commands: ResolvedCommand[];
    try {
        parseShell(command);
        commands = extractCommands(command);
    } catch {
        return notShown("the guard can't read the line as bash will");
    }
    const strip = (t: string) => t.replace(/['"\\]/g, '');
    // An HTTP client calls only the URLs it takes as URLs; a Slack URL in its data is text.
    const called = (c: ResolvedCommand) => strip(HTTP_CLIENTS.has(c.name) ? clientUrlSlots(c.name, c.args).map(k => c.args[k]).join(' ') : c.raw);
    const methodsNamed = (c: ResolvedCommand) => [...called(c).matchAll(SLACK_API_BASE)]
        .map(m => SLACK_METHOD_AFTER.exec(called(c).slice(m.index! + m[0].length))?.[1]);
    const naming = commands.filter(c => methodsNamed(c).length > 0);
    const [cmd] = naming;
    if (!cmd || cmd.name !== 'curl') return notShown('the guard reads text only from a curl call');
    const own = methodsNamed(cmd);
    if (own.length !== 1 || own[0] !== method) return notShown('a Slack call runs before the post, or beside it in the same curl');
    // Reading the thread back after the post can't change what it sent; any other Slack call on the line can be a post.
    if (naming.slice(1).some(c => methodsNamed(c).some(m => m === undefined || !SLACK_READ_METHOD.test(m)))) {
        return notShown('the line makes more than one Slack call');
    }
    const places = statementPlaces(command, commands);
    const postPlaces = places.get(cmd) ?? [];
    if (postPlaces.length !== 1) return notShown("the guard can't place the post on the line");
    const [at] = postPlaces;
    // A command in the post's own statement but inside a substitution may run before it, so it counts as ahead.
    const ahead = commands.filter(c => c !== cmd && c.name !== 'cd' && (!places.get(c)?.length || places.get(c)!.some(p => p < at
        || (p === at && (c.pos === undefined || cmd.pos === undefined || c.pos < cmd.pos)))));
    if (ahead.some(c => literalWrite(c) === null)) {
        return notShown('another command runs before the post and may change what it sends; post it in a command of its own');
    }
    if (commands[0]?.script && opts.cwd !== undefined) commands[0].script.cwd = opts.cwd;
    // The post is all the line runs: no other command, not even a cd.
    const onlyThePost = commands.length === 1;
    if (cmd.args.some(a => a === '--next' || a === '-:')) return notShown('the call makes more than one request');
    if (cmd.args.some(a => /[$`]/.test(a))) return notShown('a word on the call is only known when it runs');
    const setup = curlSetupUnproven(cmd, command);
    if (setup) return notShown(setup);
    const parsed = exactCurlOptions(cmd.args);
    if (!parsed) return notShown('the call uses a curl option the guard does not read');
    const alone = onlyThePost && !parsed.options.some(o => o.flag === '--output');
    if (parsed.urls.length !== 1 || !/^https:\/\/(?:[a-z0-9-]+\.)?slack\.com\/api\/[A-Za-z.]+$/.test(parsed.urls[0])) return notShown('the call does not name one plain Slack API URL');
    if (parsed.options.some(o => (o.flag === '--request' && o.value !== 'POST') || (o.flag === '--header' && /^\s*host\s*:/i.test(o.value ?? '')))) {
        return notShown('the call changes its request method or host');
    }
    const bodies = parsed.options.filter(o => BODY_FLAGS.has(o.flag));
    if (bodies.length !== 1) return notShown('the call sends no body, or more than one');
    const [body] = bodies;
    if (!body.value!.startsWith('@') || body.flag === '--data-raw') {
        if (ahead.length) return notShown('another command runs before the post and may change what it sends; post it in a command of its own');
        const written = [...cmd.raw.matchAll(/'([^']*)'/g)].map(m => m[1]);
        const message = written.includes(body.value!) ? payloadMessage(body.value!) : null;
        return message ? { ...message, body: body.value!, alone } : notShown('the body is not one single-quoted Slack message the guard can read');
    }
    const named = body.value!.slice(1);
    if (named === '-' || !named) return notShown('the body is read from stdin');
    if (named.split('/').includes('..')) return notShown(`the payload path ${code(named)} climbs with ${code('..')}, which curl resolves through links the guard doesn't follow`);
    const base = named.split('/').pop()!;
    if (command.split(base).length - 1 > 1 + ahead.length) return notShown(`the line also names ${code(base)}, so it may write it first; post it in a command of its own`);
    if (!named.startsWith('/') && !cdsRanBefore(cmd)) return notShown('which directory the file is read from depends on a cd that may not run');
    const dirs = commandDirs(cmd);
    const dir = dirs.length === 1 ? dirs[0] : undefined;
    const path = named.startsWith('/') ? named : dir ? join(dir, named) : null;
    if (path === null) return notShown("the guard can't tell which directory the file is read from");
    if (!opts.nanoclaw) return notShown('outside NanoClaw the file is not checked again after approval');
    const canonical = canonicalPath(path);
    if (canonical === null) return notShown(`the directory ${code(named)} is read from doesn't exist`);
    const written = writtenPayload(ahead, cmd, canonical);
    if (written && 'notShown' in written) return written;
    if (written) {
        // An earlier version of the file is what the post sends if the write fails.
        if (mayExistAsLink(path) && readBodyFile(path, dir, PAYLOAD_EXTENSIONS) !== written.text) {
            return notShown(`${code(named)} already holds other text, which the post would send if the write failed; write the message to a new file`);
        }
        const message = payloadMessage(written.text);
        if (message === null) return notShown(`the text the line writes to ${code(named)} has blocks or attachments the guard can't show, or isn't JSON`);
        return { ...message, alone, body: written.text, from: named, written: true, payload: { path, real: canonical, sha256: createHash('sha256').update(written.text).digest('hex'), written: true } };
    }
    const raw = readBodyFile(path, dir, PAYLOAD_EXTENSIONS);
    if (raw === null) return notShown(`${code(named)} is missing, not a .json or .txt file, or outside the working directories`);
    const message = payloadMessage(raw);
    if (message === null) return notShown(`${code(named)} holds blocks or attachments the guard can't show as text`);
    return { ...message, alone, body: raw, from: named, payload: { path, real: realpathSync(path), sha256: createHash('sha256').update(raw).digest('hex') } };
}

/**
 * True when a post as `agent` posts as someone other than the person who approves its card: the send scope maps the
 * agent to a person and the approver to another. At a terminal the approver is the operator, and an operator the scope
 * doesn't name counts as another. In NanoClaw it is the workgroup's person; a workgroup the scope maps to nobody leaves
 * the card to the group's sender, whom the host routes it to. An agent the scope maps to nobody is the approver's own.
 */
function postsAsAnotherPerson(agent: string, nanoclaw: boolean, workgroupId: string | undefined): boolean {
    const scope = currentSendScope();
    if (scope === null || scope === 'unreadable') return false;
    const person = scope.slack.people[agent];
    const approver = nanoclaw ? (workgroupId === undefined ? undefined : scope.slack.workgroupPeople[workgroupId]) : scope.slack.operator;
    if (nanoclaw && approver === undefined) return false;
    return person !== undefined && person !== approver;
}

/** True when the line is one command and nothing else, so what a send delivers can be all it does. */
export function soleCommand(command: string): boolean {
    try {
        const commands = extractCommands(command);
        return commands.length === 1 && commands[0].raw.trim() === command.trim();
    } catch {
        return false;
    }
}

export interface SlackGateVerdict {
    action: 'allow' | 'gate';
    label?: string;
    summary?: string;
    /** Set when the post must not be offered for approval at all: the adapter refuses with this text. */
    deny?: string;
    /** The exact text the post delivers, when the command is that one post stated literally. */
    sendParts?: string[];
    /** In NanoClaw, the summary shows the whole post, so the card needs nothing else. */
    pureSend?: boolean;
    /** Set instead of `pureSend` when `summary` cut the text: the whole post, for a card with room for it. */
    fullSummary?: string;
    /** With `fullSummary`: the whole post as plain text, for a host to post beside a card with no room for it. */
    wholeEmail?: string;
    /** Set when `sendParts` is text rendered from Slack blocks, whose formatting the rendering drops. */
    textFlattened?: boolean;
    /**
     * With `wholeEmail` and neither `pureSend` nor `fullSummary`: the text holds what would end the card's code block, so
     * the summary shows all but the text, and the host posts the text in a file beside the card.
     */
    textInFile?: boolean;
    /** The payload file the card shows: once approved, the post goes ahead only if the file still holds that version. */
    payload?: PayloadBinding;
    /** In NanoClaw, the post's text, channel and notification as the payload holds them, for a card that describes it. */
    postFields?: PostFields;
}

/**
 * Whether a command writes to Slack in a listed person's name, and the card that asks them. `nanoclaw`: the approval is
 * NanoClaw's, which checks a payload file again after approval; a native ask can't, so it shows no file's text.
 */
export function evaluateSlackPost(
    command: string,
    workgroupId: string | undefined = process.env.NANOCLAW_WORKGROUP_ID,
    opts: { cwd?: string; nanoclaw?: boolean } = {},
): SlackGateVerdict {
    const posts = command ? gatedSlackPosts(command, workgroupId) : [];
    if (!posts.length) return { action: 'allow' };
    const nanoclaw = opts.nanoclaw ?? IS_NANOCLAW;
    const [first] = posts;
    const method = posts.find(p => p.method !== 'unknown')?.method;
    const label = method ? `Slack post in your name (${method})` : 'Slack call in your name';
    if (carriesCredential(command, opts.cwd ?? currentWorkingDir())) return { action: 'gate', label, deny: LITERAL_CREDENTIAL_REASON };
    // Every write is judged on its own identity, and the strictest outcome stands.
    const agents = [...new Set(posts.map(p => p.onecliAgent).filter((a): a is string => a !== null))];
    const who = (agent: string) => agent.startsWith('$') ? `the OneCLI identity in ${code(agent)}, which the line doesn't fix` : `the OneCLI identity ${code(agent)}`;
    // Only an identity the line fixes can be someone else's for certain; an unresolved one, or one of several a script
    // names, is shown on the card for its approver to judge.
    const other = posts.find(p => p.onecliAgent !== null && p.literal && postsAsAnotherPerson(p.onecliAgent, nanoclaw, workgroupId))?.onecliAgent;
    if (other) {
        const approver = nanoclaw ? "this group's sender" : "this terminal's operator";
        return {
            action: 'gate', label,
            deny: `Slack post refused: it posts as ${who(other)}, which the send scope maps to someone other than ${approver}, who would approve it. Post it from a session of that person's group.`,
        };
    }
    const token = posts.some(p => p.userToken) ? ', with a Slack user token the line sends' : '';
    const as = (agents.length ? ` as you, through ${agents.map(who).join(' and ')}` : ' as you') + token;
    const line = command.replace(RESPONSE_READER, '');
    const message = posts.length > 1 ? { notShown: 'the line makes more than one Slack call' }
        : method ? postMessage(line, method, { cwd: opts.cwd, nanoclaw }) : { notShown: 'the shell fills in the method' };
    // The text the card would show, and the payload it comes from, are prose: no shell option or SQL is read in them.
    if (!('notShown' in message) && [message.text, message.notification, message.body].some(t => t !== undefined && proseHoldsCredential(t))) {
        return { action: 'gate', label, deny: LITERAL_CREDENTIAL_REASON };
    }
    // A webhook has no method to read and its URL is a credential, so a line that names one still asks.
    if (posts.some(p => p.method === 'unknown') && !namesSlackWebhook(command)) {
        return {
            action: 'gate', label,
            deny: "Refused: the guard can't read whether this calls the Slack API, or which method. If it does, write the method in the URL, as in https://slack.com/api/conversations.history, and its parameters in the line, one call per command; if not, write its URL out. Either way: no -K/--config file, curl flags written out, variables only inside quoted data, search text with -G --data-urlencode. Never write a secret or a proxy password into the line: the gateway adds the Authorization header. If the URL is a webhook or anything else secret, or the line already does all this, stop and ask.",
        };
    }
    const unshown = 'notShown' in message ? message.notShown
        : !message.exact ? `the message names no channel, or carries a field the card does not show (it shows ${[...EXACT_SLACK_FIELDS].join(', ')} and blocks)`
        : 'notShown' in message.destination ? `the destination is not shown: ${message.destination.notShown}`
        : [message.text, message.notification ?? ''].some(t => t.includes('‹')) && [message.text, message.notification ?? ''].some(t => defuse(t) !== t)
            ? 'the message holds a ‹ beside a mention or link, which the card shows as ‹ too'
        : !plainSimpleCommand(line) ? 'the line is more than one plainly written curl call (a second command, a loop, a redirect, a variable or a joined quote)'
        : !message.alone ? 'the line does more than the post: no cd and no --output'
        : null;
    let summary: string;
    let whole: { summary: string; text: string } | null = null;
    // Text that would end the card's code block early goes in a file beside the card, whole and unchanged.
    let inFile = false;
    let factsPayload: PayloadBinding | undefined;
    if ('notShown' in message && nanoclaw) {
        const facts = slackCallFacts(line, method, opts.cwd);
        factsPayload = facts.payload;
        const posting = method !== undefined && /^chat\.(?:postMessage|update|postEphemeral|scheduleMessage)$/.test(method);
        summary = [
            `The agent wants to ${posting ? 'post to' : 'call'} Slack${as} (${first.why}). ⚠️ Message text not shown: ${message.notShown}.`,
            '',
            'What the command states, which this card cannot confirm is what Slack receives:',
            ...facts.lines,
        ].join('\n');
    } else if ('notShown' in message) {
        summary = `The agent wants to post to Slack${as} (${first.why}). Message text not shown: ${message.notShown}. Destination not shown, for the same reason. Check the full command before approving.`;
    } else {
        const angled = [message.text, message.notification ?? ''].some(t => defuse(t) !== t);
        const cut = message.text.length > SLACK_TEXT_MAX_CHARS || (message.notification?.length ?? 0) > SLACK_NOTIFICATION_MAX_CHARS;
        inFile = nanoclaw && unshown === null && [message.text, message.notification ?? ''].some(t => BREAKS_CODE_BLOCK.test(t));
        const lines = (shown: string, cutNote: string[], notification = (message.notification ?? '').slice(0, SLACK_NOTIFICATION_MAX_CHARS)) => inFile ? [
            `The agent wants to post to Slack${as}${message.from ? message.written ? ` (the line writes it to ${code(message.from)} before posting)` : ` (read from ${code(message.from)}; the post goes ahead only if the file still holds this)` : ''}:`,
            '',
            destinationLine(message.destination),
            '',
            `${message.simplified ? 'Message text (formatting simplified)' : 'Message text'}${message.notification !== undefined ? ' and notification text' : ''}: in the file beside this card, exactly as ${message.notification !== undefined ? 'they' : 'it'} will post. The text holds three backticks or tildes in a row, or an {{emoji:…}} placeholder, which would end this card's code block early.`,
        ].join('\n') : [
            `The agent wants to post this to Slack${as}${message.from ? message.written ? ` (the line writes it to ${code(message.from)} before posting)` : ` (read from ${code(message.from)}; the post goes ahead only if the file still holds this)` : ''}:`,
            '',
            destinationLine(message.destination),
            '',
            ...(message.simplified ? ['Message text (formatting simplified):'] : []),
            messageBlock(shown),
            ...cutNote,
            ...(message.notification !== undefined ? ['', 'Notification text (shown in alerts and search):', messageBlock(notification)] : []),
            ...(message.notification !== undefined && notification.length < message.notification.length
                ? [`Notification text cut: the first ${notification.length} of ${message.notification.length} characters are shown.`] : []),
            ...(angled ? ['', ANGLE_NOTE] : []),
        ].join('\n');
        const textCut = message.text.length > SLACK_TEXT_MAX_CHARS;
        summary = cut
            ? lines(textCut ? message.text.slice(0, SLACK_TEXT_MAX_CHARS) : message.text, textCut ? ['', `Text truncated: the first ${SLACK_TEXT_MAX_CHARS} of ${message.text.length} characters are shown.`] : [])
            : lines(message.text, []);
        if (cut) {
            whole = {
                summary: lines(message.text, [], message.notification),
                text: [destinationLine(message.destination), '', message.text,
                    ...(message.notification !== undefined ? ['', 'Notification text (shown in alerts and search):', message.notification] : [])].join('\n'),
            };
        }
    }
    const postFields: PostFields | undefined = nanoclaw && !('notShown' in message) ? {
        text: message.text,
        ...(!('notShown' in message.destination) ? { channel: message.destination.channel } : {}),
        ...(message.notification !== undefined ? { notification: message.notification } : {}),
    } : undefined;
    // A NanoClaw card never shows the command: a post the card cannot show whole still gets its card, which says so.
    if (nanoclaw && unshown !== null) {
        const shownText = !('notShown' in message) && message.exact && soleCommand(command);
        const caveat = `⚠️ This card may not show everything the call does: ${unshown}.\n\n`;
        return {
            action: 'gate',
            label,
            summary: 'notShown' in message ? summary : `${caveat}${summary}`,
            ...(shownText ? { sendParts: [message.text, ...destinationParts(message.destination)] } : {}),
            ...(shownText && message.simplified ? { textFlattened: true } : {}),
            ...(whole ? { fullSummary: `${caveat}${whole.summary}`, wholeEmail: whole.text } : {}),
            ...(!('notShown' in message) && message.payload ? { payload: message.payload } : factsPayload ? { payload: factsPayload } : {}),
            ...(postFields ? { postFields } : {}),
        };
    }
    const exact = unshown === null;
    if (exact && inFile) {
        const m = message as { text: string; notification?: string; destination: SlackDestination; payload?: PayloadBinding };
        return {
            action: 'gate',
            label,
            summary,
            sendParts: [m.text, ...destinationParts(m.destination)],
            ...((message as { simplified?: boolean }).simplified ? { textFlattened: true } : {}),
            textInFile: true,
            ...(postFields ? { postFields } : {}),
            wholeEmail: [destinationLine(m.destination), '', m.text,
                ...(m.notification !== undefined ? ['', 'Notification text (shown in alerts and search):', m.notification] : [])].join('\n'),
            ...(m.payload ? { payload: m.payload } : {}),
        };
    }
    return {
        action: 'gate',
        label,
        summary,
        ...(exact ? { sendParts: [(message as { text: string }).text, ...destinationParts((message as { destination: SlackDestination }).destination)] } : {}),
        ...(exact && (message as { simplified?: boolean }).simplified ? { textFlattened: true } : {}),
        ...(exact && nanoclaw ? whole ? { fullSummary: whole.summary, wholeEmail: whole.text } : { pureSend: true } : {}),
        ...(postFields ? { postFields } : {}),
        ...(!('notShown' in message) && message.payload ? { payload: message.payload } : {}),
    };
}

/** A Slack call's parameters as the command states them: its URL query, its form fields and its one JSON or form body. */
function slackCallFields(command: string, method: string | undefined, cwd?: string):
    { fields: Map<string, string>; payload?: PayloadBinding; from?: string; readWhenSent?: string } {
    const fields = new Map<string, string>();
    const out: { fields: Map<string, string>; payload?: PayloadBinding; from?: string; readWhenSent?: string } = { fields };
    let commands: ResolvedCommand[];
    try {
        commands = extractCommands(command);
    } catch {
        return out;
    }
    if (commands[0]?.script && cwd !== undefined) commands[0].script.cwd = cwd;
    // Only the call the card is about: a read on the same line names its own channel.
    const named = commands.filter(c => c.name === 'curl' && method !== undefined && c.args.some(a => a.includes(`slack.com/api/${method}`)));
    if (named.length !== 1) return out;
    const [cmd] = named;
    const parsed = parseOptions(cmd.args, CURL_OPTIONS);
    const put = (k: string, v: unknown) => {
        if (fields.has(k)) return;
        if (typeof v === 'string' || typeof v === 'number') fields.set(k, String(v));
        else if (Array.isArray(v)) fields.set(k, v.map(x => (x && typeof x === 'object' ? (x as Record<string, unknown>).title ?? (x as Record<string, unknown>).id : x)).filter(x => typeof x === 'string').join(', '));
    };
    const putForm = (text: string) => {
        for (const pair of text.split('&')) {
            const eq = pair.indexOf('=');
            if (eq <= 0) continue;
            try {
                put(decodeURIComponent(pair.slice(0, eq).replace(/\+/g, ' ')), decodeURIComponent(pair.slice(eq + 1).replace(/\+/g, ' ')));
            } catch {
                put(pair.slice(0, eq), pair.slice(eq + 1));
            }
        }
    };
    const putBody = (text: string) => {
        const trimmed = text.trim();
        if (trimmed.startsWith('{')) {
            try {
                const json = JSON.parse(trimmed);
                if (json && typeof json === 'object' && !Array.isArray(json)) for (const [k, v] of Object.entries(json)) put(k, v);
            } catch {
                // Not JSON the card can read: nothing from it is shown.
            }
        } else {
            putForm(trimmed);
        }
    };
    const dirs = commandDirs(cmd);
    for (const [name, value] of parsed.options) {
        if (value === undefined) continue;
        if (name === 'form' || name === 'form-string') {
            const eq = value.indexOf('=');
            if (eq > 0 && name === 'form' && value[eq + 1] === '@') {
                const [path, ...params] = value.slice(eq + 2).split(';');
                const sentAs = params.map(p => /^\s*filename="?([^"]*)"?\s*$/.exec(p)?.[1]).find(n => n !== undefined);
                put(value.slice(0, eq), sentAs !== undefined ? `${sentAs} (read from ${path})` : path);
            } else if (eq > 0) {
                put(value.slice(0, eq), value.slice(eq + 1));
            }
        } else if (['data', 'data-raw', 'data-binary', 'data-ascii', 'data-urlencode', 'json'].includes(name)) {
            if (value.startsWith('@') && name !== 'data-raw') {
                const file = value.slice(1);
                const path = file.startsWith('/') ? file : dirs.length === 1 && dirs[0] ? join(dirs[0], file) : null;
                // Another command on the line, or the file named again, may change it before curl reads it; a file read binds its bytes.
                const base = file.split('/').pop() ?? file;
                const raw = path === null || file.split('/').includes('..') || out.from !== undefined || commands.length > 1 || command.split(base).length - 1 > 1
                    ? null : readBodyFile(path, cwd, PAYLOAD_EXTENSIONS);
                if (raw === null) {
                    out.readWhenSent ??= file;
                } else {
                    putBody(raw);
                    out.from = file;
                    out.payload = { path: path!, real: realpathSync(path!), sha256: createHash('sha256').update(raw).digest('hex') };
                }
            } else if (name === 'data-urlencode') {
                const eq = value.indexOf('=');
                if (eq > 0) put(value.slice(0, eq), value.slice(eq + 1));
            } else {
                putBody(value);
            }
        }
    }
    for (const url of [...parsed.operands, ...parsed.options.filter(([n]) => n === 'url').map(([, v]) => v ?? '')]) {
        const q = url.indexOf('?');
        if (/slack\.com\/api\//.test(url) && q >= 0) putForm(url.slice(q + 1));
    }
    return out;
}

// A Slack webhook's URL is itself the credential that posts to it.
const SLACK_WEBHOOK_URL = /hooks\.slack\.com\/(?:services|workflows|triggers)\//i;
// A webhook's host, or a name for one: the word "hook" alone is as often a log line, a file or a person.
const SLACK_WEBHOOK_NAMED = /hooks\.slack\.com|(?:slack|web)[-_]?hook|hook[-_]?url|\$\{?\w*hook/i;
const namesSlackWebhook = (command: string) => SLACK_WEBHOOK_NAMED.test(command.replace(/\\\n|["'\\]/g, ''));

// What a card shows of each kind of call it cannot show whole, by the parameter Slack reads it from.
const SLACK_CALL_FIELDS: Array<[RegExp, Array<[string, string[]]>]> = [
    [/^reactions\./, [['Emoji', ['name']], ['On the message', ['timestamp', 'ts']]]],
    [/^chat\.delete/, [['Message', ['ts']]]],
    [/^files\./, [['File', ['file', 'filename']], ['Title', ['title', 'files']], ['Comment', ['initial_comment']], ['Thread', ['thread_ts']]]],
    [/^chat\./, [['Text', ['text']], ['Thread', ['thread_ts']], ['Message', ['ts']]]],
];

/**
 * What a card can say of a Slack call it cannot show whole: the method, the channel, and what that kind of call names
 * (a reaction's emoji and message, a delete's message, an upload's file and comment), as the command states them.
 */
function slackCallFacts(command: string, method: string | undefined, cwd?: string): { lines: string[]; payload?: PayloadBinding } {
    const { fields, payload, from, readWhenSent } = slackCallFields(command, method, cwd);
    const shown = (v: string) => /[$`]/.test(v) ? 'set when the command runs'
        : proseHoldsCredential(v) || SLACK_WEBHOOK_URL.test(v) ? 'not shown: it looks like a credential'
        : code(inline(clip(v, 300)));
    const webhook = !method && namesSlackWebhook(command);
    const lines = [`Method: ${method ? code(method) : webhook ? 'a Slack webhook (its URL is a credential, so it is not shown)' : 'not readable from the command'}`];
    const channel = ['channel', 'channel_id', 'channels'].map(k => fields.get(k)).find(v => v !== undefined);
    lines.push(`Channel: ${channel !== undefined ? shown(channel) : webhook ? 'the one the webhook posts to, which the command does not name' : 'not stated in the command'}`);
    const kind = method ? SLACK_CALL_FIELDS.find(([re]) => re.test(method))?.[1] ?? [] : [];
    for (const [title, keys] of kind) {
        const value = keys.map(k => fields.get(k)).find(v => v !== undefined);
        if (value !== undefined) lines.push(`${title}: ${shown(value)}`);
    }
    if (from !== undefined) lines.push(`Read from ${code(from)}; the call goes ahead only if the file still holds this.`);
    if (readWhenSent !== undefined) lines.push(`More of the call is read from ${code(readWhenSent)} when it is sent, which this card does not show.`);
    return { lines, ...(payload ? { payload } : {}) };
}

// Reading the response is the one step a post may share its line with: a pipe into head, tail or jq, none of which
// writes a file or runs a program.
const JQ_OUTPUT_OPTION = String.raw`(?:-[rcejMSaC]+|--(?:raw-output|compact-output|exit-status|join-output|monochrome-output|color-output|sort-keys|ascii-output))`;
const RESPONSE_READER = new RegExp(String.raw`\s*(?:2>&1\s*)?\|\s*(?:(?:head|tail)(?:\s+(?:-n\s*\d+|-\d+))?|jq(?:\s+${JQ_OUTPUT_OPTION})*(?:\s+(?:'[^']*'|"[^"$\`\\!]*"|\.[\w.]*))?(?:\s+${JQ_OUTPUT_OPTION})*)\s*$`);
const SLACK_NOTIFICATION_MAX_CHARS = 300;
// Mentions and links in the post would ping or link in the approval chat, so the card shows their `<` as `‹`.
const ANGLE_NOTE = 'Each ‹ above is a < in the post (a mention or link), shown so this card pings and links no one.';

/**
 * True when the line is one simple command written plainly: words of safe characters, single-quoted text, or
 * double-quoted text with no expansion, each its own word, and none of the shell's operators, redirects or groups.
 */
function plainSimpleCommand(line: string): boolean {
    const s = line.trim();
    let i = 0;
    while (i < s.length) {
        if (s[i] === ' ' || s[i] === '\t') {
            i++;
            continue;
        }
        if (s[i] === "'" || s[i] === '"') {
            const close = s.indexOf(s[i], i + 1);
            if (close < 0 || (s[i] === '"' && /[$`\\!]/.test(s.slice(i + 1, close)))) return false;
            i = close + 1;
        } else {
            const run = /^[\w@%+=:,./-]+/.exec(s.slice(i));
            if (!run) return false;
            i += run[0].length;
        }
        if (i < s.length && s[i] !== ' ' && s[i] !== '\t') return false;
    }
    return s.length > 0;
}

// The one Slack spelling whose text the guard offers: `curl` to a literal posting URL, options that add no request or
// body, and one body: a single-quoted JSON message or a payload file.
const EXACT_SLACK_METHODS = new Set(['chat.postMessage', 'chat.update']);
const EXACT_SLACK_FIELDS = new Set(['channel', 'text', 'thread_ts', 'ts', 'reply_broadcast', 'unfurl_links', 'unfurl_media', 'mrkdwn']);
const BODY_FLAGS = new Set(['--data', '--data-raw', '--data-binary', '--data-ascii', '--json']);
// The options it may use, by their names in curl's option table.
const EXACT_CURL_OPTIONS = new Set(['silent', 'show-error', 'fail', 'fail-with-body', 'disable', 'location', 'compressed', 'verbose',
    'include', 'show-headers', 'no-progress-meter', 'header', 'request', 'data', 'data-raw', 'data-binary', 'data-ascii', 'json', 'output',
    'max-time', 'connect-timeout', 'retry', 'write-out', 'url']);

type CurlOption = { flag: string; value: string | undefined };

/**
 * A curl command line read with curl's own option table, each option under its long name with `--`, and its URLs:
 * operands and `--url` values. Null when it uses an option outside EXACT_CURL_OPTIONS or one the table doesn't name,
 * an `--expand-` form, whose value curl fills in, or an option left without the value it takes.
 */
function exactCurlOptions(args: string[]): { options: CurlOption[]; urls: string[] } | null {
    const parsed = parseOptions(args, CURL_OPTIONS);
    if (parsed.unknown.length || parsed.optionNames.some(n => n.startsWith('--expand-'))) return null;
    if (parsed.options.some(([name, value]) => !EXACT_CURL_OPTIONS.has(name) || (CURL_OPTIONS.long[name] === true && value === undefined))) return null;
    return {
        options: parsed.options.filter(([name]) => name !== 'url').map(([name, value]) => ({ flag: `--${name}`, value })),
        urls: [...parsed.operands, ...parsed.options.filter(([name]) => name === 'url').map(([, value]) => value!)],
    };
}

// ── OneCLI never prints a credential into tool output ────────────────────────
// onecli prints OneCLI agent access tokens and the account API key in ordinary output: `agents list` and
// `agents get-default` unless --fields leaves accessToken out, `agents create`, `agents regenerate-token`,
// `auth api-key` and `auth regenerate-api-key` always; --dry-run prints only the request. `onecli run` puts the token
// in the child's proxy variables. A subcommand a later onecli adds is unknown, so it counts as printing one. onecli
// prints every field for an empty --fields and honours only the last one given.
const ONECLI_FREE: Record<string, Set<string>> = {
    agents: new Set(['delete', 'rename', 'secrets', 'set-secrets', 'set-secret-mode']),
    secrets: new Set(['list', 'create', 'update', 'delete']),
    apps: new Set(['list', 'get', 'configure', 'remove', 'disconnect']),
    rules: new Set(['list', 'create', 'update', 'delete']),
    auth: new Set(['login', 'logout', 'status']),
    config: new Set(['get', 'set']),
};
const ONECLI_FREE_ALONE = new Set(['help', 'version', 'migrate']);
const ONECLI_FILTERED = new Set(['list', 'get-default']);
const ONECLI_SAFE_FIELDS = new Set(['id', 'identifier', 'name', 'isDefault', 'createdAt', 'secretMode']);
const ONECLI_FIELD_OPTIONS = ['--fields', '--quiet'];
const ONECLI_SAFE_LISTING = 'onecli agents list --fields id,identifier,name';
const ONECLI_RUN_RE = /(?:^|[\s/])onecli\s+run\s/;
const ONECLI_DRY_RUNS = new Set(['create', 'regenerate-token', 'regenerate-api-key']);
const PROC_PATH_RE = /^\/proc(?:\/|$)/;
// /dev/fd, /dev/stdin and the like link into /proc/self, so a `..` after them climbs into a process's directory.
const DEV_PROC_LINK_RE = /^\/dev\/(?:fd|stdin|stdout|stderr)(?:\/|$)[^]*\.\./;

/** Whether a word, or the path after an option's `=`, reads under /proc. */
function readsProc(word: string): boolean {
    const path = word.slice(word.startsWith('/') ? 0 : word.indexOf('=') + 1);
    if (!path.startsWith('/')) return false;
    return PROC_PATH_RE.test(pathNormalize(path)) || DEV_PROC_LINK_RE.test(path.replace(/\/+/g, '/'));
}

/** Whether the last --dry-run among these words turns it on; a later `--dry-run=false` turns it back off. */
function onecliDryRun(words: string[]): boolean {
    let on = false;
    for (const w of words) {
        if (w === '--dry-run') on = true;
        else if (w.startsWith('--dry-run=')) on = /^(?:true|1)$/i.test(w.slice('--dry-run='.length));
    }
    return on;
}
const ONECLI_ENV_VIEWERS = new Set(['env', 'printenv']);
const ONECLI_SCRIPT_DEPTH_MAX = 4;

function onecliSafeFields(args: string[]): boolean {
    const values: string[] = [];
    for (let i = 0; i < args.length; i++) {
        for (const option of ONECLI_FIELD_OPTIONS) {
            if (args[i] === option) values.push(args[++i] ?? '');
            else if (args[i].startsWith(`${option}=`)) values.push(args[i].slice(option.length + 1));
        }
    }
    return values.length > 0 && values.every(v => {
        const fields = v.split(',').map(f => f.trim()).filter(Boolean);
        return fields.length > 0 && fields.every(f => ONECLI_SAFE_FIELDS.has(f));
    });
}

/** Why a command `onecli run` starts is refused because it prints the proxy variables holding the token, or null. */
function onecliRunChildReason(cmd: ResolvedCommand): string | null {
    const prints = ONECLI_ENV_VIEWERS.has(cmd.name) || [...cmd.args, ...(cmd.stdinFiles ?? [])].some(readsProc);
    if (!prints) return null;
    return `Refused: \`onecli run\` puts the agent's OneCLI access token in the child's proxy variables, and \`${cmd.name}\` `
        + `would print them (/proc holds every process's environment). Run \`onecli run --agent <id> --dry-run -- true\` to see which variables it injects, without their values.`;
}

/** Why a onecli command, or a command `onecli run` starts, is refused because its output can hold a credential, or null. */
function onecliTokenReason(cmd: ResolvedCommand): string | null {
    if (cmd.name !== 'onecli') return ONECLI_RUN_RE.test(cmd.raw) ? onecliRunChildReason(cmd) : null;
    if (cmd.args.includes('--help') || cmd.args.includes('-h')) return null;
    const words = cmd.args.filter(a => !a.startsWith('-'));
    const [group, sub] = words;
    if (group === undefined || group === 'run' || ONECLI_FREE_ALONE.has(group)) return null;
    if (sub !== undefined && ONECLI_FREE[group]?.has(sub)) return null;
    if (group === 'agents' && sub !== undefined && ONECLI_FILTERED.has(sub) && onecliSafeFields(cmd.args)) return null;
    if (sub !== undefined && ONECLI_DRY_RUNS.has(sub) && onecliDryRun(cmd.args)) return null;
    if (cmd.stdoutLast === '/dev/null') return null;
    const what = `onecli ${[group, sub].filter(Boolean).join(' ')}`;
    const fix = group === 'agents' && sub === 'get-default' ? 'onecli agents get-default --fields id,identifier,name'
        : group === 'agents' && sub === 'create' ? `onecli agents create --name <name> --identifier <id> > /dev/null && ${ONECLI_SAFE_LISTING}`
        : group === 'agents' && sub === 'regenerate-token' ? 'onecli agents regenerate-token --id <id> > /dev/null'
        : group === 'auth' ? 'onecli auth status'
        : group === 'agents' && sub !== undefined && ONECLI_FILTERED.has(sub) ? ONECLI_SAFE_LISTING
        : `${what} > /dev/null && ${ONECLI_SAFE_LISTING}`;
    return `Refused: \`${what}\` can print a OneCLI access token or API key into this session. Run \`${fix}\` instead`
        + ` (the only agent fields shown are ${[...ONECLI_SAFE_FIELDS].join(', ')}).`;
}

/** The same refusal for a onecli command inside a script the line has a shell run (piped in, or written then run). */
function onecliTokenInScripts(commands: ResolvedCommand[], line: string, depth = 0, underRun = false): string | null {
    if (!underRun && !/onecli/.test(line.replace(/['"\\]/g, ''))) return null;
    for (const cmd of commands) {
        const runs = underRun || (cmd.name !== 'onecli' && ONECLI_RUN_RE.test(cmd.raw));
        const check = (step: ResolvedCommand) => onecliTokenReason(step) ?? (runs ? onecliRunChildReason(step) : null);
        const scripts = scriptsRun(cmd);
        if (scripts === null || (scripts.length && depth >= ONECLI_SCRIPT_DEPTH_MAX)) {
            if (/\bonecli\b/.test(line)) {
                return `Refused: this line has a shell run a script the guard can't read, and it names onecli. Run the onecli command directly, e.g. \`${ONECLI_SAFE_LISTING}\`.`;
            }
            continue;
        }
        for (const { text, steps } of scripts) {
            const inner = steps ?? extractCommands(text);
            for (const step of inner) {
                const reason = check(step)
                    ?? execRuns(step).map(r => (r.inner ? check(r.inner) : null)).find(Boolean)
                    ?? null;
                if (reason) return reason;
            }
            const nested = onecliTokenInScripts(inner, text, depth + 1, runs);
            if (nested) return nested;
        }
    }
    return null;
}
