# instructions: debt in what agents are always told

Every rule was reasonable when written, nobody removes one, and each task pays for all of them. Asked
about one symptom ("why do agents always do X"), trace it to the text that causes it, quote it, propose
the exact replacement, and stop there; the full pass is for a full audit.

`host`, `container`, `skills` or `permissions` after the area's name narrows it to that.

# Audit

## 1. Find every layer that reaches the model

- **Host:** global and project instruction files (`CLAUDE.md`, `AGENTS.md`, links between them), local
  overrides, scoped and nested rule files, agent definitions, hooks in settings and in enabled
  plugins, files a SessionStart hook injects, the memory index, skill descriptions.
- **Container or remote:** what an agent running elsewhere receives. The worst conflicts hide here.
  Read the code that *assembles* that prompt: it is the only ground truth. Per-group instructions,
  personas and fragments count.

Discover these; layouts differ. Report what you couldn't reach. Trace which layer wins where, and note
each place a later layer silently overrides an earlier one: a rule someone believes in isn't in force.

## 2. Measure before judging

| Surface | File | Chars | Est. tokens | When loaded |
|---|---|---|---|---|

Tokens are chars/4, labelled "est.". Separate **always loaded** from **scope loaded** (a nested file, a
path rule) and **on demand** (skill bodies, linked docs): never bill the last two to every session.

## 3. Ask whether each rule has ever fired

"Looks redundant" is not evidence; "changed nothing in 300 sessions" is. In session logs count skill
loads, hook runs with their durations and permission denials, printing counts only, and state the
window. Read the CLI's usage counters (usually lifetime totals, not recent) and version control:
when a rule landed, and whether what it forbids has happened since. Mark each behavioural rule
**fires often**, **rarely**, **never observed** or **not observable from local data**; never infer
disuse from silence.

**A safety prohibition may never fire because it works.** Never propose removing one for lack of use.

## 4. Inspect

- **Instruction files.** Keep non-standard commands, architectural constraints, conventions the code
  would teach wrongly, failure contracts ("looks safe but does Y"), glossary, safety prohibitions
  and pointers. Flag orientation or testing a small change doesn't need, a rule restated in several
  layers, what the code already shows, and what a linter or hook enforces (check that config first).
  A rule obsolete here may still serve another reader of the same file: say whom.
- **Agent definitions and skills.** Does the description draw a clear boundary, the body earn its
  length, the model and tools fit the job? Do two overlap so that choosing is arbitrary?
- **Hooks.** Read the script, never run it. Does it block every call or prompt, have an exit
  condition, prevent finishing? Quiet successes are often not recorded, so zero observed runs is not
  "rarely fires". Report typical and worst time where there is data: one that keeps hitting its timeout
  is the worst case though it logs no success. Without data, label it "config inspection only".
- **Permissions.** Look for needless prompts on read-only work and, weighted more, for authority too
  broad (interpreter and package-runner wildcards, network commands that can also POST, service
  control with no gate) and **gates with a bypass**: a rule that misses the compound form, `sudo`, an
  environment prefix or `sh -c` is worse than none, because someone relies on it. Show the exact
  invocation, or what a confused agent could do with it. Never loosen one yourself: propose it.
- **Stopping.** Can the agent tell what done means? Look for missing validation, a review that stops
  before the work is verified, a loop with no exit, "keep going" with no definition of done, and one
  level of proof demanded of a typo and a migration alike.

## 5. Conflicts between layers

Quote **both sides**, name which should win and what the loser
costs. Hunt for: delegate against execute directly (which governs an agent that is itself a delegate?),
a rule tightened in one place and relaxed in another, a group file against a shared base that claims
precedence (verify in the assembling code), one rule stated three ways. Only conflicts that change
behaviour count.

## 6. Walk five real tasks through it

On paper; execute nothing. Take them from recent history (or: a change across two subsystems, a
production action, two agents in one checkout, a test that already failed) and include a one-line
typo fix, the sharpest test: count what the stack demands before one line can change. Trace request
→ activated instructions → required reading → actions → approvals → stopping. Label it a hypothesis.

# In the report

Each finding gives the file and section, an excerpt of at most 120 characters, what it costs, one
disposition (keep, shorten, split, narrow the trigger, clarify the boundary, investigate removal), the
**exact replacement text**, and the constraint the replacement keeps. "Investigate removal" names the
check that would settle it. Newer models don't make a rule obsolete: where unsure, propose a small
comparison.

Then the baseline table with totals, the figures after the proposed edits, the walkthroughs, the
smallest batch worth doing first, and what should fall after cleanup: always-loaded tokens, steps
before the first edit in the typo task, layers stating the same rule, gates with a known bypass.
**If the stack is already well scoped, say so and stop:** invented findings cost the person real
safeguards.

# Changes

Apply approved edits grouped by file, permission and hook changes apart from text. A scheduled run never
edits; agree its cadence and where it reports with the person.
