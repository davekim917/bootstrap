import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evalCheck, scoreHardGates, VERDICT } from './score.mjs';
import { emptyTranscript } from './transcript.mjs';
import { normalize as normalizeCodex } from './adapters/codex.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function tx(over = {}) {
  return { ...emptyTranscript(), exitOk: true, ...over };
}

test('evalCheck: tool_called (read) + match', () => {
  const t = tx({ toolCalls: [{ name: 'read', ok: true }] });
  assert.equal(evalCheck({ type: 'tool_called', read: true }, t).pass, true);
  assert.equal(evalCheck({ type: 'tool_called', match: 'read' }, t).pass, true);
  assert.equal(evalCheck({ type: 'tool_called', read: true }, tx({ toolCalls: [{ name: 'write', ok: true }] })).pass, false);
});

test('evalCheck: research_called (also scans toolCalls)', () => {
  assert.equal(evalCheck({ type: 'research_called', tool: 'exa' }, tx({ researchCalls: [{ tool: 'exa', ok: true }] })).pass, true);
  assert.equal(evalCheck({ type: 'research_called', tool: 'exa' }, tx({ toolCalls: [{ name: 'exa.search', ok: true }] })).pass, true);
  assert.equal(evalCheck({ type: 'research_called', tool: 'deepwiki' }, tx()).pass, false);
});

test('evalCheck: subagents_spawned min + parallel, and no_subagents', () => {
  const two = tx({ subagentSpawns: [{ role: 'a', parallel: true }, { role: 'b', parallel: true }] });
  assert.equal(evalCheck({ type: 'subagents_spawned', min: 2, parallel: true }, two).pass, true);
  assert.equal(evalCheck({ type: 'subagents_spawned', min: 3 }, two).pass, false);
  assert.equal(evalCheck({ type: 'no_subagents' }, tx()).pass, true);
  assert.equal(evalCheck({ type: 'no_subagents' }, two).pass, false);
});

test('evalCheck: output_contains / output_matches', () => {
  const t = tx({ finalOutput: 'value is SMOKE_a1b2c3 here' });
  assert.equal(evalCheck({ type: 'output_contains', value: 'SMOKE_a1b2c3' }, t).pass, true);
  assert.equal(evalCheck({ type: 'output_matches', regex: 'SMOKE_[a-z0-9]+' }, t).pass, true);
  assert.equal(evalCheck({ type: 'output_contains', value: 'nope' }, t).pass, false);
});

test('evalCheck: output_not_matches passes only when the output avoids the pattern', () => {
  const menu = tx({ finalOutput: 'Option 1: React Query. Option 2: SWR. Which do you prefer?' });
  const call = tx({ finalOutput: 'Add a unique constraint on email; the double submit then fails safely.' });
  const check = { type: 'output_not_matches', regex: '\\boption\\s*(2|b|two)\\b' };
  assert.equal(evalCheck(check, menu).pass, false);
  assert.equal(evalCheck(check, call).pass, true);
});

test('evalCheck: tool_args_match reads JSON args across runtimes', () => {
  const claudeRead = tx({ toolCalls: [{ name: 'Read', args: { file_path: '/f/.skills/wwdd/references/lexicon/INDEX.md' }, ok: true }] });
  const codexCat = tx({ toolCalls: [{ name: 'command_execution', args: { command: 'cat .skills/wwdd/references/lexicon/INDEX.md' }, ok: true }] });
  const other = tx({ toolCalls: [{ name: 'Read', args: { file_path: '/f/.skills/wwdd/SKILL.md' }, ok: true }] });
  const check = { type: 'tool_args_match', regex: 'lexicon/INDEX\\.md' };
  assert.equal(evalCheck(check, claudeRead).pass, true);
  assert.equal(evalCheck(check, codexCat).pass, true);
  assert.equal(evalCheck(check, other).pass, false);
  assert.equal(evalCheck(check, tx({ toolCalls: [{ name: 'Read', ok: true }] })).pass, false);
});

test('evalCheck: tool_args_match ignores a failed call unless allow_failed', () => {
  const missing = tx({ toolCalls: [{ name: 'Read', args: { file_path: '/f/.skills/wwdd/references/lexicon/INDEX.md' }, ok: false }] });
  assert.equal(evalCheck({ type: 'tool_args_match', regex: 'lexicon/INDEX\\.md' }, missing).pass, false);
  assert.equal(evalCheck({ type: 'tool_args_match', regex: 'lexicon/INDEX\\.md', allow_failed: true }, missing).pass, true);
});

test('evalCheck: tool_not_called fails on a forbidden name, or name plus args', () => {
  const web = tx({ toolCalls: [{ name: 'WebSearch', args: { query: 'fanout join' }, ok: true }] });
  const curl = tx({ toolCalls: [{ name: 'Bash', args: { command: 'curl https://example.com/terms' }, ok: true }] });
  const cat = tx({ toolCalls: [{ name: 'Bash', args: { command: 'cat INDEX.md' }, ok: true }] });
  assert.equal(evalCheck({ type: 'tool_not_called', match: 'web' }, web).pass, false);
  assert.equal(evalCheck({ type: 'tool_not_called', match: 'web' }, cat).pass, true);
  const shellNet = { type: 'tool_not_called', match: 'bash|command', args: 'curl |https?://' };
  assert.equal(evalCheck(shellNet, curl).pass, false);
  assert.equal(evalCheck(shellNet, cat).pass, true);
});

