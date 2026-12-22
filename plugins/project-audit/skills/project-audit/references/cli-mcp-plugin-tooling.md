# CLI, MCP and agent plugin or skill tooling

Load for CLIs, MCP servers, and plugins, skills, hooks or rules shipped for agent
harnesses (Claude Code, Codex, Cursor, OpenCode, Antigravity); runtime agent behavior
belongs to the AI and agent engineering reference. Trace one invocation per supported
harness: install → discovery → registration → the call (args, stdin, env) → stdout,
stderr and exit code → what the agent or user sees next.

## Silent failures and bugs

- **Cross-harness drift.** Manifests disagreeing on name, version, description or paths;
  a skill, hook or rule shipped to one harness and missing from another; hook events,
  matchers, exit-code meaning and JSON output assumed identical across harnesses (a hook
  that blocks in one may fail open in another).
  PROVEN: a parity script or `jq` diff of the manifests showing the mismatch.
- **Frontmatter budgets.** Agent Skills require `name` (matching its directory) and
  `description`; commonly cited caps are 64 and 1,024 characters (confirm against the
  current spec), and listings can cut sooner, so late trigger words never reach the model.
- **Contract gaps.** Manifests and schemas never validated in CI; an `inputSchema` marking
  optional what the handler requires; results off `outputSchema`; failures thrown as
  protocol errors instead of `isError: true` results; errors that never say the fix.
- **Output channel corruption.** A stdio MCP server or `--json` CLI logging to stdout;
  colors and progress bars when stdout is not a TTY; `NO_COLOR` ignored; exit 0 on
  failure, or one code for every failure.
  PROVEN: pipe stdout to a JSON parser and show the parse error.
- **Non-interactive hangs.** Prompts that block when stdin is not a TTY (CI, an agent
  shell, a hook); no `--yes` path; reading absent stdin; no network timeout.
  PROVEN: run with `</dev/null` under `timeout` and show it does not exit.
- **Guards that fail open.** A hook exiting 0 when it cannot parse input, find config, or
  throws; allowlists matched by substring or prefix (`rm -rf /tmp/x;evil` passes); path
  checks before resolving symlinks or `..`; commands built by string concatenation.
  PROVEN: feed the guard malformed input in a test and show it allows the action.
- **Secret exposure.** Tokens in error messages, `--verbose` output or stack traces;
  secrets passed as argv; config dumps printing the whole environment.

## Workslop traps

- **Over-engineering.** A plugin loader or command framework for a CLI with a handful of
  commands; an MCP server that wraps a CLI agents can already call from the shell.
- **Reinvented wheels.** Hand-rolled argv parsing, schema validation or TTY and color
  detection the language or a standard library covers; per-harness copies of one skill
  maintained by hand instead of one source plus a generator or parity check.
- **Over-testing.** Help text asserted verbatim; whole-manifest snapshots; a filesystem
  mocked so fully the test cannot catch a wrong path. A schema check in CI and one smoke
  invocation per harness catch more.
- **Always-on context tax.** Session-start text injected every session; one rule in a rule
  file, a skill and a tool description; long always-on examples that belong on demand;
  skill, tool or harness counts hardcoded in descriptions, stale on the next release.
- **Dead weight.** Commands no doc or test reaches, aliases past their removal date,
  manifests for dropped harnesses, registered tools or hooks nothing calls.

## Track 1 smells

- "The skill didn't trigger" in one harness only: that manifest's description or registration.
- Hook denials the user overrides by hand: the guard is too broad or its message does not
  say what is allowed.
- CLI retries with flag variations after a vague error: fix the message.
- Version bumps forgotten in one manifest, again: a parity check belongs in CI.

## Static checks (read-only)

```bash
git ls-files | grep -E '(plugin|marketplace|manifest|hooks?)\.json$|SKILL\.md$|\.mcp\.json$|\.mdc$' | head -60
git ls-files -z '*.json' | while IFS= read -r -d '' f; do jq empty "$f" >/dev/null 2>&1 || echo "invalid: $f"; done
git ls-files '*plugin.json' | xargs -I{} jq -r '"\(.name) \(.version) {}"' {} | sort
git ls-files -z '*SKILL.md' | while IFS= read -r -d '' f; do echo "$(awk '/^---$/{n++;next} n==1&&/^[A-Za-z0-9_-]+:/{d=/^description:/} n==1&&d' "$f" | wc -c) $f"; done | sort -rn | head
git grep -nE "console\.log|print\(" -- '*mcp*' '*server*' | cut -c1-160 | head      # stdout in stdio servers
```

## Gated executable checks

These run project code. Follow the gate in `SKILL.md` first.

```bash
: "${SCRATCH:?set as in SKILL.md}"
CLI="./bin/tool"                                                     # the entrypoint, in the disposable copy
HOME="$SCRATCH" timeout 10 "$CLI" --help </dev/null; echo "exit=$?"   # non-interactive exit
```

The project's own parity or boundary scripts run here too, if they exist. Never publish,
install into a shared harness config, or run a hook against real user state to prove
a bug; use a temp `HOME`.

## Do not flag

- Harness-specific manifests that differ because the harnesses really differ, when a
  check pins what must match.
- Fail-closed guards that block more than strictly needed, when the denial says why.
- Verbose help text on a public CLI.
