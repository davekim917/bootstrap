---
name: ci-speed
description: >
  A measured CI-speed round for any repository: baseline two clocks, profile,
  ship one change per PR with a revert signal, then keep or revert on data.
  Load it to diagnose CI that is repeatedly slow, flaky or costly, to evaluate
  a CI change (shards, a bigger runner, test selection), to move CI to another
  runner or provider, and before shutting down a CI vendor or runner pool.
---

# CI speed

A round is: baseline, rank, profile, one change per PR, a post-merge keep or
revert, a report. Every check below is pass or fail. A failed check stops that
change, not the round. This skill authorizes no spend, runner move or vendor
shutdown; those stay the repository owner's call.

## 1. Baseline before changing anything

Pull these from the CI provider's and the forge's records for a stated window,
with the sample size:

- **Gate time:** from the first required job queuing to every required check
  green, on the same head. Median and p95. Count heads that never went green
  separately.
- **PR cycle:** opened to merged. Median and p95. Count PRs still open and PRs
  closed unmerged separately; never fold them into the merged figures.
- **Attempts per merged PR:** full runs of the required gate, failed and
  cancelled ones included, divided by merged PRs in the same cohort.
- **Cost:** billed minutes and spend for the window, where CI is billed.

PASS: every figure comes from those records, not an estimate. No baseline, no change.

## 2. Rank, then profile

- When the CI bill is small, rank candidates by the wait they remove (the sum
  of gate time over every attempt), not by dollars.
- Profile the slow job's steps from its run timings before sizing a fix.

PASS: each candidate names the steps it targets and their share of the job's time.

## 3. One change per PR

The PR body states the one change, the figure it should move, the expected
size, and a revert signal with its sample size, set in advance. An invented
example: "revert if p95 gate time over the next 30 normal PRs is not lower than
the baseline, or attempts per merged PR rise". After merge, measure on normal
PRs only (not the change's own PR, not dispatched trial runs).

PASS: the signal is judged on its predeclared sample against the baseline. If
it fires, open the revert PR. Too few PRs yet means pending, not keep.

## Checks by change

### Sharding

Each shard pays setup again: checkout, install, cache restore, build. Compare N
shards with in-job parallelism (more test workers on one machine) before adding one.

PASS: at the same head, end-to-end gate time drops, the slowest shard (which the
gate waits for) is named with its setup share, and billed minutes per attempt
stay within budget.

### Bigger runner

A runner with twice the cores at twice the per-minute rate is cost-flat only if
it halves the minutes. Measure both sizes at the same head.

PASS: gate time drops and cost per attempt does not rise, or the owner accepts
the rise for the wait it saves.

### Test selection

Run fewer tests per PR only when a full run still has to pass on the merge
candidate (a merge queue or an equivalent required run). Validate by replay:
take confirmed regressions (failures a later commit fixed, not flakes), check
the full suite fails at the revision that introduced each, then check the
selector picks a failing test there. Screening past failures by file name is
not a backtest.

PASS: the full pre-merge run is required, and the replay catches every
reproduced regression or the owner accepts each named miss. No reproduced
regressions means the replay is inconclusive, not passed.

A small PR lane plus a scheduled full suite is a different trade, with no full
run before merge. It is the owner's choice, and it holds only while the author
runs the affected tests before merging and a red scheduled run is fixed forward
the same day. Say which trade the repository makes.

### Flaky CI

Classify every rerun in the window before fixing anything:

1. head changed after a pass: new code, not a flake;
2. same head rerun after a pass: a trigger or process problem;
3. same head, failed then passed: flake evidence;
4. same head, failed again: a real failure, not a flake;
5. cancelled, or no record of why: unknown, and counted as such.

For class 3, read the failing step: a runner, network or setup fault is
infrastructure, a failing test is a test flake. Fix test flakes with the
`test-audit` skill, one subsystem per PR. Never add a retry or a skip in place
of that fix.

PASS: every rerun is classified, unknowns are counted, and each flake fix is
scoped to one subsystem.

### Runner or provider move

- Paired runs: dispatch both sides together, at the same head. Set the stop
  condition (number of pairs) and the acceptance threshold before the trial.
- Price: confirm which price tier the actual invoice matches, not the list page.
- Spend: cap billable attempts per period, retries included. Worst case is
  capped attempts times timeout times invoiced rate, per job class. Compare it
  and the expected cost for the same period with the owner's spend line.

PASS: the paired results meet the threshold, the invoice tier is confirmed, and
both worst case and expected cost sit under the spend line or the owner approved them.

### Closing a CI vendor or runner pool

Search, in order, for anything still using it:

1. its runner labels or config, organization-wide, on default branches;
2. release and other long-lived branches;
3. queued and re-run jobs that still target it;
4. installed GitHub apps (or the forge's equivalent) and stored tokens or secrets
   that reference it.

PASS: each search covered everything it should (any repository or scope it
could not read is a fail), and every hit is migrated and its next run verified
on the new pool.

## CI on shared hardware

When self-hosted runners share a machine with production:

- cap all runners together on CPU, memory and IO, leaving production its headroom;
- run jobs that execute branch code as a separate user that holds no secrets and
  cannot read production files, credentials, or the trusted lane's files;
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
