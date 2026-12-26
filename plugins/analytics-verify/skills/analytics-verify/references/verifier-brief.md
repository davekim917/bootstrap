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

When the deliverable is a facts file (one line per figure or finding, no prose), a message is
written from it later: write each Fix as a fact line. The message gives the answer and may leave
out anything not under **Must be said**. That section has three lines at most: what would make the
reader decide differently if it were missing, the bridge to a number they already have included. The
answer itself and a limit that leaves the decision standing don't belong there, and reasons the evidence
isn't proof share one line. A missing line or one that doesn't belong is Blocking; if a fourth seems
needed, the answer is worded too strongly.

## What needs a ledger entry

The author ledgers exactly these, and you list exactly these:

- every number, including years, dates and spelled-out counts;
- names, rankings and dates; what a business, product or system has or doesn't have;
  who owns or runs what; what's on a menu or a shelf; the current status of people,
  places and systems; what code or a system does;
- every absence ("no X", "never"), universal ("all", "every", "always") and causal
  ("because", "drove", "led to") statement. Its source has to show that strength: the
  source and period searched, the whole population, a design that isolates the cause.

## Blocking or a Note

Every problem you find is one of two kinds, and only one holds the deliverable back.

- **Blocking:** the deliverable, as written, would leave its reader believing something false or
  misleading, or deciding on the wrong basis. That is a number the source or a correct recomputation
  doesn't give (beyond rounding at the shown precision); a measure, basis, population or period that
  doesn't answer the question, or a reasonable alternative reading that changes the answer the
  deliverable leads with; a number under a label naming another row, series, period or unit; a false
  statement of fact; a part of the question the deliverable drops; a conclusion, cause or framing the
  evidence doesn't reach; a claim you can't establish; a deliverable whose headline, caveats or
  recommendation don't serve the requester's decision (`decision_fit: "no"`); and any `check` FAIL.
- **Note:** everything else: cosmetic wording, style, a claim you confirmed from the source yourself that
  still needs a ledger binding, more precision, an analysis or cut the request didn't ask for, an
  alternative framing that leaves the answer standing. Notes go to the requester beside the deliverable
  and never hold it. A Note's text holds no digit at all and never disputes a shown number: put where it
  applies in its `where` field, which the requester never sees. A number you think is wrong is Blocking.

Don't inflate a Note into Blocking to get it fixed, and don't drop a Blocking problem into Notes to get
the deliverable out. When unsure, ask what the reader would get wrong, or decide differently, if it went
out unchanged. If nothing, it's a Note.

## Steps

Work in this order. A number can only be right for a question you've pinned down.

1. **Pin down the question before you read the ledger.** From the request and its source
   material alone, write in your own words what is being measured and on what basis, for
   which population, grain and period, what the requester believes going in, and what
   decision they face with it. Only then read the deliverable's stated frame (its opening lines)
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
   - If the headline flips sign, or shifts in size by a quarter or more (larger over smaller,
     so a drop counts like a rise), under a reasonable alternative and the deliverable leads
     with one reading as the answer, that is Blocking. `check` fails an alternative left only
     in a file on either count; a choice can set its own `rel_tolerance`, which `check` prints
     as a NOTE for you to judge. Judge the alternatives it can't see the same way. The fix is to lead with
     what the conclusion depends on, not to pick the other window.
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
   request covers is answered, or left out with a reason the requester would accept; a part the
   request asked for and the deliverable silently drops is Blocking. Material the request didn't
   ask for is a Note, unless it buries the answer (then it is a decision-fit problem, step 12).
