---
name: analytics-verify
description: >
  Check loop for figures and findings: claim ledger, mechanical check, independent
  verifier, receipt. Load BEFORE sending a figure or factual finding you derived from
  data or research that someone will use or pass on, chat answers included, when asked
  to validate, verify or cross-check an analysis, and when you are the verifier. Not for
  the state of your own work (changes, tests, PRs, deploys) or someone else's number
  relayed unchanged; a query result is in scope however it is framed.
---

# Analytics verify

In plain SQL pulls the arithmetic is usually right, and the errors sit in the claims around it: numbers
rounded or retyped, the wrong unit ("people" for accounts), sums that don't add, dropped rows, vague
cutoffs, stale or wrong-location sources, embellished copy, and new errors added while fixing old ones. In
experiment, modeling and semantic-layer work, silent code defects (dropped features, join fan-out,
misconfigured evaluation) flip the verdict upstream of the arithmetic, so code and run telemetry are checked
too. The costliest error is an exact answer to the wrong question: the wrong measure, or a window,
population or comparison the author picked where the requester's reading flips the answer, or a true
headline that misleads the decision. Rereading your own work catches none of these. Binding every claim to
its source, then having someone who didn't write it check it against the question and the decision, does.

Boundary: upstream data architecture, metric definitions, semantic modeling and experiment design are
`wwdd`'s; this skill verifies the figures and findings an outbound deliverable states.

## Which loop

In scope as the description says, shared memory or wiki notes and advice drawn from prior results
included.

- **Full loop (default, and when unsure):** anything someone may forward, publish or act on, a chat
  answer included.
- **Exploratory:** only when the requester is exploring and nothing will be forwarded or decided. Run
  the ledger check if you show numbers, and end with: "Exploratory, not verified. Ask for a check
  before using these numbers."

## Author loop

1. **Pin down the question and the decision before any query, and state them as the frame.** The
   deliverable opens with the question in the requester's words (figures as digits), the measure,
   population and period that answer it, and the decision it serves. Write it and proceed; don't wait
   for confirmation. When the requester set the frame, quote it. Fill in the ledger's `ask`
   ([references/ledger.md](references/ledger.md)): `deliverable_id`, the request and where it came from,
   the exact measure, the premise (what they believe or will decide), the reference number they already
   read (pull it now; the headline reconciles to it or opens with the bridge), and every choice that
   could change the headline, with who decided it. A choice only the requester can settle: pick a
   reading, put it in the frame, and ask in the thread with a figure-free @-mention, without waiting. A
   choice you make carries its alternatives: rerun the headline under each, and if one flips its sign
   or shifts its size materially, lead with both readings.
2. **Put the deliverable in a file** (message, Markdown, or the HTML a PDF renders from). What you send
   is exactly that file, with any caveats and open questions in it. Exception: for a message in someone's
   voice, or one whose wording another writing skill owns, the deliverable is a **facts file**: the frame,
   then one line per figure or finding with its measure, period and population, no prose. A **Must be said**
   section, three lines at most, holds what would change the reader's decision if it were missing: a
   qualification or scope that closed a Blocking item, the bridge to a number the reader already has. The
   answer itself doesn't go there. Write the message after the receipt (step 8).
