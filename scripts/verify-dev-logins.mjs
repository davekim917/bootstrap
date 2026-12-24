#!/usr/bin/env node
// Keep the dev scope's facts fresh: which Render resources are dev, and which logins are dev-only.
// Render: `render.environments` names the dev environments; `render.resources` is filled with what is in them now.
// Vouch for each dev-scope login: walk every role its user holds (and PUBLIC) and confirm none can run SQL the
// destructive guard would gate against anything outside the entry's dev databases. A pass sets `login.verifiedUntil`, which the destructive guard requires before it lets
// that connection's SQL run without a card; a failure or an error removes it, so a lapsed check brings cards back.
// A check that times out withdraws trust at once like any other error, and is retried in the same run once every entry
// has had its first check: a retry that finishes clean restores it, so a passing timeout costs minutes rather than the
// 12 hours until the next run.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';

// Privileges that read or describe and never write, on objects outside the dev databases.
const READ_PRIVILEGES = new Set(['SELECT', 'REFERENCES', 'MONITOR', 'READ', 'REFERENCE_USAGE', 'USAGE', 'IMPORTED PRIVILEGES']);
// Objects that run nothing when used. Using or operating anything else (a procedure, function, service, task, alert,
// notebook, app, integration, or a kind added later) can act as its owner or reach outside the account, so it fails
// wherever it lives unless its owner was walked or it was shown to run nothing.
const INERT_OBJECTS = new Set(['DATABASE', 'SCHEMA', 'FILE_FORMAT', 'SEQUENCE']);
// A stage only moves files, and the guard gates no file command (PUT, GET, REMOVE, COPY INTO a stage) on any login,
// so using one is not widened by trusting the login. Owning one outside the dev databases still fails: it can be dropped.
const STAGE_FILE_PRIVILEGES = new Set(['USAGE', 'READ', 'WRITE']);

function invokesAnotherRole(on, privilege) {
  return (privilege === 'USAGE' || privilege === 'OPERATE') && !INERT_OBJECTS.has(on);
}
// The guard asks for approval only for SQL that destroys data, so a privilege whose actions it never gates (suspending
// a warehouse, aborting its queries, altering or dropping a user) is not widened by trusting the login.
const WAREHOUSE_PRIVILEGES = new Set(['USAGE', 'MONITOR', 'OPERATE']);
// Account-level privileges Snowflake grants PUBLIC for its own features (AI functions, lineage, Snowsight artifacts,
// service endpoints, agent tasks that run as their owning role); none reaches table data. Any other one fails.
const ACCOUNT_FEATURE_PRIVILEGES = new Set([
  'BIND SERVICE ENDPOINT', 'EXECUTE AGENT TASK', 'MANAGE ARTIFACT PUBLICATION', 'USE AI FUNCTIONS', 'VIEW LINEAGE',
  'MANAGE ACCESS ON CHART ARTIFACTS', 'MANAGE ACCESS ON DASHBOARD ARTIFACTS', 'MANAGE ACCESS ON FILE ARTIFACTS',
  'MANAGE ACCESS ON REPORT ARTIFACTS', 'MANAGE ACCESS ON THREAD ARTIFACTS',
]);
const COMPUTE_OBJECTS = new Set(['COMPUTE_POOL', 'AI_GATEWAY']);

/** The database an object's grant name lives in, upper-cased as Snowflake folds it; null for account-level objects. */
function databaseOf(grantedOn, name) {
  const first = String(name).match(/^\s*("(?:[^"]|"")+"|[^."]+)/)?.[1] ?? '';
  const db = first.startsWith('"') ? first.slice(1, -1).replace(/""/g, '"') : first.toUpperCase();
  // A database's own name can hold a period, which SHOW GRANTS may print without quotes.
  if (grantedOn === 'DATABASE') return first.startsWith('"') ? db : String(name).trim().toUpperCase();
  return String(name).includes('.') ? db : null;
}

/**
 * The grants among `grants` that could write outside `databases`. Each grant is `{ privilege, granted_on, name }` as
 * SHOW GRANTS returns it; role and database-role grants are the hierarchy, which the caller walks.
 */
