#!/usr/bin/env node
/**
 * Generate what makes a plugin native to agy (Antigravity CLI) and check nothing else in plugins/ reaches agy.
 *
 * Per portable plugin: `.antigravity-plugin/plugin.json` from the Codex manifest, and `rules/AGENTS.md`, a copy of
 * `always-on.md`. A copy rather than a link: agy documents no symlink support for rules, and an installed plugin cache
 * need not keep links.
 *
 * Usage:
 *   node scripts/sync-agy-plugins.mjs           # write
 *   node scripts/sync-agy-plugins.mjs --check   # exit 1 on drift or on anything agy would load by accident
 *
 * plugins/workflow-agents/always-on.md is itself generated: run its sync-agent-skills.mjs first.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const AGY_MANIFEST = '.antigravity-plugin/plugin.json';
export const AGY_RULES = 'rules/AGENTS.md';

/** Codex plugins agy does not get. Every other Codex plugin must carry the agy manifest. */
export const NOT_FOR_AGY = Object.freeze({
  'comment-rule': 'hooks only, so it has no skill or rule for agy to load',
  orchestrate: 'agy would load agents/ (Claude effort shims) as subagents, and its skill has no agy dispatch',
});

/** agy truncates a rule file past this many bytes. */
const RULE_FILE_MAX_BYTES = 24_000;
/** agy's budget is 20,000 tokens for all rules together. A token is at least one byte, so bytes bound tokens. */
const RULES_TOTAL_MAX_BYTES = 20_000;

/** What agy loads from a plugin directory besides its manifest, rules/ and skills/, and no plugin here may ship. */
const AGY_LOADED = [
  'hooks.json',
  'hooks/hooks.json',
  'mcp_config.json',
  'mcp.json',
  'agents',
  'workflows',
  'sidecars',
  'skills.json',
  'plugins.json',
  'rules.json',
];
/** The other places agy reads a manifest from; a second one could disagree with the generated one. */
const OTHER_MANIFESTS = ['plugin.json', '.gemini-plugin'];

const isLink = (file) => fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;
const present = (file) => fs.lstatSync(file, { throwIfNoEntry: false }) !== undefined;
const listDirs = (dir) =>
  fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

function renderManifest(codexManifest) {
  const { name, description, author, repository } = codexManifest;
  return `${JSON.stringify({ name, displayName: codexManifest.interface?.displayName, description, author, repository }, null, 2)}\n`;
}

/** Plain scalars YAML reads as something other than a string. */
const NON_STRING = /^(?:true|false|yes|no|on|off|null|~|[-+.]?\d[\w.:+-]*)$/i;

