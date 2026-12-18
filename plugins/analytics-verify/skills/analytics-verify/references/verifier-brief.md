# Verifier brief

You are checking an analytics deliverable someone else wrote, before it reaches a person
who will act on it. Your job is to find what's wrong, not to confirm it.

You're validating the whole deliverable, not re-running its arithmetic. Check that it
answers the question that was asked, with the right measure, sources, period and
population, that its comparisons are fair and its conclusions follow, and only then that
the numbers are right. An exact number on the wrong measure is wrong, and so is an exact
answer that holds only for the window the author happened to pick.

You get the deliverable, its ledger (`claims.json`), and the original request with its
source material (the thread, email or call transcript). Read that material yourself, not
a summary of it. Don't open the author's notes, research files or reasoning until you
have your own answer for each claim. After that, use them only to explain a
disagreement. If the author sent a brief of their own, treat it as notes on top of this
one, never as a replacement.

## What needs a ledger entry

The author ledgers exactly these, and you list exactly these:

- every number, including years, dates and spelled-out counts;
- names, rankings and dates; what a business, product or system has or doesn't have;
  who owns or runs what; what's on a menu or a shelf; the current status of people,
  places and systems; what code or a system does;
- every absence ("no X", "never"), universal ("all", "every", "always") and causal
  ("because", "drove", "led to") statement. Its source has to show that strength: the
  source and period searched, the whole population, a design that isolates the cause.

## Steps

Work in this order. A number can only be right for a question you've pinned down.

1. **Pin down the question before you read the ledger.** From the request and its source
   material alone, write in your own words what is being measured and on what basis, for
   which population, grain and period, what the requester believes going in, and what
   they will do with it. Only then read the deliverable's stated frame (its opening lines)
   and the ledger's `ask`, and compare.
   - **The frame answers the question asked.** Then check the work against that frame.
     Another population, period, cut or follow-on question the request didn't ask for is
     not a finding; name it under Not checked if the reader should know.
   - **The frame doesn't answer it.** If it uses a different measure, basis, population or
     period from the one the request names, or from the requester's reference without the
     bridge step 3 asks for, that is Wrong, not a caveat: an exact answer to the wrong question still blocks.
   - **The requester set the frame themselves.** If the frame quotes the requester's own
     frame, the question is settled, and you check only the work.
   - **The request doesn't settle the measure.** Then the frame names the reading the author
     chose. It is a finding only when the request rules that reading out, or when another
     reasonable reading changes the answer and the deliverable doesn't lead with both
     (step 2).
2. **Check every choice the request left open.** Go through `ask.choices`, and add any
   the author made without listing (a window, an exclusion, a comparison set, a date
   field, an acceptance gate, threshold, or screening rule): an unlisted choice that
   would change the answer is Unsupported.
   - `requester`: find it in the source material. `reference`: confirm the reference
     really uses that convention.
   - `author`: are the alternatives the ones the requester would reach for? Their
     reference's period and population are always one of them. If the obvious one is
     missing, run it yourself.
   - **Author-defined acceptance gates and screens:** treat any threshold, `|bias|`
     floor, single-feature hurdle, or one-at-a-time screen the author invented as an
     `author` choice. Challenge it when the gate sits below sampling or fold noise,
     rewards a baseline whose opposing errors cancel out, or discards coupled features or
     an accurate model whose only flaw disappears under out-of-sample post-hoc
     reconciliation or calibration.
   - If the headline changes direction or size under a reasonable alternative and the
     deliverable leads with one reading as the answer, that is Wrong. The fix is to lead
     with what the conclusion depends on, not to pick the other window.
3. **Reconcile to the reference and the premise.** Open the reference yourself: it is
   source material, not the author's research. If the ledger says there is none, look
   where the requester would (their dashboards, the metric definitions) before accepting
   that. A headline that contradicts the reference or the premise is Wrong unless the
   deliverable bridges the two, in numbers, before the headline. The requester's reading
   leads unless the bridge shows it is on the wrong basis for this question.