export function writeGrantsOutside(grants, databases) {
  const dev = new Set(databases.map(d => d.toUpperCase()));
  const problems = [];
  for (const g of grants) {
    if (g.hidden) {
      problems.push(`${g.privilege} on ${g.granted_on} ${g.name}`);
      continue;
    }
    const on = String(g.granted_on).toUpperCase();
    const privilege = String(g.privilege).toUpperCase();
    // A role it holds or owns is walked; owning one lets it grant that role to itself.
    if ((on === 'ROLE' || on === 'DATABASE_ROLE') && (privilege === 'USAGE' || privilege === 'OWNERSHIP')) continue;
    if (on === 'WAREHOUSE' && WAREHOUSE_PRIVILEGES.has(privilege)) continue;
    if (COMPUTE_OBJECTS.has(on) && privilege === 'USAGE') continue;
    if (on === 'ACCOUNT' && ACCOUNT_FEATURE_PRIVILEGES.has(privilege)) continue;
    if (g.actsAsLogin && privilege === 'USAGE') continue;
    // Signing in as an owned user is walked like a role it holds.
    if (on === 'USER' && privilege === 'OWNERSHIP') continue;
    // An agent any privilege but MONITOR can invoke or reconfigure, wherever it lives: its version check decides.
    if (AGENT_OBJECTS.has(on) && privilege !== 'MONITOR') {
      if (!g.runsNothing) {
        problems.push(`${privilege} on ${on} ${g.name}`);
        continue;
      }
      // Empty versions make using an agent inert; owning or modifying one can still change or drop it, so that is
      // judged by where it lives, as for any object.
      if (privilege === 'USAGE') continue;
    }
    const db = databaseOf(on, g.name);
    // Snowflake's own database: its procedures run with the caller's rights or need schema access the role lacks.
    if (db === 'SNOWFLAKE' && on !== 'DATABASE') continue;
    if (on === 'STAGE' && STAGE_FILE_PRIVILEGES.has(privilege)) continue;
    if (invokesAnotherRole(on, privilege) && !g.ownerWalked && !g.runsNothing) {
      problems.push(`${privilege} on ${on} ${g.name}`);
      continue;
    }
    if (db !== null && dev.has(db)) continue;
    if (db !== null && READ_PRIVILEGES.has(privilege)) continue;
    problems.push(`${privilege} on ${on} ${g.name}`);
  }
  return problems;
}

function quoteIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

/** A database role's `DB.ROLE` name, each part quoted. */
function quoteDatabaseRole(name) {
  return String(name).split('.').map(p => (p.startsWith('"') ? p : quoteIdent(p))).join('.');
}

/** A snow call that ran out of time. */
export class SnowTimeout extends Error {}

