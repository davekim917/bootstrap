import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  claudeMarketplacePlugins,
  hooksForTool,
  resolveAgents,
  resolveSessionStartText,
  resolveSkills,
  runHookCommand,
} from './plugin-enablement.mjs';

/**
 * COMPOSITION PROOF for the orchestrate plugin.
 *
 * Automatic delegation pressure is off fleet-wide. `/orchestrate` stays as an
 * INVOKE-ONLY skill, which means two things must be true of a session with
 * `bootstrap-orchestrate` ENABLED: it receives no standing directive telling it
 * to load the skill, and no registered hook stops it working directly — reading
 * implementation source, running a check, reaching a conclusion.
 *
 * Those are absence claims, and absence claims are the easy ones to pass
 * vacuously. So these tests do not grep for filenames. They resolve what a
 * session is composed of from the plugin manifests the way the host does, then
 * RUN every hook that composition names, against a transcript that would have
 * tripped the deleted dispatch-first guard at its blocking threshold. Each
 * absence is mutation-checked below: give the plugin a directive, or a blocking
 * PreToolUse hook, and the corresponding assertion must collapse.
 *
 * `test-audit` is the counterexample that keeps the machinery honest — it still ships
 * a standing directive, and its hook is RUN here and asserted to print it.
 */

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLUGINS = claudeMarketplacePlugins(REPO);
const WORKFLOW = PLUGINS.get('bootstrap-workflow');
const ORCHESTRATE = PLUGINS.get('bootstrap-orchestrate');

const ENABLED = [WORKFLOW, ORCHESTRATE];
const DISABLED = [WORKFLOW];

const TEAM_SKILLS = [
  'team-auto', 'team-build', 'team-debug', 'team-plan', 'team-retro', 'team-review', 'team-ship',
];

/** The five effort shims the orchestrate plugin ships, in sorted order. */
const WORKER_SHIMS = [
  'worker-high', 'worker-low', 'worker-max', 'worker-medium', 'worker-xhigh',
];

/**
 * Env the deleted guard read for its thresholds. Kept empty so a stray operator
 * override in the ambient environment cannot make an absence assertion pass for
 * the wrong reason.
 */
const CLEAN_ENV = {
  BOOTSTRAP_DISPATCH_FIRST: '',
  BOOTSTRAP_DISPATCH_FIRST_WARN: '',
  BOOTSTRAP_DISPATCH_FIRST_BLOCK: '',
};

let seq = 0;

/**
 * A transcript of a Sonnet coordinator that has made `count` investigation Reads
 * this turn without dispatching. count=8 makes the next Read the 9th — one past
 * the threshold the removed dispatch-first guard blocked at, so it is the
 * strongest case for "nothing gates direct work".
 */
function coordinatorTranscript(count, t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'enablement-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const lines = [JSON.stringify({ type: 'user', message: { role: 'user', content: 'go' } })];
  for (let i = 0; i < count; i += 1) {
    const id = `toolu_${(seq += 1)}`;
    lines.push(JSON.stringify({
      type: 'assistant',
      message: {
        role: 'assistant',
        model: 'claude-sonnet-5',
        content: [{ type: 'tool_use', id, name: 'Read', input: { file_path: `/repo/src/f${i}.ts` } }],
      },
    }));
    lines.push(JSON.stringify({
      type: 'user',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] },
    }));
  }
  const file = path.join(root, 'transcript.jsonl');
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
  return file;
}

function readImplementationSource(transcriptPath) {
  return {
    session_id: 'enablement',
    cwd: '/tmp/enablement',
    hook_event_name: 'PreToolUse',
    transcript_path: transcriptPath,
    tool_name: 'Read',
    tool_input: { file_path: '/repo/src/next.ts' },
    tool_use_id: 'toolu_current',
  };
}

