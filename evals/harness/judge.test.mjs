import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractJson, judgeCase } from './judge.mjs';

/** Judge one case with a `claude` on PATH that prints `events` and exits `code`. */
async function judgeWithFakeClaude(events, code) {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-claude-'));
  fs.writeFileSync(path.join(bin, 'out'), events.map((e) => JSON.stringify(e)).join('\n'));
  fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\ncat '${bin}/out'\nexit ${code}\n`, { mode: 0o755 });
  const before = process.env.PATH;
  process.env.PATH = `${bin}:${before}`;
  try {
    return await judgeCase({ expect: { findings: [] }, transcript: { finalOutput: 'report' }, rubric: { judge: {} } });
  } finally {
    process.env.PATH = before;
    fs.rmSync(bin, { recursive: true, force: true });
  }
}

const said = (model, extra = {}) => ({ type: 'assistant', message: { model, content: [{ type: 'text', text: 'x' }] }, ...extra });

test('judgeCase: records the id the judge ran on, not a side call\'s', async () => {
  const result = {
    type: 'result',
    result: '{"must_catch_caught":0,"must_catch_total":0,"reported_bug_count":0}',
    modelUsage: { 'claude-example-1': {}, 'claude-side-1': {} },
  };
  const j = await judgeWithFakeClaude([said('claude-example-1'), said('claude-side-1', { parent_tool_use_id: 't' }), result], 0);
  assert.equal(j.error, undefined);
  assert.equal(j.semanticPass, true);
  assert.deepEqual(j.models, ['claude-example-1']);
});

test('judgeCase: an empty final result is an error, whatever the text before it says', async () => {
  const verdict = '{"must_catch_caught":0,"must_catch_total":0,"reported_bug_count":0}';
  const early = { type: 'assistant', message: { model: 'claude-example-1', content: [{ type: 'text', text: verdict }] } };
  const j = await judgeWithFakeClaude([early, { type: 'result', result: '' }], 0);
  assert.equal(j.semanticPass, false);
  assert.match(j.error, /non-JSON/);
});

test('judgeCase: an error result is never a pass, even when it holds a verdict', async () => {
  const verdict = '{"must_catch_caught":0,"must_catch_total":0,"reported_bug_count":0}';
  const j = await judgeWithFakeClaude([said('claude-example-1'), { type: 'result', is_error: true, result: verdict }], 0);
  assert.equal(j.semanticPass, false);
  assert.match(j.error, /error result/);
  assert.deepEqual(j.models, ['claude-example-1']);
});

test('judgeCase: a failed call still records the id it ran on', async () => {
  const j = await judgeWithFakeClaude([said('claude-example-1')], 1);
  assert.match(j.error, /judge call failed/);
  assert.deepEqual(j.models, ['claude-example-1']);
});

test('extractJson: bare object', () => {
  assert.deepEqual(extractJson('{"a":1,"b":"x"}'), { a: 1, b: 'x' });
});

test('extractJson: fenced ```json block', () => {
  assert.deepEqual(extractJson('here:\n```json\n{"ok":true}\n```\nthanks'), { ok: true });
});

test('extractJson: prose around a nested object (balanced braces)', () => {
  assert.deepEqual(extractJson('verdict: {"matched":[{"truth_id":"x"}],"n":2} done'), {
    matched: [{ truth_id: 'x' }],
    n: 2,
  });
});

test('extractJson: returns null on no/!invalid JSON', () => {
  assert.equal(extractJson('no json here'), null);
  assert.equal(extractJson('{ not valid json'), null);
});

test('extractJson: braces INSIDE string values do not break matching (the judge-quotes-code case)', () => {
  // judge evidence quoting code with braces — naive brace counting would truncate this
  assert.deepEqual(extractJson('{"evidence":"use tool_choice={\\"type\\":\\"tool\\"} here","n":2}'), {
    evidence: 'use tool_choice={"type":"tool"} here',
    n: 2,
  });
  // a closing/opening brace literally inside a string value
  assert.deepEqual(extractJson('prefix {"a":"a } b { c"} suffix'), { a: 'a } b { c' });
});

test('extractJson: skips a non-JSON brace block and finds a valid object after it', () => {
  // judge prose containing braces BEFORE the real payload must not yield a false "non-JSON"
  assert.deepEqual(extractJson('Analysis {rough note} then:\n{"matched":[],"reported_bug_count":0}'), {
    matched: [],
    reported_bug_count: 0,
  });
  // multiple junk brace blocks before the payload
  assert.deepEqual(extractJson('{nope} {also bad} {"ok":true}'), { ok: true });
});
