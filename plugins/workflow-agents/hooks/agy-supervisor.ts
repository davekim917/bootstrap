#!/usr/bin/env bun
/**
 * Runs agy-guard.ts for one agy PreToolUse call and prints exactly one reply. agy runs the tool on empty output and
 * its handling of anything but a decision is not something to rely on, so a crash, a non-zero exit, output that is
 * not a decision, a stall past the deadline and a cancel all become a deny. The guard runs in its own process group,
 * so nothing it starts outlives the reply or keeps agy's pipes open. Only builtins are imported: after the wrapper's
 * exec there is no shell left to deny if a module fails to load.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';

/** agy's registration of this hook, which NanoClaw mounts read-only; its timeout is when agy kills the hook. */
export const AGY_HOOKS_PATH = '/home/node/.gemini/config/hooks.json';
/** The core's MAX_GATE_WAIT_SECONDS; check-plugin-boundaries.mjs holds the two equal, since this file imports no module. */
export const MAX_GATE_WAIT_SECONDS = 4 * 60 * 60;
/** The watchdog fires this long before agy's kill, and the guard's approval wait ends this long before the watchdog. */
export const WATCHDOG_MARGIN_SECONDS = 30;
/** The watchdog without a registration to read: under the 3660 s agy has always given this hook, above the hour's wait. */
export const WATCHDOG_SECONDS = 3630;

/** The timeout agy's registration gives this hook (the handler that runs agy-guard.sh); null when there is none to read. */
export function registeredTimeoutSeconds(file: string = AGY_HOOKS_PATH): number | null {
    let parsed: unknown;
    try {
        parsed = JSON.parse(readFileSync(file, 'utf-8'));
    } catch {
        return null;
    }
    for (const layer of [parsed, ...(parsed && typeof parsed === 'object' ? Object.values(parsed) : [])]) {
        const groups = (layer as { PreToolUse?: unknown } | null)?.PreToolUse;
        if (!Array.isArray(groups)) continue;
        for (const group of groups) {
            const handlers = (group as { hooks?: unknown } | null)?.hooks;
            for (const handler of Array.isArray(handlers) ? handlers : []) {
                const h = handler as { command?: unknown; timeout?: unknown } | null;
                if (typeof h?.command !== 'string' || !h.command.includes('agy-guard.sh')) continue;
                return Number.isSafeInteger(h.timeout) && (h.timeout as number) > 0 ? (h.timeout as number) : null;
            }
        }
    }
    return null;
}

/**
 * When the watchdog denies and how long the guard may wait for an approval, both under agy's kill: agy 1.5.25 and later
 * run the tool when a hook times out. Without a readable registration the guard names no wait and waits the hour.
 */
export function guardDeadlines(timeout: number | null): { watchdogSeconds: number; waitSeconds?: number } {
    if (timeout === null) return { watchdogSeconds: WATCHDOG_SECONDS };
    // A registration too short for both margins still gets a watchdog inside it, and a wait too short for any card.
    return {
        watchdogSeconds: Math.max(1, timeout - WATCHDOG_MARGIN_SECONDS),
        waitSeconds: Math.max(1, Math.min(MAX_GATE_WAIT_SECONDS, timeout - 2 * WATCHDOG_MARGIN_SECONDS)),
    };
}
const MINIMUM_BUN = [1, 3, 3];
/** What a shell reads at startup; the guard's children must not inherit a caller's. */
const SHELL_STARTUP_VARIABLES = ['BASH_ENV', 'ENV', 'SHELLOPTS', 'BASHOPTS', 'CDPATH', 'GLOBIGNORE'];

export type Reply = { decision: 'allow' } | { decision: 'deny'; reason: string };

/** A plain release number at or above 1.3.3, the first bun that honours --no-env-file (older ones ignore the flag). */
export function bunSupported(version: string): boolean {
    const parts = /^(\d{1,9})\.(\d{1,9})\.(\d{1,9})$/.exec(version)?.slice(1).map(Number);
    if (!parts) return false;
    for (let i = 0; i < MINIMUM_BUN.length; i += 1) {
        if (parts[i] !== MINIMUM_BUN[i]) return parts[i] > MINIMUM_BUN[i];
    }
    return true;
}

/**
 * True when no object in the JSON text names a key twice. JSON.parse keeps the last of a repeated key, so
 * `{"decision":"deny","decision":"allow"}` would otherwise read as an allow.
 */
