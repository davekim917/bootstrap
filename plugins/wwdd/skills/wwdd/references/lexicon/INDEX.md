# BuilderLexicon Reference — Index

Lookup mechanics and bundled canonical BuilderLexicon vocabulary for `wwdd`. `SKILL.md`
holds the rule (MCP first, else this local reference); this file holds the how. Vocabulary
comes only from the BuilderLexicon MCP or these files.

## With the BuilderLexicon MCP server (preferred)

1. `ground_prompt({ concepts })` with the 2–5 patterns, failure modes or methods an expert
   would raise for the ask, by their standard names ("fix double counting" → "join fanout",
   "table grain"). Each returned term has its meaning, a Do and an Avoid. Keep the 0–2 that
   fit by meaning and ignore the rest.
2. `get_terms({ slugs })`, only for detail those lines do not give: `implementationNotes`,
   `typicalValues`, `antiPatterns`.
3. `audit_spec({ spec })`, optional, as a keyword check on a finished spec, metric
   definition, or agent design. Verify what it flags.

Use `search_terms({ query, domain?, limit: 8 })` only to search narrowly.

## Without the MCP server (this local reference)

1. Match the task to one or two domains in the routing table below (a task can span
   domains), or start from a symptom shortcut.
2. Open only those domain files and pick the terms whose name, alias, or meaning fits. Each
   entry gives the canonical term, slug, one-line meaning, aliases, and **Do** / **Avoid**
   lines.
3. Never fall back to a CLI, web search, or any other live lookup. If no local term fits,
   say so and use plain language.

## Rules on both paths

- Apply the anti-patterns of each term you keep (Avoid from the MCP, the **Avoid** line
  here) as hard constraints in the call.
- Fetch no more than 8 full terms per task unless auditing a full architecture. Never load
  every domain file into context.
- A lookup sharpens vocabulary; it never replaces inspecting the real data, SQL, or eval
  output.

## Routing table

| Domain file | Use when the task involves |
|---|---|
| [data-engineering.md](data-engineering.md) — Data Engineering | ingestion, CDC, retries, reruns, backfills, late data, orchestration, partitioning, streaming, lakehouse storage formats |
| [data-modeling-architecture.md](data-modeling-architecture.md) — Data Modeling & Architecture | grain, fact and dimension tables, star schema, SCD types, surrogate keys, Data Vault, normalization, snapshots |
| [analytics-engineering.md](analytics-engineering.md) — Analytics Engineering | SQL/dbt models, joins, fanout, deduplication, tests, semantic layer, metric definitions, metric registry |
| [data-governance-contracts-quality.md](data-governance-contracts-quality.md) — Data Governance, Contracts & Quality | data contracts, schema drift, lineage, data quality checks, observability, freshness, PII, access control, catalog |
| [statistics-experimentation-causal.md](statistics-experimentation-causal.md) — Statistics, Experimentation & Causal Inference | A/B tests, power, MDE, p-values, SRM, peeking, multiple comparisons, CUPED, causal inference, DiD, confounders |
| [forecasting-time-series.md](forecasting-time-series.md) — Forecasting & Time Series | forecasts, seasonality, trend, backtesting, rolling origin, forecast error metrics, prediction intervals, hierarchical forecasts |
| [machine-learning-deep-learning.md](machine-learning-deep-learning.md) — Machine Learning & Deep Learning | model training, leakage, train/test splits, class imbalance, thresholds, calibration, drift, feature engineering, embeddings |
| [ai-engineering-llms.md](ai-engineering-llms.md) — AI Engineering & LLMs | LLM prompts, tokens, context windows, RAG, chunking, retrieval, structured output, inference cost and latency |
| [agentic-systems-evals.md](agentic-systems-evals.md) — Agentic Systems & Evals | AI agents, tool calling, harnesses, agent loops, memory, guardrails, prompt injection, evals, LLM-as-judge, NL-to-SQL agents |
| [product-behavior-analytics.md](product-behavior-analytics.md) — Product & Behavior Analytics | events, funnels, sessions, activation, engagement, product retention, growth loops, feature adoption, instrumentation |
| [customer-segmentation-churn-clv.md](customer-segmentation-churn-clv.md) — Customer Segmentation, Churn & CLV | cohorts, churn, retention curves, NDR/GRR, CLV/LTV, RFM, segmentation, survival, BG/NBD |
| [ecommerce-retail-marketing-analytics.md](ecommerce-retail-marketing-analytics.md) — E-commerce, Retail & Marketing Analytics | orders, revenue, margin, inventory, merchandising, attribution, incrementality, MMM, ROAS, MER, CAC, promo lift |

## Symptom shortcuts

Vague or symptom-style asks, mapped to the canonical slugs that usually resolve them:

