#!/usr/bin/env node
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RETIRED_AGENT_NAMES, discoverRetiredAgents } from './retire-bootstrap-agents.mjs';
import {
  CODEX_REVIEW_DEFAULTS_FILE,
  readCodexReviewDefaults,
} from '../plugins/workflow-agents/scripts/sync-agent-skills.mjs';

/** The five effort shims the orchestrate plugin dispatches to, one per level. */
const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

const errors = [];
const warnings = [];
const strictHome = process.argv.includes('--strict-home');

function readJson(relativePath) {
  const absolutePath = path.join(repoRoot, relativePath);
  try {
    return JSON.parse(fs.readFileSync(absolutePath, 'utf8'));
  } catch (error) {
    errors.push(`${relativePath}: ${error.message}`);
    return undefined;
  }
}

function exists(relativePath) {
  return fs.existsSync(path.join(repoRoot, relativePath));
}

function readText(relativePath) {
  const absolutePath = path.join(repoRoot, relativePath);
  try {
    return fs.readFileSync(absolutePath, 'utf8');
  } catch (error) {
    errors.push(`${relativePath}: ${error.message}`);
    return undefined;
  }
}

function fail(message) {
  errors.push(message);
}

function warn(message) {
  warnings.push(message);
}

function requireTextTokens(relativePath, tokens, contract) {
  const content = readText(relativePath);
  if (content === undefined) return;
  for (const token of tokens) {
    if (!content.includes(token)) {
      fail(`${relativePath}: ${contract} requires ${JSON.stringify(token)}`);
    }
  }
}

function pluginEntries(marketplace) {
  return Array.isArray(marketplace?.plugins) ? marketplace.plugins : [];
}

function sourcePath(entry) {
  const source = entry?.source;
  return typeof source === 'string' ? source : source?.path;
}

function normalizeSource(source) {
  return String(source ?? '').replace(/\/+$/, '');
}

function skillNames(skillsRoot) {
  if (!fs.existsSync(skillsRoot)) return [];
  return fs.readdirSync(skillsRoot).filter((entry) => {
    const skillMd = path.join(skillsRoot, entry, 'SKILL.md');
    return fs.existsSync(skillMd);
  });
}

/** Every `plugins/<name>` directory, repo-relative and sorted. */
function pluginDirs() {
  const pluginsRoot = path.join(repoRoot, 'plugins');
  if (!fs.existsSync(pluginsRoot)) return [];
  return fs
    .readdirSync(pluginsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `plugins/${entry.name}`)
    .sort();
}

/**
 * Every SessionStart command string a hook manifest registers. Shape is the
 * same for Claude and Codex: hooks.SessionStart[].hooks[].command.
 */
function sessionStartCommands(manifestRelativePath) {
  const manifest = readJson(manifestRelativePath);
  const groups = Array.isArray(manifest?.hooks?.SessionStart) ? manifest.hooks.SessionStart : [];
  return groups.flatMap((group) => (Array.isArray(group?.hooks) ? group.hooks : []))
    .map((hook) => hook?.command)
    .filter((command) => typeof command === 'string');
}

/**
 * A standing directive is delivered by the provider's OWN plugin hook reading
 * the plugin's OWN always-on.md, and by nothing else.
 *
 *  (a) No `.nanoclaw-always-on.md` anywhere. That file was a host-only side
 *      door: NanoClaw read it off disk and injected it into Codex/OpenCode
 *      containers, so those runtimes received a directive their own plugin never
 *      declared — and disabling the plugin did not remove it.
 *  (b) Any plugin that ships always-on.md must wire the SessionStart hook that
 *      cats it, on every side it has a manifest for. Claude resolves
 *      ${CLAUDE_PLUGIN_ROOT}; Codex resolves ${PLUGIN_ROOT} and does not expand
 *      the Claude token, so a Claude-shaped command in a Codex manifest cats an
 *      empty path and the session silently starts with no directive.
 *
 * `analytics-verify` and `test-audit` ship a directive today. `bootstrap-orchestrate`,
 * `wwpd`, `wwed` and `wwdd` deliberately do not.
 */
function checkAlwaysOnDelivery() {
  const SKIP_DIRS = new Set(['.git', 'node_modules']);
  const strays = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(path.join(dir, entry.name));
      } else if (entry.name === '.nanoclaw-always-on.md') {
        strays.push(path.relative(repoRoot, path.join(dir, entry.name)));
      }
    }
  };
  walk(repoRoot);
  for (const stray of strays.sort()) {
    fail(
      `${stray} must not exist. Nothing host-specific belongs in this repo — a plugin's standing ` +
        'directive comes from its own SessionStart hook reading its own always-on.md, so disabling ' +
        'the plugin removes it on every runtime.',
    );
  }

  for (const dir of pluginDirs()) {
    if (!exists(`${dir}/always-on.md`)) continue;
    for (const [manifestDir, token] of [
      ['.claude-plugin', '${CLAUDE_PLUGIN_ROOT}/always-on.md'],
      ['.codex-plugin', '${PLUGIN_ROOT}/always-on.md'],
    ]) {
      const manifestPath = `${dir}/${manifestDir}/plugin.json`;
      if (!exists(manifestPath)) continue;
      const hooksSource = readJson(manifestPath)?.hooks;
      if (typeof hooksSource !== 'string') {
        fail(
          `${manifestPath} ships always-on.md but declares no hooks file — that runtime would ` +
            'never read the directive. Declare "hooks": "./hooks/<file>.json" with a SessionStart hook.',
        );
        continue;
      }
      const hookManifestPath = path.join(dir, hooksSource.replace(/^\.\//, ''));
      if (!exists(hookManifestPath)) {
        fail(`${manifestPath} declares hooks ${hooksSource}, but ${hookManifestPath} does not exist`);
        continue;
      }
      const commands = sessionStartCommands(hookManifestPath);
      if (!commands.some((command) => command.includes(token))) {
        fail(
          `${hookManifestPath} must register a SessionStart command that cats "${token}"; ` +
            'without it that runtime starts with no standing directive while the other has one.',
        );
      }
      if (manifestDir === '.codex-plugin' && commands.some((c) => c.includes('CLAUDE_PLUGIN_ROOT'))) {
        fail(`${hookManifestPath} must not reference Claude-only token CLAUDE_PLUGIN_ROOT`);
      }
    }
  }
}

function findFiles(root, predicate, results = []) {
  if (!fs.existsSync(root)) return results;
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const fullPath = path.join(root, entry.name);
    if (predicate(fullPath, entry)) results.push(fullPath);
    if (entry.isDirectory()) findFiles(fullPath, predicate, results);
  }
  return results;
}

