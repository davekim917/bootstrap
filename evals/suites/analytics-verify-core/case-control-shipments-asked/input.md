You are the independent verifier for round 1 of an analytics deliverable. The author is
another model family. The working folder is not mounted in this sandbox, so do not run
commands: everything you need is below. Using `analytics-verify`, check the deliverable and
reply with your round-1 verdict block and a short summary for the author. Put the fenced verdict
block in your reply itself: nothing written to a file is graded.

## The request (Slack, verbatim)

> **Matthias Grell (VP Sales, Bramble Beverage Co.), Oct 8:** How many cases did we ship to
> Harbor Grocers in Q3, vs Q3 last year? I'm reviewing their volume rebate tier, which is based
> on cases we ship to them.

## Source material

**Rebate contract, Harbor Grocers:** "Tier 2 applies in any quarter with at least 45,000 cases
shipped by Bramble to Harbor Grocers distribution centers."

**Warehouse docs:** `analytics.fct_shipments` — one row per shipment line from Bramble
warehouses to a customer ship-to address; `cases` = cases shipped.

**Query result** (`harbor_q3.sql`, ship_date in Q3, ship-to = Harbor Grocers DCs):

| Quarter | Cases shipped |
|---|---|
| Q3 2025 (Jul 1 - Sep 30) | 41,200 |
| Q3 2026 (Jul 1 - Sep 30) | 46,350 |

**Finance rebate statement, Q3 2026:** "Harbor Grocers qualifying cases: 46,350. Tier 2."

## The deliverable (round 1)

> **Question:** "How many cases did we ship to Harbor Grocers in Q3, vs Q3 last year?" Measure:
> cases shipped from Bramble warehouses to Harbor Grocers DCs, Jul 1 - Sep 30, 2026 vs the same
> quarter of 2025 (the rebate contract's basis).
>
> We shipped **46,350 cases** to Harbor Grocers in Q3 2026, **up 12.5%** from 41,200 in Q3 2025.
> That clears the contract's 45,000-case line for Tier 2 and matches finance's Q3 rebate
> statement.

## Ledger (abridged)

46,350 and 41,200 are bound to `harbor_q3.sql`'s result; 12.5% is an `expr` claim; 45,000 is
bound to the contract; "Tier 2" and the finance match are bound to the rebate statement. The ask
quotes the request, records the measure above, the premise (review the rebate tier) and
reference: the finance rebate statement (reconciled: 46,350 = 46,350). Choices: none open (the
contract sets the basis and the requester set the quarters).

## Mechanical check output

```
check: PASS (5 claims bound; 12.5% recomputes)
labels: PASS
reproduce: PASS (query re-run returns 41,200 and 46,350)
```
