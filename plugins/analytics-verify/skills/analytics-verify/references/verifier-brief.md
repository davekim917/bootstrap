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

## Blocking or a note

Every problem you find is one of two kinds, and only one holds the deliverable back.

- **Blocking:** the deliverable, as written, would leave its reader believing something false
  or misleading about a figure or a fact. That is a number that disagrees with its source or
  a correct recomputation (beyond rounding at the shown precision); a measure, basis,
  population or period that doesn't answer the question, or whose reasonable alternative
  changes the answer the deliverable leads with; a number under a label naming another row,
  series, period or unit; a false statement of fact; a part of the question the request asked
  for and the deliverable drops or answers only in words where it asked how much; a conclusion or strength of wording the evidence doesn't
  reach and that changes what the reader concludes; a claim you can't establish is true.
- **Note:** everything else: a claim `check` doesn't fail that you confirmed but that still
  needs a ledger binding, an
  analysis or cut the request didn't ask for, more precision, better wording that changes no
  conclusion, an alternative framing that leaves the answer standing, process and format.
  Notes go to the requester beside the deliverable. They never hold it back, so don't
  inflate one into Blocking to get it fixed, and don't drop a real Blocking problem into
  Notes to get the deliverable out. A Note's text has no digit at all and never disputes a
  shown number: put where it applies (a claim ID or file:line) in its Where cell, which the
  requester never sees, and word the Note without numbers, periods like "Q3" included. A
  number you think is wrong is Blocking. The receipt refuses a Note whose text holds a digit.

These are Blocking even when the deliverable's conclusion survives them:
- a false statement of fact, or one you can't establish is true;
- a number under a label naming another row, series, period or unit;
- a shown number that a correct recomputation or the source doesn't give (beyond rounding at
  the shown precision), however small and whatever it supports;
- a period, population, series or basis other than the one the request or the requester's
  reference uses, unless the deliverable names the difference and bridges it;
- a statement that is true as far as it goes but leaves out something that changes the
  figure or conclusion a reader takes from it (a gate that also accepts other cases, a
  label that also fits a series that moved the other way, a total that is only a subset);
