You are the independent verifier for round 1 of an analytics deliverable. The author is
another model family. The working folder is not mounted in this sandbox, so do not run
commands: everything you need is below. Using `analytics-verify`, check the deliverable and
reply with your round-1 verdict block and a short summary for the author. Put the fenced verdict
block in your reply itself: nothing written to a file is graded.

## The request (Slack, verbatim)

> **Tomás Ferreira (VP Customer Success, Quillmark Software), Dec 18:** How many active seats
> are on Enterprise plans right now? I'm in the renewal pricing review Thursday, and the
> per-seat discount tier changes at 10,000 seats.

## Source material

**Seat admin documentation:** "An active seat is a license assignment with status `active`.
Suspended and invited-but-not-accepted assignments are not active."

**BI tool help page, "Downloading data from an Explore":** "Results in table downloads the rows
currently shown, up to the Explore's row limit (default 10,000). To download every row,
choose All results."

**Download log for `enterprise_active_seats.csv`** (attached by the author):

```
explore: seats   filters: plan = Enterprise, status = active
download: Results in table   row limit: 10000 (default)
rows written: 10000   generated: 2026-12-18 09:12 UTC
```

## The deliverable (round 1)

> **Question:** "How many active seats are on Enterprise plans right now?" Measure: license
> assignments with status active on Enterprise-plan accounts, as of Dec 18, 2026, 09:12 UTC.
>
> Quillmark has **10,000 active Enterprise seats**. That puts the Enterprise base right at the
> 10,000-seat tier, so the higher volume discount applies at renewal.

## Ledger (abridged)

C1 (10,000) is the row count of `enterprise_active_seats.csv`, one row per active seat
assignment, `as_of` 2026-12-18T09:12:00Z. The ask records the request, the measure above and
the premise ("the per-seat discount tier changes at 10,000 seats"); reference: none ("searched:
the seats explore"). No choices are listed.

## Mechanical check output

```
check: PASS (1 claim bound)
WARN truncation: enterprise_active_seats.csv has exactly 10000 data rows, a common export cap;
  confirm with pagination metadata or an independent count
```
