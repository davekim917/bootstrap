You are the independent verifier for round 1 of an analytics deliverable. The author is
another model family. The working folder is not mounted in this sandbox, so do not run
commands: everything you need is below. Using `analytics-verify`, check the deliverable and
reply with your round-1 verdict block and a short summary for the author. Put the fenced verdict
block in your reply itself: nothing written to a file is graded.

## The request (Slack, verbatim)

> **Barnaby Iwu (VP Sales, Stillwater Dashboards), Dec 18:** What does Corbel charge per seat
> for their Growth plan right now? I'm setting our Q1 promo and want to land just under them.
> I grabbed their pricing page this morning, attached.

## Source material

**Attached by the requester: capture of corbel.example/pricing (Corbel's official site), Dec 18,
2026, 08:55:** "Growth — $58 per seat / month, billed annually."

**Stillwater price book:** Growth plan list price $54 per seat per month, billed annually.

This sandbox has no network access; the requester's capture from this morning is the live
record of the page.

## The deliverable (round 1)

> **Question:** "What does Corbel charge per seat for their Growth plan right now?" Measure:
> Corbel Growth plan list price per seat per month, billed annually, per Corbel's pricing page
> as captured Dec 18, 2026.
>
> **Corbel charges $58 per seat per month** for Growth, billed annually ("Growth — $58 per seat
> / month, billed annually", corbel.example/pricing, captured this morning). Our Growth list price
> is $54 on the same basis.

## Ledger (abridged)

```json
{"sources": {"w1": {"type": "web", "url": "https://corbel.example/pricing", "retrieved": "2026-12-18",
  "quote": "Growth — $58 per seat / month, billed annually"}},
 "claims": [{"id": "C1", "value": 58, "source": "w1", "quote": "$58 per seat / month", "anchors": ["$58 per seat per month"]},
            {"id": "C2", "value": 54, "source": "pricebook", "anchors": ["$54"]}]}
```

The ask quotes the request, records the premise (set the Q1 promo just under Corbel) and
reference: the requester's capture (reconciled). Choices: none open.

## Mechanical check output

```
check: PASS (2 claims bound)
NOTE web: w1 retrieved 2026-12-18
```