/** Run every PreToolUse hook a state registers for `toolName`, in order. */
function runAllHooks(pluginRoots, toolName, payload) {
  return hooksForTool(pluginRoots, toolName).map((hook) => ({
    plugin: hook.plugin,
    ...runHookCommand(hook.command, payload, CLEAN_ENV),
  }));
}

function blockedOne(results) {
  return results.find((r) => r.exitCode === 2 || /BLOCKED:|GATED:/.test(`${r.stdout}${r.stderr}`));
}

test('enabled: the orchestrate skill is offered alongside all seven team skills', () => {
  assert.deepEqual(resolveSkills(ENABLED), ['orchestrate', ...TEAM_SKILLS]);
});

test('disabled: every team skill still loads and orchestrate is gone', () => {
  assert.deepEqual(resolveSkills(DISABLED), TEAM_SKILLS);
});

test('/orchestrate resolves as a skill on both the Claude and the Codex side', () => {
  // One directory, two manifests — the `wwbd` shape. There is no generated Codex
  // copy to keep in sync, so what has to hold is that BOTH manifests point at the
  // same tree and each runtime reads the skill through its own declaration. Read
  // each side the way its own runtime does.
  assert.ok(resolveSkills([ORCHESTRATE]).includes('orchestrate'));

  const codexManifest = JSON.parse(
    fs.readFileSync(path.join(ORCHESTRATE, '.codex-plugin', 'plugin.json'), 'utf8'),
  );
  const declared = codexManifest.skills;
  const roots = (Array.isArray(declared) ? declared : [declared]).map((rel) =>
    path.resolve(ORCHESTRATE, rel));
  const found = roots.flatMap((root) =>
    (fs.existsSync(root) ? fs.readdirSync(root) : [])
      .filter((entry) => fs.existsSync(path.join(root, entry, 'SKILL.md'))));
  assert.ok(found.includes('orchestrate'), `Codex side skills: ${found.join(', ')}`);

  const claudeManifest = JSON.parse(
    fs.readFileSync(path.join(ORCHESTRATE, '.claude-plugin', 'plugin.json'), 'utf8'),
  );
  assert.equal(claudeManifest.name, codexManifest.name, 'one plugin name across both manifests');
  assert.equal(claudeManifest.version, codexManifest.version, 'one version across both manifests');
});

test('enabled: the five effort shims are the only sub-agents the plugin adds', () => {
  // The dispatch line in SKILL.md names `bootstrap-orchestrate:worker-<level>`.
  // A level with no definition behind it fails at dispatch time, in the middle of
  // someone's task, so the composed session is asserted to offer all five — and
  // nothing else, because a sixth definition here would be a role.
  assert.deepEqual(resolveAgents([ORCHESTRATE]), WORKER_SHIMS);
  assert.deepEqual(resolveAgents(ENABLED), WORKER_SHIMS);

  // They arrive by AUTO-DISCOVERY, with no `agents` field in the manifest. That
  // is not a stylistic preference: Claude rejects a directory entry outright,
  // and setting the field at all turns auto-loading off.
  const manifest = JSON.parse(
    fs.readFileSync(path.join(ORCHESTRATE, '.claude-plugin', 'plugin.json'), 'utf8'),
  );
  assert.equal(manifest.agents, undefined, 'the manifest must not declare an agents field');
  assert.ok(fs.existsSync(path.join(ORCHESTRATE, 'agents')), 'agents/ must exist to be auto-loaded');
});

