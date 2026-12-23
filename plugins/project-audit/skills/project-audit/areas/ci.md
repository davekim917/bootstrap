# ci: slow, flaky or costly CI

The audit measures, profiles and ranks. Changes ship one per pull request, each kept or reverted on
data. Every PASS below is pass or fail; a failed check stops that change, not the round. Asked about
one kind of change (shards, a runner, test selection), take the baseline it needs, then its check.

The owner decides only: spend above their spend line, changes that can block a merge (a required
check added, removed or moved, test selection's trade), a runner or provider move, closing a CI
vendor or runner pool, and product calls. The spend line is the owner's standing rule when they have
one (an invented example: "under $20/month with no new gate is the agent's call"); with none, any
cost rise goes to the owner. Measurement is yours: choose the window, the sample, the cutoff and
whether a sample is enough, state them in the report, and never put them to the owner as a decision.

# Audit

## 1. Baseline

Take the figures from the CI provider's and the forge's records, for a stated window and sample size.

**The cohort.** Read the required gate's triggers from the workflow files (pull request opened,
reopened, marked ready, pushed), add any event the owner means it to run on that the files miss, and
fix that list for the round. Those events make a head eligible. The cohort is every head that became
eligible in the window by the forge's record: superseded, unmerged and merged alike, whether or not
its gate started. Where the forge no longer holds those events, list the heads from the pull
requests' commits and force-push history, independent of CI runs, so a head whose gate never started
stays in as never green; where that history is missing too, that part of the window is inconclusive.
Take each other head's earliest recorded run as its eligibility time and label the timing
reconstructed: it misses any wait before the first run, so compare it only with timings reconstructed
the same way.

**The cutoff.** Set one before the baseline: a fixed time after a head became eligible, or when a
newer head replaces it, if sooner. Use it for the baseline and every keep signal. Count every
same-head attempt started before it; one still running at it counts as not green. Wait for heads
short of their cutoff, never drop them. Known limit: a pull request reopened at a head that already
went green is not counted again, so a gate that fails to start on that reopen doesn't show.

**The timing rule**, for gate time and every trial: time runs from the trigger (the eligibility
event, or a trial's dispatch) to the first instant the forge's merge rule counts every required
check, commit statuses included, as passed. A failure, a cancellation or a gate that never started
counts as not green against its side, never as a fast run.

- **Gate time:** by that rule, per head. Median and p95.
- **Never-green rate:** heads that never went green, over all heads in the cohort.
- **Attempt time:** from an attempt's first job queuing to green, failure or cancellation. It sizes
  waits for ranking only, never a speed comparison.
- **Pull request cycle:** opened to merged. Median and p95. Count those still open and those closed
  unmerged separately.
- **Attempts per head:** attempts started before the cutoff, failed and cancelled included, over
  heads in the cohort. An attempt is one trigger event's set of gate runs; each job rerun is another.
- **Cost:** billed minutes and spend, where CI is billed. Without the invoice, recorded minutes at
  list price under the provider's billing rules, labelled an estimate; a spend call uses its upper bound.

PASS: every figure comes from those records (a labelled cost estimate excepted). No baseline, no change.

## 2. Size the round

For a round about speed or cost, set three thresholds and state them (an invented example: median
gate time under a tenth of the median pull request cycle, cost under a few dollars a month,
never-green rate under 5%). The cost threshold is its own, not the owner's spend line. When all three
hold, the round is light: list only work shown to do nothing or to repeat other work on the same
triggers (a dead job, a duplicate step, a job that runs twice per head), removing no test coverage,
and stop. Rounds about flaky CI, a runner move or closing a pool are not sized this way.

## 3. Profile, then rank

- Profile the slow job's steps from its run timings before sizing a fix.
- Size a wait by when the gate's last required path then finishes: a cut to one job saves no wait
  while a parallel job runs as long. Size billed minutes separately.
- With a small CI bill, rank by the wait removed, not dollars: the cut per affected attempt times the
  attempts affected, each timed by its attempt time.

PASS: each candidate names the steps it targets, their share of the job's time, the attempts it
affects and its estimated cut.

# Changes

## One change per pull request

The body states the one change, the figure it should move, the expected size, and a revert signal
with its sample size, set in advance. The signal always includes a guardrail on the never-green rate,
so a change can't look faster by pushing slow heads out of p95. An invented example: "revert if, over
the next 30 normal pull requests, p95 gate time is not lower than the baseline, attempts per head
rise, or the never-green rate rises". Measure after merge on normal pull requests only, not the
change's own and not dispatched trials. Set the sample from the smallest regression it must catch;
the head rate says how long that takes. A change merged inside another's window confounds both:
stagger them, or judge them on one signal and, if it fires, revert the later first.

A deletion from a light round gets its own pull request and a lighter signal: one figure it must not
worsen plus the never-green guardrail, on a preset number of normal pull requests that includes a run
of every trigger it affects. No paired trial, no further rounds.

PASS: every figure in the signal is judged on the heads of the predeclared pull requests, by the
baseline's cohort rule, once all are settled. If it fires, open the revert. Too few yet means
pending, not keep. Compare the guardrail with figures captured the same way; against a reconstructed
baseline, judge the window the same way with a ceiling set in advance. A window with a gap in its
records is inconclusive, not a keep.

## Same-head trials

Sharding, runner size and a provider move are tried in pairs: both sides dispatched together at the
same head, each with the baseline's cutoff counted from its dispatch (from the push's recorded time,
the same on both sides, when a push started one). A side not green by then has failed. A trial that
times one job measures that job and can't pass a gate trial. Set beforehand the number of pairs, the
speed threshold and the minimum number of pairs green on both sides; below that minimum the speed
result is inconclusive. The candidate must go green on every pair the control did. Compare speed only
on pairs green on both sides; keep every pair in the tally, failed ones included.

