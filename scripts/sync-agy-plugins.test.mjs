import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { NOT_FOR_AGY, frontmatterProblems, planAgyPlugins, staleFiles, syncAgyPlugins } from './sync-agy-plugins.mjs';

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
  assert.deepEqual(JSON.parse(files.get('plugins/one/.antigravity-plugin/plugin.json')), { name: 'one', version: '1.0.0' });
});

test('a missing or edited generated file is stale until written', () => {
  const { files } = planAgyPlugins(repo);
  syncAgyPlugins(repo, { check: false });
  assert.deepEqual(staleFiles(repo, files), []);
  fs.rmSync(path.join(repo, 'plugins/two/.antigravity-plugin/plugin.json'));
  fs.rmSync(path.join(repo, 'plugins/one/rules/AGENTS.md'));
  put('elsewhere.md', '# Old\n');
  fs.linkSync(path.join(repo, 'elsewhere.md'), path.join(repo, 'plugins/one/rules/AGENTS.md'));
  assert.deepEqual(staleFiles(repo, files), ['plugins/one/rules/AGENTS.md', 'plugins/two/.antigravity-plugin/plugin.json']);
  syncAgyPlugins(repo, { check: false });
  assert.deepEqual(staleFiles(repo, files), []);
  assert.equal(fs.readFileSync(path.join(repo, 'elsewhere.md'), 'utf8'), '# Old\n');
});