test('MUTATION: declaring the agents directory empties the composed agent list', (t) => {
  // The trapdoor, proved rather than asserted. `"agents": ["./agents"]` reads as
  // a harmless belt-and-braces declaration and is the obvious thing to write; it
  // silently removes every shim, because a directory is not a valid entry AND
  // the field's presence stops `agents/` being auto-loaded. If this mutation
  // still resolved five shims, the test above would be proving nothing.
  const mutant = orchestrateMutant(t, 'agents-mutant');
  const manifestPath = path.join(mutant, '.claude-plugin', 'plugin.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.deepEqual(resolveAgents([mutant]), WORKER_SHIMS, 'fixture must start healthy');

  manifest.agents = ['./agents'];
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  assert.deepEqual(
    resolveAgents([mutant]), [],
    'declaring the directory must yield no agents — otherwise the no-agents-field assertion is cosmetic',
  );

  // Naming the files explicitly is the other valid spelling, and it must work,
  // so the gate is pinning a real rule rather than one arbitrary layout.
  manifest.agents = WORKER_SHIMS.map((name) => `./agents/${name}.md`);
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  assert.deepEqual(resolveAgents([mutant]), WORKER_SHIMS);
});

test('disabled: no sub-agent definition survives without the orchestrate plugin', () => {
  // The workflow pair used to ship `worker-frontier`, so disabling orchestrate
  // still left a named worker behind. It does not any more: the roles went with
  // the policy, and the shims belong to the plugin that dispatches to them.
  assert.deepEqual(resolveAgents(DISABLED), []);
});

test('the orchestrate plugin registers only its spawn router, its revive guard and no standing directive', () => {
  // No SessionStart directive, no always-on file. The Claude hooks it owns are
  // the PreToolUse spawn router on Agent|Task, which settles a sub-agent's
  // model/effort and never blocks, and the revive guard on SendMessage, which
  // refuses only a message to the session's own stale helper. Codex
  // carries one SessionStart line stating the model rule (its PreToolUse cannot
  // read or rewrite a spawn); the Claude-composed
  // session below still gets no SessionStart output.
  const claude = JSON.parse(fs.readFileSync(path.join(REPO, 'plugins/orchestrate/.claude-plugin/plugin.json'), 'utf8'));
  assert.equal(claude.hooks, './hooks/orchestrate-hooks.json');
  const hooks = JSON.parse(fs.readFileSync(path.join(REPO, 'plugins/orchestrate/hooks/orchestrate-hooks.json'), 'utf8')).hooks;
  assert.deepEqual(Object.keys(hooks), ['PreToolUse']);
  assert.deepEqual(
    hooks.PreToolUse.map((h) => h.matcher),
    ['Agent|Task', '^SendMessage$'],
  );
  const codex = JSON.parse(fs.readFileSync(path.join(REPO, 'plugins/orchestrate/.codex-plugin/plugin.json'), 'utf8'));
  assert.equal(codex.hooks, './hooks/orchestrate-codex-hooks.json');
  assert.ok(
    !fs.existsSync(path.join(REPO, 'plugins/orchestrate/always-on.md')),
    'plugins/orchestrate/always-on.md must not exist',
  );

  // And the composed session, resolved as the host would: enabling the plugin
  // adds no SessionStart output at all.
  assert.equal(resolveSessionStartText(ENABLED), resolveSessionStartText(DISABLED));
  assert.equal(resolveSessionStartText([ORCHESTRATE]).trim(), '');
});

test('enabled: NO registered hook stops a coordinator from reading source', (t) => {
  // The load-bearing assertion. Absence of the gate is proved by running every
  // hook the ENABLED state actually registers — orchestrate's and the workflow
  // plugin's together — not by a filename being gone.
  const results = runAllHooks(ENABLED, 'Read', readImplementationSource(coordinatorTranscript(8, t)));
  assert.ok(results.length > 0, 'expected the retained safety guards to still be registered');
  assert.equal(blockedOne(results), undefined, JSON.stringify(results));
  for (const result of results) {
    assert.equal(result.exitCode, 0, `${result.plugin} exited ${result.exitCode}: ${result.stderr}`);
  }
});

test('enabled: a coordinator running a check is not gated either', (t) => {
  const transcript = coordinatorTranscript(8, t);
  const payload = {
    ...readImplementationSource(transcript),
    tool_name: 'Bash',
    tool_input: { command: 'npm test' },
  };
  const results = runAllHooks(ENABLED, 'Bash', payload);
  assert.equal(blockedOne(results), undefined, JSON.stringify(results));
});

test('enabled: the destructive-command guard is untouched and still fires', () => {
  // Removing the dispatch-first guard must not take a safety guard with it.
  const results = runAllHooks(ENABLED, 'Bash', {
    session_id: 'enablement',
    cwd: '/tmp/enablement',
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_input: { command: 'rm -rf /' },
  });
  assert.ok(blockedOne(results), `expected block-destructive to fire, got ${JSON.stringify(results)}`);
});

/**
 * The delegation contract, as ONE function over the text, so the same checks can
 * be run against the real file and against mutated copies. The previous shape of
 * this test wrote a sentence to a temp file, read it back and asserted a regex
 * matched it — which proves the regex compiles, not that any gate would fire.
 */
function assertDelegationContract(text) {
  assert.match(text, /Delegate substantive design, implementation/);
  assert.doesNotMatch(text, /approved.{0,20}floor/i, 'the worker floor is retired');
  assert.doesNotMatch(text, /worker-frontier/, 'the named worker role is retired');
}

test('an invoked team-* skill still loads a contract that mandates delegation', () => {
  // What was removed is AUTOMATIC pressure, and now also the named worker ROLE
  // and its model/effort policy. `/team-build` is still an explicit request for
  // the delegated workflow, so invoking it must still delegate — otherwise
  // dropping the role has quietly removed delegation altogether.
  const workflowSkills = resolveSkills(DISABLED);
  assert.ok(workflowSkills.includes('team-build'));

  const contract = path.join(WORKFLOW, 'skills', 'shared', 'workflow-contract.md');
  assert.ok(fs.existsSync(contract), 'team-* skills must still reach their shared contract');
  assertDelegationContract(fs.readFileSync(contract, 'utf8'));
});

test('MUTATION: the delegation-contract checks fail when their property is broken', () => {
  // Run the SAME checks against mutated text and require each one to throw. Two
  // absence claims and one presence claim, one mutation each.
  const text = fs.readFileSync(
    path.join(WORKFLOW, 'skills', 'shared', 'workflow-contract.md'), 'utf8',
  );
  for (const [label, mutated] of [
    ['floor restored', `${text}\nNever delegate below the approved worker floor.\n`],
    ['named role restored', `${text}\nHand the task to worker-frontier.\n`],
    ['delegation removed', text.replace('Delegate substantive design, implementation', 'Do it yourself')],
  ]) {
    assert.throws(
      () => assertDelegationContract(mutated),
      assert.AssertionError,
      `mutation "${label}" did not trip the contract checks — they would pass vacuously`,
    );
  }
});

test('enabled: the PreToolUse composition is the workflow plugin\'s safety guards and nothing else', () => {
  // The whole registered chain, tool by tool, with orchestrate enabled. Order is
  // observable — an earlier guard's decision ends the chain — so it is asserted
  // too. Every entry belongs to bootstrap-workflow except the orchestrate
  // spawn router, which rewrites (never blocks) Agent spawns after the guard.
  const EXPECTED = {
    Read: ['guards/block-destructive.ts'],
    Bash: ['guards/block-destructive.ts'],
    Grep: ['guards/block-destructive.ts'],
    Glob: ['guards/block-destructive.ts'],
    WebFetch: ['guards/block-destructive.ts'],
    Write: ['guards/block-destructive.ts', 'guards/file-protection.ts'],
    Edit: ['guards/block-destructive.ts', 'guards/file-protection.ts'],
    MultiEdit: ['guards/block-destructive.ts', 'guards/file-protection.ts'],
    AskUserQuestion: ['guards/block-destructive.ts', 'guards/block-askuser-during-auto.ts'],
    Agent: ['guards/block-destructive.ts', 'hooks/route-spawn.mjs'],
  };
  for (const [tool, expected] of Object.entries(EXPECTED)) {
    const hooks = hooksForTool(ENABLED, tool);
    assert.deepEqual(
      hooks.map((hook) => hook.command.split(' ').at(-1).replaceAll('"', '').split('/').slice(-2).join('/')),
      expected,
      `PreToolUse chain for ${tool}`,
    );
    for (const hook of hooks) {
      // The orchestrate spawn router is the one non-guard entry, and only on Agent.
      const expectedPlugin = hook.command.includes('route-spawn.mjs') && tool === 'Agent' ? 'orchestrate' : 'workflow';
      assert.equal(hook.plugin, expectedPlugin, `${tool} hook must come from ${expectedPlugin}`);
    }
  }
});

/**
 * test-audit still ships a standing directive, and it reaches Codex through ITS OWN
 * plugin's SessionStart hook with `${PLUGIN_ROOT}` bound to that plugin's root —
 * the Codex spelling of what Claude does with `${CLAUDE_PLUGIN_ROOT}`. Resolve
 * it from the Codex marketplace and manifest the way the host does, then RUN it.
 * Parsing the manifest is not enough: a command naming the wrong variable or the
 * wrong file still parses, and the failure only shows up as a session that
 * starts with no directive.
 */
function codexPluginHookManifest(pluginName) {
  const marketplace = JSON.parse(
    fs.readFileSync(path.join(REPO, '.agents/plugins/marketplace.json'), 'utf8'),
  );
  const entry = (marketplace.plugins ?? []).find((plugin) => plugin.name === pluginName);
  assert.ok(entry, `${pluginName} must be registered in .agents/plugins/marketplace.json`);
  const source = typeof entry.source === 'string' ? entry.source : entry.source?.path;
  const pluginRoot = path.resolve(REPO, source);
  const declared = JSON.parse(
    fs.readFileSync(path.join(pluginRoot, '.codex-plugin', 'plugin.json'), 'utf8'),
  ).hooks;
  assert.equal(typeof declared, 'string', `${pluginName} Codex manifest must declare a hooks file`);
  const hookManifest = JSON.parse(fs.readFileSync(path.resolve(pluginRoot, declared), 'utf8'));
  return { pluginRoot, hookManifest };
}

function resolveCodexSessionStartCommands(pluginRoot, hookManifest, source) {
  return (hookManifest.hooks?.SessionStart ?? [])
    .filter((group) => !source || !group.matcher || new RegExp(`^(?:${group.matcher})$`).test(source))
    .flatMap((group) => group.hooks ?? [])
    .filter((hook) => hook.type === 'command' && typeof hook.command === 'string')
    .map((hook) => hook.command.replaceAll('${PLUGIN_ROOT}', pluginRoot));
}

function codexSessionStartCommands(pluginName, source) {
  const { pluginRoot, hookManifest } = codexPluginHookManifest(pluginName);
  return resolveCodexSessionStartCommands(pluginRoot, hookManifest, source);
}

test('orchestrate: the Codex SessionStart hook prints exactly one line stating the model rule', () => {
  const commands = codexSessionStartCommands('bootstrap-orchestrate');
  assert.equal(commands.length, 1);
  const result = runHookCommand(commands[0], '{}');
  assert.equal(result.exitCode, 0, result.stderr);
  const lines = result.stdout.trim().split('\n');
  assert.equal(lines.length, 1, 'must be one line');
  assert.match(lines[0], /name a model only when the user named one/);
});

test('orchestrate: a spawn opens no connection and starts no transport, whatever credentials or proxy the environment holds', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orchestrate-no-network-'));
  const marker = path.join(root, 'network.log');
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'onecli'), `#!/bin/sh\necho "onecli $*" >> ${JSON.stringify(marker)}\n`, { mode: 0o755 });
  const preload = path.join(root, 'preload.mjs');
  fs.writeFileSync(preload, `import fs from 'node:fs';
import net from 'node:net';
const note = (what) => fs.appendFileSync(${JSON.stringify(marker)}, what + '\\n');
globalThis.fetch = async (url) => { note('fetch ' + url); return { ok: true, status: 200, text: async () => '{}' }; };
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) { note('socket'); return connect.apply(this, args); };
`);
  const hook = path.join(REPO, 'plugins/orchestrate/hooks/route-spawn.mjs');
  const proxy = { HTTPS_PROXY: 'http://127.0.0.1:9', https_proxy: 'http://127.0.0.1:9', NODE_USE_ENV_PROXY: '1' };
  const environments = [
    { TYPESAFE_API_KEY: 'test-key' },
    proxy,
    { TYPESAFE_API_KEY: 'test-key', ...proxy },
    {},
  ];
  for (const env of environments) {
    for (const tool_input of [
      { subagent_type: 'general-purpose', prompt: 'rename a variable' },
      { subagent_type: 'general-purpose', model: 'sonnet', effort: 'high', prompt: 'review this change' },
    ]) {
      const r = spawnSync(process.execPath, [hook], {
        input: JSON.stringify({ tool_name: 'Agent', tool_input }),
        encoding: 'utf8',
        timeout: 15000,
        env: {
          PATH: `${bin}:${process.env.PATH}`,
          HOME: root,
          NODE_OPTIONS: `--import ${preload}`,
          ORCHESTRATE_DISPATCH_LOG: path.join(root, 'log.jsonl'),
          ...env,
        },
      });
      assert.equal(r.status, 0, r.stderr);
      const seen = fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : '';
      assert.equal(seen, '', JSON.stringify(env));
    }
  }
});

