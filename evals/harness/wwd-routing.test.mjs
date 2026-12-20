import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { evalCheck } from './score.mjs';
import { emptyTranscript } from './transcript.mjs';

// The WW*D family routes by frontmatter description alone, so the descriptions, the shared
// Boundaries block and the published metadata are the routing contract. The behavioral
// half lives in evals/suites/wwd-routing; this file checks it and the contract without a model.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const readJson = (rel) => JSON.parse(read(rel));

const FAMILY = ['wwed', 'wwpd', 'wwdd'];
const ROUTED = {
  wwed: 'plugins/wwed/skills/wwed/SKILL.md',
  wwpd: 'plugins/wwpd/skills/wwpd/SKILL.md',
  wwdd: 'plugins/wwdd/skills/wwdd/SKILL.md',
  'analytics-verify': 'plugins/analytics-verify/skills/analytics-verify/SKILL.md',
  'team-plan': 'plugins/workflow/skills/team-plan/SKILL.md',
};
const GENERIC_TRIGGERS = ['what do I do?', "what's next?", 'what does this mean?', 'is this the right way?', 'is this done?'];

function description(body) {
  const fm = /^---\n([\s\S]*?)\n---/.exec(body);
  assert.ok(fm, 'SKILL.md has frontmatter');
  const lines = fm[1].split('\n');
  const start = lines.findIndex((line) => /^description\s*:/.test(line));
  assert.ok(start >= 0, 'frontmatter has a description');
  const inline = lines[start].replace(/^description\s*:\s*/, '');
  if (inline && !/^[>|][-+]?$/.test(inline)) return inline.trim();
  const folded = [];
  for (const line of lines.slice(start + 1)) {
    if (!/^\s+\S/.test(line)) break;
    folded.push(line.trim());
  }
  return folded.join(' ');
}

const desc = (name) => description(read(ROUTED[name]));

test('wwpd description: "data" appears only as app data models', () => {
  const d = desc('wwpd');
  const hits = [...d.matchAll(/\bdata\b/gi)];
  assert.ok(hits.length > 0, 'wwpd still claims app data models');
  for (const m of hits) {
    const around = d.slice(Math.max(0, m.index - 4), m.index + 'data models'.length);
    assert.match(around, /^app data models?/i, `bare "data" in wwpd description near: ${d.slice(m.index - 20, m.index + 30)}`);
  }
});

test('wwpd description: generic triggers are scoped to building software', () => {
  const clauses = desc('wwpd').split(/[.;]/);
  for (const phrase of GENERIC_TRIGGERS) {
    const clause = clauses.find((c) => c.toLowerCase().includes(phrase.toLowerCase()));
    assert.ok(clause, `wwpd description lists "${phrase}"`);
    assert.match(clause, /\b(software|code|coding|app)\b/i, `"${phrase}" is not tied to a software-building context`);
  }
});

test('family descriptions carry mutual negative boundaries', () => {
  const wwpd = desc('wwpd');
  const toWwdd = wwpd.split(/[.;]/).find((c) => c.includes('wwdd'));
  assert.ok(toWwdd, 'wwpd routes something to wwdd');
  assert.match(toWwdd, /analytics/i);
  assert.match(toWwdd, /metrics/i);
  assert.match(toWwdd, /\bML\b/);
  assert.match(wwpd.split(/[.;]/).find((c) => c.includes('wwed')) ?? '', /(exist|cut)/i, 'wwpd routes scope and cuts to wwed');

  const wwed = desc('wwed');
  assert.match(wwed, /wwpd/);
  assert.match(wwed, /wwdd/);

  const wwdd = desc('wwdd');
  for (const other of ['wwed', 'wwpd', 'analytics-verify']) assert.match(wwdd, new RegExp(other));
});

test('routed descriptions fit the 1024-character skill description limit', () => {
  for (const name of Object.keys(ROUTED)) {
    const length = desc(name).length;
    assert.ok(length > 0 && length <= 1024, `${name} description is ${length} characters`);
  }
});

test('the three family skills share one Boundaries block that names every route', () => {
  const blocks = FAMILY.map((name) => {
    const body = read(ROUTED[name]);
    const start = body.indexOf('## Boundaries\n');
    assert.ok(start >= 0, `${name} has a Boundaries section`);
    const own = body.indexOf(`This skill is the \`${name}\` row.`, start);
    assert.ok(own > start, `${name} Boundaries ends with its own row line`);
    return body.slice(start, own);
  });
  assert.equal(blocks[1], blocks[0], 'wwpd Boundaries block differs from wwed');
  assert.equal(blocks[2], blocks[0], 'wwdd Boundaries block differs from wwed');
  for (const route of ['`wwed`', '`wwpd`', '`wwdd`', '`analytics-verify`', '`team-*`']) {
    assert.ok(blocks[0].includes(route), `shared Boundaries block names ${route}`);
  }
});

