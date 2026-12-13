# Notice

The `limitless` skill in the `audacious` plugin (and its `delulu` alias) grew out
of an earlier skill, `delulu`, that synthesized ideas from three sources:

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

`limitless` is freshly written, not a copy of any upstream skill. It keeps the delusional framing for
the aim, including the four escalation shapes from source 1 as examples of a north star and drops the rest of the earlier skill: the same-scope rule,
the rewritten-prompt output and the confirm-before-executing step, which in real use produced
reworded asks and narrowed deliverables. It names common self-imposed limits as assumptions to test,
and keeps only the real limits: results are real, checks stay intact, approval gates and
requester-set limits hold.