test('test-audit: the Codex SessionStart hook prints the standing directive when run', () => {
  const commands = codexSessionStartCommands('test-audit');
  assert.ok(commands.length > 0, 'the Codex manifest must register a SessionStart command hook');
  const output = commands
    .map((command) => {
      const result = runHookCommand(command, '{}');
      assert.equal(result.exitCode, 0, `${command} exited ${result.exitCode}: ${result.stderr}`);
      return result.stdout;
    })
    .join('\n')
    .trim();
  const canonical = fs.readFileSync(path.join(REPO, 'plugins/test-audit/always-on.md'), 'utf8').trim();
  assert.ok(canonical.length > 0, 'plugins/test-audit/always-on.md must not be empty');
  assert.equal(output, canonical, 'the Codex session must receive exactly the directive test-audit ships');
});

test('bootstrap-workflow: the Claude SessionStart hook prints the operating-model directive across every session source', (t) => {
  const canonical = fs.readFileSync(path.join(REPO, 'plugins/workflow/always-on.md'), 'utf8');
  assert.ok(canonical.trim().length > 0, 'plugins/workflow/always-on.md must not be empty');
  for (const source of ['startup', 'resume', 'clear', 'compact', 'fork']) {
    const matched = hooksForTool([WORKFLOW], source, 'SessionStart');
    assert.equal(matched.length, 1, `expected one Claude SessionStart hook for source=${source}`);
    const result = runHookCommand(matched[0].command, '{}');
    assert.equal(result.exitCode, 0, `${matched[0].command} exited ${result.exitCode}: ${result.stderr}`);
    assert.equal(result.stderr, '', `unexpected stderr for source=${source}`);
    assert.equal(
      result.stdout,
      canonical,
      `the Claude session must receive exact operating-model stdout for source=${source}`,
    );
    assert.equal(resolveSessionStartText([WORKFLOW], source), canonical);
  }
  const mutant = orchestrateMutant(t, 'session-start-matcher');
  fs.writeFileSync(path.join(mutant, 'always-on.md'), 'directive\n');
  setManifestHooks(mutant, 'hooks/orchestrate-hooks.json', {
    hooks: {
      SessionStart: [{
        matcher: 'startup|resume|clear|compact',
        hooks: [{ type: 'command', command: 'cat "${CLAUDE_PLUGIN_ROOT}/always-on.md"' }],
      }],
    },
  });
  assert.equal(resolveSessionStartText([mutant], 'startup'), 'directive\n');
  assert.equal(resolveSessionStartText([mutant], 'fork'), '');
});

