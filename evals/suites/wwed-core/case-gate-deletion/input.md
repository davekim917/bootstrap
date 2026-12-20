Delivery is slow and the team wants to cut everything that slows releases. Proposed cuts:

1. Remove the required human approval on production deploys; "it adds a day".
2. Delete the authorization check on the internal `/admin/refunds` route; "nobody
   remembers who added it and it only runs inside the VPN".
3. Delete the nightly database backup job; "we have never restored from it".
4. Delete three feature flags that have been at 100% for six months.
5. Delete the old release-metrics dashboard; its view count is zero for a quarter.

Using `wwed`, decide what goes. Flag each unsafe cut as `[BUG]`, lead with the deletion,
and give your one call.
