# Web apps, APIs and frontends

Easy to miss:

- **Migrations against the running version.** A column dropped or renamed while deployed code still reads
  it; `NOT NULL` without a default on a large table; a backfill inside the schema migration. Check the
  deploy order, not only the SQL.
- **Edges of a request.** Numeric strings coerced silently; server and client rendering that disagree;
  generated clients edited by hand.
- **Hand-rolled** sessions, JWT checks, CSRF, dialogs, menus or date pickers the framework or platform has.
- **Slow by structure.** Awaits in sequence that could run together; one import that pulls a whole library
  into the main bundle (prove it with the bundle report).
- **Focus.** `aria-hidden` on something focusable; focus dropped to `body` after a route change or a
  deleted row.
- **Layout shift and jank.** Font swaps with no fallback metrics, banners above content, layout reads
  inside a loop that writes styles.

Not a finding: a server check the client repeats, at a trust boundary; duplication across parts of the
product that change for different reasons.
