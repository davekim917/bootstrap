# tests: sweep for low-value tests

Find tests that re-assert source, repeat stronger proof, couple to implementation, can't fail, or
escape their sandbox. Load the `test-audit` skill first: its junk patterns, value bar, containment,
retention bar, candidate evidence, preservation and stack notes decide every verdict here, and this
file doesn't repeat them.

The goal is confidence: every test in scope classified with evidence. Deletion count is not a goal,
and no sweep has a percentage target. Waste needs strong evidence: tests that detect the same faults,
coupling to implementation, fixture cost out of proportion to the risk, assertions that can't fail.

To classify every test a subsystem owns, landed as a series of pull requests, follow
[tests-campaign.md](tests-campaign.md) instead of this file's order.

# Audit

Take one bounded scope; split a broad one along production owner boundaries. Hunt in this order:

1. **Containment.** Real network calls, writes outside a disposable directory, inherited credentials
   or environment, writable production mounts, child processes that inherit the parent's environment.
2. Vacuous assertions, and expectations the code under test produced itself.
3. Obsolete tests for removed behaviour.
4. Duplication, then coupling to source text.

A few high-confidence candidates beat a large speculative inventory. A candidate without the full
evidence record is not ready to delete or consolidate: list it as SUSPECTED or leave it unknown. The
keeper's representative fault needs a run, so do it in a copy, or name it as the check still to run.

Don't recommend "add more tests". Where a sweep finds a gap, prefer the cheapest guard that catches
the fault: a type, a schema, an assertion at the boundary, and only then a test, naming its fault.

# Changes

**One coherent batch at one owner boundary per pull request.** Delete obsolete test-only exports,
globals, wrappers and dead production paths instead of keeping aliases, but keep the seams that make
tests safe. Move kept regressions to their canonical owners. Fold repeated package or dependency
assertions into one generic contract. Prefer removing production code to adding it, except for safety
seams. Add no replacement test that restates the same implementation. An uncertain candidate stays
unknown; it never becomes a deletion to raise a count.

1. No edits while a test watcher runs in the checkout.
2. Run the smallest owner and sibling tests on the final head.
3. For a removed source-inspection or plan assertion, run the script or dry run that owns the contract.
4. Formatter and linter on the touched files, then `git diff --check`.
5. The repository's changed-file gate, and the full suite when preservation calls for it.
6. Heavy coverage and mutation runs stay off shared and production hosts; throttle local runs.
7. An independent review of the final diff.

Work in repositories you own; elsewhere the owner approves. After a pull request lands, refresh from
main and rediscover: a decision made against an older main doesn't carry over, and a file that changed
is classified again.

# In the report

Declarations classified out of the total, with unknowns listed; containment status and accepted
exceptions; the root cause of each low-value category; false positives kept, and why. After changes:
the faults and their red results, the proof you ran, production lines apart from test lines, follow-ups.

Adapted from the `test-audit` skill in OpenClaw, © 2026 OpenClaw Foundation, MIT License. See
[NOTICE.md](../../../NOTICE.md).
