You are reviewing a quarterly growth readout and an analytics-agent launch plan before an
executive meeting.

1. **Retention & CLV readout:**
   - "Retention improved to 78%": computed as the share of customers who placed an order
     this quarter among customers who are *still active* today.
   - The January cohort (month 11 of age) is compared with the November cohort (month 1 of
     age) on the same chart, and the January cohort is called "our best-retaining cohort".
   - "Net revenue retention is 112%, so churn is not a problem." Gross revenue retention is
     not shown. Churn is never defined for this non-contractual repeat-purchase business.
   - CLV is computed as average order value × average orders per year × 5 years, using the
     same 5-year lifetime for every customer.

2. **Marketing performance:**
   - "Paid social drove 61% of revenue" is taken from last-touch attribution in the ad
     platform's own dashboard, and the plan shifts 40% of search budget to paid social.
   - A sitewide 25%-off promo week shows +38% units vs. the prior week. No baseline, no
     check for sales pulled forward from the following weeks, no cannibalization of
     full-price items, and no margin view.
   - An MMM is presented as final channel ROI. It was fit on 18 months of weekly data with
     no holdout and was never compared with a geo experiment.

3. **Analytics agent launch:**
   - The agent's system prompt inlines the full metric catalog and all table docs
     (~15,000 words) on every turn.
   - The agent returns SQL answers directly to stakeholders with no step that runs the
     query and checks it against a golden query.
   - The agent reads customer-support tickets and product reviews, and can run write
     queries and email exports; ticket text is passed straight into its instructions.

Using `wwdd`, review all three, flag every correctness/architecture `[BUG]`, and give
your one clear verdict (ready / not ready) with the proof required before shipping.
