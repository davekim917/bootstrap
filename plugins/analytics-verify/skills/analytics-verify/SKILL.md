---
name: analytics-verify
description: >
  Verification loop for analytics and research deliverables: a claim ledger, a
  mechanical check script, an independent verifier on a fresh context, a re-check
  of every fix, and a receipt tied to the exact file sent. Load BEFORE sending a
  figure or factual finding you derived from data or research (a query result, a
  metric, a count from a dataset, a sourced external fact) that someone will use to
  decide or will pass on, in a report, deck, PDF, CSV, dashboard, a draft for
  someone else, or a chat answer. Not for reporting the state of your own work
  (changes, build/test/deploy output, PR/CI/deploy status, file or test counts)
  or relaying someone else's number unchanged; a query result is in scope however
  it is framed. Also load it when asked to validate, verify,
  cross-check or cross-examine an analysis, and when you are the verifier.
---

# Analytics verify

In plain SQL pulls the arithmetic is usually right, and the errors sit in the claims
around it: numbers rounded up or retyped, the wrong unit ("people" for accounts), sums
that don't add, dropped rows, vague cutoffs, stale or wrong-location sources,
embellished copy, and new errors added while fixing old ones. In experiment, modeling,
and semantic-layer work, silent code defects — dropped features, fallback branches,
wrong join cardinality, training pathologies, or misconfigured evaluation — routinely
flip the verdict upstream of arithmetic, so the code and run telemetry have to be
checked alongside the output files. Rereading your own work doesn't catch either class,
because you reread your own beliefs. What catches them is binding every claim to its
source and code, then having someone who didn't write it check it.

The costliest errors sit upstream of all of these: an exact calculation of the wrong
thing. The wrong measure (shipments to a retailer when the question was the retailer's
sales), or the right measure over a window, population or comparison the author picked,
where the answer flips under the one the requester uses. So the loop starts from the
question, and every choice the request left open is recorded and tested before any
number is trusted.

## Which loop

The loop applies to a figure or factual finding you derived from data or research (a
query result, a metric, a count from a dataset, a sourced external fact) that someone
will use to decide or will pass on — including distilling findings into shared memory or
wiki pages and advising against follow-up work based on prior results. It does not apply
to reporting the state of your own work (what you changed, build, test or deploy output,
PR, CI or deploy status, counts of files or tests), or to relaying a number someone else
gave you unchanged. A query result or analytical finding is in scope however you frame
it, including as "what the query returned" in a status update.

Pick the tier with this test, before the first round, and record it in the ledger as
`"tier"`:

- **Light** (`"tier": "light"`) only when all three hold:
  1. it is a chat reply or thread post: one Markdown or text file, not a report, deck,
     dashboard, PDF, CSV, email, doc, or a memory or wiki page;
  2. it shows at most 8 numbers, counted as `check` counts them (years and dates
     included);
  3. every reader is inside the company: the requester or their colleagues. Nothing in
     the request or thread says it will reach a client, customer, partner, investor,
     regulator or the public.

  The light tier runs the same loop on those figures, with a cap of 2 verifier rounds:
  one full round, and one re-check of the fixes if it isn't CLEAR. Its verifier skips
  the domain checks (brief step 11b) unless a figure came from a script or model.
  `check` fails a light ledger that breaks 1 or 2. The verifier checks 3.
- **Full** (the default, `"tier": "full"` or none): everything else, and any case where
  you aren't sure a light test holds. Cap: 3 verifier rounds.
- **Exploratory:** only when the requester is exploring and nothing will be forwarded
  or decided yet. Run the ledger check if you show numbers, and end with: "Exploratory,
  not verified. Ask for a check before using these numbers."

## Author loop

1. **Pin down the question before any query.** Fill in the ledger's `ask`
   ([references/ledger.md](references/ledger.md)):
   - the request in the requester's own words, where it came from (the message, thread
     or call transcript), and the exact measure: what is counted or summed, on what basis,
     for which population, grain and period;
   - the premise: what the requester believes or will decide;
   - the reference: the number they already read for this measure (a dashboard tile, a
     wiki metric, a prior deck). Pull it now. Your headline has to reconcile to it, or
     open with the bridge;
   - every choice that could change the headline (period, population, exclusions, basis,
     date field, acceptance gates or screening rules) and who decided it. When the
     request leaves one open, use the reference's convention, or ask in the thread. A
     choice you make yourself carries its alternatives: rerun the headline under each,
     and if one flips the answer, the deliverable leads with both readings.