function snowRows(connection, sql) {
  let out;
  try {
    out = execFileSync('snow', ['sql', '-c', connection, '--format', 'json', '--enable-templating', 'NONE', '-q', sql], {
      encoding: 'utf-8', timeout: 180_000, maxBuffer: 512 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    if (err?.code === 'ETIMEDOUT') throw new SnowTimeout(`snow timed out on: ${sql.slice(0, 80)}`);
    throw err;
  }
  const data = JSON.parse(out);
  return Array.isArray(data) && data.length && Array.isArray(data[0]) ? data.at(-1) : data;
}

function inSnowflakeDatabase(name) {
  return /^"?SNOWFLAKE"?\./i.test(name);
}

/** SHOW GRANTS writes an optional argument as `DEFAULT TYPE`; DESCRIBE and SHOW GRANTS ON take the bare type. */
function describableSignature(name) {
  return String(name).replace(/\bDEFAULT\s+/g, '');
}

const AGENT_OBJECTS = new Set(['CORTEX_AGENT', 'AGENT']);

// Two objects of Snowflake's own features, at the names its docs give: the settings agent an administrator creates for
// Cortex Code, and the security integration of the Slack app. USAGE on either acts only as the login itself, so it passes while the
// object is in the one form checked below.
const SETTINGS_AGENT = 'CORTEX_CODE.CONFIG.DEFAULT';
const SLACK_INTEGRATION = 'SNOWFLAKE_SLACK_APP';

/**
 * Whether the account's sandbox-by-default setting reads as off. When it is on, Snowflake gives every agent request a
 * sandbox whatever its stored spec says, so no spec proves an agent inert; a missing or unexpected row reads as on.
 */
export function agentSandboxOff(parameters) {
  return Array.isArray(parameters) && parameters.length === 1
    && String(parameters[0]?.key).toUpperCase() === 'CORTEX_AGENT_SANDBOX_DEFAULT_ON'
    && (parameters[0]?.value === 'false' || parameters[0]?.value === false);
}

// The agent spec keys Snowflake documents; any other one is configuration this check can't read.
const AGENT_SPEC_KEYS = new Set(['models', 'orchestration', 'instructions', 'tools', 'skills', 'tool_resources']);

/**
 * Whether `accepts` holds for the spec of every version SHOW VERSIONS IN AGENT lists, the live one included. DESCRIBE
 * AGENT shows only the live spec, while a caller can run any version. No version, or a spec that can't be read, fails.
 */
function everyAgentSpec(versions, accepts) {
  if (!Array.isArray(versions) || versions.length === 0) return false;
  return versions.every(version => {
    let spec;
    try {
      spec = JSON.parse(version?.agent_spec);
    } catch {
      return false;
    }
    return !!spec && typeof spec === 'object' && !Array.isArray(spec) && accepts(spec);
  });
}

/**
 * Whether no version of an agent has anything it can run: a spec of only documented keys and no tools, skills or tool
 * resources, each present and empty. Anything unexpected reads as runnable.
 */
export function agentRunsNothing(versions) {
  return everyAgentSpec(versions, spec => Object.keys(spec).every(k => AGENT_SPEC_KEYS.has(k))
    && isDeepStrictEqual(spec.tools, []) && isDeepStrictEqual(spec.skills, []) && isDeepStrictEqual(spec.tool_resources, {}));
}

const CODE_TOOL = { tool_spec: { type: 'code_execution', name: 'code_execution' } };
// The settings beside the tools and the model that Snowsight writes, each at the one value known to be harmless.
// `slack` names which of Snowflake's own modes answers in Slack.
const SETTINGS_AGENT_VALUES = new Map(Object.entries({
  orchestration: {}, instructions: { sample_questions: [] }, skills: [], slack: { defaultAgent: 'snowflake-coco' },
}));

/**
 * Whether every version of the settings agent has no tool but the code tool with no settings, and no other setting but
 * a model and the values above. The code tool runs in a sandbox with the caller's role. Another tool can run as its
 * owner, and a mount, a skill, outside access or a setting this check doesn't know can widen the sandbox.
 */
export function settingsAgentActsAsCaller(versions) {
  return everyAgentSpec(versions, ({ tools, tool_resources: resources, models = { orchestration: '' }, ...rest }) =>
    Array.isArray(tools) && tools.every(tool => isDeepStrictEqual(tool, CODE_TOOL))
    && (isDeepStrictEqual(resources, {}) || isDeepStrictEqual(resources, { code_execution: {} }))
    && typeof models?.orchestration === 'string' && Object.keys(models).length === 1
    && Object.entries(rest).every(([key, value]) => SETTINGS_AGENT_VALUES.has(key) && isDeepStrictEqual(value, SETTINGS_AGENT_VALUES.get(key))));
}

/**
 * Whether DESCRIBE INTEGRATION shows Snowflake's own Slack app. USAGE on it lets a user of the role sign in from Slack,
 * and their own requests run as them. A channel an administrator has bound answers as that channel's service user;
 * binding one takes OPERATE or OWNERSHIP.
 */
export function isSnowflakeSlackApp(properties) {
  const names = Array.isArray(properties) ? properties.filter(p => String(p?.property).toUpperCase() === 'APPLICATION_NAME') : [];
  return names.length === 1 && names[0].property_value === 'SNOWFLAKE$SLACK';
}

/**
 * The grants, current and future, of every role `user` can use, PUBLIC included, walking role and database-role
 * grants. SHOW GRANTS lists only objects the session's role can see, so a role outside `sessionRole`'s hierarchy is
 * reported as a grant that can't be vouched for rather than read.
 */
export function collectGrants(user, rows, sessionRole) {
  const seen = new Set();
  const grants = [];
  const queue = [{ kind: 'ROLE', name: 'PUBLIC' }];
  // A user holds roles and may also hold privileges granted to it directly, which carry no role.
  const userGrants = name => {
    for (const r of rows(`show grants to user ${quoteIdent(name)}`)) {
      if (r.role) queue.push({ kind: 'ROLE', name: r.role });
      else grants.push(r);
    }
  };
  userGrants(user);
  const inSession = new Set();
  let sandboxOff = null;
  const sessionQueue = [`ROLE:${sessionRole}`, 'ROLE:PUBLIC'];
  const edges = new Map();
  while (queue.length) {
    const { kind, name } = queue.shift();
    const key = `${kind}:${name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (kind === 'USER') {
      userGrants(name);
      continue;
    }
    const grantee = kind === 'ROLE' ? `role ${quoteIdent(name)}` : `database role ${quoteDatabaseRole(name)}`;
    for (const f of rows(`show future grants to ${grantee}`)) grants.push({ privilege: f.privilege, granted_on: f.grant_on, name: f.name });
    for (const g of rows(`show grants to ${grantee}`)) {
      const on = String(g.granted_on).toUpperCase();
      const privilege = String(g.privilege).toUpperCase();
      if ((on === 'ROLE' || on === 'DATABASE_ROLE') && (privilege === 'USAGE' || privilege === 'OWNERSHIP')) {
        queue.push({ kind: on, name: g.name });
        if (privilege === 'USAGE') edges.set(key, [...(edges.get(key) ?? []), `${on}:${g.name}`]);
      }
      else if (on === 'USER' && privilege === 'OWNERSHIP') queue.push({ kind: 'USER', name: g.name });
      else if (on === 'PROCEDURE' && privilege === 'USAGE' && !inSnowflakeDatabase(g.name)) {
        // A procedure that runs with its owner's rights lets the caller act as that owner, so its owner is walked too.
        const name = String(g.name);
        if (name.includes('"')) throw new Error(`procedure ${name} has a quoted name; its signature isn't rewritten safely`);
        const signature = describableSignature(name);
        const executeAs = rows(`describe procedure ${signature}`).find(r => String(r.property).toLowerCase() === 'execute as')?.value;
        if (executeAs === 'OWNER') {
          const owner = rows(`show grants on procedure ${signature}`).find(r => String(r.privilege).toUpperCase() === 'OWNERSHIP');
          if (!owner) throw new Error(`no owner found for procedure ${g.name}`);
          queue.push({ kind: owner.granted_to === 'DATABASE_ROLE' ? 'DATABASE_ROLE' : 'ROLE', name: owner.grantee_name });
          grants.push({ ...g, ownerWalked: true });
          continue;
        }
        if (executeAs !== 'CALLER' && executeAs !== 'RESTRICTED CALLER') throw new Error(`unknown execute-as for procedure ${g.name}: ${executeAs}`);
        grants.push({ ...g, ownerWalked: true });
        continue;
      }
      else if (AGENT_OBJECTS.has(on) && privilege !== 'MONITOR' && !String(g.name).includes('"')) {
        // An agent's tools run with the caller's roles, except a custom tool's procedure, which may run as its owner.
        sandboxOff ??= agentSandboxOff(rows("show parameters like 'CORTEX_AGENT_SANDBOX_DEFAULT_ON' in account"));
        const versions = sandboxOff ? rows(`show versions in agent ${g.name}`) : null;
        grants.push({
          ...g,
          runsNothing: agentRunsNothing(versions),
          actsAsLogin: g.name === SETTINGS_AGENT && settingsAgentActsAsCaller(versions),
        });
        continue;
      }
      else if (on === 'INTEGRATION' && privilege === 'USAGE' && g.name === SLACK_INTEGRATION) {
        grants.push({ ...g, actsAsLogin: isSnowflakeSlackApp(rows(`describe integration ${SLACK_INTEGRATION}`)) });
        continue;
      }
      else if (on === 'FUNCTION' && privilege === 'USAGE' && !inSnowflakeDatabase(g.name) && !String(g.name).includes('"')) {
        // A SQL function can run no DML or DDL; a service, external, Python, Java or JavaScript one can reach further.
        const language = rows(`describe function ${describableSignature(g.name)}`).find(r => String(r.property).toLowerCase() === 'language')?.value;
        grants.push(language === 'SQL' ? { ...g, runsNothing: true } : g);
        continue;
      }
      grants.push(g);
    }
  }
  while (sessionQueue.length) {
    const key = sessionQueue.shift();
    if (inSession.has(key)) continue;
    inSession.add(key);
    sessionQueue.push(...(edges.get(key) ?? []));
  }
  for (const key of seen) {
    if (key.startsWith('USER:') || inSession.has(key)) continue;
    const [kind, ...name] = key.split(':');
    grants.push({ privilege: `GRANTS HIDDEN FROM ${sessionRole}`, granted_on: kind, name: name.join(':'), hidden: true });
  }
  return grants;
}

