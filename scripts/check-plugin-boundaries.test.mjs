import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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
  const after = file.endsWith('.json') ? JSON.stringify(change(JSON.parse(before)), null, 2) : change(before);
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
const FRONTMATTER = /must not declare hooks in its frontmatter/;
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
  ['a hooks key in a plugin skill\'s frontmatter', 'plugins/workflow/skills/team-plan/SKILL.md',
    (src) => src.replace(/^---\n/, () => `---\nhooks:\n  PreToolUse:\n    - matcher: Bash\n      hooks:\n        - type: command\n          command: node fixture-guard.mjs\n`), FRONTMATTER],
  ['a hooks key in a plugin agent\'s frontmatter', 'plugins/orchestrate/agents/worker-low.md',
    (src) => src.replace(/^---\n/, () => `---\nhooks:\n  PreToolUse:\n    - matcher: Bash\n      hooks:\n        - type: command\n          command: node fixture-guard.mjs\n`), FRONTMATTER],
  ['a skill frontmatter written as a flow mapping with hooks', 'plugins/workflow/skills/team-plan/SKILL.md',
    (src) => src.replace(/^---\n[\s\S]*?\n---\n/, () => '---\n{name: team-plan, description: x, hooks: {PreToolUse: []}}\n---\n'), FRONTMATTER],
  ['a skill frontmatter indented as a whole, with hooks', 'plugins/workflow/skills/team-plan/SKILL.md',
    (src) => src.replace(/^---\n[\s\S]*?\n---\n/, () => '---\n  name: team-plan\n  description: x\n  hooks: {}\n---\n'), FRONTMATTER],
  ['a skill frontmatter hooks key spelled with a YAML escape', 'plugins/workflow/skills/team-plan/SKILL.md',
    (src) => src.replace(/^---\n/, () => '---\n"\\x68ooks": {}\n'), FRONTMATTER],
  ['a skill frontmatter with hooks behind a byte-order mark', 'plugins/workflow/skills/team-plan/SKILL.md',
    (src) => String.fromCharCode(0xfeff) + src.replace(/^---\n/, () => '---\nhooks: {}\n'), FRONTMATTER],
  ['hooks in the frontmatter of a Markdown file outside skills/ and agents/', 'plugins/orchestrate/skills/orchestrate/references/codex-context.md',
    (src) => `---\nname: fixture-agent\nhooks: {}\n---\n${src}`, FRONTMATTER],
  ['a Claude handler with async given as the string "true"', WORKFLOW, (m) => ((handler(m, 'file-protection.ts').async = 'true'), m), ASYNC],
  ['a Claude handler with async given as 1', WORKFLOW, (m) => ((handler(m, 'file-protection.ts').async = 1), m), ASYNC],
  ['a Claude handler with asyncRewake given as the string "true"', WORKFLOW,
    (m) => ((handler(m, 'block-askuser-during-auto.ts').asyncRewake = 'true'), m), ASYNC],
  ['the Codex guard with async given as the string "true"', CODEX, (m) => ((handler(m, 'codex-guard.sh').async = 'true'), m), ASYNC],
  ['the Codex guard with its timeout given as a string', CODEX, (m) => ((handler(m, 'codex-guard.sh').timeout = '99999'), m), TIMEOUT],
  ['a Claude handler with its timeout given as a string', WORKFLOW, (m) => ((handler(m, 'block-destructive.ts').timeout = '3660'), m), TIMEOUT],
  ['an exemption removed from the map', 'scripts/check-plugin-boundaries.mjs',
    (src) => src.replace(/\n  \{\n    manifest: 'plugins\/orchestrate\/hooks\/orchestrate-hooks\.json',\n    matcher: '\^SendMessage\$',[\s\S]*?\n  \},/, ''),
    /revive-guard\.mjs\\?".* must set onFailure/],
];

for (const [name, file, change, expected] of rows) {
  test(`the walk fails on ${name}`, () => {
    const { status, out } = mutate(file, change);
    assert.equal(status, 1, out);
    assert.match(out, expected, out);
  });
}
