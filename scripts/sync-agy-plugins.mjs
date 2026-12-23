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
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const AGY_MANIFEST = '.antigravity-plugin/plugin.json';
export const AGY_RULES = 'rules/AGENTS.md';

/** Codex plugins agy does not get. Every other Codex plugin must carry the agy manifest. */
export const NOT_FOR_AGY = Object.freeze({
  orchestrate: 'agy would load agents/ (Claude effort shims) as subagents, and its skill has no agy dispatch',
  'comment-rule': 'it ships a checker and write-time hooks, and no plugin here ships an agy hook',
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

const present = (file) => fs.lstatSync(file, { throwIfNoEntry: false }) !== undefined;
const listDirs = (dir) =>
  fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

function renderManifest(codexManifest) {
  const { name, version, description, author, repository } = codexManifest;
  return `${JSON.stringify({ name, version, displayName: codexManifest.interface?.displayName, description, author, repository }, null, 2)}\n`;
}

/** Where dependencies are installed; the plan reads nothing there. */
const DEPENDENCIES = /^plugins\/[^/]+\/(?:hooks\/)?node_modules$/;

/** Every link in plugins/, itself included, outside installed dependencies. */
function linksIn(repo) {
  const links = [];
  const visit = (file) => {
    const relative = path.relative(repo, file);
    const info = fs.lstatSync(file);
    if (info.isSymbolicLink()) links.push(relative);
    else if (info.isDirectory() && !DEPENDENCIES.test(relative)) {
      for (const entry of fs.readdirSync(file)) visit(path.join(file, entry));
    }
  };
  visit(path.join(repo, 'plugins'));
  return links;
}

/**
 * Each YAML text as { value } or { error }, parsed by bun, the YAML parser this repository already runs on. The texts
 * are arguments because in a Codex sandbox a child that Node's spawnSync feeds never sees the end of its stdin.
 */
function parseYaml(texts) {
  const program = `console.log(JSON.stringify(process.argv.slice(1).map((arg) => {
      try { return { value: Bun.YAML.parse(JSON.parse(arg)) }; } catch (error) { return { error: error.message }; }
    })));`;
  const args = ['-e', program, ...texts.map((text) => JSON.stringify(text))];
  const run = spawnSync('bun', args, { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (run.status !== 0) throw new Error(`bun, which parses the skill frontmatter, failed: ${run.error?.message ?? run.stderr}`);
  return JSON.parse(run.stdout);
}

/**
 * Per skill ({ text, name }), what is wrong with its frontmatter. agy drops a skill whose frontmatter does not parse or
 * lacks a `name`, which must be its directory, or a `description`.
 */
export function frontmatterProblems(skills) {
  const blocks = skills.map(({ text }) => /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1]);
  const parsed = parseYaml(blocks.map((block) => block ?? ''));
  return skills.map(({ name }, i) => {
    if (blocks[i] === undefined) return ['has no frontmatter block'];
    const { value, error } = parsed[i];
    if (error !== undefined) return [`frontmatter does not parse: ${error}`];
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return ['frontmatter is not a mapping'];
    // YAML keeps the last of a repeated key, so each top-level key has to be a plain word at the start of its line.
    const lines = blocks[i].split(/\r?\n/).filter((line, at) => at === 0 || (line.trim() && !/^[ \t]/.test(line)));
    const keys = lines.map((line) => /^([\w-]+):(?:[ \t]|$)/.exec(line)?.[1]);
    const odd = keys.indexOf(undefined);
    if (odd >= 0) return [`frontmatter line is not a plain "key:" at column zero: ${lines[odd]}`];
    const problems = [...new Set(keys.filter((key, at) => keys.indexOf(key) !== at))].map((key) => `frontmatter repeats ${key}`);
    if (problems.length === 0 && Object.keys(value).length !== keys.length) problems.push('frontmatter has a line that only looks like a key');
    for (const field of ['name', 'description']) {
      if (typeof value[field] !== 'string' || !value[field].trim()) problems.push(`frontmatter ${field} is not a non-empty string`);
    }
    if (value.name !== name) problems.push(`frontmatter name ${value.name} is not its directory name`);
    return problems;
  });
}

/** { files: Map(repo-relative path → content), problems } for the plugins under `repo`. */
export function planAgyPlugins(repo) {
  const root = path.join(repo, 'plugins');
  const files = new Map();
  const links = linksIn(repo);
  if (links.length > 0) {
    return { files, problems: links.map((link) => `${link} is a link; nothing under plugins/ may be outside node_modules, so nothing was read or written`) };
  }
  const problems = [];
  const skillTexts = [];
  const nameOwner = new Map();
  const skillOwner = new Map();
  let ruleBytes = 0;

  for (const plugin of Object.keys(NOT_FOR_AGY)) {
    if (!present(path.join(root, plugin, '.codex-plugin/plugin.json'))) {
      problems.push(`NOT_FOR_AGY lists ${plugin}, which is not a Codex plugin; drop the entry`);
    }
  }

  for (const plugin of listDirs(root)) {
    const dir = path.join(root, plugin);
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
      if (!present(generatedDir) ) continue;
      for (const entry of fs.readdirSync(generatedDir)) {
        if (entry !== expected) problems.push(`${path.relative(repo, path.join(generatedDir, entry))} is not generated; agy would load it`);
      }
    }

    const skillsDir = path.join(dir, 'skills');
    let skills = 0;
    for (const skill of present(skillsDir) ? listDirs(skillsDir) : []) {
      const skillFile = path.join(skillsDir, skill, 'SKILL.md');
      if (!present(skillFile)) continue;
      skills += 1;
      const owner = skillOwner.get(skill);
      if (owner) problems.push(`skill ${skill} is in both plugins/${owner} and plugins/${plugin}; agy loads one`);
      skillOwner.set(skill, plugin);
      skillTexts.push({ file: at(`skills/${skill}/SKILL.md`), name: skill, text: fs.readFileSync(skillFile, 'utf8') });
    }
    if (manifest.skills !== undefined && skills === 0) problems.push(`${at('skills')} has no skill, though the Codex manifest declares skills`);
    if (skills === 0 && !present(alwaysOn)) problems.push(`${plugin} has no skill or rule for agy; list it in NOT_FOR_AGY`);
  }

  frontmatterProblems(skillTexts).forEach((found, i) => {
    problems.push(...found.map((problem) => `${skillTexts[i].file} ${problem}`));
  });
  if (ruleBytes > RULES_TOTAL_MAX_BYTES) {
    problems.push(`agy rules total ${ruleBytes} bytes, over the ${RULES_TOTAL_MAX_BYTES} that keep them inside agy's rules budget`);
  }
  return { files, problems };
}

/** The generated files that are missing or differ. */
export function staleFiles(repo, files) {
  return [...files].filter(([relative, content]) => {
    const file = path.join(repo, relative);
    return !present(file) || fs.readFileSync(file, 'utf8') !== content;
  }).map(([relative]) => relative);
}

function writeFiles(repo, files, stale) {
  for (const relative of stale) {
    const file = path.join(repo, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // Renamed into place: agy may read the file at any moment, and a hard link's other name keeps its content.
    const temporary = `${file}.tmp-${process.pid}`;
    try {
      fs.writeFileSync(temporary, files.get(relative), { flag: 'wx' });
      fs.renameSync(temporary, file);
    } catch (error) {
      fs.rmSync(temporary, { force: true });
      throw error;
    }
  }
}

/** Check, or write unless the plan found a problem: a checkout agy loads in place must not get a file that fails. */
export function syncAgyPlugins(repo, { check }) {
  const { files, problems } = planAgyPlugins(repo);
  const stale = staleFiles(repo, files);
  if (check) {
    problems.push(...stale.map((relative) => `${relative} is stale or missing; run node scripts/sync-agy-plugins.mjs`));
    return { files, problems, written: [] };
  }
  if (problems.length > 0) return { files, problems, written: [] };
  writeFiles(repo, files, stale);
  return { files, problems, written: stale };
}

function main() {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const { files, problems, written } = syncAgyPlugins(repo, { check: process.argv.includes('--check') });
  for (const relative of written) console.log(`wrote ${relative}`);
  for (const problem of problems) console.error(`✗ ${problem}`);
  if (problems.length > 0) process.exit(1);
  console.log(`sync-agy-plugins: ${files.size} generated files in sync`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