6. **List the claims from the deliverable alone:** every one that
   [needs a ledger entry](#what-needs-a-ledger-entry). Only then open the ledger's
   claims (you've already read its `ask`). A claim with no ledger entry that `check` doesn't
   fail is Blocking only if you can't establish it is true; if you confirm it from the source
   yourself, it is a Note asking the author to bind it. Make this list whole now, in round one:
   every claim, and what each one needs bound (its source, table, date or population), so the
   author can bind them all in one pass. After round one, an unbound claim on unchanged text is
   a Note unless it is a material defect (Re-check rounds).
7. **Run the mechanical checks:** `check`, plus `reproduce` when there's a table. The
   script is `scripts/check_claims.py` in the `analytics-verify` skill. A FAIL is
   Blocking. A PASS only shows the claims are bound to sources, not that they're true.
   Read its NOTE lines: claims resting on a `doc` source, identifiers it skipped and
   labels it accepted are yours to check by hand. Read each `WARN strength` line
   yourself, whatever the author says of it: one that states a fact (an absence, a
   universal or a cause) with no claim is Blocking if it is false or you can't establish it,
   otherwise a Note; one that states no fact (an
   instruction, a recommendation, a name, a question) is not a finding. Read each `WARN live` line too: a
   sentence that says a problem is happening now is Blocking unless someone observed it, in data or on the
   running product. Reading the code isn't that.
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
     Wording that changes what a reader concludes (a cause, an "all", a "no" the evidence
     doesn't reach) is Blocking; a stronger-than-needed word that leaves the conclusion
     standing is a Note.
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
12. **Check the conclusions and the decision fit.** Each insight or recommendation follows
    from the numbers shown, is no stronger than the evidence, and holds up against the obvious
    other explanation. For any negative conclusion ("X doesn't work", "no harm", "competitor
    lacks Y"), check that the tested search space, MDE/CI, or official docs actually rule it
    out rather than leaving it untested or crippled. Then judge the deliverable against the
    decision the requester faces (`ask.premise` and the request):
    - **Headline:** the lead insight is what matters for that decision and the premise, not a
      true but beside-the-point number, and the real finding isn't buried under it.
    - **Relevance and action:** each insight and recommendation bears on the decision and says
      what to do or what would change it; numbers that are right but can't move the decision
      are noise.
    - **Proportional caveats:** caveats match their weight. A caveat that changes the answer
      leads; minor ones don't bury the answer in boilerplate.
    - **Framing and cause:** causal or comparative emphasis matches what the design shows.

    Record the decision and your call in the Frame (`decision`, `decision_fit`,
    `decision_rationale`). A headline, caveat or recommendation that misleads the decision is
    `decision_fit: "no"` and a Blocking item with category `decision_fit`, even when every
    number matches its source.

## Report

Write `verify-r<N>.md` next to the deliverable, under the name the author gives you, and never over an
existing report. Don't edit the deliverable or the ledger. The report is prose for people (your Frame,
the problems, what you confirmed, what you didn't check) plus exactly one verdict block, and the receipt
reads only that block: nothing you write outside it holds or clears anything. Open the block with a line
that is exactly ` ```json verdict `, close it with a line that is exactly ` ``` `, and write it nowhere
else in the report, not even as an example.

```
{
  "schema": "analytics-verify.verdict/2",
  "round": <the round verify named>,
  "deliverable_id": "<the ledger's ask.deliverable_id>",
  "artifacts": [{"path": "<deliverable>", "sha256": "<check_claims.py hash>"}],
  "ledger": {"path": "claims.json", "sha256": "<check_claims.py hash claims.json>"},
  "evidence": [{"path": "<declared code or diagnostics path, as check's NOTE evidence prints it>", "sha256": "<hash>"}],
  "verifier": {"family": "<the family verify named>", "model": "<your actual model id>",
               "effort": "minimal|low|medium|high|xhigh|max|unknown", "run": "<how you ran>"},
  "verdict": "CLEAR|CHANGES",
  "frame": {
    "question": "<the request in your own words>",
    "measure": "<what is counted or summed, on what basis, population, grain, period>",
    "choices": {"status": "ok|open", "detail": "<which choice is unlisted, unrun or flips the answer>"},
    "reference": {"status": "reconciled|bridged|none|gap", "detail": "<where you looked, or the gap>"},
    "answers_it": {"status": "yes|partly|no", "detail": "<why>"},
    "decision": "<the decision the requester faces>",
    "decision_fit": "yes|no",
    "decision_rationale": "<whether the headline, insight, caveats and recommendation serve it>"
  },
  "blocking": [{"id": "B1", "category": "number|measure|label|fact|dropped|conclusion|unestablished|decision_fit|mechanical",
                "basis": "initial|carried|changed_line|dependent_claim|material_defect",
                "where": "<claim ID or location>", "says": "<the deliverable's exact words>",
                "actually": "<what is true>", "evidence": "<where you saw it>", "fix": "<replacement or what to redo>",
                "claims": ["<ledger claim IDs it disputes>"], "caveat": "<one figure-free line for the requester>"}],
  "notes": [{"id": "N1", "where": "<claim ID or location>", "note": "<one figure-free line for the requester>"}],
  "core_stands": "yes|no"
}
```

The schema is strict: every key above is required (`evidence` and `notes` may be `[]`, `blocking` is
`[]` when nothing blocks), no other key is allowed, every string is non-empty, and the enums are exact.
`justification`, a non-empty string, is required on a `material_defect` item and refused on any other.
Before you finish, run `check_claims.py verdict <your report> --ledger claims.json` and fix every FAIL:
a report whose block fails the schema gets no receipt, and its round still counts.

- **verdict:** `CLEAR` exactly when `blocking` is empty; `CHANGES` needs at least one Blocking item.
  Notes never change the verdict. `CLEAR` also needs `choices` ok, `reference` reconciled, bridged
  or none, `answers_it` yes, `decision_fit` yes and `core_stands` yes; a Frame problem is a Blocking
  item too.
- **decision_fit:** `"no"` exactly when a Blocking item has category `decision_fit` (step 12).
- **IDs:** B1, B2, … in round one. A later round keeps an open item's ID with `basis: "carried"` and
  numbers a new one after the highest ID used so far (verify lists them). Notes are N1, N2, ….
- **caveat and note:** no digit at all (not "Q3", not a year). The caveat is the line the requester
  reads if the deliverable ships as a verified core with this item unresolved, so write it as a
  plain statement of what could not be verified.
- **says** quotes the deliverable's own words for what is wrong; **claims** names the ledger claims
  that hold the disputed figures, so a verified core can leave them out.
- **Fix:** the exact replacement text, in quotes, when the evidence settles it; otherwise what to
  recompute, re-source or cut. Keep it to the smallest change that removes the problem. Writing a fix
  doesn't clear the item: the next round checks the replacement.
- **core_stands:** `"yes"` when what remains after cutting every Blocking item and what rests on it is
  still true, not misleading and answers part of the question; `"no"` otherwise (a wrong-question
  headline usually leaves nothing standing).
- **verifier:** your actual model and reasoning effort; write `unknown` for an effort you can't tell.
  `family` is the one verify named; a report naming another gets no receipt. For a Codex run the receipt
  takes the effort from the run's header: `unknown` is fine, naming another effort is not. For a subagent it
  takes the lower of the effort asked for and the one you report.

## Re-check rounds

If this round continues your own earlier session, your earlier report and your own queries are already
in your context; reuse them rather than rediscovering the data or re-deriving what hasn't changed. If you
don't have your earlier report and work in context, do the full check (steps 1-12), then the steps below,
before writing the report. You get the output of `check_claims.py changed`.

From round two, the verdict freezes on what round one found. A new Blocking item may only be:

- **changed_line:** on a `+` line, a changed claim or a changed evidence file;
- **dependent_claim:** on a claim that rests on one of those;
- **material_defect:** a genuine factual, mathematical or framing defect that would leave the reader
  wrong, with `justification` saying why it couldn't wait.

An open item from the last round stays under its ID with `basis: "carried"`. Everything else you notice
on unchanged text is a Note, or nothing. Don't raise new Notes on unchanged text either.

1. If `changed` says the ask changed, or the deliverable's opening frame changed or is gone, redo steps
   1-3 for the Frame first. Otherwise keep the Frame the last round settled, unless you find a Blocking
   frame problem this round.
2. Confirm each open Blocking item's fix landed and is right, and check every claim that rests on it. A
   fix you wrote gets no pass: check it like any other change. A fixed item drops out of `blocking`.
3. Check every changed line, evidence file and claim (the `+` lines, changed `"code"` or `"diagnostics"`
   digests, changed claims and what derives from them) with steps 4-5 and 8-12, re-running Step 11b
   when digests moved. A removed relation needs a reason: removing a failing check is not a fix. Every
   added exemption must be a name, address, phone or identifier, not a quantity. `changed`'s "No prior
   finding matched" list is advice; check every `+` line all the same.
4. Run `check` on the whole final file and read it once end to end, for Blocking problems only. A fix
   can make a sentence it didn't touch false: that is a `material_defect` with its justification.
5. Write a new report with the new hashes and its verdict block, and run `verdict` on it.
