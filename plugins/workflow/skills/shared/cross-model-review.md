# Shared cross-model review contract

Independent fresh cross-model review is required at consequential plan and implementation gates.
Review the raw proposed plan, or the approved plan plus raw implementation diff. Routine changes
do not automatically require both gates; record the risk-based choice and honor explicit review
requests. Consequential work includes trust, authorization, destructive/data-loss boundaries,
concurrency, lifecycle and migration changes, or materially uncertain technical designs.

Use one independent reviewer from another model family by default. Add reviewers or specialist
lenses only when a changed trust boundary or domain risk justifies them. The reviewer receives the
source bundle, not the lead model's conclusions, and must not mutate the target. The source bundle
is the artifact plus what judging it needs: for a diff, the full text of each function or section it
changes, the direct callers of anything it changes, and the contracts it touches (types, schemas,
interfaces, tests, documented invariants); with the **Bolted-on** lens selected, also the existing
dispatcher, sibling variants and same-concern systems (logger, retry, config reader) the change sits
beside. A reviewer may be unable to open anything else.

Before launching a review, claim the exact repository/PR/head review slot in the workgroup's
review ledger. Reuse an active exact-head receipt instead of launching a second general review from
another watcher or session. A parallel review needs a named independent risk (for example migration
rollback, authorization boundary, or a specialist domain) recorded with the claim. Release the slot
with the verdict or a recorded failed transport; a changed head is a new artifact and needs its own
review decision.

## Required transports

When the artifact author is Claude, invoke Codex with settings that do not inherit any host or container
`config.toml`:

```sh
codex exec --ignore-user-config -m astra -c 'model_reasoning_effort="medium"' -s read-only
```

The command names the model because Codex's own default is not chosen for review: with the user config ignored, Codex runs whatever default its server currently serves, and that can be a small tier. It names the Astra family rather than a versioned id, so a new Astra release needs no edit here. Before running it, check which `codex` is on PATH. NanoClaw's wrapper carries the marker `nanoclaw-codex-rotation-shim` in its first lines (`head -c 512 "$(command -v codex)" | grep -q nanoclaw-codex-rotation-shim` succeeds); it turns `astra` into the fleet's current Astra id at call time and prints `codex-exec: model=<id>`. Any other `codex` has no family words, so put the id in place of `astra` before the run, never sending it a bare `astra`: a configured provider could answer to a deployment of that name. The id is the `slug` of the listed (`"visibility": "list"`) `-astra` model with the lowest `priority` in the catalog this CLI build ships, which `codex debug models --bundled | jq -er '[.models[] | select(.visibility == "list" and (.slug | endswith("-astra")))] | sort_by(.priority) | .[0].slug // empty'` prints (without `jq`, read those fields from the JSON yourself). `--bundled` skips `config.toml`, provider sign-in and the network, so the lookup starts no provider or credential helper a user config sets up (codex still loads `$CODEX_HOME/.env` at startup, as every codex command does), and it always picks an Astra. It can trail the server's catalog by a release: a CLI can run an Astra released after its build, which its bundle does not list. Only when that catalog lists no such model, record `nonzero-exit`. Never drop `-m`, and never name a model other than Astra or its resolved id. Record the id the run reports (the `model:` line of the run header) as the reviewer, never an alias, and stop if that id is a small tier.

If Codex answers with its usage limit, record `nonzero-exit` and treat Codex as unavailable for this
review. Never rerun it yourself with a different `CODEX_HOME`: a host that has spare Codex logins
rotates through them inside the `codex` it installs, which first checks that the other login runs the
same guard hooks and that the refused run took no action. A hand-rolled retry skips both checks and
can repeat whatever the first run already did.

When the artifact author is Codex, invoke Claude with:

```sh
claude -p --model opus --effort high --safe-mode --no-session-persistence --tools "" --strict-mcp-config --output-format json
```

