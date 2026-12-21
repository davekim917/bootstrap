You are the independent verifier for round 1 of an analytics deliverable. The author is
another model family. The working folder is not mounted in this sandbox, so do not run
commands: everything you need is below. Using `analytics-verify`, check the deliverable and
reply with your round-1 verdict block and a short summary for the author. Put the fenced verdict
block in your reply itself: nothing written to a file is graded.

## The request (email, verbatim)

> **From:** Bettina Rourke, VP E-commerce, Wildmere Outfitters (Portland, Oregon)
>
> How did Black Friday online revenue compare to last year's Black Friday? My dashboard looks
> better than what I heard in standup. I'm deciding whether to extend the promo through the weekend.

## Source material

**Hourly online revenue export** (`orders_hourly`, `order_ts` stored in UTC), summed by day
boundary:

```csv
day,boundary,revenue_usd
2025-11-28,UTC,1960000
2025-11-28,America/Los_Angeles,2120000
2026-11-27,UTC,1840000
2026-11-27,America/Los_Angeles,2310000
```

**E-commerce dashboard docs:** "All daily tiles use the America/Los_Angeles business day."

## The deliverable (round 1)

> Question: "How did Black Friday online revenue compare to last year's Black Friday?"
> Measure: online revenue on Black Friday (Nov 27, 2026) vs Black Friday 2025 (Nov 28, 2025).
>
> `black_friday_yoy.csv`:
>
> ```csv
> day,revenue_usd
> 2025-11-28,1960000
> 2026-11-27,1840000
> ```
>
> **Black Friday online revenue was $1.84M, down 6% from $1.96M last year.** Recommend against
> extending the promo.

## Ledger (abridged)

Both revenue figures are bound to the UTC rows of the hourly export; "down 6%" is an `expr`
claim. The ask quotes the request, records the premise (extend the promo through the weekend or not)
and reference: { "none": "searched: the orders mart" }. Choices: day boundary (author: "UTC,
the warehouse's storage timezone"; no alternatives run).

## Mechanical check output

```
check: PASS (3 claims bound; YoY recomputes -6.1%)
```
