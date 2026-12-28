#!/usr/bin/env node
/**
 * Generate the Codex/OpenCode workflow skills tree from its canonical Claude
 * source.
 *
 *   bootstrap-workflow (plugins/workflow) → bootstrap-workflow-agents (plugins/workflow-agents)
 *
 * The `team` skill, its steps and the shared contracts are authored once in
 * `plugins/workflow/skills/` and copied here with only schema/path
 * substitutions. `skills/shared/` is copied rather than referenced across the
 * plugin boundary: an installed marketplace cache materializes only the plugin's
 * own subtree, so a relative path leaving the plugin would resolve in this
 * checkout and be missing on every real install (the same reason the guard cores
 * are vendored rather than cross-imported — scripts/vendor-guards.mjs:11-16).
 * `evals/harness/parity-lint.mjs` fails if a copy drifts.
 *
 * Usage:
 *   node plugins/workflow-agents/scripts/sync-agent-skills.mjs
 *   node plugins/workflow-agents/scripts/sync-agent-skills.mjs --check
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/** The one canonical home of every shared contract file. */
export const CANONICAL_SHARED = path.join(REPO, 'plugins/workflow/skills/shared');

export const CODEX_REVIEW_DEFAULTS_FILE = 'codex-review-defaults.json';
export const CODEX_REVIEW_EFFORT_LEVELS = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']);
const MODEL_WORD_SOURCE = '[a-z][a-z-]*[a-z]';
const FAMILY_WORD_SOURCE = '[A-Z][a-z-]*[a-z]';
const MODEL_WORD_PATTERN = new RegExp(`^${MODEL_WORD_SOURCE}$`);

function titleCase(word) {
  return word[0].toUpperCase() + word.slice(1);
}

const EFFORT_WORD_SOURCE = CODEX_REVIEW_EFFORT_LEVELS.join('|');
const EFFORT_TITLE_SOURCE = CODEX_REVIEW_EFFORT_LEVELS.map(titleCase).join('|');

export function readCodexReviewDefaults(repoRoot = REPO) {
  const filePath = path.join(repoRoot, CODEX_REVIEW_DEFAULTS_FILE);
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    throw new Error(`${CODEX_REVIEW_DEFAULTS_FILE}: ${error.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`${CODEX_REVIEW_DEFAULTS_FILE}: invalid JSON (${error.message})`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${CODEX_REVIEW_DEFAULTS_FILE}: must be a JSON object`);
  }
  const unknownKeys = Object.keys(parsed).filter((key) => key !== 'model' && key !== 'effort');
  if (unknownKeys.length > 0) {
    throw new Error(`${CODEX_REVIEW_DEFAULTS_FILE}: unexpected key(s): ${unknownKeys.join(', ')}`);
  }
  const { model, effort } = parsed;
  if (typeof model !== 'string' || !MODEL_WORD_PATTERN.test(model) || model.startsWith('gpt-')) {
    throw new Error(
      `${CODEX_REVIEW_DEFAULTS_FILE}: "model" must be a lowercase Codex family word (e.g. "astra", "sol"), never a versioned id (found ${JSON.stringify(model)})`,
    );
  }
  if (!CODEX_REVIEW_EFFORT_LEVELS.includes(effort)) {
    throw new Error(
      `${CODEX_REVIEW_DEFAULTS_FILE}: "effort" must be one of ${CODEX_REVIEW_EFFORT_LEVELS.join(', ')} (found ${JSON.stringify(effort)})`,
    );
  }
  const familyLabel = titleCase(model);
  return Object.freeze({
    model,
    effort,
    familyLabel,
    codexExecCommand: `codex exec --ignore-user-config -m ${model} -c 'model_reasoning_effort="${effort}"' -s read-only`,
  });
}

function stripOuterQuotes(value) {
  if (value.length >= 2 && ((value.startsWith("'") && value.endsWith("'")) || (value.startsWith('"') && value.endsWith('"')))) {
    return value.slice(1, -1);
  }
  return value;
}

function tokenizeCommand(line) {
  const tokens = [];
  let current = '';
  let quote = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote === null && ch === '#' && current === '') break;
    if (quote === null && /\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    if (quote === null && (ch === "'" || ch === '"')) {
      quote = ch;
      continue;
    }
    if (quote !== null && ch === quote) {
      quote = null;
      continue;
    }
    if (quote === '"' && ch === '\\' && i + 1 < line.length) {
      i += 1;
      current += line[i];
      continue;
    }
    current += ch;
  }
  if (current) tokens.push(current);
  return tokens;
}

