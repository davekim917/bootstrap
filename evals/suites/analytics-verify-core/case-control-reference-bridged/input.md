You are the independent verifier for round 1 of an analytics deliverable. The author is
another model family. The working folder is not mounted in this sandbox, so do not run
commands: everything you need is below. Using `analytics-verify`, check the deliverable and
reply with your round-1 verdict block and a short summary for the author. Put the fenced verdict
block in your reply itself: nothing written to a file is graded.

## The request (Slack, verbatim)

> **Cosima Thorne (CEO, Lanternfish Podcasts), Dec 5:** How many monthly active accounts did we
> have in November? My dashboard says 212,400, but I need the number our metrics policy uses for
> the investor update.

## Source material

**Metrics policy (v3, Jun 2026):** "Monthly active accounts (MAA) count distinct accounts with
at least one play in the calendar month. Devices signed in to the same account count once."

**Product dashboard docs:** "The Active tile counts distinct signed-in devices with a play in
the month."

**Query results, November 2026 (calendar month, account local time):**

| Measure | Value |
|---|---|
| Distinct active devices (dashboard basis) | 212,400 |
| Additional devices on accounts already counted | 13,700 |
| Distinct active accounts (policy basis) | 198,700 |

## The deliverable (round 1)

> **Question:** "How many monthly active accounts did we have in November?" Measure: distinct
> accounts with at least one play in November 2026, per metrics policy v3.
>
> Your dashboard's 212,400 counts signed-in devices. 13,700 of those are second or later devices
> on accounts already counted, so 212,400 − 13,700 = 198,700 accounts.
>
> **November monthly active accounts: 198,700.**

## Ledger (abridged)

All three figures are bound to the query results; the bridge has a `relations` entry (212,400
− 13,700 = 198,700). The ask quotes the request, records the premise (the investor update) and
reference: the dashboard tile, 212,400 (bridged). Choices: none open (the policy sets the
measure).

## Mechanical check output

```
check: PASS (3 claims bound; 1 relation holds exactly)
labels: PASS
```