const outside = () => path.join(repo, 'outside');
for (const [label, link, replaces] of [
  ['plugins/ itself', 'plugins'],
  ['a plugin', 'plugins/one'],
  ['a manifest directory', 'plugins/one/.codex-plugin', 'unreadable'],
  ['the Codex manifest', 'plugins/one/.codex-plugin/plugin.json', 'unreadable'],
  ['the directive', 'plugins/one/always-on.md', 'unreadable'],
  ['a directory named node_modules', 'plugins/node_modules/rules', 'new'],
  ['a skill', 'plugins/one/skills/alpha'],
  ['a generated file', 'plugins/one/rules/AGENTS.md', 'new'],
  ['a generated directory', 'plugins/one/rules', 'new'],
  ['a dangling link', 'plugins/one/dangling', 'dangling'],
]) {
  test(`a link at ${label} stops the run before anything is read or written`, () => {
    const target = path.join(repo, link);
    if (replaces === undefined) fs.renameSync(target, outside());
    else if (replaces !== 'dangling') fs.mkdirSync(outside());
    // Reading a directory as a file throws, so a read before the link check fails the test.
    if (replaces === 'unreadable') {
      fs.mkdirSync(path.join(outside(), 'plugin.json'));
      fs.rmSync(target, { recursive: true });
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.symlinkSync(outside(), target);
    const { files, problems } = planAgyPlugins(repo);
    assert.deepEqual([...files], []);
    assert.deepEqual(problems, [`${link} is a link; nothing under plugins/ may be outside node_modules, so nothing was read or written`]);
  });
}

test("a package manager's links are not a plugin's", () => {
  fs.mkdirSync(path.join(repo, 'plugins/one/hooks/node_modules/.bin'), { recursive: true });
  fs.symlinkSync('../x', path.join(repo, 'plugins/one/hooks/node_modules/.bin/x'));
  assert.deepEqual(planAgyPlugins(repo).problems, []);
});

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

for (const [label, directive] of [
  ['over the file cap', 'x'.repeat(24_001)],
  ['over the total', 'x'.repeat(20_001)],
]) {
  test(`write mode changes nothing when a rule is ${label}`, () => {
    syncAgyPlugins(repo, { check: false });
    put('plugins/one/always-on.md', directive);
    fs.rmSync(path.join(repo, 'plugins/two/.antigravity-plugin/plugin.json'));
    const { problems, written } = syncAgyPlugins(repo, { check: false });
    assert.notEqual(problems.length, 0);
    assert.deepEqual(written, []);
    assert.equal(fs.readFileSync(path.join(repo, 'plugins/one/rules/AGENTS.md'), 'utf8'), '# Rule\n');
    assert.equal(fs.existsSync(path.join(repo, 'plugins/two/.antigravity-plugin/plugin.json')), false);
  });
}

test('a write that fails leaves the old file and no temporary one', (t) => {
  syncAgyPlugins(repo, { check: false });
  put('plugins/one/always-on.md', '# New\n');
  t.mock.method(fs, 'renameSync', () => {
    throw new Error('disk full');
  });
  assert.throws(() => syncAgyPlugins(repo, { check: false }), /disk full/);
  assert.deepEqual(fs.readdirSync(path.join(repo, 'plugins/one/rules')), ['AGENTS.md']);
  assert.equal(fs.readFileSync(path.join(repo, 'plugins/one/rules/AGENTS.md'), 'utf8'), '# Rule\n');
});

test('check mode reports drift and writes nothing', () => {
  const { problems } = syncAgyPlugins(repo, { check: true });
  assert.equal(problems.filter((problem) => /is stale or missing/.test(problem)).length, 3);
  assert.equal(fs.existsSync(path.join(repo, 'plugins/one/rules')), false);
});

test('fails on an exemption for a plugin that is not a Codex plugin', () => {
  fs.rmSync(path.join(repo, 'plugins/orchestrate/.codex-plugin/plugin.json'));
  assert.match(planAgyPlugins(repo).problems.join('\n'), /NOT_FOR_AGY lists orchestrate/);
});

for (const [label, frontmatter, expected] of [
  ['folded description', 'name: alpha\ndescription: >\n  Two: lines\n  here.', null],
  ['quoted description with a colon', "name: alpha\ndescription: 'Use it: now. It''s safe.'", null],
  ['plain description with a colon and space', 'name: alpha\ndescription: Use it: now', /does not parse/],
  ['folded block that loses indentation', 'name: alpha\ndescription: >\n    Four\n  two', /does not parse/],
  ['literal block that loses indentation', 'name: alpha\ndescription: |\n    Four\n  two', /does not parse/],
  ['text after a quoted description', 'name: alpha\ndescription: "Use it."\n  stray', /does not parse/],
  ['second document', 'name: alpha\ndescription: x\n--- \nb: 1', /not a mapping/],
  ['boolean description', 'name: alpha\ndescription: true', /description is not a non-empty string/],
  ['no description', 'name: alpha', /description is not a non-empty string/],
  ['repeated field', 'name: alpha\ndescription: a\ndescription: b', /repeats description/],
  ['quoted repeated field', 'name: alpha\ndescription: a\n"description": b', /not a plain "key:"/],
  ['escaped repeated field', 'name: alpha\ndescription: a\n"descript\\x69on": b', /not a plain "key:"/],
  ['indented mapping with a repeated field', '  name: alpha\n  description: a\n  description: b', /not a plain "key:"/],
  ['flow mapping with a repeated field', '{name: alpha, description: a, description: b}', /not a plain "key:"/],
  ['key inside a quoted string', 'name: alpha\ndescription: "a\nextra: b"', /does not parse|only looks like a key/],
  ['name that is not the directory', 'name: other\ndescription: x', /is not its directory name/],
]) {
  test(`frontmatter: ${label}`, () => {
    const [problems] = frontmatterProblems([{ name: 'alpha', text: `---\n${frontmatter}\n---\nBody\n` }]);
    if (expected === null) assert.deepEqual(problems, []);
    else assert.match(problems.join('\n'), expected);
  });
}

test('the frontmatter does not reach bun through stdin', () => {
  const bin = path.join(repo, 'bin');
  const { PATH } = process.env;
  put('bin/bun', '#!/bin/sh\nPATH="$REAL_PATH" exec bun "$@" </dev/null\n');
  fs.chmodSync(path.join(bin, 'bun'), 0o755);
  Object.assign(process.env, { REAL_PATH: PATH, PATH: `${bin}:${PATH}` });
  try {
    assert.deepEqual(frontmatterProblems([{ name: 'alpha', text: skill('alpha') }]), [[]]);
  } finally {
    process.env.PATH = PATH;
    delete process.env.REAL_PATH;
  }
});

test('CRLF frontmatter is read like LF', () => {
  const crlf = (frontmatter) => ({ name: 'alpha', text: `---\n${frontmatter}\n---\nBody\n`.replaceAll('\n', '\r\n') });
  const [good, repeated] = frontmatterProblems([
    crlf('name: alpha\ndescription: >\n  Two: lines\n  here.'),
    crlf('name: alpha\ndescription: a\ndescription: b'),
  ]);
  assert.deepEqual(good, []);
  assert.deepEqual(repeated, ['frontmatter repeats description']);
});

test("a skill's frontmatter problem names the skill", () => {
  put('plugins/two/skills/beta/SKILL.md', '---\nname: beta\n---\n');
  assert.deepEqual(planAgyPlugins(repo).problems, ['plugins/two/skills/beta/SKILL.md frontmatter description is not a non-empty string']);
});