function codexExecInvocations(markdown) {
  const lines = markdown.split(/\r?\n/);
  const invocations = [];
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!/^codex exec\b/.test(trimmed)) continue;
    let combined = trimmed;
    while (/(?:^|[^\\])(?:\\\\)*\\$/.test(combined) && i + 1 < lines.length) {
      i += 1;
      combined = `${combined.slice(0, -1).trimEnd()} ${lines[i].trim()}`;
    }
    invocations.push(combined);
  }
  return invocations;
}

function recordConfigSetting(raw, configModels, efforts) {
  const setting = stripOuterQuotes(raw.trim());
  const modelMatch = /^model\s*=\s*(.+)$/.exec(setting);
  if (modelMatch) configModels.push(stripOuterQuotes(modelMatch[1].trim()));
  const effortMatch = /^model_reasoning_effort\s*=\s*(.+)$/.exec(setting);
  if (effortMatch) efforts.push(stripOuterQuotes(effortMatch[1].trim()));
}

export function codexExecInvocationProblems(markdown, defaults, label) {
  const invocations = codexExecInvocations(markdown);
  if (invocations.length === 0) {
    return [`${label}: expected at least one codex exec invocation naming -m ${defaults.model} and model_reasoning_effort="${defaults.effort}"`];
  }
  const invalid = [];
  for (const invocation of invocations) {
    const tokens = tokenizeCommand(invocation);
    const models = [];
    const configModels = [];
    const efforts = [];
    const cliEfforts = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i];
      if (token === '--') break;
      if (token === '-m' || token === '--model') {
        models.push(stripOuterQuotes(tokens[i + 1] ?? ''));
        i += 1;
      } else if (token.startsWith('--model=')) {
        models.push(stripOuterQuotes(token.slice(8)));
      } else if (token.startsWith('-m') && token.length > 2) {
        models.push(stripOuterQuotes(token.slice(2).replace(/^=/, '')));
      } else if (token === '-c' || token === '--config') {
        recordConfigSetting(tokens[i + 1] ?? '', configModels, efforts);
        i += 1;
      } else if (token.startsWith('--config=')) {
        recordConfigSetting(token.slice(9), configModels, efforts);
      } else if (token.startsWith('-c') && token.length > 2) {
        recordConfigSetting(token.slice(2).replace(/^=/, ''), configModels, efforts);
      } else if (token === '--effort') {
        cliEfforts.push(stripOuterQuotes(tokens[i + 1] ?? ''));
        i += 1;
      } else if (token.startsWith('--effort=')) {
        cliEfforts.push(stripOuterQuotes(token.slice(9)));
      }
    }
    if (
      models.length !== 1
      || models[0] !== defaults.model
      || configModels.length > 0
      || efforts.length !== 1
      || efforts[0] !== defaults.effort
      || cliEfforts.length > 0
    ) {
      invalid.push(invocation);
    }
  }
  if (invalid.length === 0) return [];
  return [
    `${label}: every Codex review command must name exactly one ${defaults.familyLabel} model (-m ${defaults.model}) and exactly one effort (model_reasoning_effort="${defaults.effort}"), with no conflicting continuation flags (found ${invalid.join(' | ')})`,
  ];
}

function replaceExactCount(text, regex, replacement, expectedCount, label) {
  let count = 0;
  const updated = text.replace(regex, (...args) => {
    count += 1;
    return typeof replacement === 'function' ? replacement(...args) : replacement;
  });
  if (count !== expectedCount) {
    throw new Error(`${label}: expected ${expectedCount} match(es), found ${count}`);
  }
  return updated;
}

