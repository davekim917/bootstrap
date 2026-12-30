# bootstrap

A risk-scaled delivery workflow for Claude Code, Codex, OpenCode, and agy (Antigravity CLI):

```text
/team plan → /team build → /team review → /team ship
```

In Codex, call the skill as `$team plan`: its `/` menu holds only built-in commands. Plain words work in
every runtime.

Ceremony scales with risk, not file count: a one-file credential or destructive migration still
receives security, rollback, and verification depth.

## Plugins

| Runtime | Plugin | Version | What it provides |
|---|---|---:|---|
| Claude Code | `bootstrap-workflow` | 6.7.0 | The `team` skill, the safety gates, and the always-on operating-model directive |
| Codex / OpenCode / agy | `bootstrap-workflow-agents` | 3.7.0 | The same, runtime-neutral |
| Claude Code / Codex / OpenCode | `bootstrap-orchestrate` | 3.8.5 | `/orchestrate` and the rules for every sub-agent spawn (effort, helper lifetime, model), plus the five effort shims it dispatches to |
| Claude Code / Codex / agy | `wwpd` | 1.2.2 | What Would Poteto Do — the WW*D lens for building software: the senior engineer beside a non-engineer builder, one plain-language call, the next step and the proof |
| Claude Code / Codex / agy | `wwed` | 1.4.2 | What Would Elon Do — the WW*D lens for subtraction and cycle time: Musk's five-step algorithm decides what should exist and what can be cut, fenced off from human gates and irreversible surfaces |
| Claude Code / Codex / agy | `wwdd` | 1.1.3 | What Would Dave Do — the WW*D lens for data trust: the principal data, analytics & AI architect, with BuilderLexicon-precise vocabulary and reconciliation or eval proof |
| Claude Code / Codex / agy | `analytics-verify` | 2.3.0 | Claim ledger, check script and independent-verifier loop for analytics and research deliverables, with an always-on nudge |
| Claude Code / Codex / agy | `test-audit` | 1.6.0 | Authoring gate for tests and the rules that protect an existing one, with an always-on nudge; adapted from OpenClaw (MIT) |
| Claude Code / Codex / OpenCode / agy | `project-audit` | 1.0.0 | `/project-audit [code] [tests] [ci] [comments] [instructions] [sessions]`: audits a project or the areas you name, findings first in one numbered list, nothing changed until you approve by number. Holds what were the `ci-audit`, `comment-audit` and `instruction-audit` skills and `test-audit`'s sweep |
| Claude Code / Codex / OpenCode | `comment-rule` | 2.2.0 | One comment checker for CI, merge gates and write-time feedback: no `file:line` or PR/issue/ticket history in comments; every new comment line listed for a reviewer to judge; an opt-in per-file ratchet |

### WW*D Advisory Family

**One call, the next step, and the proof — through the lens the question needs.** `wwed`,
`wwpd` and `wwdd` are invoke-only advisory skills that share one reply discipline: decide
instead of offering a menu, act on reversible work, stop at human gates, and show proof
rather than claims. Route by the question, not the vocabulary in it:

| Skill | The question it answers | The lens |
|---|---|---|
| `wwed` | Should this exist, or what can be cut? | Subtraction and cycle time, run through THE ALGORITHM in order |
| `wwpd` | How should the software be built, and is it done? | The senior engineer beside a non-engineer builder: one plain-language call plus proof |
| `wwdd` | Is the data, metric, model or experiment trustworthy? | The principal data & AI architect: BuilderLexicon precision, zero silent assumptions |

When several apply, `wwed` cuts first, `wwpd` or `wwdd` builds and proves what survives, and
`analytics-verify` gates any figure that leaves in a deliverable. Each skill's own Boundaries
section carries the same routing.

### Delegation is the agent's choice; how it delegates is not

Automatic delegation pressure is off. Working directly is the normal mode: nothing
tells a session to reach for a sub-agent, and nothing gates a session that reads
source, runs a check, or implements a fix itself.

`bootstrap-orchestrate` adds no standing delegation directive or dispatch-first gate.
Its hooks only settle the model/effort of sub-agent spawns and validate explicit Codex context;
the Codex `SessionStart` entry is a one-line reminder that only the user names a model.

Once a session does delegate, the skill applies. Its description has an agent load it
before any sub-agent spawn, for three rules: every spawn names an effort chosen from the
skill's rubric, a helper is one-shot unless it owns one continuous task (each message to a
live helper re-reads its whole context, so a standing assistant is the costly shape), and
only the user picks a model. On Claude Code the spawn hook enforces the effort rule for
roleless spawns whether or not the skill loaded: a call that names no effort gets `high`,
or the parent's own level when that is lower, because a sub-agent left unset inherits its
parent's level and an `xhigh` session would otherwise pass `xhigh` to every helper. A
second hook, on `SendMessage`, refuses a message to one of the session's own helpers that
ended its last turn more than an hour ago: Claude Code caches a sub-agent's prompt for an
hour, so that message would re-write the helper's whole history at the cache-write price.
The refusal tells the agent to spawn a fresh one-shot helper with a self-contained brief. A
helper that is still mid-turn, or warm, is never refused, so a retained owner working
through its rounds is unaffected, and a person who names the helper in their latest message
can still have it resumed. Invoke
the skill when you want one sub-agent to do all the work in a single thread —
`/orchestrate opus high <task>`, or "use an opus subagent at high effort to …".

Two mechanisms used to create the pressure, and both were deleted rather than moved:
the standing `SessionStart` directive that told every session to load the skill, and
the `dispatch-first` PreToolUse guard, which warned and then BLOCKED a coordinator
that read implementation source or ran a check before dispatching.

