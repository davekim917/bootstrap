import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { readCodexReviewDefaults } from '../plugins/workflow-agents/scripts/sync-agent-skills.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ACTIVE_DEFAULTS = readCodexReviewDefaults(REPO);
const ALT_MODEL = ACTIVE_DEFAULTS.model === 'sol' ? 'astra' : 'sol';
const ALT_EFFORT = ACTIVE_DEFAULTS.effort === 'high' ? 'medium' : 'high';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pretooluse-walk-'));
const repo = path.join(root, 'repo');
const home = path.join(root, 'home');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
fs.mkdirSync(home);
fs.cpSync(REPO, repo, {
  recursive: true,
  filter: (src) => !['.git', 'node_modules'].includes(path.basename(src)),
});

function check() {
  const r = spawnSync(process.execPath, ['scripts/check-plugin-boundaries.mjs'], {
    cwd: repo,
    env: { PATH: process.env.PATH, HOME: home },
    encoding: 'utf8',
  });
  return { status: r.status, out: r.stdout + r.stderr };
}

function mutate(file, change) {
  const full = path.join(repo, file);
  const before = fs.readFileSync(full, 'utf8');
  const trailingNewline = before.endsWith('\n') ? '\n' : '';
  const after = file.endsWith('.json') ? `${JSON.stringify(change(JSON.parse(before)), null, 2)}${trailingNewline}` : change(before);
  assert.notEqual(after, before, `mutation of ${file} changed nothing`);
  fs.writeFileSync(full, after);
  try {
    return check();
  } finally {
    fs.writeFileSync(full, before);
  }
}

const WORKFLOW = 'plugins/workflow/hooks/workflow-hooks.json';
const ORCHESTRATE = 'plugins/orchestrate/hooks/orchestrate-hooks.json';
const CODEX = 'plugins/workflow-agents/hooks/workflow-hooks.json';
const CODEX_GUARD = 'bash "${PLUGIN_ROOT}/hooks/codex-guard.sh" PreToolUse';
const handler = (m, script) => m.hooks.PreToolUse.flatMap((g) => g.hooks).find((h) => h.command.includes(script));
const group = (m, matcher) => m.hooks.PreToolUse.find((g) => g.matcher === matcher);

test('the shipped manifests pass the walk', () => {
  const { status, out } = check();
  assert.equal(status, 0, out);
});

test('the walk accepts a blocking http handler', () => {
  const { status, out } = mutate(WORKFLOW, (m) => (group(m, 'AskUserQuestion').hooks.push({ type: 'http', url: 'https://hooks.example.invalid/check', onFailure: 'block' }), m));
  assert.equal(status, 0, out);
});

const ONFAILURE = /must set onFailure: "block"/;
const ASYNC = /must not set async or asyncRewake/;
const GROUP = /a PreToolUse group must be an object with a non-empty hooks array/;
const TIMEOUT = /timeout must be a positive number of seconds/;
const WRAPPER = /must run exactly a wrapper that denies on its own failure/;
const fixtureGroup = () => ({ matcher: 'Bash', hooks: [{ type: 'command', command: 'node fixture-guard.mjs' }] });

