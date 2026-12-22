# AI and agent engineering

Load when the project builds agents or LLM features: SDKs, agent frameworks, prompt
templates, tool schemas, MCP servers, skills, harness code, eval suites. Trace one turn:
input → prompt assembly (system, skills, memory, retrieval) → model call → tool call →
result back into context → stop or continue → output and side effects.

## Silent failures and bugs

- **Prompt assembly.** A missing variable rendered as an empty string; truncation that
  cuts the system prompt or the latest user turn first; two layers injecting rules that
  disagree.
  PROVEN: render the assembled prompt for a fixture input and show the gap.
  SUSPECTED: a template variable defaulting to `""`.
- **Tool contract mismatches.** A field optional in the schema but required by the
  handler; enum values that differ from the handler's switch; errors returned as
  success strings the model cannot tell apart; unbounded tool output flooding context.
- **Injection boundaries.** Retrieved pages, files, tool output or other users' messages
  placed where the model treats them as instructions; write or send tools reachable from
  untrusted content with no confirmation gate; secrets in context a tool can exfiltrate.
  PROVEN: an eval fixture with an injected instruction the agent follows.
- **Missing loop and budget guards.** No turn, tool-call, token or cost cap; unbounded
  retry on tool error; a stop condition the model cannot satisfy; sub-agents spawning
  sub-agents with no depth limit.
- **Memory and compaction.** Summaries that drop constraints or open work; memory written
  from unverified output and later treated as fact; compaction mid-tool-call losing the
  result.
- **Output parsing that fabricates.** JSON parsed without schema validation; repair code
  that invents missing fields; partial streamed output treated as final.
- **Drift across paths.** Model IDs hardcoded in several places; deprecated parameters
  still sent; temperature or token limits differing between eval and production.
- **Evals that do not gate.** Evals never run in CI; graders that pass any non-empty
  output; eval cases drawn from the tuning set; no regression case for a fixed failure.

## Workslop traps

- **Over-engineering.** Planner, executor and critic agents for a task one call with a
  good prompt and tool handles; a vector store and retrieval stack for a corpus that fits
  in context; framework layers wrapping a single SDK call; a custom prompt DSL.
- **Reinvented wheels.** Hand-rolled JSON repair and retry where the provider's structured
  output or tool use guarantees the shape; custom backoff the SDK already does; a
  bespoke tool protocol where MCP or the SDK's tool interface fits.
- **Over-testing.** Exact model-string assertions; a mocked model returning a fixture that
  the test then asserts; snapshots of whole rendered prompts that churn on every edit.
  The guard that pays is an eval case built from a real failure, run in CI.
- **Context tax.** Comments inside prompt templates (they reach the model and cost tokens
  on every call); the same rule in system prompt, skill and tool description; few-shot
  blocks no eval shows are needed; tools and MCP servers registered but never called.

## Track 1 smells

- "You ignored the skill": a trigger description or loading-path problem, not wording.
- Repeated corrections about one tool's arguments: fix its schema or error message.
- A loop on a tool failing the same way: no loop guard, or an error that does not say
  how to fix the call.
- Repeated "don't send that" or "ask first": a missing confirmation gate on an outbound tool.

## Static checks (read-only)

```bash
git ls-files | grep -iE '(prompt|agent|tool|skill|eval|mcp)' | head -60
git grep -noE "\bmodel[[:space:]]*[:=][[:space:]]*['\"][A-Za-z0-9._:/-]{1,60}['\"]" -- '*.py' '*.ts' '*.js' | head -30
git grep -noE '(max_(turns|iterations|steps|tool_calls)|recursion_limit)[^,;)]{0,20}' -- '*.py' '*.ts' '*.js' '*.toml' '*.yaml' '*.yml' | head -20
git grep -cE 'IMPORTANT|MUST|NEVER|ALWAYS' -- '*.md' | sort -t: -k2 -rn | head -20
```

Read the prompt assembly by hand for a fixture input before rendering anything.

## Gated executable checks

These run project code. Follow the gate in `SKILL.md` first.

```bash
PYTHONDONTWRITEBYTECODE=1 python -m pytest -q -p no:cacheprovider tests/   # offline suite only
```

Rendering the assembled prompt for a fixture input imports project code, so it belongs
here too; stub the model client and tools.

Never run evals or agent loops that call paid APIs, send messages or write to external
systems without approval; list them as decision-batch items with estimated cost.

## Do not flag

- Emphasis on a genuine safety boundary the team has evidence the model needs.
- Duplicate guardrails at two layers when one is a mechanism and the other explains it.
- Provider-specific code paths that exist because the providers really differ.
