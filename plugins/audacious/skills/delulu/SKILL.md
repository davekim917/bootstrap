---
name: delulu
description: >
  Raise a task's bar without widening scope — combining 10x–100x escalation with
  primary-source practitioner depth and falsifiable proof. Use when asked to push
  a target 10x–100x harder, be delusional, go delulu, be ambitious, or upgrade a
  timid ask or prompt. Not for routine edits, minimal hotfixes, scope expansion,
  or ordinary follow-up explanations.
---

# Delulu (Ambitiously Delusional)

Small asks invite small tweaks. Ask to "make this a bit faster" or "summarize this" and
you get a local-minimum patch or a surface-level digest. Push the target an order of
magnitude further — or demand what a top practitioner would verify from the rawest source —
and the bar itself forces structural thinking.

The discipline is simple: **raise the bar on the same goal, never widen the scope.** State
what to achieve and what proves it; leave the agent free on how to get there.

## Ground first

Before raising the target, inspect the real surface — code, benchmarks, git history, test
suite, logs, query definitions, or raw data — so the baseline and target rest on actual
numbers and real constraints rather than guesses. Start from the rawest primary material
available (raw logs, event tables, code, filings, methods sections), not summaries or
second-hand digests. If you cannot inspect a source or verify a domain fact, say so rather
than inventing one.

## Choose the sharpest escalation

Identify the tame ceiling or local minimum the current request settles for, then pick the
lever (or pair of levers) that breaks it without adding unrelated deliverables:

- **10x–100x leap** — Push a measurable outcome (latency, throughput, memory, cost, build
  time, token usage) far past what local tuning can reach.
- **Radical subtraction** — Cut a large share (e.g., 50%+) of the code, config, prompt
  length, dependencies, or workflow steps while keeping every required behavior intact.
- **Total systematization** — Instead of patching or checking one case, cover the whole
  surface or history (every past bug in git log, every endpoint, every cohort, every config
  flag) so the entire class of failure is ruled out going forward.
- **Exhaustive proof or counterexample** — Instead of spot-checking edge cases, surface
  the implicit invariants and either verify they hold across the domain or produce concrete
  counterexamples.
- **Practitioner depth** — For investigative, analytical, or judgment tasks where a numeric
  multiplier is fake, anchor on the decision the work serves and demand what a top expert
  would verify from raw primary sources: reconcile to raw data, check base rates, test
  counter-hypotheses, and rule out failure modes before concluding.

Ban vague escalation ("make it world-class", "dramatically better"). State concrete numbers,
universal quantifiers (`every`, `all`), or falsifiable criteria.

## What to output

Write **one short ask** ready to run — no separate preamble repeating it. State **what** to
achieve, not **how** to implement it, covering four things:

- **Higher target** — the concrete, falsifiable outcome replacing the tame ask.
- **Real baseline** — the current measurement or primary source to start from.
- **Must not break** — the task-specific invariants that stop the push from cheating:
  preserving required behavior, edge cases, and callers in code, or refusing metric
  redefinition, silent cohort drops, and fabricated estimates in analysis. Never weaken
  checks, drop coverage, or bypass existing approval and safety gates to claim a win; if a
  bolder path crosses an approval boundary, propose it instead of crossing it.
- **Proof** — an external pass/fail check outside the agent's own say-so, plus the evidence
  required to prove a real physical, algorithmic, statistical, or data wall if the full
  target is impossible (stop with a verified win rather than faking it). Never call a target
  impossible from intuition — inspect, measure, or test first to prove where the wall
  actually is. Sanity-check the proof against the baseline: every claim in the target must
  be exercised by the proof, and a trivial or degenerate solution (e.g., always-reject,
  empty output, cherry-picked slice) must fail it.

Leave implementation method, tools, and libraries open.

**Confirm before executing** unless the user explicitly asked you to run with the raised bar
immediately. If they did, state the tightened ask briefly up front and execute.

Pairs cleanly with `wwed` (delete parts that should not exist) and `wwbd` (choose the
simplest durable mechanism for what remains).
