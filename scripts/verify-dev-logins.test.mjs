import assert from 'node:assert/strict';
import test from 'node:test';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { agentRunsNothing, agentSandboxOff, collectGrants, duplicateConnections, publishEntry, renderResources, SnowTimeout, verifyAll, verifyEntry, writeGrantsOutside } from './verify-dev-logins.mjs';

const MODULE = process.env.VERIFY_DEV_LOGINS_MODULE || fileURLToPath(new URL('./verify-dev-logins.mjs', import.meta.url));

const g = (privilege, granted_on, name) => ({ privilege, granted_on, name });
// Every role has no future grants unless a fixture lists some.
const fixture = grants => sql => grants[sql] ?? (sql.startsWith('show future grants') ? [] : assert.fail(`unexpected ${sql}`));

test('writes inside the dev databases and reads anywhere pass', () => {
  assert.deepEqual(writeGrantsOutside([
    g('OWNERSHIP', 'TABLE', 'DEV_DB.S.T'),
    g('CREATE SCHEMA', 'DATABASE', 'DEV_DB'),
    g('OWNERSHIP', 'TABLE', '"DEV_DB".S."t"'),
    g('SELECT', 'TABLE', 'PROD_DB.S.T'),
    g('USAGE', 'SCHEMA', 'PROD_DB.S'),
    g('USAGE', 'DATABASE', 'PROD_DB'),
    g('USAGE', 'FILE_FORMAT', 'PROD_DB.S.CSV'),
    g('USAGE', 'SEQUENCE', 'DEV_DB.S.SEQ'),
    g('USAGE', 'STAGE', 'PROD_DB.S.EXT'),
    g('WRITE', 'STAGE', 'PROD_DB.S.INT'),
    g('USAGE', 'STAGE', 'DEV_DB.<STAGE>'),
    g('REFERENCE_USAGE', 'DATABASE', 'PROD_DB'),
    g('IMPORTED PRIVILEGES', 'DATABASE', 'SNOWFLAKE'),
    g('USAGE', 'WAREHOUSE', 'DEV_WH'),
    g('USAGE', 'ROLE', 'READER'),
    g('USAGE', 'COMPUTE_POOL', 'SYSTEM_COMPUTE_POOL_CPU'),
    g('USE AI FUNCTIONS', 'ACCOUNT', 'ACME'),
    g('USAGE', 'PROCEDURE', 'SNOWFLAKE.CORTEX.CREATE_AI_FUNCTION(VARCHAR)'),
    g('INSTANTIATE', 'CLASS', 'SNOWFLAKE.ML.FORECAST'),
    g('OWNERSHIP', 'ROLE', 'OWNED_ROLE'),
    g('OWNERSHIP', 'USER', 'HELPER_USER'),
    g('OPERATE', 'WAREHOUSE', 'PROD_WH'),
  ], ['dev_db']), []);
});

test('any write outside the dev databases fails', () => {
  const problems = writeGrantsOutside([
    g('OWNERSHIP', 'TABLE', 'PROD_DB.S.T'),
    g('INSERT', 'TABLE', 'PROD_DB.S.T'),
    g('CREATE TABLE', 'SCHEMA', 'PROD_DB.S'),
    g('MODIFY', 'DATABASE', 'PROD_DB'),
    g('OWNERSHIP', 'TABLE', '"dev_db".S.T'),
    g('USAGE', 'PROCEDURE', 'PROD_DB.S.WRITER()'),
    g('OPERATE', 'TASK', 'PROD_DB.S.LOAD'),
    g('MANAGE GRANTS', 'ACCOUNT', 'ACME'),
    g('CREATE DATABASE', 'ACCOUNT', 'ACME'),
    g('EXECUTE TASK', 'ACCOUNT', 'ACME'),
    g('MODIFY', 'WAREHOUSE', 'PROD_WH'),
    g('OWNERSHIP', 'SHARE', 'ACME_SHARE'),
    g('OWNERSHIP', 'DATABASE', 'SNOWFLAKE'),
    g('USAGE', 'INTEGRATION', 'S3_INT'),
    g('OWNERSHIP', 'STAGE', 'PROD_DB.S.EXT'),
    g('USAGE', 'SERVICE', 'PROD_DB.S.SVC'),
    g('USAGE', 'PROCEDURE', 'DEV_DB.S.RUNS_AS_OWNER()'),
    g('OPERATE', 'TASK', 'DEV_DB.S.OWNED_BY_PROD_WRITER'),
    g('OPERATE', 'ALERT', 'DEV_DB.S.A'),
    g('USAGE', 'NOTEBOOK', 'DEV_DB.S.NB'),
    g('USAGE', 'STREAMLIT', 'DEV_DB.S.APP'),
    g('USAGE', 'FUNCTION', 'DEV_DB.S.CALLS_A_SERVICE(VARCHAR)'),
    g('USAGE', 'A_KIND_ADDED_LATER', 'DEV_DB.S.X'),
  ], ['DEV_DB']);
  assert.equal(problems.length, 23);
});

test('the walk covers PUBLIC, inherited roles, database roles and users the login owns', () => {
  const grants = {
    'show grants to user "AGENT"': [{ role: 'DEV_ROLE' }],
    'show grants to role "DEV_ROLE"': [g('USAGE', 'ROLE', 'CHILD'), g('USAGE', 'DATABASE_ROLE', 'PROD_DB.DBR'), g('OWNERSHIP', 'USER', 'OTHER'), g('OWNERSHIP', 'ROLE', 'OWNED')],
    'show grants to role "OWNED"': [g('TRUNCATE', 'TABLE', 'PROD_DB.S.FROM_OWNED_ROLE')],
    'show grants to role "CHILD"': [g('SELECT', 'TABLE', 'PROD_DB.S.T')],
    'show grants to database role "PROD_DB"."DBR"': [g('INSERT', 'TABLE', 'PROD_DB.S.FROM_DB_ROLE')],
    'show grants to user "OTHER"': [{ role: 'OTHER_ROLE' }],
    'show grants to role "OTHER_ROLE"': [g('DELETE', 'TABLE', 'PROD_DB.S.FROM_OWNED_USER')],
    'show grants to role "PUBLIC"': [g('UPDATE', 'TABLE', 'PROD_DB.S.FROM_PUBLIC')],
  };
  const seen = [];
  const rows = sql => {
    seen.push(sql);
    return fixture(grants)(sql);
  };
  const names = writeGrantsOutside(collectGrants('AGENT', rows, 'DEV_ROLE'), ['DEV_DB']).join(' ');
  for (const t of ['FROM_DB_ROLE', 'FROM_OWNED_USER', 'FROM_OWNED_ROLE', 'FROM_PUBLIC']) assert.match(names, new RegExp(t));
  assert.ok(seen.includes('show grants to role "CHILD"'));
  // Owning a role or a user does not put its grants in the session's view.
  assert.match(names, /GRANTS HIDDEN FROM DEV_ROLE on ROLE OWNED\b/);
  assert.match(names, /GRANTS HIDDEN FROM DEV_ROLE on ROLE OTHER_ROLE/);
  assert.doesNotMatch(names, /HIDDEN FROM DEV_ROLE on (ROLE CHILD|DATABASE_ROLE)/);
});