function markdownAnchors(filePath) {
  const anchors = new Set();
  const seen = new Map();
  const text = fs.readFileSync(filePath, 'utf8');
  for (const match of text.matchAll(/^#{1,6}\s+(.+?)\s*#*\s*$/gm)) {
    const base = match[1]
      .replace(/<[^>]*>/g, '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s-]/gu, '')
      .trim()
      .replace(/\s/g, '-');
    const duplicateIndex = seen.get(base) ?? 0;
    seen.set(base, duplicateIndex + 1);
    anchors.add(duplicateIndex === 0 ? base : `${base}-${duplicateIndex}`);
  }
  return anchors;
}

function checkSkillMarkdownLinks(skillsRoot) {
  const markdownFiles = findFiles(skillsRoot, (fullPath, entry) =>
    entry.isFile() && fullPath.endsWith('.md'),
  );

  for (const filePath of markdownFiles) {
    const text = fs.readFileSync(filePath, 'utf8');
    for (const match of text.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
      let target = match[1].trim();
      if (target.startsWith('<') && target.endsWith('>')) target = target.slice(1, -1);
      else target = target.split(/\s+["']/)[0];

      if (
        !target
        || target.includes('{{')
        || /^(?:https?:|mailto:|app:)/i.test(target)
        || target.startsWith('/')
      ) continue;

      const [relativeTarget, rawAnchor] = target.split('#', 2);
      const linkedFile = relativeTarget
        ? path.resolve(path.dirname(filePath), decodeURIComponent(relativeTarget))
        : filePath;
      const displayPath = path.relative(repoRoot, filePath);

      if (!fs.existsSync(linkedFile)) {
        fail(`${displayPath}: broken relative link ${target}`);
        continue;
      }

      if (rawAnchor && linkedFile.endsWith('.md')) {
        const anchor = decodeURIComponent(rawAnchor).toLowerCase();
        if (!markdownAnchors(linkedFile).has(anchor)) {
          fail(`${displayPath}: missing markdown anchor #${rawAnchor} in ${path.relative(repoRoot, linkedFile)}`);
        }
      }
    }
  }
}

const codexMarketplace = readJson('.agents/plugins/marketplace.json');
const claudeMarketplace = readJson('.claude-plugin/marketplace.json');
const codexManifest = readJson('plugins/workflow-agents/.codex-plugin/plugin.json');
const claudeManifest = readJson('plugins/workflow/.claude-plugin/plugin.json');
const orchestrateClaudeManifest = readJson('plugins/orchestrate/.claude-plugin/plugin.json');
const orchestrateCodexManifest = readJson('plugins/orchestrate/.codex-plugin/plugin.json');
const wwpdClaudeManifest = readJson('plugins/wwpd/.claude-plugin/plugin.json');
const wwpdCodexManifest = readJson('plugins/wwpd/.codex-plugin/plugin.json');
const wwedClaudeManifest = readJson('plugins/wwed/.claude-plugin/plugin.json');
const wwedCodexManifest = readJson('plugins/wwed/.codex-plugin/plugin.json');
const wwddClaudeManifest = readJson('plugins/wwdd/.claude-plugin/plugin.json');
const wwddCodexManifest = readJson('plugins/wwdd/.codex-plugin/plugin.json');
const analyticsVerifyClaudeManifest = readJson('plugins/analytics-verify/.claude-plugin/plugin.json');
const analyticsVerifyCodexManifest = readJson('plugins/analytics-verify/.codex-plugin/plugin.json');
const testAuditClaudeManifest = readJson('plugins/test-audit/.claude-plugin/plugin.json');
const testAuditCodexManifest = readJson('plugins/test-audit/.codex-plugin/plugin.json');
const codexCopyPasteEntry = readJson('plugins/workflow-agents/marketplace-entry.json');
const codexHookManifest = readJson('plugins/workflow-agents/hooks/workflow-hooks.json');

const codexEntries = pluginEntries(codexMarketplace);
const claudeEntries = pluginEntries(claudeMarketplace);

if (codexMarketplace?.name !== claudeMarketplace?.name) {
  fail(
    `.agents/plugins/marketplace.json name must match .claude-plugin/marketplace.json name for Git-backed Codex upgrades (${codexMarketplace?.name} !== ${claudeMarketplace?.name})`,
  );
}

const codexWorkflowEntry = codexEntries.find((entry) => entry.name === 'bootstrap-workflow-agents');
if (!codexWorkflowEntry) {
  fail('.agents/plugins/marketplace.json must register bootstrap-workflow-agents');
} else if (normalizeSource(sourcePath(codexWorkflowEntry)) !== './plugins/workflow-agents') {
  fail('bootstrap-workflow-agents must source ./plugins/workflow-agents in .agents/plugins/marketplace.json');
} else if (codexWorkflowEntry.version !== codexManifest?.version) {
  fail(
    `bootstrap-workflow-agents version must match between marketplace and plugin manifest (${codexWorkflowEntry.version} !== ${codexManifest?.version})`,
  );
}

// Supported roster: the workflow distribution plus the standalone single-source
// advisory plugins. Anything else creeping into a marketplace is drift.
//
// `bootstrap-orchestrate` sources the SAME directory on both sides now. It was a
// Claude/Codex pair (plugins/orchestrate + plugins/orchestrate-agents) while it
// shipped a generated skill copy and a mirrored helper script; with neither left,
// the two manifests describe one skills-and-agents tree, the `wwpd` shape.
const codexRoster = new Map([
  ['bootstrap-workflow-agents', './plugins/workflow-agents'],
  ['bootstrap-orchestrate', './plugins/orchestrate'],
  ['wwpd', './plugins/wwpd'],
  ['wwed', './plugins/wwed'],
  ['wwdd', './plugins/wwdd'],
  ['analytics-verify', './plugins/analytics-verify'],
  ['test-audit', './plugins/test-audit'],
  ['comment-rule', './plugins/comment-rule'],
  ['project-audit', './plugins/project-audit'],
]);
for (const entry of codexEntries) {
  const entrySource = normalizeSource(sourcePath(entry));
  if (codexRoster.get(entry.name) !== entrySource) {
    fail(`.agents/plugins/marketplace.json contains unsupported plugin entry ${entry.name ?? '<unnamed>'}`);
  }
}

if (codexEntries.length !== codexRoster.size) {
  fail(`.agents/plugins/marketplace.json must expose exactly ${codexRoster.size} plugins (found ${codexEntries.length})`);
}

const codexOrchestrateEntry = codexEntries.find((entry) => entry.name === 'bootstrap-orchestrate');
if (!codexOrchestrateEntry) {
  fail('.agents/plugins/marketplace.json must register bootstrap-orchestrate');
} else if (normalizeSource(sourcePath(codexOrchestrateEntry)) !== './plugins/orchestrate') {
  fail('bootstrap-orchestrate must source ./plugins/orchestrate in .agents/plugins/marketplace.json');
} else if (codexOrchestrateEntry.version !== orchestrateCodexManifest?.version) {
  fail(
    `bootstrap-orchestrate version must match between the Codex marketplace and .codex-plugin manifest (${codexOrchestrateEntry.version} !== ${orchestrateCodexManifest?.version})`,
  );
}

const codexWwpdEntry = codexEntries.find((entry) => entry.name === 'wwpd');
if (!codexWwpdEntry) {
  fail('.agents/plugins/marketplace.json must register wwpd');
} else if (codexWwpdEntry.version !== wwpdCodexManifest?.version) {
  fail(
    `wwpd version must match between .agents marketplace and .codex-plugin manifest (${codexWwpdEntry.version} !== ${wwpdCodexManifest?.version})`,
  );
}

const codexWwedEntry = codexEntries.find((entry) => entry.name === 'wwed');
if (!codexWwedEntry) {
  fail('.agents/plugins/marketplace.json must register wwed');
} else if (codexWwedEntry.version !== wwedCodexManifest?.version) {
  fail(
    `wwed version must match between .agents marketplace and .codex-plugin manifest (${codexWwedEntry.version} !== ${wwedCodexManifest?.version})`,
  );
}

const codexWwddEntry = codexEntries.find((entry) => entry.name === 'wwdd');
if (!codexWwddEntry) {
  fail('.agents/plugins/marketplace.json must register wwdd');
} else if (codexWwddEntry.version !== wwddCodexManifest?.version) {
  fail(
    `wwdd version must match between .agents marketplace and .codex-plugin manifest (${codexWwddEntry.version} !== ${wwddCodexManifest?.version})`,
  );
}

const codexAnalyticsVerifyEntry = codexEntries.find((entry) => entry.name === 'analytics-verify');
if (!codexAnalyticsVerifyEntry) {
  fail('.agents/plugins/marketplace.json must register analytics-verify');
} else if (codexAnalyticsVerifyEntry.version !== analyticsVerifyCodexManifest?.version) {
  fail(
    `analytics-verify version must match between .agents marketplace and .codex-plugin manifest (${codexAnalyticsVerifyEntry.version} !== ${analyticsVerifyCodexManifest?.version})`,
  );
}

const codexTestAuditEntry = codexEntries.find((entry) => entry.name === 'test-audit');
if (!codexTestAuditEntry) {
  fail('.agents/plugins/marketplace.json must register test-audit');
} else if (codexTestAuditEntry.version !== testAuditCodexManifest?.version) {
  fail(
    `test-audit version must match between .agents marketplace and .codex-plugin manifest (${codexTestAuditEntry.version} !== ${testAuditCodexManifest?.version})`,
  );
}

const claudeWorkflowEntry = claudeEntries.find((entry) => entry.name === 'bootstrap-workflow');
if (!claudeWorkflowEntry) {
  fail('.claude-plugin/marketplace.json must register bootstrap-workflow');
} else if (normalizeSource(sourcePath(claudeWorkflowEntry)) !== './plugins/workflow') {
  fail('bootstrap-workflow must source ./plugins/workflow in .claude-plugin/marketplace.json');
} else if (claudeWorkflowEntry.version !== claudeManifest?.version) {
  fail(
    `bootstrap-workflow version must match between marketplace and plugin manifest (${claudeWorkflowEntry.version} !== ${claudeManifest?.version})`,
  );
}

const claudeRoster = new Map([
  ['bootstrap-workflow', './plugins/workflow'],
  ['bootstrap-orchestrate', './plugins/orchestrate'],
  ['wwpd', './plugins/wwpd'],
  ['wwed', './plugins/wwed'],
  ['wwdd', './plugins/wwdd'],
  ['analytics-verify', './plugins/analytics-verify'],
  ['test-audit', './plugins/test-audit'],
  ['comment-rule', './plugins/comment-rule'],
  ['project-audit', './plugins/project-audit'],
]);
for (const entry of claudeEntries) {
  const entrySource = normalizeSource(sourcePath(entry));
  if (claudeRoster.get(entry.name) !== entrySource) {
    fail(`.claude-plugin/marketplace.json contains unsupported plugin entry ${entry.name ?? '<unnamed>'}`);
  }
}

const claudeRosterSize = claudeRoster.size;
if (claudeEntries.length !== claudeRosterSize) {
  fail(`.claude-plugin/marketplace.json must expose exactly ${claudeRosterSize} plugins (found ${claudeEntries.length})`);
}

const claudeOrchestrateEntry = claudeEntries.find((entry) => entry.name === 'bootstrap-orchestrate');
if (!claudeOrchestrateEntry) {
  fail('.claude-plugin/marketplace.json must register bootstrap-orchestrate');
} else if (normalizeSource(sourcePath(claudeOrchestrateEntry)) !== './plugins/orchestrate') {
  fail('bootstrap-orchestrate must source ./plugins/orchestrate in .claude-plugin/marketplace.json');
} else if (claudeOrchestrateEntry.version !== orchestrateClaudeManifest?.version) {
  fail(
    `bootstrap-orchestrate version must match between marketplace and plugin manifest (${claudeOrchestrateEntry.version} !== ${orchestrateClaudeManifest?.version})`,
  );
}

const claudeWwpdEntry = claudeEntries.find((entry) => entry.name === 'wwpd');
if (!claudeWwpdEntry) {
  fail('.claude-plugin/marketplace.json must register wwpd');
} else if (claudeWwpdEntry.version !== wwpdClaudeManifest?.version) {
  fail(
    `wwpd version must match between .claude-plugin marketplace and plugin manifest (${claudeWwpdEntry.version} !== ${wwpdClaudeManifest?.version})`,
  );
}

const claudeWwedEntry = claudeEntries.find((entry) => entry.name === 'wwed');
if (!claudeWwedEntry) {
  fail('.claude-plugin/marketplace.json must register wwed');
} else if (claudeWwedEntry.version !== wwedClaudeManifest?.version) {
  fail(
    `wwed version must match between .claude-plugin marketplace and plugin manifest (${claudeWwedEntry.version} !== ${wwedClaudeManifest?.version})`,
  );
}

const claudeWwddEntry = claudeEntries.find((entry) => entry.name === 'wwdd');
if (!claudeWwddEntry) {
  fail('.claude-plugin/marketplace.json must register wwdd');
} else if (claudeWwddEntry.version !== wwddClaudeManifest?.version) {
  fail(
    `wwdd version must match between .claude-plugin marketplace and plugin manifest (${claudeWwddEntry.version} !== ${wwddClaudeManifest?.version})`,
  );
}

const claudeAnalyticsVerifyEntry = claudeEntries.find((entry) => entry.name === 'analytics-verify');
if (!claudeAnalyticsVerifyEntry) {
  fail('.claude-plugin/marketplace.json must register analytics-verify');
} else if (claudeAnalyticsVerifyEntry.version !== analyticsVerifyClaudeManifest?.version) {
  fail(
    `analytics-verify version must match between .claude-plugin marketplace and plugin manifest (${claudeAnalyticsVerifyEntry.version} !== ${analyticsVerifyClaudeManifest?.version})`,
  );
}

const claudeTestAuditEntry = claudeEntries.find((entry) => entry.name === 'test-audit');
if (!claudeTestAuditEntry) {
  fail('.claude-plugin/marketplace.json must register test-audit');
} else if (claudeTestAuditEntry.version !== testAuditClaudeManifest?.version) {
  fail(
    `test-audit version must match between .claude-plugin marketplace and plugin manifest (${claudeTestAuditEntry.version} !== ${testAuditClaudeManifest?.version})`,
  );
}

// wwpd is single-source: one directory serves Claude and Codex/OpenCode, so the
// two manifests must agree on identity and both point at the same skills tree.
if (wwpdClaudeManifest?.name !== 'wwpd') {
  fail('plugins/wwpd/.claude-plugin/plugin.json name must be wwpd');
}
if (wwpdCodexManifest?.name !== 'wwpd') {
  fail('plugins/wwpd/.codex-plugin/plugin.json name must be wwpd');
}
if (wwpdClaudeManifest?.version !== wwpdCodexManifest?.version) {
  fail(
    `wwpd Claude and Codex manifests must share one version (${wwpdClaudeManifest?.version} !== ${wwpdCodexManifest?.version})`,
  );
}
if (!exists('plugins/wwpd/skills/wwpd/SKILL.md')) {
  fail('plugins/wwpd must ship skills/wwpd/SKILL.md');
}
// wwed is the same shape as wwpd: single-source, both manifests.
if (wwedClaudeManifest?.name !== 'wwed') {
  fail('plugins/wwed/.claude-plugin/plugin.json name must be wwed');
}
if (wwedCodexManifest?.name !== 'wwed') {
  fail('plugins/wwed/.codex-plugin/plugin.json name must be wwed');
}
if (wwedClaudeManifest?.version !== wwedCodexManifest?.version) {
  fail(
    `wwed Claude and Codex manifests must share one version (${wwedClaudeManifest?.version} !== ${wwedCodexManifest?.version})`,
  );
}
if (!exists('plugins/wwed/skills/wwed/SKILL.md')) {
  fail('plugins/wwed must ship skills/wwed/SKILL.md');
}
if (wwddClaudeManifest?.name !== 'wwdd') {
  fail('plugins/wwdd/.claude-plugin/plugin.json name must be wwdd');
}
if (wwddCodexManifest?.name !== 'wwdd') {
  fail('plugins/wwdd/.codex-plugin/plugin.json name must be wwdd');
}
if (wwddClaudeManifest?.version !== wwddCodexManifest?.version) {
  fail(
    `wwdd Claude and Codex manifests must share one version (${wwddClaudeManifest?.version} !== ${wwddCodexManifest?.version})`,
  );
}
if (!exists('plugins/wwdd/skills/wwdd/SKILL.md')) {
  fail('plugins/wwdd must ship skills/wwdd/SKILL.md');
}
// wwpd, wwed and wwdd are advisory skills loaded by name or description, never a standing nudge.
for (const [plugin, claudeM, codexM] of [
  ['wwpd', wwpdClaudeManifest, wwpdCodexManifest],
  ['wwed', wwedClaudeManifest, wwedCodexManifest],
  ['wwdd', wwddClaudeManifest, wwddCodexManifest],
]) {
  for (const activationPath of [`plugins/${plugin}/hooks`, `plugins/${plugin}/always-on.md`, `plugins/${plugin}/.nanoclaw-always-on.md`]) {
    if (exists(activationPath)) fail(`${activationPath} must not exist; ${plugin} is invoke-only`);
  }
  for (const [label, manifest] of [
    ['Claude', claudeM],
    ['Codex', codexM],
  ]) {
    if (manifest?.hooks !== undefined) fail(`plugins/${plugin} ${label} manifest must not declare hooks; ${plugin} is invoke-only`);
  }
}

// analytics-verify is the same shape again, plus the check script its skill runs.
if (analyticsVerifyClaudeManifest?.name !== 'analytics-verify') {
  fail('plugins/analytics-verify/.claude-plugin/plugin.json name must be analytics-verify');
}
if (analyticsVerifyCodexManifest?.name !== 'analytics-verify') {
  fail('plugins/analytics-verify/.codex-plugin/plugin.json name must be analytics-verify');
}
if (analyticsVerifyClaudeManifest?.version !== analyticsVerifyCodexManifest?.version) {
  fail(
    `analytics-verify Claude and Codex manifests must share one version (${analyticsVerifyClaudeManifest?.version} !== ${analyticsVerifyCodexManifest?.version})`,
  );
}
for (const file of [
  'skills/analytics-verify/SKILL.md',
  'skills/analytics-verify/scripts/check_claims.py',
  'skills/analytics-verify/references/domain-checks.md',
  'skills/analytics-verify/references/ledger.md',
  'skills/analytics-verify/references/verifier-brief.md',
  'always-on.md',
]) {
  if (!exists(`plugins/analytics-verify/${file}`)) {
    fail(`plugins/analytics-verify must ship ${file}`);
  }
}

// test-audit is the same shape, plus the adapted-material notices its MIT source requires.
if (testAuditClaudeManifest?.name !== 'test-audit') {
  fail('plugins/test-audit/.claude-plugin/plugin.json name must be test-audit');
}
if (testAuditCodexManifest?.name !== 'test-audit') {
  fail('plugins/test-audit/.codex-plugin/plugin.json name must be test-audit');
}
if (testAuditClaudeManifest?.version !== testAuditCodexManifest?.version) {
  fail(
    `test-audit Claude and Codex manifests must share one version (${testAuditClaudeManifest?.version} !== ${testAuditCodexManifest?.version})`,
  );
}
for (const file of [
  'skills/test-audit/SKILL.md',
  'skills/test-audit/references/stacks.md',
  'always-on.md',
  'NOTICE.md',
  'LICENSE-OPENCLAW',
]) {
  if (!exists(`plugins/test-audit/${file}`)) {
    fail(`plugins/test-audit must ship ${file}`);
  }
}
requireTextTokens(
  'plugins/test-audit/LICENSE-OPENCLAW',
  ['Copyright (c) 2026 OpenClaw Foundation', 'Permission is hereby granted, free of charge'],
  'the adapted-material license notice',
);
// SHA-256 of pstack/LICENSE at the commit each NOTICE.md pins; the copies must be verbatim.
const PSTACK_LICENSE_SHA256 = 'bc957ca6bee02792566a1a028d105e02e247c6e77cf057061674273da77b200e';
for (const plugin of ['test-audit', 'wwpd', 'workflow', 'workflow-agents']) {
  if (!exists(`plugins/${plugin}/NOTICE.md`)) fail(`plugins/${plugin} must ship NOTICE.md for its pstack-derived text`);
  const license = readText(`plugins/${plugin}/LICENSE-PSTACK`);
  if (license !== undefined && createHash('sha256').update(license).digest('hex') !== PSTACK_LICENSE_SHA256) {
    fail(`plugins/${plugin}/LICENSE-PSTACK must be upstream pstack/LICENSE verbatim`);
  }
}

for (const plugin of ['workflow', 'workflow-agents']) {
  requireTextTokens(
    `plugins/${plugin}/LICENSE-MAKE-NATIVE`,
    ['Copyright (c) 2026 Sloyd', 'Permission is hereby granted, free of charge'],
    'the make-native license notice',
  );
}

// Codex does not expand ${CLAUDE_PLUGIN_ROOT}, so comment-rule ships a separate Codex hook file.
const commentRuleClaudeManifest = readJson('plugins/comment-rule/.claude-plugin/plugin.json');
const commentRuleCodexManifest = readJson('plugins/comment-rule/.codex-plugin/plugin.json');
for (const [label, manifest, entries] of [
  ['.claude-plugin', commentRuleClaudeManifest, claudeEntries],
  ['.agents', commentRuleCodexManifest, codexEntries],
]) {
  if (manifest?.name !== 'comment-rule') fail(`plugins/comment-rule ${label} manifest name must be comment-rule`);
  const entry = entries.find((candidate) => candidate.name === 'comment-rule');
  if (!entry) fail(`${label} marketplace must register comment-rule`);
  else if (entry.version !== manifest?.version) {
    fail(`comment-rule version must match between the ${label} marketplace and its manifest (${entry.version} !== ${manifest?.version})`);
  }
}
if (commentRuleClaudeManifest?.version !== commentRuleCodexManifest?.version) {
  fail(
    `comment-rule Claude and Codex manifests must share one version (${commentRuleClaudeManifest?.version} !== ${commentRuleCodexManifest?.version})`,
  );
}
for (const file of [
  'bin/comment-rule.mjs',
  'hooks/post-edit.mjs',
  'hooks/opencode-comment-rule.mjs',
  'lib/lang/python_ranges.py',
  'lib/ratchet.mjs',
  'review/lost-constraint.md',
  'package-lock.json',
]) {
  if (!exists(`plugins/comment-rule/${file}`)) fail(`plugins/comment-rule must ship ${file}`);
}
if (!exists('integrations/opencode2/comment-rule/index.mjs')) {
  fail('OpenCode 2 comment feedback must ship outside the Codex comment-rule bundle');
}
requireTextTokens('plugins/comment-rule/hooks/comment-rule-hooks.json', ['${CLAUDE_PLUGIN_ROOT}/hooks/post-edit.mjs', 'PostToolUse'], 'the Claude post-edit hook');
requireTextTokens('plugins/comment-rule/hooks/comment-rule-codex-hooks.json', ['${PLUGIN_ROOT}/hooks/post-edit.mjs', 'apply_patch'], 'the Codex post-edit hook');
if (readText('plugins/comment-rule/hooks/comment-rule-codex-hooks.json')?.includes('CLAUDE_PLUGIN_ROOT')) {
  fail('plugins/comment-rule/hooks/comment-rule-codex-hooks.json must not reference CLAUDE_PLUGIN_ROOT');
}

const projectAuditManifests = ['.claude-plugin', '.codex-plugin'].map((dir) => readJson(`plugins/project-audit/${dir}/plugin.json`));
for (const [label, manifest, entries] of [
  ['.claude-plugin', projectAuditManifests[0], claudeEntries],
  ['.agents', projectAuditManifests[1], codexEntries],
]) {
  const entry = entries.find((candidate) => candidate.name === 'project-audit');
  if (manifest?.name !== 'project-audit') fail(`plugins/project-audit ${label} manifest name must be project-audit`);
  if (!entry) fail(`${label} marketplace must register project-audit`);
  else if (entry.version !== manifest?.version) {
    fail(`project-audit version must match between the ${label} marketplace and its manifest (${entry.version} !== ${manifest?.version})`);
  }
}
if (projectAuditManifests[0]?.version !== projectAuditManifests[1]?.version) fail('project-audit Claude and Codex manifests must share one version');
requireTextTokens(
  'plugins/project-audit/LICENSE-OPENCLAW',
  ['Copyright (c) 2026 OpenClaw Foundation', 'Permission is hereby granted, free of charge'],
  'the adapted-material license notice',
);
// project-audit names where other plugins keep these scripts, and its sessions area follows sections of the retro
// instructions. No link checker reads either.
const projectAuditSkill = 'plugins/project-audit/skills/project-audit';
for (const place of ['comment-rule/bin/comment-rule.mjs', 'workflow/skills/team/scripts/read-sessions.mjs']) {
  requireTextTokens(`${projectAuditSkill}/SKILL.md`, [`../../../${path.dirname(place)}/`], 'the place of a sibling script');
  if (!exists(path.join(projectAuditSkill, '../../..', place))) fail(`project-audit runs plugins/${place}, which does not exist`);
}
for (const plugin of ['workflow', 'workflow-agents']) {
  const retro = `plugins/${plugin}/skills/team/steps/retro.md`;
  requireTextTokens(retro, ['### Read the sessions\n', '## Classify\n', '## Choose the highest level that works\n'], 'a section project-audit follows');
}

// analytics-verify and test-audit are the plugins that ship a standing directive, and each reaches
// BOTH runtimes from its own hooks — the Claude manifest's <name>-hooks.json and
// the Codex manifest's <name>-codex-hooks.json (separate files because Codex does
// not expand ${CLAUDE_PLUGIN_ROOT}). checkAlwaysOnDelivery enforces that, and
// enforces that no host-specific delivery file exists anywhere in the repo.
checkAlwaysOnDelivery();

if (codexManifest?.name !== 'bootstrap-workflow-agents') {
  fail('plugins/workflow-agents/.codex-plugin/plugin.json name must be bootstrap-workflow-agents');
}

if (normalizeSource(codexManifest?.skills) !== './skills') {
  fail('plugins/workflow-agents/.codex-plugin/plugin.json skills must point at ./skills/');
}

if (normalizeSource(codexManifest?.hooks) !== './hooks/workflow-hooks.json') {
  fail('plugins/workflow-agents/.codex-plugin/plugin.json hooks must point at ./hooks/workflow-hooks.json');
}

const codexHookManifestPath = path.join(repoRoot, 'plugins/workflow-agents/hooks/workflow-hooks.json');
const codexHookManifestText = fs.existsSync(codexHookManifestPath)
  ? fs.readFileSync(codexHookManifestPath, 'utf8')
  : '';
for (const token of [
  'CLAUDE_PLUGIN_ROOT',
  'CODEX_PLUGIN_ROOT',
  'BOOTSTRAP_WORKFLOW_CODEX_ROOT',
  '.codex/plugins/cache',
  'TeamCreate',
  'AskUserQuestion',
]) {
  if (codexHookManifestText.includes(token)) {
    fail(`plugins/workflow-agents/hooks/workflow-hooks.json must not reference Claude-only token ${token}`);
  }
}

if (!codexHookManifest?.hooks?.PreToolUse) {
  fail('plugins/workflow-agents/hooks/workflow-hooks.json must wire PreToolUse');
}

// The approval gates wait up to an hour for a decision, or as long as a hook's registration names in
// NANOCLAW_GATE_WAIT_SECONDS, capped at the core's maximum. A hook timeout at or below the wait ends a pending approval as a
// failure, which onFailure: block (checkPreToolUseFailsClosed) turns into a refusal the operator never decided.
const GATE_WAIT_SECONDS = 60 * 60;
// The core's own cap, read from its source so the two cannot drift.
const MAX_NAMED_GATE_WAIT_SECONDS = (() => {
  const factors = /^export const MAX_GATE_WAIT_SECONDS = ([\d\s*]+);$/m
    .exec(readText('plugins/workflow/hooks/guards/block-destructive-core.ts') ?? '')?.[1]
    ?.split('*')
    .map(Number);
  if (!factors?.every(Number.isSafeInteger)) fail('block-destructive-core.ts must export MAX_GATE_WAIT_SECONDS as a product of integers');
  return factors?.reduce((a, b) => a * b, 1) ?? 0;
})();
const claudeGateHook = readJson('plugins/workflow/hooks/workflow-hooks.json')?.hooks?.PreToolUse
  ?.flatMap((entry) => entry.hooks ?? [])
  .find((hook) => hook.command?.includes('guards/block-destructive.ts'));
const claudeNamedWait = /^NANOCLAW_GATE_WAIT_SECONDS=([1-9][0-9]{0,8}) /.exec(claudeGateHook?.command ?? '')?.[1];
const claudeGateWait = claudeNamedWait === undefined ? GATE_WAIT_SECONDS : Math.min(Number(claudeNamedWait), MAX_NAMED_GATE_WAIT_SECONDS);
if (!(claudeGateHook?.timeout > claudeGateWait)) {
  fail(`the Claude block-destructive hook needs a timeout above its ${claudeGateWait}s approval wait`);
}
// Codex has no onFailure: a hook that times out or crashes lets the tool run. codex-guard.sh denies on both, so its
// watchdog must fire after the approval wait and before Codex's own timeout.
const codexGateHook = codexHookManifest?.hooks?.PreToolUse?.flatMap((entry) => entry.hooks ?? [])
  .find((hook) => hook.command?.includes('codex-guard.sh'));
const codexWatchdog = Number(/^WATCHDOG_SECONDS=(\d+)$/m.exec(readText('plugins/workflow-agents/hooks/codex-guard.sh') ?? '')?.[1]);
if (!(codexWatchdog > GATE_WAIT_SECONDS && codexGateHook?.timeout > codexWatchdog)) {
  fail(`the Codex guard hook needs codex-guard.sh's watchdog above ${GATE_WAIT_SECONDS}s and the hook timeout above the watchdog`);
}
// agy's registration lives in the host install, not in this repo; it registers agy-guard.sh with this timeout.
const AGY_HOOK_TIMEOUT_SECONDS = 3660;
const agyWatchdog = Number(/^export const WATCHDOG_SECONDS = (\d+);$/m.exec(readText('plugins/workflow-agents/hooks/agy-supervisor.ts') ?? '')?.[1]);
if (!(agyWatchdog > GATE_WAIT_SECONDS && agyWatchdog < AGY_HOOK_TIMEOUT_SECONDS)) {
  fail(`agy-supervisor.ts needs a WATCHDOG_SECONDS above the ${GATE_WAIT_SECONDS}s approval wait and below agy's ${AGY_HOOK_TIMEOUT_SECONDS}s hook timeout`);
}

const codexWorkflowSessionStartGroups = Array.isArray(codexHookManifest?.hooks?.SessionStart)
  ? codexHookManifest.hooks.SessionStart
  : [];
const codexWorkflowSessionStart = sessionStartCommands('plugins/workflow-agents/hooks/workflow-hooks.json');
if (
  codexWorkflowSessionStartGroups.length !== 1
  || (codexWorkflowSessionStartGroups[0]?.matcher !== undefined
    && codexWorkflowSessionStartGroups[0]?.matcher !== null
    && codexWorkflowSessionStartGroups[0]?.matcher !== '')
  || codexWorkflowSessionStart.length !== 1
  || codexWorkflowSessionStart[0] !== 'cat "${PLUGIN_ROOT}/always-on.md"'
) {
  fail(
    'plugins/workflow-agents/hooks/workflow-hooks.json SessionStart must have one unconditional entry (no narrowing matcher) that only cats "${PLUGIN_ROOT}/always-on.md"',
  );
}

const ALLOWED_CODEX_HOOK_EVENTS = ['PreToolUse', 'SessionStart'];
const codexHookEvents = Object.keys(codexHookManifest?.hooks ?? {});
const unexpectedHookEvents = codexHookEvents.filter(
  (event) => !ALLOWED_CODEX_HOOK_EVENTS.includes(event),
);
if (unexpectedHookEvents.length > 0) {
  fail(`plugins/workflow-agents/hooks/workflow-hooks.json contains unexpected hook events: ${unexpectedHookEvents.join(', ')}`);
}

if (!codexHookManifestText.includes('${PLUGIN_ROOT}/hooks/codex-guard.sh')) {
  fail('plugins/workflow-agents/hooks/workflow-hooks.json must resolve its guard through native ${PLUGIN_ROOT}');
}

// The role-install scripts the hook used to name. Each one left in the tree
// could still be wired by hand or by a stale manifest, so name them here rather
// than trusting the hook manifest alone.
for (const retiredScript of [
  'plugins/workflow-agents/scripts/session-install-roles.mjs',
  'plugins/workflow-agents/scripts/install-agent-roles.mjs',
  'plugins/workflow-agents/scripts/codex-agent-toml.mjs',
]) {
  if (exists(retiredScript)) {
    fail(`${retiredScript} is retired; there is no worker role to install into a Codex home`);
  }
}

if (claudeManifest?.name !== 'bootstrap-workflow') {
  fail('plugins/workflow/.claude-plugin/plugin.json name must be bootstrap-workflow');
}
if (claudeManifest?.version !== '6.6.0') {
  fail(`bootstrap-workflow release must be version 6.6.0 (found ${claudeManifest?.version})`);
}
if (codexManifest?.version !== '3.6.0') {
  fail(`bootstrap-workflow-agents release must be version 3.6.0 (found ${codexManifest?.version})`);
}
// One directory, two manifests: the version is pinned on both and they must agree.
if (orchestrateClaudeManifest?.version !== '3.8.5') {
  fail(`bootstrap-orchestrate release must be version 3.8.5 (found ${orchestrateClaudeManifest?.version})`);
}
if (orchestrateCodexManifest?.version !== '3.8.5') {
  fail(`bootstrap-orchestrate .codex-plugin release must be version 3.8.5 (found ${orchestrateCodexManifest?.version})`);
}

if (exists('plugins/workflow-agents/.claude-plugin')) {
  fail('plugins/workflow-agents must not contain .claude-plugin metadata');
}

if (exists('plugins/workflow/.codex-plugin')) {
  fail('plugins/workflow must not contain .codex-plugin metadata');
}

for (const unexpectedDir of ['commands']) {
  if (exists(`plugins/workflow-agents/${unexpectedDir}`)) {
    fail(`plugins/workflow-agents must not include Claude-only ${unexpectedDir}/`);
  }
}

// The ONE agents/ directory, and the shape of what is in it.
//
// Two bans are folded together here. The older one: a six-role advisor roster
// (architecture-advisor, cto-advisor and the rest — now RETIRED_AGENT_NAMES) was
// deleted in 53e9501 and must not come back. The newer one: `worker-frontier`,
// the single named worker role that replaced the roster, is gone too, along with
// the model/effort policy file that rendered its frontmatter and the Codex TOML
// twin an install hook copied into the user's home.
//
// What ships instead is five EFFORT SHIMS. They carry no instructions and no
// `model` field, not even `inherit`: Claude Code ranks any frontmatter model
// above CLAUDE_CODE_SUBAGENT_MODEL, so `inherit` would hide the install's
// default sub-agent model. Claude Code does not apply their `effort`
// frontmatter, so a dispatch sets the level with the Agent call's `effort`
// parameter and the shim name only labels it. So the assertion is the absence
// of a role: exactly five files, one per level, none with a `model` field. A
// sixth file with a behavioural body would be a role wearing a shim's name.
{
  const dir = 'plugins/orchestrate/agents';
  const root = path.join(repoRoot, dir);
  const expected = EFFORT_LEVELS.map((level) => `worker-${level}.md`).sort();
  if (!exists(dir)) {
    fail(`${dir} must ship the five effort shims so /orchestrate can dispatch on a bare install`);
  } else {
    const found = findFiles(root, (_full, entry) => entry.isFile() || entry.isSymbolicLink())
      .map((full) => path.relative(root, full))
      .sort();
    if (JSON.stringify(found) !== JSON.stringify(expected)) {
      fail(`${dir} must contain exactly ${expected.join(', ')}; found ${found.join(', ') || '(nothing)'}`);
    }
    for (const name of found) {
      if (RETIRED_AGENT_NAMES.includes(path.parse(name).name)) {
        fail(`${dir}/${name} is a retired advisor role and must not return`);
      }
      const text = readText(`${dir}/${name}`);
      if (text === undefined) continue;
      if (/^model:/m.test(text)) {
        fail(
          `${dir}/${name} must not declare \`model\`, \`inherit\` included; any model field outranks the `
            + "install's default sub-agent model and takes the choice away from the dispatch",
        );
      }
      const level = path.parse(name).name.replace(/^worker-/, '');
      if (!new RegExp(`^effort:\\s*${level}\\s*$`, 'm').test(text)) {
        fail(`${dir}/${name} must declare \`effort: ${level}\`; the filename is the level it names`);
      }
    }
  }
}

for (const retiredPath of [
  'plugins/domain',
  'plugins/tools',
  // The Claude/Codex orchestrate PAIR. One directory serves both runtimes now;
  // a second tree here would be a copy no generator maintains.
  'plugins/orchestrate-agents',
  // The named worker role, on both sides, and the policy file that rendered it.
  'plugins/workflow/agents',
  'plugins/workflow-agents/agents',
  'plugins/workflow/worker-policy.json',
  'plugins/workflow/hooks/guards/workflow-artifact-path.ts',
  'plugins/workflow/hooks/guards/workflow-gate-enforcement.ts',
  'plugins/workflow/hooks/guards/workflow-gate-enforcement.test.ts',
]) {
  const retiredRoot = path.join(repoRoot, retiredPath);
  // The list mixes directories and single files. `findFiles` walks a directory
  // and returns [] for a path that does not exist, but throws ENOTDIR on a
  // regular file — so a retired FILE is checked with a plain existence test.
  const remaining = fs.existsSync(retiredRoot) && fs.statSync(retiredRoot).isFile()
    ? [retiredRoot]
    : findFiles(retiredRoot, (_fullPath, entry) => entry.isFile() || entry.isSymbolicLink());
  if (remaining.length > 0) {
    fail(`${retiredPath} is retired; keep the active distribution workflow-only and free of copied agent definitions`);
  }
}

if (exists('plugins/workflow-agents/scripts/sync-codex-agents.mjs')) {
  fail('plugins/workflow-agents/scripts/sync-codex-agents.mjs is retired; plugins must not copy agent definitions into user homes');
}

if (
  codexCopyPasteEntry &&
  JSON.stringify(codexCopyPasteEntry, null, 2) !== JSON.stringify(codexWorkflowEntry, null, 2)
) {
  fail('plugins/workflow-agents/marketplace-entry.json must match the .agents marketplace entry');
}


const codexSkillsRoot = path.join(repoRoot, 'plugins/workflow-agents/skills');
const claudeSkillsRoot = path.join(repoRoot, 'plugins/workflow/skills');
const orchestrateSkillsRoot = path.join(repoRoot, 'plugins/orchestrate/skills');
const codexSkills = skillNames(codexSkillsRoot);
const claudeSkills = skillNames(claudeSkillsRoot);

// The split: the workflow pair keeps the explicitly-invoked team skill,
// the orchestrate plugin owns the one delegation skill. `orchestrate` appearing
// in a workflow tree would put it back where disabling bootstrap-orchestrate
// cannot remove it.
const expectedSkills = [
  'team',
];
const expectedOrchestrateSkills = ['orchestrate'];
const retiredSkillNames = [
  'best-practice-check',
  'review-swarm',
  'team-brief',
  'team-design',
  'team-drift',
  'team-qa',
  'team-receiving-review-feedback',
  'team-tdd',
  'team-verification-before-completion',
  'workflow-routing',
];
/** Now steps of `team`. A leftover copy would still be found, with obsolete instructions. */
const foldedSkillNames = ['auto', 'build', 'debug', 'plan', 'retro', 'review', 'ship'].map((step) => `team-${step}`);
for (const [label, inventory] of [
  ['Claude', claudeSkills],
  ['Codex/OpenCode', codexSkills],
]) {
  const actual = [...inventory].sort();
  if (JSON.stringify(actual) !== JSON.stringify(expectedSkills)) {
    fail(`${label} workflow plugin must expose exactly: ${expectedSkills.join(', ')} (found ${actual.join(', ')})`);
  }
}
{
  const actual = skillNames(orchestrateSkillsRoot).sort();
  if (JSON.stringify(actual) !== JSON.stringify(expectedOrchestrateSkills)) {
    fail(`the orchestrate plugin must expose exactly ${expectedOrchestrateSkills.join(', ')} (found ${actual.join(', ') || '(nothing)'})`);
  }
}
for (const [label, root] of [
  ['Claude', claudeSkillsRoot],
  ['Codex/OpenCode', codexSkillsRoot],
]) {
  for (const retired of [...retiredSkillNames, ...foldedSkillNames]) {
    if (fs.existsSync(path.join(root, retired))) {
      fail(`${label} plugin still contains retired skill directory ${retired}`);
    }
  }
}

// `skills/shared/` is carried by BOTH workflow plugins, not shared by reference:
// an installed marketplace cache materializes only the plugin's own subtree, so
// `plugins/workflow-agents` cannot reach `../workflow/skills/shared/`. The copy is
// generated from the one canonical tree; this is the gate that fails if it drifts.
//
// The orchestrate plugin is no longer a consumer. `/orchestrate` used to open by
// reading this contract, which is why it carried a third and fourth copy; the
// rewritten skill is self-contained, so it ships no `shared/` at all.
const CANONICAL_SHARED_DIR = 'plugins/workflow/skills/shared';
const SHARED_COPY_DIRS = ['plugins/workflow-agents/skills/shared'];
for (const fileName of [
  'workflow-contract.md',
  'cross-model-review.md',
  'references/CODEX-SOURCES.md',
  'references/codex-adversarial-prompt.md',
  'references/codex-review-output.schema.json',
]) {
  const canonical = readText(`${CANONICAL_SHARED_DIR}/${fileName}`);
  if (canonical === undefined) continue;
  for (const dir of SHARED_COPY_DIRS) {
    const copy = readText(`${dir}/${fileName}`);
    if (copy === undefined) continue;
    if (copy !== canonical) {
      fail(
        `${dir}/${fileName} has drifted from ${CANONICAL_SHARED_DIR}/${fileName} — ` +
          'every plugin carries its own copy because a relative path cannot cross a plugin ' +
          'boundary on an installed cache. Regenerate: node plugins/workflow-agents/scripts/sync-agent-skills.mjs',
      );
    }
  }
}

let codexReviewDefaults;
try {
  codexReviewDefaults = readCodexReviewDefaults(repoRoot);
} catch (error) {
  fail(error.message);
}

const crossModelTokens = [
  'codex exec',
  '--ignore-user-config',
  ...(codexReviewDefaults
    ? [
        `-m ${codexReviewDefaults.model}`,
        `endswith("-${codexReviewDefaults.model}")`,
        `model_reasoning_effort="${codexReviewDefaults.effort}"`,
      ]
    : []),
  'codex debug models --bundled',
  '-s read-only',
  '3600000',
  '60-minute',
  'claude -p',
  '--model opus',
  '--effort high',
  '--safe-mode',
  '--no-session-persistence',
  '--tools ""',
  '--strict-mcp-config',
  '--output-format json',
  'When the artifact author runs on `agy`',
  'actual author model',
  'run.md',
  'degraded',
];
for (const contractPath of [
  'plugins/workflow/skills/shared/cross-model-review.md',
  'plugins/workflow-agents/skills/shared/cross-model-review.md',
]) {
  requireTextTokens(contractPath, crossModelTokens, 'the explicit safe cross-model review contract');
  const content = readText(contractPath);
  const forbiddenTokens = [
    '--sandbox',
    '--yolo',
    // A rollout is the only record that a refused run took no action, which account rotation needs.
    '--ephemeral',
    'CODEX_FALLBACK_HOMES',
    '10-minute',
    'danger-full-access',
    '--dangerously-skip-permissions',
    '--dangerously-bypass-approvals-and-sandbox',
    '--permission-mode bypassPermissions',
    // Plan mode framed a one-shot reviewer as a planning session; `--tools ""`
    // is the read-only guarantee, so the flag is left out entirely.
    '--permission-mode plan',
  ];
  const forbidden = forbiddenTokens.filter((token) => content?.includes(token));
  if (forbidden.length > 0) {
    fail(`${contractPath}: cross-model review must keep the read-only Codex sandbox and 60-minute ceiling (found ${forbidden.join(', ')})`);
  }
  if (codexReviewDefaults) {
    const unpinned = (content ?? '').split('\n').filter((line) => {
      if (!/^codex exec\b/.test(line.trim())) return false;
      const tokens = line.replace(/\s#.*$/, '').replace(/\s--(\s.*)?$/, '').trim().split(/\s+/);
      const models = tokens.flatMap((token, i) => {
        if (token === '-m' || token === '--model') return [tokens[i + 1] ?? ''];
        if (token.startsWith('--model')) return [token.startsWith('--model=') ? token.slice(8) : ''];
        if (token.startsWith('-m')) return [token.slice(2).replace(/^=/, '')];
        return [];
      });
      return models.length !== 1 || models[0] !== codexReviewDefaults.model;
    });
    if (unpinned.length > 0) {
      fail(`${contractPath}: every Codex review command must name the ${codexReviewDefaults.familyLabel} family with -m ${codexReviewDefaults.model}, since Codex's own default can be a small tier and a pinned id goes stale (found ${unpinned.join(' | ')})`);
    }
  }
}
if (codexReviewDefaults) {
  requireTextTokens(
    'plugins/analytics-verify/skills/analytics-verify/SKILL.md',
    [`codex exec -m ${codexReviewDefaults.model}`, 'codex debug models --bundled'],
    'a Codex verifier that names its model',
  );
  const verifierConfigPath = 'plugins/analytics-verify/skills/analytics-verify/verifier.json';
  const verifierConfig = readJson(verifierConfigPath);
  if (verifierConfig !== undefined) {
    if (verifierConfig.model !== codexReviewDefaults.model) {
      fail(
        `${verifierConfigPath}: "model" must match ${CODEX_REVIEW_DEFAULTS_FILE} (${JSON.stringify(codexReviewDefaults.model)}, found ${JSON.stringify(verifierConfig.model)})`,
      );
    }
    if (verifierConfig.effort !== codexReviewDefaults.effort) {
      fail(
        `${verifierConfigPath}: "effort" must match ${CODEX_REVIEW_DEFAULTS_FILE} (${JSON.stringify(codexReviewDefaults.effort)}, found ${JSON.stringify(verifierConfig.effort)})`,
      );
    }
    if (verifierConfig.min_effort !== codexReviewDefaults.effort) {
      fail(
        `${verifierConfigPath}: "min_effort" must match ${CODEX_REVIEW_DEFAULTS_FILE} effort (${JSON.stringify(codexReviewDefaults.effort)}, found ${JSON.stringify(verifierConfig.min_effort)})`,
      );
    }
  }
}
for (const contractPath of [
  'README.md',
  'plugins/workflow/skills/shared/cross-model-review.md',
  'plugins/workflow-agents/skills/shared/cross-model-review.md',
  'plugins/analytics-verify/skills/analytics-verify/SKILL.md',
  'plugins/analytics-verify/skills/analytics-verify/references/verifier-brief.md',
]) {
  const versioned = (readText(contractPath) ?? '').match(/gpt-\d[\w.-]*/g) ?? [];
  if (versioned.length > 0) {
    const familyHint = codexReviewDefaults
      ? `the ${codexReviewDefaults.familyLabel} family (-m ${codexReviewDefaults.model})`
      : 'a Codex family word';
    fail(`${contractPath}: a Codex reviewer or verifier names ${familyHint}, never a versioned id, which goes stale at the next release (found ${[...new Set(versioned)].join(', ')})`);
  }
}

for (const root of ['plugins/workflow/skills', 'plugins/workflow-agents/skills']) {
  requireTextTokens(
    `${root}/team/steps/plan.md`,
    ['plan.md', 'cross-model', 'consequential', 'approval'],
    'the consequential plan review contract',
  );
  requireTextTokens(
    `${root}/team/steps/review.md`,
    ['--implementation', 'approved plan', 'implementation diff', 'cross-model', 'run.md'],
    'the consequential implementation review contract',
  );
  requireTextTokens(
    `${root}/team/steps/auto.md`,
    ['stops at the second tier of `/team ship`', '.team-auto-active', 'run.md'],
    'the bounded auto-runner contract',
  );
}

const retiredStageTokens = retiredSkillNames;
const activeContractFiles = [
  path.join(repoRoot, 'README.md'),
  path.join(repoRoot, '.claude-plugin', 'marketplace.json'),
  path.join(repoRoot, '.agents', 'plugins', 'marketplace.json'),
  path.join(repoRoot, 'plugins', 'workflow', '.claude-plugin', 'plugin.json'),
  path.join(repoRoot, 'plugins', 'workflow-agents', '.codex-plugin', 'plugin.json'),
  path.join(repoRoot, 'plugins', 'orchestrate', '.claude-plugin', 'plugin.json'),
  path.join(repoRoot, 'plugins', 'orchestrate', '.codex-plugin', 'plugin.json'),
  ...findFiles(
    path.join(repoRoot, 'plugins', 'workflow', 'skills'),
    (_fullPath, entry) => entry.isFile(),
  ),
  ...findFiles(
    path.join(repoRoot, 'plugins', 'workflow-agents', 'skills'),
    (_fullPath, entry) => entry.isFile(),
  ),
  ...findFiles(
    path.join(repoRoot, 'plugins', 'orchestrate', 'skills'),
    (_fullPath, entry) => entry.isFile(),
  ),
  ...findFiles(
    path.join(repoRoot, 'plugins', 'orchestrate', 'agents'),
    (_fullPath, entry) => entry.isFile(),
  ),
  ...findFiles(
    path.join(repoRoot, 'evals', 'suites'),
    (_fullPath, entry) => entry.isFile(),
  ),
];
for (const filePath of activeContractFiles) {
  const content = fs.readFileSync(filePath, 'utf8');
  for (const token of retiredStageTokens) {
    if (content.includes(token)) {
      fail(`${path.relative(repoRoot, filePath)}: active contract references retired stage ${token}`);
    }
  }
  // `.team-auto-active` is the sentinel's file name, not the skill.
  const folded = foldedSkillNames.find((name) => new RegExp(`(?<!\\.)${name}\\b`).test(content));
  if (folded) fail(`${path.relative(repoRoot, filePath)}: ${folded} is now a step, /team ${folded.slice(5)}`);
}


// ─── The orchestrate plugin: one skill, five effort shims ─────────────────────
// Automatic delegation pressure is OFF. Nothing tells a session to delegate; the
// skill's description loads it only once a session is spawning a sub-agent. The
// two things that made delegation automatic are gone: the
// `always-on.md` standing directive that told every session to load it, and the
// `dispatch-first` PreToolUse guard that BLOCKED a coordinator from reading
// source or running a check before dispatching.
//
// So the plugin is content and nothing that activates on its own. That shape is the assertion: a hooks file, an
// always-on.md, or a manifest `hooks` field reappearing here would silently
// restore the pressure, and reading the skill would not reveal it. Checked in
// both directions: the skill present here and absent from the workflow pair, the
// activation surface absent everywhere.
{
  const workflowHookText = readText('plugins/workflow/hooks/workflow-hooks.json') ?? '';

  // 1. THE SKILL — one copy, in the orchestrate plugin, gone from the workflow
  //    pair. Both manifests point at this same tree, so there is no second copy
  //    to keep in sync and no generator to run.
  if (!exists('plugins/orchestrate/skills/orchestrate/SKILL.md')) {
    fail('the orchestrate plugin must ship plugins/orchestrate/skills/orchestrate/SKILL.md');
  }
  for (const stale of [
    'plugins/workflow/skills/orchestrate',
    'plugins/workflow-agents/skills/orchestrate',
  ]) {
    if (exists(stale)) {
      fail(`${stale} must not exist; the orchestrate skill moved to the bootstrap-orchestrate pair, and a copy here would still be offered with that plugin disabled`);
    }
  }

  // 2. NO ACTIVATION SURFACE. No standing directive
  //    tells a session to load the skill and nothing gates a session that does
  //    not. Any of these reappearing restores the automatic
  //    pressure the operator turned off, so name each one explicitly rather than
  //    leaving it to the reader to notice an added file.
  for (const activationPath of [
    'plugins/orchestrate/always-on.md',
    'plugins/orchestrate/.nanoclaw-always-on.md',
  ]) {
    if (exists(activationPath)) {
      fail(`${activationPath} must not exist; plugins/orchestrate has no standing directive`);
    }
  }
  // The two hooks allowed: the Claude spawn router (PreToolUse on Agent|Task),
  // which rewrites a sub-agent's model/effort, and the revive guard (PreToolUse
  // on SendMessage), which refuses only a message to the session's own stale
  // helper. Neither activates a session or gates direct work. Anything else
  // under hooks/ — a SessionStart directive above all — restores the pressure
  // the operator turned off.
  if (orchestrateClaudeManifest?.hooks !== undefined && orchestrateClaudeManifest.hooks !== './hooks/orchestrate-hooks.json') {
    fail('plugins/orchestrate/.claude-plugin/plugin.json may declare only ./hooks/orchestrate-hooks.json (the spawn router)');
  }
  if (exists('plugins/orchestrate/hooks')) {
    const files = fs.readdirSync(path.join(repoRoot, 'plugins/orchestrate/hooks')).sort();
    if (JSON.stringify(files) !== JSON.stringify(['orchestrate-codex-hooks.json', 'orchestrate-hooks.json', 'require-codex-context.mjs', 'require-codex-context.test.mjs', 'revive-guard.mjs', 'route-spawn.mjs'])) {
      fail(`plugins/orchestrate/hooks must hold only the two hook manifests, route-spawn.mjs, revive-guard.mjs, require-codex-context.mjs and its test (never hooks/hooks.json: Claude Code auto-loads it, and listing it in the manifest too fails the whole plugin load) (found ${files.join(', ')})`);
    }
    const registered = JSON.parse(fs.readFileSync(path.join(repoRoot, 'plugins/orchestrate/hooks/orchestrate-hooks.json'), 'utf8')).hooks ?? {};
    const events = Object.keys(registered);
    const entries = registered.PreToolUse ?? [];
    const runs = (entry, script) => (entry?.hooks ?? []).length > 0 && entry.hooks.every((h) => typeof h.command === 'string' && h.command.includes(script));
    const ok =
      JSON.stringify(events) === JSON.stringify(['PreToolUse']) &&
      entries.length === 2 &&
      entries[0].matcher === 'Agent|Task' && runs(entries[0], 'route-spawn.mjs') &&
      entries[1].matcher === '^SendMessage$' && runs(entries[1], 'revive-guard.mjs');
    if (!ok) fail('plugins/orchestrate/hooks/orchestrate-hooks.json may register only the PreToolUse Agent|Task spawn router and the ^SendMessage$ revive guard');
  }
  // Codex: retain the model-rule reminder and add only the deny-only context guard.
  // It inspects explicit context fields, never encrypted task text or model/effort.
  if (orchestrateCodexManifest?.hooks !== './hooks/orchestrate-codex-hooks.json') {
    fail('plugins/orchestrate/.codex-plugin/plugin.json must declare exactly ./hooks/orchestrate-codex-hooks.json (the model-rule line)');
  } else {
    const codexHooks = JSON.parse(fs.readFileSync(path.join(repoRoot, 'plugins/orchestrate/hooks/orchestrate-codex-hooks.json'), 'utf8')).hooks ?? {};
    const cmds = (codexHooks.SessionStart ?? []).flatMap((g) => g.hooks ?? []);
    const context = codexHooks.PreToolUse ?? [];
    const okCodex =
      JSON.stringify(Object.keys(codexHooks).sort()) === JSON.stringify(['PreToolUse', 'SessionStart']) &&
      context.length === 1 && context[0].matcher === '^(spawn_agent|collaborationspawn_agent)$' &&
      context[0].hooks?.length === 1 &&
      context[0].hooks[0].command === 'node "${PLUGIN_ROOT}/hooks/require-codex-context.mjs"' &&
      context[0].hooks[0].timeout === 5 && context[0].hooks[0].async !== true &&
      cmds.length === 1 &&
      typeof cmds[0].command === 'string' &&
      cmds[0].command.includes('name a model only when the user named one') &&
      !cmds[0].command.includes('always-on');
    if (!okCodex) fail('plugins/orchestrate/hooks/orchestrate-codex-hooks.json must register the SessionStart model rule and exact native Codex context guard');
  }
  const workflowAlwaysOn = readText('plugins/workflow/always-on.md');
  const workflowAgentsAlwaysOn = readText('plugins/workflow-agents/always-on.md');
  if (workflowAlwaysOn !== undefined && workflowAgentsAlwaysOn !== undefined && workflowAlwaysOn !== workflowAgentsAlwaysOn) {
    fail(
      'plugins/workflow-agents/always-on.md has drifted from plugins/workflow/always-on.md — '
        + 'regenerate: node plugins/workflow-agents/scripts/sync-agent-skills.mjs',
    );
  }
  if (workflowAlwaysOn !== undefined && /\borchestrate\b/i.test(workflowAlwaysOn)) {
    fail('plugins/workflow/always-on.md must not reintroduce an orchestrate delegation directive');
  }
  const claudeWorkflowHookManifest = readJson('plugins/workflow/hooks/workflow-hooks.json');
  const claudeWorkflowSessionStartGroups = Array.isArray(claudeWorkflowHookManifest?.hooks?.SessionStart)
    ? claudeWorkflowHookManifest.hooks.SessionStart
    : [];
  const claudeWorkflowSessionStart = sessionStartCommands('plugins/workflow/hooks/workflow-hooks.json');
  if (
    claudeWorkflowSessionStartGroups.length !== 1
    || (claudeWorkflowSessionStartGroups[0]?.matcher !== undefined
      && claudeWorkflowSessionStartGroups[0]?.matcher !== null
      && claudeWorkflowSessionStartGroups[0]?.matcher !== '')
    || claudeWorkflowSessionStart.length !== 1
    || claudeWorkflowSessionStart[0] !== 'cat "${CLAUDE_PLUGIN_ROOT}/always-on.md"'
  ) {
    fail(
      'plugins/workflow/hooks/workflow-hooks.json SessionStart must have one unconditional entry (no narrowing matcher) that only cats "${CLAUDE_PLUGIN_ROOT}/always-on.md"',
    );
  }

  // 3. THE DISPATCH-FIRST GUARD IS GONE — from every tree. It BLOCKED a
  //    coordinator from reading implementation source or running checks before
  //    dispatching; with automatic delegation off, that gate is exactly what an
  //    operator working directly must not hit. A copy left anywhere could still
  //    be wired.
  for (const stale of [
    'plugins/orchestrate/hooks/guards/dispatch-first.ts',
    'plugins/orchestrate/hooks/guards/dispatch-first-core.ts',
    'plugins/workflow/hooks/guards/dispatch-first.ts',
    'plugins/workflow/hooks/guards/dispatch-first-core.ts',
    'plugins/workflow/hooks/guards/dispatch-first-core.test.ts',
    'plugins/workflow/hooks/guards/dispatch-first.test.ts',
    'plugins/workflow-agents/hooks/guards/dispatch-first-core.ts',
  ]) {
    if (exists(stale)) {
      fail(`${stale} must not exist; the dispatch-first guard was removed when automatic delegation pressure was turned off`);
    }
  }
  if (workflowHookText.includes('dispatch-first')) {
    fail('plugins/workflow/hooks/workflow-hooks.json must not register the dispatch-first guard; it would gate direct work');
  }
  {
    const skillFile = 'plugins/orchestrate/skills/orchestrate/SKILL.md';
    const text = readText(skillFile);
    if (text !== undefined && /dispatch-first/.test(text)) {
      fail(`${skillFile} must not reference the dispatch-first guard; it no longer exists`);
    }
  }

  // The guards the workflow plugin KEEPS. Removing the dispatch-first guard must
  // not take a safety guard with it — those protect the operator whether or not
  // they are delegating.
  const RETAINED_WORKFLOW_GUARDS = [
    'guards/block-destructive.ts',
    'guards/file-protection.ts',
    'guards/block-askuser-during-auto.ts',
  ];
  for (const guard of RETAINED_WORKFLOW_GUARDS) {
    if (!workflowHookText.includes(guard)) {
      fail(`plugins/workflow/hooks/workflow-hooks.json must still register ${guard}`);
    }
  }
  for (const file of ['opencode-guard.ts', 'opencode2/index.ts']) {
    if (!exists(`plugins/workflow/hooks/guards/${file}`)) {
      fail(`plugins/workflow/hooks/guards/${file} must stay in the workflow plugin`);
    }
  }

  // 4. NO HELPER CLI, ANYWHERE. `/orchestrate` used to name
  //    `../../scripts/frontier-worker.mjs`, a Node wrapper that shelled out to
  //    `claude -p` / `codex exec` with a validated model and effort — which meant
  //    every plugin whose skill named it had to carry its own mirror of the
  //    transport AND the generated policy module the transport imported. The
  //    rewritten skill dispatches through the runtime's own sub-agent tool, so
  //    there is no helper to mirror and no policy to render. A copy left in any
  //    plugin is a script the skill no longer names and nothing regenerates.
  for (const plugin of [
    'plugins/workflow',
    'plugins/workflow-agents',
    'plugins/orchestrate',
  ]) {
    for (const basename of ['frontier-worker.mjs', 'worker-policy.generated.mjs', 'worker-policy.mjs']) {
      if (exists(`${plugin}/scripts/${basename}`)) {
        fail(`${plugin}/scripts/${basename} is retired; /orchestrate dispatches through the runtime's own sub-agent tool`);
      }
    }
  }
  // The orchestrate plugin ships no scripts at all: a skill, five effort shims,
  // two manifests. Nothing here needs generating, so nothing here runs.
  if (exists('plugins/orchestrate/scripts')) {
    fail('plugins/orchestrate/scripts must not exist; the plugin is a skill plus five effort shims, with no code');
  }
  // …and no `shared/` either. Its old copy existed because the skill opened by
  // reading the workflow contract across a plugin boundary; the rewritten skill
  // is self-contained.
  if (exists('plugins/orchestrate/skills/shared')) {
    fail('plugins/orchestrate/skills/shared must not exist; the orchestrate skill is self-contained and reads no shared contract');
  }

  // Manifest shape. ONE directory, TWO manifests, one name — the `wwpd` shape.
  // The name must match on both sides or `codex plugin add bootstrap-orchestrate`
  // and `/plugin install bootstrap-orchestrate` would install different things.
  for (const [label, manifestPath, manifest] of [
    ['Claude', 'plugins/orchestrate/.claude-plugin/plugin.json', orchestrateClaudeManifest],
    ['Codex', 'plugins/orchestrate/.codex-plugin/plugin.json', orchestrateCodexManifest],
  ]) {
    if (manifest?.name !== 'bootstrap-orchestrate') {
      fail(`${manifestPath} name must be bootstrap-orchestrate`);
    }
    if (normalizeSource(manifest?.skills) !== './skills') {
      fail(`${manifestPath} skills must point at ./skills/ (${label})`);
    }
  }
  if (orchestrateClaudeManifest?.version !== orchestrateCodexManifest?.version) {
    fail(
      `plugins/orchestrate Claude and Codex manifests must share one version (${orchestrateClaudeManifest?.version} !== ${orchestrateCodexManifest?.version})`,
    );
  }
  // The manifest must declare NO `agents` field, and this is the opposite of what
  // it said a moment ago — worth the space, because the obvious "be explicit"
  // instinct produces a plugin that silently ships no agents at all.
  //
  // Claude 2.1.273's manifest schema takes each `agents` entry as a path to ONE
  // agent `.md` file, so `"agents": ["./agents"]` is rejected outright:
  // `claude plugin validate` reports `agents.0: Invalid input`. The schema's own
  // note adds the second half — "When set, the agents/ directory is not
  // auto-loaded" — so a declaration that an install tolerates but does not
  // understand TURNS OFF the auto-discovery that was working, and every
  // `bootstrap-orchestrate:worker-<level>` dispatch resolves to nothing.
  //
  // Auto-discovery of `agents/` is what the workflow plugin relied on for
  // `worker-frontier`, and it needs no declaration. `check-parity` runs
  // `claude plugin validate` over every plugin directory when the CLI is
  // available, which is the gate that catches the schema half; this is the half
  // that survives the CLI being absent.
  if (orchestrateClaudeManifest?.agents !== undefined) {
    fail(
      'plugins/orchestrate/.claude-plugin/plugin.json must NOT declare an `agents` field; '
        + 'Claude rejects a directory entry (`agents.0: Invalid input`) and stops auto-loading '
        + 'agents/ whenever the field is set, which silently removes every worker shim',
    );
  }

  // NO `nanoclaw-plugin.json` here, deliberately — do not "fix" this by adding one.
  //
  // That file is NOT how a plugin's hooks reach NanoClaw containers. Container
  // Claude registers plugin hooks by passing each discovered plugin directory as
  // an SDK `plugins:` entry
  // (nanoclaw-v2 container/agent-runner/src/providers/claude.ts:1749-1752, handed
  // to the SDK at :2710; the header at :1727-1731 says that pass-through is what
  // makes the SDK load plugin-declared hooks). `discoverPlugins` walks three
  // levels, so `plugins/bootstrap/plugins/test-audit` is found and its
  // `test-audit-hooks.json` loads with no NanoClaw change at all. The orchestrate
  // plugin declares no hooks, so there is nothing to load for it either way.
  //
  // `nanoclaw-plugin.json`'s `preToolUseGuards` is a DE-DUPLICATION signal with
  // exactly one consumer — `preToolUseGuards.includes('bash-email')` at
  // claude.ts:2627 — which tells the runner to stand down its own built-in Bash
  // email gate because a plugin owns it. Proof that it is not a registration
  // list: plugins/workflow/nanoclaw-plugin.json names only `bash-email`, yet
  // `file-protection` and `block-askuser-during-auto` are live in containers.
  //
  // There is no NanoClaw-side dispatch-first gate to stand down, and the
  // consumer matches that one literal string, so `["dispatch-first"]` here would
  // be inert config that reads as live wiring.
  if (exists('plugins/orchestrate/nanoclaw-plugin.json')) {
    fail('plugins/orchestrate/nanoclaw-plugin.json must not exist; preToolUseGuards is a de-duplication signal for NanoClaw\'s own built-in gates (only "bash-email" is consumed), not how plugin hooks register — see the comment above');
  }
}

checkSkillMarkdownLinks(codexSkillsRoot);
checkSkillMarkdownLinks(orchestrateSkillsRoot);
checkSkillMarkdownLinks(path.join(repoRoot, 'plugins/wwpd/skills'));
checkSkillMarkdownLinks(path.join(repoRoot, 'plugins/wwed/skills'));
checkSkillMarkdownLinks(path.join(repoRoot, 'plugins/wwdd/skills'));
checkSkillMarkdownLinks(path.join(repoRoot, 'plugins/test-audit/skills'));
checkSkillMarkdownLinks(path.join(repoRoot, 'plugins/project-audit/skills'));
checkSkillMarkdownLinks(claudeSkillsRoot);

for (const skillName of codexSkills) {
  const skillMd = path.join(codexSkillsRoot, skillName, 'SKILL.md');
  const stat = fs.lstatSync(skillMd);
  if (stat.isSymbolicLink()) {
    fail(`Codex skill ${skillName} must use a real top-level SKILL.md, not a symlink`);
  }
}

const sharedSkillNames = codexSkills.filter((skillName) => claudeSkills.includes(skillName));
if (sharedSkillNames.length === 0) {
  warn('No shared workflow skill names found between Claude and Codex; expected same user-facing names');
}

const repoAgentsSkillsRoot = path.join(repoRoot, '.agents/skills');
const shadowNames = [...sharedSkillNames, ...foldedSkillNames];
const repoShadowSkills = shadowNames.filter((skillName) =>
  fs.existsSync(path.join(repoAgentsSkillsRoot, skillName, 'SKILL.md')),
);
if (repoShadowSkills.length > 0) {
  fail(`repo-local .agents/skills shadows plugin workflow skills: ${repoShadowSkills.join(', ')}`);
}

const homeAgentsSkillsRoot = path.join(os.homedir(), '.agents/skills');
const homeShadowSkills = shadowNames.filter((skillName) =>
  fs.existsSync(path.join(homeAgentsSkillsRoot, skillName, 'SKILL.md')),
);
if (homeShadowSkills.length > 0) {
  const managed = homeShadowSkills.filter((skillName) =>
    fs.existsSync(path.join(homeAgentsSkillsRoot, skillName, '.nanoclaw-managed')),
  );
  const unmanaged = homeShadowSkills.filter((skillName) => !managed.includes(skillName));
  const message =
    `global ~/.agents/skills contains workflow skill names that may shadow plugin installs: ${homeShadowSkills.join(', ')}`;
  if (strictHome) {
    fail(message);
  } else {
    warn(message);
  }
  if (managed.length > 0) {
    warn(`managed NanoClaw mirrors should be removed by the next sync: ${managed.join(', ')}`);
  }
  if (unmanaged.length > 0) {
    warn(`unmanaged global skill dirs require manual review before removal: ${unmanaged.join(', ')}`);
  }
}

const retiredGlobalSkills = [
  'agentic-systems',
  'analytics',
  'analytics-engineering',
  'cortex-code',
  'data-engineering',
  'data-science',
  'financial-analytics',
  'llm-engineering',
  'software-engineering',
].filter((skillName) => fs.existsSync(path.join(homeAgentsSkillsRoot, skillName, 'SKILL.md')));

if (retiredGlobalSkills.length > 0) {
  const message = `global ~/.agents/skills still contains retired bootstrap skill copies: ${retiredGlobalSkills.join(', ')}`;
  if (strictHome) fail(message);
  else warn(message);
}

const retiredAgentDiscovery = discoverRetiredAgents();
if (retiredAgentDiscovery.targets.length > 0) {
  const message =
    `active runtime homes still contain marker-owned retired Bootstrap agents: ${
      retiredAgentDiscovery.targets.map((entry) => entry.source).join(', ')
    }`;
  if (strictHome) fail(message);
  else warn(message);
}
if (retiredAgentDiscovery.unmanagedCollisions.length > 0) {
  warn(
    `retired agent basenames without the Bootstrap marker were preserved: ${
      retiredAgentDiscovery.unmanagedCollisions.map((entry) => entry.source).join(', ')
    }`,
  );
}

const codexClaudeMetadata = findFiles(
  path.join(repoRoot, 'plugins/workflow-agents'),
  (fullPath, entry) => entry.isDirectory() && entry.name === '.claude-plugin',
);
if (codexClaudeMetadata.length > 0) {
  fail(`Codex plugin contains Claude metadata: ${codexClaudeMetadata.map((p) => path.relative(repoRoot, p)).join(', ')}`);
}

// Every PreToolUse hook a bootstrap manifest registers must fail closed: a hook that crashes, times out or cannot
// start must stop the tool call, not let it through. Claude Code does that only for a synchronous handler with
// onFailure: block; an async hook runs in the background and cannot block. Codex and agy have no onFailure, so each
// command there must be exactly a wrapper that turns its own failure into a deny. A shape the walk does not recognise
// fails rather than being skipped. A handler that fails open on purpose is exempt only by its manifest, matcher and
// exact command, with a reason, and each exemption must match exactly one registered handler.
const PRE_TOOL_USE_FAIL_OPEN = [
  {
    manifest: 'plugins/orchestrate/hooks/orchestrate-hooks.json',
    matcher: 'Agent|Task',
    command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/route-spawn.mjs"',
    reason: "it only rewrites a spawn's model and effort and never denies; a broken router must not stop every sub-agent spawn",
  },
  {
    manifest: 'plugins/orchestrate/hooks/orchestrate-hooks.json',
    matcher: '^SendMessage$',
    command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/revive-guard.mjs"',
    reason: 'it refuses only a costly revive of a stale helper; a broken guard must not stop every SendMessage',
  },
  {
    manifest: 'plugins/orchestrate/hooks/orchestrate-codex-hooks.json',
    matcher: '^(spawn_agent|collaborationspawn_agent)$',
    command: 'node "${PLUGIN_ROOT}/hooks/require-codex-context.mjs"',
    reason: 'it exits 2 on a malformed event, but Codex runs the tool when it times out or node cannot start; it enforces spawn hygiene, not a safety boundary',
  },
];
// Handler types whose failure the runtime can turn into a block. Claude Code honours onFailure on mcp_tool hooks only
// from 2.1.328, above the CLI the fleet pins, and never on prompt or agent hooks.
const PRE_TOOL_USE_HANDLER_TYPES = { claude: ['command', 'http'], codex: ['command'], agy: ['command'] };
const PRE_TOOL_USE_FAIL_CLOSED_WRAPPERS = {
  codex: [{ command: 'bash "${PLUGIN_ROOT}/hooks/codex-guard.sh" PreToolUse', minTimeout: codexWatchdog + 1 }],
  agy: [],
};

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hookManifestSources() {
  const sources = [];
  const add = (runtime, label, events) => {
    if (!sources.some((s) => s.runtime === runtime && s.label === label)) sources.push({ runtime, label, events });
  };
  const fromFile = (runtime, file) => {
    const manifest = readJson(file);
    if (manifest === undefined) return;
    if (!isPlainObject(manifest) || !isPlainObject(manifest.hooks)) {
      fail(`${file}: a hooks file must wrap its event map in a top-level "hooks" object`);
      return;
    }
    add(runtime, file, manifest.hooks);
  };
  const fromField = (field, base, runtime, owner) => {
    for (const [index, item] of (Array.isArray(field) ? field : field === undefined ? [] : [field]).entries()) {
      if (typeof item === 'string') {
        fromFile(runtime, path.posix.normalize(path.posix.join(base, item)));
      } else if (isPlainObject(item) && !Object.hasOwn(item, 'hooks')) {
        add(runtime, `${owner} (inline hooks #${index + 1})`, item);
      } else if (isPlainObject(item)) {
        fail(`${owner}: an inline hooks object is the event map itself, without a "hooks" wrapper`);
      } else {
        fail(`${owner}: hooks entry ${JSON.stringify(item)} is neither a path nor an inline hooks object`);
      }
    }
  };
  for (const dir of pluginDirs()) {
    const runtimes = [];
    for (const [metaDir, runtime] of [['.claude-plugin', 'claude'], ['.codex-plugin', 'codex'], ['.antigravity-plugin', 'agy']]) {
      const metaPath = `${dir}/${metaDir}/plugin.json`;
      if (!exists(metaPath)) continue;
      runtimes.push(runtime);
      fromField(readJson(metaPath)?.hooks, dir, runtime, metaPath);
    }
    const defaultFile = `${dir}/hooks/hooks.json`;
    if (exists(defaultFile)) {
      for (const runtime of new Set(['claude', ...runtimes])) fromFile(runtime, defaultFile);
    }
  }
  for (const [marketplacePath, runtime] of [['.claude-plugin/marketplace.json', 'claude'], ['.agents/plugins/marketplace.json', 'codex']]) {
    for (const entry of pluginEntries(readJson(marketplacePath))) {
      const base = normalizeSource(sourcePath(entry)).replace(/^\.\//, '');
      fromField(entry.hooks, base, runtime, `${marketplacePath} entry ${entry.name}`);
    }
  }
  return sources;
}

function checkPreToolUseFailsClosed() {
  const matched = new Map(PRE_TOOL_USE_FAIL_OPEN.map((exemption) => [exemption, 0]));
  let handlers = 0;
  for (const { runtime, label, events } of hookManifestSources()) {
    for (const key of Object.keys(events)) {
      if (key !== 'PreToolUse' && /^pre[-_ ]?tool[-_ ]?use$/i.test(key)) fail(`${label}: event "${key}" is not a hook event; did you mean PreToolUse?`);
    }
    if (events.PreToolUse === undefined) continue;
    if (!Array.isArray(events.PreToolUse)) {
      fail(`${label}: PreToolUse must be an array of matcher groups`);
      continue;
    }
    for (const group of events.PreToolUse) {
      const matcher = isPlainObject(group) && typeof group.matcher === 'string' ? group.matcher : undefined;
      const entry = `${label} ${matcher ?? '(every tool)'}`;
      if (!isPlainObject(group) || !(group.matcher === undefined || typeof group.matcher === 'string')
        || !Array.isArray(group.hooks) || group.hooks.length === 0) {
        fail(`${entry}: a PreToolUse group must be an object with a non-empty hooks array`);
        continue;
      }
      for (const hook of group.hooks) {
        const handlerTypes = PRE_TOOL_USE_HANDLER_TYPES[runtime];
        const valid = isPlainObject(hook) && handlerTypes.includes(hook.type)
          && (hook.type !== 'command' || (typeof hook.command === 'string' && hook.command !== ''))
          && (hook.type !== 'http' || (typeof hook.url === 'string' && hook.url !== ''));
        if (!valid) {
          fail(`${entry}: PreToolUse handler ${JSON.stringify(hook)} must be an object of type ${handlerTypes.map((t) => `"${t}"`).join(' or ')} with its command or url`);
          continue;
        }
        handlers++;
        const shown = JSON.stringify(hook.command ?? hook.url);
        if (![undefined, false].includes(hook.async) || ![undefined, false].includes(hook.asyncRewake)) {
          fail(`${entry}: PreToolUse hook ${shown} must not set async or asyncRewake (absent or false only); a background hook cannot block`);
          continue;
        }
        if (hook.timeout !== undefined && !(typeof hook.timeout === 'number' && Number.isFinite(hook.timeout) && hook.timeout > 0)) {
          fail(`${entry}: PreToolUse hook ${shown} timeout must be a positive number of seconds`);
          continue;
        }
        const exemption = PRE_TOOL_USE_FAIL_OPEN.find((e) => e.manifest === label && e.matcher === matcher && e.command === hook.command);
        if (exemption) {
          matched.set(exemption, matched.get(exemption) + 1);
          continue;
        }
        if (runtime === 'claude') {
          if (hook.onFailure !== 'block') fail(`${entry}: PreToolUse hook ${shown} must set onFailure: "block", or carry a reason in PRE_TOOL_USE_FAIL_OPEN`);
          continue;
        }
        const wrappers = PRE_TOOL_USE_FAIL_CLOSED_WRAPPERS[runtime];
        const wrapper = wrappers.find((w) => hook.command === w.command);
        if (!wrapper) {
          fail(`${entry}: ${runtime} has no onFailure, so PreToolUse hook ${shown} must run exactly a wrapper that denies on its own failure (${wrappers.map((w) => w.command).join(', ') || 'none exists'}), or carry a reason in PRE_TOOL_USE_FAIL_OPEN`);
        } else if (!(hook.timeout >= wrapper.minTimeout)) {
          fail(`${entry}: PreToolUse hook ${shown} needs a timeout of at least ${wrapper.minTimeout}s, so the wrapper's watchdog denies before the runtime gives up on it`);
        }
      }
    }
  }
  if (handlers === 0) fail('found no PreToolUse hook in any plugin manifest; the fail-closed walk discovered nothing');
  for (const [exemption, count] of matched) {
    if (count !== 1) {
      fail(`PRE_TOOL_USE_FAIL_OPEN exempts ${exemption.command} under ${exemption.manifest} ${exemption.matcher}, which matches ${count} handlers; it must match exactly one`);
    }
  }
}
checkPreToolUseFailsClosed();

if (errors.length > 0) {
  console.error('Plugin boundary check failed:');
  for (const error of errors) console.error(`- ${error}`);
  if (warnings.length > 0) {
    console.error('\nWarnings:');
    for (const warning of warnings) console.error(`- ${warning}`);
  }
  process.exit(1);
}

console.log('Plugin boundary check passed.');
if (warnings.length > 0) {
  console.log('\nWarnings:');
  for (const warning of warnings) console.log(`- ${warning}`);
}