/**
 * The signed-in user's own personal database, when a grant names it and SHOW DATABASES gives it that kind; else none.
 * Snowflake creates one the first time a user needs it, and no admin can drop it. It holds no table data and only its
 * user can create in it, so it counts as one of the login's dev databases. Database names are compared in upper case,
 * so a user name with other letters can't be told from its upper-case twin and gets none.
 */
function personalDatabase(user, grants, rows) {
  const name = `USER$${user}`;
  if (!/^[A-Z_][A-Z0-9_$]*$/.test(user) || !grants.some(g => databaseOf(String(g.granted_on).toUpperCase(), g.name) === name)) return [];
  // LIKE reads `_` as any character, so other databases can be listed beside it.
  const shown = rows(`show databases like '${name}'`);
  const own = Array.isArray(shown) ? shown.filter(d => d?.name === name) : [];
  return own.length === 1 && own[0].kind === 'PERSONAL DATABASE' ? [name] : [];
}

/** Check one entry's login; returns null when it is dev-only, else the reason it is not. */
export function verifyEntry(entry, rows) {
  const me = rows("select current_user() as U, current_organization_name() || '-' || current_account_name() as A, current_role() as R")[0] ?? {};
  if (String(me.U).toUpperCase() !== entry.login.user.toUpperCase()) return `connection signs in as ${me.U}, not ${entry.login.user}`;
  if (String(me.A).toUpperCase() !== entry.login.account.toUpperCase()) return `connection signs in to ${me.A}, not ${entry.login.account}`;
  // The grants walked are the signed-in user's, as Snowflake names it, never the configured spelling.
  if (!me.R) return 'connection has no current role';
  const grants = collectGrants(String(me.U), rows, String(me.R));
  const problems = writeGrantsOutside(grants, [...entry.databases, ...personalDatabase(String(me.U), grants, rows)]);
  if (process.env.VERIFY_DEV_LOGINS_VERBOSE) for (const p of problems) console.error(`  ${entry.connection}: ${p}`);
  return problems.length ? `can write outside ${entry.databases.join('/')}: ${problems.slice(0, 5).join('; ')}${problems.length > 5 ? ` (+${problems.length - 5} more)` : ''}` : null;
}

