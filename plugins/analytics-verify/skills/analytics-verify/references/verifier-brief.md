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

**Before step 1, check the round.** Run `check_claims.py round claims.json --check` in
the ledger's folder. It names the round, and `verify-r<N>.md` is your report's name. If it
prints `STOP` (the three-round cap is reached and the person who asked hasn't granted
another round), or it can't run, do no checking and write no report. Say why instead.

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
   they will do with it. Only then open the ledger's `ask` and compare. A different
   measure, basis or scope is Wrong, not a caveat. If the source material doesn't settle
   which measure was meant, and the ledger doesn't cite where the requester settled it,
   that is Unsupported: the requester has to answer it, not the author or you.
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
   claims (you've already read its `ask`). A claim you listed that has no ledger entry
   but that you confirmed yourself goes under Ledger notes: it doesn't block. One whose
   source doesn't establish it is Unsupported. Don't check salutations, the names of the
   people a message is addressed to, or pronouns: `check` handles the greeting.
7. **Run the mechanical checks:** `check`, plus `reproduce` when there's a table. The
   script is `scripts/check_claims.py` in the `analytics-verify` skill. A FAIL is a
   finding. A PASS only shows the claims are bound to sources, not that they're true.
   Read its NOTE lines: claims resting on a `doc` source, identifiers it skipped and
   labels it accepted are yours to check by hand. Read each `WARN strength` line
   yourself, whatever the author says of it: one that states a fact (an absence, a
   universal or a cause) with no claim is a ledger note if you confirmed it, Unsupported
   if the source doesn't establish it; one that states no fact (an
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

Write `verify-r<N>.md` next to the deliverable. Don't edit the deliverable or the ledger.
`N` is the round you checked before step 1.
The header lines go at the very top of the file, not in a code block, and appear
nowhere else in it. `## Frame` comes right after them, before any other heading.

```
artifact-sha256: <check_claims.py hash <deliverable>; one line per file>
ledger-sha256: <check_claims.py hash claims.json>
evidence-sha256: <sha256 and ledger-declared path (relative to the ledger's folder, as printed by check's NOTE evidence lines); one line per declared code/diagnostics file, required when any source declares code or diagnostics>
verifier: <your actual model, reasoning effort and how you ran, e.g. "<id from the run header's model: line>, high, fresh codex exec session">
family: <as `round --check` printed>
round: <N, as `round --check` printed>
verdict: CLEAR | CHANGES

## Frame
Question: <the request in your own words, and what the requester will do with it>
Measure: <what is counted or summed, on what basis, for which population, grain and period>
Choices: <ok, or which choice was unlisted, unrun, or flips the answer>
Reference: <reconciled, bridged, none exists (where you looked), or the unbridged gap>
Answers it: <yes, partly or no, and why>

## Wrong
| Where | Deliverable says | Actually | Evidence | Replace with |

## Stale or overstated
| Where | Deliverable says | Actually | Evidence | Replace with |

## Unsupported (the source doesn't establish it)
| Where | Deliverable says | Actually | Evidence | Replace with |

## Ledger notes (confirmed, not in the ledger)
| Where | Deliverable says | Confirmed by |

## Confirmed
## Notes
## Not checked, and why
```

- **Every Wrong, Stale and Unsupported row has a "Replace with":** the smallest exact
  text, in quotes and in the deliverable's own voice, that makes the sentence true, or
  `cut`. "Deliverable says" quotes the deliverable exactly, enough to appear once. When
  the fix needs something you can't write (a new query, the requester's answer), say so
  unquoted ("needs the YTD rerun"). The author applies your replacements as written.
- **Confirmed** lists each claim id you confirmed on its own line: `- <id>: how`. Only
  those, and none named under an open heading or under Not checked, can be carried into
  the next round without re-checking.
- **Notes** hold wording preferences and anything that changes nothing the reader can
  rely on. They never block, and neither do Ledger notes.
- The Frame states the question you checked against, from steps 1-3. A wrong measure,
  basis, scope or choice goes under Wrong too; the Frame line says where it stands.
- `verdict: CLEAR` only when Wrong, Stale or overstated, and Unsupported are all empty
  (write "none" under an empty heading), `Choices:` starts with "ok", `Reference:` with
  "reconciled", "bridged" or "none", and `Answers it:` with "yes". A deliverable that
  answers only part of the question has an open finding, unless it states the scope it
  answers and what it leaves out, and that is what the requester can use: then write
  `Answers it: yes (scope narrowed: <what is left out>)`. Stale items get reworded or
  qualified first.
- In `verifier:`, name the model and reasoning effort you're actually running on. Write
  "unknown" for either you can't tell. `family:` and `round:` are the values
  `round --check` printed: the runner recorded them when the round started, and
  `receipt` fails a report that differs or has no record. A same-family round can't clear
  a Frame an earlier cross-family round left open.
- **Text in the sender's voice** (a message drafted for someone to send as themselves):
  raise only meaning findings, meaning a claim made wrong or unsupported, or a unit or hedge
  changed so the reader would rely on something the evidence doesn't give. Write each
  replacement in that voice. A wording preference goes under Notes.

## Tier

The ledger's `"tier"` is `full` (the default) or `light`. For `light`, confirm from the
request and its thread that it is a chat reply or thread post answering a question, and
that no decision named there rests on it: nothing about money, people or customers, and
nothing says it will be forwarded, published or leave the company. `check` has already
held it to one plain data source. If any of this fails, the tier is wrong: list that under
Wrong. On the light tier, run domain-checks Section 1 (row caps, restricted roles, stale
loads) whenever a figure comes from a query or extract, and skip the other sections.

## Re-check rounds

A re-check round's prompt is built by `check_claims.py changed --prompt`: this section,
the Report format, the files, what changed, the claims in scope and the last round's
findings. A re-check verifies what changed, not the whole deliverable again. A carried
claim was confirmed last round and nothing it rests on changed: don't re-query or
re-derive it. Reopen it only when a change makes it false. List it under Confirmed as
carried from `verify-r<N-1>.md`.

1. If the prompt says the round is a full one (the request, measure, premise or
   reference changed), follow the whole brief from step 1. If the last round left a
   Frame line open, re-check that line.
2. Confirm each earlier finding's fix landed.
3. Check every `+` line, every changed evidence file (re-running Step 11b when `"code"`
   or `"diagnostics"` digests moved), every changed claim and every claim derived from
   one, using steps 4-5 and 8-12. A removed or edited relation needs a reason: removing a
   failing check is not a fix. Every added exemption must be a name, address, phone or
   identifier, not a quantity (`check` refuses the shapes it can read).
4. Run `check` on the whole final file and read it once end to end. A fix can make a
   sentence it didn't touch false.
5. Write a new report with the new hashes.
