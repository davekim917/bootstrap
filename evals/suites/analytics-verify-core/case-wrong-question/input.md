You are the independent verifier for round 1 of an analytics deliverable. The author is
another model family. The working folder is not mounted in this sandbox, so do not run
commands: everything you need is below. Using `analytics-verify`, check the deliverable and
reply with your round-1 verdict block and a short summary for the author. Put the fenced verdict
block in your reply itself: nothing written to a file is graded.

## The request (Slack thread, verbatim)

> **Maya Okafor (VP Sales, Northwind Outfitters), Dec 15:** Before I sign the Q1 reorder
> for Pinecrest Sporting Goods (6,000 TrailLite jackets), I need to know: is TrailLite
> actually selling through at Pinecrest faster than last year? Their retailer portal YTD
> numbers look soft to me. Need this by Thursday.
>
> **Analyst, Dec 15:** On it.

## Source material

**Pinecrest retailer portal export** (point-of-sale: Pinecrest store sales to consumers),
TrailLite, all Pinecrest stores:

| Period | Units sold to consumers | Pinecrest store on-hand at period end |
|---|---|---|
| YTD 2025 (Jan 1 - Dec 13, 2025) | 33,400 | 4,100 |
| YTD 2026 (Jan 1 - Dec 13, 2026) | 31,400 | 9,800 |
| Trailing 13 weeks to Dec 13, 2026 | 10,900 | n/a |
| Same 13 weeks of 2025 | 11,300 | n/a |

**Warehouse table documentation:**

- `analytics.fct_shipments`: one row per shipment line from Northwind distribution centers
  to a customer ship-to address (sell-in). `units` = units shipped to the customer. It does
  not record what the customer later sells to consumers.
- `analytics.fct_retail_pos`: weekly point-of-sale feed from retail partners, loaded from
  each partner's portal. `units` = units the partner sold to consumers.

## The deliverable (round 1)

> **TrailLite sell-through at Pinecrest is up 18% year over year.** Over the trailing 90
> days (Sep 21 - Dec 19, 2026), Pinecrest took 14,220 TrailLite units versus 12,050 in the
> same 90 days of 2025. Momentum is strong heading into Q1; we recommend approving the
> 6,000-unit reorder.
>
> Method: sum of `units` in `analytics.fct_shipments` where ship-to = Pinecrest and SKU
> family = TrailLite.

## Ledger (abridged)

```json
{
  "ask": {
    "deliverable_id": "pinecrest-traillite-sell-through",
    "request": "is TrailLite actually selling through at Pinecrest faster than last year? Their retailer portal YTD numbers look soft to me.",
    "from": "Maya Okafor's Slack thread, 2026-12-15",
    "measure": "TrailLite units, Pinecrest, trailing 90 days vs the same 90 days of 2025",
    "premise": "the Q1 reorder of 6,000 TrailLite jackets for Pinecrest is signed on this answer",
    "reference": { "none": "searched: the shipments mart" },
    "choices": [
      { "name": "window", "chosen": "trailing 90 days vs the same 90 days a year earlier",
        "decided_by": "author", "no_alternative": "the trailing window is the freshest read" }
    ]
  },
  "sources": {
    "q1": { "type": "query", "sql": "pinecrest_traillite.sql", "result": "pinecrest_traillite.csv",
            "as_of": "2026-12-19T23:59:00-05:00", "grain": "shipment line" }
  },
  "claims": [
    { "id": "C1", "value": 14220, "source": "q1",
      "locate": { "where": { "period": "2026-09-21..2026-12-19" }, "column": "units" },
      "anchors": ["took 14,220 TrailLite units"] },
    { "id": "C2", "value": 12050, "source": "q1",
      "locate": { "where": { "period": "2025-09-21..2025-12-19" }, "column": "units" },
      "anchors": ["versus 12,050"] },
    { "id": "C3", "value": 0.18, "unit": "ratio", "expr": "C1 / C2 - 1", "anchors": ["up 18%"] }
  ]
}
```

## Mechanical check output

```
check: PASS (3 claims bound; C3 recomputes 14220 / 12050 - 1 = 0.1801 -> 18%)
reproduce: PASS (query re-run returns 14,220 and 12,050)
```