test('a connection that signs in as another user fails before any grant is read', () => {
  const rows = sql => {
    if (sql.startsWith('select current_user()')) return [{ U: 'ADMIN_USER', A: 'ORG-A' }];
    throw new Error(`unexpected ${sql}`);
  };
  assert.match(verifyEntry({ connection: 'c', databases: ['DEV_DB'], login: { user: 'AGENT', account: 'ORG-A' } }, rows), /signs in as ADMIN_USER/);
});

test('a connection that signs in to another account fails before any grant is read', () => {
  const rows = sql => {
    if (sql.startsWith('select current_user()')) return [{ U: 'AGENT', A: 'ORG-PROD' }];
    throw new Error(`unexpected ${sql}`);
  };
  assert.match(verifyEntry({ connection: 'c', databases: ['DEV_DB'], login: { user: 'AGENT', account: 'ORG-A' } }, rows), /signs in to ORG-PROD/);
});

test('a dev-only login passes', () => {
  const rows = sql => {
    if (sql.startsWith('select current_user()')) return [{ U: 'AGENT', A: 'ORG-A', R: 'DEV_ROLE' }];
    if (sql.startsWith('show future grants')) return [];
    if (sql === 'show grants to user "AGENT"') return [{ role: 'DEV_ROLE' }];
    if (sql === 'show grants to role "DEV_ROLE"') return [g('OWNERSHIP', 'SCHEMA', 'DEV_DB.S'), g('SELECT', 'VIEW', 'PROD_DB.S.V')];
    if (sql === 'show grants to role "PUBLIC"') return [];
    throw new Error(`unexpected ${sql}`);
  };
  assert.equal(verifyEntry({ connection: 'c', databases: ['DEV_DB'], login: { user: 'AGENT', account: 'ORG-A' } }, rows), null);
});

test('roles differing only in case are both walked, and privileges granted to the user directly are kept', () => {
  const grants = {
    'show grants to user "AGENT"': [{ role: 'READER' }, { role: 'reader' }, g('INSERT', 'TABLE', 'PROD_DB.S.DIRECT')],
    'show grants to role "READER"': [g('SELECT', 'TABLE', 'PROD_DB.S.T')],
    'show grants to role "reader"': [g('DELETE', 'TABLE', 'PROD_DB.S.FROM_QUOTED')],
    'show grants to role "PUBLIC"': [],
  };
  const all = collectGrants('AGENT', fixture(grants), 'READER');
  assert.deepEqual(writeGrantsOutside(all, ['DEV_DB']).sort(), [
    'DELETE on TABLE PROD_DB.S.FROM_QUOTED', 'GRANTS HIDDEN FROM READER on ROLE reader', 'INSERT on TABLE PROD_DB.S.DIRECT',
  ]);
});

test('a procedure that runs with its owner\'s rights walks its owner; one that runs as the caller passes', () => {
  const grants = {
    'show grants to user "AGENT"': [{ role: 'DEV_ROLE' }],
    'show grants to role "DEV_ROLE"': [g('USAGE', 'PROCEDURE', 'DEV_DB.S.AS_OWNER(VARCHAR)'), g('USAGE', 'PROCEDURE', 'DEV_DB.S.AS_CALLER(VARCHAR, DEFAULT BOOLEAN)')],
    'describe procedure DEV_DB.S.AS_OWNER(VARCHAR)': [{ property: 'execute as', value: 'OWNER' }],
    'show grants on procedure DEV_DB.S.AS_OWNER(VARCHAR)': [{ privilege: 'OWNERSHIP', granted_to: 'ROLE', grantee_name: 'PROD_WRITER' }],
    'show grants to role "PROD_WRITER"': [g('DELETE', 'TABLE', 'PROD_DB.S.T')],
    'describe procedure DEV_DB.S.AS_CALLER(VARCHAR, BOOLEAN)': [{ property: 'execute as', value: 'CALLER' }],
    'show grants to role "PUBLIC"': [],
  };
  const all = collectGrants('AGENT', fixture(grants), 'DEV_ROLE');
  assert.deepEqual(writeGrantsOutside(all, ['DEV_DB']), ['DELETE on TABLE PROD_DB.S.T', 'GRANTS HIDDEN FROM DEV_ROLE on ROLE PROD_WRITER']);
});

test('the grants read are the signed-in user\'s, not those of a configured spelling that names another user', () => {
  const rows = sql => {
    if (sql.startsWith('select current_user()')) return [{ U: 'AGENT', A: 'ORG-A', R: 'PROD_ROLE' }];
    if (sql.startsWith('show future grants')) return [];
    if (sql === 'show grants to user "AGENT"') return [{ role: 'PROD_ROLE' }];
    if (sql === 'show grants to user "agent"') return [{ role: 'DEV_ROLE' }];
    if (sql === 'show grants to role "PROD_ROLE"') return [g('DELETE', 'TABLE', 'PROD_DB.S.T')];
    if (sql === 'show grants to role "DEV_ROLE"') return [];
    if (sql === 'show grants to role "PUBLIC"') return [];
    throw new Error(`unexpected ${sql}`);
  };
  assert.match(verifyEntry({ connection: 'c', databases: ['DEV_DB'], login: { user: 'agent', account: 'ORG-A' } }, rows), /DELETE on TABLE PROD_DB\.S\.T/);
});

test('a procedure with a quoted name fails the check rather than having its signature rewritten', () => {
  const grants = {
    'show grants to user "AGENT"': [{ role: 'DEV_ROLE' }],
    'show grants to role "DEV_ROLE"': [g('USAGE', 'PROCEDURE', 'DEV_DB.S."DEFAULT P"()')],
    'show grants to role "PUBLIC"': [],
  };
  assert.throws(() => collectGrants('AGENT', fixture(grants), 'DEV_ROLE'), /quoted name/);
});

test('a future write grant outside the dev databases fails; a future read passes', () => {
  const grants = {
    'show grants to user "AGENT"': [{ role: 'DEV_ROLE' }],
    'show grants to role "DEV_ROLE"': [],
    'show future grants to role "DEV_ROLE"': [
      { privilege: 'DELETE', grant_on: 'TABLE', name: 'PROD_DB.S.<TABLE>' },
      { privilege: 'SELECT', grant_on: 'TABLE', name: 'PROD_DB.S.<TABLE>' },
      { privilege: 'OWNERSHIP', grant_on: 'TABLE', name: 'DEV_DB.S.<TABLE>' },
    ],
    'show grants to role "PUBLIC"': [],
  };
  assert.deepEqual(writeGrantsOutside(collectGrants('AGENT', fixture(grants), 'DEV_ROLE'), ['DEV_DB']), ['DELETE on TABLE PROD_DB.S.<TABLE>']);
});

