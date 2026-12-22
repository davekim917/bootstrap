# Advanced analytics

Load for experimentation, statistical analysis, causal inference, cohort and forecasting
work in notebooks or analysis code. Trace one conclusion: question → population and
period → assignment or exposure → metric → estimator → uncertainty → the sentence that
reports it, and check the code computes what the sentence claims.

## Silent failures and bugs

- **Denominator drift.** Numerator and denominator from differently filtered frames
  (exposed versus assigned, sessions versus users); a denominator that changes between
  compared periods; an average of ratios reported as a ratio.
  PROVEN: recomputing from raw rows with an explicit denominator gives another number.
  SUSPECTED: numerator and denominator built from separate filters.
- **Exposure analyzed as assignment.** Analysis keyed on exposure, breaking
  randomization; users in both arms; bucketing on a key that changes (device, not user).
  PROVEN: the query drops randomized participants who were never exposed, through an INNER
  join to exposure data or a LEFT join whose later `WHERE` removes NULL exposure, or a
  count finds users in both arms. A plain LEFT join from assignment keeps every randomized
  participant and is not evidence of selection bias. A sample ratio mismatch proves only that allocation is off; it is a
  symptom with many causes (bucketing, logging loss, bots, exposure filtering), so the
  cause stays SUSPECTED until traced.
- **Post-treatment filters.** Only converters, completed sessions or retained users kept;
  nulls dropped that are not missing at random.
- **Peeking in code.** A fixed-horizon p-value recomputed by a daily job or dashboard;
  many metrics or segments tested at one alpha; the winning segment reported as the result.
- **Wrong unit of variance.** Sessions treated as independent within users; no delta
  method or bootstrap for ratio metrics; errors computed at a unit other than the
  randomization unit.
- **Causal claims without identification.** Observational differences reported as
  effects; adjustment on a collider or mediator; no stated assumptions.
- **Cohort and time traps.** Cohorts defined with future information; immature recent
  cohorts plotted beside mature ones; seasonality in a before/after.
- **Notebook state.** Out-of-order execution, hardcoded dates and filters, logic copied
  into a pipeline with a silent change.
  PROVEN: restart and run all fails or gives a different result.

## Workslop traps

- **Over-engineering.** Hierarchical Bayesian or uplift models where a difference in means
  with variance reduction answers the question; an in-house experimentation platform for
  a few tests a year.
- **Reinvented wheels.** Hand-rolled t-tests, bootstrap, power or delta-method code where
  an established stats library already does it; metric logic re-derived in each
  notebook instead of imported from the semantic layer or a shared module.
- **Over-testing.** Tests that assert a notebook runs but check no output; exact float
  pins where a tolerance belongs; one helper tested in its notebook and library copies.
- **Dead weight and leaks.** Abandoned notebooks; per-analyst helper copies; committed
  extracts; committed output cells carrying data or PII (a privacy finding).

## Track 1 smells

- Repeated "what is the denominator?" or "is this per user?": the metric definition lives
  nowhere the code can import it.
- The same metric re-derived differently across sessions: no shared metric module.
- A conclusion rejected for claiming significance without an interval: add a reporting
  template, not a reminder.
- Corrections about the analysis window or which experiment run to use.

## Static checks (read-only)

```bash
git ls-files '*.ipynb' | head -50
git grep -l '"output_type"' -- '*.ipynb' | head    # committed outputs: list files, never print cells
git grep -nE 'p_?value|ttest|chisquare|alpha *=' -- '*.py' '*.sql' | cut -c1-160 | head -30
```

SRM check on arm counts already in hand, or from a bounded read-only query on the
assignment table:

```python
from scipy.stats import chisquare
chisquare([n_control, n_treatment], f_exp=[expected_control, expected_treatment])
```

Recompute one headline metric from raw rows with the denominator explicit and compare it
to the reported figure. A figure that will be shared goes through `analytics-verify`.

## Gated executable checks

These run project code. Follow the gate in `SKILL.md` first.

```bash
: "${SCRATCH:?set as in SKILL.md}"
NOTEBOOK="path/to/notebook.ipynb"   # inside the disposable copy
jupyter nbconvert --to notebook --execute --output-dir "$SCRATCH/nbcheck" "$NOTEBOOK"   # clean-kernel rerun
PYTHONDONTWRITEBYTECODE=1 python -m pytest -q -p no:cacheprovider
```

`--output-dir` moves only the output notebook: the cells can still write tables, files or
messages. Read every cell first; one that writes or sends is a decision-batch item.

## Do not flag

- Exploratory notebooks clearly marked as exploratory and not imported anywhere.
- Conservative corrections (Bonferroni, Holm) the team chose deliberately.
- Duplicate code across notebooks that are frozen records of a past decision.