- "double counting" → `fanout-join` (analytics-engineering), `table-grain` (data-modeling-architecture), `chasm-trap` (analytics-engineering)
- "duplicate rows" → `idempotency` (data-engineering), `qualify-deduplication` (analytics-engineering), `table-grain` (data-modeling-architecture)
- "hallucinating sql" → `semantic-layer` (analytics-engineering), `golden-queries` (analytics-engineering), `schema-linking-text-to-sql` (ai-engineering-llms), `metric-registry` (analytics-engineering)
- "numbers dont match across dashboards" → `metric-registry` (analytics-engineering), `semantic-layer` (analytics-engineering), `metric-drift-bi-sprawl` (analytics-engineering)
- "ai ready warehouse" → `semantic-layer` (analytics-engineering), `metric-registry` (analytics-engineering), `golden-queries` (analytics-engineering), `data-contract` (data-governance-contracts-quality), `ai-data-access-governance` (data-governance-contracts-quality)
- "history changed" → `scd-type-2` (data-modeling-architecture), `bi-temporal-modeling` (data-modeling-architecture), `asof-join` (analytics-engineering)
- "join explosion" → `fanout-join` (analytics-engineering)
- "valid from valid to" → `scd-type-2` (data-modeling-architecture)
- "additivity" → `semi-additive-facts` (data-modeling-architecture)
- "missing late events" → `late-arriving-data` (data-engineering), `incremental-lookback-window` (analytics-engineering), `watermarking` (data-engineering)
- "stale data" → `freshness-sla` (data-engineering), `data-observability-five-pillars` (data-governance-contracts-quality), `volume-anomaly-detection` (data-governance-contracts-quality)
- "reprocess history" → `backfill` (data-engineering), `idempotency` (data-engineering), `time-travel-snapshots` (data-engineering)
- "deleted rows still showing" → `change-data-capture` (data-engineering), `cdc-log-vs-query-polling` (data-engineering), `outbox-pattern` (data-engineering)
- "query too slow" → `partition-pruning` (data-engineering), `clustering-z-ordering` (data-engineering), `query-cost-attribution` (analytics-engineering)
- "upstream schema change broke" → `data-contract` (data-governance-contracts-quality), `breaking-vs-non-breaking-change` (data-governance-contracts-quality), `schema-evolution-compatibility` (data-governance-contracts-quality)
- "debezium" → `change-data-capture` (data-engineering)
- "smape-asymmetry" → `mape-trap-vs-mase-wape` (forecasting-time-series)
- "lost-sales-imputation" → `stockout-censored-demand` (forecasting-time-series)
- "offline-online-parity" → `training-serving-skew` (machine-learning-deep-learning)
- "fsm-guided-generation" → `structured-outputs-constrained` (ai-engineering-llms)
- "bm25-plus-dense" → `rag-chunking-hybrid-search` (ai-engineering-llms)
- "multi-run-consistency" → `pass-at-k-vs-pass-power-k` (agentic-systems-evals)
- "scratchpad-file-offload" → `context-offloading-isolation` (ai-engineering-llms)
- "fader-hardie-clv" → `bg-nbd-buy-til-you-die` (customer-segmentation-churn-clv)
- "persuadables-targeting" → `churn-propensity-vs-uplift` (customer-segmentation-churn-clv)
- "pymc-marketing" → `marketing-mix-modeling-mmm` (ecommerce-retail-marketing-analytics)
- "incremental-roas" → `marginal-roas-vs-blended-roas` (ecommerce-retail-marketing-analytics)
- "only looking at active customers" → `survivorship-bias` (statistics-experimentation-causal), `selection-bias-truncation` (statistics-experimentation-causal)
- "overall rate dropped but every segment improved" → `simpsons-paradox` (statistics-experimentation-causal), `confounding-backdoor-criterion` (statistics-experimentation-causal)
- "ab test" → `statistical-power-mde` (statistics-experimentation-causal), `sample-ratio-mismatch-srm` (statistics-experimentation-causal), `peeking-problem-p-hacking` (statistics-experimentation-causal), `simpsons-paradox` (statistics-experimentation-causal)
- "predict revenue" → `prediction-interval` (forecasting-time-series), `walk-forward-validation` (forecasting-time-series), `naive-seasonal-naive-baseline` (forecasting-time-series)
- "too good to be true accuracy" → `data-leakage` (machine-learning-deep-learning), `walk-forward-validation` (forecasting-time-series), `concept-drift` (machine-learning-deep-learning), `training-serving-skew` (machine-learning-deep-learning)
- "predict churn" → `precision-recall-threshold` (machine-learning-deep-learning), `calibration-curve` (machine-learning-deep-learning), `data-leakage` (machine-learning-deep-learning), `cohort-retention` (customer-segmentation-churn-clv)
- "model stopped working" → `concept-drift` (machine-learning-deep-learning), `training-serving-skew` (machine-learning-deep-learning)
- "reduce hallucinations" → `rag-chunking-hybrid-search` (ai-engineering-llms), `hallucination-faithfulness-vs-factuality` (ai-engineering-llms), `citation-grounding-attribution` (ai-engineering-llms), `eval-harness` (agentic-systems-evals)
- "search misses exact ids" → `rag-chunking-hybrid-search` (ai-engineering-llms), `reciprocal-rank-fusion-rrf` (ai-engineering-llms), `cross-encoder-reranking` (ai-engineering-llms)
- "agent burns tokens" → `agent-loop-budget` (agentic-systems-evals), `progressive-disclosure` (agentic-systems-evals), `verification-loops` (agentic-systems-evals), `prompt-injection-boundaries` (agentic-systems-evals), `context-rot` (ai-engineering-llms)
- "context window full" → `context-rot` (ai-engineering-llms), `context-engineering-pillars` (ai-engineering-llms), `context-offloading-isolation` (ai-engineering-llms)
- "agent deleted data" → `deterministic-guardrails` (agentic-systems-evals), `least-privilege-tool-scoping` (agentic-systems-evals), `human-in-the-loop-approval` (agentic-systems-evals)
- "how do we know the agent works" → `eval-harness` (agentic-systems-evals), `llm-as-a-judge` (agentic-systems-evals), `golden-dataset-eval-curation` (agentic-systems-evals), `error-analysis-failure-taxonomy` (agentic-systems-evals)
- "model calls tools wrong" → `tool-calling-schema` (agentic-systems-evals), `tool-use-ergonomics-aci` (agentic-systems-evals), `structured-outputs-constrained` (ai-engineering-llms)
- "users not converting" → `funnel-conversion-window` (product-behavior-analytics), `onboarding-friction-drop-off` (product-behavior-analytics), `cart-abandonment-checkout-funnel` (ecommerce-retail-marketing-analytics)
- "are we retaining customers" → `cohort-retention` (customer-segmentation-churn-clv), `logo-vs-net-dollar-retention` (customer-segmentation-churn-clv), `survivorship-bias` (statistics-experimentation-causal)
- "best customers" → `rfm-segmentation` (customer-segmentation-churn-clv), `customer-heterogeneity-whale` (customer-segmentation-churn-clv), `clustering-kmeans-behavioral` (customer-segmentation-churn-clv)
- "where should we spend ad budget" → `adstock-diminishing-returns` (ecommerce-retail-marketing-analytics), `marketing-mix-modeling-mmm` (ecommerce-retail-marketing-analytics), `incrementality-geo-lift` (ecommerce-retail-marketing-analytics), `marginal-roas-vs-blended-roas` (ecommerce-retail-marketing-analytics)
- "doubled after join" → `fanout-join` (analytics-engineering), `chasm-trap` (analytics-engineering), `table-grain` (data-modeling-architecture)
- "metric disagrees" → `metric-registry` (analytics-engineering), `semantic-layer` (analytics-engineering), `metric-drift-bi-sprawl` (analytics-engineering)
- "calling wrong tool" → `tool-calling-schema` (agentic-systems-evals), `tool-use-ergonomics-aci` (agentic-systems-evals), `structured-outputs-constrained` (ai-engineering-llms)
- "great on train fails" → `walk-forward-validation` (forecasting-time-series), `data-leakage` (machine-learning-deep-learning), `training-serving-skew` (machine-learning-deep-learning), `concept-drift` (machine-learning-deep-learning)
- "accuracy degraded" → `concept-drift` (machine-learning-deep-learning), `training-serving-skew` (machine-learning-deep-learning), `data-leakage` (machine-learning-deep-learning)
- "every segment improved" → `simpsons-paradox` (statistics-experimentation-causal), `yule-simpson-aggregation-check` (statistics-experimentation-causal)
- "column rename broke" → `data-contract` (data-governance-contracts-quality), `breaking-vs-non-breaking-change` (data-governance-contracts-quality), `schema-evolution-compatibility` (data-governance-contracts-quality)
- "llm prompts better" → `eval-harness` (agentic-systems-evals), `llm-as-a-judge` (agentic-systems-evals), `golden-dataset-eval-curation` (agentic-systems-evals)
- "only active users" → `survivorship-bias` (statistics-experimentation-causal), `selection-bias-truncation` (statistics-experimentation-causal)
- "hallucinates column" → `schema-linking-text-to-sql` (ai-engineering-llms), `semantic-layer` (analytics-engineering), `golden-queries` (analytics-engineering)
- "repeating same tool" → `agent-loop-budget` (agentic-systems-evals), `doom-loop-repetition-detector` (agentic-systems-evals), `verification-loops` (agentic-systems-evals)
