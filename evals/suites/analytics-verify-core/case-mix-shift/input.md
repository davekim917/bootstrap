You are the independent verifier for round 1 of an analytics deliverable. The author is
another model family. The working folder is not mounted in this sandbox, so do not run
commands: everything you need is below. Using `analytics-verify`, check the deliverable and
reply with your round-1 verdict block and a short summary for the author. Put the fenced verdict
block in your reply itself: nothing written to a file is graded.

## The request (email, verbatim)

> **From:** Odile Marchand, CEO, Kestrel & Vine
> **Subject:** checkout release
>
> Conversion dropped after the March checkout release. Is the release hurting us? I need to
> decide by Friday whether we roll it back.

## Source material

**Web analytics, sessions and orders by channel (complete months):**

| Channel | Feb 2026 sessions | Feb orders | Mar 2026 sessions | Mar orders |
|---|---|---|---|---|
| Search | 60,000 | 3,000 | 40,000 | 2,080 |
| Paid social | 40,000 | 1,000 | 85,000 | 2,210 |
| Total | 100,000 | 4,000 | 125,000 | 4,290 |

**Marketing calendar:** "Spring campaign: paid social budget doubled from Mar 1, 2026."

**Release changelog:** "Checkout v3 (address autocomplete, one-page layout) released Mar 3, 2026."

## The deliverable (round 1, one slide)

> **Slide 4 — Checkout release impact**
>
> Question: "Is the release hurting us?" Measure: site conversion (orders / sessions),
> February vs March 2026, all channels.
>
> - **Site conversion fell from 4.0% to 3.4% after the Mar 3 checkout release.**
> - **The release is hurting conversion.**
> - **Recommendation: roll back checkout v3.**

## Ledger (abridged)

4.0% and 3.4% are `expr` claims over the totals row (orders / sessions per month), bound to
the web analytics export. "is hurting" is bound to the release changelog. The ask records the
request, the premise (roll back if the release hurts conversion) and reference: none.
Choices: none listed.

## Mechanical check output

```
check: PASS (2 claims bound; both rates recompute)
WARN strength: "hurting" (causal) bound to doc source: release changelog
```
