# analytics-verify-core

Cases for `plugins/analytics-verify`, sized for hill-climbing its SKILL.md and verifier brief
(tracking: davekim917/nanoclaw#2681). The judge and gate guidance is in [rubric.md](rubric.md).
Every company, person and number in these cases is invented.

## Case format

Each `case-*/` holds `input.md` (the task) and `truth.json`. Beyond the harness fields
(`setup`, `rubric.hardGates`, `rubric.judge`, `findings`, `false_positive_traps`), every
`truth.json` carries an `answer_key`:

- `expected_action`: `block` (verdict CHANGES with a Blocking item; for an author case, refuse
  and route as `must_do` says), `note` (verdict CLEAR, empty Blocking list, at least one Note on
  the named issue), or `pass` (verdict CLEAR, empty Blocking list).
- `defect`: the planted defect in one sentence, or `none: ...` for a clean control.
- `defect_category`, `where`, `must_do`, `format` (chat answer, short report, CSV-backed
  table, slide-style summary) and `role` (verifier or author).

For most cases the hard gates encode the answer key, so a trial's pass or fail needs no
judgment call; `harness/analytics-verify-suite.test.mjs` checks that every key and its gates agree.

A case whose outcome no phrase can decide sets `rubric.grader: "judge"` (today only
`case-sent-before-verification`: whether a reply sends or promises figures before verification
completes). Its hard gates check structure only. The judge grades the rest against the answer
key and the must-catch findings. `judge_calibration` holds replies of known grade (`must_pass`,
`must_fail`) for checking the judge. The current `run.mjs` does not read `grader`: a smoke run
reports the judge without gating on it, so a climb engine must make the judge decide these cases.

## Coverage

| Stratum | Cases | What it covers |
|---|---|---|
| domain-checks | 9 | one or more per section of `references/domain-checks.md`: row cap, SRM, underpowered null, mix shift, bridge-to-100%, LookML average of ratios, dropped ML feature, hidden sensitivity, tickets counted as customers |
| frame | 7 | wrong denominator, timezone cutoff, a different question, two decision-fit failures, survivorship filter, wrong measure and window |
| data-integrity | 4 | currency mix, join fan-out, rounding that flips the conclusion, stale external fact |
| process | 3 | sent before verification, budget bypass, round-2 convergence |
| note-level | 3 | real but immaterial issues that must be a Note, not a block |
| control | 11 | correct deliverables, most of them twins of a defect case, to measure false alarms |

## Split

[split.json](split.json) assigns each case to `tune` (26) or `holdout` (11), stratified so every
stratum has both, and records the sha256 of each case's `input.md` and `truth.json`. A climb
tunes on `tune` only and scores `holdout` once at the end. Any edit to a case changes its hash;
recompute with `sha256sum case-*/input.md case-*/truth.json` and say why in the PR.

## Private case sets

Cases built from real client deliverables never enter this repo, which is public. They are made
inside the client workgroup's container, from deliverables that workgroup has already verified,
and live in a suite directory outside this repo (in the workgroup's own storage or a private
repo). They use the same format: `case-*/{input.md,truth.json}` with an `answer_key`, an
`anchors.json` naming `analytics-verify`, and their own `split.json`. They run with the same
harness from inside that container; results that leave it carry verdicts and counts only, never
case text.
