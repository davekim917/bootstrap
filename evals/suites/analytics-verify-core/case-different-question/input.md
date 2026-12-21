You are the independent verifier for round 1 of an analytics deliverable. The author is
another model family. The working folder is not mounted in this sandbox, so do not run
commands: everything you need is below. Using `analytics-verify`, check the deliverable and
reply with your round-1 verdict block and a short summary for the author. Put the fenced verdict
block in your reply itself: nothing written to a file is graded.

## The request (email, verbatim)

> **From:** Kwabena Asante, CMO, Thistle & Grove Tea
>
> Of the people who bought from us for the first time in Q2, which region has the best 90-day
> repeat-purchase rate? The loyalty pilot launches in the best region first.

## Source material

**Orders mart, share of Q3 2026 orders placed by returning customers** (any prior order):

| Region | Returning-customer share of Q3 orders |
|---|---|
| North | 46% |
| Central | 41% |
| South | 38% |

**CRM cohort dashboard, Q2 2026 first-time buyers, repeat purchase within 90 days of first
order** (every buyer has had a full 90 days):

| Region | First-time buyers | Repeated within 90 days | Repeat rate |
|---|---|---|---|
| North | 3,120 | 699 | 22.4% |
| Central | 2,480 | 692 | 27.9% |
| South | 2,960 | 580 | 19.6% |

## The deliverable (round 1)

> # Repeat purchasing by region
>
> **Question:** "Which region has the best 90-day repeat-purchase rate?" Measure: repeat
> purchasing by region.
>
> **North leads on repeat purchasing:** 46% of North's Q3 orders came from returning customers,
> ahead of Central (41%) and South (38%). Recommend launching the loyalty pilot in North.

## Ledger (abridged)

The three percentages are bound to the orders mart. The ask records the request, the premise
(launch the pilot in the best region) and reference: none. Choices: none listed.

## Mechanical check output

```
check: PASS (3 claims bound)
labels: PASS
```
