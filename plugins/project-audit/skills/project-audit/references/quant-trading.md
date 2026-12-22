# Quant and algorithmic trading

Load for backtesting engines, signal and strategy code, market-data pipelines, broker or
exchange clients, order routers and risk or execution services. Trace one signal through
the backtest and again through the live path, and diff each step: data as of t → signal
→ target position → risk check → order → fill → P&L → broker reconciliation.

## Silent failures and bugs

- **Lookahead.** A signal traded at the close it was computed from; a missing `shift(1)`;
  `bfill`, centered windows or resample labels stamping a bar with data from its end;
  z-scores fitted on the full sample; fundamentals keyed by period, not publication date.
  PROVEN: recompute the signal on data truncated at t; any difference from the full run
  at t is leakage. SUSPECTED: a `shift(-1)` or same-bar fill.
- **Survivorship and point-in-time.** A universe from today's index members; delisted
  names missing; restated fundamentals or revised macro series used as if known then;
  ticker reuse merging two companies.
- **Corporate actions.** Adjusted prices for signals but unadjusted sizing and fills (or
  the reverse); factors applied twice; dividends ignored; volume not split-adjusted.
- **Execution fiction.** Fills at mid or last; flat slippage regardless of size; limits
  filled on touch; no partial fills; fees, borrow and financing omitted; lot and tick ignored.
  PROVEN: rerun with doubled costs and next-bar fills; an edge that vanishes was a cost
  assumption, not a signal.
- **Overfit selection.** Parameters tuned on the full history; no walk-forward or
  untouched holdout; many variants tried, best reported with no correction.
- **Duplicate and orphaned orders.** A timeout retry resubmits with no deterministic client
  order ID; restarts skip reconciling open orders; cancel-replace races leave both legs live.
  PROVEN: a test that times out the first submit shows two orders reach the mock.
- **Bad data with no brake.** No check on quote age, crossed markets, halts or session
  hours; a frozen feed read as a flat price; no price collar or reject circuit breaker.
- **Limits that live in comments.** Position, notional, leverage or loss limits in config
  that the order path never reads; checks ignoring open orders; mixed units; limits
  enforced in the backtest but bypassed live, or the reverse.
- **Paper and live not separated.** A base URL or credential chosen by an env var that
  defaults to live; shared config or state; no expected-account check; notebooks that
  can reach a live endpoint.
  PROVEN: the config resolution path, quoted, showing live as the fallback.

## Workslop traps

- **Over-engineering.** Event-driven services and a message bus for a daily-rebalance
  strategy; a pluggable backtest engine for one strategy; distributed compute for a
  backtest that fits in memory vectorized.
- **Reinvented wheels.** Hand-rolled exchange calendars, corporate-action adjustment,
  indicators or performance stats where a maintained library exists; a raw REST broker
  client where the official SDK already handles auth, pagination and rate limits.
- **Over-testing.** Exact Sharpe or P&L pinned to a fixture that shifts with any data
  refresh; broker mocks that accept every order; tests of a library's indicator math.
  Invariants (truncated-data parity, no order breaching a limit) catch more.
- **Dead weight.** Retired strategies still registered with the router, duplicate cost
  models, parameter files no run loads.

## Track 1 smells

- "That's lookahead" or "too good to be true", again: no truncation check in CI.
- Repeated "did you include costs?": the cost model is optional instead of required.
- Thresholds tuned until the backtest passes, session after session: no holdout contract.
- Any attempt to run a live or paper order script, or read broker credentials, to "test"
  a change: the live gate is a rule, not a mechanism.

## Read-only checks

```bash
git ls-files | grep -iE '(backtest|strateg|signal|order|execution|risk|broker)' | head -50
grep -rnE "shift\(-[0-9]|bfill|center=True|\.resample\(" --include='*.py' . | head -40
grep -rnE "(base_url|endpoint|host)\s*[:=]|LIVE|PAPER|live_mode|dry_run" --include='*.py' --include='*.ts' --include='*.yaml' . | head -40
grep -rnE "client_?order_?id|idempotenc" -i . | head -20
grep -rnE "max_(position|notional|drawdown|loss|leverage|order)" -i . | head -30
python -m pytest -q                         # existing suite, offline fixtures only
```

Run backtests only on local, offline data snapshots. Never connect with live or paper
credentials, place, cancel or modify orders, or stream from a paid feed to prove a bug;
list those as decision-batch items.

## Do not flag

- Simplified cost models in an exploratory notebook clearly marked as research only.
- Conservative duplicate risk checks in both the strategy and the router.
- Adjusted and unadjusted price series kept side by side when each has a named use.
