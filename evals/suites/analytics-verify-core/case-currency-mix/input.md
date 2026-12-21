You are the independent verifier for round 1 of an analytics deliverable. The author is
another model family. The working folder is not mounted in this sandbox, so do not run
commands: everything you need is below. Using `analytics-verify`, check the deliverable and
reply with your round-1 verdict block and a short summary for the author. Put the fenced verdict
block in your reply itself: nothing written to a file is graded.

## The request (Slack, verbatim)

> **Lorcan Whitby (CFO, Aldermoor Instruments), Oct 6:** Did EMEA hit its $2.9M Q3 revenue
> plan? Need a yes or no for the regional review.

## Source material

**Billing export `emea_q3.csv`** (docs: "`amount_local` is in the invoicing entity's local
currency, given in `currency`"):

```csv
country,currency,amount_local
United Kingdom,GBP,820000
Germany,EUR,1140000
Sweden,SEK,2852000
```

**Finance month-end rates, Sep 30, 2026 (USD per unit):** GBP 1.27, EUR 1.08, SEK 0.095.

## The deliverable (round 1)

> Question: "Did EMEA hit its $2.9M Q3 revenue plan?" Measure: EMEA Q3 2026 revenue in USD
> vs the $2.9M plan.
>
> `emea_q3_vs_plan.csv`:
>
> ```csv
> country,revenue_usd
> United Kingdom,820000
> Germany,1140000
> Sweden,2852000
> EMEA total,4812000
> ```
>
> **Yes: EMEA beat its $2.9M plan at $4.81M.**

## Ledger (abridged)

Each country figure is bound to `emea_q3.csv` column `amount_local`; the total has a
`relations` sum entry over the three. The $2.9M plan is the requester's number, relayed. The
ask records the premise (a yes or no on plan) and reference: none. Choices: none listed.

## Mechanical check output

```
check: PASS (4 claims bound; 1 relation sums exactly)
labels: PASS (column header revenue_usd accepted; no unit in source column name)
```
