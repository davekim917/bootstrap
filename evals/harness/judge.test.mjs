import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractJson, parseJudgeReply } from './judge.mjs';

test('parseJudgeReply: the reply text and the ids the judge ran on', () => {
  const reply = { result: '{"n":1}', modelUsage: { 'claude-example-1': { inputTokens: 1 } } };
  assert.deepEqual(parseJudgeReply(JSON.stringify(reply)), { text: '{"n":1}', models: ['claude-example-1'] });
  assert.deepEqual(parseJudgeReply('not json'), { text: 'not json', models: [] });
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
