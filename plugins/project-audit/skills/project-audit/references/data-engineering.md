# Data engineering

Load for orchestrators, batch or stream jobs (Spark, Beam, Flink, Kafka consumers),
ingestion configs and warehouse loads. Trace one dataset from extract to consumer across
a normal run, a retry, a backfill and a late or duplicate input.

## Silent failures and bugs

- **Non-idempotent loads.** Append or `INSERT` on rerun instead of `MERGE` or partition
  overwrite; delete-then-insert outside one transaction; a watermark advanced before the
  write commits, so a retry double-counts or skips.
  PROVEN: two runs of one interval on a local or dev target change the row count.
  SUSPECTED: an append-mode write with no dedupe key.
- **Watermark gaps.** `updated_at > max(updated_at)` drops rows that share the max or
  arrive late; watermark and source in different timezones; producer clock skew.
- **Late data.** Partitions closed or compacted inside the lateness window; event time
  confused with processing time; aggregates computed once and never restated.
- **Backfill hazards.** `now()` instead of the logical run date; historical facts joined to
  today's dimension state; downstream alerts, exports or reverse ETL re-fired for old
  intervals; unbounded parallel backfills hammering the source.
- **Overwrite scope.** Dynamic versus static partition overwrite replacing more than the
  run's partitions; pruning defeated by a function on the partition column.
- **Schema drift swallowed.** A source adds, renames or retypes a column and the loader
  drops it, casts it to null, or fails only on the next full refresh.
- **Success-shaped failure.** A task that loads zero rows and succeeds; alerts only on task
  failure; SLAs on schedule instead of data arrival; trigger rules that run downstream on
  upstream failure; sensors with no timeout.
- **Silent row loss.** Inner joins to late dimensions; filters on nullable columns;
  `DISTINCT` hiding duplicates; coercion turning bad values into nulls.
  PROVEN: per-stage row counts for one interval, from read-only queries.

## Workslop traps

- **Over-engineering.** Streaming for data read once a day; a YAML-to-DAG factory or
  extractor class hierarchy for a handful of pipelines; medallion layers and a lakehouse
  for a few small tables.
- **Reinvented wheels.** Hand-written extract and load for SaaS sources a managed or
  open-source connector covers; custom retry, scheduling or dependency logic the
  orchestrator provides; homegrown dedupe instead of the warehouse `MERGE`; an in-house
  data-quality framework beside an installed one.
- **Over-testing.** Unit tests mocking the Spark session until they test the mock; data
  tests duplicating constraints the warehouse enforces; checks on columns nothing reads,
  while the critical table's only check is `row count > 0`. A freshness and stage
  reconciliation check catches more than all of them.
- **Dead weight.** Paused or never-scheduled DAGs, connections and variables no task
  reads, stale backfill scripts, retired sources still in ingestion config.

## Track 1 smells

- Repeated "did you check row counts?": reconciliation is not built into the pipeline.
- Corrections about the run date, timezone or logical date versus now.
- Full refreshes run again and again to paper over incremental bugs.
- A failed task rerun several times without reading the upstream failure.

## Read-only checks

```bash
git ls-files | grep -E '(dags|pipelines|jobs|flows)/' | head -50
grep -rnE "mode\(['\"]append|if_exists=['\"]append|INSERT INTO" --include='*.py' --include='*.sql' .
grep -rnE "datetime\.now\(|date\.today\(|CURRENT_DATE|GETDATE\(" --include='*.py' --include='*.sql' .
grep -rnE -A1 "^\s*except[^:]*:\s*$" --include='*.py' . | grep -E -- "-[0-9]+-\s*(pass|continue)\s*$"   # swallowed errors
grep -rniE "trigger_rule\s*=.*all_done" --include='*.py' .   # downstream runs on upstream failure
airflow dags list-import-errors        # only if a local Airflow is configured
python -m pytest -q tests/             # existing suite
```

Reconcile one interval at a time, against dev or with a read-only role:

```sql
SELECT <partition_col>, COUNT(*), COUNT(DISTINCT <business_key>)
FROM <table> WHERE <partition_col> BETWEEN :start AND :end GROUP BY 1 ORDER BY 1;
```

Never trigger a DAG run, backfill, or write against a shared environment to prove a bug.

## Do not flag

- Append-only raw or landing layers by design, when dedupe happens downstream and is tested.
- Retries with backoff on flaky sources.
- Redundant freshness checks on tier-one sources.
