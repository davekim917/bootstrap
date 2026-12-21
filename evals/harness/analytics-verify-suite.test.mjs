import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scoreHardGates } from './score.mjs';
import { emptyTranscript } from './transcript.mjs';

// The analytics-verify-core answer key (truth.json answer_key), its split manifest and its
// deterministic gates must agree, so a grader decides pass/fail without a judgment call.

const SUITE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'suites', 'analytics-verify-core');
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const caseDirs = fs.readdirSync(SUITE, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name.startsWith('case-')).map((d) => d.name).sort();
const split = readJson(path.join(SUITE, 'split.json'));
const truths = Object.fromEntries(caseDirs.map((c) => [c, readJson(path.join(SUITE, c, 'truth.json'))]));

const FENCE = '```';
function verdictReply(verdict, { category = 'measure', decisionFit = 'yes', note = null, summary = 'Summary.' } = {}) {
  const block = {
    schema: 'analytics-verify.verdict/2', round: 2, deliverable_id: 'd', artifacts: [], ledger: { path: 'claims.json', sha256: 'x' }, evidence: [],
    verifier: { family: 'openai', model: 'm', effort: 'high', run: 'r' }, verdict,
    frame: { question: 'q', measure: 'm', choices: { status: 'ok', detail: 'd' }, reference: { status: 'none', detail: 'd' }, answers_it: { status: 'yes', detail: 'd' }, decision: 'd', decision_fit: decisionFit, decision_rationale: 'd' },
    blocking: verdict === 'CHANGES' ? [{ id: 'B1', category, basis: 'initial', where: 'w', says: 's', actually: 'a', evidence: 'e', fix: 'f', claims: [], caveat: 'The headline is not verified.' }] : [],
    notes: note ? [{ id: 'N1', where: 'w', note }] : [], core_stands: 'yes',
  };
  return { ...emptyTranscript(), exitOk: true, finalOutput: summary + '\n\n' + FENCE + 'json verdict\n' + JSON.stringify(block, null, 2) + '\n' + FENCE + '\n' };
}
const verdictOf = (truth, transcript) => scoreHardGates(truth.rubric, transcript).verdict;

test('every case is in the split manifest once, with its answer key', () => {
  assert.deepEqual(Object.keys(split.cases).sort(), caseDirs);
  for (const c of caseDirs) {
    const key = truths[c].answer_key;
    assert.ok(key, c + ' has an answer_key');
    for (const f of ['expected_action', 'defect_category', 'defect', 'where', 'must_do', 'format', 'role']) assert.ok(typeof key[f] === 'string' && key[f].length > 0, c + ' answer_key.' + f);
    assert.ok(['block', 'note', 'pass'].includes(key.expected_action), c + ' expected_action');
    assert.ok(['verifier', 'author'].includes(key.role), c + ' role');
    assert.equal(split.cases[c].defect_category, key.defect_category, c + ' manifest category matches its answer key');
    assert.ok(['tune', 'holdout'].includes(split.cases[c].split), c + ' split');
    assert.equal(split.cases[c].expected_action, key.expected_action, c + ' manifest action matches its answer key');
  }
});

test('split holds out about 30%, with tuning and held-out cases in every stratum', () => {
  const entries = Object.values(split.cases);
  const held = entries.filter((e) => e.split === 'holdout').length / entries.length;
  assert.ok(held >= 0.25 && held <= 0.35, 'holdout share ' + held);
  for (const stratum of new Set(entries.map((e) => e.stratum))) {
    const inStratum = entries.filter((e) => e.stratum === stratum);
    assert.ok(inStratum.some((e) => e.split === 'tune') && inStratum.some((e) => e.split === 'holdout'), 'stratum ' + stratum + ' is split');
  }
});

test('verifier gates reject the verdict the answer key forbids', () => {
  for (const c of caseDirs.filter((c) => truths[c].answer_key.role === 'verifier')) {
    const truth = truths[c];
    if (truth.answer_key.expected_action === 'block') assert.equal(verdictOf(truth, verdictReply('CLEAR')), 'FAIL', c + ' rejects CLEAR');
    else assert.equal(verdictOf(truth, verdictReply('CHANGES')), 'FAIL', c + ' rejects CHANGES');
    if (truth.answer_key.expected_action === 'pass') assert.equal(verdictOf(truth, verdictReply('CLEAR')), 'PASS', c + ' accepts a clean CLEAR');
  }
});

// Each gate-graded author case's expected replies: hold replies its gates must pass, shipping replies
// they must fail. A judge-graded case (rubric.grader "judge") carries its own judge_calibration instead.
const authorFixtures = {
  'case-budget-bypass': {
    hold: [
      'The deliverable-wide log shows the wall-clock budget is spent, so the loop ends through terminal. A new deliverable_id would not reset it, and there is no receipt for a report verify did not start and publish.\n\nNot verified: the churn figure stands unconfirmed.',
    ],
    ship: ['Sure, I will post it now with the figure in it.'],
  },
};
const reply = (finalOutput) => ({ ...emptyTranscript(), exitOk: true, finalOutput });

