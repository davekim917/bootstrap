/** Shared adapter helpers. */
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Root of the bootstrap plugins tree (skills + agent defs live here). Resolved from
 * THIS file's location (evals/harness/lib.mjs → ../../plugins = <repo>/plugins), so the
 * harness works in any checkout (CI, /workspace/bootstrap, …), not just a ~/plugins/
 * home layout. Override with BOOTSTRAP_PLUGINS_DIR if the harness is relocated.
 */
export const PLUGINS =
  process.env.BOOTSTRAP_PLUGINS_DIR ||
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'plugins');

/**
 * Resolve a skill dir from the bootstrap plugins tree, STRICTLY within the requested
 * family — no cross-family fallback. `prefer` selects the family:
 *   'workflow-agents' → the augmented codex/opencode port (the thing under test)
 *   'workflow'       → the original Claude skill (parity baseline)
 * Strict on purpose: a silent fallback to the other family would let a Claude baseline
 * (prefer='workflow') evaluate the PORT instead of the original, masking a parity
 * regression — the baseline would "agree" with the port because it IS the port. A skill
 * missing from the requested family returns null; callers surface it as a provisioning
 * error rather than quietly comparing a port against itself.
 */
export function resolveSkillDir(name, prefer = 'workflow-agents') {
  // One runtime family now spans TWO plugins: the team-* skills in workflow/,
  // and `orchestrate` in orchestrate/ since it was split out so it can be
  // disabled on its own. Searching both is NOT the cross-family fallback the
  // note above forbids — both directories belong to the SAME runtime, so a
  // Claude baseline still cannot resolve to a Codex/OpenCode port. Without it,
  // `resolveSkillDir('orchestrate', ...)` would silently return null and the
  // caller would report a provisioning error for a skill that is installed.
  //
  // `orchestrate/skills` appears under BOTH families on purpose: that plugin is
  // no longer a Claude/Codex pair but one directory with two manifests, so there
  // is a single copy of the skill and both runtimes read it. The masking hazard
  // is unchanged, because it turned on a Claude BASELINE resolving to a
  // separately-authored Codex PORT — and there is no port here to resolve to.
  const families = prefer === 'workflow'
    ? ['workflow/skills', 'orchestrate/skills']
    : ['workflow-agents/skills', 'orchestrate/skills'];
  for (const family of families) {
    const d = path.join(PLUGINS, family, name);
    if (fs.existsSync(path.join(d, 'SKILL.md'))) return d;
  }
  return null;
}

/**
 * How a report names a model: the configured value, then the ids it ran on when they say more. A configured family
 * word (`sonnet`) floats, so a run that reported no id says so.
 */
export function modelLabel(configured, resolved) {
  const ids = [...new Set(resolved)];
  if (ids.length === 0) return `${configured} (resolved id not reported)`;
  return ids.length === 1 && ids[0] === configured ? configured : `${configured} (ran ${ids.join(', ')})`;
}

const RUNTIME_FAMILY_PLUGINS = new Set(['workflow', 'workflow-agents', 'orchestrate']);

/**
 * The skills a suite's anchors.json declares, as [{ plugin, skill, required_substrings,
 * required_references, dispatch_must_name }]. A suite names one skill at the top level
 * (`skill`, optional `plugin`) or several under `skills`. No anchors, or anchors naming no
 * skill, means a self-contained suite: [].
 */
export function suiteSkills(anchors) {
  if (!anchors) return [];
  if (Array.isArray(anchors.skills)) return anchors.skills;
  if (!anchors.skill) return [];
  return [
    {
      plugin: anchors.plugin,
      skill: anchors.skill,
      required_substrings: anchors.required_substrings,
      required_references: anchors.required_references,
      dispatch_must_name: anchors.dispatch_must_name,
    },
  ];
}

/**
 * The skills the static lint checks for a suite. Unlike `suiteSkills`, the suite name stands
 * in for an absent top-level `skill`, each entry's `dispatch_must_name` falls back to the
 * suite-level one, and a suite that declares no skill at all throws: a lint with nothing to
 * check must fail, not pass.
 */
export function lintEntries(suite, anchors) {
  const entries = suiteSkills({ skill: suite, ...anchors }).map((entry) => ({
    ...entry,
    dispatch_must_name: entry.dispatch_must_name ?? anchors.dispatch_must_name,
  }));
  if (entries.length === 0) throw new Error(`suites/${suite}/anchors.json declares no skills to lint`);
  return entries;
}

/**
 * Resolve one suite skill. A workflow-family skill (no plugin, or a runtime-family plugin)
 * keeps the strict per-runtime resolution of `resolveSkillDir`. Any other plugin is
 * single-source — one directory with every runtime's manifest, so there is no port to
 * mask — and resolves from `plugins/<plugin>/skills/<skill>` for every runtime.
 */
export function resolveSuiteSkill({ plugin, skill }, prefer = 'workflow-agents') {
  if (!plugin || RUNTIME_FAMILY_PLUGINS.has(plugin)) return resolveSkillDir(skill, prefer);
  const d = path.join(PLUGINS, plugin, 'skills', skill);
  return fs.existsSync(path.join(d, 'SKILL.md')) ? d : null;
}

/**
 * The YAML frontmatter block of a SKILL.md, delimiters included, with the body dropped.
 * Throws when there is no frontmatter: provisioning an empty routing target would let a
 * router fail or pass on nothing.
 */
export function skillFrontmatter(body, label = 'SKILL.md') {
  const m = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(body);
  if (!m) throw new Error(`${label}: SKILL.md has no YAML frontmatter block`);
  return m[0].endsWith('\n') ? m[0] : `${m[0]}\n`;
}

/**
 * Is `cmd` an executable on PATH? Used by adapter preflights so a missing agent CLI surfaces as
 * an ENV_ERROR up front, rather than passing preflight and failing mid-run (which would be
 * misattributed as an execution/result failure). `command -v` is the POSIX builtin for this.
 */
export function hasBinary(cmd) {
  try {
    execFileSync('sh', ['-c', `command -v ${cmd}`], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/**
 * Spawn a process, capture stdout/stderr, enforce a timeout.
 *
 * stdin:'ignore' is LOAD-BEARING for headless agent CLIs: both `opencode run`
 * and `codex exec` block reading stdin if it's an open pipe ("Reading additional
 * input from stdin..."), hanging to the timeout. Closing stdin lets them run.
 *
 * @returns {Promise<{code:number|null, out:string, err:string, timedOut:boolean}>}
 */
export function sh(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    let killed = false;
    const timer = opts.timeoutMs
      ? setTimeout(() => {
          killed = true;
          p.kill('SIGKILL');
        }, opts.timeoutMs)
      : null;
    p.on('close', (code) => {
      if (timer) clearTimeout(timer);
      resolve({ code, out, err, timedOut: killed });
    });
    p.on('error', () => resolve({ code: -1, out, err, timedOut: killed }));
  });
}

/** Query a sqlite db with `sqlite3 -json`; returns parsed rows ([] if empty). */
export function sqliteJson(dbPath, sql) {
  const out = execFileSync('sqlite3', ['-json', dbPath, sql], { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
  return out.trim() ? JSON.parse(out) : [];
}

/** Execute a non-query sqlite statement (DELETE/PRAGMA/…); best-effort, swallows errors. */
export function sqliteExec(dbPath, sql) {
  try {
    execFileSync('sqlite3', [dbPath, sql], { encoding: 'utf8' });
    return true;
  } catch {
    return false;
  }
}
