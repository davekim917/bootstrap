/**
 * Shared decision logic for the file-protection guard. No stdin, no
 * process.exit, no self-execution at import time; the only I/O is resolving
 * paths against the checkout this copy runs from.
 *
 * This is the SINGLE SOURCE OF TRUTH for "which edit targets are protected".
 * Each runtime ships a thin adapter that owns its own I/O surface and reuses
 * this core, so they can never drift:
 *   - Claude:   file-protection.ts          (Edit|MultiEdit|Write PreToolUse hook, exit 2)
 *   - OpenCode: opencode-guard.ts           (tool.execute.before on edit/write → throw)
 *   - Codex:    codex-hooks/runner.ts        (Edit/apply_patch PreToolUse → deny decision)
 *
 * An edit tool whose input yields no target path is blocked: a renamed argument
 * must not turn into an unguarded write.
 *
 * Vendored into workflow-agents by scripts/vendor-guards.mjs (--check gated).
 */

import { existsSync, readFileSync, readlinkSync, realpathSync } from 'fs';
import { homedir, userInfo } from 'os';
import { dirname, join, posix } from 'path';
import { fileURLToPath } from 'url';

// Explicitly allowed files (template files that look like protected ones).
// Checked BEFORE the protected patterns.
export const ALLOWED_FILES = [
    '.env.example',
    '.env.sample',
    '.env.template',
    '.gitignore',
    '.dockerignore',
];

// A gate's own settings, which its owner edits: a lab scope names the org whose LAB-* repos skip destructive-command
// approval in lab sessions, a dev scope the Snowflake connections that skip it everywhere, and the merge scope, send
// scope and response secrets what a gate refuses. A gate with no file refuses nothing, so removing one loosens it.
export const GATE_SETTING_FILES = [
    'lab-scope.local.json',
    'dev-scope.local.json',
    'merge-scope.local.json',
    'send-scope.local.json',
    'response-secrets.local.json',
];

// Protected path segments — block if the path contains any of these.
export const PROTECTED_SEGMENTS = [
    '.git/',
    '.git\\', // Windows-style
    'package-lock.json',
    'yarn.lock',
    'pnpm-lock.yaml',
    '.env',
    '.env.local',
    '.env.production',
    '.env.development',
    // The public-boundary allowlist exempts values from the leak scan, and its
    // baseline sets how many flagged lines each file may hold.
    '.public-boundary-allowlist.json',
    '.public-boundary-baseline.json',
    ...GATE_SETTING_FILES,
];