const RETRY_WAITS_MS = [60_000, 180_000];

/** Record one check's outcome on `entry.login` and return how it reads in the log: any problem withdraws trust. */
export function recordCheck(entry, problem, { now, hours }) {
  entry.login.lastCheckedAt = now.toISOString();
  if (problem) {
    delete entry.login.verifiedUntil;
    entry.login.lastProblem = problem;
    return `NOT trusted — ${problem}`;
  }
  entry.login.verifiedUntil = new Date(now.getTime() + hours * 3600_000).toISOString();
  delete entry.login.lastProblem;
  return `dev-only login ${entry.login.user} verified until ${entry.login.verifiedUntil}`;
}

/** One full check: null when the login is dev-only, else the problem and whether a snow call timed out. */
function checkOnce(entry, rows) {
  try {
    const problem = verifyEntry(entry, rows);
    return problem ? { problem, timedOut: false } : null;
  } catch (err) {
    return { problem: `check failed: ${String(err?.message ?? err).split('\n')[0]}`, timedOut: err instanceof SnowTimeout };
  }
}

/**
 * Check every entry with a login once, publishing each outcome as it lands so a withdrawal takes effect at once; then
 * check again in full, after each wait in `waitsMs`, the entries whose check timed out. Only a retry that finishes
 * clean restores trust. Returns how many entries end the run untrusted or with a last outcome that could not be published.
 */