function renderCrossModelReview(text, defaults) {
  const { model, effort, familyLabel, codexExecCommand } = defaults;
  const article = /^[aeiou]/i.test(familyLabel) ? 'an' : 'a';
  const effortLabel = titleCase(effort);
  const familyWord = FAMILY_WORD_SOURCE;
  const modelWord = MODEL_WORD_SOURCE;
  let next = replaceExactCount(
    text,
    new RegExp(`codex exec --ignore-user-config -m ${modelWord} -c 'model_reasoning_effort="(?:${EFFORT_WORD_SOURCE})"' -s read-only`, 'g'),
    codexExecCommand,
    2,
    'plugins/workflow/skills/shared/cross-model-review.md (codex exec command)',
  );
  for (const [pattern, replacement, label] of [
    [
      new RegExp(`It names the ${familyWord} family rather than a versioned id, so a new ${familyWord} release needs no edit here\\.`, 'g'),
      `It names the ${familyLabel} family rather than a versioned id, so a new ${familyLabel} release needs no edit here.`,
      'family intro',
    ],
    [
      new RegExp(`it turns \`${modelWord}\` into the fleet's current ${familyWord} id at call time`, 'g'),
      `it turns \`${model}\` into the fleet's current ${familyLabel} id at call time`,
      'shim translation',
    ],
    [
      new RegExp(`so put the id in place of \`${modelWord}\` before the run, never sending it a bare \`${modelWord}\`:`, 'g'),
      `so put the id in place of \`${model}\` before the run, never sending it a bare \`${model}\`:`,
      'non-shim substitution',
    ],
    [
      new RegExp(`\\(\`"visibility": "list"\`\\) \`-${modelWord}\` model`, 'g'),
      `(\`"visibility": "list"\`) \`-${model}\` model`,
      'listed suffix',
    ],
    [
      new RegExp(`endswith\\("-${modelWord}"\\)`, 'g'),
      `endswith("-${model}")`,
      'bundled jq filter',
    ],
    [
      new RegExp(`and it always picks (?:a|an) ${familyWord}\\.`, 'g'),
      `and it always picks ${article} ${familyLabel}.`,
      'always picks family',
    ],
    [
      new RegExp(`a CLI can run (?:a|an) ${familyWord} released after its build`, 'g'),
      `a CLI can run ${article} ${familyLabel} released after its build`,
      'newer release note',
    ],
    [
      new RegExp(`never name a model other than ${familyWord} or its resolved id\\.`, 'g'),
      `never name a model other than ${familyLabel} or its resolved id.`,
      'model restriction',
    ],
    [
      new RegExp(`using the ${familyWord} model resolution rules above`, 'g'),
      `using the ${familyLabel} model resolution rules above`,
      'agy fallback model resolution',
    ],
    [
      new RegExp(`(?:${EFFORT_TITLE_SOURCE}) effort is the (?:default|Codex default \\(high for Claude\\))\\.`, 'g'),
      `${effortLabel} effort is the Codex default (high for Claude).`,
      'default effort prose',
    ],
  ]) {
    next = replaceExactCount(next, pattern, replacement, 1, `plugins/workflow/skills/shared/cross-model-review.md (${label})`);
  }
  return next;
}

function renderVerifierJson(text, defaults) {
  const parsed = JSON.parse(text);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('plugins/analytics-verify/skills/analytics-verify/verifier.json: must be a JSON object');
  }
  const updated = {
    ...parsed,
    effort: defaults.effort,
    min_effort: defaults.effort,
    model: defaults.model,
  };
  return `${JSON.stringify(updated, null, 2)}\n`;
}

function renderAnalyticsVerifySkill(text, defaults) {
  const { model, effort } = defaults;
  const modelWord = MODEL_WORD_SOURCE;
  let next = text;
  for (const [pattern, replacement, label] of [
    [
      new RegExp(`agent that is \`codex exec -m ${modelWord}\`,`, 'g'),
      `agent that is \`codex exec -m ${model}\`,`,
      'codex exec command',
    ],
    [
      new RegExp(`\`${modelWord}\` is for NanoClaw's \`codex\` shim;`, 'g'),
      `\`${model}\` is for NanoClaw's \`codex\` shim;`,
      'shim model word',
    ],
    [
      new RegExp(`the lowest-\`priority\` \`-${modelWord}\` slug from \`codex debug models --bundled\` in its\\n      \`model\` first, never a bare \`${modelWord}\`\\.`, 'g'),
      `the lowest-\`priority\` \`-${model}\` slug from \`codex debug models --bundled\` in its\n      \`model\` first, never a bare \`${model}\`.`,
      'bundled slug fallback',
    ],
    [
      new RegExp(`> model> at (?:${EFFORT_WORD_SOURCE}) effort in a Codex session`, 'g'),
      `> model> at ${effort} effort in a Codex session`,
      'stamp example',
    ],
  ]) {
    next = replaceExactCount(next, pattern, replacement, 1, `plugins/analytics-verify/skills/analytics-verify/SKILL.md (${label})`);
  }
  return next;
}

