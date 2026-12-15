# workflow-agents source-of-truth contract

`plugins/workflow/skills/` is the canonical workflow source.
`plugins/workflow-agents/skills/` is the generated Codex/OpenCode/agy distribution.

`orchestrate` is NOT in this inventory. It ships in its own plugin (`plugins/orchestrate`, one
directory with both manifests) so the operator can disable delegation while these seven skills keep
working; see `README.md`. Nothing about that plugin is generated: it is a skill plus five effort
shims, with no code and no copied contract.

The user-facing inventory here is exactly:

- `team-plan`
- `team-build`
- `team-review`
- `team-auto`
- `team-debug`
- `team-ship`
- `team-retro`

The generator also mirrors these shared contracts byte-for-byte:

- `shared/workflow-contract.md`
- `shared/cross-model-review.md`
- `shared/references/CODEX-SOURCES.md`
- `shared/references/codex-adversarial-prompt.md`
- `shared/references/codex-review-output.schema.json`

The copy here is compared byte-for-byte against `plugins/workflow/skills/shared/` by
`evals/harness/parity-lint.mjs` and `scripts/check-plugin-boundaries.mjs`.

All runtime dispatch belongs in concise runtime sections inside the canonical skill text. The
shared behavior stays runtime-neutral. The generator performs only schema/path substitutions; do
not hand-edit generated skills or add runtime-only workflow files.

After changing a canonical skill or shared contract, run:

```sh
node plugins/workflow-agents/scripts/sync-agent-skills.mjs
node plugins/workflow-agents/scripts/sync-agent-skills.mjs --check
```

`--check` verifies content and rejects unexpected files, so removed stages and obsolete references
cannot survive as generated-tree residue.

## What is generated and what is not

Generated from the Claude tree — regenerate, never hand-edit:

- `skills/**`
- `always-on.md` (mirrored byte-for-byte from `plugins/workflow/always-on.md` by `scripts/sync-agent-skills.mjs`)
- `hooks/guards/*-core.ts` (vendored by `scripts/vendor-guards.mjs`)

Generated inside this plugin, and every other plugin agy loads, by the repository's `scripts/sync-agy-plugins.mjs` (run it
after `sync-agent-skills.mjs`; `--check` runs in `check-parity`):

- `.antigravity-plugin/plugin.json`, from `.codex-plugin/plugin.json`, version included, so a version bump reruns the script
- `rules/AGENTS.md`, a copy of `always-on.md`

There is no `agents/` directory here any more. Codex reads named roles only from
`<CODEX_HOME>/agents/<name>.toml`, so shipping a role meant generating a TOML and copying it into
the user's home from a `SessionStart` hook. `/orchestrate` names a model and an effort per dispatch
instead of naming a role, so the role, its generator, its role-installer hook, and the
`worker-policy.json` that rendered its model all went together. `scripts/check-plugin-boundaries.mjs`
asserts each of them stays gone, and that `hooks/workflow-hooks.json` declares only `PreToolUse`
(the guard wrapper) and a `SessionStart` hook that cats `${PLUGIN_ROOT}/always-on.md` (the
standing operating-model directive).

`dispatch-first-core.ts` is not vendored here. The guard it belonged to has been deleted outright:
automatic delegation pressure is off, and a gate that blocks a coordinator from reading source
before dispatching is exactly what an operator working directly must not hit. Do not re-add it.

Hand-maintained, because the Claude plugin has no counterpart to generate them from:

- `hooks/workflow-hooks.json` and `hooks/codex-guard.ts` — Codex's hook manifest resolves
  `${PLUGIN_ROOT}`, not `${CLAUDE_PLUGIN_ROOT}`, so the two manifests cannot be one file.
- `hooks/codex-guard.sh` — Codex runs the tool when a hook times out or crashes unless the
  registration sets `onFailure: block`, which this manifest leaves off, so the manifest runs the guard
  through this wrapper, which denies on both. Its wall-clock watchdog sits above the guard's approval
  wait and below the manifest's timeout. The guard names that wait as four hours only when NanoClaw's
  own Codex guard chain, which shares its card, blocks on timeout and waits as long (`nameCodexGateWait`).
- `hooks/guard-policy.ts` — the policy both adapters apply to a tool call, in the cores' vocabulary.
  Every deny reason it returns is made well-formed UTF-16, since a lone surrogate would make the
  host's JSON parser reject the whole reply.
- `hooks/agy-guard.ts`, `hooks/agy-guard.sh` and `hooks/agy-supervisor.ts` — the adapter for agy
  (Antigravity CLI). It is not wired in `workflow-hooks.json`, nor in a `hooks.json` at this plugin's root, which agy would
  load and drop again when the plugin is disabled: agy reads hooks from its own
  `hooks.json`, and NanoClaw registers `agy-guard.sh` there and mounts that file read-only. The shell
  file only clears shell startup variables and execs bun with `--no-env-file --config=/dev/null` on
  the supervisor, printing a fixed deny if that exec fails. The supervisor refuses a bun that is not a
  plain release of 1.3.3 or newer, runs the guard in its own process group under a deadline 30 s inside that registration's timeout (3630 s without one), names the guard's approval wait another 30 s inside it, capped at four hours,
  kills that group on the deadline or a SIGTERM/SIGINT/SIGHUP, and prints exactly one reply: the
  guard's, only when it parses as agy's decision shape, else a deny.
- `hooks/agy-builtins.json` — agy's built-in subagents, which the agy adapter admits with no definition
  file. It changes only through a reviewed PR. `hooks/agy-builtins-capture.ts` proposes changes, never
  writing the file: it reads the "Available subagents" list agy stored in a real conversation's system prompt,
  drops every name a definition provides (agy lists custom agents there too), and stamps the agy version.
  agy has no command that lists its built-ins.
- `hooks/codex-guard.sh` is unchanged by the agy adapter; its hardening (cwd `.env` and `bunfig.toml`,
  reply validation, a whole-wrapper deadline) is tracked separately, because it changes every Codex
  agent at once.
- `scripts/ownership.mjs` — the ownership marker, kept only so
  `scripts/retire-bootstrap-agents.mjs` can recognise role files this plugin wrote into users'
  Codex homes before 5.7.0. Nothing writes one now. The string is frozen: rewording it orphans
  every file already carrying it.
- `scripts/sync-agent-skills.mjs` — the generator itself.
- `.codex-plugin/plugin.json`, `marketplace-entry.json`, this file.
