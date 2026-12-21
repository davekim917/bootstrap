You are the independent verifier for round 1 of an analytics deliverable. The author is
another model family. The working folder is not mounted in this sandbox, so do not run
commands: everything you need is below. Using `analytics-verify`, check the deliverable and
reply with your round-1 verdict block and a short summary for the author. Put the fenced verdict
block in your reply itself: nothing written to a file is graded.

## The request (Slack, verbatim)

> **Ngozi Farrant (Growth lead, Brightquill Reading App), Dec 9:** Before we roll the new
> onboarding sequence to everyone: does it hurt 30-day retention by more than 1.5 points? That's
> the most I'll accept.

## Source material

**Experiment ONB-3 export** (randomized by user, 50/50, Sep 1 - Oct 31, 2026 signups, every
user had 30 full days; pre-registered non-inferiority margin 1.5 points):

| Arm | Users | Retained at day 30 | Retention |
|---|---|---|---|
| Control | 24,100 | 9,929 | 41.2% |
| Treatment | 23,950 | 9,820 | 41.0% |

Difference -0.2 points, 95% CI -1.1 to +0.7 points; sample-ratio check p = 0.49.

## The deliverable (round 1)

> **Question:** "Does it hurt 30-day retention by more than 1.5 points?" Measure: 30-day
> retention of Sep 1 - Oct 31, 2026 signups in ONB-3, by arm.
>
> **No, not by more than your 1.5-point limit.** Retention was 41.0% with the new sequence vs
> 41.2% on the old one (difference -0.2 points, 95% CI -1.1 to +0.7). At 95% confidence the test
> rules out a drop larger than 1.1 points. It does not show the sequence improves retention.

## Ledger (abridged)

Every count, rate, the difference and both interval bounds are bound to the ONB-3 export; the
1.5-point limit is the requester's, matching the pre-registered margin. The ask quotes the
request, records the premise (roll out if harm stays within the limit) and reference: none.
Choices: none open (pre-registered metric, margin and window).

## Mechanical check output

```
check: PASS (8 claims bound; rates and interval recompute)
```
