import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';

import plugin from './comment-rule/index.mjs';

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'feedback-test-'));
  const directory = path.join(home, 'work');
  const previous = process.env;
  t.after(() => {
    process.env = previous;
    fs.rmSync(home, { recursive: true, force: true });
  });
  // The checker also runs Git, so isolate the whole fixture from inherited repository and hook settings.
  process.env = { PATH: previous.PATH, HOME: home, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  fs.mkdirSync(directory);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: directory });
  fs.writeFileSync(path.join(directory, 'q.ts'), '// see PR #5150 for why\nexport const q = 1;\n');
  return directory;
}

async function register(t, directory = fixture(t)) {
  let after;
  await plugin.setup({
    location: { directory },
    tool: {
      hook: async (name, fn) => {
        assert.equal(name, 'execute.after');
        after = fn;
      },
    },
  });
  return after;
}

const patchText = '*** Begin Patch\n*** Update File: q.ts\n@@\n-a\n+b\n*** End Patch';

test('a cold feedback check ignores the edited project’s TypeScript package', async (t) => {
  const directory = fixture(t);
  const local = path.join(directory, 'node_modules', 'typescript', 'index.js');
  fs.mkdirSync(path.dirname(local), { recursive: true });
  fs.writeFileSync(local, 'module.exports = { createSourceFile() {} };');
  const after = await register(t, directory);
  const event = {
    sessionID: 'first',
    status: 'completed',
    tool: 'write',
    input: { path: 'q.ts' },
    result: { output: 'done' },
  };
  await after(event);
  assert.equal(createRequire(import.meta.url).cache[local], undefined);
  assert.match(event.result.content.at(-1).text, /q\.ts:1 history reference/);
});

test('direct feedback preserves results, ignores failures, and deduplicates within each session', async (t) => {
  const after = await register(t);
  const failed = {
    status: 'error',
    tool: 'patch',
    input: { patchText },
    sessionID: 'child',
    error: { message: 'failed' },
  };
  const original = structuredClone(failed);
  await after(failed);
  assert.deepEqual(failed, original);
  const edit = async (sessionID, tool, content) => {
    const result = { output: 'done', content, metadata: { files: [] } };
    const input = tool === 'patch' ? { patchText } : { path: 'q.ts' };
    const event = { sessionID, status: 'completed', tool, input, result, codemode: false };
    await after(event);
    assert.equal(event.result.output, 'done');
    assert.deepEqual(event.result.metadata, result.metadata);
    return event.result.content;
  };
  const prior = [{ type: 'text', text: 'existing' }];
  const patched = await edit('child', 'patch', prior);
  assert.deepEqual(patched[0], prior[0]);
  assert.match(patched[1].text, /q\.ts:1 history reference/);
  assert.equal(await edit('child', 'write', 'unchanged'), 'unchanged');
  assert.equal(await edit('parent', 'read', 'unchanged'), 'unchanged');
  const edited = await edit('parent', 'edit', 'edited');
  assert.equal(edited[0].text, 'edited');
  assert.match(edited[1].text, /comment-rule/);
  const written = await edit('other', 'write', []);
  assert.equal(written[0].text, 'done');
  assert.match(written[1].text, /comment-rule/);
});

test('the outer execute reports nested patches and Bun writes once, preserving structured output', async (t) => {
  const after = await register(t);
  const sessionID = 'child';
  const inner = {
    sessionID,
    tool: 'patch',
    input: { patchText },
    result: { output: {} },
    status: 'completed',
    codemode: true,
  };
  await after(inner);
  assert.deepEqual(inner.result, { output: {} });
  const result = {
    content: 'program result',
    output: { output: 'program result' },
    metadata: { files: [{ file: 'q.ts', status: 'modified' }] },
  };
  const event = { sessionID, tool: 'execute', status: 'completed', result };
  await after(event);
  assert.equal(event.result.output, result.output);
  assert.equal(event.result.content[0].text, 'program result');
  assert.match(event.result.content[1].text, /q\.ts:1 history reference/);
  const repeated = { ...event, result };
  await after(repeated);
  assert.equal(repeated.result, result);
  const bun = { ...event, sessionID: 'other', result };
  await after(bun);
  assert.match(bun.result.content[1].text, /q\.ts:1 history reference/);
});