const rows = [
  ['block-destructive without onFailure: block', WORKFLOW, (m) => (delete handler(m, 'block-destructive.ts').onFailure, m), ONFAILURE],
  ['file-protection without onFailure: block', WORKFLOW, (m) => (delete handler(m, 'file-protection.ts').onFailure, m), ONFAILURE],
  ['block-askuser-during-auto without onFailure: block', WORKFLOW, (m) => (delete handler(m, 'block-askuser-during-auto.ts').onFailure, m), ONFAILURE],
  ['a blocking Claude handler marked async', WORKFLOW, (m) => ((handler(m, 'file-protection.ts').async = true), m), ASYNC],
  ['PreToolUse given as an object, not an array', 'plugins/test-audit/hooks/test-audit-hooks.json',
    (m) => ((m.hooks.PreToolUse = fixtureGroup()), m), /PreToolUse must be an array of matcher groups/],
  ['a group whose hooks is one handler, not an array', WORKFLOW,
    (m) => ((group(m, 'Edit|MultiEdit|Write').hooks = { type: 'command', command: 'node fixture-guard.mjs' }), m), GROUP],
  ['a group that is itself a handler', WORKFLOW,
    (m) => (m.hooks.PreToolUse.push({ type: 'command', command: 'node fixture-guard.mjs' }), m), GROUP],
  ['a handler that is not an object', WORKFLOW, (m) => (group(m, 'AskUserQuestion').hooks.push('node fixture-guard.mjs'), m),
    /must be an object of type "command" or "http"/],
  ['a prompt handler, which onFailure cannot block', WORKFLOW,
    (m) => (group(m, 'AskUserQuestion').hooks.push({ type: 'prompt', prompt: 'Is this allowed?', onFailure: 'block' }), m), /must be an object of type "command" or "http"/],
  ['an mcp_tool handler, whose onFailure the pinned CLI ignores', WORKFLOW,
    (m) => (group(m, 'AskUserQuestion').hooks.push({ type: 'mcp_tool', server: 'fixture', tool: 'check', onFailure: 'block' }), m), /must be an object of type "command" or "http"/],
  ['a misspelled PreToolUse key', WORKFLOW, (m) => ((m.hooks.preToolUse = [fixtureGroup()]), m), /did you mean PreToolUse/],
  ['a hooks file without its top-level hooks wrapper', 'plugins/test-audit/hooks/test-audit-hooks.json',
    (m) => ({ ...m.hooks, PreToolUse: [fixtureGroup()] }), /must wrap its event map in a top-level "hooks" object/],
  ['an inline hooks object wrapped in hooks', 'plugins/test-audit/.claude-plugin/plugin.json',
    (m) => ((m.hooks = [m.hooks, { hooks: { PreToolUse: [fixtureGroup()] } }]), m), /an inline hooks object is the event map itself/],
  ['an inline PreToolUse handler without onFailure: block', 'plugins/test-audit/.claude-plugin/plugin.json',
    (m) => ((m.hooks = [m.hooks, { PreToolUse: [fixtureGroup()] }]), m), /\(inline hooks #2\) Bash: PreToolUse hook .* must set onFailure/],
  ['a second inline hooks object after a valid one', 'plugins/test-audit/.claude-plugin/plugin.json',
    (m) => ((m.hooks = [m.hooks, { PreToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command: 'node fixture-ok.mjs', onFailure: 'block' }] }] }, { PreToolUse: [fixtureGroup()] }]), m),
    /\(inline hooks #3\) Bash: PreToolUse hook .* must set onFailure/],
  ['a second command that only mentions an exempt script', ORCHESTRATE,
    (m) => (group(m, 'Agent|Task').hooks.push({ type: 'command', command: 'node fixture-guard.mjs # /hooks/route-spawn.mjs' }), m), ONFAILURE],
  ['an exempt command wrapped in other shell', ORCHESTRATE,
    (m) => ((handler(m, 'revive-guard.mjs').command = 'true || node "${CLAUDE_PLUGIN_ROOT}/hooks/revive-guard.mjs"'), m), ONFAILURE],
  ['an exempt handler registered twice', ORCHESTRATE,
    (m) => (group(m, 'Agent|Task').hooks.push({ ...handler(m, 'route-spawn.mjs') }), m), /matches 2 handlers; it must match exactly one/],
  ['an exemption whose matcher no longer exists', ORCHESTRATE,
    (m) => ((group(m, '^SendMessage$').matcher = '^SendMessage|TeamCreate$'), m), /matches 0 handlers; it must match exactly one/],
  ['the Codex guard with its failure swallowed', CODEX, (m) => ((handler(m, 'codex-guard.sh').command = `${CODEX_GUARD} || true`), m), WRAPPER],
  ['the Codex guard path with a command appended', CODEX,
    (m) => ((handler(m, 'codex-guard.sh').command = 'bash "${PLUGIN_ROOT}/hooks/codex-guard.sh"x; exit 0'), m), WRAPPER],
  ['the Codex guard run without its wrapper', CODEX,
    (m) => ((handler(m, 'codex-guard.sh').command = 'bun "${PLUGIN_ROOT}/hooks/guards/workflow-guard.mjs" PreToolUse'), m), WRAPPER],
  ['the Codex guard with a timeout below its watchdog', CODEX, (m) => ((handler(m, 'codex-guard.sh').timeout = 600), m), /needs a timeout of at least/],
  ['the Codex guard marked async', CODEX, (m) => ((handler(m, 'codex-guard.sh').async = true), m), ASYNC],
  ['a Claude handler with async given as the string "true"', WORKFLOW, (m) => ((handler(m, 'file-protection.ts').async = 'true'), m), ASYNC],
  ['a Claude handler with async given as 1', WORKFLOW, (m) => ((handler(m, 'file-protection.ts').async = 1), m), ASYNC],
  ['a Claude handler with asyncRewake given as the string "true"', WORKFLOW,
    (m) => ((handler(m, 'block-askuser-during-auto.ts').asyncRewake = 'true'), m), ASYNC],
  ['the Codex guard with async given as the string "true"', CODEX, (m) => ((handler(m, 'codex-guard.sh').async = 'true'), m), ASYNC],
  ['the Codex guard with its timeout given as a string', CODEX, (m) => ((handler(m, 'codex-guard.sh').timeout = '99999'), m), TIMEOUT],
  ['a Claude handler with its timeout given as a string', WORKFLOW, (m) => ((handler(m, 'block-destructive.ts').timeout = '3660'), m), TIMEOUT],
  ['a retro section project-audit follows, renamed', 'plugins/workflow/skills/team/steps/retro.md',
    (src) => src.replace('### Read the sessions', '### Session logs'), /a section project-audit follows requires/],
  ['an exemption removed from the map', 'scripts/check-plugin-boundaries.mjs',
    (src) => src.replace(/\n  \{\n    manifest: 'plugins\/orchestrate\/hooks\/orchestrate-hooks\.json',\n    matcher: '\^SendMessage\$',[\s\S]*?\n  \},/, ''),
    /revive-guard\.mjs\\?".* must set onFailure/],
  ['codex-review-defaults.json naming a versioned gpt id', 'codex-review-defaults.json',
    (m) => ({ ...m, model: 'gpt-5.4' }), /"model" must be a lowercase Codex family word/],
  ['codex-review-defaults.json naming a single-letter model', 'codex-review-defaults.json',
    (m) => ({ ...m, model: 'a' }), /"model" must be a lowercase Codex family word/],
  ['codex-review-defaults.json naming an unsupported effort', 'codex-review-defaults.json',
    (m) => ({ ...m, effort: 'ultra' }), /"effort" must be one of/],
  ['codex-review-defaults.json carrying an unknown key', 'codex-review-defaults.json',
    (m) => ({ ...m, extra: true }), /unexpected key\(s\): extra/],
  ['verifier.json model drifting from codex-review-defaults.json', 'plugins/analytics-verify/skills/analytics-verify/verifier.json',
    (m) => ({ ...m, model: ALT_MODEL }), /stale relative to codex-review-defaults\.json[\s\S]*verifier\.json/],
  ['verifier.json effort drifting from codex-review-defaults.json', 'plugins/analytics-verify/skills/analytics-verify/verifier.json',
    (m) => ({ ...m, effort: ALT_EFFORT }), /stale relative to codex-review-defaults\.json[\s\S]*verifier\.json/],
  ['verifier.json min_effort drifting from codex-review-defaults.json', 'plugins/analytics-verify/skills/analytics-verify/verifier.json',
    (m) => ({ ...m, min_effort: ALT_EFFORT }), /stale relative to codex-review-defaults\.json[\s\S]*verifier\.json/],
  ['README.md codex exec model drifting from codex-review-defaults.json', 'README.md',
    (src) => src.replace(`-m ${ACTIVE_DEFAULTS.model} \\`, `-m ${ALT_MODEL} \\`),
    /stale relative to codex-review-defaults\.json[\s\S]*README\.md/],
  ['ledger.md min_effort drifting from codex-review-defaults.json', 'plugins/analytics-verify/skills/analytics-verify/references/ledger.md',
    (src) => src.replace(`and \`min_effort\` (default\n${ACTIVE_DEFAULTS.effort}).`, `and \`min_effort\` (default\n${ALT_EFFORT}).`),
    /stale relative to codex-review-defaults\.json[\s\S]*ledger\.md/],
  ['analytics-verify SKILL.md bundled suffix drifting from codex-review-defaults.json', 'plugins/analytics-verify/skills/analytics-verify/SKILL.md',
    (src) => src.replace(`\`-${ACTIVE_DEFAULTS.model}\` slug`, `\`-${ALT_MODEL}\` slug`),
    /stale relative to codex-review-defaults\.json[\s\S]*SKILL\.md/],
  ['one cross-model-review.md command effort drifting from codex-review-defaults.json', 'plugins/workflow/skills/shared/cross-model-review.md',
    (src) => src.replace(`model_reasoning_effort="${ACTIVE_DEFAULTS.effort}"`, `model_reasoning_effort="${ALT_EFFORT}"`),
    new RegExp(`every Codex review command must name exactly one ${ACTIVE_DEFAULTS.familyLabel} model`)],
  ['cross-model-review.md model drifting from codex-review-defaults.json', 'plugins/workflow/skills/shared/cross-model-review.md',
    (src) => src.replaceAll(`-m ${ACTIVE_DEFAULTS.model}`, `-m ${ALT_MODEL}`),
    new RegExp(`every Codex review command must name exactly one ${ACTIVE_DEFAULTS.familyLabel} model`)],
  ['a conflicting reviewer effort on a continuation line in cross-model-review.md', 'plugins/workflow/skills/shared/cross-model-review.md',
    (src) => src.replace('  --output-schema "$SCHEMA" \\', `  -c 'model_reasoning_effort="${ALT_EFFORT}"' \\\n  --output-schema "$SCHEMA" \\`),
    /with no conflicting continuation flags/],
  ['a codex exec invocation substituting -c model= and --effort for required flags', 'plugins/workflow/skills/shared/cross-model-review.md',
    (src) => `${src}\ncodex exec --ignore-user-config -c 'model="${ACTIVE_DEFAULTS.model}"' --effort ${ACTIVE_DEFAULTS.effort} -s read-only\n`,
    /with no conflicting continuation flags/],
];

for (const [name, file, change, expected] of rows) {
  test(`the walk fails on ${name}`, () => {
    const { status, out } = mutate(file, change);
    assert.equal(status, 1, out);
    assert.match(out, expected, out);
  });
}

test('sync-agent-skills fails closed on a conflicting continuation effort and never partially writes when a later target fails', (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-defaults-atomic-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const clone = path.join(scratch, 'repo');
  const cleanHome = path.join(scratch, 'home');
  fs.mkdirSync(cleanHome);
  fs.cpSync(repo, clone, { recursive: true });
  const runIn = (argv) => spawnSync(process.execPath, argv, {
    cwd: clone,
    env: { PATH: process.env.PATH, HOME: cleanHome },
    encoding: 'utf8',
  });

  const reviewPath = path.join(clone, 'plugins/workflow/skills/shared/cross-model-review.md');
  const originalReview = fs.readFileSync(reviewPath, 'utf8');
  fs.writeFileSync(
    reviewPath,
    originalReview.replace('  --output-schema "$SCHEMA" \\', `  -c 'model_reasoning_effort="${ALT_EFFORT}"' \\\n  --output-schema "$SCHEMA" \\`),
  );
  const conflictCheck = runIn(['plugins/workflow-agents/scripts/sync-agent-skills.mjs', '--check']);
  assert.equal(conflictCheck.status, 1, conflictCheck.stdout + conflictCheck.stderr);
  assert.match(conflictCheck.stdout + conflictCheck.stderr, /with no conflicting continuation flags/);
  fs.writeFileSync(reviewPath, originalReview);

  const earlierTargets = [
    'plugins/workflow/skills/shared/cross-model-review.md',
    'plugins/analytics-verify/skills/analytics-verify/verifier.json',
    'plugins/analytics-verify/skills/analytics-verify/SKILL.md',
    'plugins/analytics-verify/skills/analytics-verify/references/ledger.md',
  ];
  const before = new Map(earlierTargets.map((rel) => [rel, fs.readFileSync(path.join(clone, rel), 'utf8')]));
  const readmePath = path.join(clone, 'README.md');
  const originalReadme = fs.readFileSync(readmePath, 'utf8');
  fs.writeFileSync(readmePath, originalReadme.replace('artifact reviews use', 'artifact reviews run'));
  fs.writeFileSync(path.join(clone, 'codex-review-defaults.json'), `${JSON.stringify({ model: ALT_MODEL, effort: ALT_EFFORT }, null, 2)}\n`);
  const failedSync = runIn(['plugins/workflow-agents/scripts/sync-agent-skills.mjs']);
  assert.notEqual(failedSync.status, 0, 'broken README anchor must abort sync');
  for (const rel of earlierTargets) {
    assert.equal(fs.readFileSync(path.join(clone, rel), 'utf8'), before.get(rel), `${rel} must remain unmodified when a later target fails`);
  }

  fs.writeFileSync(readmePath, originalReadme);
  const allTargets = [...earlierTargets, 'README.md'];
  const beforeMissingSkill = new Map(allTargets.map((rel) => [rel, fs.readFileSync(path.join(clone, rel), 'utf8')]));
  fs.rmSync(path.join(clone, 'plugins/workflow/skills/team/SKILL.md'));
  const failedMissingSkill = runIn(['plugins/workflow-agents/scripts/sync-agent-skills.mjs']);
  assert.notEqual(failedMissingSkill.status, 0, 'missing canonical skill must abort sync before any write');
  for (const rel of allTargets) {
    assert.equal(fs.readFileSync(path.join(clone, rel), 'utf8'), beforeMissingSkill.get(rel), `${rel} must remain unmodified when a canonical skill is missing`);
  }
});

test('editing codex-review-defaults.json and running sync-agent-skills updates every consumer cleanly and preserves unrelated prose', (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-defaults-sync-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const clone = path.join(scratch, 'repo');
  const cleanHome = path.join(scratch, 'home');
  fs.mkdirSync(cleanHome);
  fs.cpSync(repo, clone, { recursive: true });
  const runIn = (argv) => spawnSync(process.execPath, argv, {
    cwd: clone,
    env: { PATH: process.env.PATH, HOME: cleanHome },
    encoding: 'utf8',
  });
  const readmePath = path.join(clone, 'README.md');
  const customNote = 'Operational note preserved across default syncs.';
  fs.writeFileSync(
    readmePath,
    fs.readFileSync(readmePath, 'utf8').replace(
      '\n\nClaude-authored artifact reviews use',
      `\n\n${customNote}\n\nClaude-authored artifact reviews use`,
    ),
  );
  const defaultsPath = path.join(clone, 'codex-review-defaults.json');
  fs.writeFileSync(defaultsPath, `${JSON.stringify({ model: ALT_MODEL, effort: ALT_EFFORT }, null, 2)}\n`);
  assert.equal(runIn(['plugins/workflow-agents/scripts/sync-agent-skills.mjs', '--check']).status, 1);
  const synced = runIn(['plugins/workflow-agents/scripts/sync-agent-skills.mjs']);
  assert.equal(synced.status, 0, synced.stdout + synced.stderr);
  assert.equal(fs.readFileSync(readmePath, 'utf8').includes(customNote), true);
  for (const argv of [
    ['plugins/workflow-agents/scripts/sync-agent-skills.mjs', '--check'],
    ['scripts/check-plugin-boundaries.mjs'],
    ['evals/harness/parity-lint.mjs', '--all'],
    ['--test', 'evals/harness/parity-lint.test.mjs'],
  ]) {
    const result = runIn(argv);
    assert.equal(result.status, 0, `${argv.join(' ')} failed:\n${result.stdout}${result.stderr}`);
  }
  const verifier = JSON.parse(fs.readFileSync(path.join(clone, 'plugins/analytics-verify/skills/analytics-verify/verifier.json'), 'utf8'));
  assert.equal(verifier.model, ALT_MODEL);
  assert.equal(verifier.effort, ALT_EFFORT);
  assert.equal(verifier.min_effort, ALT_EFFORT);
  const expectedToken = new RegExp(`-m ${ALT_MODEL} -c 'model_reasoning_effort="${ALT_EFFORT}"'`);
  assert.match(fs.readFileSync(path.join(clone, 'plugins/workflow/skills/shared/cross-model-review.md'), 'utf8'), expectedToken);
  assert.match(fs.readFileSync(path.join(clone, 'plugins/workflow-agents/skills/shared/cross-model-review.md'), 'utf8'), expectedToken);
  fs.writeFileSync(defaultsPath, `${JSON.stringify({ model: ACTIVE_DEFAULTS.model, effort: ACTIVE_DEFAULTS.effort }, null, 2)}\n`);
  const rolledBack = runIn(['plugins/workflow-agents/scripts/sync-agent-skills.mjs']);
  assert.equal(rolledBack.status, 0, rolledBack.stdout + rolledBack.stderr);
  assert.equal(runIn(['plugins/workflow-agents/scripts/sync-agent-skills.mjs', '--check']).status, 0);
  assert.equal(fs.readFileSync(readmePath, 'utf8').includes(customNote), true);
});