test('routing case: one gate per prompt, every route covered, decoys present', () => {
  const caseDir = 'evals/suites/wwd-routing/case-family-routing';
  const prompts = new Map(
    [...read(`${caseDir}/input.md`).matchAll(/^P(\d+): (.+)$/gm)].map((m) => [Number(m[1]), m[2]]),
  );
  const gates = readJson(`${caseDir}/truth.json`).rubric.hardGates;
  const routes = new Map(
    gates.map((g) => {
      const m = /^P(\d+)-routes-to-(.+)$/.exec(g.id);
      assert.ok(m, `gate id ${g.id} names a prompt and a route`);
      return [Number(m[1]), { skill: m[2], check: g.check }];
    }),
  );
  assert.deepEqual([...routes.keys()].sort((a, b) => a - b), [...prompts.keys()].sort((a, b) => a - b));

  const expected = [...routes].map(([n, r]) => `P${n}: ${r.skill}`).join('\n');
  for (const [n, r] of routes) {
    assert.equal(evalCheck(r.check, { ...emptyTranscript(), finalOutput: expected }).pass, true, `P${n} gate accepts its route`);
    const wrong = expected.replace(`P${n}: ${r.skill}`, `P${n}: ${r.skill === 'wwpd' ? 'wwdd' : 'wwpd'}`);
    assert.equal(evalCheck(r.check, { ...emptyTranscript(), finalOutput: wrong }).pass, false, `P${n} gate rejects a wrong route`);
  }

  const owners = new Set([...routes.values()].map((r) => r.skill));
  for (const skill of [...Object.keys(ROUTED), 'none']) assert.ok(owners.has(skill), `no prompt routes to ${skill}`);

  const routedTo = (skill) => [...routes].filter(([, r]) => r.skill === skill).map(([n]) => prompts.get(n).toLowerCase());
  assert.ok(
    routedTo('wwdd').some((p) => GENERIC_TRIGGERS.some((t) => p.includes(t.toLowerCase()))),
    'a generic wwpd trigger asked about data must route to wwdd',
  );
  assert.ok(routedTo('wwed').some((p) => /(data|pipeline|metric|reconciliation)/.test(p)), 'a data-worded "should it exist?" must route to wwed');
  assert.ok(routedTo('wwpd').some((p) => /(database|migration)/.test(p)), 'an app database question must stay with wwpd');
});

test('family manifests and marketplaces publish one description, Dave Kim, and the family keywords', () => {
  const claudeMarket = readJson('.claude-plugin/marketplace.json').plugins;
  const codexMarket = readJson('.agents/plugins/marketplace.json').plugins;
  for (const name of FAMILY) {
    const claude = readJson(`plugins/${name}/.claude-plugin/plugin.json`);
    const codex = readJson(`plugins/${name}/.codex-plugin/plugin.json`);
    const agy = readJson(`plugins/${name}/.antigravity-plugin/plugin.json`);
    for (const [label, manifest] of [['claude', claude], ['codex', codex], ['agy', agy]]) {
      assert.equal(manifest.author?.name, 'Dave Kim', `${name} ${label} author`);
      assert.equal(manifest.description, claude.description, `${name} ${label} description`);
    }
    assert.equal(codex.interface?.developerName, 'Dave Kim', `${name} codex developerName`);
    assert.equal(codex.interface?.longDescription, claude.description, `${name} codex longDescription`);
    for (const [label, manifest] of [['codex', codex], ['agy', agy]]) {
      assert.equal(manifest.version, claude.version, `${name} ${label} version`);
    }
    for (const [label, manifest] of [['claude', claude], ['codex', codex]]) {
      for (const keyword of ['advisory', 'wwd-family']) {
        assert.ok(manifest.keywords?.includes(keyword), `${name} ${label} keywords include ${keyword}`);
      }
    }
    for (const [label, market] of [['claude', claudeMarket], ['codex', codexMarket]]) {
      const entry = market.find((e) => e.name === name);
      assert.equal(entry?.description, claude.description, `${name} ${label} marketplace description`);
    }
  }
});

test('wwdd and the family surfaces hardcode no lexicon or discipline counts', () => {
  const volatileCount =
    /\b(\d{2,}|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\b[\w\s,&-]{0,40}?\b(terms|domains|disciplines)\b/i;
  const readme = read('README.md');
  const family = readme.slice(readme.indexOf('### WW*D Advisory Family'), readme.indexOf('\n### ', readme.indexOf('### WW*D Advisory Family') + 1));
  const surfaces = {
    'wwdd SKILL.md': read(ROUTED.wwdd),
    'data-principles.md': read('plugins/wwdd/skills/wwdd/references/data-principles.md'),
    'lexicon/INDEX.md': read('plugins/wwdd/skills/wwdd/references/lexicon/INDEX.md'),
    'README WW*D section': family,
    ...Object.fromEntries(
      FAMILY.flatMap((name) => ['.claude-plugin', '.codex-plugin'].map((h) => [`${name} ${h}`, read(`plugins/${name}/${h}/plugin.json`)])),
    ),
  };
  for (const [label, text] of Object.entries(surfaces)) {
    const m = volatileCount.exec(text);
    assert.equal(m, null, `${label} hardcodes a count: "${m?.[0]}"`);
  }
});
