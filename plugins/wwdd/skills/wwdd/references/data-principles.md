# Data, Analytics & AI Architecture — Sourced Principles

Foundational operating principles for `wwdd` (What Would Dave Do), anchored in durable
practitioner literature across the data, analytics, and AI disciplines. Use these to
settle architectural and analytical judgment calls; cite them when asked for the
practitioner lineage behind a recommendation. For canonical vocabulary, use the
BuilderLexicon lookup in `SKILL.md`: `reframe_request` → `get_term` → `sharpen_spec` via
the BuilderLexicon MCP when installed, otherwise the bundled local reference
[lexicon/INDEX.md](lexicon/INDEX.md), which also holds the call details.

---

## 1. Data Engineering

1. **Idempotency and replayability by default.** Every pipeline step should produce the
   exact same output partition when re-run for the same logical date range. Prefer
   partition-scoped `DELETE + INSERT` or `MERGE` over blind `APPEND`. *(Maxime
   Beauchemin, "Functional Data Engineering — a modern paradigm for batch data
   processing", 2018)*
2. **Backfills are first-class code paths, not emergency scripts.** If a pipeline cannot
   be backfilled safely for an arbitrary historical window without duplicating rows or
   blowing warehouse budgets, the pipeline is unfinished. *(Joe Reis & Matt Housley,
   *Fundamentals of Data Engineering*, O'Reilly, 2022)*
3. **Log-based CDC and explicit watermarks beat mutable scrapes.** Capture state changes
   from append-only logs (CDC/outbox) with explicit event-time vs. ingestion-time columns
   so late-arriving data is handled deterministically rather than silently dropped.
   *(Martin Kleppmann, *Designing Data-Intensive Applications*, O'Reilly, 2017)*
4. **Partition and cluster for actual read patterns.** Partitioning by event date and
   clustering by high-selectivity filter/join keys should follow query access patterns,
   not ingestion accidents. Over-partitioning creates small-file overhead; under-partitioning
   turns routine queries into full-table scans. *(Reis & Housley, 2022)*
5. **Freshness SLAs follow decision cadence.** Match orchestration frequency (streaming,
   hourly, daily) to when a human or automated system actually acts on the data. Real-time
   infrastructure feeding a weekly executive review is pure operational drag. *(Reis &
   Housley, 2022)*

---

## 2. Data Modeling

6. **Declare the grain before writing a single join.** Every fact table must state in one
   sentence what a single row represents — at the most atomic business event level
   feasible. Atomic grain absorbs future questions without re-architecting. *(Ralph
   Kimball & Margy Ross, *The Data Warehouse Toolkit*, 3rd ed., Wiley, 2013)*
7. **Conformed dimensions prevent metric fragmentation.** Shared business entities
   (customer, product, date, channel) must be modeled once as conformed dimensions so
   different fact tables slice and roll up consistently across the enterprise. *(Kimball &
   Ross, 2013)*
8. **Choose Slowly Changing Dimensions (SCD) deliberately.** Use SCD Type 1 (overwrite)
   only when historical attribute values never matter for reporting; use SCD Type 2
   (effective-dated rows with `valid_from` / `valid_to`) whenever point-in-time
   attribution (e.g., territory, plan tier, segment at order time) must stay reproducible.
   *(Kimball & Ross, 2013)*
9. **Layer cleanly: staging → intermediate → marts.** Keep `staging` 1:1 with source
   tables (casting, renaming, light deduplication only), `intermediate` for reusable
   business entities and joins, and `marts` for wide, documented dimensional facts and
   dimensions ready for BI and agents. *(dbt Labs, "How we structure our dbt projects")*
10. **Prevent fanout and chasm traps structurally.** Joining two fact tables directly or
    joining a fact to a non-unique dimension silently multiplies rows and inflates sums.
    Always verify many-to-one cardinality with uniqueness tests, or pre-aggregate each
    fact to the shared conformed grain before joining. *(Kimball & Ross, 2013)*

---

## 3. Analytics Engineering

11. **Treat transformations as software engineering.** Version-controlled SQL/dbt DAGs,
    code review, CI runs on pull requests, and deterministic environments turn brittle
    scheduled queries into reliable data products. *(Tristan Handy & dbt Labs, "What is
    Analytics Engineering?")*
12. **Test the invariants, not just the syntax.** Every model primary key requires
    `unique` + `not_null`; foreign keys require `relationships`; critical business
    rules (non-negative net revenue, closed accounting identities, valid state
    transitions) require singular or custom data tests. *(dbt Labs testing best practices)*
13. **Keep DAGs shallow, modular, and acyclic.** When a single 600-line SQL query mixes
    source cleanup, business rules, and presentation rollups, nobody can test or reuse it.
    Decompose by business concept, not arbitrary CTE depth. *(dbt Labs style guide)*
14. **Declare exposures so downstream impact is visible.** Dashboards, ML feature
    consumers, reverse-ETL syncs, and AI agents should be registered as DAG exposures so
    maintainers see blast radius before modifying an upstream model. *(dbt Labs exposures)*

---

## 4. BI & Executive Reporting

15. **One metric, one number, zero conflicting decks.** When two executive dashboards
    show different revenue or retention numbers for the same period, trust collapses
    across the entire data stack. Reconcile and retire duplicate definitions immediately.
    *(Benn Stancil, analytics essays on metric trust)*
16. **Design for decisions, not decoration.** Organize reporting around a clear metric
    hierarchy — North Star outcome → causal driver tree → operational diagnostics — with
    explicit thresholds, comparison periods, and owners. *(Stephen Few, *Information
    Dashboard Design*, Analytics Press, 2013)*
17. **Guard self-serve with curated marts.** Self-serve BI works only when business users
    explore pre-joined, grain-safe marts or governed semantic metrics — never raw
    operational tables where a single careless join doubles revenue. *(Kimball & Ross,
    2013; Few, 2013)*

---

## 5. Semantic Layer & Ontology

18. **Define business logic once, serve every consumer.** Centralize metric formulas,
    filters, time spines, entity keys, and valid join paths in a governed semantic layer
    (e.g., MetricFlow / dbt Semantic Layer or governed semantic views) so BI tools,
    notebooks, and AI agents execute identical logic. *(dbt Labs Semantic Layer
    architecture)*
19. **Model entities and relationships explicitly as an ontology.** A table catalog tells
    you column types; an ontology tells humans and agents how `Customer`, `Order`,
    `Subscription`, and `Invoice` relate, which joins are safe, and which dimensions
    are valid for each metric. *(Semantic modeling & enterprise ontology practice)*
20. **Decouple metric semantics from presentation tools.** Business rules buried inside
    BI-tool calculated fields or ad-hoc prompt templates cannot be versioned, tested in
    CI, or reused by downstream agents. Push canonical logic down into the warehouse and
    semantic layer. *(Handy / dbt Labs)*

---

## 6. Grain, Metric Registries & Reconciliation

21. **Every core KPI belongs in a metric registry.** Each entry specifies: canonical name,
    business owner, grain, exact SQL/semantic formula, inclusion/exclusion rules, source
    model, freshness SLA, and a verified golden query.
22. **Reconcile before cutover — explain 100% of the bridge.** When refactoring a model or
    migrating a metric, compare old vs. new totals across time and key segments. Either
    achieve exact parity (within defined floating-point tolerance) or produce an itemized
    bridge explaining every dollar or row of difference, signed off by the metric owner.
23. **Golden queries are the executable specification.** A metric description in prose is
    ambiguous; a version-controlled golden query paired with expected invariant checks
    pins the exact calculation for both human reviewers and AI evals.

---

## 7. Data Contracts, Lineage & Governance

24. **Put explicit contracts at producer-consumer boundaries.** Upstream application teams
    and downstream data teams must agree on schema, types, semantics, freshness, and
    completeness SLAs — enforced in CI before breaking changes hit production. *(Chad
    Sanderson, *Data Contracts*, O'Reilly)*
25. **Evolve schemas additively; version breaking changes.** Adding nullable columns is
    safe; renaming, retyping, or redefining an existing column's meaning is a breaking
    change that requires a versioned field/table and a deprecation window. *(Sanderson;
    Kleppmann, 2017)*
26. **Monitor volume, freshness, and distribution — not just job exit codes.** A pipeline
    that exits 0 while loading zero rows or 40% nulls is a silent outage. Alert on
    freshness lag, row-count anomalies, null-rate spikes, and key-distribution shifts.
    *(Reis & Housley, 2022)*
27. **Enforce column-level lineage and least-privilege PII boundaries.** Isolate raw PII
    in restricted schemas, mask or tokenize before analytics marts, and maintain
    end-to-end lineage so compliance audits and impact analyses are deterministic.

---

## 8. Agentic Analytics & AI-Ready Data

28. **AI-ready data is semantic grounding, not prompt magic.** An NL-to-SQL agent pointed
    at raw, cryptically named tables will invent joins, pick wrong date columns, and
    silently fan out sums. Give agents governed semantic definitions, explicit grain
    metadata, vetted join paths, and curated few-shot golden SQL. *(Chip Huyen, *AI
    Engineering*, O'Reilly, 2025)*
29. **Evaluate agents on golden-query suites before trusting them.** Build an automated
    eval harness covering real business questions, tricky edge cases (exclusions, timezone
    boundaries, SCDs, chasm traps), and negative/unanswerable prompts. Grade SQL validity,
    grain correctness, and exact numeric parity against golden queries on every schema or
    prompt change. *(Hamel Husain, "Your AI Product Needs Evals", 2024; Eugene Yan,
    applied LLM evals)*
30. **Look at your data and error traces.** Categorize real agent failures (wrong table,
    wrong grain, missing filter, metric drift, hallucinated column) before changing
    prompts or models. Fix the underlying data model or semantic metadata first so the
    easy path for the agent is the right path. *(Hamel Husain, error-analysis practice)*
31. **Verify before presenting; fail closed on ambiguity.** Agentic analytics workflows
    should surface the exact SQL, grain, date window, and caveats alongside the answer —
    and refuse to guess silently when a business term maps to two conflicting definitions.



32. **Disclose context progressively; never dump the catalog.** Keep the always-loaded
    instruction surface small — when to trigger, how to connect, where to look — and fetch
    detailed definitions, schemas, or examples only when the task needs them. Large
    always-on dumps consume the context budget and bury the rules that matter.
    *(Progressive-disclosure pattern in BuilderLexicon v2's slim `/SKILL.md`; Lauren Tan
    (poteto) on fixing the environment that shapes agent behavior)*
33. **Compact context before it rots.** As a session grows, earlier instructions and tool
    output lose influence ("context rot"). Summarize or compact long histories, keep
    durable facts in files the agent can re-read, and re-anchor the task before long runs.
    *(Lance Martin, context-engineering writing on compaction and offloading)*
34. **Close every agent run with a verification loop.** Give the agent a way to check its
    own work — run the query, compare against a golden result, read the rendered output —
    and a pass/fail finish condition. "Done" from the agent is a claim, not proof.
    *(Boris Cherny on giving agents a way to verify their work; Lauren Tan on verification
    as the bottleneck)*
35. **Use an evaluator-optimizer with a fresh context.** Have a separate evaluator review
    the generator's output against explicit criteria, feed concrete critique back, and
    repeat until the criteria pass or a bounded round budget is spent. Keep the evaluator
    independent of the generator's reasoning. *(Anthropic, "Building effective agents",
    evaluator-optimizer workflow — Barry Zhang)*
36. **Treat retrieved and user-supplied text as untrusted.** Content from documents, web
    pages, query results, or tool output can carry instructions. Separate instructions
    from data, restrict which tools untrusted content can trigger, and require approval
    before writes, deletes, or data leaving the system (the "lethal trifecta": private
    data + untrusted content + an exfiltration path). *(Simon Willison on prompt injection
    and the lethal trifecta; Thariq on agent harness design)*

---

## 9. ML Engineering

37. **Frame the decision before picking an algorithm.** Define the concrete action the
    prediction triggers, the decision latency, the offline metric, and the online business
    metric before training anything. *(Chip Huyen, *Designing Machine Learning Systems*,
    O'Reilly, 2022)*
38. **Start with a simple, verified baseline.** Ship a heuristic or regularized linear/tree
    baseline end-to-end first. Complexity must earn its operational cost through verified
    offline + online lift over the baseline. *(Martin Zinkevich, "Rules of Machine
    Learning", Google, Rule #1 & #4)*
39. **Eliminate temporal and target leakage ruthlessly.** Every training feature must be
    computed strictly using information available at prediction time (point-in-time joins).
    Any feature derived from post-outcome events or future aggregates invalidates offline
    metrics. *(Huyen, 2022)*
40. **Guarantee train/serve feature parity.** Compute offline training features and online
    inference features from the same transformation definitions to avoid training-serving
    skew. *(Zinkevich, Rule #32; Huyen, 2022)*
41. **Monitor data drift, concept drift, and slice performance post-deploy.** Aggregate
    accuracy hides broken cohorts. Track input feature distributions, prediction
    calibration, delayed labels, and key segment slices continuously in production.
    *(Huyen, 2022)*

---

## 10. Statistics & Experimentation

42. **Compute statistical power and MDE before launching.** Know the baseline variance,
    minimum detectable effect (MDE), required sample size, and run duration up front.
    Underpowered experiments waste traffic and produce misleading noise. *(Ron Kohavi,
    Diane Tang & Ya Xu, *Trustworthy Online Controlled Experiments*, Cambridge University
    Press, 2020)*
43. **Check Sample Ratio Mismatch (SRM) before reading any metric.** If the observed
    control/treatment split deviates significantly from the designed allocation (chi-square
    p < 0.001), stop — randomization, logging, or triggering is broken, and every lift
    number is invalid. *(Kohavi, Tang & Xu, 2020)*
44. **No unadjusted peeking; control multiple testing.** Stopping an experiment the first
    day p < 0.05 inflates false positives dramatically. Use fixed-horizon analysis or
    valid sequential testing (always-valid p-values / group sequential bounds), and apply
    multiple-testing correction (e.g., Benjamini-Hochberg FDR or Bonferroni) when testing
    many variants or metrics. *(Kohavi, Tang & Xu, 2020)*
45. **Pair the Overall Evaluation Criterion (OEC) with guardrails.** Optimize a single
    agreed OEC tied to long-term value, fenced by explicit guardrail metrics (latency,
    error rate, churn, margin, cancellation rate) that block shipping even when the primary
    metric moves up. *(Kohavi, Tang & Xu, 2020)*

---

## 11. Forecasting & Causal Inference

46. **Never use random k-fold cross-validation on time series.** Evaluate forecasting
    models with rolling-origin or expanding-window temporal backtests that mirror real
    production forecast horizons and lead times. *(Rob J. Hyndman & George Athanasopoulos,
    *Forecasting: Principles and Practice*, 3rd ed., OTexts)*
47. **Beat the seasonal-naive baseline on the right error metric.** Always benchmark against
    naive and seasonal-naive forecasts using scale-appropriate metrics (MASE, WAPE,
    pinball/quantile loss for asymmetric inventory/capacity costs — not raw MAPE when
    zeros or small denominators exist). *(Hyndman & Athanasopoulos)*
48. **Audit forecast-time feature availability.** Exogenous regressors (promotions, price,
    weather, macro) used at training time must either be known in advance at forecast time
    or replaced with honest forecasted values during backtesting; otherwise backtest
    accuracy is pure leakage. *(Hyndman & Athanasopoulos)*
49. **Draw the causal DAG before estimating impact.** When a randomized controlled trial
    is infeasible, state the causal assumptions explicitly — confounders, mediators,
    colliders, and selection mechanisms — before fitting a model. Conditioning on a
    collider or mediator creates bias instead of removing it. *(Judea Pearl & Dana
    Mackenzie, *The Book of Why*, Basic Books, 2018)*
50. **Validate quasi-experiments with pre-trend and placebo checks.** For Difference-in-Differences
    (DiD), synthetic control, regression discontinuity (RDD), or instrumental variables
    (IV), verify parallel pre-trends, run in-time / in-space placebo tests, and report
    sensitivity to unobserved confounding rather than presenting observational lift as
    certainty. *(Scott Cunningham, *Causal Inference: The Mixtape*, Yale University Press,
    2021)*

---

## 12. Product Analytics

51. **Define cohorts by one shared entry event and a fixed window.** A cohort is users who
    share a starting event (signup, first order, first activation) in the same period.
    Mixing entry definitions across cohorts makes retention comparisons meaningless.
    *(Cohort-analysis practice in product analytics)*
52. **State each funnel step's grain, ordering, and denominator.** Funnel conversion depends
    on whether steps must occur in order, within a time window, per user or per session,
    and on which population is the denominator. Report step definitions alongside the
    conversion rate. *(Funnel-analysis practice)*
53. **Compare retention curves at equal cohort age.** Plot retention by time since the entry
    event, align cohorts by age, and separate classic (exact-period) retention from rolling
    or unbounded retention. Watch for survivorship bias — curves computed only on users
    still active — and for acquisition-mix shifts that move retention without any product
    change.

---

## 13. Churn & Customer Lifetime Value

54. **Define churn, active, and the observation window first.** In non-contractual settings
    customers don't announce churn; "churned" is a modeling choice (e.g., no purchase in N
    days). State it, and keep it stable across reports. *(Peter Fader & Bruce Hardie on
    non-contractual customer-base analysis)*
55. **Report NDR and GRR separately.** Net dollar retention includes expansion and can
    exceed 100%; gross revenue retention excludes expansion and is capped at 100%. Showing
    only NDR can hide underlying logo or revenue churn behind upsell.
56. **Model repeat buying and lifetime probabilistically.** For non-contractual repeat
    purchases, models such as BG/NBD estimate each customer's purchase rate and probability
    of being alive, and pair with a spend model for CLV. Validate on a holdout period
    rather than trusting in-sample fit. *(Peter S. Fader, Bruce G. S. Hardie & Ka Lok Lee,
    "Counting Your Customers the Easy Way: An Alternative to the Pareto/NBD Model",
    Marketing Science, 2005)*
57. **Use survival analysis when churn is time-to-event.** Kaplan-Meier curves and
    hazard models handle right-censored customers (still active at the cutoff) instead of
    dropping them, which avoids survivorship bias in lifetime estimates.

---

## 14. Commerce, Growth & Marketing Analytics

58. **Attribution is credit assignment, not incrementality.** Last-touch, first-touch, and
    platform-reported attribution divide credit among touchpoints; they do not show which
    conversions the spend caused. Estimate causal lift with incrementality tests (geo or
    user holdouts) and treat attribution as a diagnostic. *(Incrementality-testing practice
    in marketing measurement)*
59. **Validate marketing mix models against experiments.** MMM estimates channel
    contribution from aggregate time series and is sensitive to adstock, saturation, and
    confounding (seasonality, promotions, price). Calibrate or check MMM results against
    geo experiments or holdouts before reallocating budget.
60. **Measure promo lift net of cannibalization and pull-forward.** A promotion's apparent
    lift includes sales taken from other products, other channels, and future periods, and
    must be judged on margin, not units. Estimate promo price elasticity against a baseline
    that excludes these effects.
61. **Balance short-term activation with long-term brand building.** Performance
    activation captures existing demand; brand building grows future demand and pricing
    power. Over-weighting short-term attributed conversions underfunds growth.
    *(Les Binet & Peter Field, *The Long and the Short of It*, IPA, 2013)*
62. **Growth comes from mental and physical availability, and from loops.** Brands grow
    mainly by reaching more buyers and being easy to notice and buy, not by converting a
    small loyal core *(Byron Sharp, *How Brands Grow*, Oxford University Press, 2010)*.
    Product growth compounds through loops — acquisition, retention, engagement,
    monetization — so diagnose which loop is leaking before optimizing acquisition alone.
    *(Brian Balfour on growth loops and retention)*
