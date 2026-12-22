# Product analytics and event instrumentation

Load for product-analytics or CDP SDKs, `track` / `identify` / `page` wrappers, tracking
plans and event forwarding. Trace one event from user action through SDK batching,
collector and destinations to the table a metric reads; then one person from anonymous
visit through login, a second device, logout, and another user on that device.

## Silent failures and bugs

- **Plan and code drift.** Planned events nothing emits; emitted events off the plan;
  required properties missing at some call sites; one property typed two ways.
  PROVEN: event names and properties extracted from every call site, diffed against the
  plan. SUSPECTED: untyped objects passed to a generic wrapper.
- **Naming drift.** `Order Completed` and `order_completed` counted as separate events; a
  rename shipped with no mapping, breaking the metric at release.
  PROVEN: a read-only query grouping names case-insensitively finds several spellings.
- **Double-firing.** An effect whose dependency is rebuilt every render; page views from a
  router listener and a layout; retries without a stable message ID; one conversion sent
  by client and server. Strict Mode double-fires effects in development only, so confirm
  a dev double count on a production build.
- **Dropped events.** Track-then-navigate cancelling the request (needs `sendBeacon`,
  `keepalive` or a beacon transport); flushing on `beforeunload`, which mobile browsers
  often skip; calls before SDK init; collectors blocked with no first-party proxy.
- **Consent leaks.** Events sent before consent resolves; a pre-consent queue flushed
  regardless of the answer; one destination honoring opt-out while another keeps
  receiving; server-side forwarding that never checks consent.
- **Identity errors.** `identify` after the first `track`, leaving sign-up anonymous;
  alias or merge called twice or out of order; no `reset` on logout, merging the next
  user on a shared device; email as user ID; server events without the anonymous ID.
- **PII leakage.** Email, phone or free text in properties; full URLs with tokens or reset
  links in page events; unmasked session replay or error breadcrumbs; PII to ad pixels.
  PROVEN: the payload from a local run or fixture, value redacted.

## Workslop traps

- **Over-engineering.** An in-house event bus or abstraction wrapping every SDK call; a
  custom collector pipeline where the CDP or warehouse-native collection already works;
  autocapture plus manual tracking of every click with no question it answers.
- **Reinvented wheels.** Hand-rolled queueing, batching or retry around an SDK that
  already batches; a custom anonymous-ID cookie beside the SDK's; homegrown schema
  checks instead of typed wrappers generated from the plan.
- **Over-testing.** Tests asserting a mocked SDK was called, never checking the event name
  and required properties against the plan; payload snapshots that churn on every new
  property. A typed wrapper generated from the plan catches the class at compile time.
- **Dead weight.** Events nobody queries, duplicate wrappers, unused property constants,
  SDKs for retired destinations still loaded on every page (a performance and privacy cost).

## Track 1 smells

- Repeated "is that event in the plan?": the plan is not machine-readable or CI-checked.
- Corrections about event naming or casing: a lint rule or typed wrapper, not a reminder.
- A new `track` call added beside an existing one for the same action.
- Dashboards questioned after each release: no volume monitor on the metric's events.

## Static checks (read-only)

```bash
git ls-files | grep -iE '(analytics|tracking|telemetry|events?)[^/]*\.(ts|tsx|js|py|ya?ml|json)$' | head -40
git grep -noE "\b(track|page|screen)\([[:space:]]*['\"][^'\"]+['\"]" -- '*.ts' '*.tsx' '*.js' '*.jsx' | head -60
git grep -noE '\b(identify|alias|reset)\(' -- '*.ts' '*.tsx' '*.js' '*.jsx' | head -30
# Heuristic, not a clean bill: misses effects longer than 8 lines and calls behind a wrapper
git grep -nE -A8 'useEffect\(' -- '*.ts' '*.tsx' '*.js' '*.jsx' | grep -E '\b(track|page)\(' | sed -E 's/\b(track|page)\(.*/\1(/' | head -40
git grep -noE 'sendBeacon|keepalive|pagehide|visibilitychange|beforeunload' -- '*.ts' '*.tsx' '*.js' '*.jsx' | head
# Location and field name only: the matched line can hold a real value
git grep -noiE '\b(track|identify)\([^)]*\b(email|phone|address|password)' -- '*.ts' '*.tsx' '*.js' '*.jsx' | sed -E 's/^([^:]+:[0-9]+):.*(email|phone|address|password)$/\1: \2/I' | head
```

Read-only warehouse checks, one bounded window, with a read-only role:

```sql
SELECT LOWER(REPLACE(REPLACE(event, ' ', ''), '_', '')) AS k, COUNT(DISTINCT event)
FROM <events> WHERE <ts> >= :start GROUP BY 1 HAVING COUNT(DISTINCT event) > 1;
SELECT <message_id>, COUNT(*) FROM <events> WHERE <ts> >= :start
GROUP BY 1 HAVING COUNT(*) > 1 LIMIT 50;
```

## Gated executable checks

These run project code. Follow the gate in `SKILL.md` first.

Capturing a payload from a local run needs the app running: the disposable copy, the
collector stubbed or pointed at localhost, and the value redacted before it is printed.

Never send test events to a production project or destination to prove a bug.

## Do not flag

- One event sent client- and server-side by design, deduped on a shared ID shown working.
- Extra properties beyond the plan when the plan explicitly allows them.