// Protected glob patterns (IaC state/config). Match path segments rather than
// only repo-relative paths so absolute and Windows-style tool inputs cannot
// bypass the guard.
export const PROTECTED_GLOBS = [/(?:^|\/)infra\/terraform\//, /(?:^|\/)terraform\//];

/** Edit-tool names across runtimes (Claude / OpenCode / Codex). */
export const EDIT_TOOLS = new Set([
    'Edit',
    'MultiEdit',
    'Write', // Claude
    'edit',
    'write',
    'write_file',
    'create_file', // OpenCode / generic
    'apply_patch', // Codex
]);

// .git is a directory in a clone and a file in a linked worktree; either way
// nothing under it is a template, so it is checked before the allowlist.
const GIT_METADATA = /(?:^|\/)\.git(?:\/|$)/;

/**
 * `path` as the writer resolves it: against `cwd` when relative, with `.`
 * and `..` collapsed. Symlinks are not followed.
 */
export function normalizeEditPath(path: string, cwd?: string): string {
    const p = path.replace(/\\/g, '/');
    const absolute = p.startsWith('/') || /^[A-Za-z]:\//.test(p);
    return posix.normalize(cwd && !absolute ? `${cwd.replace(/\\/g, '/')}/${p}` : p);
}

// Linux opens no path longer than this, so a longer one names no file.
const PATH_MAX = 4096;

/** `path` with a leading ~ or $HOME read as the home directory, as the shell reads it. */
export function expandHome(path: string): string {
    const home = process.env.HOME || homedir();
    return path.replace(/^(?:~([\w.-]*)|\$HOME|\$\{HOME\})(?=\/|$)/, (whole, user?: string) => (!user || user === (process.env.USER || userInfo().username) ? home : whole));
}

// Linux follows at most this many symlinks in one path.
const SYMLINK_MAX = 40;

/** `path` with the symlinks of its existing part resolved, a link to a file not made yet included. */
export function realTarget(path: string, hops = 0): string {
    if (path.length > PATH_MAX) return path;
    const parts = path.split('/').filter(Boolean);
    let real = '/';
    for (const [i, part] of parts.entries()) {
        try {
            real = realpathSync(join(real, part));
        } catch {
            let link: string;
            try {
                link = readlinkSync(join(real, part));
            } catch {
                return join(real, ...parts.slice(i));
            }
            if (hops >= SYMLINK_MAX) return join(real, ...parts.slice(i));
            return realTarget(posix.resolve(real, link, ...parts.slice(i + 1)), hops + 1);
        }
    }
    return real;
}

/** The checkouts an edit must not reach, and why the guard can't name one it must, when it can't. */
export interface GuardRoots {
    roots: string[];
    unread?: string;
}

/**
 * The directory the marketplace of the installed copy at `here` reads from, as the runtime that installed it records it:
 * null when no record names a directory on this machine, a reason when one does and can't be used.
 */
function marketplaceSource(here: string): { source: string } | { unread: string } | null {
    const cache = /^(.*)\/plugins\/cache\/([^/]+)\//.exec(here);
    if (!cache) return null;
    const [, home, name] = cache;
    const records: Array<[string, (text: string) => unknown]> = [
        // Claude records the directory each marketplace is kept in, a clone included; a record without one can't be read.
        [join(home, 'plugins', 'known_marketplaces.json'), text => {
            const entry = JSON.parse(text)[name];
            return entry === undefined ? undefined : typeof entry?.installLocation === 'string' ? entry.installLocation : null;
        }],
        // Codex records a local source as a path and a git source as its URL, which leaves no checkout here.
        [join(home, 'config.toml'), text => {
            const entry = (globalThis as any).Bun.TOML.parse(text).marketplaces?.[name];
            if (entry === undefined) return undefined;
            if (entry.source_type !== undefined && entry.source_type !== 'local') return undefined;
            if (entry.source_type === 'local') return typeof entry.source === 'string' ? entry.source : null;
            if (typeof entry.source === 'string' && /^file:/i.test(entry.source)) return null;
            return typeof entry.source === 'string' && !/^[a-z][\w+.-]*:\/\//i.test(entry.source) ? entry.source : undefined;
        }],
    ];
    for (const [file, read] of records) {
        if (!existsSync(file)) continue;
        let source: unknown;
        try {
            source = read(readFileSync(file, 'utf8'));
        } catch {
            return { unread: `${file} can't be read` };
        }
        if (source === undefined) continue;
        if (typeof source !== 'string' || !source.startsWith('/')) return { unread: `${file} names this marketplace without an absolute directory` };
        if (!existsSync(join(source, '.claude-plugin', 'marketplace.json'))) return { unread: `${file} names ${source}, which holds no marketplace` };
        return { source: realTarget(source) };
    }
    return null;
}

/** The checkout the guard in `here` runs from, or its installed copy and the checkout that was installed from. */
export function guardRoots(here: string): GuardRoots {
    for (let dir = here; dir !== dirname(dir); dir = dirname(dir)) {
        if (existsSync(join(dir, '.claude-plugin', 'marketplace.json'))) return { roots: [dir] };
    }
    const copy = dirname(dirname(here));
    const found = marketplaceSource(here);
    if (found && 'unread' in found) return { roots: [copy], unread: found.unread };
    return { roots: found ? [copy, found.source] : [copy] };
}

export const GUARD_ROOTS = guardRoots(dirname(realTarget(fileURLToPath(import.meta.url))));

// The owner's settings at the checkout's root, which git ignores; PROTECTED_SEGMENTS names the ones agents may not edit.
const OWNER_LOCAL_FILE = /^[\w-]+\.local\.json[^/]*$/;

/** Whether an edit to the resolved path may change the guard that is judging it. */
function isLiveGuardPath(resolved: string, guard: GuardRoots): boolean {
    if (!resolved.startsWith('/')) return false;
    if (guard.unread) return true;
    const paths = [resolved, realTarget(resolved)];
    return guard.roots.some(root => paths.some(p => p === root || (p.startsWith(`${root}/`) && !OWNER_LOCAL_FILE.test(p.slice(root.length + 1)))));
}

/** Why an edit to `path`, which isProtectedEditPath refuses, is refused. */
export function editRefusal(path: string, cwd?: string, guard = GUARD_ROOTS): string {
    path = expandHome(path);
    if (guard.unread && normalizeEditPath(path, cwd).startsWith('/')) {
        return `file-protection — '${path}'. The guard can't tell which checkout it was installed from (${guard.unread}), so it refuses edits until that is fixed.`;
    }
    return isLiveGuardPath(normalizeEditPath(path, cwd), guard)
        ? `file-protection — '${path}'. This is the live guard or its source. Edit a worktree and open a PR.`
        : `file-protection — '${path}' is protected from automated edits.`;
}

/**
 * Returns true if an edit to `path` should be blocked. `cwd` places a
 * relative path for the directory rules (.git, terraform) only: the name rules
 * match substrings, so a working directory such as `.envs/` must not block
 * every file under it.
 */
export function isProtectedEditPath(path: string, cwd?: string, guard = GUARD_ROOTS): boolean {
    if (!path) return false;

    const normalizedPath = normalizeEditPath(expandHome(path));
    const resolvedPath = cwd ? normalizeEditPath(expandHome(path), cwd) : normalizedPath;
    if (GIT_METADATA.test(resolvedPath) || isLiveGuardPath(resolvedPath, guard)) return true;
    // A symlink writes where it points: the file it reaches is judged by its own name.
    const real = resolvedPath.startsWith('/') ? realTarget(resolvedPath) : resolvedPath;
    const linked = real !== resolvedPath ? real : null;
    if (linked && GIT_METADATA.test(linked)) return true;
    const names = linked ? [normalizedPath, linked.slice(linked.lastIndexOf('/'))] : [normalizedPath];

    // Allowlist first (template files that look like protected files).
    if (names.every(name => ALLOWED_FILES.some(allowed => name.endsWith(allowed)))) return false;
    // Segment-contains.
    for (const segment of PROTECTED_SEGMENTS) {
        if (names.some(name => name.includes(segment.replace(/\\/g, '/')))) return true;
    }
    // Glob patterns.
    for (const pattern of PROTECTED_GLOBS) {
        if (pattern.test(resolvedPath) || (linked && pattern.test(linked))) return true;
    }
    return false;
}

// Both runtimes split on \n alone and trim the path's ends, so a \r inside a
// path stays in it. Inside an Update hunk a header must start at column 0 (a
// line starting with a space is context); elsewhere Codex trims leading
// whitespace first, while OpenCode reads column 0 in every state, so the guard
// takes the looser of the two. OpenCode accepts no space after the colon.
// "Move to" names the file an update is written to.
const PATCH_HEADER = /^\*\*\* (Add File|Update File|Delete File|Move to):([\s\S]*)$/;

/** Extract file paths from the `apply_patch` envelope format (Codex and OpenCode). */
export function filePathsFromPatch(text: unknown): string[] {
    if (typeof text !== 'string') return [];
    const paths: string[] = [];
    let inUpdate = false;
    for (const line of text.split('\n')) {
        const m: RegExpMatchArray | null = (inUpdate ? line.trimEnd() : line.trim()).match(PATCH_HEADER);
        if (!m) continue;
        const path = m[2].trim();
        if (path) paths.push(path);
        if (m[1] !== 'Move to') inUpdate = m[1] === 'Update File';
    }
    return paths;
}

/**
 * Where each runtime puts an apply_patch envelope: OpenCode `patchText`, the
 * Codex PreToolUse hook `command`, older/generic shapes `patch`/`diff`/`input`.
 */
const PATCH_KEYS = ['patch', 'patchText', 'diff', 'input', 'command'] as const;

/** Returned by checkEditProtection when an edit tool's input names no target it can read. */
export const UNREADABLE_EDIT_TARGET = '(edit target not found in tool input)';

/**
 * Pull every edit target from a tool_input across runtimes:
 *   - Claude:   { file_path } | { edits: [{ file_path }] }
 *   - OpenCode: { filePath } | { patchText } (apply_patch envelope)
 *   - Codex:    { command } (apply_patch hook input), { patch | diff | input }, { paths }, { files }
 */
export function editPathsFromToolInput(toolInput: Record<string, unknown> = {}): string[] {
    const paths: string[] = [];

    // file_path (Claude), path (generic), filePath (OpenCode edit/write tools).
    for (const key of ['file_path', 'path', 'filePath'] as const) {
        const v = toolInput[key];
        if (typeof v === 'string') paths.push(v);
    }
    for (const key of ['paths', 'files'] as const) {
        const v = toolInput[key];
        if (Array.isArray(v)) {
            for (const item of v) if (typeof item === 'string') paths.push(item);
        }
    }
    if (Array.isArray(toolInput.edits)) {
        for (const edit of toolInput.edits as Array<Record<string, unknown>>) {
            if (edit && typeof edit.file_path === 'string') paths.push(edit.file_path);
            if (edit && typeof edit.path === 'string') paths.push(edit.path);
        }
    }
    for (const key of PATCH_KEYS) paths.push(...filePathsFromPatch(toolInput[key]));

    return [...new Set(paths.filter(Boolean))];
}

/**
 * Evaluate an edit tool call. Returns the first protected path (the block
 * reason), UNREADABLE_EDIT_TARGET when the input names no target, or null when
 * allowed. Callers own the block I/O.
 */
export function checkEditProtection(
    toolName: string,
    toolInput: Record<string, unknown> = {},
    cwd?: string,
): string | null {
    if (!EDIT_TOOLS.has(toolName)) return null;
    const paths = editPathsFromToolInput(toolInput);
    if (paths.length === 0) return UNREADABLE_EDIT_TARGET;
    return firstProtectedPath(paths, cwd);
}

export function firstProtectedPath(paths: string[], cwd?: string): string | null {
    for (const p of paths) {
        if (isProtectedEditPath(p, cwd)) return p;
    }
    return null;
}
