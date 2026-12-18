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
