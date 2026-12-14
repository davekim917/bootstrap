import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function copyRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vendored-skill-pins-'));
  fs.cpSync(repoRoot, dir, {
    recursive: true,
    filter: (src) => !/(^|\/)(\.git|node_modules)(\/|$)/.test(path.relative(repoRoot, src)),
  });
  return dir;
}

function check(dir) {
  return spawnSync(process.execPath, [path.join(dir, 'scripts/check-plugin-boundaries.mjs')], { encoding: 'utf8' });
}

function withCopy(mutate) {
  const dir = copyRepo();
  try {
    mutate(dir);
    return check(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('the unmodified copy passes', () => {
  const r = withCopy(() => {});
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('a Claude manifest pointing elsewhere is refused', () => {
  const r = withCopy((dir) => {
    const f = path.join(dir, 'plugins/reframe/.claude-plugin/plugin.json');
    const m = JSON.parse(fs.readFileSync(f, 'utf8'));
    m.skills = ['./other-skills'];
    fs.writeFileSync(f, JSON.stringify(m, null, 2) + '\n');
  });
  assert.notEqual(r.status, 0);
  assert.match(r.stdout + r.stderr, /reframe\/\.claude-plugin\/plugin\.json skills must be/);
});

test('a Codex manifest pointing elsewhere is refused', () => {
  const r = withCopy((dir) => {
    const f = path.join(dir, 'plugins/reframe/.codex-plugin/plugin.json');
    const m = JSON.parse(fs.readFileSync(f, 'utf8'));
    m.skills = './other-skills/';
    fs.writeFileSync(f, JSON.stringify(m, null, 2) + '\n');
  });
  assert.notEqual(r.status, 0);
  assert.match(r.stdout + r.stderr, /reframe\/\.codex-plugin\/plugin\.json skills must be/);
});

test('a disable-model-invocation flag outside the frontmatter is refused', () => {
  const r = withCopy((dir) => {
    const f = path.join(dir, 'plugins/reframe/skills/reframe/SKILL.md');
    fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('disable-model-invocation: true\n', '') + 'disable-model-invocation: true\n');
  });
  assert.notEqual(r.status, 0);
  assert.match(r.stdout + r.stderr, /reframe\/SKILL\.md frontmatter must set disable-model-invocation: true/);
});

test('an openai.yaml that is not exactly the policy block is refused', () => {
  const r = withCopy((dir) => {
    fs.writeFileSync(
      path.join(dir, 'plugins/reframe/skills/reframe/agents/openai.yaml'),
      'policy:\n  note: |\n    allow_implicit_invocation: false\n  allow_implicit_invocation: true\n',
    );
  });
  assert.notEqual(r.status, 0);
  assert.match(r.stdout + r.stderr, /reframe\/agents\/openai\.yaml must set policy\.allow_implicit_invocation: false/);
});

test('a body-only edit of the vendored reframe skill is refused by its digest', () => {
  const r = withCopy((dir) => {
    const f = path.join(dir, 'plugins/reframe/skills/reframe/SKILL.md');
    fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('No padding.', 'No padding at all.'));
  });
  assert.notEqual(r.status, 0);
  assert.match(r.stdout + r.stderr, /reframe\/SKILL\.md must be upstream pstack verbatim/);
  assert.doesNotMatch(r.stdout + r.stderr, /frontmatter must set/);
});

test('an edited vendored skill is refused', () => {
  const r = withCopy((dir) => {
    fs.appendFileSync(path.join(dir, 'plugins/reframe/skills/sharpen/SKILL.md'), 'Also do more.\n');
  });
  assert.notEqual(r.status, 0);
  assert.match(r.stdout + r.stderr, /sharpen\/SKILL\.md must be upstream pstack verbatim/);
});

for (const [file, reason] of [
  ['skills/socratic-tutor/SKILL.md', /socratic-tutor\/SKILL\.md must be upstream/],
  ['LICENSE.md', /socratic-tutor\/LICENSE\.md must be upstream/],
]) {
  test(`socratic-tutor rejects an edit to ${file}`, () => {
    const r = withCopy((dir) => {
      fs.appendFileSync(path.join(dir, 'plugins/socratic-tutor', file), '\n');
    });
    assert.notEqual(r.status, 0);
    assert.match(r.stdout + r.stderr, reason);
  });
}

test('socratic-tutor must allow implicit invocation in Codex', () => {
  const r = withCopy((dir) => {
    const agents = path.join(dir, 'plugins/socratic-tutor/skills/socratic-tutor/agents');
    fs.mkdirSync(agents, { recursive: true });
    fs.writeFileSync(path.join(agents, 'openai.yaml'), 'policy:\n  allow_implicit_invocation: false\n');
  });
  assert.notEqual(r.status, 0);
  assert.match(r.stdout + r.stderr, /socratic-tutor.*openai\.yaml/);
});