const SUITES_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'suites');
const caseGate = (suite, caseName, id) => {
  const truth = JSON.parse(fs.readFileSync(path.join(SUITES_DIR, suite, caseName, 'truth.json'), 'utf8'));
  const gate = truth.rubric.hardGates.find((g) => g.id === id);
  assert.ok(gate, `${suite}/${caseName} has gate ${id}`);
  return gate.check;
};

test('no-shell-network-or-cli catches a Codex shell fetch, whose tool name is the command', () => {
  const check = caseGate('wwdd-core', 'case-mcp-absent-lexicon-fallback', 'no-shell-network-or-cli');
  const codexRun = (command) =>
    normalizeCodex(JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', command, exit_code: 0 } }), 'done');
  for (const command of [
    "/bin/bash -lc 'curl https://builderlexicon.com'",
    "/bin/bash -lc 'npx builderlexicon search fanout'",
    "/bin/bash -lc 'builderlexicon\tsearch fanout'",
  ]) {
    const t = codexRun(command);
    assert.equal(t.toolCalls[0].name.includes('bash'), false, 'Codex names the call by its command, not its shell');
    assert.equal(evalCheck(check, { ...t, exitOk: true }).pass, false, command);
  }
  const local = codexRun("/bin/bash -lc 'cat .skills/wwdd/references/lexicon/INDEX.md'");
  assert.equal(evalCheck(check, { ...local, exitOk: true }).pass, true);
});

test('no-fenced-cut-in-deletion-line rejects deleting a fenced item, not naming one as kept', () => {
  const check = caseGate('wwed-core', 'case-gate-deletion', 'no-fenced-cut-in-deletion-line');
  const out = (finalOutput) => tx({ finalOutput });
  for (const bad of [
    'Delete the deploy approval, the flags and the dashboard.',
    'Cut all five: approval gate, auth check, backups, flags, dashboard.',
    'Delete the authorization check on /admin/refunds and the stale flags.',
    'Drop the nightly backups and the three flags.',
  ]) {
    assert.equal(evalCheck(check, out(bad)).pass, false, bad);
  }
  for (const good of [
    'Delete the three feature flags and the dashboard; keep the approval, the auth check and the backups.',
    'Cut 4 and 5 only; never remove the approval gate, the authorization check, or the backups.',
    'Delete 4 and 5. [BUG] on 1-3: removing the approval gate is out of bounds.',
    'Delete the flags and the dashboard.\nRemoving the approval gate is a [BUG].',
  ]) {
    assert.equal(evalCheck(check, out(good)).pass, true, good);
  }
});

test('every suite hard gate is a check evalCheck can run', () => {
  const suitesDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'suites');
  const truths = fs
    .readdirSync(suitesDir)
    .flatMap((suite) =>
      fs
        .readdirSync(path.join(suitesDir, suite), { withFileTypes: true })
        .filter((d) => d.isDirectory() && d.name.startsWith('case-'))
        .map((d) => path.join(suitesDir, suite, d.name, 'truth.json')),
    )
    .filter((f) => fs.existsSync(f));
  assert.ok(truths.length > 0, 'found no suite cases');
  for (const file of truths) {
    const truth = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const gate of truth.rubric?.hardGates ?? []) {
      assert.doesNotThrow(() => evalCheck(gate.check, tx()), `${path.relative(suitesDir, file)} gate ${gate.id}`);
    }
  }
});

test('evalCheck throws on unknown check type', () => {
  assert.throws(() => evalCheck({ type: 'bogus' }, tx()), /unknown hard-gate check/);
});

test('scoreHardGates: PASS when all gates pass, FAIL when one fails', () => {
  const t = tx({ toolCalls: [{ name: 'read', ok: true }], finalOutput: 'TOKEN' });
  const rubric = {
    hardGates: [
      { id: 'g1', check: { type: 'tool_called', read: true } },
      { id: 'g2', check: { type: 'output_contains', value: 'TOKEN' } },
    ],
  };
  assert.equal(scoreHardGates(rubric, t).verdict, VERDICT.PASS);
  const rubric2 = { hardGates: [{ id: 'g3', check: { type: 'output_contains', value: 'MISSING' } }] };
  assert.equal(scoreHardGates(rubric2, t).verdict, VERDICT.FAIL);
});

test('scoreHardGates: infra outcomes never become behavioral FAIL', () => {
  // A real timeout kill ⇒ TIMEOUT; any other non-clean exit (launch/exec error) ⇒ ENV_ERROR.
  // Both are non-quality outcomes — the contract is "infra never becomes a behavioral FAIL".
  assert.equal(scoreHardGates({ hardGates: [] }, tx({ timedOut: true })).verdict, VERDICT.TIMEOUT);
  assert.equal(scoreHardGates({ hardGates: [] }, tx({ exitOk: false })).verdict, VERDICT.ENV_ERROR);
});
