# Full-stack and software engineering

Load for web apps, APIs, services and libraries. Trace a real request: client call →
route → validation → authz → service → storage → response → client state. Most bugs sit
where one layer assumes another checked.

## Silent failures and bugs

- **Authorization at the wrong layer.** The UI hides a button the endpoint never guards;
  an ID from the path or body trusted without an owner or tenant clause (IDOR); a list
  endpoint tenant-filtered on only some paths; middleware a new router mount skipped.
  PROVEN: a test or local request as a second user returns another user's data.
  SUSPECTED: the handler queries by `params.id` with no owner or tenant clause.
- **Contract drift.** A renamed or nullable field, an enum value added on one side, a
  date sent as local time, cursors the client rebuilds. Diff the schema (OpenAPI, SDL,
  shared types, Zod or Pydantic) against what each side actually reads.
  PROVEN: a type check or contract test fails, or a recorded response violates the schema.
- **Mass assignment.** One route's schema strips unknown keys while another passes them
  to the ORM; numeric strings coerced silently.
- **Non-idempotent writes under retry.** Webhook redelivery, double-submit, at-least-once
  consumers: a create with no idempotency key or unique constraint; a payment or email
  sent before the transaction commits.
  PROVEN: calling the handler twice in a test yields two rows or two side effects.
- **Concurrency.** Read-modify-write with no lock or version column; check-then-insert
  races on uniqueness; a network call held inside a transaction.
- **Migrations that break the running version.** Dropping or renaming a column the
  deployed code still reads; `NOT NULL` without a default on a large table; a backfill
  inside the schema migration. Check expand-then-contract against the deploy order.
- **Errors that lie.** `catch` returning `[]` or `200 OK`; a fallback that substitutes
  defaults silently; a `finally` that swallows.
- **Stale caches.** Keys missing tenant, locale or auth scope; invalidation on one write
  path only; client caches not invalidated after a mutation; SSR and hydration disagreeing.
- **Hidden performance cliffs.** A barrel or top-level import pulling a whole library into
  the main bundle; sequential `await` waterfalls; N+1 queries behind a list view.
  PROVEN: bundle analyzer output, or a query log showing the repeats.

## Workslop traps

- **Over-engineering.** Controller → service → repository → DTO layers that only forward
  for CRUD; a queue, event bus or second service for a single-team app on one database;
  a custom state store over the data-fetching cache; GraphQL in front of one client.
- **Reinvented wheels.** Hand-rolled sessions, JWT checks, CSRF, form validation, retrying
  fetch wrappers, `Intl` formatting or env loading the framework already ships.
- **Over-testing.** One validation case at unit, integration and end-to-end level;
  snapshot walls of component trees; tests asserting a mocked repository's exact call
  args; per-browser end-to-end runs of browser-independent logic. A shared schema or type
  often catches the same fault with no test.
- **Dead weight.** Duplicate fetch or date helpers; flags fully rolled out but still
  branched on; env vars in `.env.example` read nowhere; hand-edited generated clients.

## Track 1 smells

- "You broke the other page" or "X uses that endpoint": no consumer map or contract test.
- Repeated "run the migration first" or "the types are generated": codegen and setup are
  not wired into the dev command.
- Tests green, feature broken in the browser: no smoke check on that flow.
- Corrections about the package manager, workspace or env file.

## Static checks (read-only)

```bash
git ls-files | grep -E '(routes|controllers|handlers|api)/' | head -50   # entrypoints
git grep -noE 'params\.(id|userId)' -- '*.ts' '*.js' '*.tsx' '*.jsx'   # IDOR hunt starting points
git log --oneline -- '**/migrations/**' | head -20  # migration history to check order
```

## Gated executable checks

These run project code. Follow the gate in `SKILL.md` first.

```bash
npx --no-install tsc --noEmit --incremental false   # type drift
npx --no-install eslint .           # config and plugins are project code; no --fix, no --cache
npx --no-install knip               # unused files, exports, deps (if installed)
npx --no-install depcheck           # unused or missing deps
CI=1 npx --no-install jest --ci     # --ci: never writes new snapshots
CI=1 npx --no-install vitest run    # CI=1: never writes new snapshots
PYTHONDONTWRITEBYTECODE=1 python -m pytest -q -x -p no:cacheprovider   # Python services
```

Read the `test` script before using `npm test`: it can migrate, seed or call out.
`--no-install` keeps `npx` from downloading a tool the project does not already carry.
Run a local server or tests only against local or test databases, never a shared one.

## Do not flag

- Duplication across clearly separate bounded contexts where coupling would cost more.
- Defensive checks at a trust boundary (public API input) even if the client validates.
- Comments explaining a browser, framework or vendor quirk with a link.
