---
name: ci-audit
description: >
  A measured CI audit round for any repository: baseline two clocks, profile,
  ship one change per PR with a revert signal, then keep or revert on data.
  Load it to diagnose CI that is repeatedly slow, flaky or costly, to evaluate
  a CI change (shards, a bigger runner, test selection), to move CI to another
  runner or provider, and before shutting down a CI vendor or runner pool.
---

# CI audit

A round is: baseline, size, profile, rank, one change per PR, a post-merge
keep or revert, a report. Every check below is pass or fail. A failed check stops that
change, not the round.

The owner decides only: spend above their spend line, changes that can block a
merge (a required check added, removed or moved, test selection's trade), a
runner or provider move, closing a CI vendor or runner pool, and product calls.
The spend line is the owner's standing rule when they have one (an invented
example: "under $20/month with no new gate is the agent's call"); a cost rise
within that rule's conditions is the agent's call. With no standing rule, any
cost rise goes to the owner. Measurement is the agent's call: the window, the sample, the
cutoff and whether a sample is enough are chosen, stated in the report, and
never put to the owner as a decision.

## 1. Baseline before changing anything

Pull these from the CI provider's and the forge's records for a stated window,
with the sample size. First read the required gate's triggers from the
repository's workflow files (for example PR opened, reopened, marked ready, or
pushed), adding any event the owner means the gate to run on that the files
miss, and fix that list for the round; those events make a head eligible. Fix
the cohort from the forge's record of them: every head that became eligible in
the window, superseded, unmerged and merged heads alike, whether or not its
gate started. Where the forge no longer holds those events for the window, still
list the heads from the PRs' commits and their force-push history, independent
of CI runs, so a head whose gate never started stays in the cohort as never
green (where that history is unavailable for part of the window, that part is
inconclusive); take each other head's
earliest recorded run as its eligibility time and label the timings
reconstructed: they miss any wait before a first run, so they compare only with
timings reconstructed the same way. Set one cutoff before the baseline, a fixed time after the head
became eligible (or when a newer head replaces it, if sooner), and use it for
the baseline and every keep signal. Count every same-head attempt that started
before the cutoff; one still running at it, or a gate that never started,
counts as not green. Wait for heads short of their cutoff, never drop them.
Known limit: a PR reopened at a head that already went green is not re-counted,
so a gate that fails to start on that reopen does not show in these figures.

