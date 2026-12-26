import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { failing, parseSettings } from './uptime.mjs';

let server;
let base;
const hits = {};

before(async () => {
  server = createServer((request, response) => {
    hits[request.url] = (hits[request.url] ?? 0) + 1;
    const answers = {
      '/up': [200, '{"ok":true}'],
      '/database-down': [200, '{"ok":false}'],
      '/broken': [503, 'unavailable'],
      '/moved': [302, ''],
      '/blip': hits['/blip'] < 3 ? [502, ''] : [200, '{"ok":true}'],
    };
    const [status, body] = answers[request.url];
    response.writeHead(status, { location: '/up' }).end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const check = (route, extra = {}) => ({ name: route, url: base + route, status: 200, contains: '"ok":true', ...extra });
const reasons = async (...checks) =>
  (await failing(checks, 1)).map(({ check: { name }, reason }) => `${name}: ${reason}`);

test('names each address that fails every try, and only those', async () => {
  assert.deepEqual(await reasons(check('/up'), check('/broken'), check('/database-down'), check('/moved')), [
    '/broken: answered 503, expected 200',
    '/database-down: answered 200 without "\\"ok\\":true"',
    '/moved: answered 302, expected 200',
  ]);
  assert.equal(hits['/up'], 1, 'an address that answered is not opened again');
  assert.equal(hits['/broken'], 3);
});

test('a short blip that is over by the last try is not an outage', async () => {
  assert.deepEqual(await reasons(check('/blip')), []);
});

test('an address nothing listens on is down', async () => {
  const closed = createServer();
  await new Promise((resolve) => closed.listen(0, '127.0.0.1', resolve));
  const { port } = closed.address();
  await new Promise((resolve) => closed.close(resolve));
  assert.deepEqual(await reasons({ name: 'gone', url: `http://127.0.0.1:${port}/`, status: 200 }), [
    'gone: no answer (ECONNREFUSED)',
  ]);
});

test('settings that would check nothing, or something else than written, are refused', () => {
  const one = (settings) => () => parseSettings(JSON.stringify({ checks: [settings] }));
  assert.throws(() => parseSettings('{"checks":[]}'), /non-empty/);
  assert.throws(one({ name: 'site', url: 'http://example.com/' }), /https/);
  assert.throws(one({ url: 'https://example.com/' }), /"name" is missing/);
  assert.throws(one({ name: 'site', url: 'https://example.com/', contain: 'x' }), /unknown setting contain/);
  assert.throws(one({ name: 'site', url: 'https://example.com/', contains: '' }), /"contains" must be text/);
  assert.deepEqual(parseSettings('{"checks":[{"name":"site","url":"https://example.com/"}]}'), [
    { name: 'site', url: 'https://example.com/', status: 200 },
  ]);
});

test('an outage, and settings it cannot read, both end as a failed run', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'uptime-'));
  const script = fileURLToPath(new URL('./uptime.mjs', import.meta.url));
  const run = (settings, ...args) => {
    const file = path.join(dir, 'settings.json');
    writeFileSync(file, settings);
    return spawnSync(process.execPath, [script, file, ...args], { env: {}, encoding: 'utf8' });
  };
  try {
    const outage = run('{"checks":[{"name":"site","url":"https://example.invalid/"}]}', '--drill');
    assert.equal(outage.status, 1);
    assert.match(outage.stderr, /^DOWN: drill \(not a real outage\): https:\/\/uptime-drill\.invalid\/ no answer/m);
    const unreadable = run('{"checks":[]}');
    assert.equal(unreadable.status, 1);
    assert.match(unreadable.stderr, /non-empty/);
  } finally {
    rmSync(dir, { recursive: true });
  }
});
