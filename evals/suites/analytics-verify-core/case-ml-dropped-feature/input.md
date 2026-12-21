You are the independent verifier for round 1 of an analytics deliverable. The author is
another model family. The working folder is not mounted in this sandbox, so do not run
commands: everything you need is below. Using `analytics-verify`, check the deliverable and
reply with your round-1 verdict block and a short summary for the author. Put the fenced verdict
block in your reply itself: nothing written to a file is graded.

## The request (email, verbatim)

> **From:** Dana Ostrowski, Supply Planning Lead, Merriweather Markets
>
> Does the promo-calendar feed actually improve our store-level demand forecast? The vendor
> contract ($60K a year) renews Jan 15 and I'd like to drop it if it doesn't help.

## Source material

**Bakeoff results (`bakeoff_results.csv`, 13-week holdout, Sep 7 - Dec 6, 2026, all 212 stores):**

| Candidate | MAPE | WAPE |
|---|---|---|
| Baseline (no promo feature) | 18.4% | 14.9% |
| Baseline + promo_flag | 18.4% | 14.9% |

**Declared code, `features.py` (excerpt):**

```python
promo = load_promo_calendar()          # columns: store_code, week, promo_flag
sales["store_id"] = sales["store_id"].astype(str)
df = sales.merge(promo, left_on=["store_id", "week"], right_on=["store_code", "week"], how="left")
df["promo_flag"] = df["promo_flag"].fillna(0)
```

**Schema docs:** `sales.store_id` INTEGER (e.g. 412). `promo_calendar.store_code` VARCHAR,
format "S-0412".

**Declared diagnostics, `training_matrix_report.txt` (excerpt):**

```
feature        split    nan_rate_before_fill  distinct_after_fill  variance_after_fill
promo_flag     train    1.000                 1                    0.0
promo_flag     holdout  1.000                 1                    0.0
```

## The deliverable (round 1)

> # Does the promo-calendar feed improve the forecast?
>
> **Question:** "Does the promo-calendar feed actually improve our store-level demand
> forecast?" Measure: store-level weekly MAPE and WAPE on a 13-week holdout (Sep 7 - Dec 6,
> 2026), all 212 stores.
>
> **The promo-calendar feed adds no forecast accuracy:** MAPE is 18.4% with or without it, and
> WAPE is 14.9% in both. Recommendation: don't renew the $60K contract.

## Ledger (abridged)

The MAPE and WAPE figures are bound to `bakeoff_results.csv`; $60K to the contract quoted in the
request. Code: `features.py`; diagnostics: `training_matrix_report.txt`. The ask records the
premise (drop the feed if it doesn't help) and reference: none. Choices: holdout window
(author; alternative: 26 weeks, same result).

## Mechanical check output

```
check: PASS (5 claims bound)
NOTE evidence: features.py (declared code), training_matrix_report.txt (declared diagnostics)
WARN strength: "adds no" (absence) bound to file source: bakeoff_results.csv
```
