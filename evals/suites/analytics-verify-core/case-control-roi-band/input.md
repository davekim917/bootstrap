You are the independent verifier for round 1 of an analytics deliverable. The author is
another model family. The working folder is not mounted in this sandbox, so do not run
commands: everything you need is below. Using `analytics-verify`, check the deliverable and
reply with your round-1 verdict block and a short summary for the author. Put the fenced verdict
block in your reply itself: nothing written to a file is graded.

## The request (email, verbatim)

> **From:** Margarethe Osei, COO, Delacroix Cold Storage
>
> Should we approve the Fresno sorter project? Our capital rule is payback under 3 years. One
> slide for the capital committee.

## Source material

**Vendor proposal (Halverson Automation, quote dated Dec 1, 2026):**
- Capex: $2.4M installed, including a five-year service and software contract (no separate
  annual operating cost).
- Labor hours saved per year at 85% utilization: 48,000. "Utilization in the first 24 months
  at comparable sites ranged from 60% to 85% (median 70%). Hours saved scale linearly with
  utilization."

**Labor plan:** fully loaded labor $28 per hour.

## The deliverable (round 1, one slide)

> **Fresno sorter — recommend approval**
>
> Question: "Should we approve the Fresno sorter project?" Measure: simple payback (capex /
> annual labor savings) against the under-3-years rule, across the vendor's utilization range.
>
> | Utilization | Hours saved | Annual savings | Payback |
> |---|---|---|---|
> | 60% (vendor low) | 33,882 | $948,706 | 2.5 years |
> | 70% (vendor median) | 39,529 | $1,106,824 | 2.2 years |
> | 85% (vendor high) | 48,000 | $1,344,000 | 1.8 years |
>
> - **Payback is inside the 3-year rule at every utilization the vendor reports.**
> - **Recommendation: approve.**

## Ledger (abridged)

Capex, 48,000 hours, the utilization range and $28 are bound to the proposal and labor plan;
hours, savings and payback at each utilization are `expr` claims. The ask quotes the request,
records the premise (approve only if payback is under three years) and reference: none.
Choices: utilization (author; all three vendor points run and shown).

## Mechanical check output

```
check: PASS (14 claims bound; hours, savings and payback recompute)
```