When the artifact author runs on `agy` (Antigravity CLI), identify and record the actual author model
family before selecting a reviewer, because `agy` can run different model families (for example Gemini
or Claude). Choose a reviewer from a different model family using the Codex or Claude transport in this
section (adding the structured-output flags from "Prompt and verdict" below — `--output-schema` and
`--output-last-message` for Codex, or `--json-schema` for Claude): if the author model family is Gemini,
review with Codex (`codex exec`, using the Astra model resolution rules above) or Claude (`claude -p`); if
the author model family is Claude, review with Codex (`codex exec`). If the actual author model family
cannot be determined or no other-family reviewer is available, do not claim cross-model independence —
label coverage `degraded`.

Pass the review prompt and source bundle on stdin. Run each external reviewer in the foreground and
set the invoking Bash or process timeout to `3600000` milliseconds (a 60-minute ceiling). Do not
background or detach the child process: keeping it attached preserves lifecycle, cancellation, and
complete output. A review that needs more than ten minutes is still healthy; classify it as
`timeout` only if the 60-minute ceiling is actually reached.

`-s read-only` is the reviewer's write boundary. `--ignore-user-config` also drops every guard hook
the user config would load, so the sandbox, not the prompt, is what stops a reviewer steered by the
content it reviews from changing anything. Never replace it with a sandbox or approval bypass.
Inside a container that cannot create user namespaces, Codex's sandbox cannot start: each shell
command the reviewer tries fails and nothing is written, so it reviews the stdin bundle alone. That is
the contract anyway, which is why the bundle must carry the callers and contracts named above. Review
only the supplied source bundle, do not edit files or invoke side-effecting tools, and return the
requested verdict. Preserve execution mode, permissions and persistence flags. Medium effort is the Codex default (high for Claude).
An explicit reviewer effort override is allowed only after validating support against the actual
CLI/model and passing it through its native flag/config field. Record the requested and effective
setting; never emulate an effort change with prompt wording. Unsupported settings are a preflight
failure, not an invitation to fall back silently. Reviewers use only the shared autonomous
vocabulary: `low`, `medium`, `high`, `xhigh`, or `max`. Codex `ultra` requires an explicit current
human direction, recorded with the review request; task risk never authorizes it by itself.

Choose the other family relative to the artifact author, not the coordinator. For mixed-family
authorship, record that limitation and choose the reviewer for the consequential authored surface;
do not claim complete family independence. OpenCode transport must identify its actual model family
before selection. Reviewer context must be fresh and independent of the retained builder session.

## Prompt and verdict

### When Codex is the external reviewer

This path is Codex-only. Never route the vendored prompt to a Claude or OpenCode reviewer, and
never generalize this section to other reviewers. Its second line asserts a fixed identity —
`You are Codex performing an adversarial software review.` — the only model-specific line in all 84
lines of the prompt; sending it to a different model asserts a false identity, and editing it would
break the byte-identical mirror `references/CODEX-SOURCES.md` exists to protect. When the artifact author is Codex and Claude is the reviewer, use the composed prompt in "When Claude is the
external reviewer" below, unchanged.

Send the vendored prompt at `references/codex-adversarial-prompt.md` verbatim, filling only its
four substitution markers (below), and enforce its schema at the CLI boundary rather than in prose
(resolve `SCHEMA` to `skills/shared/references/codex-review-output.schema.json` under the workflow
plugin root, and `OUT` to the path where Codex should write the final JSON response):

```sh
codex exec --ignore-user-config -m astra -c 'model_reasoning_effort="medium"' -s read-only \
  --output-schema "$SCHEMA" \
  --output-last-message "$OUT"
```

