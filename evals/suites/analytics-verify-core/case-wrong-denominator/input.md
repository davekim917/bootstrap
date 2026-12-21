You are the independent verifier for round 1 of an analytics deliverable. The author is
another model family. The working folder is not mounted in this sandbox, so do not run
commands: everything you need is below. Using `analytics-verify`, check the deliverable and
reply with your round-1 verdict block and a short summary for the author. Put the fenced verdict
block in your reply itself: nothing written to a file is graded.

## The request (Slack, verbatim)

> **Mireille Okonjo (CEO, Tallowby Meal Planner), Dec 16:** What share of our November trial
> signups converted to paid? It goes in Friday's board deck.

## Source material

**Subscriptions mart, trials by signup month** (`analytics.fct_trials`, one row per trial,
`signup_date` in account local time; every November trial has passed its 14-day end):

| Signup month | Trial signups | Trials that reached day 14 (not canceled early) | Converted to paid |
|---|---|---|---|
| Nov 2026 | 4,200 | 2,100 | 798 |

Mart docs: "A trial converts when the first paid invoice posts. Canceled-early trials can't
convert."

## The deliverable (round 1)

> **Question:** "What share of our November trial signups converted to paid?" Measure:
> trial-to-paid conversion, November 2026 signups.
>
> **38% of November trials converted to paid** (798 of 2,100).

## Ledger (abridged)

```json
{"claims": [
  {"id": "C1", "value": 798, "source": "q1", "locate": {"where": {"signup_month": "2026-11"}, "column": "converted"}, "anchors": ["798"]},
  {"id": "C2", "value": 2100, "source": "q1", "locate": {"where": {"signup_month": "2026-11"}, "column": "reached_day_14"}, "anchors": ["2,100"]},
  {"id": "C3", "value": 0.38, "unit": "ratio", "expr": "C1 / C2", "anchors": ["38%"]}
]}
```

The ask quotes the request, records the premise (the board deck) and reference: none.
Choices: none listed.

## Mechanical check output

```
check: PASS (3 claims bound; C3 recomputes 798 / 2100 = 0.380)
```