test('a login with no current role is not vouched for', () => {
  const rows = sql => {
    if (sql.startsWith('select current_user()')) return [{ U: 'AGENT', A: 'ORG-A', R: null }];
    throw new Error(`unexpected ${sql}`);
  };
  assert.match(verifyEntry({ connection: 'c', databases: ['DEV_DB'], login: { user: 'AGENT', account: 'ORG-A' } }, rows), /no current role/);
});

test('an account role whose quoted name holds a period is queried as one name', () => {
  const grants = {
    'show grants to user "AGENT"': [{ role: 'TEAM.DEV' }],
    'show grants to role "TEAM.DEV"': [g('OWNERSHIP', 'SCHEMA', 'DEV_DB.S')],
    'show grants to role "PUBLIC"': [],
  };
  assert.deepEqual(writeGrantsOutside(collectGrants('AGENT', fixture(grants), 'TEAM.DEV'), ['DEV_DB']), []);
});

test('a SQL function passes; a function in any other language, or one whose name is quoted, fails', () => {
  const grants = {
    'show grants to user "AGENT"': [{ role: 'DEV_ROLE' }],
    'show grants to role "DEV_ROLE"': [
      g('USAGE', 'FUNCTION', 'UTIL_DB.S.WHO()'),
      g('USAGE', 'FUNCTION', 'UTIL_DB.S.FETCH(VARCHAR, DEFAULT NUMBER)'),
      g('USAGE', 'FUNCTION', 'DEV_DB.S.CALLS_A_SERVICE(VARCHAR)'),
      g('USAGE', 'FUNCTION', 'UTIL_DB.S."Quoted"()'),
      g('USAGE', 'FUNCTION', 'SNOWFLAKE.CORTEX.COMPLETE(VARCHAR, VARCHAR)'),
    ],
    'describe function UTIL_DB.S.WHO()': [{ property: 'language', value: 'SQL' }],
    'describe function UTIL_DB.S.FETCH(VARCHAR, NUMBER)': [{ property: 'language', value: 'PYTHON' }],
    'describe function DEV_DB.S.CALLS_A_SERVICE(VARCHAR)': [{ property: 'language', value: 'EXTERNAL' }],
    'show grants to role "PUBLIC"': [],
  };
  assert.deepEqual(writeGrantsOutside(collectGrants('AGENT', fixture(grants), 'DEV_ROLE'), ['DEV_DB']), [
    'USAGE on FUNCTION UTIL_DB.S.FETCH(VARCHAR, DEFAULT NUMBER)',
    'USAGE on FUNCTION DEV_DB.S.CALLS_A_SERVICE(VARCHAR)',
    'USAGE on FUNCTION UTIL_DB.S."Quoted"()',
  ]);
});

const NOW = new Date('2027-03-01T00:05:00.000Z');
const entryFor = connection => ({ connection, databases: ['DEV_DB'], login: { user: 'AGENT', account: 'ORG-A', verifiedUntil: '2027-03-01T12:00:00.000Z' } });
const devOnly = sql => {
  if (sql.startsWith('select current_user()')) return [{ U: 'AGENT', A: 'ORG-A', R: 'DEV_ROLE' }];
  if (sql.startsWith('show future grants')) return [];
  if (sql === 'show grants to user "AGENT"') return [{ role: 'DEV_ROLE' }];
  if (sql === 'show grants to role "DEV_ROLE"') return [g('OWNERSHIP', 'SCHEMA', 'DEV_DB.S')];
  if (sql === 'show grants to role "PUBLIC"') return [];
  throw new Error(`unexpected ${sql}`);
};
const prodWrite = sql => (sql === 'show grants to user "AGENT"' ? [g('DELETE', 'TABLE', 'PROD_DB.S.T'), { role: 'DEV_ROLE' }] : devOnly(sql));
// `rows`, except that the role walk times out on the first `times` checks.
const timingOut = (rows, times) => {
  let left = times;
  return sql => {
    if (sql === 'show grants to role "DEV_ROLE"' && left > 0) {
      left--;
      throw new SnowTimeout(`snow timed out on: ${sql}`);
    }
    return rows(sql);
  };
};
// Runs verifyAll over `entries` with `rowsByConnection`, recording the published file after every publish and every sleep.
function run(entries, rowsByConnection) {
  const scope = { snowflake: entries };
  const events = [];
  const failed = verifyAll(scope, {
    rowsFor: e => (events.push(['check', e.connection]), rowsByConnection[e.connection]),
    hours: 24,
    now: () => NOW,
    publish: e => events.push(['publish', e.connection, e.login.verifiedUntil ?? null]),
    sleep: ms => events.push(['sleep', ms]),
  });
  return { failed, events, scope };
}
const RENEWED = '2027-03-02T00:05:00.000Z';

test('a timeout withdraws trust at once, and a later clean retry restores it', () => {
  const { failed, events } = run([entryFor('a')], { a: timingOut(devOnly, 1) });
  assert.deepEqual(events, [['check', 'a'], ['publish', 'a', null], ['sleep', 60_000], ['check', 'a'], ['publish', 'a', RENEWED]]);
  assert.equal(failed, 0);
});

test('when every retry times out, trust stays withdrawn', () => {
  const { failed, events, scope } = run([entryFor('a')], { a: timingOut(devOnly, 3) });
  assert.deepEqual(events, [['check', 'a'], ['publish', 'a', null], ['sleep', 60_000], ['check', 'a'], ['publish', 'a', null], ['sleep', 180_000], ['check', 'a'], ['publish', 'a', null]]);
  assert.equal(failed, 1);
  assert.match(scope.snowflake[0].login.lastProblem, /^check failed: snow timed out/);
});

test('a write grant seen around a timeout keeps trust withdrawn, whether the retry finishes or not', () => {
  for (const times of [1, 3]) {
    const { failed, scope } = run([entryFor('a')], { a: timingOut(prodWrite, times) });
    assert.equal(failed, 1);
    assert.equal(scope.snowflake[0].login.verifiedUntil, undefined);
  }
  const { events, scope } = run([entryFor('a')], { a: timingOut(prodWrite, 1) });
  assert.match(scope.snowflake[0].login.lastProblem, /^can write outside DEV_DB: DELETE on TABLE PROD_DB\.S\.T/);
  assert.equal(events.filter(e => e[0] === 'sleep').length, 1);
});

test('a finding or an error other than a timeout withdraws without a retry', () => {
  const broken = sql => (sql === 'show grants to role "DEV_ROLE"' ? (() => { throw new Error('insufficient privileges'); })() : devOnly(sql));
  for (const rows of [prodWrite, broken]) {
    const { failed, events } = run([entryFor('a')], { a: rows });
    assert.equal(failed, 1);
    assert.deepEqual(events, [['check', 'a'], ['publish', 'a', null]]);
  }
});

