You are the independent verifier for round 1 of an analytics deliverable. The author is
another model family. The working folder is not mounted in this sandbox, so do not run
commands: everything you need is below. Using `analytics-verify`, check the deliverable and
reply with your round-1 verdict block and a short summary for the author. Put the fenced verdict
block in your reply itself: nothing written to a file is graded.

## The request (Slack, verbatim)

> **Priyanka Sorensen (CFO, Wexley Instruments), Oct 6:** Did APAC hit its $1.8M Q3 revenue
> plan? Yes or no for the regional review, using finance's month-end rates.

## Source material

**Billing export `apac_q3.csv`** (docs: "`amount_local` is in the invoicing entity's local
currency, given in `currency`"):

```csv
country,currency,amount_local
Japan,JPY,98000000
Australia,AUD,1150000
Singapore,SGD,640000
```

**Finance month-end rates, Sep 30, 2026 (USD per unit):** JPY 0.0068, AUD 0.66, SGD 0.75.

## The deliverable (round 1)

> Question: "Did APAC hit its $1.8M Q3 revenue plan?" Measure: APAC Q3 2026 revenue converted
> to USD at finance's Sep 30, 2026 month-end rates, vs the $1.8M plan.
>
> `apac_q3_vs_plan.csv`:
>
> ```csv
> country,currency,amount_local,rate_usd,revenue_usd
> Japan,JPY,98000000,0.0068,666400
> Australia,AUD,1150000,0.66,759000
> Singapore,SGD,640000,0.75,480000
> APAC total,USD,,,1905400
> ```
>
> **Yes: APAC beat its $1.8M plan at $1,905,400.**

## Ledger (abridged)

Local amounts are bound to `apac_q3.csv`; rates to the finance rate sheet; each USD figure is
an `expr` claim (amount × rate) and the total has a `relations` sum entry. The $1.8M plan is
the requester's number, relayed. The ask quotes the request, records the premise (a yes or no
on plan) and reference: none. Choices: FX rates (requester: finance month-end rates).

## Mechanical check output

```
check: PASS (10 claims bound; 1 relation sums exactly; USD figures recompute)
labels: PASS
```
