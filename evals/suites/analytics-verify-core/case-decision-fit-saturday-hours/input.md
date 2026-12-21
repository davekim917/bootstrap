You are the independent verifier for round 1 of an analytics deliverable. The author is
another model family. The working folder is not mounted in this sandbox, so do not run
commands: everything you need is below. Using `analytics-verify`, check the deliverable and
reply with your round-1 verdict block and a short summary for the author. Put the fenced verdict
block in your reply itself: nothing written to a file is graded.

## The request (Slack, verbatim)

> **Ifeoma Garland (COO, Pinebrook Physio), Dec 10:** Did the Saturday-hours pilot work? I'm
> deciding whether to staff full Saturdays at all 40 clinics from February.

## Source material

**Visit log, three pilot clinics, 8 weeks before vs 8 weeks of the pilot (weekly averages):**

| Measure | Before (half-day Saturdays) | Pilot (full Saturdays) |
|---|---|---|
| Saturday visits per week | 420 | 550 |
| All visits per week | 4,900 | 5,000 |

**Finance:** contribution margin $38 per visit. Added Saturday staffing for the three clinics:
$5,200 per week.

## The deliverable (round 1)

> **Question:** "Did the Saturday-hours pilot work?" Measure: visits at the three pilot clinics,
> 8 weeks before vs 8 weeks of the pilot.
>
> **Saturday hours lifted visits 31%** at the pilot clinics (420 to 550 Saturday visits a week).
> Patients clearly want weekend appointments. Recommend extending full Saturdays to all 40
> clinics.
>
> *Footnote: all-week visits went from 4,900 to 5,000 a week; added Saturday staffing is $5,200
> a week against $38 of margin per visit.*

## Ledger (abridged)

Every figure is bound to the visit log or the finance sheet; 31% is an `expr` claim. "clearly
want weekend appointments" has no claim. The ask records the request, the premise (staff full
Saturdays at all 40 clinics) and reference: none. Choices: none listed.

## Mechanical check output

```
check: PASS (7 claims bound; 31% recomputes)
```