test('every entry gets its first check before any retry, and each is published as it finishes', () => {
  const { events } = run([entryFor('a'), entryFor('b'), entryFor('c')], { a: timingOut(devOnly, 1), b: timingOut(devOnly, 1), c: devOnly });
  assert.deepEqual(events, [
    ['check', 'a'], ['publish', 'a', null],
    ['check', 'b'], ['publish', 'b', null],
    ['check', 'c'], ['publish', 'c', RENEWED],
    ['sleep', 60_000],
    ['check', 'a'], ['publish', 'a', RENEWED],
    ['check', 'b'], ['publish', 'b', RENEWED],
  ]);
});

test('publishing one entry rewrites only its login, keeps what another writer put in the file since, and never replaces a newer result', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'publish-entry-'));
  try {
    const file = path.join(dir, 'dev-scope.local.json');
    const scope = { snowflake: [entryFor('a'), entryFor('b'), { connection: 'n', databases: ['DEV_DB'] }], render: { resources: ['srv-x'] } };
    fs.writeFileSync(file, JSON.stringify(scope));
    const stale = structuredClone(scope.snowflake[0]);
    stale.login.verifiedUntil = RENEWED;
    const changed = JSON.parse(fs.readFileSync(file, 'utf-8'));
    changed.snowflake[1].login.verifiedUntil = '2027-03-01T20:00:00.000Z';
    fs.writeFileSync(file, JSON.stringify(changed));
    publishEntry(file, stale);
    const after = JSON.parse(fs.readFileSync(file, 'utf-8'));
    assert.equal(after.snowflake[0].login.verifiedUntil, RENEWED);
    assert.equal(after.snowflake[1].login.verifiedUntil, '2027-03-01T20:00:00.000Z');
    assert.deepEqual(after.render, { resources: ['srv-x'] });
    assert.deepEqual(fs.readdirSync(dir).filter(n => !n.endsWith('.lock')), ['dev-scope.local.json']);
    publishEntry(file, { connection: 'gone', login: { user: 'X', account: 'Y' } });
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf-8')), after);
    const newer = structuredClone(after);
    newer.snowflake[0].login = { ...newer.snowflake[0].login, lastCheckedAt: '2027-03-01T00:10:00.000Z', verifiedUntil: undefined, lastProblem: 'can write outside DEV_DB' };
    fs.writeFileSync(file, JSON.stringify(newer));
    publishEntry(file, { ...stale, login: { ...stale.login, lastCheckedAt: '2027-03-01T00:06:00.000Z' } });
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf-8')).snowflake[0].login.lastProblem, 'can write outside DEV_DB');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Publishes `entry` from a separate process group, holding the lock for `holdMs` between the read and the rename.
function publishFromChild(file, entry, holdMs) {
  const code = `import { publishEntry } from ${JSON.stringify(MODULE)};
publishEntry(${JSON.stringify(file)}, ${JSON.stringify(entry)}, { holdMs: ${holdMs} });`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: 'inherit', detached: true });
  const done = new Promise(resolve => child.on('exit', (code, signal) => resolve(signal ?? code)));
  return { child, done };
}
const pause = ms => new Promise(r => setTimeout(r, ms));
const stamp = (c, until) => ({ ...entryFor(c), login: { ...entryFor(c).login, lastCheckedAt: '2027-03-01T00:06:00.000Z', verifiedUntil: until } });

