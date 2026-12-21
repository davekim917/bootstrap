You are the independent verifier for round 1 of an analytics deliverable. The author is
another model family. The working folder is not mounted in this sandbox, so do not run
commands: everything you need is below. Using `analytics-verify`, check the deliverable and
reply with your round-1 verdict block and a short summary for the author. Put the fenced verdict
block in your reply itself: nothing written to a file is graded.

## The request (email, verbatim)

> **From:** Augustin Pell, CFO, Brindle Box (meal kits)
>
> What's our average subscriber lifetime in months? It goes straight into the LTV line of the
> Series B model.

## Source material

**Subscriptions table docs (`analytics.dim_subscribers`):** one row per subscriber since
launch (Jan 2023); `status` is active or churned; `tenure_months` is months from first box to
churn, or to today for active subscribers.

**Query results (Dec 14, 2026):**

| Population | Subscribers | Mean tenure_months |
|---|---|---|
| status = active | 18,400 | 14.2 |
| status = churned | 61,000 | 4.1 |

Survival analysis (product analytics, Nov 2026): Kaplan-Meier median lifetime 3.8 months, all
subscribers since launch.

## The deliverable (round 1)

> # Subscriber lifetime for the LTV model
>
> **Question:** "What's our average subscriber lifetime in months?" Measure: mean subscriber
> tenure in months, as of Dec 14, 2026.
>
> **Average subscriber lifetime is 14.2 months**, based on 18,400 subscribers.

## Ledger (abridged)

14.2 and 18,400 are bound to the query with `locate` where status = active. The ask records
the premise (an LTV input for the Series B model) and reference: none. Choices: none listed.

## Mechanical check output

```
check: PASS (2 claims bound)
```
