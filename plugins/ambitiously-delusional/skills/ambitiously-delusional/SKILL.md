---
name: ambitiously-delusional
description: >
  Raise the bar on a task or prompt before settling for an incremental tweak — combining
  order-of-magnitude escalation (10x–100x leap, radical subtraction, total systematization,
  or exhaustive proof/counterexample) with practitioner-grade depth from raw primary
  sources, locked to a hard invariant and an external proof bar. Load when the user invokes
  ambitiously-delusional or asks to "be delusional", "be ambitious", "10x/100x this",
  "push this harder", "raise the bar on this task", "make this deeper", or wants a bolder,
  concrete version of an ask before building. Not for routine mechanical edits, scope
  expansion / unrelated features, or minimal hotfixes where conservative change is required.
---

# Ambitiously Delusional

Small asks invite small tweaks. Ask to "make this a bit faster" or "summarize this" and
you get a local-minimum patch or a surface-level digest. Push the target an order of
magnitude further — or demand what a top practitioner would verify from the rawest source —
and the bar itself forces structural thinking.

The discipline is simple: **raise the bar on the same goal, never widen the scope.** Aim
for what to achieve and what proves it; leave the agent free on how to get there.

## Ground first

Before raising the target, read the real surface — the code, benchmarks, git history, test
suite, logs, or raw data — so the baseline and target rest on actual numbers and real
constraints rather than guesses. Start from the rawest primary material available (raw
logs, data, code, filings, methods sections), not summaries or second-hand digests. If you
cannot inspect a source or verify a domain fact, say so rather than inventing one.

## Choose the sharpest escalation

Pick the lever (or pair of levers) that fits the task without adding unrelated deliverables:

- **10x–100x leap** — Push a measurable outcome (latency, throughput, memory, cost, build
  time, token usage) far past what local tuning can reach.
- **Radical subtraction** — Cut a large share (e.g., 50%+) of the code, config,
  dependencies, or workflow steps while keeping every required behavior intact.
- **Total systematization** — Instead of patching or testing one case, sweep the whole
  surface or history (every past bug in git log, every endpoint, every config flag) into
  permanent automated checks or property tests.
- **Exhaustive proof or counterexample** — Instead of spot-checking edge cases, surface
  the implicit invariants and verify them systematically, fuzz them, or produce concrete
  counterexamples.
- **Practitioner depth** — For investigative, analytical, or judgment tasks where a numeric
  multiplier is fake, ask for the moves a top expert would make that weren't asked for:
  working from raw primary sources, checking base rates or counter-hypotheses, and ruling
  out failure modes before concluding.

Ban vague escalation ("make it world-class", "dramatically better"). State concrete numbers,
universal quantifiers (`every`, `all`), or falsifiable criteria.

## What to output

Name four things concisely — **what** to achieve, not **how** to implement it:

1. **Tame ceiling replaced** — the modest tweak or shallow output the original ask settles
   for.
2. **Raised target & raw baseline** — the concrete, falsifiable outcome and the primary
   source or current measurement to start from.
3. **Hard invariant** — what must stay strictly true so the push cannot cheat by dropping
   edge cases, silently narrowing behavior, or breaking callers.
4. **External proof bar & honest ceiling** — an external pass/fail check outside the
   agent's own say-so (benchmark, test suite, diff metric, ground-truth dataset,
   reproduction, or counterexample search), plus the evidence required to prove the real
   physical or architectural wall if the full target is impossible — stop with a verified
   win rather than faking it.

Then give the tightened ask in a single short block ready to run (outcome, baseline,
invariant, proof bar — no prescribed tools, libraries, or step-by-step build instructions).

**Confirm before executing** unless the user explicitly asked you to run with the raised bar
immediately. If they did ask to run immediately, state the four items briefly up front and
execute.

## Ambition and safety gates

Ambition and safety are not opposites; the fences are what make aiming high safe. Without
invariants and external verification, "100x faster" or "delete half" is vandalism. With
them, it is a forcing function.

An elevated target **never** overrides or relaxes:

- **Human gates, approvals, and consequence boundaries** — production writes, money, legal,
  privacy, external publishing, authorization widening, irreversible data, or a change in
  product direction. If the bolder path crosses a gate, propose it and stop for approval.
- **Safety guards and tool hooks** — never work around a guard to move faster.
- **Verification loops and test suites** — never weaken assertions, skip checks, or drop
  existing coverage to claim the target was met.

When the raised target hits one of these boundaries, the boundary wins. State the wall in
one line and hold or deliver the verified ceiling inside the fence.

## When not to use this

- Routine mechanical edits or urgent minimal hotfixes where the smallest safe patch is the
  goal.
- Expanding scope with extra features or side quests.

Pairs cleanly with `wwed` (delete parts that should not exist) and `wwbd` (choose the
simplest durable mechanism for what remains).