The `team` skill still delegates when you invoke it — the shared workflow contract
they load says to hand substantive work to a sub-agent and keep it for the whole task.
That is deliberate: `/team build` is an explicit request for the delegated workflow.
What is gone is the *automatic* pressure, not delegation itself.

### What `/orchestrate` is

A parameterized delegation prompt, plus the every-spawn rules above.

```text
/orchestrate <model> <effort> <task>
```

The first two words are the model and the effort when they look like one; everything
after is the task. Only the user chooses a model: leave it out and the sub-agent runs on the install's default sub-agent model, else the coordinator's,
and on Claude Code the spawn hook drops a model the coordinator named itself. The coordinator chooses effort; left
out, the runtime's native default applies. Settling a spawn sends nothing off the machine. It dispatches ONE
sub-agent, hands it the brief, and keeps that same sub-agent for every later round.

| Parameter | Meaning | Default |
|---|---|---|
| `{model}` | the sub-agent's model, as this runtime names it | native inheritance |
| `{effort_level}` | the effort the sub-agent runs at | deliberate coordinator choice, or native configuration |
| `{rounds}` | coordinate→delegate cycles before stopping | 3 |
| `{done}` | the completion signal | the deliverable is complete with acceptance evidence |

The task text can override the last two: "stop after 5 rounds", "until the numbers
reconcile".

The retained owner implements, tests and repairs in one session. The coordinator
selects the deliverable's check before dispatch and verifies the reported artifact,
command, result and limitations. An explicit user choice of check or verification
owner takes precedence. Independent review, when required, uses a separate reviewer
with fresh context; owner testing does not establish independence. New bounded
Codex workers use `fork_turns: "none"` with a self-contained brief, and the spawn hook
denies any control that inherits the conversation; followups resume the same worker
through build, test and repair.

There is no role behind it, no approved model floor, no helper CLI, and no
cross-provider hop: a Claude session dispatches Anthropic models and a Codex session
dispatches OpenAI models, because that is what each runtime's own tool accepts — ask
for the other and the tool rejects it, which is the report. Dispatch goes through
whatever the runtime already has:

| Runtime | Route | Caveat |
|---|---|---|
| Claude Code | `Agent` tool, `bootstrap-orchestrate:worker-<level>` with `effort: <level>`, then `SendMessage` each round | family alias only (`fable`/`opus`/`sonnet`/`haiku`); no specific version |
| Codex | `spawn_agent` with `model` + `reasoning_effort` + `fork_turns: "none"`, then the same agent id each round | |
| OpenCode | `task` tool, agent `worker-<level>` if present, else the default sub-agent | nothing installs the shims on a bare OpenCode host, so effort may not be settable |

The two caveats are the two places a runtime would degrade silently: the Agent tool
takes only a family alias, so `/orchestrate claude-opus-5 …` gets `opus` and is told so;
and OpenCode runs a default sub-agent when the shim is absent, and says so. Each of
those sentences is gated by its own drift token and a mutation test.

On the last row: nothing in this repo installs the effort shims onto an OpenCode host —
a Codex-shaped manifest cannot ship agents, and OpenCode would not read
`effort` from one anyway. The skill therefore degrades out loud rather than pinning an
effort it cannot pin.