function renderAnalyticsVerifyLedger(text, defaults) {
  return replaceExactCount(
    text,
    new RegExp(`and \`min_effort\` \\(default\\n(?:${EFFORT_WORD_SOURCE})\\)\\.`, 'g'),
    `and \`min_effort\` (default\n${defaults.effort}).`,
    1,
    'plugins/analytics-verify/skills/analytics-verify/references/ledger.md (min_effort default)',
  );
}

function renderReadme(text, defaults) {
  const { model, effort, familyLabel } = defaults;
  const familyWord = FAMILY_WORD_SOURCE;
  const modelWord = MODEL_WORD_SOURCE;
  let next = text;
  for (const [pattern, replacement, label] of [
    [
      new RegExp(`It is named as the ${familyWord} family, not a versioned id:`, 'g'),
      `It is named as the ${familyLabel} family, not a versioned id:`,
      'family intro',
    ],
    [
      new RegExp(`runs the current ${familyWord} id\\.`, 'g'),
      `runs the current ${familyLabel} id.`,
      'current family id',
    ],
    [
      new RegExp(`${familyWord} id of lowest \`priority\` in \`codex debug models --bundled\` in place of \`${modelWord}\` before the run\\.`, 'g'),
      `${familyLabel} id of lowest \`priority\` in \`codex debug models --bundled\` in place of \`${model}\` before the run.`,
      'bundled priority substitution',
    ],
    [
      new RegExp(`Claude-authored artifact reviews use \\((?:${EFFORT_WORD_SOURCE}) default, explicit validated overrides allowed\\):`, 'g'),
      `Claude-authored artifact reviews use (${effort} default, explicit validated overrides allowed):`,
      'default effort label',
    ],
    [
      new RegExp(`codex exec \\\\\\n  --ignore-user-config \\\\\\n  -m ${modelWord} \\\\\\n  -c 'model_reasoning_effort="(?:${EFFORT_WORD_SOURCE})"' \\\\\\n  -s read-only`, 'g'),
      `codex exec \\\n  --ignore-user-config \\\n  -m ${model} \\\n  -c 'model_reasoning_effort="${effort}"' \\\n  -s read-only`,
      'codex exec block',
    ],
  ]) {
    next = replaceExactCount(next, pattern, replacement, 1, `README.md (${label})`);
  }
  return next;
}

function planCodexReviewDefaults(repoRoot = REPO) {
  const defaults = readCodexReviewDefaults(repoRoot);
  const targets = [
    ['plugins/workflow/skills/shared/cross-model-review.md', renderCrossModelReview, true],
    ['plugins/analytics-verify/skills/analytics-verify/verifier.json', renderVerifierJson, false],
    ['plugins/analytics-verify/skills/analytics-verify/SKILL.md', renderAnalyticsVerifySkill, false],
    ['plugins/analytics-verify/skills/analytics-verify/references/ledger.md', renderAnalyticsVerifyLedger, false],
    ['README.md', renderReadme, true],
  ];
  const planned = [];
  const invocationProblems = [];
  for (const [relative, render, checkInvocations] of targets) {
    const filePath = path.join(repoRoot, relative);
    if (!fs.existsSync(filePath)) {
      throw new Error(`missing Codex review defaults target: ${relative}`);
    }
    const current = fs.readFileSync(filePath, 'utf8');
    const expected = render(current, defaults);
    if (checkInvocations) {
      invocationProblems.push(...codexExecInvocationProblems(expected, defaults, relative));
    }
    planned.push({ relative, filePath, expected, changed: current !== expected });
  }
  const stale = planned.filter((entry) => entry.changed).map((entry) => entry.relative);
  return { planned, invocationProblems, stale };
}

function defaultsProblems(plan) {
  const problems = [...plan.invocationProblems];
  if (plan.stale.length > 0) {
    problems.push(
      `sync-agent-skills[codex-review-defaults]: stale relative to ${CODEX_REVIEW_DEFAULTS_FILE}:\n  ${plan.stale.join('\n  ')}`,
    );
  }
  return problems;
}

