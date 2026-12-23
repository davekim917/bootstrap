# Web apps, APIs, frontends and their deploys

Easy to miss:

- **Migrations against the running version.** A column dropped or renamed while deployed code still
  reads it; `NOT NULL` without a default on a large table; a backfill inside the schema migration.
  Check the deploy order, not only the SQL.
- **No way back.** A rollback that needs an unwritten manual step; a feature flag with no off path.
- **Alerts on machines only,** none on errors or latency a person would notice.
- **Edges of a request.** Numeric strings coerced silently; server and client rendering that disagree;
  generated clients edited by hand.
- **Hand-rolled** sessions, JWT checks, CSRF, dialogs, menus or date pickers the framework or
  platform has.
- **Focus.** `aria-hidden` on something focusable; focus dropped to `body` after a route change or a
  deleted row.

Not a finding: a server check the client repeats, at a trust boundary; duplication across parts of the
product that change for different reasons.
