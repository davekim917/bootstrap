#!/usr/bin/env node
/**
 * Gate 1 — static contract lint for a workflow skill.
 *
 * Verifies valid frontmatter, required contract language, and referenced files.
 * Runtime-specific dispatch structure is not prescribed: the shared contracts
 * and behavioral fixtures are the parity boundary. Cheap pre-gate to
 * the behavioral eval (run.mjs); passing it is necessary, not sufficient.
 *
 * Usage:  node harness/lint.mjs <suite>
 *   reads  evals/suites/<suite>/anchors.json  (which names the skill + anchors, or a
 *          `skills` list of { plugin, skill, required_substrings, required_references })
 *   checks plugins/<plugin, default workflow-agents>/skills/<skill>/SKILL.md for each
 * Exit:   0 = pass, 1 = fail.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lintEntries } from './lib.mjs';

const HARNESS_DIR = path.dirname(fileURLToPath(import.meta.url));
const EVALS_DIR = path.resolve(HARNESS_DIR, '..');
const BOOTSTRAP_ROOT = path.resolve(EVALS_DIR, '..');

const suite = process.argv[2];
if (!suite) {
  console.error('usage: node harness/lint.mjs <suite>');
  process.exit(2);
}

const anchorsPath = path.join(EVALS_DIR, 'suites', suite, 'anchors.json');
if (!fs.existsSync(anchorsPath)) {
  console.error(`FATAL: no anchors.json at suites/${suite}/anchors.json (nothing to lint)`);
  process.exit(2);
}
const anchors = JSON.parse(fs.readFileSync(anchorsPath, 'utf8'));
let entries;
try {
  entries = lintEntries(suite, anchors);
} catch (e) {
  console.error(`FATAL: ${e.message}`);
  process.exit(1);
}

const failures = [];
const checks = [];

for (const entry of entries) {
  const skill = entry.skill;
  const plugin = entry.plugin || 'workflow-agents';
  const tag = entries.length > 1 ? `[${skill}] ` : '';
  const ok = (m) => checks.push(`  ✓ ${tag}${m}`);
  const fail = (m) => failures.push(`  ✗ ${tag}${m}`);
  const skillDir = path.join(BOOTSTRAP_ROOT, 'plugins', plugin, 'skills', skill);
  const skillMd = path.join(skillDir, 'SKILL.md');

  if (!fs.existsSync(skillMd)) {
    fail(`${path.relative(BOOTSTRAP_ROOT, skillMd)} not found`);
    continue;
  }
  const body = fs.readFileSync(skillMd, 'utf8');

  // 1. Frontmatter
  const fm = body.match(/^---\n([\s\S]*?)\n---/);
  if (!fm) fail('SKILL.md has no YAML frontmatter block');
  else {
    for (const key of ['name', 'description']) {
      if (new RegExp(`^${key}\\s*:`, 'm').test(fm[1])) ok(`frontmatter has \`${key}\``);
      else fail(`frontmatter missing \`${key}\``);
    }
  }

  // 2. Required substrings (runtime-neutral substance survived the translation)
  for (const s of entry.required_substrings ?? []) {
    if (body.includes(s)) ok(`substance anchor present: "${s}"`);
    else fail(`required contract anchor missing: "${s}"`);
  }

  // 3. Referenced files exist (the anchors list + any references/ links in the body)
  const linkedRefs = new Set([...body.matchAll(/\]\((references\/[^)#]+)(?:#[^)]*)?\)/g)].map((m) => m[1]));
  for (const r of entry.required_references ?? []) linkedRefs.add(r);
  for (const ref of linkedRefs) {
    if (fs.existsSync(path.join(skillDir, ref))) ok(`reference exists: ${ref}`);
    else fail(`reference MISSING: ${ref}`);
  }

  // 4. Dispatch section names each target runtime — scoped to the section itself (up to the
  // next level-2 heading), so a mention in an unrelated later section can't satisfy the gate.
  const dispatchMustName = entry.dispatch_must_name;
  const dispatchIdx = body.indexOf('## Dispatch by Runtime');
  if ((dispatchMustName ?? []).length > 0 && dispatchIdx === -1) {
    fail('anchors require a "## Dispatch by Runtime" section');
  } else if (dispatchIdx !== -1) {
    const after = body.slice(dispatchIdx + '## Dispatch by Runtime'.length);
    const nextH2 = after.search(/\n##\s/);
    const dispatch = nextH2 === -1 ? after : after.slice(0, nextH2);
    for (const rt of dispatchMustName ?? []) {
      if (dispatch.includes(rt)) ok(`dispatch section names runtime: ${rt}`);
      else fail(`dispatch section does not name runtime: ${rt}`);
    }
  }
}

const skillLabel = entries.map((entry) => entry.skill).join(',');
console.log(`\n[lint] suite=${suite} skill=${skillLabel}`);
for (const c of checks) console.log(c);
for (const f of failures) console.log(f);
console.log(`\n[lint] ${failures.length === 0 ? 'PASS' : `FAIL (${failures.length} issue${failures.length === 1 ? '' : 's'})`}\n`);
process.exit(failures.length === 0 ? 0 : 1);