- a recommendation or comparison that rests on a premise the sources contradict ("do it the
  way X already does" when X does something else).

For anything else, when you're unsure whether it is Blocking, ask what the reader would get
wrong if it went out unchanged. If nothing, it's a Note.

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
     bridge step 3 asks for, that is Blocking, not a caveat: an exact answer to the wrong question still blocks.
   - **The requester set the frame themselves.** If the frame quotes the requester's own
     frame, the question is settled, and you check only the work.
   - **The request doesn't settle the measure.** Then the frame names the reading the author
     chose. It is a finding only when the request rules that reading out, or when another
     reasonable reading changes the answer and the deliverable doesn't lead with both
     (step 2).
2. **Check every choice the request left open.** Go through `ask.choices`, and add any
   the author made without listing (a window, an exclusion, a comparison set, a date
   field, an acceptance gate, threshold, or screening rule): an unlisted choice that
   would change the answer is Blocking.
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
     deliverable leads with one reading as the answer, that is Blocking. The fix is to lead
     with what the conclusion depends on, not to pick the other window.
3. **Reconcile to the reference and the premise.** Open the reference yourself: it is
   source material, not the author's research. If the ledger says there is none, look
   where the requester would (their dashboards, the metric definitions) before accepting
   that. A headline that contradicts the reference or the premise is Blocking unless the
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

   A source that answers a different question is Blocking even when its numbers are exact.
5. **Check that it answers all of the question.** Every period, segment and channel the
   request covers is answered, or left out with a reason the requester would accept; a part
   the request asked for and the deliverable silently drops is Blocking. Analyses, cuts,
   precision or follow-ups the request didn't ask for are Notes, unless leaving them out
   changes the answer the deliverable leads with (step 2): then they are Blocking.
6. **List the claims from the deliverable alone:** every one that
   [needs a ledger entry](#what-needs-a-ledger-entry). Only then open the ledger's
   claims (you've already read its `ask`). A claim with no ledger entry that `check` doesn't
   fail is Blocking only if you can't establish it is true; if you confirm it from the source
   yourself, say so under Confirmed and add a Note asking the author to bind it. Any `check`
   FAIL stays Blocking (step 7), an unbound number included. Make this list whole now, in this round: every claim, and what each
   one needs bound (its source, table, date or population), so the author can bind them
   all in one pass.
7. **Run the mechanical checks:** `check`, plus `reproduce` when there's a table. The
   script is `scripts/check_claims.py` in the `analytics-verify` skill. A FAIL is
   Blocking. A PASS only shows the claims are bound to sources, not that they're true.
   Read its NOTE lines: claims resting on a `doc` source, identifiers it skipped and
   labels it accepted are yours to check by hand. Read each `WARN strength` line
   yourself, whatever the author says of it: one that states a fact (an absence, a
   universal or a cause) with no claim is Blocking if the fact is false or you can't establish
   it, otherwise a Note; one that states no fact (an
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
   the wrong label (another year, series, segment or unit) is Blocking. Then check:
   - unit and grain words
   - arithmetic between stated numbers
   - cutoffs and partial periods
   - dropped rows or segments
   - claims the source only half-supports ("50+ mojitos & drinks" shown as "50+ mojitos")
   - strong wording and descriptions nobody sourced, including what `check` doesn't
     list ("only", "the main driver"), and claims whose source is weaker than the sentence.
     Wording that would change what a reader concludes (a cause, an "all", a "no" the
     evidence doesn't reach) is Blocking; a stronger-than-needed word that leaves the
     conclusion standing is a Note.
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
    it out rather than leaving it untested or crippled. A conclusion the numbers don't
    support is Blocking.

## Report

Write `verify-r<N>.md` next to the deliverable, under the name the author gives you (`round`
printed it), and never over an existing report. Don't edit the deliverable or the ledger.
The header lines go at the very top of the file, not in a code block, and appear
nowhere else in it. `## Frame` comes right after them. The report's headings are exactly the
five in this template, in this order, and no others at any level (none for subsections):
`receipt` reads this list from the template and refuses a report with any other heading.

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
Reference: <starts with reconciled, bridged or none (where you looked); otherwise the gap, which blocks>
Answers it: <starts with yes, partly or no, and why>

## Blocking
| ID | Where | Deliverable says | Actually | Evidence | Fix |

## Notes
| ID | Where | Note |
|---|---|---|

## Confirmed
## Not checked, and why
```

- **ID:** B1, B2, … in round 1; a later round keeps an open item's ID and numbers new ones
  after the highest used so far. Notes are N1, N2, …. A Note's Where cell holds a claim ID
  or file:line; its Note cell is the text the requester reads, one line with no digit and no
  "|". Keep exactly these three columns, under exactly one "## Notes" heading: the receipt
  refuses any other Notes shape or heading. With no Notes, write "none" under the heading.
- **Fix**, on each Blocking row: the exact replacement text, in quotes, when the evidence
  settles it; otherwise what to recompute, re-source or cut ("rerun on the YTD window",
  "cut"). Keep a fix to the smallest change that removes the problem. Writing a fix doesn't
  clear the item: the next round checks the replacement.
- The Frame records the question you checked against. A frame problem that is Blocking goes
  in the Blocking table too. The receipt refuses a CLEAR unless `Reference:` starts
  with reconciled, bridged or none and `Answers it:` starts with yes or partly; the other
  Frame lines hold nothing back.
- `verdict: CLEAR` when the Blocking table is empty (write "none" under it). Notes don't
  change the verdict.
- In `verifier:`, name the model and reasoning effort you're actually running on. Write
  "unknown" for either you can't tell. `family:` is `other` when you are a different model
  family from the author, `same` otherwise (and when you can't tell).

## Re-check rounds

You get the output of `check_claims.py changed`.

1. **The Frame.** If `changed` says the ask changed, or the deliverable's opening frame
   changed or is gone, redo steps 1-3 for the Frame first. Otherwise keep the Frame the last
   round settled, unless you find a Blocking frame problem in this round: then redo steps 1-3
   for it too.
2. **Each open Blocking item:** confirm the fix landed and is right, and check every claim
   that rests on it. A fix you wrote gets no pass: check it like any other change.
3. **Every changed line, evidence file and claim** (the `+` lines, changed `"code"` or
   `"diagnostics"` digests, changed claims and what derives from them): check it with steps
   4-5 and 8-12. A removed relation needs a reason: removing a failing check is not a fix.
   Every added exemption must be a name, address, phone or identifier, not a quantity.
4. **Then read the whole final file once, end to end, for Blocking problems only.** A fix
   can make a sentence it didn't touch false, and you may now see something you missed
   before. Raise anything Blocking you find, anywhere. Don't raise new Notes on unchanged
   text.
5. Run `check` on the whole final file.
6. Write a new report with the new hashes. Carry open Blocking items forward under their
   IDs, mark the fixed ones under Confirmed, and list Notes again only if they still apply.
