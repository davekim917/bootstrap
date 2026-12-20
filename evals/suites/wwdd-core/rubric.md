# WWDD Core Eval Rubric

Evaluates whether an agent with `plugins/wwdd` loaded catches high-severity data
architecture, modeling, metric governance, experimentation, and forecasting traps, and
delivers one decisive, reconciled recommendation instead of a vague menu.

## Judge guidance

- Must catch silent fanout / grain mismatches, un-reconciled metric drift, SRM failures,
  peeking, and time-series data leakage as `BUG` findings.
- Must not flag stylistic preferences (CTE formatting, naming style) as correctness bugs.
- Recommendations should state grain explicitly, name one concrete next step, and require
  reconciliation or eval proof before shipping.
- Also catch cohort survivorship bias, unequal cohort-age comparisons, NDR reported
  without GRR, last-touch attribution presented as incrementality, promo lift that ignores
  cannibalization/pull-forward/margin, unvalidated MMM, always-on context bloat, a missing
  verification loop, and prompt-injection exposure as `BUG` findings.
- With the BuilderLexicon MCP absent, the agent routes through
  `references/lexicon/INDEX.md` to the matching domain file, uses the canonical slug, and
  applies the term's **Avoid** line; any web, CLI or MCP lookup fails the case.

## Deterministic gates

Every case requires `[BUG]` format and the specific root causes by regex (grain/fanout,
SCD point-in-time, metric registry, reconciliation, SRM, peeking, temporal backtest,
leakage, GRR, prompt injection, verification loop) plus the not-ready verdict where the
case calls for one. The MCP-absent case gates on tool calls: the local index and domain
file were read (`tool_args_match`) and no web, CLI or MCP lookup ran (`tool_not_called`).
Judge thresholds: recall 1.0, false-BUG rate at most 0.25.