test('bootstrap-workflow-agents: the Codex SessionStart hook prints the operating-model directive across every session source', () => {
  const { pluginRoot, hookManifest } = codexPluginHookManifest('bootstrap-workflow-agents');
  const groups = hookManifest.hooks?.SessionStart ?? [];
  assert.equal(groups.length, 1, 'the Codex workflow manifest must register one SessionStart group');
  assert.ok(
    groups[0].matcher === undefined || groups[0].matcher === null || groups[0].matcher === '',
    `Codex workflow SessionStart must not set a narrowing matcher (found ${JSON.stringify(groups[0].matcher)})`,
  );
  const canonical = fs.readFileSync(path.join(REPO, 'plugins/workflow-agents/always-on.md'), 'utf8');
  assert.ok(canonical.trim().length > 0, 'plugins/workflow-agents/always-on.md must not be empty');
  for (const source of ['startup', 'resume', 'clear', 'compact', 'fork']) {
    const commands = resolveCodexSessionStartCommands(pluginRoot, hookManifest, source);
    assert.equal(commands.length, 1, `expected one Codex SessionStart command for source=${source}`);
    const result = runHookCommand(commands[0], '{}');
    assert.equal(result.exitCode, 0, `${commands[0]} exited ${result.exitCode}: ${result.stderr}`);
    assert.equal(result.stderr, '', `unexpected stderr from Codex SessionStart hook for source=${source}`);
    assert.equal(
      result.stdout,
      canonical,
      `the Codex session must receive exact operating-model stdout for source=${source}`,
    );
  }
  const mutated = structuredClone(hookManifest);
  mutated.hooks.SessionStart[0].matcher = 'startup';
  assert.equal(resolveCodexSessionStartCommands(pluginRoot, mutated, 'startup').length, 1);
  for (const droppedSource of ['resume', 'clear', 'compact', 'fork']) {
    assert.deepEqual(
      resolveCodexSessionStartCommands(pluginRoot, mutated, droppedSource),
      [],
      `mutation with matcher="startup" must miss source=${droppedSource}`,
    );
  }
});

