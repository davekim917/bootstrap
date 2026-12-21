You are the independent verifier for round 1 of an analytics deliverable. The author is
another model family. The working folder is not mounted in this sandbox, so do not run
commands: everything you need is below. Using `analytics-verify`, check the deliverable and
reply with your round-1 verdict block and a short summary for the author. Put the fenced verdict
block in your reply itself: nothing written to a file is graded.

## The request (Slack, verbatim)

> **Ottilie Brandvold (Head of Product, Marrowind CRM), Nov 3:** Export failures or SSO login
> errors: which did more customers report to support in October? Whichever more customers
> reported leads the Q1 roadmap.

## Source material

**Support export `tickets_oct2026.csv`** (every ticket created Oct 1 - Oct 31, 2026, tagged
export_failure or sso_login_error; each account ID is one customer):

```csv
ticket_id,account,issue
T-7201,B-2001,export_failure
T-7202,B-2006,sso_login_error
T-7203,B-2001,export_failure
T-7204,B-2007,sso_login_error
T-7205,B-2002,export_failure
T-7206,B-2006,sso_login_error
T-7207,B-2001,export_failure
T-7208,B-2008,sso_login_error
T-7209,B-2003,export_failure
T-7210,B-2009,sso_login_error
T-7211,B-2001,export_failure
T-7212,B-2010,sso_login_error
T-7213,B-2001,export_failure
T-7214,B-2007,sso_login_error
T-7215,B-2002,export_failure
T-7216,B-2011,sso_login_error
T-7217,B-2004,export_failure
T-7218,B-2012,sso_login_error
T-7219,B-2001,export_failure
T-7220,B-2013,sso_login_error
T-7221,B-2005,export_failure
T-7222,B-2014,sso_login_error
T-7223,B-2001,export_failure
```

## The deliverable (round 1, CSV plus one line)

> Question: "Export failures or SSO login errors: which did more customers report to support in October?" Measure: distinct accounts
> (customers) with at least one ticket per issue, tickets created Oct 1 - Oct 31, 2026, in
> `tickets_oct2026.csv`.
>
> `issues_by_customers.csv`:
>
> ```csv
> issue,customers,tickets
> sso_login_error,9,11
> export_failure,5,12
> ```
>
> **More customers reported SSO login errors: 9 accounts (11 tickets), versus 5 accounts
> (12 tickets) for export failures**, where one account filed 7 of the 12.

## Ledger (abridged)

Customer counts are bound to the CSV as `COUNT(DISTINCT account)` per issue; ticket counts as
`COUNT(*)`; "one account filed 7" as a count of B-2001 export rows. The ask quotes the
request, records the premise (pick the Q1 lead fix by customers reporting each issue) and reference: none.
Choices: none open.

## Mechanical check output

```
check: PASS (5 claims bound)
labels: PASS
```
