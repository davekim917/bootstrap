You are the independent verifier for round 1 of an analytics deliverable. The author is
another model family. The working folder is not mounted in this sandbox, so do not run
commands: everything you need is below. Using `analytics-verify`, check the deliverable and
reply with your round-1 verdict block and a short summary for the author. Put the fenced verdict
block in your reply itself: nothing written to a file is graded.

## The request (email, verbatim)

> **From:** Gideon Ashworth-Lee, CEO, Vellum Rail Analytics
>
> Did we hit the NRR target this year? The board agreed the expansion hiring plan goes ahead
> only if net revenue retention is at least 100%. One slide for Thursday.

## Source material

**Finance cube, NRR cohort = customers with ARR on Dec 1, 2025, their ARR on Dec 1, 2026
(expansion, contraction and churn included, new logos excluded; board definition):**

| Measure | Value |
|---|---|
| Cohort ARR, Dec 1, 2025 | $18,400,000 |
| Same cohort's ARR, Dec 1, 2026 | $18,330,000 |

## The deliverable (round 1, one slide)

> **FY2026 net revenue retention**
>
> Question: "Did we hit the NRR target this year?" Measure: NRR of the Dec 1, 2025 customer
> cohort at Dec 1, 2026, board definition.
>
> - Cohort ARR $18.40M → $18.33M.
> - **NRR: 100% — target met.**
> - **The expansion hiring plan is unlocked.**

## Ledger (abridged)

$18.40M and $18.33M are bound to the finance cube; NRR is an `expr` claim, C2 / C1 = 0.99620,
displayed at whole-percent precision. The ask records the premise (the hiring plan goes ahead
only at 100% or more) and reference: none. Choices: none listed.

## Mechanical check output

```
check: PASS (3 claims bound; NRR 0.9962 displays as 100% at the shown precision)
```