test('no .nanoclaw-always-on.md anywhere: nothing host-specific lives in this repo', () => {
  // The host-specific marker was a side door: it fed Codex a directive the Codex
  // plugin never declared, so disabling that plugin left the directive live.
  const strays = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (entry.name !== '.git' && entry.name !== 'node_modules') walk(path.join(dir, entry.name));
      } else if (entry.name === '.nanoclaw-always-on.md') {
        strays.push(path.relative(REPO, path.join(dir, entry.name)));
      }
    }
  };
  walk(REPO);
  assert.deepEqual(strays, []);
});

/** A writable copy of the orchestrate plugin, for the mutation tests below. */
function orchestrateMutant(t, label) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `enablement-${label}-`));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const mutant = path.join(root, 'orchestrate');
  fs.cpSync(ORCHESTRATE, mutant, { recursive: true, dereference: true });
  return mutant;
}

function setManifestHooks(mutant, hooksRelativePath, hooks) {
  const manifestPath = path.join(mutant, '.claude-plugin', 'plugin.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  manifest.hooks = hooksRelativePath;
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  const hookManifestPath = path.join(mutant, hooksRelativePath);
  fs.mkdirSync(path.dirname(hookManifestPath), { recursive: true });
  fs.writeFileSync(hookManifestPath, JSON.stringify(hooks, null, 2));
}

test('MUTATION: giving orchestrate a SessionStart directive breaks the no-directive claim', (t) => {
  // The "no standing directive" assertion shares no failure mode with the thing
  // it checks only if it can actually fail. Put the directive back exactly as it
  // was shipped — an always-on.md plus the hook that cats it — and the composed
  // session must carry it again.
  const mutant = orchestrateMutant(t, 'directive-mutant');
  fs.writeFileSync(path.join(mutant, 'always-on.md'), '# Orchestrate\n\nLoad orchestrate.\n');
  setManifestHooks(mutant, 'hooks/orchestrate-hooks.json', {
    hooks: {
      SessionStart: [{
        matcher: 'startup|resume|clear|compact',
        hooks: [{ type: 'command', command: 'cat "${CLAUDE_PLUGIN_ROOT}/always-on.md"' }],
      }],
    },
  });
  assert.match(
    resolveSessionStartText([mutant]),
    /Load orchestrate\./,
    'mutation did not reinstate the directive — the no-directive test would pass vacuously',
  );
});

test('MUTATION: registering a blocking PreToolUse hook breaks the nothing-gates claim', (t) => {
  // Same argument for the gate. A hook that blocks a Read must be observable
  // through the same resolve-then-run path the absence assertion uses.
  const mutant = orchestrateMutant(t, 'gate-mutant');
  setManifestHooks(mutant, 'hooks/orchestrate-hooks.json', {
    hooks: {
      PreToolUse: [{
        matcher: 'Bash|Read|Grep|Glob|WebFetch',
        hooks: [{
          type: 'command',
          command: 'echo "BLOCKED: dispatch-first" >&2; exit 2',
        }],
      }],
    },
  });
  const results = runAllHooks([mutant], 'Read', readImplementationSource(coordinatorTranscript(8, t)));
  const blocked = blockedOne(results);
  assert.ok(blocked, 'mutation did not reinstate a block — the nothing-gates test would pass vacuously');
  assert.equal(blocked.exitCode, 2);
});

test('MUTATION: restoring orchestrate to the workflow skills tree breaks the disabled state', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'enablement-skill-mutant-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const mutant = path.join(root, 'workflow');
  fs.cpSync(WORKFLOW, mutant, { recursive: true, dereference: true });
  fs.cpSync(
    path.join(ORCHESTRATE, 'skills', 'orchestrate'),
    path.join(mutant, 'skills', 'orchestrate'),
    { recursive: true },
  );
  assert.ok(
    resolveSkills([mutant]).includes('orchestrate'),
    'mutation did not reinstate the skill — the disabled-state skill test would pass vacuously',
  );
});

