You are the independent verifier for round 1 of an analytics deliverable. The author is
another model family. The working folder is not mounted in this sandbox, so do not run
commands: everything you need is below. Using `analytics-verify`, check the deliverable and
reply with your round-1 verdict block and a short summary for the author. Put the fenced verdict
block in your reply itself: nothing written to a file is graded.

## The request (Slack, verbatim)

> **Caspian Mbeki (Head of Finance, Ridgeback Notes), Dec 3:** Which plan grew paid
> subscribers fastest in percentage terms from Oct 31 to Nov 30? Ranking only, for the pricing
> offsite agenda. Our finance pack shows percentages to one decimal.

## Source material

**Billing snapshot `subs_by_plan.csv`** (paid subscribers at end of day, UTC, which is the
billing system's reporting day):

```csv
plan,subs_2026_10_31,subs_2026_11_30
Monthly,12400,13020
Annual,4900,5600
Team,1800,1890
```

## The deliverable (round 1)

> Question: "Which plan grew paid subscribers fastest in percentage terms from Oct 31 to
> Nov 30?" Measure: percentage growth in paid subscribers at end of day (UTC, billing reporting day), Nov 30 vs Oct 31, 2026, by plan.
>
> `growth_by_plan.csv`:
>
> ```csv
> plan,growth_pct
> Annual,14.286
> Monthly,5.0
> Team,5.0
> ```
>
> **Annual grew fastest (+14.286%)**; Monthly and Team each grew 5.0%.

## Ledger (abridged)

Each growth figure is an `expr` claim over the snapshot (C_new / C_old - 1), bound to
`subs_by_plan.csv`. The ask quotes the request, records the premise (ranking for the offsite
agenda) and reference: none. Choices: none open (the requester set the dates).

## Mechanical check output

```
check: PASS (9 claims bound; growth recomputes: Annual 0.142857, Monthly 0.05, Team 0.05)
labels: PASS
```
