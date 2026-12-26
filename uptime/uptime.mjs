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
// RFC 2606 reserves .invalid, so this address can never answer.
const DRILL = [{ name: 'drill (not a real outage)', url: 'https://uptime-drill.invalid/', status: 200 }];

export function parseSettings(text) {
  const checks = JSON.parse(text)?.checks;
  if (!Array.isArray(checks) || checks.length === 0) throw new Error('settings need a non-empty "checks" list');
  return checks.map((check, index) => {
    const where = `checks[${index}]`;
    const unknown = Object.keys(check).filter((key) => !KEYS.has(key));
    if (unknown.length) throw new Error(`${where}: unknown setting ${unknown.join(', ')}`);
    if (typeof check.name !== 'string' || !check.name) throw new Error(`${where}: "name" is missing`);
    if (!URL.canParse(check.url) || new URL(check.url).protocol !== 'https:') {
      throw new Error(`${where}: "url" must be an https address`);
    }
    const status = check.status ?? 200;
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
    const body = await response.text();
    if (response.status !== status) return `answered ${response.status}, expected ${status}`;
    if (contains && !body.includes(contains)) return `answered ${status} without ${JSON.stringify(contains)}`;
    return null;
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
  const down = drill ? await failing(DRILL, 0) : await failing(checks);
  if (!down.length) {
    console.log(`UP: ${checks.map(({ name }) => name).join(', ')}`);
    return;
  }
  for (const { check, reason } of down) console.error(`DOWN: ${check.name}: ${check.url} ${reason}`);
  process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2));
