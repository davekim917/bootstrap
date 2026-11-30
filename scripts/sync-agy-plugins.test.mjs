import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { NOT_FOR_AGY, frontmatterProblems, planAgyPlugins, staleFiles, writeFiles } from './sync-agy-plugins.mjs';

let repo;
const put = (relative, content = '{}') => {
  const file = path.join(repo, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};
const skill = (name) => `---\nname: ${name}\ndescription: Does one thing.\n---\nBody\n`;
const codexManifest = (name) => JSON.stringify({ name, version: '1.0.0', hooks: './hooks/x.json', skills: './skills/' });

beforeEach(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-plugins-'));
  for (const plugin of Object.keys(NOT_FOR_AGY)) put(`plugins/${plugin}/.codex-plugin/plugin.json`, codexManifest(plugin));
  put('plugins/orchestrate/agents/worker-low.md', '');
  put('plugins/claude-only/.claude-plugin/plugin.json');
  put('plugins/claude-only/skills/alpha/SKILL.md', skill('alpha'));
  put('plugins/one/.codex-plugin/plugin.json', codexManifest('one'));
  put('plugins/one/skills/alpha/SKILL.md', skill('alpha'));
  put('plugins/one/hooks/one-codex-hooks.json');
  put('plugins/one/always-on.md', '# Rule\n');
  put('plugins/two/.codex-plugin/plugin.json', codexManifest('two'));
  put('plugins/two/skills/beta/SKILL.md', skill('beta'));
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

test('only portable Codex plugins get a manifest, and only a directive becomes a rule', () => {
  const { files, problems } = planAgyPlugins(repo);
  assert.deepEqual(problems, []);
  assert.deepEqual([...files.keys()], [
    'plugins/one/.antigravity-plugin/plugin.json',
    'plugins/one/rules/AGENTS.md',
    'plugins/two/.antigravity-plugin/plugin.json',
  ]);
  assert.equal(files.get('plugins/one/rules/AGENTS.md'), '# Rule\n');
  assert.deepEqual(JSON.parse(files.get('plugins/one/.antigravity-plugin/plugin.json')), { name: 'one' });
});

test('a missing, edited or linked generated file is stale', () => {
  const { files } = planAgyPlugins(repo);
  for (const [relative, content] of files) put(relative, content);
  assert.deepEqual(staleFiles(repo, files), []);
  fs.rmSync(path.join(repo, 'plugins/two/.antigravity-plugin/plugin.json'));
  put('plugins/one/.antigravity-plugin/plugin.json', '{"name":"other"}');
  fs.rmSync(path.join(repo, 'plugins/one/rules/AGENTS.md'));
  fs.symlinkSync('../always-on.md', path.join(repo, 'plugins/one/rules/AGENTS.md'));
  const stale = staleFiles(repo, files);
  assert.deepEqual(stale, [...files.keys()]);

  put('plugins/one/always-on.md', 'kept\n');
  writeFiles(repo, files, stale);
  assert.deepEqual(staleFiles(repo, files), []);
  assert.equal(fs.readFileSync(path.join(repo, 'plugins/one/always-on.md'), 'utf8'), 'kept\n');
});

test('a linked generated directory is reported and never written through', () => {
  fs.mkdirSync(path.join(repo, 'elsewhere'));
  fs.symlinkSync('../../elsewhere', path.join(repo, 'plugins/one/rules'));
  const { files, problems } = planAgyPlugins(repo);
  assert.match(problems.join('\n'), /plugins\/one\/rules is a link/);
  writeFiles(repo, files, staleFiles(repo, files));
  assert.deepEqual(fs.readdirSync(path.join(repo, 'elsewhere')), []);
});

for (const link of ['plugins/linked', 'plugins/one/skills/linked']) {
  test(`fails on a linked ${link}`, () => {
    fs.symlinkSync(path.join(repo, 'plugins/two'), path.join(repo, link));
    assert.match(planAgyPlugins(repo).problems.join('\n'), /linked is a link/);
  });
}

test('fails when a plugin declares skills and ships none', () => {
  fs.rmSync(path.join(repo, 'plugins/two/skills'), { recursive: true });
  const problems = planAgyPlugins(repo).problems.join('\n');
  assert.match(problems, /plugins\/two\/skills has no skill/);
  assert.match(problems, /two has no skill or rule/);
});

for (const [label, relative, content, expected] of [
  ['root hooks.json', 'plugins/one/hooks.json', '{}', /plugins\/one\/hooks\.json must not exist/],
  ['root hooks.json of a plugin agy does not get', 'plugins/claude-only/hooks.json', '{}', /plugins\/claude-only\/hooks\.json must not exist/],
  ['staged hooks/hooks.json', 'plugins/one/hooks/hooks.json', '{}', /hooks\/hooks\.json must not exist/],
  ['MCP servers', 'plugins/one/mcp_config.json', '{}', /mcp_config\.json must not exist/],
  ['subagents', 'plugins/one/agents/worker.md', '', /plugins\/one\/agents must not exist/],
  ['second manifest', 'plugins/one/plugin.json', '{}', /plugins\/one\/plugin\.json must not exist/],
  ['manifest on a plugin agy does not get', 'plugins/claude-only/.antigravity-plugin/plugin.json', '{}', /claude-only\/\.antigravity-plugin must not exist/],
  ['rule with no directive behind it', 'plugins/two/rules/AGENTS.md', 'x', /plugins\/two\/rules\/AGENTS\.md is not generated/],
  ['extra rule file', 'plugins/one/rules/extra.md', 'x', /rules\/extra\.md is not generated/],
  ['duplicate plugin name', 'plugins/two/.codex-plugin/plugin.json', codexManifest('one'), /share the plugin name one/],
  ['duplicate skill name', 'plugins/two/skills/alpha/SKILL.md', skill('alpha'), /skill alpha is in both/],
  ['rule file over the cap', 'plugins/one/always-on.md', 'x'.repeat(24_001), /truncates a rule file/],
  ['include in a directive', 'plugins/one/always-on.md', 'See @[more](more.md)', /include/],
]) {
  test(`fails on: ${label}`, () => {
    put(relative, content);
    const { problems } = planAgyPlugins(repo);
    assert.ok(problems.some((problem) => expected.test(problem)), problems.join('\n'));
  });
}

test('fails when the rules together exceed the aggregate budget, each file being under its cap', () => {
  put('plugins/one/always-on.md', 'x'.repeat(10_001));
  put('plugins/two/always-on.md', 'x'.repeat(10_000));
  assert.deepEqual(planAgyPlugins(repo).problems, ["agy rules total 20001 bytes, over the 20000 that keep them inside agy's rules budget"]);
});

test('fails on an exemption for a plugin that is not a Codex plugin', () => {
  fs.rmSync(path.join(repo, 'plugins/comment-rule/.codex-plugin/plugin.json'));
  assert.match(planAgyPlugins(repo).problems.join('\n'), /NOT_FOR_AGY lists comment-rule/);
});

for (const [label, frontmatter, expected] of [
  ['folded description', 'name: alpha\ndescription: >\n  Two: lines\n  here.', null],
  ['quoted description with a colon', "name: alpha\ndescription: 'Use it: now. It''s safe.'", null],
  ['plain description with a colon and space', 'name: alpha\ndescription: Use it: now', /plain YAML scalar/],
  ['colon on a continued plain line', 'name: alpha\ndescription: Use\n  it: now', /plain YAML scalar/],
  ['comment inside a plain description', 'name: alpha\ndescription: Use #1', /plain YAML scalar/],
  ['text after a quoted description', 'name: alpha\ndescription: "Use it."\n  stray', /after its quoted string/],
  ['boolean description', 'name: alpha\ndescription: true', /not a string/],
  ['repeated field', 'name: alpha\ndescription: a\ndescription: b', /repeats description/],
  ['no description', 'name: alpha', /has no description/],
  ['empty description', 'name: alpha\ndescription:', /is empty/],
  ['name that is not the directory', 'name: other\ndescription: x', /is not its directory name/],
]) {
  test(`frontmatter: ${label}`, () => {
    const problems = frontmatterProblems(`---\n${frontmatter}\n---\nBody\n`, 'alpha').join('\n');
    if (expected === null) assert.equal(problems, '');
    else assert.match(problems, expected);
  });
}