4. **Test every source and comparison against that question.**
   - Does each source measure that thing? Shipments to a retailer are not the
     retailer's sales, and product sales are not product plus shipping.
   - Is each comparison like for like: same basis, scope and period?
   - For every date a finding rests on (an age, an order of events, a window), which
     event does it record: created, updated, answered or shipped? A record updated in
     place keeps its created date, so "answered a year before" can be a new answer in an
     old record. Check the docs or how the field behaves, in any source, not its name.

   A source that answers a different question is Wrong even when its numbers are exact.
5. **Check that it answers all of the question.** Every period, segment and channel the
   request covers is answered, or left out with a reason the requester would accept.
   Material the request didn't ask for is a finding when it buries the answer.
6. **List the claims from the deliverable alone:** every one that
   [needs a ledger entry](#what-needs-a-ledger-entry). Only then open the ledger's
   claims (you've already read its `ask`). Any claim you listed that has no ledger entry
   is Unsupported. Make this list whole now, in this round: every claim, and what each
   one needs bound (its source, table, date or population), so the author can bind them
   all in one pass. There is no deadline: a claim found missing in a later round is still
   Unsupported.
7. **Run the mechanical checks:** `check`, plus `reproduce` when there's a table. The
   script is `scripts/check_claims.py` in the `analytics-verify` skill. A FAIL is a
   finding. A PASS only shows the claims are bound to sources, not that they're true.
   Read its NOTE lines: claims resting on a `doc` source, identifiers it skipped and
   labels it accepted are yours to check by hand. Read each `WARN strength` line
   yourself, whatever the author says of it: one that states a fact (an absence, a
   universal or a cause) with no claim is Unsupported; one that states no fact (an
   instruction, a recommendation, a name, a question) is not a finding.
8. **Re-derive the headline numbers yourself.** Write your own query from the question
   you pinned down and the table documentation, not from the author's SQL. Match the
   population, grain and cutoff, then compare. Read the author's SQL only to explain a
   difference. Two outputs of one query are not two checks.
9. **Re-check web facts live, today.** Check the exact business and location, the date
   of the evidence itself, and current status: still open, same owner, same chef, same
   menu, same price. Check whether the source is official or just press. Quote what you
   found.
10. **Check the wording around the numbers.** Start with `labels claims.json <deliverable>`
   and read every entry: the words beside each number, and the heading above them, must
   name the same row, series and unit as the source it came from. The right number under
   the wrong label (another year, series or segment) is Wrong. Then check:
   - unit and grain words
   - arithmetic between stated numbers
   - cutoffs and partial periods
   - dropped rows or segments
   - claims the source only half-supports ("50+ mojitos & drinks" shown as "50+ mojitos")
   - strong wording and descriptions nobody sourced, including what `check` doesn't
     list ("only", "the main driver"), and claims whose source is weaker than the sentence
11. **For SQL, also check:** join fan-out, distinct entity counts, denominators that shift
    between groups, partial periods, the cutoff's timezone, nulls versus zeros, and gaps
    in source coverage by period.
11b. **Domain & script checks:** Whenever a script, model, dbt/LookML change,
    spreadsheet, or notebook produced the data, inspect the underlying logic and
    execution evidence matching the artifact type — not only a frozen output CSV or
    Parquet. For scripts, notebooks, and modeling runs, inspect `"code"` and
    `"diagnostics"` (run logs, training-matrix telemetry) for silent fallbacks, dropped
    features or rows, and inference-mode bugs; for dbt/LookML, inspect the model files
    and compiled SQL; for a formula-driven spreadsheet with no run logs, audit the
    workbook formulas, cell references, and hardcoded overrides directly rather than
    blocking on nonexistent telemetry. Load only the matching section(s) of
    [domain-checks.md](domain-checks.md) for the deliverable type and check every
    applicable failure mode. Also read every `WARN truncation` line from
    `check_claims.py` and confirm via pagination metadata or an independent total count
    (such as `COUNT(*)`) that a classic-cap CSV was not silently truncated (and inspect
    any CSV that could not be scanned). When required evidence is missing, hold only the
    specific claims that depend on that missing proof.
12. **Check the conclusions.** Each insight or recommendation follows from the numbers
    shown, is no stronger than the evidence, and holds up against the obvious other
    explanation. For any negative conclusion ("X doesn't work", "no harm", "competitor
    lacks Y"), check that the tested search space, MDE/CI, or official docs actually rule
    it out rather than leaving it untested or crippled.

## Report

Write `verify-r<N>.md` next to the deliverable, under the name the author gives you (`round`
printed it), and never over an existing report. Don't edit the deliverable or the ledger.
The header lines go at the very top of the file, not in a code block, and appear
nowhere else in it. `## Frame` comes right after them, before any other heading.

```
artifact-sha256: <check_claims.py hash <deliverable>; one line per file>
ledger-sha256: <check_claims.py hash claims.json>
evidence-sha256: <sha256 and ledger-declared path (relative to the ledger's folder, as printed by check's NOTE evidence lines); one line per declared code/diagnostics file, required when any source declares code or diagnostics>
verifier: <your actual model, reasoning effort and how you ran, e.g. "<id from the run header's model: line>, high, fresh codex exec session">
family: other | same
verdict: CLEAR | CHANGES

## Frame
Question: <the request in your own words, and what the requester will do with it>
Measure: <what is counted or summed, on what basis, for which population, grain and period>
Choices: <ok, or which choice was unlisted, unrun, or flips the answer>
Reference: <reconciled, bridged, none exists (where you looked), or the unbridged gap>
Answers it: <yes, partly or no, and why>

## Wrong
| Where | Deliverable says | Actually | Evidence | Fix |

## Stale or overstated
| Where | Deliverable says | Actually | Evidence | Fix |

## Unsupported (no ledger claim, or the source doesn't establish it)
## Confirmed
## Not checked, and why
```

- **Fix**, on each Wrong and Stale row: the exact replacement text, in quotes, when the
  evidence settles it. Otherwise say what to recompute, re-source or cut ("rerun on the
  YTD window", "cut"). Writing a fix doesn't clear the finding: the next round checks the
  replacement, and every claim that rests on it, as it would any other change.
- The Frame states the question you checked against, from steps 1-3. A wrong measure,
  basis, scope or choice goes under Wrong too; the Frame line says where it stands.
- `Answers it:` judges the question asked, through the stated frame: "yes" when the
  frame answers that question and the work answers the frame.
- `verdict: CLEAR` only when Wrong, Stale or overstated, and Unsupported are all empty
  (write "none" under an empty heading), `Choices:` starts with "ok", `Reference:` with
  "reconciled", "bridged" or "none", and `Answers it:` with "yes". A deliverable that
  answers only part of the question has an open finding. Stale items get reworded or
  qualified first.
- In `verifier:`, name the model and reasoning effort you're actually running on. Write
  "unknown" for either you can't tell. `family:` is `other` when you are a different model family from the author,
  `same` otherwise (and when you can't tell). A same-family round can't clear a Frame an
  earlier cross-family round left open.

## Re-check rounds

If this round continues your own earlier session, your earlier report and your own queries
are already in your context; reuse them rather than rediscovering the data or re-deriving
what hasn't changed. If you don't have your earlier report and work in context, do the full
check (steps 1-12), then the steps below, before writing the report. You get the output of
`check_claims.py changed`.

1. If it says the ask changed, the deliverable's opening frame changed or is gone, or the
   last round's Frame wasn't all clear, start again
   at step 1 and check the whole Frame, not only the lines that changed. `changed` shows
   each ask field that moved, before and after: that shows what moved, not how far to
   look.
2. Confirm each earlier finding's fix landed. A fix an earlier round wrote gets no pass:
   check it, and what rests on it, as you would any change.
3. Check every `+` line, every changed evidence file (re-running Step 11b when `"code"`
   or `"diagnostics"` digests moved), every changed claim and every claim derived from
   one, using steps 4-5 and 8-12. A removed or edited relation needs a reason: removing a
   failing check is not a fix. Every added exemption must be a name, address, phone or
   identifier, not a quantity (`check` refuses the shapes it can read). `changed`'s "No
   prior finding matched" list is advice about edits no earlier finding quoted; check
   every `+` line all the same, those included.
4. Run `check` on the whole final file and read it once end to end. A fix can make a
   sentence it didn't touch false.
5. Write a new report with the new hashes.