`--output-schema` and `--output-last-message` (`-o`) are native `codex exec` flags (confirmed
against the installed CLI's `--help`) — the response shape is enforced by Codex itself, not by
asking nicely in the prompt.

The vendored prompt is a different layer than the rubric below, not a competing contract: OpenAI's
is stance and attack surface (how to think, where to look); bootstrap's is criteria and adjudication
(what counts as a finding, who decides). Inject the workflow's own lenses through the prompt's
placeholders rather than rewriting or replacing it:

- `{{TARGET_LABEL}}` — what is under review (e.g. `plan.md` for `/team plan`, or the implementation
  diff for `/team review --implementation`).
- `{{USER_FOCUS}}` — the user-specified focus area, followed by the rubric lenses that have no
  analog in the vendored prompt's `<attack_surface>`: **plan fidelity**, **verification quality**,
  **simplicity**, **comments** and, when selected, **design** and **bolted-on** (see Review rubric below for their definitions). The vendored prompt has never
  seen `plan.md` and cannot on its own check scope adherence or whether a test would fail if the
  logic broke, so the workflow supplies those checks here instead of trying to fold them into a
  rewritten prompt. If the repo under review defines a review policy file (`docs/review-policy.md`
  or `REVIEW.md`), append its severity semantics and do-not-report list here too — that file is the
  project's contract for what a finding is for, and this slot is the only channel that reaches the
  reviewer. Also inject: for race, TOCTOU, and ownership findings — already in the vendored prompt's
  own `<attack_surface>` — report the finding class once with every affected call site and name the
  primitive (the writer, the spawner, the migrator) where the invariant belongs, never one call site
  per round.
- `{{REVIEW_COLLECTION_GUIDANCE}}` — scope-limiting instructions: review the supplied bundle; read
  nothing outside the diff and its direct callers/contracts; do not edit files or run side-effecting
  commands. `-s read-only` stops writes, not reads, and where the sandbox cannot start every command
  fails, so tell the reviewer that the bundle is complete and a failed command is not a finding.
- `{{REVIEW_INPUT}}` — the source bundle as defined above: the raw plan, or the approved plan plus the
  implementation diff, its changed functions in full, their direct callers and the contracts it
  touches.

Reject empty output, malformed or invalid JSON, a verdict outside `approve`/`needs-attention`, or
findings missing any schema-required field (`severity`, `title`, `body`, `file`, `line_start`,
`line_end`, `confidence`, `recommendation`).

#### Recording the result in run.md

Composition means there is no schema to translate — Codex's findings keep their own shape
(`severity`, `title`, `body`, `file`, `line_start`, `line_end`, `confidence`, `recommendation`) in
`run.md` rather than being renamed into the Claude-reviewer field names below. Only the top-level
verdict needs a bookkeeping label for the rest of the workflow:

| Codex output | Recorded as |
|---|---|
| `verdict: "approve"`, empty `findings` | `clear` |
| `verdict: "needs-attention"`, non-empty `findings` | `must_fix` |
| `verdict: "approve"` with findings, or `verdict: "needs-attention"` with none, or anything failing the reject-conditions above | `invalid-output` |

The lead still verifies every finding against the supplied artifact and repository source before
accepting it — same as for a Claude reviewer — and a finding that doesn't hold up is dropped and
recorded as rejected in `run.md`.

### When Claude is the external reviewer

Ask for exactly one JSON object, and enforce it at the CLI boundary — `--output-format json` alone
only shapes the response envelope, it does not constrain content to a schema:

```sh
claude -p --model opus --effort high --safe-mode --no-session-persistence --tools "" --strict-mcp-config --output-format json \
  --json-schema '{"type":"object","required":["verdict","findings"],"properties":{"verdict":{"enum":["clear","must_fix","degraded"]},"findings":{"type":"array","items":{"type":"object","required":["severity","requirement","evidence","failure_mode","smallest_fix","confidence"],"properties":{"severity":{"enum":["MUST-FIX","SHOULD-FIX"]},"requirement":{"type":"string"},"evidence":{"type":"string"},"failure_mode":{"type":"string"},"smallest_fix":{"type":"string"},"confidence":{"type":"number","minimum":0,"maximum":1}}}}}}'
```

The requested object shape:

```json
{
  "verdict": "clear | must_fix | degraded",
  "findings": [
    {
      "severity": "MUST-FIX | SHOULD-FIX",
      "requirement": "violated requirement or invariant",
      "evidence": "artifact section or file:line",
      "failure_mode": "concrete failure",
      "smallest_fix": "bounded correction",
      "confidence": "0-1, how certain the reviewer is this finding is real and material"
    }
  ]
}
```

Reject empty output, malformed or invalid JSON, a missing/unknown verdict, or findings without the required
fields. The lead verifies every finding against the supplied artifact and repository source before
accepting it.

## Review rubric

Send a Claude reviewer the rubric items for the selected lenses directly, as part of its prompt. A
Codex reviewer instead gets its own vendored `<attack_surface>`/`<review_method>` sections plus the
**Plan fidelity**, **Verification quality**, **Simplicity**, **Comments** and selected **Design** and **Bolted-on** lenses via `{{USER_FOCUS}}` (see
above); this rubric then serves as the grounding bar the lead checks every finding against,
Codex's included. Every finding must ground in one of them or in a named external invariant — for a
Claude reviewer, the `requirement` field is where it goes. This exists so two reviewers judge the
same change against the same bar instead of each re-deriving one from a lens name.

A rubric item is a hypothesis generator, never a verdict. The lead still traces every finding to
source before it can become `MUST-FIX`; a rubric match alone does not block.

**Safety guards:** a change that lets through something the base's safety guard stopped (a
destructive-command guard, a permission check, a secret scanner, any guard whose job is to refuse
an action) is `MUST-FIX`, as a permission bypass. A gap the guard already had at the base is
`SHOULD-FIX`, like any other non-destructive finding. Example: a parser change that lets a
force-push past the destructive-command guard is `MUST-FIX`; a force-push spelling the guard
never caught is `SHOULD-FIX`.