function keysUnique(text: string): boolean {
    const objects: Array<{ keys: Set<string>; expectKey: boolean } | null> = [];
    for (let i = 0; i < text.length; i += 1) {
        const char = text[i];
        const top = objects.at(-1);
        if (char === '"') {
            let end = i + 1;
            while (end < text.length && text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
            if (top?.expectKey) {
                let key: string;
                try {
                    key = JSON.parse(text.slice(i, end + 1));
                } catch {
                    return false;
                }
                if (top.keys.has(key)) return false;
                top.keys.add(key);
                top.expectKey = false;
            }
            i = end;
        } else if (char === '{') {
            objects.push({ keys: new Set(), expectKey: true });
        } else if (char === '[') {
            objects.push(null);
        } else if (char === '}' || char === ']') {
            objects.pop();
        } else if (char === ',' && top) {
            top.expectKey = true;
        }
    }
    return true;
}

/** The guard's output as agy's decision, or null unless it is exactly one decision of that shape in valid UTF-8. */
export function replyOf(output: Uint8Array): Reply | null {
    let value: unknown;
    try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(output);
        value = JSON.parse(text);
        if (!keysUnique(text)) return null;
    } catch {
        return null;
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
    const fields = value as Record<string, unknown>;
    const keys = Object.keys(fields).sort().join(',');
    if (fields.decision === 'allow' && keys === 'decision') return { decision: 'allow' };
    if (fields.decision === 'deny' && typeof fields.reason === 'string' && keys === 'decision,reason') {
        return { decision: 'deny', reason: fields.reason.toWellFormed() };
    }
    return null;
}

function denial(reason: string): Reply {
    return { decision: 'deny', reason: `BLOCKED: ${reason}` };
}

const NOT_RUN = 'so the call was not run. Tell the user; do not retry or work around it.';

function main(): void {
    let guard: ChildProcess | undefined;
    let replied = false;
    const stopGuard = () => {
        if (guard?.pid === undefined) return;
        try {
            process.kill(-guard.pid, 'SIGKILL');
        } catch {
            // The group is already gone.
        }
    };
    const reply = (verdict: Reply): void => {
        if (!replied) {
            replied = true;
            stopGuard();
            writeSync(1, JSON.stringify(verdict));
        }
        process.exit(0);
    };

    const { watchdogSeconds, waitSeconds } = guardDeadlines(registeredTimeoutSeconds());
    setTimeout(() => reply(denial(`The tool guard did not finish within ${watchdogSeconds} seconds, ${NOT_RUN}`)), watchdogSeconds * 1000);
    for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
        process.on(signal, () => reply(denial(`The tool guard was cancelled (${signal}), ${NOT_RUN}`)));
    }

    try {
        if (!bunSupported(Bun.version)) {
            reply(denial("bun is older than 1.3.3 or reports a version this guard cannot read, so the guard cannot keep the agent's .env out."));
            return;
        }
        const env = { ...process.env };
        for (const name of SHELL_STARTUP_VARIABLES) delete env[name];
        delete env.NANOCLAW_GATE_WAIT_SECONDS;
        if (waitSeconds !== undefined) env.NANOCLAW_GATE_WAIT_SECONDS = String(waitSeconds);
        const child = spawn(process.execPath, ['--no-env-file', '--config=/dev/null', join(import.meta.dir, 'guards/workflow-guard.mjs'), '--agy', ...process.argv.slice(2)], {
            detached: true,
            stdio: ['pipe', 'pipe', 'pipe'],
            env,
        });
        guard = child;
        const output: Buffer[] = [];
        child.stdout!.on('data', (chunk: Buffer) => output.push(chunk));
        child.stderr!.on('data', (chunk: Buffer) => process.stderr.write(chunk));
        child.stdin!.on('error', () => {});
        process.stdin.pipe(child.stdin!);
        child.on('error', (error) => reply(denial(`The tool guard could not start (${error.message}), ${NOT_RUN}`)));
        // Whatever the guard left running would hold its pipes open; its exit ends them.
        child.on('exit', stopGuard);
        child.on('close', (code, signal) => {
            const verdict = code === 0 ? replyOf(Buffer.concat(output)) : null;
            reply(verdict ?? denial(`The tool guard did not finish with a decision (exit ${code ?? signal}), ${NOT_RUN}`));
        });
    } catch (error) {
        reply(denial(`The tool guard failed to start (${error instanceof Error ? error.message : String(error)}), ${NOT_RUN}`));
    }
}

if (import.meta.main) main();