One timing rule holds for gate time and every trial: time runs from the trigger
(the eligibility event, or a trial's dispatch) to every required check green,
on the same cohort or set of pairs. Required checks include commit statuses;
green is the first instant the forge's merge rule counts every one as passed. A
failure, cancellation, or a gate that never started counts as not green against
its side, never as a fast run.

- **Gate time:** by that rule, per head. Median and p95.
- **Never-green rate:** heads in the cohort that never went green, divided by
  all heads in the cohort.
- **Attempt time:** each attempt's elapsed time, from its first job queuing to
  green or to its failure or cancellation. It sizes wait for ranking only,
  never a speed comparison.
- **PR cycle:** opened to merged. Median and p95. Count PRs still open and PRs
  closed unmerged separately; never fold them into the merged figures.
- **Attempts per head:** attempts started before the cutoff (an attempt is one
  trigger event's set of gate runs; each job rerun is another), failed and cancelled ones included, divided by heads in
  the cohort.
- **Cost:** billed minutes and spend for the window, where CI is billed. Where
  the invoice cannot be read, recorded minutes at list price under the
  provider's billing rules, labelled an estimate; a spend call uses its upper bound.

PASS: every figure comes from those records, not an estimate (a labelled cost
estimate excepted). No baseline, no change.

## 2. Size the round

A round opened for speed or cost is sized from the baseline before profiling.
Set three thresholds and state them in the report (an invented example: median
gate time under a tenth of median PR cycle, CI cost under a few dollars a month,
and a never-green rate under 5%); the cost threshold is its own, not the owner's
spend line. When all three hold, the round is light: skip profiling and ranking
and make only the obvious deletions, work shown to do nothing or to repeat
other work on the same triggers (a dead job, a duplicate step, a job that runs
twice per head), removing no test coverage. Each goes in its own PR with a
light keep-check in place of section 4's signal: one figure it must not worsen
plus the never-green guardrail, judged by section 1's cohort rule on a number
of normal PRs set in advance that includes at least one run of every trigger
the deletion affects, pending until they settle, reverted if it fires.
Then stop: a light round runs no paired trial and no further rounds. Rounds for
flaky CI, a runner or provider move, or closing a vendor or pool are not sized
this way.

PASS: the report states the thresholds and the figures the size rests on, and a
light round stops after its deletions.

## 3. Profile, then rank

- Profile the slow job's steps from its run timings before sizing a fix.
- Size a wait cut by when the gate's last required path then finishes: a cut
  to one job saves no wait while a parallel job (a duplicate one, say) runs as
  long. Size billed-minute savings separately.
- When the CI bill is small, rank candidates by the wait they remove, not by
  dollars: the estimated cut per attempt it affects, times the attempts it
  affects, each timed by its attempt time.

PASS: each candidate names the steps it targets, their share of the job's time,
the attempts it affects, and its estimated cut.

## 4. One change per PR

The PR body states the one change, the figure it should move, the expected
size, and a revert signal with its sample size, set in advance. The signal
always includes a guardrail on the never-green rate, so a change cannot look
faster by pushing slow heads out of p95. An invented example: "revert if, over
the next 30 normal PRs, p95 gate time is not lower than the baseline, attempts
per head rise, or the never-green rate rises". After merge, measure on
normal PRs only (not the change's own PR, not dispatched trial runs). Set the
sample from the smallest regression it must catch; the head rate says how long
it takes. A change merged inside another's window confounds both: stagger them,
or judge them together on one signal and, if it fires, revert the later first.

PASS: every figure in the signal, guardrail included, is judged on the heads of
the predeclared PRs, by the baseline's cohort rule, once all are settled. If it
fires, open the revert PR. Too few PRs yet means pending, not keep. The
guardrail compares figures captured the same way; when the baseline was
reconstructed, judge the window the same way, with a never-green ceiling set in
advance. A window with a gap in its
records is inconclusive, not a keep.

## Checks by change

A same-head trial (sharding, runner size, a provider move) runs pairs: both
sides dispatched together at the same head, each with the baseline's cutoff
counted from its dispatch (a side started by a push counts from the push's
recorded time, the same on both sides); a side not green by then has failed. A
trial that times one job measures that job and cannot pass a gate trial. Before it, set
the pair count, the speed threshold, and the minimum number of pairs green on
both sides; below that minimum the speed result is inconclusive. The candidate
must go green on every pair the control went green on; compare speed only on
pairs green on both sides, and keep every pair, failed ones included, in the
tally. The trial
passes when every declared pair reached its cutoff or went green and both
conditions hold; fewer pairs means pending.

### Sharding

Each shard pays setup again: checkout, install, cache restore, build. Compare N
shards with in-job parallelism (more test workers on one machine) before adding one.

PASS: the paired trial passes, the slowest shard (which the gate waits for) is
named with its setup share, and billed minutes per attempt stay within budget.

### Bigger runner

A runner with twice the cores at twice the per-minute rate is cost-flat only if
it halves the minutes.

PASS: the paired trial passes; and cost per attempt does not rise, or the
projected spend for the billing period stays within the owner's standing rule,
or the owner accepts the rise for the wait it saves.

### Test selection

Running fewer tests per PR is one of two trades; say which the repository makes.

**Full run before merge:** a full run still has to pass on the merge candidate
(a merge queue or an equivalent required run). Validate the selector by replay:
take confirmed regressions (failures a later commit fixed, not flakes), check
the full suite fails at the revision that introduced each, then run the
selected lane itself there and check it fails on the same test with the same
failure. Any other outcome is a miss. Screening past failures by file name is
not a backtest.

PASS: the full pre-merge run is required, and the replay catches every
reproduced regression or the owner accepts each named miss. No reproduced
regressions means the replay is inconclusive, not passed.

**Scheduled full suite:** a small PR lane and no full run before merge.

PASS: the owner chose this trade, authors run the affected tests before merging,
every scheduled run due in the window finished by a deadline set in advance
from its due time (skipped, cancelled, never started or unfinished by then
fails; before it, or none due yet, means pending), and every red one was fixed
forward the same day.

### Flaky CI

Record every rerun in the window as its sequence: head, each attempt's result,
and the failing job and step. Put it in the first class that fits:

1. head changed between attempts: new code;
2. an attempt cancelled or with no recorded result: unknown result;
3. same head, every attempt passed: rerun of a green head;
4. same head, passes and failures: intermittent;
5. same head, every attempt failed: repeated failure, which an intermittent
   fault can also produce.

A class records what happened, not why. Record the cause separately, before
routing a fix: named with evidence (the error and log lines, and whether it
reproduces), or unknown. A failing test step does not prove a test cause, since
a runner, network or setup fault can surface inside one.
Fix test causes with the `test-audit` skill, one subsystem per PR, and
infrastructure causes in the runner or setup. Never add a retry or a skip in
place of that fix.

PASS: every rerun has its recorded sequence, one class and a cause, unknown
causes are counted and get no fix, each fix cites the evidence of its cause,
and each test fix is scoped to one subsystem.

### Runner or provider move

- Price: confirm which price tier the actual invoice matches, not the list page.
- Spend: cap billable attempts per billing period, retries included, with a
  cumulative stop the provider or the workflow enforces (a spend limit or an
  attempt budget). A concurrency limit bounds attempts at once, not per period.
  Work the worst case from the provider's actual billing rules, per job class:
  capped attempts at their timeout, each rounded up to the minimum billed
  increment, plus fixed or minimum fees for the period. Compare it and the
  expected cost for the same period with the owner's spend line.

PASS: the paired trial passes, the invoice tier is confirmed, the period cap is
shown in configuration with what happens when it is reached, and both worst
case and expected cost sit under the spend line or the owner approved them.

### Closing a CI vendor or runner pool

Search, in order, for anything still using it:

1. its runner labels or config, organization-wide, on every ref that can still
   run a workflow: all branches, dormant ones included, and tags;
2. every trigger that can send work there: push, PR, schedule, manual and
   release dispatch, and calls from other workflows or repositories;
3. queued, running and re-run jobs that still target it;
4. installed GitHub apps (or the forge's equivalent) and stored tokens or secrets
   that reference it.

PASS: each search covered everything it should (any repository or scope it
could not read is a fail), every hit is migrated and its next run verified on
the new pool, and every running job has drained or is named with what happens
to it before shutdown.

## CI on shared hardware

When self-hosted runners share a machine with production:

- cap all runners together on CPU, memory and IO, leaving production its headroom;
- run jobs that execute branch code as a separate user that holds no secrets and
  cannot read production files, credentials, or the trusted lane's files;
- keep the PR lane small (typecheck, lint on changed files, targeted tests);
  a merge queue that requires the full suite to pass on the merge candidate is
  the Full run before merge option, and its check, selector replay included,
  still applies; moving the suite past merge is the Scheduled full suite trade
  and passes only on that trade's check;
- throttle local test runs and cap how many run at once. CI is not the author's test run.

## Triggers

Do not poll project CI from an agent host. A trigger for a check or a round
lives in the project's own infrastructure and fires on events, such as a
workflow completing or the project's own schedule.

## Report

Every figure that goes to the owner passes the `analytics-verify` skill with a
verifier from another model family. Report the baseline, the change, the
measured effect with its window and sample size, the keep or revert decision,
the cost change, and what was not measured. A light round's report is just the
thresholds and the figures its size rests on, and each deletion with its
keep-check sample and outcome.