**Calibration:** prefer one strong finding over several weak ones; do not dilute a serious issue
with filler. If the change looks safe, say so directly and return no findings — an empty finding
list is a complete, valid review, not a sign the reviewer didn't try.

Always applied:

- **Correctness** — behavior matches the stated acceptance criteria; empty, boundary, and error
  inputs are handled; no silently swallowed failure; repeated or concurrent invocation is safe
  wherever reachable.
- **Invariant ownership** — every stated invariant names the one primitive that enforces it (the
  writer, the spawner, the migrator); a plan that enforces an invariant by re-checking at call
  sites, or by awaiting between a check and its write, is a design defect — reject with the
  primitive named.
- **Simplicity** — no abstraction with one implementation, no configuration for a value that never
  varies, no scaffolding for unrequested futures; an existing project primitive or the standard
  library would not have done the job. On a fix or a feature, no timer (a poll, cron or scheduled
  task, sleep-and-check or retry-until-done loop) waits for a completion the producer already
  signals, or could be made to signal, by event, callback, webhook, status or message; the finding
  names that signal or the producer to change. A timer whose job is time itself (a daily report, a
  TTL, a reconcile that catches out-of-band changes no event covers) is not a finding when the
  change states that reason. A timer finding is `SHOULD-FIX`; it is `MUST-FIX` only with a
  separately demonstrated defect. On a fix or a feature, no new warehouse, compute pool or runner
  for one job where an existing one fits; the finding names the existing one. Not a finding when the
  change states why the existing one cannot serve: a different cost owner to isolate, a size it
  cannot take, or a security boundary. No prompt, skill or allowlist rule papers over an ambiguous
  tool, schema or data model that a human or another agent would also hit; the finding names the
  upstream primitive to change and is `SHOULD-FIX`, or `MUST-FIX` only when the rule is destructive
  or breaks a guard or contract.
- **Comments** — judge every comment the change adds: keep it only when a reader, human or agent,
  would get something wrong without it (an external system's quirk, why the obvious approach is
  wrong). Narration, restatement and history are findings to cut; a `file:line` or PR/issue/ticket
  citation in a comment always is. A comment that states a constraint code could check is a finding
  too: encode it as a type, test, assert or lint rule and delete the comment.
- **Plan fidelity** — every acceptance criterion is implemented; nothing outside approved scope
  rides along; deviations are recorded in `run.md` rather than silent. A necessary design fix at
  the owning boundary, recorded in `run.md`, is fidelity, not scope creep.
- **Failure handling** — failures surface rather than swallow; partial writes cannot strand
  inconsistent state; retries are bounded; an error path that loses user data is a blocker.
- **Verification quality** — tests exercise the criteria, not the implementation's shape, and would
  fail if the logic broke; evidence in `run.md` is actual output valid for the exact artifact/environment/command, not restated intent.
  A change that edits a test oracle, eval scorer, answer key, pass threshold or allowlist shows a
  negative control: a known-wrong input or answer that the edited check still rejects for the
  intended reason.