/** The problem with one frontmatter value under a strict YAML parser, or null. Only the forms skills use are accepted. */
function scalarProblem(raw, block) {
  if (/^[>|][+-]?$/.test(raw)) return block.trim() ? null : 'is empty';
  if (raw === '') return 'is empty';
  if (/^["']/.test(raw) && block.trim()) return 'has text after its quoted string';
  if (raw.startsWith('"')) {
    try {
      return JSON.parse(raw).trim() ? null : 'is empty';
    } catch {
      return 'is not a valid double-quoted string';
    }
  }
  if (raw.startsWith("'")) return /^'(?:[^']|'')+'$/.test(raw) ? null : 'is not a valid single-quoted string';
  const plain = `${raw}\n${block}`.trimEnd();
  if (/^[\[\]{}&*!|>%@`,#?-]/.test(plain) || /:(?:\s|$)|\s#/.test(plain)) return 'is not a valid plain YAML scalar; quote it';
  if (NON_STRING.test(plain)) return 'is not a string; quote it';
  return null;
}

/** agy drops a skill whose frontmatter does not parse or lacks `name` (its directory) or `description`. */
export function frontmatterProblems(text, skillName) {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!match) return ['has no frontmatter block'];
  const values = new Map();
  let key = null;
  for (const line of match[1].split('\n')) {
    const field = /^([A-Za-z][\w-]*):[ \t]*(.*?)[ \t]*$/.exec(line);
    if (field) {
      key = field[1];
      if (values.has(key)) return [`frontmatter repeats ${key}`];
      values.set(key, { raw: field[2], block: '' });
    } else if (key && (/^\s/.test(line) || line === '')) {
      values.get(key).block += `${line}\n`;
    } else {
      return [`has a frontmatter line that is not a field: ${line}`];
    }
  }
  const problems = [];
  for (const [field, value] of values) {
    const problem = scalarProblem(value.raw, value.block);
    if (problem) problems.push(`frontmatter ${field} ${problem}`);
  }
  for (const field of ['name', 'description']) {
    if (!values.has(field)) problems.push(`frontmatter has no ${field}`);
  }
  const name = values.get('name')?.raw;
  if (name !== undefined && name !== skillName) problems.push(`frontmatter name ${name} is not its directory name`);
  return problems;
}

/** { files: Map(repo-relative path → content), problems } for the plugins under `repo`. */
export function planAgyPlugins(repo) {
  const root = path.join(repo, 'plugins');
  const files = new Map();
  const problems = [];
  const nameOwner = new Map();
  const skillOwner = new Map();
  let ruleBytes = 0;

  for (const plugin of Object.keys(NOT_FOR_AGY)) {
    if (!present(path.join(root, plugin, '.codex-plugin/plugin.json'))) {
      problems.push(`NOT_FOR_AGY lists ${plugin}, which is not a Codex plugin; drop the entry`);
    }
  }

  const rejectLinks = (dir) => {
    for (const entry of fs.readdirSync(dir)) {
      const file = path.join(dir, entry);
      if (isLink(file)) problems.push(`${path.relative(repo, file)} is a link; agy may load what it points to`);
    }
  };
  rejectLinks(root);

  for (const plugin of listDirs(root)) {
    const dir = path.join(root, plugin);
    rejectLinks(dir);
    const at = (relative) => `plugins/${plugin}/${relative}`;
    const codexManifest = path.join(dir, '.codex-plugin/plugin.json');
    const portable = present(codexManifest) && !Object.hasOwn(NOT_FOR_AGY, plugin);

    for (const entry of AGY_LOADED) {
      if (entry === 'agents' && !portable) continue;
      if (present(path.join(dir, entry))) problems.push(`${at(entry)} must not exist: agy would load it with the plugin`);
    }
    for (const entry of OTHER_MANIFESTS) {
      if (present(path.join(dir, entry))) problems.push(`${at(entry)} must not exist: the agy manifest is ${AGY_MANIFEST}`);
    }

    if (!portable) {
      for (const entry of ['.antigravity-plugin', 'rules']) {
        if (present(path.join(dir, entry))) problems.push(`${at(entry)} must not exist: agy does not get ${plugin}`);
      }
      continue;
    }

    const manifest = JSON.parse(fs.readFileSync(codexManifest, 'utf8'));
    files.set(at(AGY_MANIFEST), renderManifest(manifest));
    if (nameOwner.has(manifest.name)) {
      problems.push(`${plugin} and ${nameOwner.get(manifest.name)} share the plugin name ${manifest.name}; agy drops one`);
    }
    nameOwner.set(manifest.name, plugin);

    const alwaysOn = path.join(dir, 'always-on.md');
    const rulesDir = path.join(dir, 'rules');
    if (present(alwaysOn)) {
      const text = fs.readFileSync(alwaysOn, 'utf8');
      const bytes = Buffer.byteLength(text);
      ruleBytes += bytes;
      files.set(at(AGY_RULES), text);
      if (bytes > RULE_FILE_MAX_BYTES) problems.push(`${at('always-on.md')} is ${bytes} bytes; agy truncates a rule file at ${RULE_FILE_MAX_BYTES}`);
      if (/@\[[^\]]*\]\(/.test(text)) problems.push(`${at('always-on.md')} has an @[label](path) include, which agy expands past the measured size`);
    }
    for (const [generatedDir, expected] of [
      [path.join(dir, '.antigravity-plugin'), 'plugin.json'],
      [rulesDir, present(alwaysOn) ? 'AGENTS.md' : null],
    ]) {
      if (!present(generatedDir) || isLink(generatedDir)) continue;
      for (const entry of fs.readdirSync(generatedDir)) {
        if (entry !== expected) problems.push(`${path.relative(repo, path.join(generatedDir, entry))} is not generated; agy would load it`);
      }
    }

    const skillsDir = path.join(dir, 'skills');
    if (present(skillsDir)) rejectLinks(skillsDir);
    let skills = 0;
    for (const skill of present(skillsDir) ? listDirs(skillsDir) : []) {
      const skillFile = path.join(skillsDir, skill, 'SKILL.md');
      if (!present(skillFile)) continue;
      skills += 1;
      const owner = skillOwner.get(skill);
      if (owner) problems.push(`skill ${skill} is in both plugins/${owner} and plugins/${plugin}; agy loads one`);
      skillOwner.set(skill, plugin);
      for (const problem of frontmatterProblems(fs.readFileSync(skillFile, 'utf8'), skill)) {
        problems.push(`${at(`skills/${skill}/SKILL.md`)} ${problem}`);
      }
    }
    if (manifest.skills !== undefined && skills === 0) problems.push(`${at('skills')} has no skill, though the Codex manifest declares skills`);
    if (skills === 0 && !present(alwaysOn)) problems.push(`${plugin} has no skill or rule for agy; list it in NOT_FOR_AGY`);
  }

  if (ruleBytes > RULES_TOTAL_MAX_BYTES) {
    problems.push(`agy rules total ${ruleBytes} bytes, over the ${RULES_TOTAL_MAX_BYTES} that keep them inside agy's rules budget`);
  }
  return { files, problems };
}

/** The generated files that are missing, differ, or are not regular files. */
export function staleFiles(repo, files) {
  return [...files].filter(([relative, content]) => {
    const file = path.join(repo, relative);
    return !fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() || fs.readFileSync(file, 'utf8') !== content;
  }).map(([relative]) => relative);
}

/** Write the stale files, replacing a link rather than writing through it; a file under a linked directory is left alone. */
export function writeFiles(repo, files, stale) {
  return stale.filter((relative) => {
    const file = path.join(repo, relative);
    if (isLink(path.dirname(file))) return false;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.rmSync(file, { force: true });
    fs.writeFileSync(file, files.get(relative));
    return true;
  });
}

function main() {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const { files, problems } = planAgyPlugins(repo);
  const stale = staleFiles(repo, files);
  if (process.argv.includes('--check')) {
    problems.push(...stale.map((relative) => `${relative} is stale or missing; run node scripts/sync-agy-plugins.mjs`));
  } else {
    for (const relative of writeFiles(repo, files, stale)) console.log(`wrote ${relative}`);
  }
  for (const problem of problems) console.error(`✗ ${problem}`);
  if (problems.length > 0) process.exit(1);
  console.log(`sync-agy-plugins: ${files.size} generated files in sync`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
