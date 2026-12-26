#!/usr/bin/env node
// Is a live product up? Opens public addresses, and exits 1 when one fails every try.
//   node uptime.mjs <settings.json> [--drill]
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const TRIES = 3;
const PAUSE_MS = 30_000;
const TIMEOUT_MS = 20_000;
const KEYS = new Set(['name', 'url', 'status', 'contains']);
const DRILL = { check: { name: 'drill (not a real outage)', url: '(no address opened)' }, reason: 'failed on purpose' };

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    // The parser's own message quotes the text, and a quoted address could hold a login.
    throw new Error('settings are not valid JSON');
  }
}

export function parseSettings(text) {
  const checks = parseJson(text)?.checks;
  if (!Array.isArray(checks) || checks.length === 0) throw new Error('settings need a non-empty "checks" list');
  return checks.map((check, index) => {
    const where = `checks[${index}]`;
    const unknown = Object.keys(check).filter((key) => !KEYS.has(key));
    if (unknown.length) throw new Error(`${where}: unknown setting ${unknown.join(', ')}`);
    if (typeof check.name !== 'string' || !check.name) throw new Error(`${where}: "name" is missing`);
    const url = typeof check.url === 'string' ? URL.parse(check.url) : null;
    if (url?.protocol !== 'https:') throw new Error(`${where}: "url" must be an https address`);
    if (url.username || url.password) throw new Error(`${where}: "url" must not hold a login`);
    const status = check.status === undefined ? 200 : check.status;
    if (!Number.isInteger(status)) throw new Error(`${where}: "status" must be a whole number`);
    if (check.contains !== undefined && (typeof check.contains !== 'string' || !check.contains)) {
      throw new Error(`${where}: "contains" must be text`);
    }
    return { ...check, status };
  });
}

/** Why the address fails, or null when it answers as expected. */
async function problem({ url, status, contains }) {
  try {
    const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (response.status === status && contains) {
      const found = (await response.text()).includes(contains);
      return found ? null : `answered ${status} without ${JSON.stringify(contains)}`;
    }
    await response.body?.cancel();
    return response.status === status ? null : `answered ${response.status}, expected ${status}`;
  } catch (error) {
    return `no answer (${error.cause?.code ?? error.name})`;
  }
}

/** The checks that failed every try, each with its last reason. */
export async function failing(checks, pauseMs = PAUSE_MS) {
  let left = checks.map((check) => ({ check }));
  for (let attempt = 1; attempt <= TRIES && left.length; attempt += 1) {
    if (attempt > 1) await sleep(pauseMs);
    const results = await Promise.all(left.map(async ({ check }) => ({ check, reason: await problem(check) })));
    left = results.filter(({ reason }) => reason);
    for (const { check, reason } of left) console.log(`try ${attempt} of ${TRIES}: ${check.name}: ${reason}`);
  }
  return left;
}

async function main(args) {
  const drill = args.includes('--drill');
  const file = args.find((arg) => arg !== '--drill');
  if (!file) throw new Error('usage: node uptime.mjs <settings.json> [--drill]');
  const checks = parseSettings(await readFile(file, 'utf8'));
  const down = drill ? [DRILL] : await failing(checks);
  if (!down.length) {
    console.log(`UP: ${checks.map(({ name }) => name).join(', ')}`);
    return;
  }
  for (const { check, reason } of down) console.error(`DOWN: ${check.name}: ${check.url} ${reason}`);
  process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2));
