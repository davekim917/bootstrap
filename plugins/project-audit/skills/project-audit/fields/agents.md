# LLM agents, CLIs, MCP servers, plugins and skills

Easy to miss:

- **Budgets.** Tool output with no size limit; turn limits but no token or cost cap; sub-agents that can
  start sub-agents without a depth limit; compaction in the middle of a tool call that loses the result.
- **What the model really sees.** Render the skill and tool list each harness builds. Some cut descriptions
  early and some show names only, so trigger words never arrive.
- **MCP results** that don't match the declared `outputSchema`, and tool failures raised as protocol errors
  instead of `isError: true`.
- **Errors that don't say the fix,** so an agent retries blindly.
- **One rule in several always-loaded places:** a rule file, a skill and a tool description.
- **Over-built:** a vector store for a corpus that fits in context; JSON repair where the provider's
  structured output guarantees the shape; an MCP server that only wraps a CLI agents can already call.
- **Tests** that make the mocked model return a fixture and then assert that fixture.
- **Deprecated parameters** still sent to the model provider.

Never run evals or agent loops that call paid services or send anything.

Not a finding: two guardrails where one is the mechanism and the other explains it; a guard that fails
closed and says why.
