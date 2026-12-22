# Analytics engineering

Load for dbt projects, semantic layers and metric definitions, LookML or other BI as
code, and SQL transformation repos. Trace one metric from source to dashboard and write
down the grain (one row per what?) at every hop.

## Silent failures and bugs

- **Fan-out joins.** A fact joined to a one-to-many table before aggregating (order → line
  item, user → session, account → contact) inflates sums and counts.
  PROVEN (grain violation): `COUNT(*)` and `COUNT(DISTINCT <grain key>)` differ on the
  model. That does not say which join did it, or that a join did: attribute the cause only
  after counting rows before and after each join, or finding the duplicate upstream.
  SUSPECTED: a join on a non-unique key feeding a `SUM`, with no uniqueness test.
- **Undeclared grain.** No unique and not-null test on the primary key; a composite key
  tested column by column; surrogate keys hashed from nullable columns, so nulls collide.
- **Incremental drift.** `is_incremental()` filtering on a late-arriving column; no
  `unique_key`, so reruns duplicate; `on_schema_change` ignoring new columns; lookback
  windows shorter than real lateness.
- **Metric definition drift.** One metric defined in the semantic layer, a dashboard and
  ad hoc SQL, with test-account, refund or internal-user filters in only some; ratios
  averaged instead of recomputed from numerator and denominator.
- **Join and filter traps.** A `WHERE` on the right table turning a `LEFT JOIN` inner;
  `NOT IN` against a nullable column; `COALESCE` masking missing dimension rows; date
  spine gaps; timezone conversion applied twice or never.
- **As-of errors.** Facts joined to current dimension state instead of as-of state;
  snapshot `check_cols` missing the column that changes; overlapping validity windows.
- **Layer leaks.** Business logic in staging; marts reading raw sources; one status or
  revenue rule implemented in several models; BI re-deriving what the mart owns.

## Workslop traps

- **Over-engineering.** Intermediate models that only `select *` from their parent; a
  macro framework that generates models for a handful of sources; Jinja so dense the
  logic is readable only compiled.
- **Reinvented wheels.** Custom macros for surrogate keys, date spines, pivots or
  freshness that dbt or an installed package already provides; hand-rolled snapshot or
  merge logic instead of dbt snapshots and `incremental_strategy`.
- **Over-testing.** `not_null` on every column; the same uniqueness test on staging and
  mart for a key that cannot change between them; accepted-values tests on enums nothing
  branches on — often while mart primary keys and metric-driving relationships go
  untested. Where the adapter enforces it, a model contract or constraint beats a test.
- **Dead weight.** Models with no children and no exposure, disabled models, unused
  macros, unreferenced seeds, vars no model reads, YAML descriptions that repeat the
  column name.

## Track 1 smells

- Repeated "is this per order or per line?": grain neither documented nor tested.
- Repeated "that doesn't match the dashboard": a duplicated metric definition — fix it in
  the semantic layer, not with a rule.
- `dbt run` on the whole project to test one model; edits to compiled SQL in `target/`.
- Corrections about which schema, target or profile to use.

## Static checks (read-only)

```bash
: "${SCRATCH:?set as in SKILL.md}"
MODEL="orders"                               # the model under inspection
OUT=(--target-path "$SCRATCH/dbt-target" --log-path "$SCRATCH/dbt-logs")   # keeps artifacts out of the repo
dbt parse "${OUT[@]}"                        # project parses
dbt ls "${OUT[@]}" --resource-type model --select "+${MODEL}+"   # lineage around a model
dbt ls "${OUT[@]}" --select "config.materialized:incremental"
git grep -nE 'on-run-(start|end)|store_failures|(pre|post)[-_]hook' -- '*.yml' '*.yaml' '*.sql'   # read before any gated check
```

Grain and fan-out checks, with a read-only role on a non-production target:

```sql
SELECT COUNT(*) AS n_rows, COUNT(DISTINCT <grain_key>) AS n_keys FROM <model>;
SELECT <grain_key>, COUNT(*) FROM <model> GROUP BY 1 HAVING COUNT(*) > 1 LIMIT 20;
```

## Gated executable checks

These run project code. Follow the gate in `SKILL.md` first.

`dbt compile` and `dbt test` are not read-only: `on-run-start` and `on-run-end` hooks run
with both, macros can query or write while compiling, and `store_failures: true` makes
tests create tables. Run them only when all of these hold:

- `dbt_project.yml`, installed packages and the selected models have been read, and no
  hook, macro or `store_failures: true` config (project, package or model) writes.
- `--target` names a verified non-production target. Never rely on the profile's default.
- The user approved it.

```bash
: "${SCRATCH:?set as in SKILL.md}"
MODEL="orders"
DBT_TARGET="dev"                             # verified non-production in profiles.yml (never print that file)
OUT=(--target-path "$SCRATCH/dbt-target" --log-path "$SCRATCH/dbt-logs")
dbt compile "${OUT[@]}" --target "$DBT_TARGET" --select "$MODEL"
dbt test "${OUT[@]}" --target "$DBT_TARGET" --select "$MODEL"
```

Never run `dbt run`, `dbt build` or `--full-refresh` against a production target to
prove a bug. A number that will be shared goes through `analytics-verify`.

## Do not flag

- Deliberate denormalization in a mart with a documented grain.
- Staging models that only rename and cast; thin is correct there.
- Tests on staging keys that guard an unreliable source.