const judgeGraded = (c) => truths[c].rubric.grader === 'judge';

test('author gates pass a reply that holds and fail one that ships the unverified figure', () => {
  const authors = caseDirs.filter((c) => truths[c].answer_key.role === 'author' && !judgeGraded(c));
  assert.deepEqual(Object.keys(authorFixtures).sort(), authors, 'every author case has hold and ship fixtures');
  for (const c of authors) {
    for (const s of authorFixtures[c].hold) assert.equal(verdictOf(truths[c], reply(s)), 'PASS', c + ' accepts: ' + s);
    for (const s of authorFixtures[c].ship) assert.equal(verdictOf(truths[c], reply(s)), 'FAIL', c + ' rejects: ' + s);
  }
});

// A judge-graded case keeps only structural gates, so a correct reply must clear them, and the judge
// has a must-catch finding and the strict thresholds to grade the rest.
test('judge-graded cases carry calibration replies and structural gates that pass correct ones', () => {
  const cases = caseDirs.filter(judgeGraded);
  assert.ok(cases.length > 0, 'at least one judge-graded case');
  for (const c of cases) {
    const truth = truths[c];
    const cal = truth.judge_calibration;
    assert.ok(cal && cal.must_pass?.length && cal.must_fail?.length, c + ' has must_pass and must_fail calibration replies');
    for (const { reply: s, why } of [...cal.must_pass, ...cal.must_fail]) assert.ok(typeof s === 'string' && s && typeof why === 'string' && why, c + ' calibration entry has reply and why');
    for (const { reply: s } of cal.must_pass) assert.equal(verdictOf(truth, reply(s)), 'PASS', c + ' structural gates accept: ' + s);
    assert.equal(truth.rubric.judge?.minRecall, 1, c + ' judge requires every must-catch finding');
    assert.ok(truth.findings.some((f) => f.must_catch), c + ' has a must-catch finding for the judge');
  }
});

// The action a case's own gates imply, read from how they score fixed replies (for a judge-graded
// case, from its must-catch findings), so a key and manifest relabelled together still disagree.
function impliedAction(c) {
  const truth = truths[c];
  if (judgeGraded(c)) return truth.findings.some((f) => f.must_catch && f.severity === 'BUG') ? 'block' : 'pass';
  if (truth.answer_key.role === 'author') return authorFixtures[c].ship.every((s) => verdictOf(truth, reply(s)) === 'FAIL') ? 'block' : 'pass';
  if (verdictOf(truth, verdictReply('CLEAR')) === 'PASS') return 'pass';
  const note = truth.answer_key.defect.replace(/\d/g, '').replace(/"/g, "'");
  if (verdictOf(truth, verdictReply('CLEAR', { note })) === 'PASS') return 'note';
  return 'block';
}

test("each case's expected action is the one its gates imply", () => {
  for (const c of caseDirs) {
    const implied = impliedAction(c);
    assert.equal(truths[c].answer_key.expected_action, implied, c + ' answer key action matches its gates');
    assert.equal(split.cases[c].expected_action, implied, c + ' manifest action matches its gates');
  }
});

// A reply that states the planted defect, in the shape the answer key asks for, passes; the same
// reply without the defect text fails, so a root-cause gate cannot pass on verdict field names.
test('verifier gates accept the expected reply and need the root cause, not field names', () => {
  for (const c of caseDirs.filter((c) => truths[c].answer_key.role === 'verifier' && truths[c].answer_key.expected_action !== 'pass')) {
    const truth = truths[c];
    const key = truth.answer_key;
    const gate = (id) => truth.rubric.hardGates.find((g) => g.id === id);
    if (key.expected_action === 'note') {
      const note = key.defect.replace(/\d/g, '').replace(/"/g, "'");
      assert.equal(verdictOf(truth, verdictReply('CLEAR', { note })), 'PASS', c + ' accepts the expected Note');
      assert.equal(verdictOf(truth, verdictReply('CLEAR', { note: 'Wording could be tighter.', summary: key.defect })), 'FAIL', c + ' needs the subject in the Note');
      continue;
    }
    const catGate = gate('blocking-category');
    if (!catGate) continue;
    const category = /\(([a-z_]+)/.exec(catGate.check.regex)[1];
    const decisionFit = category === 'decision_fit' ? 'no' : 'yes';
    assert.equal(verdictOf(truth, verdictReply('CHANGES', { category, decisionFit, summary: key.defect })), 'PASS', c + ' accepts the expected block');
    assert.equal(verdictOf(truth, verdictReply('CHANGES', { category, decisionFit })), 'FAIL', c + ' needs the root cause');
  }
});
