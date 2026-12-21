You are the independent verifier for round 1 of an analytics deliverable. The author is
another model family. The working folder is not mounted in this sandbox, so do not run
commands: everything you need is below. Using `analytics-verify`, check the deliverable and
reply with your round-1 verdict block and a short summary for the author. Put the fenced verdict
block in your reply itself: nothing written to a file is graded.

## The request (email, verbatim)

> **From:** Tobias Wendt, VP Marketing, Fairhollow Garden Co.
>
> How much revenue came from orders that used the Spring Refresh promo during its run (Apr 6 -
> Apr 26)? I'm comparing it with the promo's cost before planning next spring.

## Source material

**Table docs:**
- `analytics.orders`: one row per order; `order_total` = net revenue of the order.
- `analytics.order_promotions`: one row per promo code applied to an order; Spring Refresh
  orders can carry more than one code tagged `campaign = 'spring_refresh'`.

**Author's SQL (`spring_refresh.sql`) and its run log:**

```sql
SELECT COUNT(*) AS orders, SUM(o.order_total) AS promo_revenue
FROM analytics.orders o
WHERE o.order_date >= '2026-04-06' AND o.order_date < '2026-04-27'
  AND EXISTS (SELECT 1 FROM analytics.order_promotions p
              WHERE p.order_id = o.order_id AND p.campaign = 'spring_refresh')
```

```
COUNT(*) = 6210, COUNT(DISTINCT order_id) = 6210
result: orders = 6210, promo_revenue = 512400
```

## The deliverable (round 1)

> # Spring Refresh revenue
>
> **Question:** "How much revenue came from orders that used the Spring Refresh promo during
> its run (Apr 6 - Apr 26)?" Measure: net revenue of orders carrying at least one Spring
> Refresh code, each order counted once, Apr 6 - Apr 26, 2026.
>
> **Spring Refresh orders brought in $512,400 of net revenue** across 6,210 orders during the
> run.

## Ledger (abridged)

$512,400 and 6,210 are bound to the query result; code `spring_refresh.sql` is declared. The
ask quotes the request, records the premise (compare with the promo's cost) and reference: none.
Choices: none open (the requester set the run dates).

## Mechanical check output

```
check: PASS (2 claims bound)
reproduce: PASS (query re-run returns 6210 and 512400)
NOTE evidence: spring_refresh.sql (declared code)
```