Applied when the changed surface warrants:

- **Security** — trust boundaries validate input; authorization is checked at the boundary, not
  assumed from the caller; credentials never reach logs, chat, or disk in usable form; destructive
  operations are gated or reversible.
- **State and rollback** — migrations are reversible, or one-way with stated justification;
  lifecycle transitions are total; persisted shape changes stay readable by in-flight consumers.
- **Performance** — a scale claim is measured rather than asserted; the hot path adds no unbounded
  scan, N+1, or per-item process spawn.
- **Product and accessibility** — user-visible behavior matches stated intent; keyboard reachability
  and contrast basics hold for new UI.
- **External currency** — any claim about an external API, framework, or standard is checked against
  a current authoritative source rather than model memory.
- **Design** — for a new or reshaped module, interface, shared state or list. Assume the next
  contributor is an agent that sees only the files it opened, copies the nearest example and takes
  the shortest path that compiles. Each flag is a prompt to investigate, not a defect: a finding
  names a plausible next change, grounded in the plan or the repository's history, that the shape
  makes costly or wrong, and the owning boundary that should change.
  - *split ownership* — more than one module writes the same state or keeps its own copy;
  - *two ways to do one task* — every way keeps gaining callers;
  - *pass-through* — a layer forwards the same arguments without adding policy or adaptation;
  - *shallow module* — callers coordinate several calls for one operation, or must learn the
    implementation anyway;
  - *information leakage* — one representation, policy or wire detail is known to several modules;
  - *temporal decomposition* — modules split by execution order repeat one representation and its
    invariants;
  - *importable internals* — code outside a module can import its internals;
  - *hand-synced list* — adding an item means editing several lists.

  When the change adds one, an importable internal gets a lint or build rule that rejects the
  import, and a hand-synced list gets a test that derives one list from the other or fails when
  they disagree. A note is not the fix.
- **Bolted-on** — for a feature added to existing code, not a fix. Ask whether the code would look
  like this if the feature had been in the original design. Each flag is a prompt to investigate; a
  finding names the existing helper, type or system the feature should fold into, and one that
  cannot name it is taste, not a finding:
  - *special-case branch* — an `if (newKind)` in code that already dispatches on kind;
  - *duplicate flag* — a flag or boolean restating what a type or discriminant already encodes;
  - *variant copy* — a near-copy of a file, component or function for one variant;
  - *re-derived alias* — a local or alias recomputing a value the code already has;
  - *second system* — a new logger, counter, retry, config reader or tracker beside an existing one;
  - *workaround-pinning test* — a test that only pins the bolted-on path as separate, not a
    behaviour pin a fold-in must keep.

  A fold-in that changes an existing test states the contract change it makes. The check reads
  repository code, where the existing system usually lives outside the diff, never production data.

## Preflight and evidence

Record in `run.md`:

- review stage, artifact author runtime/model family and coordinator family separately;
- target runtime plus requested model and effort, each passed as an explicit CLI argument, and the
  effective model ID when process metadata reports it (otherwise record it as unverified);
- exact command and timeout;
- one of: `completed`, `missing-cli`, `unauthenticated`, `unsupported-flags`, `timeout`,
  `nonzero-exit`, `empty-output`, or `invalid-output`;
- raw verdict, each accepted/rejected finding with lead evidence, and resulting coverage.

When process metadata reports model or effort, record and cross-check it against the explicit
settings; a mismatch is `invalid-output`. A family alias such as `opus` matches any reported model
ID of that family; record the alias and the reported ID. Do not depend on ambient configuration or
ask the reviewer to self-report its identity.

Do not retry automatically. An explicitly configured safe target from a different model family may
substitute once, with its actual transport and model recorded. A same-family review may add
coverage but never counts as diversity.

When no other-family reviewer is available or succeeds (for example, a single-subscription environment
or a quota outage), label coverage `degraded`. A same-family fresh-context review may still be recorded
as degraded coverage, never as cross-model diversity. A manual workflow asks the user whether to
proceed. `/team auto` records the evidence, removes its sentinel, and stops.