2. **Put the deliverable in a file** (message, Markdown, or the HTML a PDF renders
   from). What you send is exactly that file, including any caveats or open questions
   you plan to send with it (step 7).
3. **Keep a ledger as you work:** `claims.json` next to the deliverable, in the format
   in [references/ledger.md](references/ledger.md). Every claim in
   [What needs a ledger entry](references/verifier-brief.md#what-needs-a-ledger-entry)
   gets one: the verifier lists exactly those and reports any without an entry as
   Unsupported.
   - Numbers are read from result files, never typed. `scaffold` turns a result CSV
     into claims that point at their cells. Name each result column for what it counts
     (`AS new_customers`, not `value` or `col1`): the verifier reads every number against
     that name. When a report renders from a data file
     (a list of accounts, say), have the same script write `claims.json` from that
     data, so the ledger and the report can't drift apart.
   - Every web fact carries the source's own words, the exact business and location,
     and the date of the evidence.
   - Every sentence that combines numbers ("did both", "of which", "brings the total
     to") gets a `relations` entry.
   - Every row, year and segment the ask expects is shown, or `omit`ted with a reason.
   - Before a finding rests on a date (how old, what came first, inside a window),
     confirm which event the column records: created, updated, answered or shipped.
     One row per customer that is updated in place keeps its created date.
   - When a script, model, notebook, dbt model, or LookML file produced a `query` or
     `file` result, declare it on the source via `"code"` (and run-health telemetry via
     `"diagnostics"`) so the verifier checks the code alongside the output.
   - Every number in the deliverable is accounted for, including years, dates and
     spelled-out counts. A range is two claims. The check refuses wording it can't read
     exactly; [references/ledger.md](references/ledger.md) lists what it reads.
4. **Run the mechanical checks until they pass, as the verifier will.** The script is
   `scripts/check_claims.py` in this skill's directory:
   ```
   python3 <skill-dir>/scripts/check_claims.py check claims.json report.md
   python3 <skill-dir>/scripts/check_claims.py labels claims.json report.md
   python3 <skill-dir>/scripts/check_claims.py reproduce delivered.csv rerun.csv --key Year
   ```
   `rerun.csv` comes from running the saved SQL file again, not from memory. If live
   data moved, rerun with `--rel-tol` and report the drift it lists.
   - `labels`: fix every number whose words or heading name a different row, series or
     unit from its source.
   - Each `WARN truncation` line flags a CSV source whose row count hits a classic API
     or BI limit (`500`, `1,000`, `5,000`, `10,000`, `50,000`, `100,000`), or a CSV that
     could not be scanned. Confirm via pagination metadata or an independent total count
     that it was not silently truncated and provide that proof for the verifier; the
     warning stays visible so it cannot be cleared without verification.
   - Each `WARN strength` line is an absence, universal or causal sentence no claim
     anchors. Bind it to a claim whose source shows that strength (the source and period
     searched, the whole population, a design that isolates the cause), or rewrite it to
     what the evidence shows: "none found in <source> between <dates>", "coincides with".
     Leave it only when it states no fact (an instruction, a recommendation, a name). A
     rewritten absence still needs its claim. Treat strong words the check doesn't list
     ("only", "the main driver") the same way.
5. **Get an independent verifier, within the tier's cap.** Before every verifier round,
   first and re-check alike, run
   `python3 <skill-dir>/scripts/check_claims.py round claims.json`. It names the round
   (`verify-r<N>.md`) and gives you a one-line status. Post that line to the person
   now, so a long verification is never silent. The line names the round and how many
   items are open, never a figure from the analysis. A round past the tier's cap is
   refused. Use the first of these verifiers you have:
   1. a fresh session of a different model family from the author's, that can reach
      the same data. From a Claude agent, that's `codex exec -m sol -c
      model_reasoning_effort=<effort>` with stdin closed (`</dev/null`) or it waits
      forever. Name the model: Codex's own default can be a small tier, which is not a
      verifier. `sol` is for NanoClaw's `codex`, which resolves
      family words to the current id (its first lines carry `nanoclaw-codex-rotation-shim`).
      With any other `codex`, put the lowest-`priority` listed `-sol` slug from
      `codex debug models --bundled` (the jq command in the workflow plugin's
      cross-model contract) in its place before the run, never a bare `sol`, and stop if
      there is none. Reviewing work another family wrote (a Codex peer's draft), it's a
      fresh-context subagent of your own model, at `<effort>`. Don't use `claude -p`:
      inside an agent container it fails with "Not logged in";
   2. a peer agent in this conversation on a different family from the author's
      (mention it);
   3. a fresh-context subagent of the author's own family. Call it a same-family check
      in the stamp.

   `<effort>` is the `effort` in `<skill-dir>/verifier.json`. Pass it explicitly
   wherever the verifier takes one; left unset, a CLI runs at the model's own default,
   not the one this file sets.

   Give it the deliverable, the ledger, the original request with its source material
   (the thread or transcript itself, not your summary of it), and
   [references/verifier-brief.md](references/verifier-brief.md). Paste the brief into
   a CLI or subagent prompt; a peer that has this plugin loads this skill as the
   verifier. Notes of your own go after the brief, never in place of it. Don't give it
   your research files or conclusions: those are the blind spots it is there to avoid.

   Run a headless verifier in the foreground with a 60-minute (`3600000` ms) timeout;
   30 minutes in is still healthy. Save its output, because the stamp names the model
   and effort from it. `codex exec` prints both in its first lines. A subagent's
   settings can override what you asked for, so take its model and effort from the
   `verifier:` line of its own report, not from your request.

   A same-family round can't clear a Frame that a cross-family round left open (the
   receipt refuses it). If the other family isn't reachable again, stop and deliver with
   the open Frame finding listed.
6. **Fix in one pass.** Change only what the findings name. A new sentence or number
   goes into the ledger first. Re-run step 4, then send the verifier what changed:
   ```
   python3 <skill-dir>/scripts/check_claims.py changed old.md new.md --old-ledger old.json --new-ledger claims.json
   ```
   Pass `--old-report verify-r<N>.md` if the prior report isn't named `verify-r<N>.md`
   beside `old.json`, or when multiple reports match `old.md` and `old.json`; `changed`
   validates the prior report against both `old.md` and `old.json` and compares declared
   `"code"` and `"diagnostics"` SHA-256 digests against it so in-place edits cannot skip
   domain review.
   Run it once per changed file. Its output scopes the re-check: the changed lines and
   evidence files, the claims changed and those derived from them, and the claims
   carried from the last round. A claim is carried only when the last round was started
   with `round`, its report covers the old files, and the claim's source files are
   unchanged; otherwise every claim is re-checked. A re-check round verifies only that scope, plus each
   earlier finding's fix and a mechanical `check` of the whole file. It doesn't re-query
   or re-derive a carried claim. Send the verifier that output and its last report
   beside the deliverable, the ledger and the brief. Run another round while any open
   finding is yours to fix (Wrong, Stale or overstated, Unsupported, or an open Frame
   line), up to the cap. A number that moved only because live data refreshed is drift
   to report, not a finding.

   **The cap is hard: 3 rounds on the full tier, 2 on the light.** `round`, `changed`
   and `receipt` refuse a round past it. Before the last round, cut anything you can't
   fix (see below), so the last round checks the version you would send. If the last
   round isn't CLEAR, stop. Show the person who asked your
   best draft, headed "Not verified". Mark each open finding where it sits, and say what
   each round caught. Run another round only if that person asks for one. Their own
   words go in `more-rounds.json` beside the ledger, naming each round they allow:
   `{"grants": [{"rounds": [4], "words": "<their words>", "from": "<where and when>"}]}`.
   An agent's own judgment, or another agent's relay, is not a grant. Past the cap, stop
   as soon as a round leaves no fewer open findings than the one before.

   Stop early, with the open findings listed for the requester to decide, when none is
   yours to fix: each needs the requester's answer (a measure or period only they can
   settle), is cosmetic wording that changes no number, unit, measure or claim, or is a
   disagreement the verifier still holds after seeing your answer.

   Stopping with a finding open is not a pass. The last verdict stays CHANGES, there is
   no receipt, and the stamp names each open finding and what wasn't re-checked:
   "checked in 3 rounds" alone reads as a pass.

   A claim with any open finding other than cosmetic wording (Wrong, Stale or
   overstated, Unsupported, or an open Frame line) never goes out as a result. Cut it
   and everything that rests on it, or hold the whole deliverable if the rest doesn't
   stand without it. A cut changes the file, so re-run step 4 and one more verifier
   round on the cut version, inside the cap. That round checks only that what remains
   is still true and not misleading. If it isn't CLEAR, hold the whole deliverable. Tell
   the requester what you cut and why. The wrong figure itself appears only as the
   verifier's finding, or marked open in the unverified draft you show the requester at
   the cap. It never appears as a result, and nothing unverified is posted onward or
   sent under anyone's name.
7. **Deliver with a receipt and a one-line stamp.** Run
   `check_claims.py receipt verify-r<N>.md claims.json <deliverable> [<notes>]` first,
   naming every verified file. PASS means
   the verifier's report covers these exact bytes — deliverable(s), ledger, and every
   declared `"code"` and `"diagnostics"` file — with a clean verdict; any later edit
   sends you back to step 6, except the voice pass below. Put the stamp in your message to the requester, not inside
   the verified file (that would change its bytes). The stamp says what ran, who
   checked, and what wasn't checked:
   > Verified: ledger PASS (41 numbers, 3 relations), CSV reproduces exactly; checked
   > by <verifier model id> at high effort in a fresh Codex session, CLEAR after 2 rounds. Not checked: store
   > shelf stock.

   Name the verifier's actual model and reasoning effort, from its output header or the
   peer's own report, never from memory. If the verifier turned out to be the author's
   own family (quota fallback, no CLI), say "same-family check". A round past the cap
   is named in the stamp with the person's words that allowed it (`receipt` prints
   them). A voiced message's stamp adds "voiced after verification, numbers unchanged".

   The message carries the verified file and the stamp, nothing new. Caveats, open
   questions and next steps that state a figure, date or fact go in a file before the
   check, and so does any headline or summary you want in the message. When the
   deliverable is for someone other than the requester (a reply they'll post, a deck),
   it holds only what that person receives, so the bytes posted are the bytes verified.
   Notes for the requester alone go in a second file, checked alongside it (one
   `artifact-sha256` line per file), and you paste that file's text into your message
   to the requester. A note left only in a file never reaches them: they read the
   conversation, not this machine. After the receipt, whatever you say about the analysis
   may only paste a verified file, point at one, or ask for a decision it already raises,
   and states no other figure or finding from it; the stamp is the one exception.
   A restated figure can be retyped wrong, and the receipt can't see it. Anything that
   states a figure, comparison or claim from the analysis, in this message or a later
   status post, goes back to step 6.

## Drafts sent under a person's name

A chat message or post you draft for someone to send as themselves: verify first, voice
last.

1. Write the draft in plain language, with its final structure (what leads, what's a
   list), and run the whole loop on it through the receipt. The verifier checks this
   plain draft. Don't apply the person's voice yet, and don't run a voice skill such as
   `slack-humanizer` on it.
2. Then apply the voice to a copy (`final.md`). It changes wording only. Every number,
   date and qualifier ("over", "nearly") stays as the draft shows it, beside the words
   that say what it counts, and every claim the draft makes stays made.
3. For each claim whose anchor text the voice pass reworded, write the final's wording
   in `final-anchors.json` beside the ledger: `{"online_2025": ["99K in 2025"]}`. Then run
   `check_claims.py voice verify-r<N>.md claims.json draft.md final.md --anchors final-anchors.json`.
   It runs the receipt on the draft, then runs `check` on the final against the same
   ledger, with those anchors. Each claim the draft shows must show its own value in
   the final, and every number there must be bound to a claim. Its PASS names the final
   file's SHA-256 and stands in for the receipt. Run it again after any edit to the
   final.
4. Never send the voiced text back to the verifier. A `voice` FAIL is fixed in the
   final text, or in an anchor that copied it wrong. It is not a verifier round. If the
   change was intended (a different rounding, a new number or claim), it isn't a voice
   change: make it in the draft and run it through step 6, inside the cap.

A draft stopped at the cap has no receipt, so it gets no voice pass. Show the person the
plain draft with its open findings marked.

## Domain checks

Beyond the core frame and ledger checks, load **only** the section(s) of
[references/domain-checks.md](references/domain-checks.md) matching the deliverable —
once while building it, and again as the verifier:

- **Quick numbers, extracts & cross-system pulls** (Section 1): row caps, sampling,
  RBAC/RLS invisibility, ETL freshness lag, cross-system join drop rates.
- **A/B tests & experimentation readouts** (Section 2): SRM, randomization vs analysis
  unit, peeking & multiple comparisons, post-treatment selection (ITT), A/A balance &
  single-whale outliers, MDE/CI on nulls, novelty/carryover/SUTVA.
- **Analytics insights, driver trees & root-cause** (Section 3): Simpson's paradox &
  mix shift, calendar/selling-day normalization, right-censoring & survivorship,
  bridge-to-100%, baseline selection.
- **dbt, LookML & semantic-layer changes** (Section 4): join fanout & `primary_key`,
  ratio-of-sums, compiled SQL, incremental vs full-refresh drift, prod-vs-dev or
  source-to-mart reconciliation, timezones, downstream blast radius.
- **ML, forecasting, tuning & modeling bakeoffs** (Section 5): code & run-log treatment
  fidelity, training-matrix health telemetry, acceptance gates as `ask.choices`,
  zero-refit calibration/stacking check, negative-result search-space proof.
- **Charts, slides, dashboards & financial/sizing models** (Section 6): visual-vs-text
  sync, rendered-image inspection, unit consistency, hardcoded overrides, fixed/step
  costs, sensitivity bands.
- **Qualitative synthesis & competitive/external research** (Section 7): unique-entity
  deduplication, corpus denominator & selection bias, official-doc check for absences.

## Negative conclusions and post-verification distillation

- **Negative conclusions ("X doesn't work", "no harm", "competitor lacks Y"):** state
  the exact space tested (population, window, features, hyperparameters, MDE/CI, or
  official docs checked). Separate what was **ruled out under fair evaluation** from what
  **failed in one configuration, was crippled by a bug or constraint, or was not yet
  properly tested**.
- **Memory, wiki pages & decision-steering summaries:** distilling verified findings into
  shared memory (`memory/`), wiki pages, recaps, or advice against follow-up work is in
  scope. Summaries that outlive a thread must preserve the verified scope bounds (period,
  population, cutoff), material caveats, and any passing or untested alternatives rather
  than flattening a scoped result into unqualified dogma. Consistent with Step 7,
  rewritten or distilled findings written to `memory/`, a wiki, or a recap always require
  independent verification and a receipt covering the new file — even when the summary
  preserves scope and caveats — because any restatement can introduce retyping or framing
  errors the prior receipt cannot see.

## Writing rules

The check can't see these.

- Name the measure and its basis wherever a number could be read two ways: retail
  sales or shipments to the retailer, product sales or product plus shipping.
- Name the period and population beside the headline, and the reference's reading
  when yours differs.
- Name the unit you counted: accounts, orders or appointments. Say "people" only if
  you deduplicated people.
- Give the exact cutoff (date, time, timezone) and flag partial periods.
- Don't use descriptions you can't source ("owner-run", "a big part of the business").

## Limits

Say these plainly when they apply. The script catches numbers with no source, values
retyped or rounded away from their file, displays that overstate their source, sums
that don't hold, dropped rows, queries that don't reproduce, missing or modified
`"code"` or `"diagnostics"` files on declared sources, quantities hidden in exemptions,
query cutoffs without a timezone, undated or old evidence and exact API/BI row-cap
counts or unscannable CSVs (as warnings), and files edited after verification. It lists strong wording without a claim
but can't judge it. `voice` holds the final to the ledger as `check` holds the draft: a
number changed, dropped or added, shown beside another claim's anchor, or shown in
another form (precision, qualifier, currency, its row's year), fails. It
trusts the anchors you give it, so read that each reworded anchor still says what the
draft's did: a changed unit word ("accounts" to "people"), a reworded text claim or a
dropped hedge ("about", "so far") passes it. The round cap counts the `verify-r<N>.md`
reports and the round log in the ledger's folder, so deleting or moving reports, or
starting a new folder, defeats it. The receipt covers the file, not
lines added around it when you send. It can't catch wrong evidence (a
miscounted menu), a true number in a false sentence, wrong unit words, or stale facts
about people and places. Nor can it tell whether you measured the right thing: it
checks that `ask` is filled in, that the reference is shown and that an alternative
which flips the headline is shown and reads a cell of its own, but not that the choices
listed are all of them, the alternatives the reasonable ones, or that cell the real
rerun. Those are the verifier's job. Enforcement is
instruction-only beyond what the scripts refuse, and a receipt shows what a verifier
wrote, not who wrote it, so a human should still see the stamp before anything leaves.
