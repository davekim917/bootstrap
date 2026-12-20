# Domain checks

Load **only** the section(s) matching the deliverable. A plain count query does not need
the experimentation or modeling sections; an A/B readout does not need LookML. Authors
use the matching section while producing the data and filling `claims.json`; verifiers
use it at Step 11b of [verifier-brief.md](verifier-brief.md).

| Section | Load when the deliverable is… |
|---|---|
| [1. Quick numbers, extracts & cross-system pulls](#1-quick-numbers-extracts--cross-system-pulls) | An ad-hoc count, BI/API export, warehouse pull, or cross-system join |
| [2. A/B tests & experimentation readouts](#2-ab-tests--experimentation-readouts) | A randomized test, holdout readout, or launch/ship recommendation |
| [3. Analytics insights, driver trees & root-cause](#3-analytics-insights-driver-trees--root-cause) | A metric deep dive, variance bridge, cohort read, or root-cause memo |
| [4. dbt, LookML & semantic-layer changes](#4-dbt-lookml--semantic-layer-changes) | A dbt model, LookML explore/view/measure, or semantic-layer edit |
| [5. ML, forecasting, tuning & modeling bakeoffs](#5-ml-forecasting-tuning--modeling-bakeoffs) | A model comparison, forecast evaluation, feature screen, or tuning run |
| [6. Charts, slides, dashboards & financial/sizing models](#6-charts-slides-dashboards--financialsizing-models) | A chart, deck, dashboard, spreadsheet, pricing/ROI, or market-sizing model |
| [7. Qualitative synthesis & competitive/external research](#7-qualitative-synthesis--competitiveexternal-research) | Ticket/interview synthesis, survey readout, or competitive feature matrix |

---

## 1. Quick numbers, extracts & cross-system pulls

- **Silent API and BI row caps.** Explore exports and paginated APIs routinely truncate
  silently at round limits (`500`, `1,000`, `5,000`, `10,000`, `50,000`, `100,000` rows).
  Check whether the export hit a cap, whether a `truncated` or `next_page` flag was left
  unread, and confirm the full count with `COUNT(*)` or complete pagination.
  `check_claims.py check` always emits `WARN truncation` on any CSV source with one of
  those exact row counts (or a CSV that could not be scanned); the warning stays visible
  for the verifier to confirm against pagination metadata or an independent total count.
- **Analytics sampling.** Product and web analytics tools (such as GA4 or Mixpanel) can
  silently sample high-cardinality or long-window queries. Check response metadata for
  sampling or thresholding flags; presenting a sampled estimate as an exact count is
  Blocking unless the sampling rate is stated or the metric is re-pulled unsampled from raw
  event tables.
- **RBAC and RLS silent invisibility.** Row-level security, scoped API keys, or
  read-only warehouse roles can return `0` rows or a partial subset without raising an
  error. Zero rows from a restricted credential is not evidence that none exist — verify
  role scope before stating a global total or an absence.
- **ETL and pipeline freshness lag.** A query run at `17:00` may still read yesterday's
  batch or a stalled incremental table. Check `MAX(updated_at)` or `MAX(event_ts)` in
  the underlying table, not only the query's wall-clock run time, and report the data's
  true high-water mark when they differ.
- **Cross-system joins.** Joins across CRM, billing, fulfillment, and product tables
  fail silently on mismatched identity keys (email vs account ID vs workspace ID,
  multi-account users), status semantics (canceled, refunded, test, or soft-deleted
  records), mixed local currencies without FX conversion, and UTC vs local-date
  boundaries. Always measure and report the unmatched-key drop rate on both sides of the
  join, and check whether `LEFT JOIN` vs `INNER JOIN` changes the headline.

---

## 2. A/B tests & experimentation readouts

- **Sample Ratio Mismatch (SRM).** Run a chi-square goodness-of-fit test on observed vs
  expected variant assignments before reading any metric. An SRM (for example
  `p < 0.001` on a 50/50 split) points to broken bucketing, redirect/bot filtering
  asymmetry, or logging loss — treatment effects are invalid until the cause is isolated.
- **Randomization unit vs analysis unit mismatch.** Randomizing by user, account, or
  store while running a session-level or order-level test treats correlated observations
  as independent and shrinks standard errors, fabricating significance. Aggregate to the
  randomization unit or use cluster-robust / delta-method standard errors.
- **Peeking, sequential testing & multiple comparisons.** Stopping early because `p`
  dipped below `0.05` without a pre-committed sequential boundary (group-sequential or
  always-valid p-values) inflates false positives. Scanning dozens of metrics or
  segments and spotlighting one `p < 0.05` slice without multiple-testing correction
  (Bonferroni or Benjamini-Hochberg FDR) or pre-registration, presented as a
  confirmed effect, is Blocking; label it exploratory.
- **Post-treatment selection bias (ITT vs per-protocol).** Filtering to users who
  completed a post-assignment action (reached a downstream step, opened the modal,
  clicked, upgraded) breaks randomization whenever treatment changes who reaches that
  step. Lead with **intent-to-treat (ITT) across all randomized / assigned units** as the
  primary denominator. Treat exposed-only, triggered, or per-protocol slices as secondary
  diagnostics only — restricting to exposed units whenever treatment can affect exposure
  reintroduces selection bias — and show the exposure or selection rate by arm beside any
  such cut.
- **Pre-period (A/A) balance & single-whale outlier sensitivity.** Check pre-experiment
  balance on the primary metric across variants (or adjust with CUPED / diff-in-diff).
  For heavy-tailed metrics (revenue, spend, order count), test winsorizing or excluding
  the top 1–5 accounts: a lift that flips sign or loses significance without one outlier
  is not a broad treatment effect.
- **Underpowered nulls ("no harm" / "flat").** A non-significant p-value is not evidence
  of zero effect. Before claiming "no harm" or "no impact", report the minimum
  detectable effect (MDE) and the 95% confidence interval so the reader can see whether
  a material drop still fits inside the interval.
- **Novelty, carryover & cannibalization (SUTVA).** Check whether the lift decays after
  week 1 (novelty), whether returning units carry prior treatment exposure (carryover),
  and whether gains on the treated surface or SKU cannibalized an untreated surface or
  shared inventory (SUTVA violation — check global/ecosystem metrics alongside local
  ones).

---

## 3. Analytics insights, driver trees & root-cause

- **Simpson's paradox & mix-shift vs rate decomposition.** An aggregate rate can fall
  while every segment's rate rises (or the reverse) when volume shifts across segments
  with different baselines (channel, region, device, plan tier). Decompose any headline
  rate change into **within-segment rate change** vs **mix shift** before diagnosing a
  behavioral drop.
- **Partial-period, calendar, selling-day & holiday normalization.** Comparing a 28-day
  month to a 31-day month, a month with 5 Fridays to one with 4, a shifting holiday
  (Easter, Lunar New Year, Thanksgiving week), or an open period-to-date against a full
  prior period manufactures false swings. Normalize by selling days or align exact
  elapsed days and day-of-week composition.
- **Cohort right-censoring & survivorship bias.** Recent cohorts have had less elapsed
  time to convert, renew, or churn — restrict any `N`-day retention or conversion rate
  to cohorts that have matured past `N` days. Filtering to currently active accounts,
  retained users, or surviving stores drops the failures that answer the question
  (survivorship bias).
- **Bridge-to-100% rule.** Before naming any factor "the driver" or "the main cause" of
  a variance (for example, `-$400K` MoM), build an additive bridge showing the exact
  share of total variance each factor explains plus the unexplained residual. Calling a
  factor "the driver" when it explains a small slice and most of the move sits in the
  residual is Blocking.
- **Baseline cherry-picking.** Anchoring a trend to an anomalous spike or trough (an
  outage week, a one-off promo, a launch blip) exaggerates the delta. Record baseline
  choice in `ask.choices` and check whether the direction holds against the reference or
  steady-state baseline (YoY, trailing average, pre-promo period).

---

## 4. dbt, LookML & semantic-layer changes

- **LookML join cardinality & `primary_key` integrity.** Check `relationship:` on
  every join (`many_to_one`, `one_to_many`, `many_to_many`). Marking a one-to-many join
  as `many_to_one` silently fans out rows and inflates sums. Check `primary_key: yes` on
  every joined view: a non-unique primary key corrupts symmetric aggregates, causing
  `SUM DISTINCT` hashes to drop collisions or double-count.
- **LookML ratios, hidden filters & PDT lag.** A ratio measure built as `type: average`
  over row-level ratios produces an average of ratios instead of a ratio of sums; use
  `type: number` dividing aggregated `sum` measures (guarded with `NULLIF(..., 0)`).
  Inspect `always_filter`, `conditionally_filter`, `access_filter`, and PDT rebuild
  triggers/lag so hidden filters or stale derived tables do not skew comparisons.
- **Verify compiled SQL, not just `.lkml`.** Inspect the SQL actually generated by the
  explore or SQL Runner, not only the `.lkml` diff: refinements, `extends`,
  `sql_always_where`, and symmetric-aggregate rewrites only become visible in compiled
  SQL.
- **dbt incremental vs `--full-refresh` drift.** Prove that an incremental build matches
  `--full-refresh`. Check the three standard failure modes: late-arriving facts missed by
  a tight lookback watermark, soft deletes or status reversals in upstream tables never
  removed or updated in the incremental target, and a non-unique `unique_key` producing
  merge duplicates or nondeterministic overwrites.
- **Prod-vs-dev (or source-to-mart) reconciliation table.** When a dbt or LookML change
  modifies an existing model or metric that has a production counterpart, include a
  prod-vs-dev diff across three windows — **historical** (closed periods, which must
  match unless an intentional backfill or bugfix is bridged), **recent closed**, and
  **current open** — showing row counts and headline metrics side by side. For a
  brand-new model or metric with no production counterpart, include a source-to-mart
  reconciliation against upstream raw tables instead, verifying grain, row counts, and
  control sums (and explaining any intentional filters or exclusions). If reconciliation
  proof is missing, hold only the specific claims that depend on it.
- **Timezone and `CURRENT_DATE()` alignment.** Mixing UTC warehouse timestamps with a
  local-timezone `CURRENT_DATE()` or BI report timezone shifts boundary-day rows across
  periods. Confirm date truncations and cutoffs share one timezone with the reference
  metric.
- **Downstream consumer blast radius.** Before changing a model's grain, column types,
  nullability, or default filters, check downstream dbt models, Looker explores/tiles,
  scheduled alerts, and ML feature pipelines that read it.

---

## 5. ML, forecasting, tuning & modeling bakeoffs

- **Treatment fidelity (read code and run logs, never only frozen outputs).** Clean CSVs
  or Parquets can hide a broken run. List the training/evaluation script(s) in the
  source's `"code"` field and run-health output in `"diagnostics"`, and verify in code
  and logs:
  - *No silent fallback:* the intended model, library, or solver actually ran (no silent
    `except ImportError` fallback, skipped GPU path, or ignored config flag).
  - *Claimed features and IDs reach the matrix:* new features, entity IDs, or embeddings
    survived joins, column selection, and NaN filtering instead of being dropped or
    zero-filled.
  - *Inference mode & leakage:* `.eval()` vs `.train()` (dropout, batch norm) is set
    correctly, scalers/encoders/target encodings are fit on train folds only, and target
    transforms and inverse-transforms match across candidates.
  - *Apples-to-apples compute and thread budgets:* candidates share the same training
    windows, validation splits, hyperparameter/wall-clock budgets, seeds, and thread
    limits — or any asymmetry is recorded in `ask.choices`.
  - *Copy-paste and key bugs:* dictionary keys, column alignments, class/horizon labels,
    and metric weights (row-weighted vs entity-weighted vs horizon-weighted) match across
    every candidate.
- **Training-matrix health telemetry.** Inspect (and bind via `"diagnostics"`) before
  interpreting model metrics:
  - *Target distribution & ratio extremes:* quantiles, zeros, negatives, and
    floating-point dust (`1e-12` denominators blowing up ratios, MAPE, or SMAPE).
  - *Per-feature NaN and constant/zero-variance rates* in both train and holdout splits.
  - *Feature cardinality vs unique time periods (timestamp fingerprinting):* a feature
    whose cardinality mirrors unique dates or weeks lets models memorize calendar time
    instead of learning generalizable signal, failing out-of-time.
  - *Train-vs-test feature-target correlation sign flips:* a high-importance feature
    whose correlation with the target reverses sign between train and validation flags
    leakage, regime shift, or misaligned keys.
- **Challenge author-defined acceptance gates as `ask.choices`.** Hard `|bias|` floors,
  single-feature inclusion hurdles, one-at-a-time greedy feature screens, or custom
  pass/fail gates invented by the author can decide the winner and belong in
  `ask.choices`. Watch for:
  - *Noise-floor traps:* a threshold tighter than fold-to-fold sampling variance rejects
    strong candidates on random noise.
  - *Two-wrongs-cancel lock-in:* a baseline whose opposing errors (e.g. over-predicting
    peak weeks and under-predicting off-peak weeks) average near zero can pass a global
    `|bias|` gate while being worse everywhere, blocking a better model whose remaining
    bias becomes visible once one error is fixed.
  - *Greedy screen blindness:* one-at-a-time screens discard complementary feature pairs
    (for example, level + seasonality or numerator + denominator) that only help jointly.
- **Zero-refit counterfactual check before rejecting an accurate model.** Before
  discarding a candidate that wins on accuracy (MAE, RMSE, pinball loss, log-loss)
  because it misses a bias, calibration, or coherence gate, test zero-refit post-hoc
  fixes on cached predictions — additive/multiplicative bias calibration, hierarchical
  reconciliation, Platt/isotonic calibration, or simple blending/stacking with the
  baseline. **Never fit and score a calibration or bias adjustment on the same validation
  rows**: an additive shift zeros mean bias in-sample by construction. Fit the post-hoc
  step strictly on earlier or out-of-fold predictions and score it **out-of-sample** on
  held-out rows (or via cross-fitting / expanding-origin splits). Rejecting a more
  accurate model when properly out-of-sample post-processing resolves its gate failure is
  an incomplete bakeoff.
- **Negative-result burden of proof ("X doesn't work").** Ruling out a model family,
  feature group, or signal requires a higher bar than a positive result. State the exact
  search space tested (features, hyperparameters, horizons, preprocessing, sample size)
  and distinguish **"ruled out under fair evaluation"** from **"failed in this
  configuration / not yet properly tested"** (crippled by a bug, untuned defaults,
  missing interactions, or insufficient data).

---

## 6. Charts, slides, dashboards & financial/sizing models

- **Visual-vs-text sync.** Every chart, slide graphic, and dashboard tile must be built
  from the same verified source file as the prose and re-rendered after every fix round.
  Hand-retyped chart series or unrefreshed screenshots after a fix round are Blocking.
- **Visual inspection of rendered outputs.** The verifier inspects the rendered chart or
  slide image itself, not only the plotting script, checking for:
  - truncated or non-zero y-axes on bar/area charts that exaggerate small differences;
  - dual-axis scale manipulation that manufactures visual correlation;
  - swapped legend labels, colors, or series ordering against the source columns;
  - clipped labels, mismatched units, or date cutoffs that disagree with the headline.
- **Spreadsheets & cost/pricing/ROI/sizing models.**
  - *Unit consistency:* check monthly vs annual, per-seat vs per-account vs per-unit,
    cold-start vs warm/steady-state rates, one-time vs recurring costs, and currency/tax
    basis across every tab and formula.
  - *Hardcoded overrides inside formula ranges:* scan formula rows and columns for cells
    silently overwritten with typed constants, which break sensitivity recalculations and
    hide stale numbers.
  - *Omitted fixed or step costs:* check for tier cliffs, minimum commitments,
    implementation or migration costs, headcount/support steps, and infrastructure
    overhead as volume scales.
  - *Sensitivity band:* whenever the go/no-go decision, payback period, or ROI flips sign
    within reasonable bounds of a key assumption (adoption, churn, utilization, price,
    margin), display the sensitivity table or band beside the base case — a point
    estimate that hides a decision-flipping assumption is Blocking.

---

## 7. Qualitative synthesis & competitive/external research

- **Unique-entity deduplication.** Mentions, support tickets, call quotes, or forum
  posts are not unique customers or accounts. One vocal account filing 14 tickets is 1
  account, not 14 — deduplicate to the entity named in the claim ("accounts", "users",
  "respondents") and state both counts if mention volume is also shown.
- **Explicit corpus denominator & selection bias.** Name the exact corpus searched, its
  size (`N`), date window, and how items entered it (inbound support escalations,
  churned-customer calls, opt-in survey, public reviews). Generalizing a biased slice to
  "customers" without the denominator and selection caveat is Blocking.
- **Absence claims ("competitor lacks X", "no vendor supports Y").** Proving a negative
  requires checking current **official** product documentation, API references, pricing
  matrices, and recent changelogs today — never model memory, dated press, or
  third-party comparison blogs. Cite the exact official pages and retrieval date; if not
  exhaustive, write "not documented in `<official docs>` checked on `<date>`".
