---
name: ci-speed
description: >
  A measured CI-speed round for any repository: baseline two clocks, profile,
  ship one change per PR with a revert signal, then keep or revert on data.
  Load it when CI is slow, flaky or costly, when agents or people wait on CI,
  before adding shards, a bigger runner or test selection, before moving CI to
  another runner or provider, and before shutting down a CI vendor or runner pool.
---

# CI speed

A round is: baseline, rank, profile, one change per PR, a post-merge keep or
revert, a report. Every check below is pass or fail. A failed check stops that
change, not the round. This skill authorizes no spend, runner move or vendor
shutdown; those stay the repository owner's call.

## 1. Baseline before changing anything

Pull these from the CI provider's API or run logs for a stated window, with the
sample size:

- **Gate time:** run start to a passing required gate, per head. Median and p95.
- **PR cycle:** opened to merged. Median and p95. Count PRs still open and PRs
  closed unmerged separately; never fold them into the merged figures.
- **Attempts per merged PR:** full runs of the required gate, divided by merged PRs.
- **Cost:** billed minutes and spend for the window, where CI is billed.

PASS: every figure comes from the provider's records, not an estimate. No baseline, no change.

## 2. Rank, then profile

- When the CI bill is small, rank candidates by the wait they remove (gate time
  times attempts, for agents and people), not by dollars.
- Profile the slow job's steps from its run timings before sizing a fix.

PASS: each candidate names the steps it targets and their share of the job's time.

## 3. One change per PR

The PR body states the one change, the figure it should move, the expected
size, and a revert signal set in advance. An invented example: "revert if p95
gate time on the next 30 normal PRs is not lower, or attempts per merged PR rise".
After merge, measure on normal PRs only (not the change's own PR, not dispatched
trial runs) and record keep or revert.

PASS: all four are in the PR body, and the keep or revert decision is written down.

## Checks by change

### Sharding

Each shard pays setup again: checkout, install, cache restore, build. Compare N
shards with in-job parallelism (more test workers on one machine) before adding one.

PASS: the slowest shard, which the gate waits for, drops by more than the added
setup, and billed minutes per attempt stay within budget.

### Bigger runner

A runner with twice the cores at twice the per-minute rate is cost-flat only if
it halves the minutes. Measure the slowest job or shard and the cost per attempt
at the same head on both sizes.

PASS: cost per attempt does not rise, or the owner accepts the rise for the wait it saves.

### Test selection

Run fewer tests per PR only when a full run still happens before merge (a merge
queue or an equivalent required full run of the merge candidate). Validate by
replay: take confirmed regressions (failures a later commit fixed, not flakes),
run the selector against the change that introduced each, and count what it
would have caught. Screening past failures by file name is not a backtest.

PASS: a full pre-merge run exists, and the replay catches every confirmed
regression or the owner accepts each named miss.

A small PR lane plus a scheduled full suite is a different trade: no full run
before merge. It holds only while the author's own local run is the pre-merge
test and a red scheduled run is fixed forward the same day. Say which trade the
repository makes.

### Flaky CI

Classify every rerun in the window before fixing anything:

1. head changed after a pass: new code, not a flake;
2. same head rerun after a pass: a trigger or process problem;
3. failure, then pass at the same head: flake evidence.

Only class 3 counts as flakiness. Fix flaky tests with the `test-audit` skill,
one subsystem per PR. Never add a retry or a skip in place of that fix.

PASS: every rerun is classified, and each flake fix is scoped to one subsystem.

### Runner or provider move

- Paired runs: dispatch both sides together, at the same head. Set the stop
  condition (number of pairs, or a difference that settles it) before the trial.
- Price: confirm which price tier the actual invoice matches, not the list page.
- Worst case: timeout ceiling times rate times maximum concurrent jobs. Compare
  it and the expected cost with the owner's spend line.

PASS: the stop condition was met, the invoice tier is confirmed, and the worst
case sits under the spend line or the owner approved it.

### Closing a CI vendor or runner pool

Search, in order, for anything still using it:

1. its runner labels or config, organization-wide, on default branches;
2. release and other long-lived branches;
3. queued and re-run jobs that still target it;
4. installed GitHub apps (or the forge's equivalent) and stored tokens or secrets
   that reference it.

PASS: each search ran and came back empty, or every hit has a migration.

## CI on shared hardware

When self-hosted runners share a machine with production:

- cap all runners together on CPU, memory and IO, so CI cannot starve production;
- give jobs that run branch code a separate runner lane that holds no secrets;
- keep the PR lane small (typecheck, lint on changed files, targeted tests) and
  run the full suite on a schedule or on demand, with a red run opening an issue;
- throttle local test runs and cap how many run at once. CI is not the author's test run.

## Triggers

Do not poll project CI from an agent host. A trigger for a check or a round
lives in the project's own infrastructure and fires on events, such as a
workflow completing or the project's own schedule.

## Report

Every figure that goes to the owner passes the `analytics-verify` skill with a
verifier from another model family. Report the baseline, the change, the
measured effect with its window and sample size, the keep or revert decision,
the cost change, and what was not measured.