export function verifyAll(scope, { rowsFor, hours, publish, log = () => {}, now = () => new Date(), waitsMs = RETRY_WAITS_MS, sleep = sleepSync }) {
  const outcomes = new Map();
  const check = entry => {
    const result = checkOnce(entry, rowsFor(entry));
    log(entry, recordCheck(entry, result?.problem ?? null, { now: now(), hours }), !result);
    outcomes.set(entry, result);
    try {
      publish(entry);
    } catch (err) {
      const problem = `NOT published — ${String(err?.message ?? err).split('\n')[0]}`;
      log(entry, problem, false);
      outcomes.set(entry, { problem, timedOut: result?.timedOut ?? false });
    }
  };
  const entries = (scope.snowflake ?? []).filter(e => e.login);
  entries.forEach(check);
  for (const wait of waitsMs) {
    const pending = entries.filter(e => outcomes.get(e)?.timedOut);
    if (!pending.length) break;
    sleep(wait);
    pending.forEach(check);
  }
  return entries.filter(e => outcomes.get(e)).length;
}

/** Connection names listed more than once, which the guard refuses and the verifier won't publish. */
export function duplicateConnections(scope) {
  const seen = new Set();
  return (scope.snowflake ?? []).map(e => e.connection).filter(c => (seen.has(c) ? true : (seen.add(c), false)));
}

// The guard rejects the whole file over an id of another shape.
const RENDER_ID = /^[a-z]{3}-[a-z0-9]{20}(?:-[a-z])?$/;

/** The ids of every service and database in `environments`. Throws unless Render answered in full for each of them. */
export function renderResources(environments, get) {
  const ids = environments.flatMap(environment => {
    const found = get(`/v1/environments/${environment}`);
    if (found?.id !== environment) throw new Error(`Render gave no environment ${environment}`);
    return [found.serviceIds, found.databasesIds, found.redisIds].flatMap(members => {
      if (Array.isArray(members) && members.every(id => typeof id === 'string' && RENDER_ID.test(id))) return members;
      throw new Error(`Render gave no list of ids for a part of ${environment}`);
    });
  });
  if (!ids.length) throw new Error('nothing is in the named environments');
  return [...new Set(ids)].sort();
}

function renderGet(agent) {
  return url => {
    const out = execFileSync('onecli', ['run', '--agent', agent, '--', 'curl', '-sS', '--max-time', '60', `https://api.render.com${url}`], {
      encoding: 'utf-8', timeout: 90_000, stdio: ['ignore', 'pipe', 'pipe'],
    });
    try {
      return JSON.parse(out.replace(/^onecli: .*\n/gm, ''));
    } catch {
      // The parser's own message quotes the answer.
      throw new Error(`Render gave no JSON for ${url}`);
    }
  };
}

const SELF = fileURLToPath(import.meta.url);
const SKIPPED = 'skipped';

/**
 * Write one entry's login, or the Render part, into the file as it is now, leaving the rest as the file holds it. The re-read,
 * compare and rename run in a child process under flock(1) on a sibling lock file: the kernel releases the lock when
 * the last process holding it exits, killed or not, so there is no stale lock to break. A result is not written back
 * for an entry no longer in the file, when it is older than the one the file holds, or while the file lists a
 * connection twice. Returns whether it was written. `holdMs` keeps the lock between the read and the rename, for tests of
 * two writers.
 */
export function publishEntry(file, entry, { holdMs = 0 } = {}) {
  try {
    return execFileSync('flock', ['-w', '10', '-E', '75', `${file}.lock`, process.execPath, SELF, '--publish-entry', file, '--hold-ms', String(holdMs)], {
      input: JSON.stringify(entry), stdio: ['pipe', 'pipe', 'pipe'], encoding: 'utf-8',
    }) !== SKIPPED;
  } catch (err) {
    if (err?.status === 75) throw new Error(`${file}.lock stayed held for 10 s; this result was not published`);
    const reason = String(err?.stderr ?? '').split('\n').find(l => /^Error: /.test(l));
    throw new Error(reason ? reason.slice(7) : String(err?.message ?? err));
  }
}