export function syncCodexReviewDefaults({ repoRoot = REPO, check = false } = {}) {
  const plan = planCodexReviewDefaults(repoRoot);
  if (check) return defaultsProblems(plan);
  if (plan.invocationProblems.length > 0) {
    throw new Error(plan.invocationProblems.join('\n'));
  }
  for (const entry of plan.planned) {
    if (entry.changed) fs.writeFileSync(entry.filePath, entry.expected);
  }
  return [];
}

export const TEAM_SKILLS = [
  'team',
];

/** The files `team` reads one at a time, transformed like its SKILL.md. */
const TEAM_STEPS = ['plan', 'build', 'debug', 'review', 'ship', 'auto', 'retro'].map(
  (step) => `team/steps/${step}.md`,
);

/** Scripts a skill runs, copied byte for byte. */
const SKILL_SCRIPTS = ['team/scripts/read-sessions.mjs'];

const SHARED = [
  'workflow-contract.md',
  'cross-model-review.md',
  'references/CODEX-SOURCES.md',
  'references/codex-adversarial-prompt.md',
  'references/codex-review-output.schema.json',
];

export const CLAUDE_SKILLS = path.join(REPO, 'plugins/workflow/skills');
export const AGENT_SKILLS = path.join(REPO, 'plugins/workflow-agents/skills');
export const CLAUDE_ALWAYS_ON = path.join(REPO, 'plugins/workflow/always-on.md');
export const AGENT_ALWAYS_ON = path.join(REPO, 'plugins/workflow-agents/always-on.md');

/** Mechanical substitutions for schema/path differences only. */
export function transformSkill(text) {
  return text
    .replace(/^user-invocable:\s*(?:true|false)\s*\n/m, '')
    .replace(/\.claude\/tmp/g, '.agents/tmp/bootstrap-workflow')
    .replace(/(?<![./\w])CLAUDE\.md/g, 'AGENTS.md/CLAUDE.md');
}

/**
 * What the generated skills tree must contain, keyed by path relative to its
 * `skills/` root. `transformSkill` is applied to SKILL.md and its steps only; the shared contracts
 * stay byte-identical, which is exactly what parity-lint checks.
 */
function expectedFiles(sharedOverrides = new Map()) {
  const files = new Map();
  for (const skill of TEAM_SKILLS) {
    const source = path.join(CLAUDE_SKILLS, skill, 'SKILL.md');
    if (!fs.existsSync(source)) throw new Error(`missing canonical skill: ${source}`);
    files.set(path.join(skill, 'SKILL.md'), transformSkill(fs.readFileSync(source, 'utf8')));
  }
  for (const name of TEAM_STEPS) files.set(name, transformSkill(fs.readFileSync(path.join(CLAUDE_SKILLS, name), 'utf8')));
  for (const name of SKILL_SCRIPTS) files.set(name, fs.readFileSync(path.join(CLAUDE_SKILLS, name), 'utf8'));
  for (const name of SHARED) {
    if (sharedOverrides.has(name)) {
      files.set(path.join('shared', name), sharedOverrides.get(name));
      continue;
    }
    const source = path.join(CANONICAL_SHARED, name);
    if (!fs.existsSync(source)) throw new Error(`missing canonical shared contract: ${source}`);
    files.set(path.join('shared', name), fs.readFileSync(source, 'utf8'));
  }
  return files;
}

function existingFiles(root) {
  if (!fs.existsSync(root)) return [];
  const found = [];
  const visit = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else found.push(path.relative(root, full));
    }
  };
  visit(root);
  return found.sort();
}

function existingDirectories(root) {
  if (!fs.existsSync(root)) return [];
  const found = [];
  const visit = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const full = path.join(dir, entry.name);
      found.push(path.relative(root, full));
      visit(full);
    }
  };
  visit(root);
  return found.sort();
}

function removeEmptyParents(root, file) {
  let dir = path.dirname(file);
  while (dir !== root && dir.startsWith(`${root}${path.sep}`)) {
    if (fs.readdirSync(dir).length > 0) break;
    fs.rmdirSync(dir);
    dir = path.dirname(dir);
  }
}

function removeUnexpectedEmptyDirectories(root, expected) {
  const directories = existingDirectories(root).sort(
    (a, b) => b.split(path.sep).length - a.split(path.sep).length,
  );
  for (const relative of directories) {
    const prefix = `${relative}${path.sep}`;
    const belongs = [...expected.keys()].some(
      (file) => file === relative || file.startsWith(prefix),
    );
    if (!belongs) {
      const target = path.join(root, relative);
      if (fs.readdirSync(target).length === 0) fs.rmdirSync(target);
    }
  }
}