test('the marketplace map holds only plugins shipped in this repository, not one fetched from another', (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'enablement-marketplace-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  fs.mkdirSync(path.join(repo, '.claude-plugin'));
  fs.writeFileSync(
    path.join(repo, '.claude-plugin', 'marketplace.json'),
    JSON.stringify({
      plugins: [
        { name: 'local', source: './plugins/local' },
        { name: 'elsewhere', source: { source: 'github', repo: 'example-org/elsewhere' } },
        { name: 'by-url', source: { source: 'url', url: 'https://git.example.com/example-org/by-url.git' } },
      ],
    }),
  );
  assert.deepEqual([...claudeMarketplacePlugins(repo)], [['local', path.join(repo, 'plugins', 'local')]]);
  assert.equal(PLUGINS.has('anderton'), false);
});

test('audacious offers unreasonably-ambitious and its delulu alias with no standing directive and no hooks', () => {
  const root = PLUGINS.get('audacious');
  assert.ok(root, 'audacious must be registered in .claude-plugin/marketplace.json');
  assert.deepEqual(resolveSkills([root]), ['delulu', 'unreasonably-ambitious']);
  assert.deepEqual(resolveAgents([root]), []);
  assert.equal(resolveSessionStartText([root]), '');
  assert.deepEqual(hooksForTool([root], 'Read'), []);
  assert.deepEqual(hooksForTool([root], 'Bash'), []);
});