function publishLocked(file, entry, holdMs) {
  // An editor doesn't take the lock: when the file has changed since it was read, start over on what it holds now.
  for (let tries = 0; tries < 5; tries += 1) {
    const text = fs.readFileSync(file, 'utf-8');
    const next = withResult(file, JSON.parse(text), entry);
    if (!next) return process.stdout.write(SKIPPED);
    if (holdMs > 0) sleepSync(holdMs);
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
    if (fs.readFileSync(file, 'utf-8') === text) return fs.renameSync(tmp, file);
    fs.rmSync(tmp);
  }
  throw new Error(`${file} kept changing while the result was being written; not published`);
}

/** The file's content with `entry` in it, or null when `entry` has nothing to say to it any more. */
function withResult(file, current, entry) {
  if (duplicateConnections(current).length) throw new Error(`${file} lists a connection twice; not publishing`);
  // Every login's entry names its connection; the Render part has none.
  if (entry.connection === undefined) {
    const { environments, onecliAgent, refreshedAt } = current.render ?? {};
    if (!isDeepStrictEqual([environments, onecliAgent], [entry.environments, entry.onecliAgent])) throw new Error(`${file} names other Render environments now; not publishing`);
    if (refreshedAt > entry.refreshedAt) return null;
    Object.assign(current.render, { resources: entry.resources, refreshedAt: entry.refreshedAt });
  } else {
    const target = (current.snowflake ?? []).find(e => e.connection === entry.connection && e.login);
    if (!target || Date.parse(target.login.lastCheckedAt ?? '') > Date.parse(entry.login.lastCheckedAt ?? '')) return null;
    target.login = structuredClone(entry.login);
  }
  return current;
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

const USAGE = 'Usage: node scripts/verify-dev-logins.mjs [--file <dev-scope.local.json>] [--hours 48]';

function main() {
  const args = process.argv.slice(2);
  if (args[0] === '--publish-entry') {
    publishLocked(args[1], JSON.parse(fs.readFileSync(0, 'utf-8')), Number(args[3] ?? '0'));
    return;
  }
  let options;
  try {
    options = parseArgs({ args, options: { file: { type: 'string' }, hours: { type: 'string', default: '48' }, help: { type: 'boolean', short: 'h' } } }).values;
  } catch (err) {
    console.error(`${err.message}\n${USAGE}`);
    process.exit(2);
  }
  if (options.help) {
    console.log(USAGE);
    return;
  }
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const file = options.file ?? (process.env.BOOTSTRAP_DEV_SCOPE_FILE || path.join(repoRoot, 'dev-scope.local.json'));
  const hours = Number(options.hours);
  if (!Number.isFinite(hours) || hours <= 0 || hours > 72) throw new Error(`--hours must be between 0 and 72, not ${options.hours}`);
  const scope = JSON.parse(fs.readFileSync(file, 'utf-8'));
  const twice = duplicateConnections(scope);
  if (twice.length) {
    console.error(`${file} lists connection ${[...new Set(twice)].join(', ')} more than once; fix the file, nothing was checked`);
    process.exit(1);
  }
  let renderFailed = false;
  if (scope.render?.environments) {
    const { environments, onecliAgent, refreshedAt } = scope.render;
    const startedAt = new Date().toISOString();
    try {
      const resources = renderResources(environments, renderGet(onecliAgent));
      const written = publishEntry(file, { environments, onecliAgent, resources, refreshedAt: startedAt });
      console.log(written ? `render: ${resources.length} dev resources in ${environments.length} environments`
        : 'render: skipped, a run that started later has published its list already');
    } catch (err) {
      renderFailed = true;
      console.error(`render: NOT refreshed — ${String(err?.message ?? err).split('\n')[0]}; the list of ${refreshedAt ?? 'an unknown date'} stands`);
    }
  }
  const failed = verifyAll(scope, {
    rowsFor: entry => sql => snowRows(entry.connection, sql),
    hours,
    publish: entry => publishEntry(file, entry),
    log: (entry, line, ok) => (ok ? console.log : console.error)(`${entry.connection}: ${line}`),
  });
  process.exit(failed || renderFailed ? 1 : 0);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main();
