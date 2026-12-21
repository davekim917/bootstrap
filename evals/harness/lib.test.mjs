import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// resolveSkillDir must resolve STRICTLY within the requested family — no cross-family
// fallback. A silent fallback would let a Claude baseline (prefer='workflow') evaluate the
// port instead of the original, masking a parity regression. BOOTSTRAP_PLUGINS_DIR is read
// at module-eval time, so import lib.mjs fresh (cache-busted) AFTER setting it.
test('resolveSkillDir: strict to requested family — no cross-family fallback (anti-masking)', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plugins-'));
  const mk = (fam, name) => {
    const d = path.join(root, fam, 'skills', name);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'SKILL.md'), '# x');
    return d;
  };
  const portOnly = mk('workflow-agents', 'only-in-port');
  const bothW = mk('workflow', 'in-both');
  const bothC = mk('workflow-agents', 'in-both');
  process.env.BOOTSTRAP_PLUGINS_DIR = root;
  try {
    const { resolveSkillDir } = await import('./lib.mjs?strict=' + Date.now());
    // The masking hazard: a baseline asking for the ORIGINAL must NOT silently get the port.
    assert.equal(resolveSkillDir('only-in-port', 'workflow'), null, 'baseline must not fall back to the port');
    assert.equal(resolveSkillDir('only-in-port', 'workflow-agents'), portOnly, 'port resolves in its own family');
    assert.equal(resolveSkillDir('in-both', 'workflow'), bothW, 'baseline resolves the original');
    assert.equal(resolveSkillDir('in-both', 'workflow-agents'), bothC, 'port resolves the augmented copy');
    assert.equal(resolveSkillDir('does-not-exist', 'workflow-agents'), null, 'truly-missing skill ⇒ null');
  } finally {
    delete process.env.BOOTSTRAP_PLUGINS_DIR;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// `orchestrate` lives in its own plugin now, so one runtime family spans two
// directories — and that plugin is a SINGLE directory with two manifests, so both
// families resolve the same file. Searching both must not reopen the masking
// hazard above: a Claude baseline still has to miss a skill that exists only on
// the Codex side of the WORKFLOW pair, which is where a separately-authored port
// actually lives.
test('resolveSkillDir: spans the orchestrate plugin without crossing runtimes', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plugins-orch-'));
  const mk = (fam, name) => {
    const d = path.join(root, fam, 'skills', name);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'SKILL.md'), '# x');
    return d;
  };
  const orchestrate = mk('orchestrate', 'orchestrate');
  const codexOnly = mk('workflow-agents', 'port-only');
  process.env.BOOTSTRAP_PLUGINS_DIR = root;
  try {
    const { resolveSkillDir } = await import('./lib.mjs?orch=' + Date.now());
    // One directory, both runtimes: there is no second copy to resolve to.
    assert.equal(resolveSkillDir('orchestrate', 'workflow'), orchestrate);
    assert.equal(resolveSkillDir('orchestrate', 'workflow-agents'), orchestrate);
    assert.equal(resolveSkillDir('port-only', 'workflow'), null, 'baseline must not fall back to the port');
    assert.equal(resolveSkillDir('port-only', 'workflow-agents'), codexOnly);
  } finally {
    delete process.env.BOOTSTRAP_PLUGINS_DIR;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// Single-source advisory plugins (one directory, every runtime's manifest) have no
// port to mask, so their suites resolve from the plugin itself for every runtime,
// while a workflow-family skill named the same way stays strict.
test('resolveSuiteSkill: single-source plugin resolves for every runtime; family stays strict', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plugins-suite-'));
  const mk = (rel) => {
    const d = path.join(root, rel);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'SKILL.md'), '# x');
    return d;
  };
  const advisory = mk('advisory/skills/advisory');
  const portOnly = mk('workflow-agents/skills/port-only');
  process.env.BOOTSTRAP_PLUGINS_DIR = root;
  try {
    const { resolveSuiteSkill, suiteSkills } = await import('./lib.mjs?suite=' + Date.now());
    assert.equal(resolveSuiteSkill({ plugin: 'advisory', skill: 'advisory' }, 'workflow'), advisory);
    assert.equal(resolveSuiteSkill({ plugin: 'advisory', skill: 'advisory' }, 'workflow-agents'), advisory);
    assert.equal(resolveSuiteSkill({ plugin: 'advisory', skill: 'missing' }, 'workflow'), null);
    assert.equal(resolveSuiteSkill({ plugin: 'workflow-agents', skill: 'port-only' }, 'workflow'), null, 'baseline must not fall back to the port');
    assert.equal(resolveSuiteSkill({ skill: 'port-only' }, 'workflow-agents'), portOnly);

    assert.deepEqual(suiteSkills(null), []);
    assert.deepEqual(suiteSkills({ required_substrings: ['x'] }), []);
    assert.deepEqual(suiteSkills({ plugin: 'advisory', skill: 'advisory', required_substrings: ['x'] }), [
      { plugin: 'advisory', skill: 'advisory', required_substrings: ['x'], required_references: undefined, dispatch_must_name: undefined },
    ]);
    const list = [{ plugin: 'a', skill: 'a' }, { plugin: 'b', skill: 'b' }];
    assert.deepEqual(suiteSkills({ skills: list, skill: 'ignored' }), list);
  } finally {
    delete process.env.BOOTSTRAP_PLUGINS_DIR;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('lintEntries: keeps each entry\'s dispatch_must_name, falls back to the suite, and refuses an empty suite', async () => {
  const { lintEntries, suiteSkills } = await import('./lib.mjs');
  assert.deepEqual(suiteSkills({ skill: 'one', dispatch_must_name: ['Codex'] })[0].dispatch_must_name, ['Codex']);

  const single = lintEntries('suite', { skills: [{ plugin: 'p', skill: 's', dispatch_must_name: ['Codex', 'OpenCode'] }] });
  assert.deepEqual(single.map((e) => e.dispatch_must_name), [['Codex', 'OpenCode']]);

  const fallback = lintEntries('suite', { dispatch_must_name: ['Claude'], skills: [{ skill: 'a' }, { skill: 'b', dispatch_must_name: ['Codex'] }] });
  assert.deepEqual(fallback.map((e) => e.dispatch_must_name), [['Claude'], ['Codex']]);

  assert.deepEqual(lintEntries('named-by-suite', {}).map((e) => e.skill), ['named-by-suite']);
  assert.throws(() => lintEntries('empty', { skills: [] }), /declares no skills to lint/);
});

test('lint.mjs exits non-zero on a suite that declares no skills', async () => {
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const harness = path.dirname(fileURLToPath(import.meta.url));
  // lint.mjs resolves its argument under evals/suites; a relative path keeps the fixture in tmp.
  const suiteDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lint-empty-'));
  const name = path.relative(path.join(harness, '..', 'suites'), suiteDir);
  try {
    fs.writeFileSync(path.join(suiteDir, 'anchors.json'), JSON.stringify({ skills: [] }));
    const r = spawnSync(process.execPath, [path.join(harness, 'lint.mjs'), name], { encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /declares no skills to lint/);
    assert.doesNotMatch(r.stdout, /PASS/);
  } finally {
    fs.rmSync(suiteDir, { recursive: true, force: true });
  }
});

test('skillFrontmatter: keeps only the frontmatter block and refuses a SKILL.md without one', async () => {
  const { skillFrontmatter } = await import('./lib.mjs');
  const body = '---\nname: wwed\ndescription: >\n  Cut things.\n---\n\n# wwed\n\n## Boundaries\n| row |\n';
  assert.equal(skillFrontmatter(body), '---\nname: wwed\ndescription: >\n  Cut things.\n---\n');
  assert.equal(skillFrontmatter('---\nname: x\n---'), '---\nname: x\n---\n');
  assert.throws(() => skillFrontmatter('# no frontmatter\n---\n', 'wwed'), /wwed: SKILL.md has no YAML frontmatter/);
});

test('modelLabel: names the ids a floating word ran on, and says when none was reported', async () => {
  const { modelLabel } = await import('./lib.mjs');
  assert.equal(modelLabel('sonnet', ['claude-example-1', 'claude-example-1']), 'sonnet (ran claude-example-1)');
  assert.equal(modelLabel('sonnet', ['claude-example-1', 'claude-example-2']), 'sonnet (ran claude-example-1, claude-example-2)');
  assert.equal(modelLabel('claude-example-1', ['claude-example-1']), 'claude-example-1');
  assert.equal(modelLabel('sonnet', []), 'sonnet (resolved id not reported)');
});
