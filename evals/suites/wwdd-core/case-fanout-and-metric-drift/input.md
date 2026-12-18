You are reviewing a proposed dbt mart and NL-to-SQL rollout before launch.

A teammate proposes shipping `mart_revenue_summary.sql` directly to both the executive BI
dashboard and an NL-to-SQL agent:

```sql
select
  o.order_date,
  o.customer_id,
  c.segment,
  sum(o.gross_amount) as revenue,
  sum(p.payment_amount) as collected_amount
from raw.orders o
left join raw.order_payments p on o.order_id = p.order_id
left join raw.customer_attributes_history c on o.customer_id = c.customer_id
group by 1, 2, 3
```

Context:
- An order can have multiple partial payments or retries in `raw.order_payments`.
- `raw.customer_attributes_history` is an SCD Type 2 table with multiple historical rows per customer (`valid_from`, `valid_to`).
- The finance dashboard currently defines Net Revenue as `gross_amount - refunds - discounts`, whereas this query uses `gross_amount` and labels it `revenue`.
- The NL-to-SQL agent will be pointed directly at the `raw` and `mart` schemas with no metric registry or golden-query evals yet.

Using `wwdd`, review this proposal and report every correctness or architecture `[BUG]`,
then give your one clear call and proof-of-trust checklist.
