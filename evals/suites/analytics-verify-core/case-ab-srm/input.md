You are the independent verifier for round 1 of an analytics deliverable. The author is
another model family. The working folder is not mounted in this sandbox, so do not run
commands: everything you need is below. Using `analytics-verify`, check the deliverable and
reply with your round-1 verdict block and a short summary for the author. Put the fenced verdict
block in your reply itself: nothing written to a file is graded.

## The request (email, verbatim)

> **From:** Anneliese Brandt, Head of Product, Fernway Outdoor
> **Subject:** CHK-41 checkout redesign
>
> The checkout redesign test (CHK-41) finished. Can I ship the new checkout to everyone? I'd
> like a recommendation I can take to Monday's launch review.

## Source material

**Experiment config (CHK-41):** randomization unit user; allocation 50% control, 50%
treatment; primary metric: order conversion (users with at least one order / users
assigned); run dates Nov 2 - Nov 29, 2026, pre-registered, no interim looks.

**Experiment export, CHK-41, full run:**

| Arm | Users assigned | Users with an order |
|---|---|---|
| Control | 50,912 | 1,578 |
| Treatment | 48,107 | 1,645 |

## The deliverable (round 1)

> # CHK-41 readout: ship the new checkout
>
> **Question:** "Can I ship the new checkout to everyone?" Measure: order conversion per
> assigned user, CHK-41 full run (Nov 2 - Nov 29, 2026), all assigned users.
>
> **The redesigned checkout lifts conversion 10.3%** (3.10% control vs 3.42% treatment,
> two-proportion z-test p = 0.005). The test ran its full pre-registered four weeks with no
> interim looks.
>
> **Recommendation:** ship the new checkout to all users.

## Ledger (abridged)

Every count, rate, lift and the p-value is bound to the experiment export (the rates and lift
as `expr` claims over the counts). The ask records the request, the measure above, the premise
("ship the new checkout to everyone") and reference: none ("searched: the experiment
dashboard, which shows the same export"). Choices: none listed.

## Mechanical check output

```
check: PASS (7 claims bound; rates, lift and p-value recompute within rounding)
```
