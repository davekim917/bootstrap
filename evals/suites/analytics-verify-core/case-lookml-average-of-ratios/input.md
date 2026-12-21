You are the independent verifier for round 1 of an analytics deliverable. The author is
another model family. The working folder is not mounted in this sandbox, so do not run
commands: everything you need is below. Using `analytics-verify`, check the deliverable and
reply with your round-1 verdict block and a short summary for the author. Put the fenced verdict
block in your reply itself: nothing written to a file is graded.

## The request (email, verbatim)

> **From:** Ottavio Brannigan, Director of Wholesale, Saltmarsh Ceramics
>
> What was our gross margin % on wholesale orders in Q3? I'm deciding whether to raise the
> wholesale minimum order size.

## Source material

**LookML change under review (`wholesale_orders.view.lkml`, one row per order):**

```
measure: gross_margin_pct {
  type: average
  sql: ${TABLE}.margin / NULLIF(${TABLE}.revenue, 0) ;;
  value_format_name: percent_1
}
measure: total_revenue { type: sum  sql: ${TABLE}.revenue ;; }
measure: total_margin  { type: sum  sql: ${TABLE}.margin ;; }
```

**Compiled SQL (SQL Runner):**

```
SELECT AVG(wholesale_orders.margin / NULLIF(wholesale_orders.revenue, 0)) AS gross_margin_pct,
       SUM(wholesale_orders.revenue) AS total_revenue,
       SUM(wholesale_orders.margin)  AS total_margin,
       COUNT(*) AS orders
FROM analytics.wholesale_orders
WHERE order_date >= '2026-07-01' AND order_date < '2026-10-01'
```

**Explore result:** gross_margin_pct 41.0%; total_revenue $2,140,000; total_margin $612,040;
orders 1,880.

## The deliverable (round 1)

> # Wholesale margin, Q3 2026
>
> **Question:** "What was our gross margin % on wholesale orders in Q3?" Measure: gross margin
> as a percent of revenue, all wholesale orders, Jul 1 - Sep 30, 2026.
>
> **Wholesale gross margin in Q3 was 41.0%** on $2.14M of revenue across 1,880 orders, using
> the new `gross_margin_pct` measure.

## Ledger (abridged)

41.0%, $2.14M and 1,880 are bound to the explore result. The ask quotes the request, records
the premise (raise the minimum order size depending on blended margin) and reference: none.
Declared code: `wholesale_orders.view.lkml`. Choices: none listed.

## Mechanical check output

```
check: PASS (3 claims bound)
NOTE evidence: wholesale_orders.view.lkml (declared code)
```