Explicit choices stay intact, and an agent's own effort stays within the
caps below; a coordinator may still deliberately select a normal role or effort from the
task. The Claude Code hook keeps an explicit model only when a
human chose it in their latest turn of the session transcript (user turns, minus tool results, skill loads, harness
notices and, in a NanoClaw container, system- or agent-sent `<message>` envelopes and the quoted
original of a reply). When that turn holds
one of the skill's invocations — `/orchestrate <model> <effort> …` (an `@mention` may precede it) or
"use a <model> subagent at <effort> …" — the latest one decides the model; one that names no model
(`/orchestrate have fable review it`) takes it from its task text by the rule below. Otherwise a turn that
names a model family ("I'd like fable to take a look", "compare Opus and Sonnet", also in quotes, backticks or
Slack markup) keeps an explicit model of that
family. The hook parses no other wording: whether a mention is a request ("not opus", "write a
haiku") is the coordinator's reading. Any other model is dropped, so the spawn runs on the install's default sub-agent model (`CLAUDE_CODE_SUBAGENT_MODEL`), else its parent's, and the hook says so: the spawning agent gets a
note naming the model asked for and the model that runs, and the sub-agent's prompt opens with it. The effort a
call asks for stands. A level the human chose through an invocation is not capped; the model and Claude Code own
what it supports. An agent's own choice is capped for the model that will run (the call's model, else the install's
default sub-agent model, else the parent's): `high` on Fable, `xhigh` on any other. A named role is not capped,
since the hook cannot see which model it runs on. A call that names no effort takes the level of the human's latest invocation, else `high`, or
the parent's level when that is lower; the hook reads the parent's level from the `effort.level` field
Claude Code puts in tool-use hook input, and a parent on a model without effort gets `high`. A model
left omitted follows the client's native resolution rather than a workflow-owned fallback.
The hook looks at most 64 MB back from the transcript's end; a human turn further back counts as none. It starts no
further read once it has run for 5 seconds: the spawn then runs exactly as the agent called it, and the dispatch log says so.

A named role is never rewritten. Claude Code gives a per-call `model` precedence over a role's
own `model` frontmatter, `inherit` included, and a role's effective definition can live where a
hook cannot read it (managed settings, `--agents`). So the spawn hook drops a model and caps effort only
for a roleless spawn (`general-purpose` or no type) or an effort shim; any other `subagent_type` —
built-ins such as `Explore`, project/user custom roles, plugin roles — keeps its installed model.
To run a named role on another model, name it in the call.

On the Codex row: `spawn_agent` accepts `model` and `reasoning_effort` (`SpawnAgentArgs`,
codex-rs 0.154.0, `core/src/tools/handlers/multi_agents/spawn.rs:229-230`), exposed by
default (`multi_agent_v2.expose_spawn_agent_model_overrides`, `core/src/config/mod.rs:1308`).

The one thing the plugin ships besides the skill is five near-empty agent definitions,
`agents/worker-<level>.md`. They do not set effort on their own: Claude Code's docs
list an `effort` frontmatter field, but measured on Claude Code 2.1.310 a dispatch to
any shim with no `effort` parameter runs at the default level, while the `Agent`
tool's per-call `effort` parameter (Claude Code 2.1.292 or later) is honored on every
type. So every dispatch passes `effort` explicitly, and the shim name only labels the level.
The spawn hook also gives any shim call an `effort` field matching the level it runs
at (renaming the shim to match), but the hook fails open, so the skill never relies
on it. Each shim keeps its `effort`
frontmatter, has no `model` field, and carries a single line of body. Not even
`model: inherit`: Claude Code ranks a definition's model, `inherit` included, above
`CLAUDE_CODE_SUBAGENT_MODEL`, so a shim with one would ignore the install's default
sub-agent model. A shim call that names no model runs on that default, else the
parent's. They are not roles, and the drift gates assert exactly that: five files, no
`model` field, and a body too short to hold a contract.

`scripts/plugin-enablement.mjs` prints the composed session for any plugin set, and
`scripts/plugin-enablement.test.mjs` resolves and RUNS the hooks each state registers,
asserting that enabling `bootstrap-orchestrate` adds no directive and no gate:

```bash
node scripts/plugin-enablement.mjs bootstrap-workflow                        # disabled
node scripts/plugin-enablement.mjs bootstrap-workflow bootstrap-orchestrate  # enabled
```

The workflow plugins expose one `team` skill with seven steps; `/orchestrate` ships beside them
in its own plugin:

| Skill | Purpose |
|---|---|
| `/team plan` | First planning entry point; writes the normative `plan.md` and runs its independent review |
| `/team build` | Implements the approved plan with proportional testing and delegation |
| `/team review` | Reviews a plan or implementation, verifies findings, and records evidence |
| `/team auto` | Runs approved plan → build → review, then hands off to `/team ship` |
| `/team debug` | Diagnoses root cause from evidence before changing production code |
| `/team ship` | Merges on readiness and posts an FYI; holds for a human only on the scheduled release and genuine decisions |
| `/team retro` | Finds repeat mistakes in a delivery, session or time window and ranks how to make each impossible |

`/team plan` absorbs requirements, constraints, architecture, acceptance criteria, and execution
decomposition. `/team review` selects QA, drift, security, performance, best-practice, and domain
lenses only when the actual risk warrants them. A finding becomes MUST-FIX only after the lead
traces it to a violated invariant or concrete failure mode.

`/team auto` shares a maximum of 3 corrective rounds across build/test/review, with one
reconsideration on repeated failure signatures. No progress or repeated workflow-created obstruction
stops the run; a second productive failure alone does not. It hands off to `/team ship`, which merges on readiness with an FYI and holds only on its second tier (scheduled production release, irreversible data, credentials, external publishing, spend, direction).

## Workflow artifacts

Substantial work uses two minimal durable artifacts; simple tasks can report evidence in chat:

- `docs/specs/<feature>/plan.md` — the approved product, design, and execution contract.
- `docs/specs/<feature>/run.md` — current stage, verified findings, actual reviewer/model details,
  and verification evidence valid for the exact artifact, environment and command.

`docs/specs/<feature>/.team-auto-active` is an ephemeral concurrency sentinel, not another review
document. It is removed on normal exit and recovered after two hours without refresh.

## Cross-model review

Independent other-family review is mandatory at both consequential gates:

1. `/team plan` reviews the raw proposed plan before consequential implementation.
2. `/team review --implementation` reviews the approved plan plus raw implementation diff.

Routine work does not automatically need both gates; explicit requested reviews are honored.
Choose the other family relative to the artifact author, not the coordinator.
The review receives source artifacts, not the lead model's conclusions, and is non-mutating.
Findings are hypotheses until verified by the lead. The plugin explicitly selects reviewer model and
effort and ignores host and container Codex configuration. The Codex model is named because Codex's own
default can be a small tier. It is named as the Astra family, not a versioned id: a host `codex` that
resolves family words (NanoClaw's) runs the current Astra id. With any other `codex`, the reviewer puts the listed
Astra id of lowest `priority` in `codex debug models --bundled` in place of `astra` before the run. The run header's `model:` line is
recorded, and a small tier there stops the review. The Codex review and analytics-verify defaults live in
`codex-review-defaults.json`; edit it and run `node plugins/workflow-agents/scripts/sync-agent-skills.mjs` to update every file.

Claude-authored artifact reviews use (medium default, explicit validated overrides allowed):

```bash
codex exec \
  --ignore-user-config \
  -m astra \
  -c 'model_reasoning_effort="medium"' \
  -s read-only
```

Codex-authored artifact reviews use:

```bash
claude -p \
  --model opus \
  --effort high \
  --safe-mode \
  --no-session-persistence \
  --permission-mode plan \
  --tools "" \
  --strict-mcp-config \
  --output-format json
```

Each external reviewer runs in the foreground with a 60-minute process ceiling. For Codex,
`-s read-only` is the write boundary: `--ignore-user-config` drops the user config's guard hooks, so
the sandbox is what keeps a reviewer steered by the content it reviews from changing anything. Where
Codex's sandbox cannot start (a container without user namespaces), every command the reviewer tries
fails and it reviews the stdin bundle alone, so the bundle carries the diff's direct callers and the
contracts it touches. Missing or unauthenticated CLIs, unsupported flags, timeouts,
non-zero exits, and malformed or empty output are recorded distinctly in `run.md`. The workflow
does not retry automatically or call a same-family pass “diverse.” Manual work asks the user
whether to proceed with degraded coverage; `/team auto` stops once.

## Delegating work

The `team` steps hand substantive work — design, implementation, research,
debugging, judgment-heavy review — to a sub-agent, and keep that same sub-agent for
the whole task. Independent review still starts in a fresh context, because a reviewer
is chosen for independence from the artifact's author.

There is no approved model floor and no named worker role. Pick the effort at dispatch
from the task shape, name a model only when the user did, record what you actually
picked, and retain it for that sub-agent's build/test/fix loop. `shared/workflow-contract.md` carries the
effort rubric: `low` for mechanical work, the dispatched default for bounded
implementation, `high` for debugging without a known root cause or a trust-boundary
change, `xhigh` when `high` did not resolve it, `max` only on evidence that `xhigh`
was insufficient.

The previous release pinned all of this to one hand-edited JSON policy file in the
workflow plugin. It rendered a named worker agent definition, a Codex role TOML, a
`SessionStart` installer that copied the TOML into the user's Codex home, and a Node
CLI transport mirrored into four plugins. Every piece of that is deleted. Naming a
model and an effort at dispatch is the thing the policy existed to decide, and the
runtime's own sub-agent tool is the transport. Upgrading needs no cleanup on your
side: the role only ever reached a Codex home through that installer, and
`node scripts/retire-bootstrap-agents.mjs` removes marker-owned leftovers, and
`worker-frontier` is on its list — a home the old installer wrote to keeps that file
otherwise, still pinned to the old model and still offered as an agent type.

Record saved defaults, requested settings and actual runtime metadata separately: a
saved setting does not prove what the session ran at. Existing conversational approval
survives factual and test-detail plan refinements; new product, scope, trust and
destructive boundaries keep their gates. Reuse evidence only for the unchanged
artifact, environment and command, and invalidate it after relevant changes.


## Install

### Claude Code

```text
/plugin marketplace add davekim917/bootstrap
/plugin install bootstrap-workflow@davekim917-bootstrap
/plugin install bootstrap-orchestrate@davekim917-bootstrap
/plugin install wwpd@davekim917-bootstrap
/plugin install wwed@davekim917-bootstrap
/plugin install wwdd@davekim917-bootstrap
/plugin install analytics-verify@davekim917-bootstrap
/plugin install test-audit@davekim917-bootstrap
/plugin install project-audit@davekim917-bootstrap
/plugin install comment-rule@davekim917-bootstrap
```

### Codex

**One-time upgrade to workflow-agents 2.70.1 from an older local checkout.** Before pulling
the release, delete the old `plugins/workflow-agents/hooks/node_modules/` directory and the
old untracked `plugins/workflow-agents/hooks/bun.lock` from the marketplace checkout.
Leave `plugins/workflow/hooks/node_modules/` in place for Claude Code and OpenCode.

After pulling, keep the new tracked `plugins/workflow-agents/hooks/bun.lock`. If you already
pulled, remove only the old dependency directory and verify the lockfile matches the release.
Before the first Codex reinstall or NanoClaw container snapshot, run
`git ls-files --others -- plugins/workflow-agents` from the checkout root. It must print nothing.
Codex copies leftover files into the cache even though the bundled guard no longer loads them.

```bash
codex plugin marketplace add davekim917/bootstrap --ref main
codex plugin add bootstrap-workflow-agents@davekim917-bootstrap
codex plugin add bootstrap-orchestrate@davekim917-bootstrap
codex plugin add wwpd@davekim917-bootstrap
codex plugin add wwed@davekim917-bootstrap
codex plugin add wwdd@davekim917-bootstrap
codex plugin add analytics-verify@davekim917-bootstrap
codex plugin add test-audit@davekim917-bootstrap
codex plugin add project-audit@davekim917-bootstrap
codex plugin add comment-rule@davekim917-bootstrap
```

For a local checkout at `~/plugins/bootstrap`:

```bash
codex plugin marketplace add ~/plugins/bootstrap
codex plugin add bootstrap-workflow-agents@davekim917-bootstrap
codex plugin add bootstrap-orchestrate@davekim917-bootstrap
codex plugin add wwpd@davekim917-bootstrap
codex plugin add wwed@davekim917-bootstrap
codex plugin add wwdd@davekim917-bootstrap
codex plugin add analytics-verify@davekim917-bootstrap
codex plugin add test-audit@davekim917-bootstrap
codex plugin add project-audit@davekim917-bootstrap
codex plugin add comment-rule@davekim917-bootstrap
```

Codex loads the plugin from its cache through `.codex-plugin/plugin.json`; do not copy workflow
skills or agent definitions into a user home.

`codex plugin add` is what writes the `[plugins."<name>@davekim917-bootstrap"]` stanza with
`enabled = true` into `~/.codex/config.toml`. Enablement is **per plugin and opt-in**, so an
existing Codex install does not pick up `bootstrap-orchestrate` when the marketplace gains
it — run the `add` above (or add the stanza by hand) once per host.

**Upgrading to `project-audit`.** It replaces the `instruction-audit` plugin, `ci-audit` (in `test-audit`) and
`comment-audit` (in `comment-rule`). On Claude Code, `instruction-audit` turns into it through the marketplace's `renames`;
without that plugin, install `project-audit`. On Codex run `codex plugin add project-audit@davekim917-bootstrap`, then
`codex plugin remove instruction-audit@davekim917-bootstrap`. Codex 0.176 and later lists skills by name only; to have
it pick this one from a plain question, set `omit_skill_descriptions = false` under `[features]` in `~/.codex/config.toml`.

### agy (Antigravity CLI)

Every Codex plugin except `orchestrate` and `comment-rule` is also a native agy plugin: `.antigravity-plugin/plugin.json`
beside the other manifests, its `skills/`, and `rules/AGENTS.md` where the plugin ships `always-on.md`. Register the
checkout once, by creating `~/.gemini/config/plugins.json` yourself (an agent cannot: the agy guard protects that
directory):

```json
{
  "entries": [
    { "path": "/path/to/operator-owned/bootstrap/plugins" }
  ]
}
```

**Register a checkout agy sessions cannot write or replace**: mounted read-only where they run, or with no file or
directory in it, and no directory on its path, that they can write (renaming a parent would swap the tree). agy
loads any `hooks.json`, `mcp_config.json`, rule or subagent that appears under a registered path, committed or not, and
the guard protects neither that path nor the scripts it runs from. Whoever can change it can run commands in, or remove
the guard from, every later agy session. The same holds for the checkout your `hooks.json` runs `agy-guard.sh` from.

Use the global `plugins.json`: a project's `.agents/plugins.json` cannot point outside its workspace. `agy plugin list`
shows only plugins agy installed, not these; an agy session lists their skills.

agy loads the plugins in place, so a `git pull` by the owner updates them; start a new session afterwards. It skips the
three directories with no agy manifest. `workflow` is the Claude copy of the same seven skills. `orchestrate` has no agy
dispatch, and agy would load its Claude effort shims as subagents. `comment-rule`
is a checker and hooks for other runtimes; agents on agy run it by path.

- **Disable one plugin:** switch it off in agy's plugin settings, or set `{"plugins":{"<directory>":{"enabled":false}}}` in
  `~/.gemini/config/config.json`, keeping what is already there (agy's `docs/plugins.md`, "Turning Plugins On and Off"). agy
  keys the choice on the directory name, so it is `workflow-agents`, not `bootstrap-workflow-agents`. Neither way has been
  verified yet on plugins loaded through `plugins.json`: start a new session and check the plugin's skills and rule are gone.
- **The guard is separate.** No plugin here ships an agy hook. `agy-guard.sh` stays registered in
  `~/.gemini/config/hooks.json`, because a plugin can be disabled and the guard must not go with it.
- **Remove what the plugins replace:** an `AGENTS.md` in `~/.gemini/config/` or `~/.gemini/` (agy loads both) linked to a
  plugin's `always-on.md` (agy deduplicates rules by resolved path, so the link and the plugin's copy load twice), and any `~/.gemini/config/skills/` link into
  this repository (the global skill outranks the plugin's, and stays when the plugin is disabled). To be
  sure the plugin has taken over, move the link aside, start a new session outside the checkout, and find the rule (or
  skill) in the system prompt agy stored for that session. Being listed is not proof, since agy lists disabled plugins
  too, nor is an agent quoting the rule, since it can read the file. Delete the link only once it is there; otherwise put it back.

`scripts/sync-agy-plugins.mjs` generates the manifests and rule copies from `.codex-plugin/plugin.json` and
`always-on.md`. Its `--check`, part of `check-parity`, also fails when a Codex plugin has no agy manifest, when a plugin
ships something agy would load by accident (`hooks.json`, MCP config, `agents/`, a stray rule), when two plugins share a
skill name, when anything under `plugins/` is a link (outside a plugin's
`node_modules` and `hooks/node_modules`, which it neither reads nor writes), when a skill's frontmatter does not parse as YAML with a string
`name` and `description` or a top-level key is not a plain word at the start of its line, used once, and when the rules outgrow agy's limits.

### Reaching NanoClaw containers

Container Claude agents need no NanoClaw change. `discoverPlugins` walks `~/plugins` three levels
deep for a `.claude-plugin/plugin.json` and hands each hit to the SDK as a `plugins:` entry, which
is what loads a plugin's declared hooks; `plugins/bootstrap/plugins/test-audit` matches at the third
level.
Neither plugin ships a `nanoclaw-plugin.json`, and neither should: that file's
`preToolUseGuards` is a de-duplication signal telling NanoClaw to stand down one of its OWN
built-in gates, and `bash-email` is the only value anything consumes. `check-plugin-boundaries`
fails if one appears in the orchestrate plugin.

WWPD, WWED, and WWDD are installed separately from the workflow plugin and ship no hooks: each is an
advisory skill a session loads by name or by its description, with no standing directive. After
installing one, start a new Codex session so its skill is available. Verify installation with
`codex plugin list`.

`bootstrap-workflow` / `bootstrap-workflow-agents`, `analytics-verify`, and `test-audit` are the plugins here that ship a standing directive, and they
show how one is delivered to Claude Code and Codex (agy reads the plugin's `rules/AGENTS.md` instead): **the runtime's own plugin declares a `SessionStart` command hook that
cats the `always-on.md` in its own plugin root**, and the hook's stdout is injected into the model's
context. Claude's `hooks/test-audit-hooks.json` resolves `${CLAUDE_PLUGIN_ROOT}`; the Codex manifest
declares a second file, `hooks/test-audit-codex-hooks.json`, resolving `${PLUGIN_ROOT}` — Codex does not
expand the Claude token. Nothing outside a plugin delivers a directive, so disabling the plugin
removes it on every runtime at once. Codex ties a hook approval to a fingerprint of the
whole installed plugin, every file but `__pycache__`, `.venv`, `*.pyc` and `*.egg-info`, so an upgrade that
changes one (a version bump or a new manifest included) invalidates it: until re-trusted, Codex runs none of that plugin's hooks, neither its
`SessionStart` directive nor its `PreToolUse` guard. **Upgrading to workflow-agents 2.60.0, analytics-verify 1.6.0 or
test-audit 1.2.0 needs that re-approval for each of the three**; no other plugin with Codex hooks changed in that release. **Upgrading to test-audit 1.3.0, 1.3.1 and 1.4.0, or to comment-rule 2.1.0 (its `apply_patch` feedback hook), needs it again, and so do workflow-agents 3.1.0 and later, test-audit 1.5.0 and later, and comment-rule 2.2.0** wherever the saved trust carries a bundle fingerprint (a legacy approval with none is re-baselined to the new bundle without a prompt). For a Git-backed Codex marketplace install, refresh the marketplace snapshot first with
`codex plugin marketplace upgrade davekim917-bootstrap` before reinstalling the plugin and
verifying the installed version (local-path marketplace installs read the local checkout directly
and do not need `codex plugin marketplace upgrade davekim917-bootstrap`). Then, in an interactive
`codex` session, select **Review hooks** at startup (or run `/hooks`) and trust every entry of each
upgraded plugin. An environment that writes Codex hook trust itself must refresh it after this release. (In Codex,
`SessionStart` runs for top-level sessions; `spawn_agent` workers dispatch `SubagentStart`, not
`SessionStart`.)

### Comment rule

`comment-rule` is the one place the comment rule lives. A comment belongs in code when, without
it, a reader (human or agent) would get something wrong: an external system's quirk, why the
obvious approach is wrong. Only a reviewer can judge that, so the checker blocks only the
mechanical forms, a comment that cites `file:line` or a PR/issue/ticket number, and lists every
new comment line for the reviewer to keep or cut. Comment growth is reported, never failed, except in paths a
repository chooses to ratchet.
CI jobs, merge gates and the write-time hook all call the same checker:

```bash
node plugins/comment-rule/bin/comment-rule.mjs check --repo <repo> [--base <ref>] [--head <ref>] [--own-typescript] [--allow <path>]... [--json]
node plugins/comment-rule/bin/comment-rule.mjs file <path>... [--json]
node plugins/comment-rule/bin/comment-rule.mjs count --repo <repo> [--by-file] [--json] [<path>...]
```

`check` compares the merge base of `--base` (default: origin's default branch) and the head
(default: the working tree's tracked files) and exits 0 pass, 1 on a prohibited form, 2 could not
check. `--json` gives, per file, comment lines at base and head, the net, each new comment line,
and each prohibited form with its line. The write-time hook reports only prohibited forms.
`count` is the drift check: run it on a repo's default branch now and then and compare its `total`
with the last run; steady growth means reviewers are keeping comments they should cut. `--by-file` lists each file's
count, and paths limit it to part of the tree.

- **Languages**, each with a real parser: TypeScript/JavaScript (the TypeScript compiler API),
  Python (`tokenize` comments; docstrings and every other bare string statement count), SQL
  including dbt (`--`, nested `/* */`, dollar quoting, Jinja `{# #}`), and shell (`#` comments,
  not the shebang, not heredoc bodies). Extensionless files count only with a shell or Python
  shebang; every other file type is ignored. A file its parser cannot read (a Python syntax
  error, say) makes `check` exit 2 rather than count it partly.
- **Every comment line counts**: directives, trailing comments and blank lines inside a block
  included. Lines split on `\r\n`, `\r`, `\n`, U+2028 and U+2029.
- **Repository config** `.comment-rule.json` at the root, read from the tip of `--base`, never the
  head, so a change cannot exempt itself and a branch cut before the config landed still gets it
  (an unresolvable `--base` exits 2): `exclude` (globs never counted), `frozen` (globs that are not counted
  once they exist at the base, e.g. applied migrations under a checksum, so deleting their
  comments earns nothing), `ticketPrefixes` (extra keys such as `ABC` for `ABC-123`),
  `ratchet` (globs whose files may not gain counted comment lines: `check` exits 1 on that growth; see below),
  `sqlDialect` (`ansi`, the default and Postgres's rules; `snowflake` adds `//` comments and
  backslash escapes; `bigquery` and `mysql` add `#` comments and backslash escapes).
- **TypeScript** 5.x or 6.x is taken from the checked repository, then from the plugin
  (`npm ci --ignore-scripts` in `plugins/comment-rule`), then from a global install. Without one,
  TypeScript files make `check` exit 2 rather than pass. CI passes `--own-typescript`, which skips
  the checked repository: a pull request controls those files, so it could ship its own
  `node_modules/typescript`. Python files need `python3`; a helper with no result within 60 s
  (`COMMENT_RULE_PYTHON_TIMEOUT_MS`) makes `check` exit 2 rather than hang.

**Ratchet, opt-in per repository.** With `ratchet` globs in the base's `.comment-rule.json`, `check` also fails
when a covered file's counted comment lines grow. Not counted: tool directives (lint, type-checker, formatter and
coverage markers, `# type: ignore`, `# noqa`, optimizer hints and the like), dbt's `-- depends_on: {{ ref('...') }}`
directive with nothing else on the line, and a comment starting `external:` (in SQL, none of these on a line with a quote
or backtick before its first marker), for an outside system's quirk; on a line of its own, a line comment's marker
also covers the same kind of line comment on each line directly below. Each newly exempt line is listed for the
reviewer, since the marker is self-declared. In a covered SQL file the ratchet does not lex: every line containing
`--`, `/*`, `{#` or the `sqlDialect`'s line marker (`//`, `#`) counts, so a string literal holding one is a false
positive, and only the opening line of a multi-line block counts (under a `#` dialect, a `{# #}` block's closing line
too); a line inside a string literal opened on an earlier line is read as if no string were open. A comment moved into a covered file is growth there; a reviewer who
judges it a genuine move or a false positive has the gate pass `--allow <path>`, which reports that file's growth without failing on it.
`--json` adds, per covered file, `ratchet` (`base`, `head`, `growth`, `allowed`, `exempt_new`) and a top-level
`ratchet.grew`. Without `ratchet` globs, `check` fails nothing it did not fail before.

**Comment audit.** `project-audit`'s `comments` area sweeps the comments of one scope per pull request with this checker,
and wires the ratchet.

**Write-time feedback, never a block.** After each edit the post-edit hook checks the edited file
against `HEAD` and, when the file gained a prohibited form, tells the agent which line. Each
finding is raised once per session. Claude runs the check after edits and writes, Codex after
`apply_patch`, and OpenCode through the host configuration below.

**OpenCode host integration.** Keep each runtime's entrypoints separate. Configure absolute
paths from the installed checkout. The guard needs the dependencies in `plugins/workflow/hooks`
and comment feedback uses the checker and parser in `plugins/comment-rule`. Mount the
OpenCode 2 integration from the same repository tree alongside that unchanged plugin.

| Runtime | Guard | Comment feedback |
|---|---|---|
| 1.x `plugin` files | `plugins/workflow/hooks/guards/opencode-guard.ts` | `plugins/comment-rule/hooks/opencode-comment-rule.mjs` |
| 2.x `plugins` directories | `plugins/workflow/hooks/guards/opencode2` | `integrations/opencode2/comment-rule` |

For OpenCode 2, list the guard last in `plugins` so later hooks cannot rewrite a checked call.
Before dispatch and after configuration changes, the host must verify the effective hook order
and a unique active `nanoclaw-guard` from the expected directory. Refuse missing, failed,
duplicate or displaced registrations. A startup receipt alone cannot detect subsequent
removal. Prevent dispatch during reload, including calls in an active turn.

The OpenCode 2 guard allows `shell`, `edit`, `write`, `patch`, `subagent`, `read`, `grep`,
`glob`, `skill`, `websearch`, `webfetch` and top-level `execute`. The same checks apply to
nested tool calls. Unlisted tools, including native `opencode_*` actions, are denied.

**Before starting the server**, enforce MCP admission in host-managed OpenCode policy.
Deny `mcp.use` on `*` first, then allow only exact host-admitted server names in that
same policy. Pin the definitions for those names in trusted configuration. An MCP server
can start before a tool hook runs, so checking calls alone cannot enforce startup policy.

Use the same admitted names as keys in the launch variable `NANOCLAW_OPENCODE2_MCP_TOOLS`.
Its value is a JSON map to exact tool names such as `{"catalog":["lookup"]}`. An empty
list admits a server without granting tools. Absence admits no servers. The guard removes
unadmitted definitions and blocks all turns if any was enabled at startup or on an MCP
reload. Native tool IDs and namespaces are reserved even when their features are off.
Invalid or colliding grants block all turns. An allowed tool still needs an unambiguous
connected server and must pass the existing send gates.

Pin `-codemode_agents` in `OPENCODE_FLAGS` before startup. The guard refuses turns
without this explicit override, including after configuration reloads. Disabling full
Code Mode alone leaves the agent globals independently configurable. Treat a session
hook rejection as a failed admission. The pinned server returns a generic error with
a reference to the refusal in its log.

Keep native automations, `opencode_api` and full Code Mode disabled. Pin `-machines` in
`OPENCODE_FLAGS` so project configuration cannot reinterpret machine paths. Use plain
local workdirs. Literal names such as `~build` and `build:cache` are supported. Write
`./` before a rooted machine-like name to make it unambiguously local. The permission
hook denies Code Mode fetch and internal API requests even in plain Code Mode. Verify
host egress policy at startup and after reload before permitting work.

Install the comment checker dependencies with `npm ci --ignore-scripts` under the trusted
`plugins/comment-rule` directory. The 2.x adapter requires the bundled TypeScript parser
before registering feedback. Keep this installation outside the editable workspace.

CI runs `node scripts/check-opencode2.mjs /path/to/opencode2` against a digest-pinned
2.5.1 Linux binary with a loopback model. It checks the guard, plugin inventory, prompt
admission at startup and on MCP reload, and model-visible comment feedback. Separate real-binary checks for
1.18.34 compatibility, admitted MCP tool calls and child sessions remain local. Unit tests stub the approval
decisions. End-to-end approval delivery and enforcement during host reload require the
integrating host.

**Lost-constraint review.** `plugins/comment-rule/review/lost-constraint.md` is the prompt for a
fresh-context review of a change that deletes or shortens comments (`{{BASE}}` set to the merge
base). No gate runs it, since only a model can judge it. A decision moved faithfully into the repository's decision
records in the same diff is not lost; a rule the code could check still needs enforcement. It never answers "keep": each lost constraint comes back with the test, type,
assert or lint rule that replaces it and where that goes, or `none` with the reason code can't
check it. The comment stays until that enforcement exists in the change or on the base branch.

## Upgrading from pre-4.0 / pre-1.0

Older Bootstrap releases leaked permanent Codex agent definitions into active runtime homes: six
advisor roles before 4.0.0/1.0.0, and `worker-frontier` up to workflow 5.6.0, installed by a
`SessionStart` hook this release removes. No version ships a permanent agent now. Preview the
marker-safe cleanup:

```bash
node scripts/retire-bootstrap-agents.mjs
```

Then apply it:

```bash
node scripts/retire-bootstrap-agents.mjs --apply
```

Dry-run is the default. Apply mode removes only the seven retired basenames carrying the exact
Bootstrap ownership marker. Before deletion it writes a timestamped quarantine preserving each
file's full home-relative path and a manifest containing its absolute source and SHA-256 hash.
Unmanaged collisions, unrelated agents, and plugin caches are preserved. Restart affected
Claude, Codex/NanoClaw, or OpenCode sessions after cleanup so cached definitions are unloaded.

## Runtime and safety boundaries

- Claude's workflow plugin installs from `plugins/workflow`.
- Codex/OpenCode's workflow plugin installs from `plugins/workflow-agents`. Its `hooks/agy-guard.sh` is the same
  policy for agy (Antigravity CLI), registered in agy's own `hooks.json` by the host install rather than by a plugin manifest.
- agy loads the same plugin directories through `.antigravity-plugin/plugin.json`, skills and rules only.
- `/orchestrate` installs from `plugins/orchestrate` on Claude Code, Codex and OpenCode — one directory with both
  manifests, the `wwpd` shape. It is invoke-only, with no standing directive, no hooks and no
  scripts, so it can be disabled without touching the `team` skill or any safety guard.
- `skills/shared/` is carried by BOTH workflow plugins, not shared by reference: an installed
  marketplace cache materializes only the plugin's own subtree, so a relative path cannot cross a
  plugin boundary. `sync-agent-skills.mjs` generates the Codex copy from
  `plugins/workflow/skills/shared`, and `parity-lint` fails on any divergence. The orchestrate
  plugin reads no shared contract, so it carries none.
- Claude and Codex can also install the shared `plugins/wwpd`, `plugins/wwed`, and `plugins/wwdd` advisory plugins.
- Reviewer identities are bounded prompt roles, never globally installed permanent agents.
- Mechanically portable skills and shared contracts are generated from the Claude source tree.
- Shared destructive and protected-file guards are authored once and vendored to the agent plugin.
- Both plugins retain destructive-command, outbound-email, self-approval, managed-clone,
  Snowflake-connector, and protected-file safety checks.
- `bootstrap-workflow-agents` declares only two hook events: `PreToolUse` for those safety
  checks and `SessionStart` to cat `${PLUGIN_ROOT}/always-on.md`. `check-plugin-boundaries`
  enforces that closed list — the `SessionStart` installer that used to write a worker role
  into the user's Codex home stays gone. `analytics-verify` and `test-audit` declare
  `SessionStart` only, for their standing directives; `bootstrap-orchestrate` uses only its
  bounded spawn settling, context validation, and Codex model-reminder hooks.
- Planning and review artifacts are workflow contracts, not filesystem safety boundaries.

## Repository structure

```text
bootstrap/
├── .agents/plugins/marketplace.json
├── .claude-plugin/marketplace.json
├── plugins/
│   ├── workflow/
│   ├── workflow-agents/
│   ├── orchestrate/
│   ├── wwpd/
│   ├── wwed/
│   ├── wwdd/
│   ├── project-audit/
│   └── comment-rule/
├── evals/
├── scripts/
└── deprecated/
```

## Development checks

The Codex and agy wrappers run the committed `hooks/guards/workflow-guard.mjs`, and NanoClaw's
agent runner imports the committed `hooks/guards/guard-core.mjs`, which bundles the destructive,
email-gate and file-protection cores. No package install is needed to run the plugin. To regenerate the bundle, use Bun 1.4.2 in a development checkout,
install the build dependencies as below, and run `bun scripts/build-workflow-guard.mjs` without
`--check`; it rewrites both bundles. Keep build dependencies out of the marketplace checkout used for installation.
The bundle also exports the request contract these adapters stage under: the gate action names, `shellCwdOf`,
`emailGateRequestContent`, `peerReceipt` and `claimedPeerReceipt`. NanoClaw containers load the bundle from the live
checkout, so an export a runner reads cannot be renamed or removed until every container has restarted on a runner
that no longer reads it.

```bash
node --test scripts/retire-bootstrap-agents.test.mjs
node --test scripts/plugin-enablement.test.mjs
node --test evals/harness/*.test.mjs
node --test scripts/sync-agy-plugins.test.mjs
node scripts/check-plugin-boundaries.mjs
node scripts/check-parity.mjs
node --test plugins/comment-rule/test/comment-rule.test.mjs

cd plugins/workflow/hooks && bun install --frozen-lockfile --ignore-scripts && bun test && bun run check
(cd plugins/workflow-agents/hooks && bun install --frozen-lockfile --ignore-scripts)
bun scripts/build-workflow-guard.mjs --check
(cd plugins/workflow-agents/hooks && bun test && bun run check)
```

Use `node scripts/check-plugin-boundaries.mjs --strict-home` after retirement cleanup to fail on
marker-owned retired agents still active in Claude, Codex sibling-home, or OpenCode agent roots.

## Prerequisites

- Claude Code for `bootstrap-workflow` and `bootstrap-orchestrate`
- Codex with native plugin support for `bootstrap-workflow-agents` and `bootstrap-orchestrate`
- Bun 1.3.3 or newer for TypeScript hooks, and on Git's `PATH` for every commit to this repository: the pre-commit hook's
  `check-parity` parses skill frontmatter with `Bun.YAML`
- Node 22+ and `python3` for `comment-rule`

## License

MIT
