---
name: ambitiously-delusional
description: Raise a task's bar without widening scope. Use when asked to push a target 10x-100x harder, be delusional, or go deeper.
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
- **Total systematization** — Instead of patching or checking one case, cover the whole
  surface or history (every past bug in git log, every endpoint, every config flag) so the
  entire class of failure is ruled out going forward.
- **Exhaustive proof or counterexample** — Instead of spot-checking edge cases, surface
  the implicit invariants and either verify they hold across the domain or produce concrete
  counterexamples.
- **Practitioner depth** — For investigative, analytical, or judgment tasks where a numeric
  multiplier is fake, demand what a top expert would verify from raw primary sources,
  checking base rates or counter-hypotheses and ruling out failure modes before concluding.

Ban vague escalation ("make it world-class", "dramatically better"). State concrete numbers,
universal quantifiers (`every`, `all`), or falsifiable criteria.

## What to output

Write **one short ask** ready to run — no separate preamble repeating it. State **what** to
achieve, not **how** to implement it, covering four things:

- **Higher target** — the concrete, falsifiable outcome replacing the tame ask.
- **Real baseline** — the current measurement or primary source to start from.
- **Invariant that must not break** — what stays strictly true so the push cannot cheat by
  dropping edge cases, narrowing behavior, or breaking callers.
- **Evidence that shows success** — an external pass/fail check outside the agent's own
  say-so, plus the evidence required to prove a real physical or architectural wall if the
  full target is impossible (stop with a verified win rather than faking it).

Leave the method, tools, and libraries open.

**Confirm before executing** unless the user explicitly asked you to run with the raised bar
immediately. If they did, state the tightened ask briefly up front and execute.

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