PASS: every declared pair went green or reached its cutoff, and both conditions hold. Fewer pairs
means pending.

## Sharding

Each shard pays setup again: checkout, install, cache restore, build. Compare N shards with more test
workers on one machine before adding one.

PASS: the paired trial passes, the slowest shard (which the gate waits for) is named with its setup
share, and billed minutes per attempt stay within budget.

## Bigger runner

Twice the cores at twice the rate is cost-flat only if it halves the minutes.

PASS: the paired trial passes, and cost per attempt doesn't rise, or the projected spend for the
billing period stays within the owner's standing rule, or the owner accepts the rise.

## Test selection

Running fewer tests per pull request is one of two trades; say which the repository makes.

**Full run before merge:** a full run still has to pass on the merge candidate (a merge queue or an
equivalent required run). Validate the selector by replay: take confirmed regressions (failures a
later commit fixed, not flakes), check the full suite fails at the revision that introduced each,
then run the selected lane itself there and check it fails on the same test with the same failure.
Anything else is a miss. Screening past failures by file name is not a backtest.
PASS: the full pre-merge run is required, and the replay catches every reproduced regression or the
owner accepts each named miss. No reproduced regressions means inconclusive.

**Scheduled full suite:** a small pull request lane and no full run before merge.
PASS: the owner chose this trade, authors run the affected tests before merging, every scheduled run
due in the window finished by a deadline set in advance from its due time (skipped, cancelled, never
started or unfinished fails; not yet due means pending), and every red one was fixed forward the same day.

## Flaky CI

Record every rerun in the window as its sequence: head, each attempt's result, the failing job and
step. Put it in the first class that fits:

1. head changed between attempts: new code;
2. an attempt cancelled or with no recorded result: unknown result;
3. same head, every attempt passed: rerun of a green head;
4. same head, passes and failures: intermittent;
5. same head, every attempt failed: repeated failure, which an intermittent fault can also produce.

A class says what happened, not why. Record the cause separately: named with evidence (the error and
log lines, and whether it reproduces) or unknown. A failing test step doesn't prove a test cause: a
runner, network or setup fault can surface inside one. Fix test causes by the `test-audit` skill's
rules, one subsystem per pull request, and infrastructure causes in the runner or setup. Never add a
retry or a skip in place of that fix.

PASS: every rerun has its sequence, one class and a cause; unknown causes are counted and get no fix;
each fix cites the evidence of its cause.

## Runner or provider move

- Price: confirm which price tier the actual invoice matches, not the list page.
- Spend: cap billable attempts per billing period, retries included, with a cumulative stop the
  provider or the workflow enforces. A concurrency limit bounds attempts at once, not per period.
  Work the worst case from the provider's billing rules, per job class: capped attempts at their
  timeout, each rounded up to the minimum billed increment, plus fixed or minimum fees.

PASS: the paired trial passes, the invoice tier is confirmed, the period cap is shown in
configuration with what happens when it is reached, and both the worst case and the expected cost sit
under the spend line or the owner approved them.

## Closing a CI vendor or runner pool

Search, in order, for anything still using it:

1. its runner labels or config, organization-wide, on every ref that can still run a workflow: all
   branches, dormant ones included, and tags;
2. every trigger that can send work there: push, pull request, schedule, manual and release dispatch,
   and calls from other workflows or repositories;
3. queued, running and re-run jobs that still target it;
4. installed forge apps, and stored tokens or secrets that reference it.

PASS: each search covered everything it should (a repository or scope it couldn't read is a fail),
every hit is migrated and its next run verified on the new pool, and every running job has drained or
is named with what happens to it.

## CI on shared hardware

When self-hosted runners share a machine with production:

- cap all runners together on CPU, memory and IO, leaving production its headroom;
- run jobs that execute branch code as a separate user that holds no secrets and can't read
  production files, credentials or the trusted lane's files;
- keep the pull request lane small (typecheck, lint on changed files, targeted tests). Where the full
  suite then runs decides which test selection trade above applies, with its check;
- throttle local test runs and cap how many run at once. CI is not the author's test run.

Never poll a project's CI from an agent host. A trigger for a check or a round lives in the project's
own infrastructure and fires on events.

# In the report

The baseline, the thresholds and the size, each candidate's estimated cut, and what was not measured.
Recompute each figure once from the raw records; an audit needs no second model for this.

After a change: the measured effect with its window and sample, keep or revert, and the cost change.
Those figures pass the `analytics-verify` skill with a verifier from another model family.
