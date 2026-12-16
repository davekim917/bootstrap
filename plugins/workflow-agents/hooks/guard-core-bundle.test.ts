import { afterEach, describe, expect, test } from 'bun:test';
import { cpSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import * as destructive from './guards/block-destructive-core';
import * as emailGate from './guards/email-gate-core';
import * as fileProtection from './guards/file-protection-core';

const GUARDS = join(import.meta.dir, 'guards');
const roots: string[] = [];

afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function scratch(prefix: string): string {
    const root = mkdtempSync(join(tmpdir(), prefix));
    roots.push(root);
    for (let dir = root; dir !== dirname(dir); dir = dirname(dir)) expect(existsSync(join(dir, 'node_modules'))).toBe(false);
    return root;
}

function load(root: string, module: string): { exitCode: number; stderr: string; exports?: string[]; verdict?: { action: string } } {
    const probe = join(root, 'probe.mjs');
    writeFileSync(probe, `const core = await import(${JSON.stringify(module)});
console.log(JSON.stringify({ exports: Object.keys(core).sort(), verdict: core.evaluateBashCommand('rm -rf /', { cwd: ${JSON.stringify(root)} }) }));`);
    const result = Bun.spawnSync([process.execPath, '--no-install', '--no-env-file', '--config=/dev/null', probe], {
        cwd: root, env: { HOME: root, PATH: process.env.PATH },
    });
    const stderr = result.stderr.toString();
    return result.exitCode === 0 ? { exitCode: 0, stderr, ...JSON.parse(result.stdout.toString()) } : { exitCode: result.exitCode, stderr };
}

describe('the bundled guard core needs no packages', () => {
    test('alone in a tree with no node_modules, it loads and blocks a destructive command', () => {
        const root = scratch('guard-core-bundle-');
        cpSync(join(GUARDS, 'guard-core.mjs'), join(root, 'guard-core.mjs'));
        const loaded = load(root, join(root, 'guard-core.mjs'));
        expect(loaded.stderr).not.toContain('Cannot find package');
        expect(loaded.exitCode).toBe(0);
        expect(loaded.verdict?.action).toBe('block');
    });

    test('the same probe fails on the source cores, which import unbash', () => {
        const root = scratch('guard-core-source-');
        for (const core of ['block-destructive-core', 'email-gate-core', 'file-protection-core', 'gate-card-core', 'gws-attachments-core']) {
            cpSync(join(GUARDS, `${core}.ts`), join(root, `${core}.ts`));
        }
        const loaded = load(root, join(root, 'block-destructive-core.ts'));
        expect(loaded.exitCode).not.toBe(0);
        expect(loaded.stderr).toContain("Cannot find package 'unbash'");
    });

    test('it exports everything the three source cores export', () => {
        const root = scratch('guard-core-exports-');
        cpSync(join(GUARDS, 'guard-core.mjs'), join(root, 'guard-core.mjs'));
        const expected = [...new Set([...Object.keys(destructive), ...Object.keys(emailGate), ...Object.keys(fileProtection)])].sort();
        expect(load(root, join(root, 'guard-core.mjs')).exports).toEqual(expected);
    });

    test('in place it protects the same roots as the source', async () => {
        const bundled = await import(join(GUARDS, 'guard-core.mjs'));
        expect(bundled.GUARD_ROOTS).toEqual(fileProtection.GUARD_ROOTS);
    });

    test('it keeps the two-argument peerReceipt beside the claim-checked one', async () => {
        const bundled = await import(join(GUARDS, 'guard-core.mjs'));
        const own = bundled.gateRequestContent('gate-2', 'label', 'summary', 'cmd', 'request_bash_gate', {}, 'call-1');
        const stored = JSON.stringify({ ...JSON.parse(own), requestId: 'gate-1' });
        expect([
            bundled.peerReceipt(stored, own),
            bundled.claimedPeerReceipt(stored, 'gate-1', own),
            bundled.claimedPeerReceipt(stored, 'gate-9', own),
        ]).toEqual([bundled.gateReceiptOf(stored), bundled.gateReceiptOf(stored), null]);
    });
});

describe('the agy wrapper needs no packages', () => {
    test.each([
        ['rm -rf /', 'deny'],
        ['git status', 'allow'],
    ])('a copied hooks tree with no node_modules: %s', (command, decision) => {
        const root = scratch('agy-guard-tree-');
        const hooks = join(root, 'hooks');
        cpSync(import.meta.dir, hooks, { recursive: true, filter: (path) => !path.split('/').includes('node_modules') });
        const input = { hookEventName: 'PreToolUse', toolCall: { name: 'run_command', args: { CommandLine: command, Cwd: root }, id: 'c1' }, cwd: root, workspacePaths: [root] };
        const result = Bun.spawnSync(['bash', join(hooks, 'agy-guard.sh'), 'PreToolUse'], {
            cwd: root, env: { HOME: root, PATH: process.env.PATH }, stdin: Buffer.from(JSON.stringify(input)),
        });
        const reply = JSON.parse(result.stdout.toString());
        expect(reply.decision).toBe(decision);
        if (decision === 'deny') expect(reply.reason).toContain('protected path');
    });
});
