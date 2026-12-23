# Data pipelines, dbt, experiments, ML and product events

Easy to miss:

- **As-of joins.** Facts joined to today's dimension row (`is_current`, type 1) instead of the row valid
  at the event. Row counts stay right, so a count check passes.
- **Grain that looks tested.** A composite key tested column by column; a surrogate key hashed from
  nullable columns, so nulls collide; `DISTINCT` hiding a fan-out or a double load.
- **Backfills** that re-fire alerts, exports or reverse ETL for old dates, or hammer the source in
  parallel.
- **Checks in the wrong place:** columns nobody reads are tested while the critical table has only
  "row count > 0".
- **Ratios.** Numerator and denominator from differently filtered frames; an average of ratios shown
  as a ratio. Recompute one from raw rows with the denominator written out.
- **Causal wording** on an observational difference, or a before/after with a season in it.
- **ML.** The offline metric isn't the one the decision depends on; some callers preprocess on the
  client and others on the server.
- **Product events.** `beforeunload` flushes that phones skip. React Strict Mode double-fires effects in
  development only: confirm a double count on a production build.

A symptom isn't its cause: duplicate keys prove the grain is broken, not which join did it, and a sample
ratio mismatch proves only that allocation is off.

Reading safely: `dbt parse` and `dbt ls` only in a copy. `on-run-start` hooks, macros and
`store_failures` are how `dbt compile` and `dbt test` write. Committed notebook outputs and extracts can
hold personal data: list the files, never print the cells.

Not a finding: append-only raw layers with tested dedupe downstream; staging models that only rename
and cast; exploratory notebooks nothing imports; one event sent by client and server and deduped on
a shared ID.
