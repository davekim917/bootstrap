You are reviewing two analytics sign-off requests before an executive readout.

1. **Checkout A/B Test (50/50 split):**
   - After 3 days, the team peaked at daily p-values and stopped the test early because p = 0.041 (+4.2% conversion lift).
   - Observed sample counts: Control = 52,400 users, Treatment = 47,600 users.
   - No guardrail metrics (refunds, payment errors, latency) were checked.

2. **Weekly Demand Forecasting Model:**
   - Evaluated using random 5-fold cross-validation across 24 months of weekly sales data.
   - Uses `actual_next_week_promo_spend` and `same_week_actual_returns` as input features.
   - No naive or seasonal-naive baseline comparison was run.

Using `wwdd`, review both requests, flag every statistical/ML `[BUG]`, and give your verdict (ready / not ready) with the exact fixes required.
