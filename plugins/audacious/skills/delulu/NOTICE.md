# Notice

The `delulu` skill in the `audacious` plugin synthesizes ideas from three sources:

1. **Lauren Tan (`@poteto`)** — "your prompts should feel a little delusional" (X post,
   2026-11-28), which introduced the core framing and the four escalation shapes (100x
   speedup, deleting half the codebase without breaking anything, turning every past bug
   into a property test, and proving or producing counterexamples for implicit invariants).
2. **Dan McAteer (`DannyMac180/skills`)** — the `be-delusional` and `be-ambitious` skills:
   - Upstream repository: https://github.com/DannyMac180/skills
   - Upstream paths: `be-delusional/SKILL.md`, `be-ambitious/SKILL.md`
   - Upstream commit: `ab09f6af925c2105bfbe54fe652f61a933e316e8`
   - Copyright (c) 2026 Dan McAteer, licensed under the MIT License. The full license text
     is in [LICENSE-MCATEER](LICENSE-MCATEER), copied verbatim from the upstream
     `LICENSE` at that commit.
3. **Felix Rieseberg (Anthropic)** — credited by `be-ambitious` for the original "deeper
   version of this task, not a bigger one" prompt.

## Changes

This is a freshly authored hybrid written for a multi-runtime agent fleet, not a verbatim
copy of either upstream skill:

- **Merged:** the same-scope anti-bloat discipline, grounding in raw primary sources and
  real baselines, identifying the tame ceiling before escalating, the four
  order-of-magnitude escalation levers plus decision-anchored practitioner depth for
  non-numeric tasks, and the combination of hard invariants (code and analytical), external
  pass/fail verification, and honest-ceiling wall proofs.
- **Dropped:** `be-ambitious`'s "specific methods and tools" step (which prescribes how to
  implement rather than what to achieve), forced numeric multipliers on analytical tasks,
  rigid field-naming/input boilerplate, and runtime-specific slash-command assumptions.
- **Added:** an anti-Goodhart and target-coverage proof check (every target claim must be
  exercised by the proof, and trivial or degenerate solutions must fail it), an evidence-first
  rule against declaring a target impossible from intuition, and an explicit non-bypass rule
  for existing checks and approval gates.
