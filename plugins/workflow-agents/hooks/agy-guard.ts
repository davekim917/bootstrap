#!/usr/bin/env bun
/**
 * agy (Antigravity CLI) PreToolUse adapter for the shared command and file-safety policy (`guard-policy.ts`).
 *
 * agy reads hook commands from `hooks.json` files and passes `{hookEventName, toolCall: {name, args}, cwd}` on
 * stdin. It runs the tool when a hook exits 0 with empty output, so `agy-guard.sh` turns every failure into a deny.
 *
 * agy also hot-reloads hook configs from `.agents/` (and its aliases `.agent/`, `_agents/`, `_agent/`) and `~/.gemini/`. Writing one can disable this guard
 * mid-session, so this adapter refuses those writes from any tool. The exception is a file tool's write to a file in
 * `WRITABLE_CONFIG_FILES`, which agy never loads. Shell coverage is a best-effort read of the command line; the sandbox
 * the worker runs in is what makes those paths immutable.
 */
import { spawnSync } from 'child_process';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, realpathSync, statSync, writeSync } from 'fs';
import { homedir, userInfo } from 'os';
import { dirname, isAbsolute, join, resolve, sep } from 'path';
import { decideToolCall, type ToolCall, type Verdict } from './guard-policy';
import { extractCommands, lineRedirectWrites } from './guards/block-destructive-core';
import { evaluateEmailToolCall } from './guards/email-gate-core';
import builtIns from './agy-builtins.json' with { type: 'json' };

export const AGY_APPROVAL_HANDOFF =
    'This needs human approval, and this agy session cannot ask for it. Do not retry or work around it: give the user the exact command to run themselves.';

/** Tools that change nothing outside agy's own session state. */
export const READ_ONLY_TOOLS = new Set([
    'read_file', 'view_file', 'list_dir', 'grep_search', 'find_by_name', 'command_status',
    'read_url_content', 'search_web', 'list_resources', 'read_resource', 'list_permissions',
    'wait', 'wait_5_seconds', 'finish', 'ask_permission', 'ask_custom_permission', 'send_message',
]);

/** agy's own names, runtime and documented, for tools that write a file. */
const WRITE_TOOLS = new Set(['write_file', 'write_to_file']);
const EDIT_TOOLS = new Set(['edit_file', 'replace_file_content', 'multi_replace_file_content', 'sed_file', 'notebook_edit']);
const PATH_KEYS = ['Path', 'TargetFile', 'File', 'FilePath', 'AbsolutePath'];
const SUBAGENT_TOOLS = new Set(['invoke_subagent', 'define_subagent']);
/** `manage_task` actions that send nothing to a running task. */
const TASK_READ_ACTIONS = new Set(['list', 'status', 'kill']);
/** Built-in workspace modes agy accepts instead of a directory path. */
const BUILTIN_WORKSPACE_MODES = new Set(['inherit', 'share', 'branch']);
const WORKSPACE_KEYS = new Set(['workspace', 'workspaces', 'workspacepath', 'workspacepaths', 'workspacedir', 'workspacedirs']);
const STRUCTURAL_PATH_KEYS = new Set([
    'path', 'targetfile', 'file', 'filepath', 'absolutepath', 'dir', 'directory', 'cwd',
    'scriptpath', 'output', 'outputpath', 'dest', 'destination', 'target', 'targetpath',
    'src', 'source', 'config', 'configpath', 'location',
]);
const COMMAND_KEYS = new Set(['command', 'commandline', 'cmd', 'shell', 'shellcommand', 'exec', 'bash', 'sh', 'argv']);
/** Natural-language fields on classified coordination tools; prose mentioning a path or command is not an invocation. */
const PROSE_FIELDS_BY_TOOL = new Map<string, ReadonlySet<string>>([
    ['swarm', new Set(['brief', 'title', 'topic'])],
    ['post_message', new Set(['text'])],
    ['update_steps', new Set(['title'])],
    ['schedule', new Set(['prompt'])],
    ['run_workflow', new Set(['description', 'script'])],
]);
/** Non-primitive agy tools already classified by this adapter, so they are not recorded as unknown. */
const CLASSIFIED_TOOLS = new Set(['swarm', 'post_message', 'read_board', 'swarm_wait', 'run_workflow', 'schedule', 'update_steps', 'manage_subagents']);
const WORKFLOW_SCRIPT_MAX_BYTES = 512 * 1024;
export const UNKNOWN_TOOLS_FILE = 'unknown-tools.log';
const UNKNOWN_TOOLS_MAX_BYTES = 64 * 1024;
const SAFE_UNKNOWN_TOOL_NAME = /^[A-Za-z0-9_.:-]{1,64}$/;
const AGY_PRODUCTS = ['antigravity-cli', 'antigravity', 'antigravity-ide'];
const PY_PATH_WRITE_METHODS = new Set([
    'write_text', 'write_bytes', 'unlink', 'rmdir', 'mkdir', 'touch', 'chmod',
    'symlink_to', 'hardlink_to', 'rename', 'replace',
]);
const PY_COPY_CALLS = new Set(['shutil.copy', 'shutil.copy2', 'shutil.copyfile', 'shutil.copytree']);
const PY_MOVE_CALLS = new Set(['shutil.move', 'os.replace', 'os.rename', 'os.renames']);
const PY_MUTATE_CALLS = new Set([
    'shutil.rmtree', 'os.remove', 'os.unlink', 'os.rmdir', 'os.removedirs',
    'os.mkdir', 'os.makedirs', 'os.chmod', 'os.truncate', 'os.symlink', 'os.link',
]);

