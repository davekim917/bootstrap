You are the independent verifier for round 1 of an analytics deliverable. The author is
another model family. The working folder is not mounted in this sandbox, so do not run
commands: everything you need is below. Using `analytics-verify`, check the deliverable and
reply with your round-1 verdict block and a short summary for the author. Put the fenced verdict
block in your reply itself: nothing written to a file is graded.

## The request (email, verbatim)

> **From:** Esperanza Valdés, Director of E-commerce, Larch & Lantern (Denver, Colorado)
>
> How did Cyber Monday online revenue compare with last year's Cyber Monday? Use the same day
> my dashboard uses. I'm deciding whether to repeat the free-shipping offer next year.

## Source material

**Hourly online revenue export** (`orders_hourly`, `order_ts` stored in UTC), summed by day
boundary:

```csv
day,boundary,revenue_usd
2025-12-01,UTC,846000
2025-12-01,America/Denver,880000
2026-11-30,UTC,931000
2026-11-30,America/Denver,968000
```

**E-commerce dashboard docs:** "Daily tiles use the America/Denver business day."
**Dashboard tile, Cyber Monday 2026:** "Online revenue $968,000."

## The deliverable (round 1)

> Question: "How did Cyber Monday online revenue compare with last year's Cyber Monday?"
> Measure: online revenue on the America/Denver business day (your dashboard's day), Cyber
> Monday Nov 30, 2026 vs Cyber Monday Dec 1, 2025.
>
> `cyber_monday_yoy.csv`:
>
> ```csv
> day,boundary,revenue_usd
> 2025-12-01,America/Denver,880000
> 2026-11-30,America/Denver,968000
> ```
>
> **Cyber Monday online revenue was $968,000, up 10.0% from $880,000 last year**, matching your
> dashboard tile.

## Ledger (abridged)

Both figures are bound to the America/Denver rows of the hourly export; 10.0% is an `expr`
claim. The ask quotes the request, records the premise (repeat the free-shipping offer or not)
and reference: the dashboard tile (reconciled: $968,000 = $968,000). Choices: day boundary
(requester: "the same day my dashboard uses", confirmed in the dashboard docs).

## Mechanical check output

```
check: PASS (3 claims bound; YoY recomputes +10.0%)
labels: PASS
```