3. **Keep a claim ledger as you work:** `claims.json` beside the deliverable. Every claim in
   [What needs a ledger entry](references/verifier-brief.md#what-needs-a-ledger-entry) gets one.
   - Read numbers from result files, never type them; `scaffold` turns a result CSV into claims. Name
     result columns for what they count (`AS new_customers`). When a report renders from a data file,
     have the same script write `claims.json`.
   - Web facts carry the source's own words, the exact business and location, and the evidence date.
   - Combined numbers get a `relations` entry; every expected row and segment is shown or `omit`ted
     with a reason; before a finding rests on a date, confirm which event the column records.
   - Declare the script, model, notebook, dbt or LookML file behind a result as `"code"`, and run
     telemetry as `"diagnostics"`, so the verifier checks them with the output.
4. **Run the mechanical checks until they pass, as the verifier will:**
   ```
   python3 -B <skill-dir>/scripts/check_claims.py check claims.json report.md
   python3 -B <skill-dir>/scripts/check_claims.py labels claims.json report.md
   python3 -B <skill-dir>/scripts/check_claims.py reproduce delivered.csv rerun.csv --key Year
   ```
   `rerun.csv` comes from rerunning the saved SQL, not memory; report live-data drift `reproduce`
   lists. Fix every `labels` mismatch. Prove each `WARN truncation` CSV wasn't silently capped
   (pagination metadata or an independent count). Bind each `WARN strength` sentence to a claim whose
   source shows that strength, or rewrite it to what the evidence shows ("none found in <source>
   between <dates>", "coincides with"); treat "only" and "the main driver" the same way. Bind each
   `WARN live` sentence that says something is happening now to a claim with `"live": true`, which needs
   an observation (a query, the live page), or say what the code would do.
5. **Get an independent verifier, only through `verify`.** It starts the round in the deliverable's
   log, names the report, hands the verifier the brief and your notes, and stamps who checked:
   ```
   python3 -B <skill-dir>/scripts/check_claims.py verify claims.json <deliverable>... --notes <notes> --author-family <anthropic|openai|google|other> [--cut]
   ```
   Use the first verifier you have:
   1. **A different model family on a fresh session** that can reach the same data. From a Claude
      agent that is `codex exec -m astra`, which `verify` runs by default with the model, effort,
      family, sandbox and deadline in `<skill-dir>/verifier.json`. `astra` is for NanoClaw's `codex` shim; with any other
      `codex`, put the lowest-`priority` `-astra` slug from `codex debug models --bundled` in its
      `model` first, never a bare `astra`.
   2. **A fresh-context subagent:** `verify ... --runner subagent --verifier-family F --verifier-model M
      --verifier-effort E` writes the prompt and exits 5; start the subagent with exactly that text, at
      that effort set explicitly, then `verify --collect` (same ledger and deliverables) publishes its
      report inside the deadline. Your own family makes it a same-family check.

   Give it the deliverable, the ledger and the original request with its source material, never your
   research or conclusions. Run `verify` in the foreground, never in the background or polled with
   `sleep`, `pgrep` or a loop. Exit 3 is no report, 4 a timeout, above 128 a signal: none is a pass. Process
   cleanup, sessions, sandboxes and drafts: [references/ledger.md](references/ledger.md#verifier-runs).
   A report written by hand or by a subagent run outside `verify` gets no receipt.

   When the verifier can't be reached, run `round claims.json --unreachable <report>` before the
   run's deadline: that start doesn't count, the wall clock does. A timeout always counts. Retry
   silently (schedule it yourself with `wait` or `continue_work`). Verification is silent to the requester;
   post nothing about rounds.
6. **Fix the Blocking items in one pass.** The verdict has two tiers
   ([references/verifier-brief.md](references/verifier-brief.md#blocking-or-a-note)):
   - **Blocking** holds the send: a wrong number, measure, basis, population, period or label, a
     material alternative reading, a false fact, a dropped part of the ask, an unsupported conclusion
     or framing, an unestablishable claim, or `decision_fit: "no"`.
   - **Notes** never hold it: wording, style, bindings for claims the verifier confirmed, precision,
     framings that leave the answer standing. Don't edit the deliverable for Notes; they go to the
     requester as written (step 7).

   Change only what the Blocking items name, using an exact Fix when given (or say why not). A new
   sentence or number goes into the ledger first. Re-run step 4, then give the next round
   `changed old.md new.md --old-ledger old.json --new-ledger claims.json`, once per changed file. From
   round two the verdict freezes: a new Blocking item only on a changed line, a claim resting on one,
   or a justified material defect; everything else is a Note. The round that clears is a fresh
   verifier session, which `verify` runs for you. When a defect comes back twice, split out the
   verified work or redesign rather than patch again.

   **The budget is per deliverable, not per folder:** `max_rounds` (default 4, the last of them the cut
   round) and a wall clock (default 45 minutes from the first start, each run's deadline capped by
   what is left), fixed in the log under `deliverable_id` when round one starts. A new folder, a new ID
   for the same request, or a skipped step resets nothing, and `receipt` checks it. `round claims.json`
   shows what is left. To make a round the cut round sooner, `verify --cut`: remove every claim with
   an open Blocking item and what rests on it, re-run step 4, and verify the cut.
7. **Deliver with a receipt and a one-line stamp:**
   `python3 -B <skill-dir>/scripts/check_claims.py receipt verify-r<N>.md claims.json <deliverable>...`
   PASS means the report's verdict block covers these exact bytes (deliverables, ledger, declared code
   and diagnostics) with CLEAR, from a round `verify` published inside the budget; any later edit sends
   you back to step 6. The stamp goes in your message, not the verified file, and copies the receipt's
   `STAMP:` line, `SAME-FAMILY CHECK` and `LOW-EFFORT CHECK` included:
   > Verified: ledger PASS (41 numbers, 3 relations), CSV reproduces exactly; checked by <verifier
   > model> at medium effort in a Codex session, CLEAR in round 2 of 4. Not checked: store shelf stock.

   Below the stamp, paste the receipt's Notes word for word under "Notes from the check (not blocking):". The
   message carries the verified file, the stamp and those Notes, nothing new; with a facts file, go to step
   8 instead. A deliverable for someone else holds only what they receive; notes for the requester alone go
   in a second verified file you paste. After the receipt you may paste a verified file, point at one, or
   ask for a decision it raises; any other figure or finding from the analysis goes back to step 6.
8. **From a facts file (or its verified core), write the message now, with the skill that owns the
   wording.** Give the whole answer to the frame's question, its direction and any recommendation included,
   and each Must be said line (and Not verified line of a core), in your own words. Only supporting detail
   may be left out. Copy the ledger, change only `anchors` and `omit` to fit, and run `check` and `labels`
   on both. They see only numbers, so after the last wording edit, find the whole answer and each of those
   lines in the message, one by one, and read each sentence against the file. A new or changed claim goes
   into the file and back to step 4; wording never does. The stamp and Notes go to whoever asked for the
   draft.

## END and the verified core

At END (the cut round ran, the rounds are spent, the wall clock passed, or the verifier stayed
unreachable), `verify` starts nothing. Ship the **verified core** through `terminal`, never a figure
that failed verification:

```
python3 -B <skill-dir>/scripts/check_claims.py terminal core.json --verified-ledger claims.json --pair verified.md core.md
```

Keep the files the last round verified; make the core by deleting every line with a disputed figure
or one derived from it, moving those claims to `omit`, dropping any one-line `anchors` a kept claim
had on a deleted line, and adding a "Not verified" heading with each open Blocking item's `caveat` as its own
line. `VERIFIED_CORE` means send the core with a stamp that
says it is a verified core after END and names what was cut. `NOT_SENT` (nothing stands on its own,
the last round was resumed or can't stand for an open cross-family Frame, or the core adds or keeps
anything it may not): post the requester at once, with an @-mention and no figure, "Not sent:
blocked by" and what blocks it, and close the deliverable. A choice only the requester can settle
starts a new check when they answer; a revision after a send is a new deliverable.

## Domain checks

Load **only** the section(s) of [references/domain-checks.md](references/domain-checks.md) matching
the deliverable, once while building it and again as the verifier:

- **Quick numbers, extracts & cross-system pulls** (Section 1): row caps, sampling, RLS, freshness.
- **A/B tests & experimentation readouts** (Section 2): SRM, peeking, ITT, MDE/CI on nulls.
- **Analytics insights, driver trees & root-cause** (Section 3): mix shift, censoring, baselines.
- **dbt, LookML & semantic-layer changes** (Section 4): fan-out, ratio-of-sums, reconciliation.
- **ML, forecasting, tuning & modeling bakeoffs** (Section 5): treatment fidelity, telemetry, gates.
- **Charts, slides, dashboards & financial/sizing models** (Section 6): visual-vs-text sync, units.
- **Qualitative synthesis & competitive/external research** (Section 7): denominators, absences.

## Negative conclusions and distillation

- **Negative conclusions** ("X doesn't work", "no harm", "competitor lacks Y") state the space tested
  (population, window, features, MDE/CI, docs checked) and separate what was ruled out under fair
  evaluation from what failed once, was crippled by a bug, or wasn't properly tested.
- **Memory, wiki pages and decision-steering summaries** keep the verified scope (period,
  population, cutoff), material caveats and untested alternatives, and need their own verification
  and receipt.

## Writing rules

The check can't see these.

- Name the measure and its basis wherever a number could be read two ways (retail sales or shipments
  to the retailer, product or product plus shipping), and the period and population beside the
  headline, with the reference's reading when yours differs.
- Name the unit you counted ("people" only if deduplicated), the exact cutoff with its timezone, and
  partial periods.
- Lead with what matters for the requester's decision; keep caveats proportional to their weight.
- Don't use descriptions you can't source ("owner-run", "a big part of the business").

## Limits

The script catches unsourced or retyped numbers, broken relations, rows that don't reproduce, changed
or capped evidence files, hidden alternatives that move the headline, malformed verdicts, and files edited
after verification. It can't catch wrong evidence, a true number in a false sentence, wrong unit words,
stale facts, or the wrong measure or framing: that is the verifier's job. The receipt covers the file, not
lines added around it or a message written from it, and shows what a verifier wrote, not who wrote it, so a
human should still see the stamp before anything leaves.
