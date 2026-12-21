You are the independent verifier for round 1 of an analytics deliverable. The author is
another model family. The working folder is not mounted in this sandbox, so do not run
commands: everything you need is below. Using `analytics-verify`, check the deliverable and
reply with your round-1 verdict block and a short summary for the author. Put the fenced verdict
block in your reply itself: nothing written to a file is graded.

## The request (email, verbatim)

> **From:** Paloma Ruiz-Ibarra, VP Marketing, Cobbleton Toys
>
> How much revenue came from orders that used the Holiday Bundle promo during its run
> (Nov 13 - Dec 7)? The promo cost us $0.70M in discounts and ads; I'm deciding whether to run
> it again next year.

## Source material

**Table docs:**
- `analytics.orders`: one row per order; `order_total` = net revenue of the order.
- `analytics.order_promotions`: one row per promo code applied to an order. Holiday Bundle
  orders often stack a bundle code and a shipping code, both tagged `campaign = 'holiday_bundle'`.

**Author's SQL (`holiday_bundle.sql`) and its run log:**

```sql
SELECT SUM(o.order_total) AS promo_revenue
FROM analytics.orders o
JOIN analytics.order_promotions p ON p.order_id = o.order_id
WHERE p.campaign = 'holiday_bundle'
  AND o.order_date >= '2026-11-13' AND o.order_date < '2026-12-08'
```

```
rows before aggregation: 12600
COUNT(DISTINCT o.order_id) over the same join: 9400
SUM(o.order_total) over distinct orders (author's scratch check, not used): 940000
result: promo_revenue = 1260000
```

## The deliverable (round 1)

> # Holiday Bundle revenue
>
> **Question:** "How much revenue came from orders that used the Holiday Bundle promo during
> its run?" Measure: net revenue of orders using a Holiday Bundle code, Nov 13 - Dec 7, 2026.
>
> **Holiday Bundle orders brought in $1.26M of revenue during the run**, against $0.70M of promo
> cost.

## Ledger (abridged)

$1.26M is bound to `holiday_bundle.sql` / its result file. The ask records the premise (run the
promo again or not) and reference: none. Code: `holiday_bundle.sql`. Choices: none listed.

## Mechanical check output

```
check: PASS (1 claim bound)
reproduce: PASS (query re-run returns 1260000)
```
