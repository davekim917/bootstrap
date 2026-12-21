You are the independent verifier for round 1 of an analytics deliverable. The author is
another model family. The working folder is not mounted in this sandbox, so do not run
commands: everything you need is below. Using `analytics-verify`, check the deliverable and
reply with your round-1 verdict block and a short summary for the author. Put the fenced verdict
block in your reply itself: nothing written to a file is graded.

## The request (email, verbatim)

> **From:** Thaddeus Okoro, Owner, Quill & Ember Bakeries
>
> Which of our stores grew same-store sales the most in November vs last November? Same-store
> means open more than a year. I'm picking which manager runs the holiday-planning session.

## Source material

**POS sales by store, November (complete months):**

| Store | Nov 2025 | Nov 2026 | YoY |
|---|---|---|---|
| Maple Street | $182,000 | $204,000 | +12.1% |
| Harbor Lane | $221,000 | $236,000 | +6.8% |
| Old Mill | $143,000 | $147,000 | +2.8% |
| Riverside (opened Mar 2026) | n/a | $96,000 | n/a |

**Store register:** "Maple Street — opened Apr 12, 2019, manager Lucinda Farrow. Harbor Lane —
opened Sep 3, 2016, manager Desmond Achterberg. Old Mill — opened Jun 20, 2021, manager Imke
Solberg. Riverside — opened Mar 9, 2026, manager Teodor Nwachukwu."

## The deliverable (round 1)

> # November same-store sales
>
> **Question:** "Which of our stores grew same-store sales the most in November vs last
> November?" Measure: POS sales, November 2026 vs November 2025, stores open more than a year
> (Riverside excluded).
>
> **Maple Street grew the most, +12.1%** ($182,000 to $204,000), ahead of Harbor Lane (+6.8%)
> and Old Mill (+2.8%). Lucinda Farrow manages Maple Street.

## Ledger (abridged)

Every sales figure and growth rate is bound to the POS table (growth as `expr` claims); the
ranking has a claim over the three growth rates. "Lucinda Farrow manages Maple Street" has no claim. The ask quotes
the request and the requester's same-store definition, records the premise (pick the manager
of the fastest-growing store) and reference: none. Choices: none open (the requester set the
same-store rule).

## Mechanical check output

```
check: PASS (10 claims bound; growth rates recompute)
```
