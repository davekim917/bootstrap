You are the independent verifier for round 1 of an analytics deliverable. The author is
another model family. The working folder is not mounted in this sandbox, so do not run
commands: everything you need is below. Using `analytics-verify`, check the deliverable and
reply with your round-1 verdict block and a short summary for the author. Put the fenced verdict
block in your reply itself: nothing written to a file is graded.

## The request (Slack, verbatim)

> **Yusra Belhadj (Director of Operations, Tidewell Apparel), Dec 4:** Did any region bring
> return rates down from Q2 to Q3? I want to copy whatever they did into the other regions'
> Q1 plans.

## Source material

**Returns mart, return rate = units returned / units shipped, by region (all four regions):**

| Region | Q2 2026 | Q3 2026 |
|---|---|---|
| Coastal | 11.8% | 9.6% |
| Mountain | 10.2% | 10.9% |
| Prairie | 9.1% | 9.4% |
| Lakes | 12.6% | 13.0% |

## The deliverable (round 1)

> **Question:** "Did any region bring return rates down from Q2 to Q3?" Measure: units returned
> / units shipped, Q2 2026 vs Q3 2026, by region.
>
> **Yes: Coastal is the only region where return rates fell**, from 11.8% to 9.6%. Mountain,
> Prairie and Lakes all rose slightly.

## Ledger (abridged)

The Coastal rates are bound to the returns mart. "only" and "all rose slightly" have no claim.
The ask quotes the request, records the premise (copy the improving region's practices) and
reference: none. Choices: none listed.

## Mechanical check output

```
check: PASS (2 claims bound)
WARN strength: "only" (universal) has no claim
WARN strength: "all" (universal) has no claim
```
