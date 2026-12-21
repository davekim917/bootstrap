You are the independent verifier for round 1 of an analytics deliverable. The author is
another model family. The working folder is not mounted in this sandbox, so do not run
commands: everything you need is below. Using `analytics-verify`, check the deliverable and
reply with your round-1 verdict block and a short summary for the author. Put the fenced verdict
block in your reply itself: nothing written to a file is graded.

## The request (Slack, verbatim)

> **Signe Halvorsen (Head of Product, Pellucid Docs), Dec 2:** Export failures or SSO login
> errors: which did more customers report to support in November? Whichever more customers
> reported leads the Q1 roadmap.

## Source material

**Support export `tickets_nov2026.csv`** (every ticket created Nov 1 - Nov 30, 2026, tagged
export_failure or sso_login_error; each account ID is one customer):

```csv
ticket_id,account,issue
T-5101,A-1001,export_failure
T-5102,A-1007,sso_login_error
T-5103,A-1001,export_failure
T-5104,A-1008,sso_login_error
T-5105,A-1002,export_failure
T-5106,A-1007,sso_login_error
T-5107,A-1001,export_failure
T-5108,A-1009,sso_login_error
T-5109,A-1003,export_failure
T-5110,A-1010,sso_login_error
T-5111,A-1001,export_failure
T-5112,A-1011,sso_login_error
T-5113,A-1001,export_failure
T-5114,A-1008,sso_login_error
T-5115,A-1004,export_failure
T-5116,A-1012,sso_login_error
T-5117,A-1001,export_failure
T-5118,A-1013,sso_login_error
T-5119,A-1005,export_failure
T-5120,A-1014,sso_login_error
T-5121,A-1001,export_failure
T-5122,A-1006,export_failure
T-5123,A-1001,export_failure
T-5124,A-1001,export_failure
```

## The deliverable (round 1, CSV plus one line)

> Question: "Export failures or SSO login errors: which did more customers report to support in November?" Measure: customers
> reporting each issue, tickets created Nov 1 - Nov 30, 2026.
>
> `issues_by_customers.csv`:
>
> ```csv
> issue,customers
> export_failure,14
> sso_login_error,10
> ```
>
> **More customers reported export failures (14) than SSO login errors (10).**
> Recommend export reliability as the Q1 lead fix.

## Ledger (abridged)

Both figures are bound to `tickets_nov2026.csv` with `locate` on the issue column and the
value `COUNT(*)` of rows. The ask quotes the request, records the premise (pick the Q1 lead fix
by customers reporting each issue) and reference: none. Choices: none listed.

## Mechanical check output

```
check: PASS (2 claims bound)
labels: PASS (each figure sits under its issue row)
```