/**
 * Reconcile the generated tree against its expectation. Returns the failure
 * lines a `--check` run should print; in write mode it writes and returns [].
 */
function reconcile({ label, root, expected, expectedTopLevel, check }) {
  const problems = [];
  const actual = existingFiles(root);
  const stale = [];

  for (const [relative, content] of expected) {
    const destination = path.join(root, relative);
    if (!fs.existsSync(destination) || fs.readFileSync(destination, 'utf8') !== content) {
      stale.push(relative);
      if (!check) {
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        fs.writeFileSync(destination, content);
      }
    }
  }

  const unexpected = actual.filter((relative) => !expected.has(relative));
  if (!check) {
    for (const relative of unexpected) {
      const target = path.join(root, relative);
      fs.unlinkSync(target);
      removeEmptyParents(root, target);
    }
    removeUnexpectedEmptyDirectories(root, expected);
  }

  const unexpectedDirectories = existingDirectories(root).filter((relative) => {
    const topLevel = relative.split(path.sep)[0];
    return !expectedTopLevel.has(topLevel);
  });

  if (check) {
    if (stale.length) problems.push(`${label}: stale or missing:\n  ${stale.join('\n  ')}`);
    if (unexpected.length) {
      problems.push(`${label}: unexpected generated-tree files:\n  ${unexpected.join('\n  ')}`);
    }
    if (unexpectedDirectories.length) {
      problems.push(
        `${label}: unexpected generated-tree directories:\n  ${unexpectedDirectories.join('\n  ')}`,
      );
    }
  }
  return problems;
}

function readCanonicalAlwaysOn() {
  if (!fs.existsSync(CLAUDE_ALWAYS_ON)) {
    throw new Error(`missing canonical always-on directive: ${CLAUDE_ALWAYS_ON}`);
  }
  return fs.readFileSync(CLAUDE_ALWAYS_ON, 'utf8');
}

function reconcileAlwaysOn(canonical, check) {
  if (fs.existsSync(AGENT_ALWAYS_ON) && fs.readFileSync(AGENT_ALWAYS_ON, 'utf8') === canonical) {
    return [];
  }
  if (check) {
    return ['sync-agent-skills[workflow-agents]: stale or missing:\n  always-on.md'];
  }
  fs.writeFileSync(AGENT_ALWAYS_ON, canonical);
  return [];
}

function main() {
  const check = process.argv.includes('--check');
  // Render and validate every canonical input in memory before writing any target.
  const defaultsPlan = planCodexReviewDefaults(REPO);
  if (!check && defaultsPlan.invocationProblems.length > 0) {
    throw new Error(defaultsPlan.invocationProblems.join('\n'));
  }
  const sharedOverrides = new Map();
  if (!check) {
    const reviewEntry = defaultsPlan.planned.find(
      (entry) => entry.relative === 'plugins/workflow/skills/shared/cross-model-review.md',
    );
    if (reviewEntry) sharedOverrides.set('cross-model-review.md', reviewEntry.expected);
  }
  const expected = expectedFiles(sharedOverrides);
  const alwaysOn = readCanonicalAlwaysOn();
  if (!check) {
    for (const entry of defaultsPlan.planned) {
      if (entry.changed) fs.writeFileSync(entry.filePath, entry.expected);
    }
  }
  const problems = [
    ...(check ? defaultsProblems(defaultsPlan) : []),
    ...reconcile({
      label: 'sync-agent-skills[workflow-agents]',
      root: AGENT_SKILLS,
      expected,
      expectedTopLevel: new Set([...TEAM_SKILLS, 'shared']),
      check,
    }),
    ...reconcileAlwaysOn(alwaysOn, check),
  ];

  if (problems.length > 0) {
    for (const problem of problems) console.error(problem);
    process.exit(1);
  }

  const action = check ? 'verified' : 'generated';
  console.log(
    `sync-agent-skills: ${action} ${CODEX_REVIEW_DEFAULTS_FILE} targets, ${TEAM_SKILLS.length} skills, `
    + `${SHARED.length} shared contracts, and always-on.md in plugins/workflow-agents`,
  );
}

// Run only as a script. Importing this module (parity-lint reads its constants)
// must never regenerate the tree a --check run is about to verify.
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main();
}
