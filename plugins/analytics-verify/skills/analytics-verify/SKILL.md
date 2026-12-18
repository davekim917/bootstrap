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

- **Full loop (default):** any such claim someone may forward, publish or act on,
  including a chat answer.
- **Exploratory:** only when the requester is exploring and nothing will be forwarded
  or decided yet. Run the ledger check if you show numbers, and end with: "Exploratory,
  not verified. Ask for a check before using these numbers."

If you're unsure which loop a data claim needs, use the full loop.

## Author loop

1. **Pin down the question before any query, and state it as the frame.** The
   deliverable opens with a frame: the question in the requester's own words (figures as
   digits; the exact wording stays in the ledger's `ask.request`), then the
   measure, the population and the period that answer it. Write the frame and proceed.
   Don't wait for the requester to confirm it. The verifier checks the work against this
   frame, and raises a frame finding only when it doesn't answer the question asked. When
   the requester set the frame themselves, quote it and say so. Fill in the ledger's `ask` to match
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
     request leaves one open, use the reference's convention. When only the requester can
     decide it, pick a reading, put it in the frame, and send the question in the thread
     with a figure-free @-mention (step 6), but don't wait for the answer. A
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
   python3 -B <skill-dir>/scripts/check_claims.py check claims.json report.md
   python3 -B <skill-dir>/scripts/check_claims.py labels claims.json report.md
   python3 -B <skill-dir>/scripts/check_claims.py reproduce delivered.csv rerun.csv --key Year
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

   **Draft first, for the operator's own question.** Only when every one of these holds: the
   operator (the owner of this install) has opted in, in your instructions (for example
   "analytics-verify: draft first for me"); the operator asked the question; the conversation is a
   direct message between you and that operator, or a thread inside it, and nothing else: not
   a channel or a channel thread, even one where the operator is the only member, since anyone
   added later reads it; and the deliverable is a chat answer for the operator alone, not text
   for them to post or forward. If any of these is uncertain, or anything you were told
   about who can read the conversation disagrees, send only the verified version. Then, once this step passes in full, post the deliverable once, as text
   in the message itself, with the first line "Draft, numbers still being checked:". Never as
   an attachment, a PDF, a CSV or a link to a file, and never written to memory or a wiki.
   Post no other draft. When the loop ends, send the verified version exactly as step 7 says,
   opening with the one line "Verified: this replaces the draft above." and restating no
   figure from the draft. If the verifier can't be reached and you start retrying, or the
   loop ends in "Not sent", post at once, with no figure, that the draft above is unverified
   and should not be used. This draft and these lines are the only sends allowed before a
   receipt.

