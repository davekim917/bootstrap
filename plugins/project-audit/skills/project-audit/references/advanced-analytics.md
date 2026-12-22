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
  PROVEN: a chi-square sample ratio mismatch check on arm counts, run read-only.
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

## Read-only checks

```bash
git ls-files '*.ipynb' | head -50
git ls-files -z '*.ipynb' | xargs -0 -r grep -l '"output_type"' | head   # committed outputs
jupyter nbconvert --to notebook --execute --output-dir /tmp/nbcheck <nb>   # clean-kernel rerun, output outside repo
python -m pytest -q
```

SRM check on arm counts (read-only, from the assignment table):

```python
from scipy.stats import chisquare
chisquare([n_control, n_treatment], f_exp=[expected_control, expected_treatment])
```

Rerun a notebook only when every cell reads local or read-only data; a notebook that
writes tables, files or messages is a decision-batch item. Recompute one headline metric
from raw rows with the denominator explicit and compare it to the reported figure. A
figure that will be shared goes through `analytics-verify`.

## Do not flag

- Exploratory notebooks clearly marked as exploratory and not imported anywhere.
- Conservative corrections (Bonferroni, Holm) the team chose deliberately.
- Duplicate code across notebooks that are frozen records of a past decision.