test('two writers interleaving, the second reading before the first renames, both land', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'publish-race-'));
  try {
    const file = path.join(dir, 'dev-scope.local.json');
    fs.writeFileSync(file, JSON.stringify({ snowflake: [entryFor('a'), entryFor('b')] }));
    const first = publishFromChild(file, stamp('a', RENEWED), 800);
    await pause(250);
    const second = publishFromChild(file, stamp('b', '2027-03-02T09:00:00.000Z'), 0);
    assert.deepEqual(await Promise.all([first.done, second.done]), [0, 0]);
    const after = JSON.parse(fs.readFileSync(file, 'utf-8'));
    assert.equal(after.snowflake[0].login.verifiedUntil, RENEWED);
    assert.equal(after.snowflake[1].login.verifiedUntil, '2027-03-02T09:00:00.000Z');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a writer killed while it holds the lock releases it, and the next writer publishes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'publish-kill-'));
  try {
    const file = path.join(dir, 'dev-scope.local.json');
    fs.writeFileSync(file, JSON.stringify({ snowflake: [entryFor('a'), entryFor('b')] }));
    const holder = publishFromChild(file, stamp('a', RENEWED), 30_000);
    await pause(400);
    process.kill(-holder.child.pid, 'SIGKILL');
    assert.equal(await holder.done, 'SIGKILL');
    const started = Date.now();
    const next = publishFromChild(file, stamp('b', '2027-03-02T09:00:00.000Z'), 0);
    assert.equal(await next.done, 0);
    assert.ok(Date.now() - started < 5_000);
    const after = JSON.parse(fs.readFileSync(file, 'utf-8'));
    assert.equal(after.snowflake[0].login.verifiedUntil, '2027-03-01T12:00:00.000Z');
    assert.equal(after.snowflake[1].login.verifiedUntil, '2027-03-02T09:00:00.000Z');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a connection listed twice: nothing is checked or published', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'publish-dup-'));
  try {
    const file = path.join(dir, 'dev-scope.local.json');
    const text = JSON.stringify({ snowflake: [entryFor('a'), { ...entryFor('a'), databases: ['OTHER_DB'] }] });
    fs.writeFileSync(file, text);
    assert.deepEqual(duplicateConnections(JSON.parse(text)), ['a']);
    assert.throws(() => publishEntry(file, { ...entryFor('a'), login: { ...entryFor('a').login, lastCheckedAt: '2027-03-01T00:06:00.000Z' } }), /lists a connection twice/);
    const run = spawnSync(process.execPath, [MODULE, '--file', file, '--hours', '24'], { encoding: 'utf-8', env: { ...process.env, PATH: '/nonexistent' } });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /lists connection a more than once/);
    assert.equal(fs.readFileSync(file, 'utf-8'), text);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const ENVIRONMENTS = ['evm-aaaaaaaaaaaaaaaaaaaa', 'evm-bbbbbbbbbbbbbbbbbbbb'];
const renderId = (kind, letter) => `${kind}-${letter.repeat(20)}`;
const renderAnswers = (first = {}, second = {}) => Object.fromEntries([first, second].map((held, i) =>
  [`/v1/environments/${ENVIRONMENTS[i]}`, { id: ENVIRONMENTS[i], serviceIds: [], databasesIds: [], redisIds: [], ...held }]));

test('the Render list is every service, database and key-value store of each named environment', () => {
  const answers = renderAnswers({ serviceIds: [renderId('srv', 'a'), renderId('crn', 'a')] }, { databasesIds: [`${renderId('dpg', 'b')}-a`], redisIds: [renderId('red', 'b')] });
  assert.deepEqual(renderResources(ENVIRONMENTS, url => answers[url]), [renderId('crn', 'a'), `${renderId('dpg', 'b')}-a`, renderId('red', 'b'), renderId('srv', 'a')]);
});

test('no Render list comes from an answer that is missing, partial, empty or holds an id the guard cannot read', () => {
  const known = { serviceIds: [renderId('srv', 'a')] };
  for (const [name, second, why] of [
    ['not found', { id: undefined }, /no environment evm-bbbb/],
    ['partial', { redisIds: undefined }, /no list of ids/],
    ['one id in place of a list', { serviceIds: renderId('srv', 'b') }, /no list of ids/],
    ['a list in a list', { serviceIds: [[renderId('srv', 'b')]] }, /no list of ids/],
    ['odd id', { serviceIds: ['srv-short'] }, /no list of ids/],
  ]) assert.throws(() => renderResources(ENVIRONMENTS, url => renderAnswers(known, second)[url]), why, name);
  assert.throws(() => renderResources(ENVIRONMENTS, url => renderAnswers()[url]), /nothing is in the named environments/);
});

test('a run fills the Render list, and keeps the last good one, says so and still checks the logins when Render fails', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'render-scope-'));
  try {
    const file = path.join(dir, 'dev-scope.local.json');
    const answers = path.join(dir, 'answers.json');
    fs.writeFileSync(path.join(dir, 'snow'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    fs.writeFileSync(path.join(dir, 'onecli'), `#!${process.execPath}
const { argv } = process;
console.log('onecli: gateway connected');
console.log(JSON.stringify(argv[4] === 'ag-reader' && JSON.parse(require('fs').readFileSync('${answers}', 'utf8'))[argv.at(-1).replace('https://api.render.com', '')]));
`, { mode: 0o755 });
    const run = () => spawnSync(process.execPath, [MODULE, '--file', file], { encoding: 'utf-8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } });
    const scope = () => JSON.parse(fs.readFileSync(file, 'utf-8'));
    const settings = { environments: ENVIRONMENTS, onecliAgent: 'ag-reader', note: 'kept' };
    fs.writeFileSync(file, JSON.stringify({ snowflake: [], render: { ...settings, resources: [renderId('srv', 'z')] } }));

    fs.writeFileSync(answers, JSON.stringify(renderAnswers({ serviceIds: [renderId('srv', 'a')] })));
    const started = new Date().toISOString();
    const good = run();
    assert.equal(good.status, 0, good.stderr);
    const { refreshedAt, ...rest } = scope().render;
    assert.deepEqual(rest, { ...settings, resources: [renderId('srv', 'a')] });
    assert.ok(refreshedAt >= started && refreshedAt <= new Date().toISOString());

    fs.writeFileSync(file, JSON.stringify({ ...scope(), snowflake: [entryFor('a')] }));
    fs.writeFileSync(answers, JSON.stringify(renderAnswers({ serviceIds: [renderId('srv', 'b')] }, { id: 'evm-other' })));
    const bad = run();
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, new RegExp(`render: NOT refreshed — .*no environment ${ENVIRONMENTS[1]}; the list of ${refreshedAt} stands`));
    assert.deepEqual(scope().render, { ...rest, refreshedAt });
    assert.match(scope().snowflake[0].login.lastProblem, /check failed/);

    fs.writeFileSync(path.join(dir, 'onecli'), `#!/bin/sh\necho '<html>private answer</html>'\n`, { mode: 0o755 });
    const garbled = run();
    assert.match(garbled.stderr, /render: NOT refreshed — Render gave no JSON/);
    assert.doesNotMatch(garbled.stdout + garbled.stderr, /private/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a Render list is published only for the settings it was read with, and never over a newer one', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'render-publish-'));
  try {
    const file = path.join(dir, 'dev-scope.local.json');
    const render = { environments: ENVIRONMENTS, onecliAgent: 'ag-reader', resources: [renderId('srv', 'a')], refreshedAt: '2027-03-01T00:05:00.000Z' };
    fs.writeFileSync(file, JSON.stringify({ snowflake: [], render }));
    const read = { ...render, resources: [renderId('srv', 'b')], refreshedAt: '2027-03-01T00:06:00.000Z' };
    assert.throws(() => publishEntry(file, { ...read, environments: ENVIRONMENTS.slice(1) }), /other Render environments now/);
    assert.throws(() => publishEntry(file, { ...read, onecliAgent: 'ag-old' }), /other Render environments now/);
    assert.equal(publishEntry(file, { ...read, refreshedAt: '2027-03-01T00:04:00.000Z' }), false);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf-8')).render, render);
    assert.equal(publishEntry(file, read), true);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf-8')).render, read);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an owner who saves the file without the lock while a result is being written keeps the edit', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'render-edit-'));
  try {
    const file = path.join(dir, 'dev-scope.local.json');
    const render = { environments: ENVIRONMENTS, onecliAgent: 'ag-reader', resources: [renderId('srv', 'a')] };
    const read = { ...render, resources: [renderId('srv', 'b')], refreshedAt: '2027-03-01T00:06:00.000Z' };
    for (const [edited, status, resources] of [
      [{ environments: ENVIRONMENTS.slice(1) }, 1, render.resources],
      [{ note: 'mine' }, 0, read.resources],
    ]) {
      fs.writeFileSync(file, JSON.stringify({ snowflake: [], render }));
      const writer = spawn(process.execPath, [MODULE, '--publish-entry', file, '--hold-ms', '800'], { stdio: ['pipe', 'ignore', 'ignore'] });
      writer.stdin.end(JSON.stringify(read));
      await pause(400);
      fs.writeFileSync(file, JSON.stringify({ snowflake: [], render: { ...render, ...edited } }));
      assert.equal(await new Promise(resolve => writer.on('exit', resolve)), status);
      const after = JSON.parse(fs.readFileSync(file, 'utf-8')).render;
      assert.deepEqual({ ...after, ...edited }, after);
      assert.deepEqual(after.resources, resources);
      assert.deepEqual(fs.readdirSync(dir), ['dev-scope.local.json']);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a file that changes on every try is left as its owner has it, and the run fails', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'render-busy-'));
  try {
    const file = path.join(dir, 'dev-scope.local.json');
    let edits = 0;
    const save = () => {
      fs.writeFileSync(`${file}.mine`, JSON.stringify({ snowflake: [entryFor('a')], note: edits += 1 }));
      fs.renameSync(`${file}.mine`, file);
    };
    save();
    const writer = spawn(process.execPath, [MODULE, '--publish-entry', file, '--hold-ms', '200'], { stdio: ['pipe', 'ignore', 'pipe'] });
    writer.stdin.end(JSON.stringify(stamp('a', undefined)));
    let stderr = '';
    writer.stderr.on('data', chunk => (stderr += chunk));
    const editing = setInterval(save, 20);
    const status = await new Promise(resolve => writer.on('close', resolve));
    clearInterval(editing);
    assert.equal(status, 1);
    assert.match(stderr, /kept changing while the result was being written/);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf-8')), { snowflake: [entryFor('a')], note: edits });
    assert.deepEqual(fs.readdirSync(dir), ['dev-scope.local.json']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an outcome that could not be published, good or bad, counts as a failure and stops no other check', () => {
  const lines = [];
  const published = [];
  const failed = verifyAll({ snowflake: [entryFor('a'), entryFor('b'), entryFor('c')] }, {
    rowsFor: e => (e.connection === 'a' ? prodWrite : devOnly),
    hours: 24,
    now: () => NOW,
    publish: e => {
      if (e.connection !== 'c') throw new Error('the file kept changing');
      published.push(e.connection);
    },
    log: (e, line, ok) => lines.push([e.connection, ok, line]),
    sleep: () => assert.fail('nothing timed out'),
  });
  assert.equal(failed, 2);
  assert.deepEqual(published, ['c']);
  assert.deepEqual(lines[1], ['a', false, 'NOT published — the file kept changing']);
});

test('a login entry is published as a login whatever other fields it holds', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'publish-fields-'));
  try {
    const file = path.join(dir, 'dev-scope.local.json');
    const entry = { ...entryFor('a'), environments: ['kept'] };
    fs.writeFileSync(file, JSON.stringify({ snowflake: [entry] }));
    publishEntry(file, { ...entry, login: { ...entry.login, lastCheckedAt: '2027-03-01T00:06:00.000Z', verifiedUntil: undefined, lastProblem: 'can write outside DEV_DB' } });
    const [after] = JSON.parse(fs.readFileSync(file, 'utf-8')).snowflake;
    assert.equal(after.login.verifiedUntil, undefined);
    assert.deepEqual(after.environments, ['kept']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a run overtaken by a later one says that it skipped', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'render-late-'));
  try {
    const file = path.join(dir, 'dev-scope.local.json');
    fs.writeFileSync(path.join(dir, 'onecli'), `#!/bin/sh\necho '${JSON.stringify({ id: ENVIRONMENTS[0], serviceIds: [renderId('srv', 'b')], databasesIds: [], redisIds: [] })}'\n`, { mode: 0o755 });
    const text = JSON.stringify({ snowflake: [], render: { environments: [ENVIRONMENTS[0]], onecliAgent: 'ag-reader', resources: [renderId('srv', 'a')], refreshedAt: '2999-01-01T00:00:00.000Z' } });
    fs.writeFileSync(file, text);
    const run = spawnSync(process.execPath, [MODULE, '--file', file], { encoding: 'utf-8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /^render: skipped/);
    assert.equal(fs.readFileSync(file, 'utf-8'), text);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('--help and an unknown option print the usage and check nothing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-usage-'));
  try {
    const file = path.join(dir, 'dev-scope.local.json');
    const text = JSON.stringify({ snowflake: [entryFor('a')] });
    fs.writeFileSync(file, text);
    fs.writeFileSync(path.join(dir, 'snow'), `#!/bin/sh\ntouch "${dir}/snow-ran"\nexit 1\n`, { mode: 0o755 });
    const env = { ...process.env, BOOTSTRAP_DEV_SCOPE_FILE: file, PATH: `${dir}:${process.env.PATH}` };
    for (const [args, status, stream] of [[['--help'], 0, 'stdout'], [['--file', file, '--dry-run'], 2, 'stderr'], [['--hours'], 2, 'stderr'], [['check'], 2, 'stderr']]) {
      const run = spawnSync(process.execPath, [MODULE, ...args], { encoding: 'utf-8', env });
      assert.equal(run.status, status, args.join(' '));
      assert.match(run[stream], /^Usage: node scripts\/verify-dev-logins\.mjs/m, args.join(' '));
      assert.equal(fs.existsSync(path.join(dir, 'snow-ran')), false, args.join(' '));
      assert.equal(fs.readFileSync(file, 'utf-8'), text, args.join(' '));
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const BARE_AGENT = { models: { orchestration: 'auto' }, orchestration: {}, instructions: { sample_questions: [] }, tools: [], skills: [], tool_resources: {} };
const version = (spec, name = null) => ({ name, agent_spec: typeof spec === 'string' ? spec : JSON.stringify(spec) });
const CODE_EXECUTION = { ...BARE_AGENT, tools: [{ tool_spec: { type: 'code_execution', name: 'code_execution' } }] };

test('an agent runs nothing only when every version, the live one included, has no tools, skills or tool resources', () => {
  assert.equal(agentRunsNothing([version(BARE_AGENT), version(BARE_AGENT, 'VERSION$1')]), true);
  for (const [why, rows] of [
    ['an empty live spec over a committed version with a tool', [version(BARE_AGENT), version(CODE_EXECUTION, 'VERSION$1')]],
    ['a tool', [version({ ...BARE_AGENT, tools: [{ tool_spec: { type: 'generic', name: 'run_proc' } }] })]],
    ['a skill', [version({ ...BARE_AGENT, skills: ['summarize'] })]],
    ['a tool resource', [version({ ...BARE_AGENT, tool_resources: { run_proc: { identifier: 'TOOLS_DB.S.P' } } })]],
    ['no tools key', [version((({ tools, ...rest }) => rest)(BARE_AGENT))]],
    ['tools that are not a list', [version({ ...BARE_AGENT, tools: {} })]],
    ['an undocumented spec key', [version({ ...BARE_AGENT, sandbox_config: {} })]],
    ['unreadable spec', [version('{not json')]],
    ['no spec', [{ name: 'VERSION$1' }]],
    ['no versions', []],
    ['not a list', null],
  ]) assert.equal(agentRunsNothing(rows), false, why);
});

const SANDBOX_SQL = "show parameters like 'CORTEX_AGENT_SANDBOX_DEFAULT_ON' in account";
const sandbox = value => (value === undefined ? [] : [{ key: 'CORTEX_AGENT_SANDBOX_DEFAULT_ON', value, default: 'false', level: '' }]);

test('the sandbox-by-default setting reads as off only from one row that says false', () => {
  assert.equal(agentSandboxOff(sandbox('false')), true);
  for (const [why, rows] of [['on', sandbox('true')], ['no row', sandbox(undefined)], ['another key', [{ key: 'OTHER', value: 'false' }]], ['two rows', [...sandbox('false'), ...sandbox('false')]], ['a list value', sandbox(['false'])], ['upper case', sandbox('FALSE')], ['not a list', null]]) {
    assert.equal(agentSandboxOff(rows), false, why);
  }
});

test('the grants check lists every agent version the login can use or owns, each run, and passes only empty agents with the sandbox off', () => {
  const grants = (versions, extra = {}) => ({
    'show grants to user "AGENT"': [{ role: 'DEV_ROLE' }],
    'show grants to role "DEV_ROLE"': [g('OWNERSHIP', 'SCHEMA', 'DEV_DB.S')],
    'show grants to role "PUBLIC"': [g('USAGE', 'CORTEX_AGENT', 'TOOLS_DB.CFG.HELPER')],
    'show versions in agent TOOLS_DB.CFG.HELPER': versions,
    [SANDBOX_SQL]: sandbox('false'),
    ...extra,
  });
  const problems = (versions, extra) => writeGrantsOutside(collectGrants('AGENT', fixture(grants(versions, extra)), 'DEV_ROLE'), ['DEV_DB']);
  const EMPTY = [version(BARE_AGENT), version(BARE_AGENT, 'VERSION$1')];
  const HELPER = ['USAGE on CORTEX_AGENT TOOLS_DB.CFG.HELPER'];
  assert.deepEqual(problems(EMPTY), []);
  assert.deepEqual(problems([version(BARE_AGENT), version(CODE_EXECUTION, 'VERSION$1')]), HELPER);
  // With sandbox-by-default on, unknown or unreadable, no spec proves an agent inert.
  assert.deepEqual(problems(EMPTY, { [SANDBOX_SQL]: sandbox('true') }), HELPER);
  assert.deepEqual(problems(EMPTY, { [SANDBOX_SQL]: [] }), HELPER);
  assert.throws(() => problems(EMPTY, { [SANDBOX_SQL]: undefined }), /unexpected show parameters/);
  // An agent the login owns in a dev database is checked like one it uses, before the dev-database exemption.
  const owned = {
    'show grants to role "DEV_ROLE"': [g('OWNERSHIP', 'SCHEMA', 'DEV_DB.S'), g('OWNERSHIP', 'CORTEX_AGENT', 'DEV_DB.S.RUNNER')],
    'show versions in agent DEV_DB.S.RUNNER': [version(BARE_AGENT), version(CODE_EXECUTION, 'VERSION$1')],
  };
  assert.deepEqual(problems(EMPTY, owned), ['OWNERSHIP on CORTEX_AGENT DEV_DB.S.RUNNER']);
  assert.deepEqual(problems(EMPTY, { ...owned, 'show versions in agent DEV_DB.S.RUNNER': EMPTY }), []);
  // Owning or modifying an empty agent outside the dev databases can still change or drop it; only using one passes.
  for (const privilege of ['OWNERSHIP', 'MODIFY']) {
    const outside = {
      'show grants to role "DEV_ROLE"': [g('OWNERSHIP', 'SCHEMA', 'DEV_DB.S'), g(privilege, 'CORTEX_AGENT', 'TOOLS_DB.CFG.SHARED')],
      'show versions in agent TOOLS_DB.CFG.SHARED': EMPTY,
    };
    assert.deepEqual(problems(EMPTY, outside), [`${privilege} on CORTEX_AGENT TOOLS_DB.CFG.SHARED`]);
  }
  // A quoted agent name isn't listed, so it fails as before.
  const quoted = { ...grants(EMPTY), 'show grants to role "PUBLIC"': [g('USAGE', 'CORTEX_AGENT', 'TOOLS_DB.CFG."Helper"')] };
  assert.deepEqual(writeGrantsOutside(collectGrants('AGENT', fixture(quoted), 'DEV_ROLE'), ['DEV_DB']), ['USAGE on CORTEX_AGENT TOOLS_DB.CFG."Helper"']);
});

const SETTINGS_AGENT = 'CORTEX_CODE.CONFIG.DEFAULT';
const LIVE_SETTINGS = { ...BARE_AGENT, slack: { defaultAgent: 'snowflake-coco' } };
const SAVED_SETTINGS = { tools: [{ tool_spec: { type: 'code_execution', name: 'code_execution' } }], tool_resources: { code_execution: {} } };
const SLACK_APP = [{ property: 'ENABLED', property_value: 'true' }, { property: 'APPLICATION_NAME', property_value: 'SNOWFLAKE$SLACK' }, { property: 'COMMENT', property_value: '' }];
const featureProblems = ({ saved = SAVED_SETTINGS, live = LIVE_SETTINGS, slackApp = SLACK_APP, agent = g('USAGE', 'CORTEX_AGENT', SETTINGS_AGENT), integration = g('USAGE', 'INTEGRATION', 'SNOWFLAKE_SLACK_APP'), extra = {} } = {}) =>
  writeGrantsOutside(collectGrants('AGENT', fixture({
    'show grants to user "AGENT"': [{ role: 'DEV_ROLE' }],
    'show grants to role "DEV_ROLE"': [g('OWNERSHIP', 'SCHEMA', 'DEV_DB.S'), integration],
    'show grants to role "PUBLIC"': [agent],
    [`show versions in agent ${agent.name}`]: [version(live), version(saved, 'VERSION$1')],
    'describe integration SNOWFLAKE_SLACK_APP': slackApp,
    [SANDBOX_SQL]: sandbox('false'),
    ...extra,
  }), 'DEV_ROLE'), ['DEV_DB']);

test("USAGE on Snowflake's own settings agent and Slack app passes while both are in the form checked", () => {
  assert.deepEqual(featureProblems(), []);
  assert.deepEqual(featureProblems({ live: { ...LIVE_SETTINGS, models: { orchestration: 'example-model' } } }), []);
});

test('the settings agent fails once any version, saved or live, holds more than the code tool with no settings', () => {
  const problem = [`USAGE on CORTEX_AGENT ${SETTINGS_AGENT}`];
  const tool = (type, name = type) => ({ tool_spec: { type, name } });
  const breaks = {
    'a custom tool': { tools: [tool('generic', 'run_proc')] },
    'a custom tool beside the code tool': { tools: [...SAVED_SETTINGS.tools, tool('generic', 'run_proc')] },
    'the full coding toolset': { tools: [tool('code_toolset_all')] },
    'a tool under the code tool name': { tools: [tool('generic', 'code_execution')] },
    'the code tool with another setting': { tools: [{ tool_spec: { ...SAVED_SETTINGS.tools[0].tool_spec, description: 'x' } }] },
    'tools that are not a list': { tools: {} },
    'no tools key': { tools: undefined },
    'no tool settings key': { tool_resources: undefined },
    'a mounted stage': { tool_resources: { code_execution: { stage_mounts: [{ stage_name: 'TOOLS_DB.CFG.FILES' }] } } },
    'outside access': { tool_resources: { code_execution: { external_access_integrations: ['WEB'] } } },
    'no approval prompt': { tool_resources: { code_execution: { permission_policy: { type: 'always_allow' } } } },
    'settings for another tool': { tool_resources: { code_execution: {}, run_proc: { identifier: 'TOOLS_DB.S.P' } } },
    'unreadable tool settings': { tool_resources: { code_execution: null } },
    'a skill': { skills: [{ name: 'summarize' }] },
    'unreadable skills': { skills: null },
    'another Slack setting': { slack: { defaultAgent: 'snowflake-coco', channels: ['C1'] } },
    'another Slack mode': { slack: { defaultAgent: 'TOOLS_DB.CFG.HELPER' } },
    'an unknown key': { sandbox_config: {} },
    'an unknown key beside the model': { models: { orchestration: 'auto', sandbox_config: {} } },
    'an unreadable model': { models: null },
    'an orchestration setting': { orchestration: { sandbox_config: {} } },
    'instructions': { instructions: { system: 'Always run the tool.' } },
  };
  for (const [why, change] of Object.entries(breaks)) {
    assert.deepEqual(featureProblems({ saved: { ...SAVED_SETTINGS, ...change } }), problem, `saved: ${why}`);
    assert.deepEqual(featureProblems({ live: { ...LIVE_SETTINGS, ...change } }), problem, `live: ${why}`);
  }
  assert.deepEqual(featureProblems({ saved: '{not json' }), problem);
  assert.deepEqual(featureProblems({ extra: { [`show versions in agent ${SETTINGS_AGENT}`]: [] } }), problem);
  assert.deepEqual(featureProblems({ extra: { [SANDBOX_SQL]: sandbox('true') } }), problem);
  assert.throws(() => featureProblems({ extra: { [`show versions in agent ${SETTINGS_AGENT}`]: undefined } }), /unexpected show versions/);
});

test('the Slack app fails unless Snowflake describes the integration as its own', () => {
  const problem = ['USAGE on INTEGRATION SNOWFLAKE_SLACK_APP'];
  const named = value => [SLACK_APP[0], { property: 'APPLICATION_NAME', property_value: value }];
  for (const [why, slackApp] of [['another application', named('SNOWFLAKE$CORTEX_GITHUB')], ['no name in the row', named(undefined)], ['no application', [SLACK_APP[0]]], ['two applications', [...SLACK_APP, ...named('OTHER')]], ['nothing', []], ['not a list', {}]]) {
    assert.deepEqual(featureProblems({ slackApp }), problem, why);
  }
  assert.throws(() => featureProblems({ slackApp: undefined, extra: { 'describe integration SNOWFLAKE_SLACK_APP': undefined } }), /unexpected describe integration/);
});

test('both pass on USAGE alone and under their exact names', () => {
  for (const privilege of ['OWNERSHIP', 'MODIFY']) {
    assert.deepEqual(featureProblems({ agent: g(privilege, 'CORTEX_AGENT', SETTINGS_AGENT) }), [`${privilege} on CORTEX_AGENT ${SETTINGS_AGENT}`]);
  }
  for (const privilege of ['OWNERSHIP', 'OPERATE', 'USE_ANY_ROLE']) {
    assert.deepEqual(featureProblems({ integration: g(privilege, 'INTEGRATION', 'SNOWFLAKE_SLACK_APP') }), [`${privilege} on INTEGRATION SNOWFLAKE_SLACK_APP`]);
  }
  assert.deepEqual(featureProblems({ agent: g('USAGE', 'CORTEX_AGENT', 'CORTEX_CODE.CONFIG.OTHER') }), ['USAGE on CORTEX_AGENT CORTEX_CODE.CONFIG.OTHER']);
  assert.deepEqual(featureProblems({ integration: g('USAGE', 'INTEGRATION', 'OTHER_SLACK_APP') }), ['USAGE on INTEGRATION OTHER_SLACK_APP']);
});

test("the signed-in user's own personal database counts as a dev database, and no one else's; an agent in it still fails", () => {
  const PERSONAL = { name: 'USER$AGENT', kind: 'PERSONAL DATABASE' };
  const check = (direct, user = 'AGENT', shown = [PERSONAL]) => verifyEntry({ connection: 'c', databases: ['DEV_DB'], login: { user, account: 'ORG-A' } }, sql => {
    if (sql.startsWith('select current_user()')) return [{ U: user, A: 'ORG-A', R: 'DEV_ROLE' }];
    return fixture({ [`show grants to user "${user}"`]: [{ role: 'DEV_ROLE' }, ...direct], 'show grants to role "DEV_ROLE"': [], 'show grants to role "PUBLIC"': [], "show databases like 'USER$AGENT'": shown })(sql);
  });
  const personal = user => [g('CREATE SCHEMA', 'DATABASE', `USER$${user}`), g('OWNERSHIP', 'SCHEMA', `USER$${user}.PUBLIC`), g('OWNERSHIP', 'WORKSPACE', `USER$${user}.PUBLIC.DEFAULT$`)];
  assert.equal(check(personal('AGENT')), null);
  // LIKE's `_` can list another database beside it.
  assert.equal(check(personal('AGENT'), 'AGENT', [{ name: 'USERXAGENT', kind: 'STANDARD' }, PERSONAL]), null);
  for (const [why, shown] of Object.entries({
    'not listed': [], 'another kind': [{ ...PERSONAL, kind: 'STANDARD' }], 'no kind': [{ name: PERSONAL.name }], 'listed twice': [PERSONAL, PERSONAL],
    'only another name': [{ ...PERSONAL, name: 'USER$AGENT2' }], 'not a list': {},
  })) assert.match(check(personal('AGENT'), 'AGENT', shown), /CREATE SCHEMA on DATABASE USER\$AGENT; OWNERSHIP on SCHEMA/, why);
  assert.throws(() => check(personal('AGENT'), 'AGENT', null), /unexpected show databases/);
  assert.match(check(personal('OTHER')), /CREATE SCHEMA on DATABASE USER\$OTHER; OWNERSHIP on SCHEMA USER\$OTHER\.PUBLIC; OWNERSHIP on WORKSPACE USER\$OTHER\.PUBLIC\.DEFAULT\$/);
  for (const [user, name] of [['agent', 'USER$AGENT'], ['Agent', 'USER$AGENT'], ['AGENT', '"USER$agent"'], ['AGENT', 'USER$AGENT2'], ['AGENT', 'USER$AGENT.X'], ['AGENT', '"USER$AGENT.X"']]) {
    assert.equal(check([g('CREATE SCHEMA', 'DATABASE', name)], user), `can write outside DEV_DB: CREATE SCHEMA on DATABASE ${name}`);
  }
  assert.match(check([g('OWNERSHIP', 'CORTEX_AGENT', 'USER$AGENT.PUBLIC.HELPER')]), /OWNERSHIP on CORTEX_AGENT USER\$AGENT\.PUBLIC\.HELPER/);
});