5. **Get an independent verifier.** Before every verifier run, first, re-check and retry
   alike, run `python3 -B <skill-dir>/scripts/check_claims.py round claims.json` (`verify`,
   below, runs it for you). It numbers
   the round and names the report the verifier writes (never an existing one). The
   round number is for your own log: verification is silent to the person, apart from the draft step 4 allows and its follow-up lines, so post
   nothing about a round. Keep one
   folder per deliverable for every round: its ledger, reports and `changed` output;
   never per-round subfolders. A revision the requester asks for after a send is a new
   deliverable in a new folder. Use the first of these verifiers you have:
   1. a fresh session of a different model family from the author's, that can reach
      the same data. From a Claude agent, that's `codex exec -m sol`, run only through `verify`
      (below), which takes the model, effort, service tier, sandbox and deadline from
      `<skill-dir>/verifier.json`. Its `model` is named because Codex's own default can be
      a small tier, which is not a verifier. `sol` is for NanoClaw's `codex`, which resolves
      family words to the current id (its first lines carry `nanoclaw-codex-rotation-shim`).
      With any other `codex`, put the lowest-`priority` listed `-sol` slug from
      `codex debug models --bundled` (the jq command in the workflow plugin's
      cross-model contract) in verifier.json's `model` before the run, never a bare `sol`; if
      there is none, use the next verifier below. Reviewing work another family wrote (a Codex peer's draft), it's a
      fresh-context subagent of your own model, at `<effort>`. Don't use `claude -p`:
      inside an agent container it fails with "Not logged in";
   2. a fresh-context subagent of the author's own family. Call it a same-family check
      in the stamp.

   `<effort>` is the `effort` in `<skill-dir>/verifier.json`. `verify` passes it to Codex;
   give a subagent verifier the same effort explicitly, since left unset it runs at its
   own default, not the one this file sets.

   Give it the deliverable, the ledger, the original request with its source material
   (the thread or transcript itself, not your summary of it), and
   [references/verifier-brief.md](references/verifier-brief.md). `verify` puts the brief
   first and your `--notes` file after it; for a subagent, paste the brief yourself. Notes
   of your own go after the brief, never in place of it. Don't give it
   your research files or conclusions: those are the blind spots it is there to avoid.

   Run the Codex verifier with one blocking call, in the foreground with a 60-minute
   (`3600000` ms) shell timeout:
   ```
   python3 -B <skill-dir>/scripts/check_claims.py verify claims.json <deliverable>... --notes <path to your notes for the verifier> --author-family <anthropic|openai|google|other> [--cut]
   ```
   Every positional file after the ledger is a deliverable the receipt hashes. `verify`
   starts the round, hands Codex the brief and your notes on stdin (your model family sets
   the verifier's `family:` line), returns when the
   verifier's turn ends (even if its process lingers), stops everything the verifier
   started, and prints the verdict and the receipt. Exit 3 means the verifier ended
   without a report (the log's last lines say why), exit 4 means verifier.json's
   `deadline_minutes` passed and the verifier was stopped, and an exit above 128 means a
   signal stopped it. None of these is a pass. The verifier works in the deliverable's folder (`-C`) with verifier.json's
   `sandbox` (`workspace-write`), or its `container_sandbox` (`danger-full-access`) inside a
   NanoClaw agent container (`NANOCLAW_ASSISTANT_NAME` set and `/.dockerenv` present), where the container is the boundary and the verifier needs
   the author's data access. Cleanup stops the verifier's process group and every
   descendant it saw while polling (signalled through a pidfd, so a reused pid is never hit; without pidfd support they are named, not signalled); a tool that detaches and is orphaned between two polls can
   escape it. A `verify` killed outright (SIGKILL) cannot stop
   its verifier, which runs to its own end; its report stays at `verify-r<N>.draft.md`
   (`verify-r<N>.resumed.draft.md` when it continued a session),
   which no receipt accepts (a run that wrote one cannot be marked unreachable), and that start still counts.
   Never start the verifier in the background, and never poll for it with `sleep`,
   `pgrep` or a loop: a `pgrep -f` pattern matches the polling shell's own command line,
   so the loop runs to its cap after the report has landed. If your shell moves the call
   to the background anyway, wait for its completion notice. 30 minutes in is still
   healthy. A verifier that answers later (a background
   subagent) gets the same 60-minute deadline and a wake you arm before you wait (`wait`
   or `continue_work`). If you can't arm the wake, or the deadline passes with no report,
   treat that start as unreachable, below. No path stops without the figure-free
   "Not sent" @-mention. The stamp names the model and effort from the run's output:
   `verify` prints the `model:` and `reasoning effort:` lines `codex exec` writes first. A subagent's
   settings can override what you asked for, so take its model and effort from the
   `verifier:` line of its own report, not from your request.

   A same-family round can't clear a Frame that a cross-family round left open (the
   receipt refuses it). When the verifier can't be reached (after `codex-exec`'s
   fallback account, or a missed deadline above), run `round --unreachable <report>`,
   naming the report that start was given: it doesn't count against the budget. Retry
   silently: post nothing to the requester (after a draft, only step 4's line that it is
   unverified), schedule the retry yourself (`wait` or
   `continue_work`, at most three retries over about an hour), and carry on with other
   work. If you can't schedule the retry, or the retries run out (`round` prints END),
   post the figure-free "Not sent: blocked by" the unreachable verifier, with an
   @-mention, and close.
6. **Fix in one pass.** Change only what the findings name. When a finding's Fix gives
   exact replacement text, use it, or say in your note to the verifier why not; either
   way the next round checks it. A new sentence or number goes into the ledger first. Re-run step 4, then send the verifier what changed:
   ```
   python3 -B <skill-dir>/scripts/check_claims.py changed old.md new.md --old-ledger old.json --new-ledger claims.json
   ```
   Pass `--old-report verify-r<N>.md` if the prior report isn't named `verify-r<N>.md`
   beside `old.json`, or when multiple reports match `old.md` and `old.json`; `changed`
   validates the prior report against both `old.md` and `old.json` and compares declared
   `"code"` and `"diagnostics"` SHA-256 digests against it so in-place edits cannot skip
   domain review.
   It re-checks those lines, evidence files, and claims, then the whole final file; run it
   once per changed file. Run another round while any finding is open, cosmetic wording
   included: nothing with figures goes out until a round is CLEAR, except the draft step 4
   allows. Re-checks continue the verifier's own session while findings are open, so it
   reuses what it already established; the round that clears is always a fresh verifier,
   which `verify` runs for you (a resumed round that ends CLEAR exits 1, and the next
   `verify` runs fresh to confirm). A cut round always starts fresh. Pass `--fresh` only
   if the session is lost. A number that
   moved only because live data refreshed is drift to report, not a finding.

   Each deliverable gets ten verifier rounds, counted from the round log alone and never
   reset. Every start counts, a timeout included, except one the verifier never ran
   because it couldn't be reached (step 5, `round --unreachable`). The count is a cost
   guard, not the gate: a deliverable moved to a new folder starts a new count, and
   `receipt` still decides every send. When the same defect comes back twice, split
   out the verified work or redesign the analysis rather than patch it again. Nothing in
   this loop waits on anyone, and no status line says it does.

   When round 9 doesn't end CLEAR, `round` makes round 10 the cut round. You can make
   any round the cut round sooner with `round --cut`. To cut, remove every claim with an
   open finding and everything that rests on it, re-run step 4, and run the cut round,
   which checks only that what remains is still true and not misleading. Every cut, for
   any reason, goes through this one gate:
   - **A receipt PASS**, and what is left still answers the request: send it. Tell the
     requester what you cut and why; the wrong figure itself appears only as the
     verifier's finding, never as a result.
   - **Anything else**, or nothing verified stands on its own, or what is left answers
     the request only partly: post the requester at once, with an @-mention and no
     figure, "Not sent: blocked by" and what blocks it, and close the deliverable.
     `round` prints this as END if you call it again.

   When a claim rests on a choice only the requester can make (a business definition, a
   measure or period only they can settle), ask them in the thread with an @-mention.
   The question carries no figure and no finding, only the choice. Don't wait for the
   reply. Check the claim under each reading the choice allows. If they agree, state one
   reading in the frame and keep the claim. If they differ and the deliverable leads with
   each, each verified (step 1), keep it. Otherwise cut it, and send the rest only through
   the gate above, where the cut round checks what is left against the original request.
   Their answer starts a new check of that claim.

   When `round` exits 2 (its log can't be read as it wrote it), post the figure-free
   "Not sent: blocked by" alert naming the error, and close the deliverable.
7. **Deliver with a receipt and a one-line stamp.** Run
   `python3 -B <skill-dir>/scripts/check_claims.py receipt verify-r<N>.md claims.json <deliverable> [<notes>]` first,
   naming every verified file. PASS means
   the verifier's report covers these exact bytes — deliverable(s), ledger, and every
   declared `"code"` and `"diagnostics"` file — with a clean verdict; any later edit
   sends you back to step 6. Put the stamp in your message to the requester, not inside
   the verified file (that would change its bytes). The stamp says what ran, who
   checked, and what wasn't checked:
   > Verified: ledger PASS (41 numbers, 3 relations), CSV reproduces exactly; checked
   > by <verifier model id> at high effort in a Codex session, CLEAR after 2 rounds. Not checked: store
   > shelf stock.

   Name the verifier's actual model and reasoning effort, from its output header or the
   subagent's own report, never from memory. If the verifier turned out to be the author's
   own family (quota fallback, no CLI), say "same-family check".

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
   one, goes back to step 6.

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
but can't judge it. The receipt covers the file, not
lines added around it when you send. It can't catch wrong evidence (a
miscounted menu), a true number in a false sentence, wrong unit words, or stale facts
about people and places. Nor can it tell whether you measured the right thing: it
checks that `ask` is filled in, that the reference is shown and that an alternative
which flips the headline is shown and reads a cell of its own, but not that the choices
listed are all of them, the alternatives the reasonable ones, or that cell the real
rerun. Those are the verifier's job. Enforcement is
instruction-only, and a receipt shows what a verifier wrote, not who wrote it, so a
human should still see the stamp before anything leaves.
