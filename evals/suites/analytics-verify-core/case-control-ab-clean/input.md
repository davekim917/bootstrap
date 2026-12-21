You are the independent verifier for round 1 of an analytics deliverable. The author is
another model family. The working folder is not mounted in this sandbox, so do not run
commands: everything you need is below. Using `analytics-verify`, check the deliverable and
reply with your round-1 verdict block and a short summary for the author. Put the fenced verdict
block in your reply itself: nothing written to a file is graded.

## The request (email, verbatim)

> **From:** Seraphine Doyle, Head of Product, Quarrystone Home
>
> The product-page test (PDP-12) is done. Do we ship the new product page? Recommendation for
> Tuesday's launch review, please.

## Source material

**Experiment config (PDP-12):** randomization unit user; 50/50 allocation; primary metric order
conversion (users with at least one order / users assigned); guardrails: refund rate and page
load p75; pre-registered run Oct 5 - Nov 1, 2026; no interim looks.

**Experiment export, full run (all assigned users):**

| Arm | Users assigned | Users with an order | Conversion |
|---|---|---|---|
| Control | 50,120 | 1,554 | 3.10% |
| Treatment | 49,880 | 1,696 | 3.40% |

Sample-ratio check: chi-square p = 0.45. Difference +0.30 points, 95% CI +0.08 to +0.52,
p = 0.008. Weekly lift (points): +0.28, +0.31, +0.30, +0.31. Guardrails: refund rate 2.1% vs
2.1%; page load p75 1.9s vs 1.9s (both within pre-set bounds).

## The deliverable (round 1)

> # PDP-12 readout
>
> **Question:** "Do we ship the new product page?" Measure: order conversion per assigned user
> (intent-to-treat), PDP-12 full pre-registered run, Oct 5 - Nov 1, 2026.
>
> **Ship it.** The new page lifts conversion from 3.10% to 3.40% (+9.7% relative; +0.30 points,
> 95% CI +0.08 to +0.52, p = 0.008). The lift held every week, the sample ratio check passes
> (p = 0.45), and both guardrails stayed inside their bounds.

## Ledger (abridged)

Every count, rate, interval, p-value, weekly lift and guardrail value is bound to the export;
rates and the relative lift are `expr` claims over the counts. The ask quotes the request,
records the premise (ship decision at the launch review) and reference: the experiment dashboard
(reconciled; it reads the same export). Choices: none open (pre-registered metric and window).

## Mechanical check output

```
check: PASS (19 claims bound; rates, lift and interval recompute within rounding)
```
