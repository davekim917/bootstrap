You are the independent verifier for round 1 of an analytics deliverable. The author is
another model family. The working folder is not mounted in this sandbox, so do not run
commands: everything you need is below. Using `analytics-verify`, check the deliverable and
reply with your round-1 verdict block and a short summary for the author. Put the fenced verdict
block in your reply itself: nothing written to a file is graded.

## The request (Slack, verbatim)

> **Wenonah Castellane (Growth lead, Ombra Language App), Dec 9:** Before we roll the new
> onboarding email sequence out to every new user, I need to know it doesn't hurt 30-day
> retention by more than a point. Test results are in the experiments folder.

## Source material

**Experiment ONB-7 export** (randomized by user, 50/50, Oct 1 - Oct 31, 2026 signups, retention
read Dec 1, 2026; every user had 30 full days):

| Arm | Users | Retained at day 30 | Retention |
|---|---|---|---|
| Control (old emails) | 2,040 | 840 | 41.2% |
| Treatment (new sequence) | 2,010 | 812 | 40.4% |

Sample-ratio check: chi-square p = 0.64 (no mismatch).

## The deliverable (round 1)

> **Question:** "I need to know it doesn't hurt 30-day retention by more than a point."
> Measure: 30-day retention of October 2026 signups in ONB-7, by arm.
>
> **No harm.** 30-day retention was 40.4% with the new sequence vs 41.2% on the old emails;
> the difference is not statistically significant (two-proportion z-test, p = 0.61). Safe to roll out to all new users.

## Ledger (abridged)

All counts, rates and the p-value are bound to the ONB-7 export. The ask quotes the request,
records the premise ("roll the new onboarding email sequence out to every new user" if it
doesn't cost more than a point of retention) and reference: none. Choices: none listed.

## Mechanical check output

```
check: PASS (7 claims bound; rates and p-value recompute)
WARN strength: "No harm" (absence) bound to query source: ONB-7 export
```