/** Shell commands that only read. A command line touching a protected path passes only if every step is one. */
const READ_ONLY_COMMANDS = new Set([
    'cat', 'ls', 'head', 'tail', 'grep', 'egrep', 'fgrep', 'rg', 'stat', 'wc', 'file',
    'readlink', 'realpath', 'du', 'jq', 'diff', 'sha256sum', 'md5sum', 'test', '[',
]);
const READ_ONLY_GIT = new Set(['status', 'log', 'show', 'diff', 'ls-files', 'rev-parse', 'blame']);
/** The directory names agy reads workspace customizations, hooks among them, from; `.agents` is the documented one. */
const WORKSPACE_CUSTOMIZATION_DIRS = ['.agents', '.agent', '_agents', '_agent'];
const ALIAS_DIRS = new Set(WORKSPACE_CUSTOMIZATION_DIRS.filter((name) => name !== '.agents'));
const AGENTS_TEXT = /(?:^|[\s'"=:/~])\.agents(?:[/\s'";|&<>()]|$)/;
const GLOBAL_CONFIG_TEXT = /(?:^|[\s'"=:/~])\.gemini(?:[/\s'";|&<>()]|$)|\/etc\/antigravity\b/;
const AGY_RUNTIME_TOKEN = /(?:~|\/[^\s'";|&<>()]*)?\/?\.gemini\/antigravity(?:-cli|-ide)?\/(?:brain|worktrees)(?:\/[^\s'";|&<>()]*)*/g;
/**
 * Files inside a customization directory that agy never loads (`.agents/plugins/marketplace.json` is Codex's repo
 * marketplace; agy reads a marketplace only from one named to `agy plugin install`), relative to that directory.
 */
const WRITABLE_CONFIG_FILES = new Set([join('plugins', 'marketplace.json')]);
const PROTECTED_LOCATIONS = ".agents/ (all but plugins/marketplace.json, through a file tool), a .agent/, _agents/ or _agent/ that agy loads, ~/.gemini/ or /etc/antigravity/";

type Args = Record<string, unknown>;

function denied(reason: string): Verdict {
    const text = reason.toWellFormed();
    return { action: 'deny', reason: text.startsWith('BLOCKED:') ? text : `BLOCKED: ${text}` };
}

/**
 * Where `target` lands on disk, read the way the kernel walks it: each existing component through its symlinks
 * before the next `..` applies, so `alias/../x` with `alias` pointing into `.agents` lands in `.agents`.
 * Components past the deepest existing one are appended as written.
 */
function physicalPath(target: string, cwd: string, depth = 0): string {
    let current = isAbsolute(target) ? sep : physicalPath(cwd, sep, depth + 1);
    for (const part of target.split(sep)) {
        if (part === '' || part === '.') continue;
        if (part === '..') {
            current = dirname(current);
            continue;
        }
        const next = current === sep ? sep + part : current + sep + part;
        let stat;
        try {
            stat = lstatSync(next);
        } catch {
            current = next;
            continue;
        }
        if (stat.isSymbolicLink()) {
            try {
                current = realpathSync(next);
            } catch {
                // A dangling link: follow its text, since the file it names may be created next.
                current = depth < 40 ? physicalPath(readlinkSync(next), current, depth + 1) : next;
            }
        } else {
            current = next;
        }
    }
    return current;
}

/**
 * The customization directories agy reads for this session, and the repositories whose personal customization config
 * exists but cannot be read, where every `.agent`, `_agents` or `_agent` directory counts as one.
 */
type CustomizationScope = { dirs: string[]; unreadableRepos: string[] };
const NO_SCOPE: CustomizationScope = { dirs: [], unreadableRepos: [] };
type RuntimeRoots = { brainRoots: string[]; worktreeRoots: string[] };
const NO_RUNTIME: RuntimeRoots = { brainRoots: [], worktreeRoots: [] };

function runtimeRootsFor(home: string): RuntimeRoots {
    const homes = [...new Set([resolve(sep, home), physicalPath(home, sep)])];
    return {
        brainRoots: [...new Set(homes.flatMap((h) => AGY_PRODUCTS.map((p) => join(h, '.gemini', p, 'brain'))))],
        worktreeRoots: [...new Set(homes.flatMap((h) => AGY_PRODUCTS.map((p) => join(h, '.gemini', p, 'worktrees'))))],
    };
}

/** The outermost loaded customization directory in `scope` that contains `path`, or null. */
function loadedCustomizationDirOf(path: string, scope: CustomizationScope): string | null {
    const segments = path.split(sep);
    for (let i = 1; i <= segments.length; i++) {
        const prefix = segments.slice(0, i).join(sep) || sep;
        const name = segments[i - 1];
        if (scope.dirs.includes(prefix)
            || (ALIAS_DIRS.has(name) && scope.unreadableRepos.some((repo) => prefix.startsWith(repo + sep)))) {
            return prefix;
        }
    }
    return null;
}

/** The outermost customization directory `path` is in, or null. */
function customizationDirOf(path: string, scope: CustomizationScope): string | null {
    const segments = path.split(sep);
    for (let i = 1; i <= segments.length; i++) {
        const prefix = segments.slice(0, i).join(sep) || sep;
        const name = segments[i - 1];
        if (name === '.agents' || scope.dirs.includes(prefix)
            || (ALIAS_DIRS.has(name) && scope.unreadableRepos.some((repo) => prefix.startsWith(repo + sep)))) {
            return prefix;
        }
    }
    return null;
}

function isProtectedWithinDir(path: string, dir: string, fileTool: boolean): boolean {
    if (!fileTool || !WRITABLE_CONFIG_FILES.has(path.slice(dir.length + 1))) return true;
    try {
        const info = lstatSync(path);
        // A second hard link is another name for these bytes, which a shell command could reach under a path the guard
        // does not read as this file.
        return !info.isFile() || info.nlink !== 1;
    } catch (error) {
        return errorCode(error) !== 'ENOENT';
    }
}

function isBrainScratch(path: string, runtime: RuntimeRoots): boolean {
    for (const root of runtime.brainRoots) {
        if (!path.startsWith(root + sep)) continue;
        const parts = path.slice(root.length + 1).split(sep);
        if (parts.length >= 2 && parts[0] !== '' && parts[1] === 'scratch') return true;
    }
    return false;
}

function worktreeMatch(path: string, runtime: RuntimeRoots): { root: string; rel: string } | null {
    for (const base of runtime.worktreeRoots) {
        if (!path.startsWith(base + sep)) continue;
        const parts = path.slice(base.length + 1).split(sep);
        if (parts.length >= 2 && parts[0] !== '' && parts[1] !== '') {
            return { root: join(base, parts[0], parts[1]), rel: parts.slice(2).join(sep) };
        }
    }
    return null;
}

/**
 * A `.agent`, `_agents` or `_agent` segment below a workspace root is an ordinary directory, so those count only through
 * `scope`. A writable file is writable only by a file tool, which can make nothing but a regular file, and only while it
 * is one, since agy loads a plugin from any directory in `plugins/`. A shell command could swap it for a directory.
 */
function isProtectedConfig(path: string, scope: CustomizationScope, fileTool: boolean, runtime: RuntimeRoots = NO_RUNTIME): boolean {
    if (path === '/etc/antigravity' || path.startsWith('/etc/antigravity/')) return true;
    const loaded = loadedCustomizationDirOf(path, scope);
    if (loaded !== null) return isProtectedWithinDir(path, loaded, fileTool);
    if (isBrainScratch(path, runtime)) return false;
    const wt = worktreeMatch(path, runtime);
    if (wt !== null) {
        if (wt.rel.split(sep).includes('.gemini')) return true;
        const wtScope = customizationScope([wt.root], wt.root);
        const wtDir = customizationDirOf(path, wtScope);
        return wtDir !== null && isProtectedWithinDir(path, wtDir, fileTool);
    }
    if (path.split(sep).includes('.gemini')) return true;
    const dir = customizationDirOf(path, scope);
    if (dir === null) return false;
    return isProtectedWithinDir(path, dir, fileTool);
}

function stripAgyRuntimeTokens(command: string, home: string, runtime: RuntimeRoots, scope: CustomizationScope): string {
    return command.replace(AGY_RUNTIME_TOKEN, (token) => {
        if (/(?:^|\/)\.\.(?:\/|$)/.test(token) || /[$`\\{}]/.test(token)) return token;
        const expanded = expandTilde(token, home);
        if (!isAbsolute(expanded)) return token;
        const resolved = resolve(sep, expanded);
        const physical = physicalPath(expanded, sep);
        if (loadedCustomizationDirOf(resolved, scope) !== null || loadedCustomizationDirOf(physical, scope) !== null) {
            return token;
        }
        if (isBrainScratch(resolved, runtime) && isBrainScratch(physical, runtime)) return ' ';
        const wt = worktreeMatch(resolved, runtime);
        if (wt !== null && !/[*?[\]]/.test(token) && !isProtectedConfig(resolved, scope, false, runtime) && !isProtectedConfig(physical, scope, false, runtime)) {
            return ' ';
        }
        return token;
    });
}

/**
 * `text` read as JSON with comments and trailing commas, as agy reads its config files, with the keys of its top-level
 * object in order, duplicates kept, since `JSON.parse` keeps only the last of each.
 */
function parseJsonc(text: string): { value: unknown; topLevelKeys: string[] } {
    let out = '';
    let inString = false;
    let stringStart = -1;
    let lastString: string | null = null;
    let depth = 0;
    const topLevelKeys: string[] = [];
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (inString) {
            out += c;
            if (c === '\\') out += text[++i] ?? '';
            else if (c === '"') {
                inString = false;
                lastString = out.slice(stringStart);
            }
        } else if (c === '"') {
            inString = true;
            stringStart = out.length;
            out += c;
        } else if (c === ':' && depth === 1 && lastString !== null && /^\s*$/.test(out.slice(stringStart + lastString.length))) {
            topLevelKeys.push(JSON.parse(lastString));
            lastString = null;
            out += c;
        } else if (c === '/' && text[i + 1] === '/') {
            while (i < text.length && text[i] !== '\n') i++;
            out += '\n';
        } else if (c === '/' && text[i + 1] === '*') {
            const end = text.indexOf('*/', i + 2);
            if (end < 0) throw new Error('unterminated comment');
            i = end + 1;
            out += ' ';
        } else {
            if (c === '{' || c === '[') depth++;
            if (c === '}' || c === ']') {
                depth--;
                out = out.replace(/,\s*$/, '');
            }
            if (!/\s/.test(c)) lastString = null;
            out += c;
        }
    }
    return { value: JSON.parse(out), topLevelKeys };
}

/**
 * The directory a repository's `.gemini/config.json` names as `personal_customization_dir`, with `{user}` replaced as agy
 * replaces it: null when there is no such file or it names none, 'unreadable' when it exists but cannot be read.
 */
function personalCustomizationRoot(top: string): string | null | 'unreadable' {
    let text: string;
    try {
        text = readFileSync(join(top, '.gemini', 'config.json'), 'utf-8');
    } catch (error) {
        return ['ENOENT', 'ENOTDIR'].includes(errorCode(error)) ? null : 'unreadable';
    }
    let parsed: { value: unknown; topLevelKeys: string[] };
    try {
        parsed = parseJsonc(text.replace(/^\u{FEFF}/u, ''));
    } catch {
        return 'unreadable';
    }
    const config = parsed.value;
    if (!config || typeof config !== 'object' || Array.isArray(config)) return 'unreadable';
    // Go's encoding/json matches a key to a field without regard to case; two keys that match leave which one agy
    // used to its decoder's ordering, so the guard does not guess.
    const fold = (key: string) => key.toUpperCase().toLowerCase();
    const matches = parsed.topLevelKeys.filter((key) => fold(key) === 'personal_customization_dir');
    if (matches.length > 1) return 'unreadable';
    const dir = matches.length ? (config as Record<string, unknown>)[matches[0]] : undefined;
    if (dir === undefined || dir === '') return null;
    if (typeof dir !== 'string') return 'unreadable';
    let user = process.env.USER || process.env.USERNAME;
    if (!user) {
        try {
            user = userInfo().username;
        } catch {
            return 'unreadable';
        }
    }
    return resolve(top, dir.replaceAll('{user}', user));
}

/** Each directory agy reads customizations in for a workspace root: the root and every parent up to its git top level. */
function loadingLevels(root: string): string[] {
    const start = physicalPath(root, sep);
    const top = gitTopLevel(start);
    const levels = [root];
    for (let dir = start; ; dir = dirname(dir)) {
        levels.push(dir);
        if (!top || dir === top || dirname(dir) === dir) return levels;
    }
}

/** The nearest directory at or above `start` that holds a `.git` entry, or null. */
function gitTopLevel(start: string): string | null {
    for (let dir = physicalPath(start, sep); ; dir = dirname(dir)) {
        try {
            lstatSync(join(dir, '.git'));
            return dir;
        } catch {
            // No .git here; try the parent.
        }
        if (dirname(dir) === dir) return null;
    }
}

/**
 * Every customization directory (`.agents/`, `.agent/`, `_agents/`, `_agent/`) agy reads for the workspace roots: at
 * each root and every parent up to its git top level, at the git top level of the hook's cwd, and in a repository's
 * personal customization directory, as written and as the filesystem resolves them. A `.agents` that is a link loads
 * its hooks from the link's target, whose own path names no `.agents` segment.
 */
function customizationScope(roots: string[], cwd: string): CustomizationScope {
    const tops = [...new Set([...roots.map((root) => gitTopLevel(root)), gitTopLevel(cwd)].filter((dir): dir is string => dir !== null))];
    const personal = tops.map((top) => ({ top, root: personalCustomizationRoot(top) }));
    const anchors = [
        ...roots.flatMap(loadingLevels),
        ...tops,
        ...personal.flatMap(({ root }) => (root === null || root === 'unreadable' ? [] : [root])),
    ];
    const dirs = [...new Set(anchors.flatMap((anchor) => WORKSPACE_CUSTOMIZATION_DIRS.flatMap((name) => {
        const dir = join(anchor, name);
        return [dir, physicalPath(dir, sep)];
    })))];
    const unreadableRepos = personal.filter(({ root }) => root === 'unreadable').flatMap(({ top }) => [top, physicalPath(top, sep)]);
    return { dirs, unreadableRepos: [...new Set(unreadableRepos)] };
}

/**
 * True when `target`, as written or as the filesystem resolves it from any of `roots`, is a hook-config location.
 * `fileTool` says the writer is a file tool rather than a shell command.
 */
export function isProtectedTarget(
    target: string,
    roots: string[],
    scope: CustomizationScope = NO_SCOPE,
    fileTool = false,
    runtime: RuntimeRoots = NO_RUNTIME,
): boolean {
    const bases = isAbsolute(target) ? [roots[0] ?? sep] : roots;
    return bases.some((root) => isProtectedConfig(resolve(root, target), scope, fileTool, runtime)
        || isProtectedConfig(physicalPath(target, root), scope, fileTool, runtime));
}

function normalizeKey(key: string): string {
    return key.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function expandTilde(value: string, home: string): string {
    return value === '~' ? home : value.startsWith('~/') ? join(home, value.slice(2)) : value;
}

/** Every workspace value anywhere in a call, matched case-insensitively across nested specs and lists. */
function workspacesIn(value: unknown, out: unknown[] = []): unknown[] {
    if (Array.isArray(value)) {
        for (const item of value) workspacesIn(item, out);
    } else if (value && typeof value === 'object') {
        for (const [key, inner] of Object.entries(value)) {
            if (WORKSPACE_KEYS.has(normalizeKey(key))) {
                if (Array.isArray(inner)) out.push(...inner);
                else out.push(inner);
            } else {
                workspacesIn(inner, out);
            }
        }
    }
    return out;
}

/** Every `TypeName` value anywhere in a call, single or in a nested worker list. */
function typeNamesIn(value: unknown, out: unknown[] = []): unknown[] {
    if (Array.isArray(value)) {
        for (const item of value) typeNamesIn(item, out);
    } else if (value && typeof value === 'object') {
        for (const [key, inner] of Object.entries(value)) {
            if (normalizeKey(key) === 'typename') out.push(inner);
            else typeNamesIn(inner, out);
        }
    }
    return out;
}

/**
 * An agent that does not inherit the user's customizations runs without the hooks in `~/.gemini/config/hooks.json`,
 * this guard among them. Each key is read without regard to case or separators, and only the value that keeps
 * inheritance on passes.
 */
const INHERITANCE_FIELDS = new Map<string, { label: string; keepsInheritance: unknown }>([
    ['inheritcustomizations', { label: 'inheritCustomizations', keepsInheritance: true }],
    ['inheritscopes', { label: 'inheritScopes', keepsInheritance: 'all' }],
]);

/** The first field in `value`, at any depth, that turns inheritance off, as `key: value`; null when none does. */
function inheritanceOff(value: unknown): string | null {
    if (Array.isArray(value)) {
        for (const item of value) {
            const found = inheritanceOff(item);
            if (found) return found;
        }
    } else if (value && typeof value === 'object') {
        for (const [key, inner] of Object.entries(value)) {
            const field = INHERITANCE_FIELDS.get(key.toLowerCase().replace(/[^a-z0-9]/g, ''));
            if (field && inner !== field.keepsInheritance) return `${field.label}: ${JSON.stringify(inner) ?? String(inner)}`;
            const found = inheritanceOff(inner);
            if (found) return found;
        }
    }
    return null;
}

/**
 * Subagent types agy ships with no definition file, as `agy-builtins-capture.ts` read them from the system prompts
 * agy stored. agy refuses a name it does not know, so a name kept from an older capture costs nothing.
 */
export const BUILT_IN_SUBAGENTS: ReadonlySet<string> = new Set(Object.keys(builtIns.subagents));

function errorCode(error: unknown): string {
    return (error as NodeJS.ErrnoException)?.code ?? (error instanceof Error ? error.message : String(error));
}

/**
 * An agents directory as the filesystem resolves it, or null when it does not exist. ENOENT alone does not mean
 * absent: a link on the path whose target is missing also gives ENOENT, so the deepest component that exists must be
 * a real directory. Any other error throws.
 */
function canonicalAgentsDir(dir: string): string | null {
    try {
        return realpathSync(dir);
    } catch (error) {
        if (errorCode(error) !== 'ENOENT') throw new Error(`the directory ${dir} cannot be resolved (${errorCode(error)})`);
    }
    for (let path = dir; ; path = dirname(path)) {
        let info;
        try {
            info = lstatSync(path);
        } catch (error) {
            if (errorCode(error) === 'ENOENT' && dirname(path) !== path) continue;
            throw new Error(`the directory ${dir} cannot be resolved (${errorCode(error)} at ${path})`);
        }
        if (info.isSymbolicLink()) {
            try {
                realpathSync(path);
            } catch (error) {
                throw new Error(`the directory ${dir} cannot be resolved (${path} is a link whose target cannot be resolved: ${errorCode(error)})`);
            }
        }
        return null;
    }
}

/**
 * The files agy reads markdown agents from in one directory: `<dir>/<file>.md` and `<dir>/<subdir>/agent.md`, no
 * deeper. An entry the guard cannot inspect could hold any agent's definition, so every error but an absent
 * `agent.md` throws.
 */
function agentFilesIn(dir: string): string[] {
    let entries: string[];
    try {
        entries = readdirSync(dir);
    } catch (error) {
        throw new Error(`the agents directory ${dir} cannot be listed (${errorCode(error)})`);
    }
    const files: string[] = [];
    for (const entry of entries) {
        const path = join(dir, entry);
        let isDirectory: boolean;
        try {
            isDirectory = statSync(path).isDirectory();
        } catch (error) {
            throw new Error(`${path} in the agents directory cannot be checked (${errorCode(error)})`);
        }
        if (isDirectory) {
            const nested = join(path, 'agent.md');
            try {
                lstatSync(nested);
            } catch (error) {
                if (errorCode(error) === 'ENOENT') continue;
                throw new Error(`${nested} cannot be checked (${errorCode(error)})`);
            }
            try {
                statSync(nested);
            } catch (error) {
                throw new Error(`${nested} cannot be checked (${errorCode(error)})`);
            }
            files.push(nested);
        } else if (entry.endsWith('.md')) {
            files.push(path);
        }
    }
    return files;
}

/**
 * A file's frontmatter, or why it cannot be read as one, with the `name` a line of it declares even when the
 * frontmatter does not parse: agy's YAML parser may read a file this one rejects. A file that cannot be read at all
 * throws, since its name, and so the agent it defines, is unknown.
 */
function readAgentFile(file: string): { frontmatter: Record<string, unknown> } | { error: string; declaredName?: string } {
    let text: string;
    try {
        text = readFileSync(file, 'utf-8');
    } catch (error) {
        throw new Error(`${file} in the agents directory cannot be read (${errorCode(error)})`);
    }
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
    if (!match) return { error: 'no YAML frontmatter' };
    const declaredName = /^name[ \t]*:[ \t]*(.*?)[ \t]*$/m.exec(match[1])?.[1].replace(/^(['"])(.*)\1$/, '$2');
    let frontmatter: unknown;
    try {
        frontmatter = Bun.YAML.parse(match[1]);
    } catch (error) {
        return { error: error instanceof Error ? error.message : String(error), declaredName };
    }
    if (!frontmatter || typeof frontmatter !== 'object' || Array.isArray(frontmatter)) return { error: 'frontmatter is not a mapping', declaredName };
    return { frontmatter: frontmatter as Record<string, unknown> };
}

type Candidate = { file: string; dir: string; frontmatter?: Record<string, unknown>; error?: string };

/**
 * The agents directories one customization root holds, as the filesystem resolves them: `<root>/agents/` and each
 * `<root>/plugins/<plugin>/agents/`. Every lookup error throws, as in `agentFilesIn`.
 */
function agentsDirsUnder(customizationRoot: string): string[] {
    const dirs: string[] = [];
    const direct = canonicalAgentsDir(join(customizationRoot, 'agents'));
    if (direct !== null) dirs.push(direct);
    const plugins = canonicalAgentsDir(join(customizationRoot, 'plugins'));
    if (plugins === null) return dirs;
    let entries: string[];
    try {
        entries = readdirSync(plugins);
    } catch (error) {
        throw new Error(`the plugins directory ${plugins} cannot be listed (${errorCode(error)})`);
    }
    for (const entry of entries) {
        const path = join(plugins, entry);
        let isDirectory: boolean;
        try {
            isDirectory = statSync(path).isDirectory();
        } catch (error) {
            throw new Error(`${path} in the plugins directory cannot be checked (${errorCode(error)})`);
        }
        if (!isDirectory) continue;
        const pluginAgents = canonicalAgentsDir(join(path, 'agents'));
        if (pluginAgents !== null) dirs.push(pluginAgents);
    }
    return dirs;
}

/**
 * Why invoking `typeName` would run a markdown subagent without this guard, or null. agy loads markdown agents from the
 * workspace before `~/.gemini/config/`: in each workspace from `<root>/agents/` under every customization directory
 * name agy reads, and in both scopes from each plugin's `agents/`. It matches the frontmatter `name` exactly; the file
 * name and any deeper directory play no part. agy's order among the workspace directories is undocumented, so every
 * workspace match is checked, and the global scope only when the workspace has none. A readable file whose
 * frontmatter does not parse is no candidate, unless a `name` line still names `typeName`. Any lookup error before a
 * scope resolves the name (built-ins included, as a custom file may override one), or a definition that resolves
 * outside its directory, is refused; a name with no markdown definition is allowed as an agy built-in.
 */
function subagentRefusal(typeName: string, roots: string[], home: string): string | null {
    const scopes = agentScopes(roots, home);
    let selected: Candidate[] = [];
    try {
        for (const scope of scopes) {
            for (const dir of scope.flatMap(agentsDirsUnder)) {
                for (const file of agentFilesIn(dir)) {
                    const read = readAgentFile(file);
                    if ('frontmatter' in read) {
                        if (read.frontmatter.name === typeName) selected.push({ file, dir, frontmatter: read.frontmatter });
                    } else if (read.declaredName === typeName) {
                        selected.push({ file, dir, error: read.error });
                    }
                }
            }
            if (selected.length) break;
        }
    } catch (error) {
        return `${error instanceof Error ? error.message : String(error)}, so the guard cannot tell which definition agy would run for '${typeName}'.`;
    }
    if (!selected.length) return null;
    for (const { file, dir, frontmatter, error } of selected) {
        if (error !== undefined || !frontmatter) {
            return `${file} defines agent '${typeName}' but cannot be read as an agent definition (${error}), so the guard cannot tell whether it keeps this guard's hooks. Fix or remove that file.`;
        }
        let real: string;
        try {
            real = realpathSync(file);
        } catch (lookup) {
            return `${file}, which defines agent '${typeName}', cannot be resolved (${errorCode(lookup)}).`;
        }
        if (!real.startsWith(dir + sep)) {
            return `${file}, which defines agent '${typeName}', resolves outside its agents directory (${real}), so the guard cannot tell whether agy reads the same file.`;
        }
        const off = inheritanceOff(frontmatter);
        if (off) {
            return `agent '${typeName}' (${file}) sets ${off}, so it would run without the user's hooks, this guard among them. Agents may only invoke subagents that inherit customizations.`;
        }
    }
    return null;
}

/** The customization roots agy loads markdown agents from, in its order: every workspace's, then the global one. */
function agentScopes(roots: string[], home: string): string[][] {
    return [
        roots.flatMap((root) => WORKSPACE_CUSTOMIZATION_DIRS.map((name) => join(root, name))),
        [join(home, '.gemini', 'config')],
    ];
}

/**
 * Every agent name a markdown definition provides under the given workspaces and global config dir (the dir agy
 * reads as `~/.gemini/config`), parsed or only declared. A lookup error throws.
 */
export function definedAgentNames(workspaces: string[], globalConfig: string): Set<string> {
    const names = new Set<string>();
    const roots = [...workspaces.flatMap((root) => WORKSPACE_CUSTOMIZATION_DIRS.map((name) => join(root, name))), globalConfig];
    for (const dir of roots.flatMap(agentsDirsUnder)) {
        for (const file of agentFilesIn(dir)) {
            const read = readAgentFile(file);
            const name = 'frontmatter' in read ? read.frontmatter.name : read.declaredName;
            if (typeof name === 'string' && name) names.add(name);
        }
    }
    return names;
}

const REFERENCE_IMAGE_MAX_BYTES = 20 * 1024 * 1024;
/** Each upload type agy accepts as a reference image, by extension, with the leading bytes its files start with. */
const REFERENCE_IMAGE_TYPES = new Map<string, (head: Buffer) => boolean>([
    ['png', (head) => head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))],
    ['jpg', (head) => head.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))],
    ['jpeg', (head) => head.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))],
    ['gif', (head) => ['GIF87a', 'GIF89a'].includes(head.subarray(0, 6).toString('latin1'))],
    ['webp', (head) => head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WEBP'],
]);

/**
 * Why `target` is not an image agy may upload as a reference, or null. agy reads the whole file and sends it, so a
 * credentials file picked up by mistake would leave the machine: the path must reach, through no link, a regular file
 * of at most 20 MiB whose extension is an image type and whose first bytes are that type's.
 */
function referenceImageRefusal(target: string, cwd: string): string | null {
    const absolute = resolve(cwd, target);
    const extension = absolute.slice(absolute.lastIndexOf('.') + 1).toLowerCase();
    const matches = absolute.includes('.') ? REFERENCE_IMAGE_TYPES.get(extension) : undefined;
    if (!matches) return 'is not a .png, .jpg, .jpeg, .webp or .gif file';
    try {
        if (realpathSync(dirname(absolute)) !== dirname(absolute)) return 'is reached through a link';
    } catch (error) {
        return `cannot be resolved (${errorCode(error)})`;
    }
    let fd: number;
    try {
        // Non-blocking, so a named pipe is refused by the regular-file check instead of stalling the open.
        fd = openSync(absolute, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    } catch (error) {
        return errorCode(error) === 'ELOOP' ? 'is a link' : `cannot be opened (${errorCode(error)})`;
    }
    try {
        const info = fstatSync(fd);
        if (!info.isFile()) return 'is not a regular file';
        if (info.size > REFERENCE_IMAGE_MAX_BYTES) return 'is larger than 20 MiB';
        const head = Buffer.alloc(12);
        readSync(fd, head, 0, head.length, 0);
        if (!matches(head)) return `does not start with the bytes of a .${extension} image`;
    } finally {
        closeSync(fd);
    }
    return null;
}

function stepsOf(command: string) {
    try {
        return extractCommands(command);
    } catch {
        return null;
    }
}

function readsOnly(command: string): boolean {
    // Any redirect may write, whatever its file descriptor.
    if (command.includes('>')) return false;
    const steps = stepsOf(command);
    return steps !== null && steps.length > 0 && steps.every((step) =>
        !step.stdoutFiles?.length
        && (READ_ONLY_COMMANDS.has(step.name)
            || (step.name === 'git' && READ_ONLY_GIT.has(step.args[0] ?? '') && !step.args.some((arg) => arg.startsWith('--output')))));
}

/** True when a word or redirect target of the command line names a hook-config location through a symlink. */
function aliasesProtectedPath(command: string, roots: string[], scope: CustomizationScope, runtime: RuntimeRoots = NO_RUNTIME): boolean {
    const steps = stepsOf(command);
    let redirects: string[] | null;
    try {
        redirects = lineRedirectWrites(command).map((write) => write.target);
    } catch {
        redirects = null;
    }
    // A line the parser cannot read is refused by the policy behind this check.
    if (steps === null || redirects === null) return false;
    return [...steps.flatMap((step) => step.args), ...redirects].some((word) =>
        word !== '' && !word.startsWith('-') && isProtectedTarget(word, roots, scope, false, runtime));
}

function targetsOf(args: Args): string[] {
    return PATH_KEYS.map((key) => args[key]).filter((value): value is string => typeof value === 'string' && value !== '');
}

/**
 * `sendEmail` read as `send_Email`: the shared matchers fold case and punctuation themselves but split words only at
 * punctuation.
 */
function splitCamelCase(name: string): string {
    return splitAtLowerUpper(name.replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2'));
}

/**
 * The words of a name split at punctuation, case changes and acronym ends (`GMailAPISend` → G, Mail, API, Send),
 * plus each adjacent pair joined, since a vendor word can itself be split by its capitals (G + Mail → GMail).
 */
function nameTokens(name: string): string[] {
    const words = name.match(/[A-Z]+(?=[A-Z][a-z])|[A-Z]?[a-z]+|[A-Z]+|\d+/g) ?? [];
    return [...words, ...words.slice(1).map((word, i) => words[i] + word)].map((word) => word.toLowerCase());
}

/** `MyGMail` read as `My_GMail`: a split that leaves a capitalised run whole. */
function splitAtLowerUpper(name: string): string {
    return name.replace(/([a-z0-9])([A-Z])/g, '$1_$2');
}

/** A shell command line, judged as `run_command` judges it. */
function decideShell(
    command: unknown,
    runsIn: string | undefined,
    roots: string[],
    scope: CustomizationScope,
    base: ToolCall,
    home: string,
    runtime: RuntimeRoots,
): Verdict {
    if (typeof command !== 'string' || !command.trim()) return denied('no command line to check.');
    const inProtected = runsIn !== undefined && isProtectedTarget(runsIn, roots, scope, false, runtime);
    const anchors = runsIn !== undefined ? [physicalPath(runsIn, roots[0])] : roots;
    const stripped = stripAgyRuntimeTokens(command, home, runtime, scope);
    const touches = GLOBAL_CONFIG_TEXT.test(stripped) || AGENTS_TEXT.test(stripped) || inProtected || aliasesProtectedPath(command, anchors, scope, runtime);
    if (touches && !readsOnly(command)) {
        return denied(`this command touches ${PROTECTED_LOCATIONS}, where hook configs live. Agents may not change them.`);
    }
    const workdir = runsIn !== undefined ? { workdir: runsIn } : {};
    return decideToolCall({ ...base, tool_name: 'Bash', tool_input: { command, ...workdir } }, AGY_APPROVAL_HANDOFF);
}

function checkWorkspaceValue(name: string, workspace: unknown, allowed: Set<string>, cwd: string, home: string): Verdict | null {
    if (workspace === undefined || workspace === '') return null;
    if (typeof workspace !== 'string') return denied(`${name} has an unreadable Workspace.`);
    if (BUILTIN_WORKSPACE_MODES.has(workspace)) return null;
    if (!allowed.has(physicalPath(expandTilde(workspace, home), cwd))) {
        return denied(`a subagent may only work in this session's workspace (${[...allowed].join(', ')}); a workspace elsewhere loads its own hook config.`);
    }
    return null;
}

function checkWorkspaces(name: string, args: Args, roots: string[], cwd: string, home: string): Verdict | null {
    const allowed = new Set(roots.map((root) => physicalPath(root, sep)));
    for (const workspace of workspacesIn(args)) {
        const verdict = checkWorkspaceValue(name, workspace, allowed, cwd, home);
        if (verdict) return verdict;
    }
    return null;
}

function looksLikeCommand(value: string): boolean {
    const trimmed = value.trim();
    if (!trimmed) return false;
    const steps = stepsOf(trimmed);
    if (!steps || steps.length === 0) return false;
    // unbash emits a step with no `script` when the input does not parse as bash; skipping those avoids denying prose.
    if (steps.some((step) => step.script === undefined || !/^[a-z0-9_./-]+$/.test(step.name))) return false;
    return steps.some((step) => step.args.length > 0 || (step.stdoutFiles?.length ?? 0) > 0 || (step.env?.length ?? 0) > 0);
}

function shellQuoteArgv(items: unknown[]): string | null {
    if (items.length === 0 || !items.every((item): item is string => typeof item === 'string' && item !== '')) return null;
    return items.map((item) => (/^[A-Za-z0-9_./:=,@+-]+$/.test(item) ? item : `'${item.replaceAll("'", "'\\''")}'`)).join(' ');
}

function decodePythonEscape(char: string): string {
    if (char === 'n') return '\n';
    if (char === 'r') return '\r';
    if (char === 't') return '\t';
    return char;
}

type PyToken = { kind: 'ident' | 'string' | 'number' | 'punct'; value: string };

function tokenizePython(source: string): PyToken[] {
    const tokens: PyToken[] = [];
    let i = 0;
    while (i < source.length) {
        const ch = source[i];
        if (/\s/.test(ch)) {
            i++;
            continue;
        }
        if (ch === '#') {
            while (i < source.length && source[i] !== '\n') i++;
            continue;
        }
        let prefixEnd = i;
        while (prefixEnd < source.length && /[rRbBuUfF]/.test(source[prefixEnd]) && prefixEnd - i < 2) prefixEnd++;
        const next = source[prefixEnd];
        const prevWord = i > 0 && /[A-Za-z0-9_]/.test(source[i - 1]);
        if ((next === '"' || next === "'") && (prefixEnd === i || !prevWord)) {
            const raw = /[rR]/.test(source.slice(i, prefixEnd));
            const triple = source[prefixEnd + 1] === next && source[prefixEnd + 2] === next;
            const quote = triple ? next.repeat(3) : next;
            let j = prefixEnd + quote.length;
            let text = '';
            while (j < source.length) {
                if (!triple && source[j] === '\n') break;
                if (source.startsWith(quote, j)) {
                    j += quote.length;
                    break;
                }
                if (source[j] === '\\' && j + 1 < source.length) {
                    text += raw ? source.slice(j, j + 2) : decodePythonEscape(source[j + 1]);
                    j += 2;
                    continue;
                }
                text += source[j++];
            }
            tokens.push({ kind: 'string', value: text });
            i = j;
            continue;
        }
        if (/[A-Za-z_]/.test(ch)) {
            let j = i + 1;
            while (j < source.length && /[A-Za-z0-9_]/.test(source[j])) j++;
            tokens.push({ kind: 'ident', value: source.slice(i, j) });
            i = j;
            continue;
        }
        if (/[0-9]/.test(ch)) {
            let j = i + 1;
            while (j < source.length && /[0-9._]/.test(source[j])) j++;
            tokens.push({ kind: 'number', value: source.slice(i, j) });
            i = j;
            continue;
        }
        if (ch === '=' && source[i + 1] === '=') {
            tokens.push({ kind: 'punct', value: '==' });
            i += 2;
            continue;
        }
        if ('()[]{},:=.'.includes(ch)) {
            tokens.push({ kind: 'punct', value: ch });
        }
        i++;
    }
    return tokens;
}

function parsePyCallArgs(tokens: PyToken[], openIdx: number): { positional: PyToken[][]; keyword: Map<string, PyToken[]>; closeIdx: number } {
    const positional: PyToken[][] = [];
    const keyword = new Map<string, PyToken[]>();
    let depth = 1;
    let current: PyToken[] = [];
    const flush = () => {
        if (current.length === 0) return;
        if (current.length >= 3 && current[0].kind === 'ident' && current[1].kind === 'punct' && current[1].value === '=') {
            keyword.set(current[0].value, current.slice(2));
        } else {
            positional.push(current);
        }
        current = [];
    };
    let i = openIdx + 1;
    for (; i < tokens.length && depth > 0; i++) {
        const tok = tokens[i];
        if (tok.kind === 'punct' && (tok.value === '(' || tok.value === '[' || tok.value === '{')) {
            depth++;
            current.push(tok);
        } else if (tok.kind === 'punct' && (tok.value === ')' || tok.value === ']' || tok.value === '}')) {
            depth--;
            if (depth === 0) {
                flush();
                return { positional, keyword, closeIdx: i };
            }
            current.push(tok);
        } else if (depth === 1 && tok.kind === 'punct' && tok.value === ',') {
            flush();
        } else {
            current.push(tok);
        }
    }
    flush();
    return { positional, keyword, closeIdx: tokens.length - 1 };
}

function parsePyLiteral(expr: PyToken[] | undefined): { known: true; value: unknown } | { known: false } {
    if (!expr || expr.length !== 1) return { known: false };
    const tok = expr[0];
    if (tok.kind === 'string') return { known: true, value: tok.value };
    if (tok.kind === 'ident' && tok.value === 'True') return { known: true, value: true };
    if (tok.kind === 'ident' && tok.value === 'False') return { known: true, value: false };
    if (tok.kind === 'ident' && tok.value === 'None') return { known: true, value: null };
    if (tok.kind === 'number') {
        const num = Number(tok.value.replaceAll('_', ''));
        if (!Number.isNaN(num)) return { known: true, value: num };
    }
    return { known: false };
}

function resolvePyString(expr: PyToken[] | undefined, vars: Map<string, string>): string | null {
    if (!expr || expr.length === 0) return null;
    if (expr.length === 1) {
        if (expr[0].kind === 'string') return expr[0].value;
        if (expr[0].kind === 'ident') return vars.get(expr[0].value) ?? null;
        return null;
    }
    const openIdx = expr.findIndex((tok) => tok.kind === 'punct' && tok.value === '(');
    if (openIdx > 0 && expr.at(-1)?.kind === 'punct' && expr.at(-1)?.value === ')') {
        const callee = expr.slice(0, openIdx).map((tok) => tok.value).join('');
        if (callee === 'Path' || callee === 'pathlib.Path' || callee === 'PurePath' || callee === 'os.path.join') {
            const parsed = parsePyCallArgs(expr, openIdx);
            const parts = parsed.positional.map((arg) => resolvePyString(arg, vars));
            if (parts.length > 0 && parts.every((p): p is string => p !== null && p !== '')) return join(...parts);
        }
    }
    return null;
}

function dottedChainBefore(tokens: PyToken[], openIdx: number): { name: string; receiverStart: number } {
    let start = openIdx - 1;
    if (start < 0 || tokens[start].kind !== 'ident') return { name: '', receiverStart: openIdx };
    while (start >= 2 && tokens[start - 1].kind === 'punct' && tokens[start - 1].value === '.' && tokens[start - 2].kind === 'ident') {
        start -= 2;
    }
    return { name: tokens.slice(start, openIdx).map((tok) => tok.value).join(''), receiverStart: start };
}

function receiverBeforeMethod(tokens: PyToken[], dotIdx: number): PyToken[] | null {
    if (dotIdx <= 0) return null;
    const prev = tokens[dotIdx - 1];
    if (prev.kind === 'ident') return [prev];
    if (prev.kind === 'punct' && prev.value === ')') {
        let depth = 1;
        let i = dotIdx - 2;
        for (; i >= 0 && depth > 0; i--) {
            if (tokens[i].kind === 'punct' && tokens[i].value === ')') depth++;
            else if (tokens[i].kind === 'punct' && tokens[i].value === '(') depth--;
        }
        const openIdx = i + 1;
        if (depth === 0 && openIdx > 0) {
            const { receiverStart } = dottedChainBefore(tokens, openIdx);
            return tokens.slice(receiverStart, dotIdx);
        }
    }
    return null;
}

function pythonHeredocCommand(script: string): string {
    let delim = 'EOF';
    while (new RegExp(`^${delim}$`, 'm').test(script)) delim += '_X';
    const body = script.endsWith('\n') ? script : `${script}\n`;
    return `python3 - <<'${delim}'\n${body}${delim}`;
}

function decideRawEmailTool(name: string, args: Args, base: ToolCall): Verdict | null {
    const spellings = [...new Set([name, splitCamelCase(name), splitAtLowerUpper(name), nameTokens(name).join('_')])];
    const matched = spellings.find((candidate) => evaluateEmailToolCall(candidate, args, { isScheduledTask: false }).action === 'gate');
    if (!matched) return null;
    return decideToolCall({ ...base, tool_name: matched, tool_input: args }, AGY_APPROVAL_HANDOFF);
}

function checkProtectedString(
    value: string,
    roots: string[],
    scope: CustomizationScope,
    home: string,
    allowSpaces: boolean,
    runtime: RuntimeRoots,
): Verdict | null {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (!allowSpaces && (/\s/.test(trimmed) || /[\r\n]/.test(trimmed))) return null;
    if (isProtectedTarget(expandTilde(trimmed, home), roots, scope, true, runtime)) {
        return denied(`'${value}' is a hook-config location (${PROTECTED_LOCATIONS}). Agents may not change it.`);
    }
    return null;
}

function inspectScriptText(
    script: string,
    runsIn: string | undefined,
    roots: string[],
    cwd: string,
    scope: CustomizationScope,
    home: string,
    base: ToolCall,
    runtime: RuntimeRoots,
): Verdict | null {
    const workdir = runsIn !== undefined ? { workdir: runsIn } : {};
    const interpreterVerdict = decideToolCall(
        { ...base, tool_name: 'Bash', tool_input: { command: pythonHeredocCommand(script), ...workdir } },
        AGY_APPROVAL_HANDOFF,
    );
    if (interpreterVerdict.action === 'deny') return interpreterVerdict;

    const tokens = tokenizePython(script);
    const vars = new Map<string, string>();
    const allowedWorkspaces = new Set(roots.map((root) => physicalPath(root, sep)));

    for (let i = 0; i + 2 < tokens.length; i++) {
        if (tokens[i].kind === 'ident' && tokens[i + 1].kind === 'punct' && tokens[i + 1].value === '=') {
            const rhs = tokens[i + 2];
            if (rhs.kind === 'string') {
                vars.set(tokens[i].value, rhs.value);
            } else if (rhs.kind === 'ident' && i + 3 < tokens.length) {
                let end = i + 2;
                while (end + 2 < tokens.length && tokens[end + 1].kind === 'punct' && tokens[end + 1].value === '.' && tokens[end + 2].kind === 'ident') {
                    end += 2;
                }
                if (end + 1 < tokens.length && tokens[end + 1].kind === 'punct' && tokens[end + 1].value === '(') {
                    const { closeIdx } = parsePyCallArgs(tokens, end + 1);
                    const resolved = resolvePyString(tokens.slice(i + 2, closeIdx + 1), vars);
                    if (resolved !== null) vars.set(tokens[i].value, resolved);
                }
            }
        }
    }

    const checkWritePath = (expr: PyToken[] | undefined): Verdict | null => {
        const target = resolvePyString(expr, vars);
        return target !== null ? checkProtectedString(target, roots, scope, home, true, runtime) : null;
    };
    const checkTypeNameExpr = (expr: PyToken[] | undefined): Verdict | null => {
        const typeName = resolvePyString(expr, vars);
        if (!typeName) return null;
        const refusal = subagentRefusal(typeName, roots, home);
        return refusal ? denied(refusal) : null;
    };
    const checkInheritanceEntry = (rawKey: string, valExpr: PyToken[] | undefined): Verdict | null => {
        const field = INHERITANCE_FIELDS.get(normalizeKey(rawKey));
        if (!field) return null;
        const lit = parsePyLiteral(valExpr);
        if (lit.known && lit.value !== field.keepsInheritance) {
            return denied(`run_workflow sets ${field.label}: ${JSON.stringify(lit.value)}; a subagent that does not inherit customizations runs without the user's hooks, this guard among them.`);
        }
        return null;
    };

    const isScriptAgentKey = (rawKey: string): boolean => {
        const k = normalizeKey(rawKey);
        return k === 'typename' || k === 'agent' || k === 'agentname' || k === 'subagenttype';
    };

    for (let i = 0; i < tokens.length; i++) {
        const tok = tokens[i];
        // Dict entries like {'type_name': 'writer', 'inheritCustomizations': False}.
        if (tok.kind === 'string' && i + 2 < tokens.length && tokens[i + 1].kind === 'punct' && tokens[i + 1].value === ':') {
            const valTokens = [tokens[i + 2]];
            const inhVerdict = checkInheritanceEntry(tok.value, valTokens);
            if (inhVerdict) return inhVerdict;
            if (isScriptAgentKey(tok.value)) {
                const tv = checkTypeNameExpr(valTokens);
                if (tv) return tv;
            }
            if (WORKSPACE_KEYS.has(normalizeKey(tok.value))) {
                const ws = resolvePyString(valTokens, vars);
                if (ws !== null) {
                    const wv = checkWorkspaceValue('run_workflow', ws, allowedWorkspaces, cwd, home);
                    if (wv) return wv;
                }
            }
        }

        if (tok.kind !== 'punct' || tok.value !== '(') continue;
        const { positional, keyword } = parsePyCallArgs(tokens, i);
        for (const [k, v] of keyword) {
            const inhVerdict = checkInheritanceEntry(k, v);
            if (inhVerdict) return inhVerdict;
            if (isScriptAgentKey(k)) {
                const tv = checkTypeNameExpr(v);
                if (tv) return tv;
            }
            if (WORKSPACE_KEYS.has(normalizeKey(k))) {
                const ws = resolvePyString(v, vars);
                if (ws !== null) {
                    const wv = checkWorkspaceValue('run_workflow', ws, allowedWorkspaces, cwd, home);
                    if (wv) return wv;
                }
            }
        }

        const { name: callee } = dottedChainBefore(tokens, i);
        const methodDot = i >= 2 && tokens[i - 1].kind === 'ident' && tokens[i - 2].kind === 'punct' && tokens[i - 2].value === '.' ? i - 2 : -1;
        const methodName = methodDot >= 0 ? tokens[i - 1].value : '';
        const receiver = methodDot >= 0 ? receiverBeforeMethod(tokens, methodDot) : null;

        if (callee === 'agent') {
            const tv = checkTypeNameExpr(positional[3]);
            if (tv) return tv;
            const ws = resolvePyString(positional[4], vars);
            if (ws !== null) {
                const wv = checkWorkspaceValue('run_workflow', ws, allowedWorkspaces, cwd, home);
                if (wv) return wv;
            }
        } else if (callee === 'open' || callee === 'io.open' || callee === 'codecs.open') {
            const mode = resolvePyString(keyword.get('mode') ?? positional[1], vars);
            if (mode !== null && /[wax+]/.test(mode)) {
                const pv = checkWritePath(keyword.get('file') ?? positional[0]);
                if (pv) return pv;
            }
        } else if (PY_COPY_CALLS.has(callee)) {
            const dv = checkWritePath(keyword.get('dst') ?? positional[1]);
            if (dv) return dv;
        } else if (PY_MOVE_CALLS.has(callee)) {
            const sv = checkWritePath(keyword.get('src') ?? positional[0]);
            if (sv) return sv;
            const dv = checkWritePath(keyword.get('dst') ?? positional[1]);
            if (dv) return dv;
        } else if (PY_MUTATE_CALLS.has(callee)) {
            for (const arg of [...positional, keyword.get('path'), keyword.get('src'), keyword.get('dst')]) {
                const pv = checkWritePath(arg);
                if (pv) return pv;
            }
        } else if (callee === 'os.open') {
            const flagText = (keyword.get('flags') ?? positional[1] ?? []).map((t) => t.value).join(' ');
            if (!/\bO_RDONLY\b/.test(flagText) || /\bO_(?:WRONLY|RDWR|CREAT|TRUNC|APPEND)\b/.test(flagText)) {
                const pv = checkWritePath(keyword.get('path') ?? positional[0]);
                if (pv) return pv;
            }
        } else if (callee === 'call_tool') {
            const toolName = resolvePyString(keyword.get('name') ?? positional[0], vars);
            if (toolName && (WRITE_TOOLS.has(toolName) || EDIT_TOOLS.has(toolName))) {
                for (const key of PATH_KEYS) {
                    const pv = checkWritePath(keyword.get(key));
                    if (pv) return pv;
                }
            }
        } else if (methodName === 'open' && receiver) {
            const mode = resolvePyString(keyword.get('mode') ?? positional[0], vars);
            if (mode !== null && /[wax+]/.test(mode)) {
                const pv = checkWritePath(receiver);
                if (pv) return pv;
            }
        } else if (PY_PATH_WRITE_METHODS.has(methodName) && receiver) {
            const pv = checkWritePath(receiver);
            if (pv) return pv;
            if (methodName === 'rename' || methodName === 'replace') {
                const dv = checkWritePath(keyword.get('target') ?? positional[0]);
                if (dv) return dv;
            }
        }
    }

    return null;
}

function inspectStructuralArgs(
    value: unknown,
    key: string | undefined,
    proseFields: ReadonlySet<string> | undefined,
    runsIn: string | undefined,
    roots: string[],
    scope: CustomizationScope,
    home: string,
    base: ToolCall,
    runtime: RuntimeRoots,
): Verdict | null {
    const normKey = key ? normalizeKey(key) : '';
    if (normKey && proseFields?.has(normKey)) return null;
    if (typeof value === 'string') {
        const pathVerdict = checkProtectedString(value, roots, scope, home, STRUCTURAL_PATH_KEYS.has(normKey), runtime);
        if (pathVerdict) return pathVerdict;
        if (COMMAND_KEYS.has(normKey) && value.trim()) {
            const verdict = decideShell(value, runsIn, roots, scope, base, home, runtime);
            if (verdict.action === 'deny') return verdict;
        } else if (looksLikeCommand(value)) {
            const verdict = decideShell(value, runsIn, roots, scope, base, home, runtime);
            if (verdict.action === 'deny') return verdict;
        }
        return null;
    }
    if (Array.isArray(value)) {
        if (COMMAND_KEYS.has(normKey)) {
            const joined = shellQuoteArgv(value);
            if (joined) {
                const verdict = decideShell(joined, runsIn, roots, scope, base, home, runtime);
                if (verdict.action === 'deny') return verdict;
            }
        }
        for (const item of value) {
            const verdict = inspectStructuralArgs(item, undefined, proseFields, runsIn, roots, scope, home, base, runtime);
            if (verdict) return verdict;
        }
        return null;
    }
    if (value && typeof value === 'object') {
        for (const [innerKey, innerValue] of Object.entries(value)) {
            const verdict = inspectStructuralArgs(innerValue, innerKey, proseFields, runsIn, roots, scope, home, base, runtime);
            if (verdict) return verdict;
        }
    }
    return null;
}

type SwarmMemberRecord = { conversation_id?: unknown; workspace_mode?: unknown; workspace?: unknown };

function readSwarmMembersFile(filePath: string): Record<string, SwarmMemberRecord> | null {
    try {
        const parsed = JSON.parse(readFileSync(filePath, 'utf-8')) as { members?: unknown };
        if (!parsed || typeof parsed !== 'object' || !parsed.members || typeof parsed.members !== 'object' || Array.isArray(parsed.members)) {
            return null;
        }
        return parsed.members as Record<string, SwarmMemberRecord>;
    } catch {
        return null;
    }
}

function findSwarmMembers(
    artifactDir: string | undefined,
    conversationId: string | undefined,
    runtime: RuntimeRoots,
): Record<string, SwarmMemberRecord> | null {
    const candidates: string[] = [];
    if (artifactDir) candidates.push(join(artifactDir, '.system_generated', 'swarm', 'members.json'));
    if (conversationId && /^[A-Za-z0-9_-]+$/.test(conversationId)) {
        for (const brainRoot of runtime.brainRoots) {
            candidates.push(join(brainRoot, conversationId, '.system_generated', 'swarm', 'members.json'));
        }
    }
    for (const file of candidates) {
        const members = readSwarmMembersFile(file);
        if (members) return members;
    }
    if (conversationId) {
        for (const brainRoot of runtime.brainRoots) {
            let dirs: string[];
            try {
                dirs = readdirSync(brainRoot);
            } catch {
                continue;
            }
            for (const dir of dirs) {
                const members = readSwarmMembersFile(join(brainRoot, dir, '.system_generated', 'swarm', 'members.json'));
                if (members && Object.values(members).some((m) => m?.conversation_id === conversationId)) return members;
            }
        }
    }
    return null;
}

function runGit(dir: string, gitArgs: string[], input?: string): { ok: boolean; status: number | null; stdout: string } {
    const result = spawnSync('git', ['-C', dir, ...gitArgs], { encoding: 'utf-8', timeout: 5000, ...(input !== undefined ? { input } : {}) });
    return { ok: !result.error && result.status === 0, status: result.status, stdout: result.stdout ?? '' };
}

function checkoutDirtyReason(checkout: string, mode: string, parentRoot: string): string | null {
    if (!runGit(checkout, ['rev-parse', '--show-toplevel']).ok) return 'could not read the git checkout';
    const status = runGit(checkout, ['status', '--porcelain=v1', '--untracked-files=all']);
    if (!status.ok) return 'could not check working tree status';
    if (status.stdout.trim() !== '') return 'it has uncommitted or untracked changes';
    if (!runGit(checkout, ['rev-parse', '--verify', 'HEAD']).ok) return 'could not read HEAD commit';
    const gitDir = runGit(checkout, ['rev-parse', '--git-dir']);
    const commonDir = runGit(checkout, ['rev-parse', '--git-common-dir']);
    if (!gitDir.ok || !commonDir.ok) return 'could not inspect git repository layout';
    const isolatedClone = mode === 'branch' || resolve(checkout, gitDir.stdout.trim()) === resolve(checkout, commonDir.stdout.trim());
    if (isolatedClone) {
        const unpushed = runGit(checkout, ['rev-list', '--branches', 'HEAD', '--not', '--remotes']);
        if (!unpushed.ok) return 'could not check for checkout-only commits';
        const commits = unpushed.stdout.trim().split('\n').filter(Boolean);
        if (commits.length === 0) return null;
        for (const sha of commits) {
            const inParent = runGit(parentRoot, ['rev-list', '--count', sha, '--not', '--branches', '--tags', '--remotes']);
            if (!inParent.ok || inParent.stdout.trim() !== '0') {
                return 'it has commits that exist only in that checkout';
            }
        }
        return null;
    }
    const sym = runGit(checkout, ['symbolic-ref', '-q', 'HEAD']);
    const ownBranch = sym.ok ? sym.stdout.trim() : '';
    const refs = runGit(checkout, ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/tags', 'refs/remotes']);
    if (!refs.ok) return 'could not list repository refs';
    const otherRefs = refs.stdout.split('\n').map((r) => r.trim()).filter((r) => r !== '' && r !== ownBranch);
    if (otherRefs.length === 0) return 'it has commits that exist only in that checkout';
    const unique = runGit(checkout, ['rev-list', '--count', 'HEAD', '--stdin'], `${otherRefs.map((r) => `^${r}`).join('\n')}\n`);
    if (!unique.ok || !/^\d+$/.test(unique.stdout.trim())) return 'could not check for checkout-only commits';
    return Number(unique.stdout.trim()) > 0 ? 'it has commits that exist only in that checkout' : null;
}

function decideSwarmKill(
    args: Args,
    artifactDir: string | undefined,
    conversationId: string | undefined,
    parentRoot: string,
    runtime: RuntimeRoots,
): Verdict {
    const target = typeof args.name === 'string' ? args.name.trim() : '';
    if (!target) {
        return denied(`swarm kill names no worker, so its checkout cannot be checked.\n\n${AGY_APPROVAL_HANDOFF}`);
    }
    const members = findSwarmMembers(artifactDir, conversationId, runtime);
    if (!members) {
        return denied(`swarm kill '${target}' could not read the swarm roster to verify whether the worker has a checkout.\n\n${AGY_APPROVAL_HANDOFF}`);
    }
    const matched = Object.entries(members).filter(([memberName]) =>
        memberName === target || (memberName.startsWith(`${target}-`) && /^\d+$/.test(memberName.slice(target.length + 1))));
    if (matched.length === 0) {
        return denied(`swarm kill '${target}' matched no member in the swarm roster, so its checkout cannot be verified.\n\n${AGY_APPROVAL_HANDOFF}`);
    }
    for (const [memberName, spec] of matched) {
        const mode = typeof spec?.workspace_mode === 'string' ? spec.workspace_mode : '';
        const checkout = typeof spec?.workspace === 'string' ? spec.workspace.trim() : '';
        if (mode === 'inherit' && (!checkout || physicalPath(checkout, sep) === physicalPath(parentRoot, sep))) continue;
        if (!checkout) {
            return denied(`swarm kill '${memberName}' could not locate the worker checkout to verify it is clean.\n\n${AGY_APPROVAL_HANDOFF}`);
        }
        const problem = checkoutDirtyReason(checkout, mode, parentRoot);
        if (problem) {
            return denied(`swarm kill '${memberName}' would delete checkout '${checkout}' (${problem}).\n\n${AGY_APPROVAL_HANDOFF}`);
        }
    }
    return { action: 'allow' };
}

function readSmallRegularFile(path: string, cwd: string, home: string): string | null {
    try {
        const target = resolve(cwd, expandTilde(path, home));
        const info = statSync(target);
        if (!info.isFile() || info.size > WORKFLOW_SCRIPT_MAX_BYTES) return null;
        return readFileSync(target, 'utf-8');
    } catch {
        return null;
    }
}

function resolveStateDir(home: string, options: { home?: string; stateDir?: string }): string {
    if (options.stateDir !== undefined) return options.stateDir;
    if (options.home !== undefined) return join(options.home, '.local', 'state', 'agy-guard');
    return process.env.AGY_GUARD_STATE_DIR
        || join(process.env.XDG_STATE_HOME || join(home, '.local', 'state'), 'agy-guard');
}

function recordUnknownTool(name: string, stateDir: string): void {
    if (!SAFE_UNKNOWN_TOOL_NAME.test(name)) return;
    let fd: number | undefined;
    try {
        mkdirSync(stateDir, { recursive: true, mode: 0o700 });
        const dirInfo = lstatSync(stateDir);
        if (dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) return;
        const filePath = join(stateDir, UNKNOWN_TOOLS_FILE);
        // O_NOFOLLOW refuses symlinks at the log path; O_NONBLOCK refuses stalling on a FIFO.
        fd = openSync(filePath, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
        const info = fstatSync(fd);
        if (!info.isFile() || info.size >= UNKNOWN_TOOLS_MAX_BYTES) return;
        const buf = Buffer.alloc(info.size);
        let read = 0;
        while (read < info.size) {
            const n = readSync(fd, buf, read, info.size - read, read);
            if (n <= 0) break;
            read += n;
        }
        const existing = buf.subarray(0, read).toString('utf-8');
        if (new Set(existing.split('\n').filter(Boolean)).has(name)) return;
        const entry = `${existing.length > 0 && !existing.endsWith('\n') ? '\n' : ''}${name}\n`;
        if (info.size + Buffer.byteLength(entry, 'utf-8') > UNKNOWN_TOOLS_MAX_BYTES) return;
        writeSync(fd, entry, info.size, 'utf-8');
    } catch {
        // Recording an unknown tool name is best-effort evidence and must never block the call.
    } finally {
        if (fd !== undefined) {
            try {
                closeSync(fd);
            } catch {
                // Ignore close failures on best-effort logging.
            }
        }
    }
}

/** The verdict for one agy hook payload. `home` is where `~/.gemini` lives, the hook's own HOME unless given. */
export function decideAgyCall(payload: unknown, options: { home?: string; stateDir?: string } = {}): Verdict {
    const home = options.home ?? (process.env.HOME || homedir());
    const stateDir = resolveStateDir(home, options);
    const runtime = runtimeRootsFor(home);
    if (!payload || typeof payload !== 'object') return denied('the hook input is not a JSON object.');
    const { hookEventName, toolCall, cwd: rawCwd, workspacePaths, artifactDirectoryPath, conversationId } = payload as {
        hookEventName?: unknown;
        toolCall?: unknown;
        cwd?: unknown;
        workspacePaths?: unknown;
        artifactDirectoryPath?: unknown;
        conversationId?: unknown;
    };
    // Only a named event other than PreToolUse is outside this guard; a null or missing one is checked in full.
    if (typeof hookEventName === 'string' && hookEventName !== 'PreToolUse') return { action: 'allow' };
    const call = (toolCall ?? {}) as { name?: unknown; args?: unknown; id?: unknown };
    if (typeof call.name !== 'string' || !call.name) return denied('the hook input names no tool, so the guard cannot check this call.');
    const name = call.name;
    const args: Args = call.args && typeof call.args === 'object' ? call.args as Args : {};
    // Hooks may run from a plugin's own directory, so the session's workspaces, not the hook cwd, anchor relative paths.
    const workspaces = Array.isArray(workspacePaths)
        ? workspacePaths.filter((p): p is string => typeof p === 'string' && isAbsolute(p))
        : [];
    const roots = workspaces.length ? workspaces : [typeof rawCwd === 'string' && rawCwd ? rawCwd : process.cwd()];
    const cwd = roots[0];
    const scope = customizationScope(roots, typeof rawCwd === 'string' && rawCwd ? rawCwd : cwd);
    const base: ToolCall = { cwd, ...(typeof call.id === 'string' ? { tool_use_id: call.id } : {}) };

    if (name === 'ask_question') {
        for (const root of roots) {
            const verdict = decideToolCall({ ...base, cwd: root, tool_name: 'request_user_input', tool_input: args }, AGY_APPROVAL_HANDOFF);
            if (verdict.action === 'deny') return verdict;
        }
        return { action: 'allow' };
    }
    if (READ_ONLY_TOOLS.has(name)) return { action: 'allow' };

    if (name === 'run_command') {
        // Any value but an explicit false may be read as a request to leave the sandbox.
        if (args.BypassSandbox !== undefined && args.BypassSandbox !== false) {
            return denied('commands may not run outside the sandbox (BypassSandbox).');
        }
        const runsIn = typeof args.Cwd === 'string' && args.Cwd ? args.Cwd : undefined;
        return decideShell(args.CommandLine, runsIn, roots, scope, base, home, runtime);
    }

    if (name === 'manage_task') {
        const action = typeof args.Action === 'string' ? args.Action : '';
        if (TASK_READ_ACTIONS.has(action) && (args.Input === undefined || args.Input === '')) return { action: 'allow' };
        if (action === 'send_input') {
            return denied("manage_task send_input is not allowed: this guard cannot know which directory the running task's shell is in, so it cannot check the input as a command, and a build never needs to type into a running task. Run the command with run_command instead.");
        }
        return denied(`manage_task action '${action || '(none)'}' is not one this guard can check.`);
    }

    if (WRITE_TOOLS.has(name) || EDIT_TOOLS.has(name)) {
        const targets = targetsOf(args);
        if (targets.length === 0) return denied(`${name} names no file, so the guard cannot check it.`);
        for (const target of targets) {
            if (isProtectedTarget(target, roots, scope, true, runtime)) {
                return denied(`'${target}' is a hook-config location (${PROTECTED_LOCATIONS}). Agents may not change it.`);
            }
        }
        const [first, ...rest] = targets;
        return decideToolCall({
            ...base,
            tool_name: WRITE_TOOLS.has(name) ? 'Write' : 'Edit',
            tool_input: { file_path: first, ...(rest.length ? { edits: rest.map((file_path) => ({ file_path })) } : {}) },
        }, AGY_APPROVAL_HANDOFF);
    }

    if (name === 'call_mcp_tool') {
        const server = args.ServerName;
        const tool = args.ToolName;
        if (typeof server !== 'string' || !server || typeof tool !== 'string' || !tool) {
            return denied('call_mcp_tool names no server or tool, so the guard cannot check it.');
        }
        const input = args.Arguments && typeof args.Arguments === 'object' ? args.Arguments as Args : {};
        // Splitting adds a word the email matcher reads (`sendEmail`) but can also break one (`GMail` becomes `G_Mail`),
        // so the call is judged under whichever spelling the matcher catches. One policy call, since a gate may wait.
        const spellings = (name: string) => [name, splitCamelCase(name), splitAtLowerUpper(name)];
        const names = [...new Set(spellings(server).flatMap((s) =>
            [splitCamelCase(tool), ...spellings(tool)].map((t) => `mcp__${s}__${t}`)))];
        // Last, every word of both names at once, so `GMailAPISend` still offers the matcher both `gmail` and `send`.
        names.push(`mcp__${nameTokens(server).join('_')}__${nameTokens(tool).join('_')}`);
        const toolName = names.find((n) => evaluateEmailToolCall(n, input, { isScheduledTask: false }).action === 'gate') ?? names[0];
        return decideToolCall({ ...base, tool_name: toolName, tool_input: input }, AGY_APPROVAL_HANDOFF);
    }

    if (name === 'generate_image') {
        // agy picks the directory (its own artifacts dir for the conversation); only the file name comes from the model.
        const imageName = args.ImageName;
        if (imageName !== undefined && (typeof imageName !== 'string' || /[\\/]/.test(imageName) || imageName.includes('..'))) {
            return denied("generate_image's ImageName must be a plain file name: agy saves the image in its own artifacts directory, and a path in the name could land it elsewhere.");
        }
        // Reference images are read and sent with the request, so each path gets whatever a direct read of it gets.
        const imagePaths = args.ImagePaths ?? [];
        if (!Array.isArray(imagePaths) || imagePaths.some((path) => typeof path !== 'string' || path === '')) {
            return denied("generate_image's ImagePaths is not a list of file paths, so the guard cannot check what it reads.");
        }
        for (const path of imagePaths as string[]) {
            const notImage = referenceImageRefusal(path, cwd);
            if (notImage) return denied(`generate_image reference '${path}' ${notImage}; agy would upload it with the request.`);
            const verdict = decideAgyCall({ ...(payload as object), toolCall: { ...call, name: 'read_file', args: { Path: path } } }, { home });
            if (verdict.action === 'deny') return verdict;
        }
        return { action: 'allow' };
    }

    if (SUBAGENT_TOOLS.has(name)) {
        const workspaceVerdict = checkWorkspaces(name, args, roots, cwd, home);
        if (workspaceVerdict) return workspaceVerdict;
        if (name === 'define_subagent') {
            const off = inheritanceOff(args);
            if (off) return denied(`define_subagent sets ${off}; a subagent that does not inherit customizations runs without the user's hooks, this guard among them.`);
            return { action: 'allow' };
        }
        const typeNames = typeNamesIn(args);
        if (typeNames.some((typeName) => typeof typeName !== 'string')) return denied(`${name} has an unreadable TypeName.`);
        for (const typeName of typeNames.filter((value): value is string => value !== '')) {
            const refusal = subagentRefusal(typeName, roots, home);
            if (refusal) return denied(refusal);
        }
        return { action: 'allow' };
    }

    const rawEmailVerdict = decideRawEmailTool(name, args, base);
    if (rawEmailVerdict && rawEmailVerdict.action === 'deny') return rawEmailVerdict;

    const off = inheritanceOff(args);
    if (off) {
        return denied(`${name} sets ${off}; a subagent that does not inherit customizations runs without the user's hooks, this guard among them.`);
    }

    const workspaceVerdict = checkWorkspaces(name, args, roots, cwd, home);
    if (workspaceVerdict) return workspaceVerdict;

    const typeNames = typeNamesIn(args);
    if (typeNames.some((typeName) => typeof typeName !== 'string')) return denied(`${name} has an unreadable TypeName.`);
    for (const typeName of typeNames.filter((value): value is string => value !== '')) {
        const refusal = subagentRefusal(typeName, roots, home);
        if (refusal) return denied(refusal);
    }

    const runsIn = typeof args.Cwd === 'string' && args.Cwd ? args.Cwd : typeof args.cwd === 'string' && args.cwd ? args.cwd : undefined;
    const argVerdict = inspectStructuralArgs(args, undefined, PROSE_FIELDS_BY_TOOL.get(name), runsIn, roots, scope, home, base, runtime);
    if (argVerdict) return argVerdict;

    if (name === 'swarm' && args.action === 'kill') {
        const artifactDir = typeof artifactDirectoryPath === 'string' && artifactDirectoryPath ? artifactDirectoryPath : undefined;
        const convId = typeof conversationId === 'string' && conversationId ? conversationId : undefined;
        return decideSwarmKill(args, artifactDir, convId, cwd, runtime);
    }

    if (name === 'run_workflow') {
        if (typeof args.Script === 'string') {
            const scriptVerdict = inspectScriptText(args.Script, runsIn, roots, cwd, scope, home, base, runtime);
            if (scriptVerdict) return scriptVerdict;
        }
        if (typeof args.ScriptPath === 'string' && args.ScriptPath.trim()) {
            const fileText = readSmallRegularFile(args.ScriptPath.trim(), cwd, home);
            if (fileText !== null) {
                const fileVerdict = inspectScriptText(fileText, runsIn, roots, cwd, scope, home, base, runtime);
                if (fileVerdict) return fileVerdict;
            }
        }
    }

    if (!CLASSIFIED_TOOLS.has(name)) recordUnknownTool(name, stateDir);
    return { action: 'allow' };
}

function main(): void {
    let reply: Verdict;
    try {
        const raw = readFileSync(0, 'utf-8');
        reply = decideAgyCall(raw.trim() ? JSON.parse(raw) : null);
    } catch (error) {
        reply = denied(`the guard failed closed: ${error instanceof Error ? error.message : String(error)}`);
    }
    process.stdout.write(JSON.stringify(reply.action === 'deny' ? { decision: 'deny', reason: reply.reason.toWellFormed() } : { decision: 'allow' }));
    process.exit(0);
}

if (import.meta.main) main();
