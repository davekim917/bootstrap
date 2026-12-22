# ML engineering

Load for training, evaluation, feature and inference code, experiment trackers, feature
stores, model registries and data versioning. Trace one prediction through training and
again through serving, and diff every transformation down to the decision it drives.

## Silent failures and bugs

- **Train/serve skew.** Different offline and online feature code or missing-value
  defaults; encoders refitted or absent at serving; unit or timezone differences.
  PROVEN: one raw record through both paths gives different feature vectors in a local
  test. SUSPECTED: two implementations of one feature exist.
- **Leakage.** Features using information from after prediction time; target-derived
  features; scalers or imputers fitted before the split; random splits over time- or
  entity-structured data; duplicates across splits.
  PROVEN: a point-in-time check or split-overlap count, run read-only.
- **Evaluation that flatters.** Thresholds tuned on the test set; accuracy hiding class
  imbalance; an offline metric that is not the product decision's metric; no baseline.
- **Unreproducible runs.** Seeds unpinned across framework, NumPy, Python and loader
  workers; unpinned library or CUDA versions; data read from a mutable path; artifacts
  not linked to their commit and data version.
  PROVEN: two runs from one commit and config disagree beyond tolerance.
- **Silent pipeline failures.** Feature joins dropping rows; NaNs reaching predictions; a
  fallback model or default score served with no alert; stale labels from a lagging
  label pipeline.
- **Serving divergence.** Batch and single-request paths disagree; input schema
  unvalidated; preprocessing in the client for some callers and the server for others;
  a model never reloaded after a registry update, or reloaded per request.
- **Drift with no decision.** No input or prediction monitor, or one tied to no action.

## Workslop traps

- **Over-engineering.** A feature store, registry and pipeline platform for one model
  retrained monthly; a custom training loop where the framework's trainer fits; deep nets
  or ensembles never compared against a simple baseline — itself a finding.
- **Reinvented wheels.** Hand-rolled metrics, calibration, group or time-series splitters,
  early stopping, hyperparameter search or experiment logging to CSV, where the
  installed library or tracker already does it.
- **Over-testing.** Tests that only assert output shape; exact floats from a stochastic
  model; a full model loaded to test a preprocessing function; tests of the framework's
  own layers. A schema check on features and a split-overlap assertion catch more.
- **Dead weight.** Unused architectures, configs for experiments never rerun, features no
  model consumes, duplicate metric code, checkpoints committed to the repo.

## Track 1 smells

- Repeated "is this on the holdout?" or "did you fix the seed?": the eval and seed
  contract is not enforced in the training entrypoint.
- A metric jump the user then traces to leakage: add the overlap check to the pipeline.
- Long training runs launched to test a change a small-sample smoke run would catch.
- Out-of-memory retries with small batch-size tweaks.

## Static checks (read-only)

```bash
git ls-files | grep -E '(train|eval|infer|serve|features?)' | head -50
git grep -noE 'train_test_split|KFold|shuffle=True' -- '*.py' | head -40
git grep -noE '(manual_seed|set_seed|random_state|seed)[^,)]{0,20}' -- '*.py' | head -40
git grep -noE '[A-Za-z_]+\.fit(_transform)?\(' -- '*.py' | head -40     # fit before split?
git grep -noE 'fillna\((0|-1)\)|nan_to_num' -- '*.py' | head -20   # defaults masking missing data
git ls-files -z | xargs -0 du -k 2>/dev/null | sort -rn | head      # large committed artifacts
```

Split-overlap check, on split files already on disk or read with a read-only role:

```python
overlap = set(train[entity_key]) & set(test[entity_key])
print(len(overlap), len(set(test[entity_key])))
```

## Gated executable checks

These run project code. Follow the gate in `SKILL.md` first.

```bash
PYTHONDONTWRITEBYTECODE=1 python -m pytest -q -p no:cacheprovider
```

Loading a pickled model or checkpoint executes code: only in the disposable copy, and
only from a source the project controls. Train/serve parity and reproducibility runs
belong here too, on a small local sample.

Never launch a full training run, register a model or touch a serving endpoint to
prove a bug; use a small local sample.

## Do not flag

- Two feature implementations when one is generated from the other and a parity test
  covers them.
- Nondeterministic GPU ops accepted with a documented tolerance.
- Experiment configs kept as the record of a published result.
