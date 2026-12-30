---
name: test-audit
description: >
  Authoring gate for new and changed tests, and the rules that protect an
  existing one. Load it whenever you write, change or review a test, in any
  stack (TypeScript/vitest, Bun, Python/pytest, dbt and others), and before
  deleting, consolidating, skipping, or loosening any existing test. Sweeping a
  whole suite for low-value tests is project-audit's tests area.
---

# Test audit

- **Writing or changing a test:** run the [authoring gate](#authoring-gate).
- **Deleting, consolidating or loosening one:** the [retention bar](#retention-bar),
  [candidate evidence](#candidate-evidence) and [preservation](#preservation) come first.
- **Sweeping a suite or a subsystem:** use the `project-audit` skill's `tests`
  area. It uses the rules below.

Test count and test-to-source ratio are screening signals only: migrations,
permissions, persistence and recovery paths earn a lot of tests. Coverage
shows what executed, not what an assertion would catch.

For stack-specific syntax (fixtures, parametrized cases, skip markers,
snapshots, data tests), read [references/stacks.md](references/stacks.md). If
the stack or syntax is not covered there and you cannot read a test's
assertions and fixtures with confidence, classify it **unknown**: never
safe to delete, never proof of coverage.

## Authoring gate

Before adding or changing a test, answer four questions. If any answer is
missing, don't add the test yet.

1. What observable behavior, invariant, or independent contract does it protect?
2. What credible regression makes it fail? Would it still pass if every
   production function it exercises returned `undefined` or a wrong value?
   Then nothing makes it fail: call the subject with one concrete input and
   assert the literal output or effect.
3. Why doesn't existing coverage already catch that failure? Each contract has
   one primary test at the cheapest boundary that proves it. A second layer
   needs its own distinct risk, such as an integration, transport, or
   lifecycle failure the primary test cannot reach. Prefer adding a row to a
   table-driven case or reusing a shared fixture over writing a near-duplicate,
   and consolidate duplicated setup in the same change.
4. Does it need a seam in production code? Seams that make a test safer or
   deterministic are fine: a controlled clock, an injected dependency, a fake
   network at the transport boundary, a configurable filesystem root. Reject a
   seam that exists only to reach private state, or that keeps alive a code
   path no production caller uses. In that case, move the test to the real
   boundary.

Then check the test against every [junk pattern](#junk-patterns). A match
fails the gate unless the [retention bar](#retention-bar) names the contract
the test independently guards. A test that breaks under a behavior-preserving
refactor is probably asserting implementation. Rewrite it at the owning
boundary, unless it guards an independent contract such as a wire format,
public name, or generated artifact.

**Existing tests are not yours to weaken.** Never delete or loosen an existing
test's assertions, cases, parameter rows, fixtures, snapshots, or thresholds
just to make a change pass. The same goes for an eval's scorer, answer key and
pass threshold, and for any allowlist a check reads. If an existing check fails
because your change broke a contract, fix the code. If the contract changed on
purpose, or the expected answer was wrong, say so, update the check in the same
change, and give the reason. A new skip or todo marker needs a reason and a
tracked follow-up. A focus marker (`.only` and its equivalents) never lands.

**A justified relaxation or key correction carries a negative control.**
Correcting an answer key or contract that is genuinely wrong is allowed: say how
you know it was wrong. Any change that corrects an answer key, even one that
swaps one accepted answer for another, or that makes a test, scorer, threshold,
or allowlist accept more must also replay a known-wrong answer or failing input
against the changed check and show that it still fails, for the intended reason.
Record the command and the failing output.

**A regression test must fail on the pre-fix code** for the intended reason,
then pass after the fix at the owning boundary. Show that failure: run the
test against the pre-fix code and record the command and the failing output. A
regression test that never demonstrably failed proves the mock, not the fix.
One regression at the owning boundary covers the bug. Don't replay the same
scenario at every layer it crosses.

## Junk patterns

The authoring gate rejects a new test that matches one, and a sweep hunts for
existing tests that do.

- assertion-free coverage probes;
- self-comparisons and identity copiers;
- copied fixtures, inventories, manifests, or export lists;
- exact source, import, or string greps;
- private predicate or call-shape tests duplicated at real boundaries;
- duplicate invocations of the same contract;
- each implementation replaying the tests of a helper they all share;
- tests whose only purpose is keeping test-only exports, globals, or wrappers alive;
- dead production code whose only callers are tests;
- expected values produced by the helper or renderer under test;
- mocks that implement the asserted behavior, or one identical mock standing
  in for different APIs;
- fixtures that supply the receipt, admission, or callback ordering the owner
  should produce, or persistence asserted against a store the path never writes;
- capability tests that restate declared flags instead of exercising the
  delivery or acknowledgement the flag promises;
- negative controls that pass for an unrelated reason, such as a denial from a
  different guard or a rejection the production path never reaches;
- names or fixtures that promise more than the input exercises, such as a
  "clears the cache" test asserting the cache was *not* cleared.

## Value bar

A test justifies its maintenance cost by protecting behavior, a credible
regression, or an independently meaningful contract. An existing
test that must change under a behavior-preserving refactor is suspect, but not
automatically deletable.

Before judging a candidate, read the complete test and its production owner.
Also read the owner's entry point, callers, callees, and sibling
implementations, plus overlapping tests, how CI routes the test, and the
relevant history, including any incident the test was written for. Read the
repository's agent and contributor instructions first. When a test claims
behavior that comes from a dependency, read the dependency's source or types.

## Containment

A real git repository, database, or filesystem in an integration test can be
essential. Keep such a test if it guards a contract, but make it contained:

- disposable temporary directories and databases, removed afterwards;
- a scrubbed environment: no inherited credentials, cloud profiles, or
  tool-location variables such as `GIT_DIR` or `GIT_WORK_TREE`, and no home
  directory configuration;
- no writable production mounts and no real credentials;
- no network unless it is faked at the transport boundary.

An in-process filesystem wrapper does not contain a child process, and setting
`cwd` on a subprocess doesn't stop it from inheriting the environment. An
allowlist that lets a call through also hides it. An exception, recorded with
its reason, is acceptable only when the
side effect is the point of the test, the test runs in an opt-in lane rather
than the default suite, and it reaches no production data or credentials.

Contain first, prune second. Pruning an uncontained suite risks deleting the
test that would have exposed the escape.

## Retention bar

Keep a test when it independently enforces a public API, extension or plugin
API, protocol, config, migration, storage, security, platform, default,
exact-output, generated cross-language, package, release, or architecture
contract. Also keep:

- call ordering when the order is observable behavior;
- regressions with a credible failure mode, especially ones tied to a
  production incident;
- source inspection when it is the cheapest independent guard, for example a
  check that fixture paths stay inside a sandbox root. It fails when the
  contract changes (the user-facing key, byte, or path) and survives a rename
  of internal identifiers;
- a kept test that fails on the baseline. Treat it as a possible product bug,
  reproduce it, and repair the owner rather than deleting the test.

Being static or slow is not a reason to delete. A test that resembles the
implementation may still be the only independent guard of a contract. Prove
otherwise before removing it.

## Candidate evidence

Record every field below before editing. A candidate with a missing field is
not ready for deletion or consolidation.

- exact test name and location, including the parameter row if rows differ;
- the failure it can actually detect;
- non-test callers of the production or support seam it covers;
- the stronger proof that remains at the owning boundary (the **keeper**), or
  why no proof is needed;
- the representative fault the keeper catches: the fault, the command, and
  the red result (see [Preservation](#preservation)). If the test guards no
  contract, there is no keeper; record why instead;
- relevant history and the reason the test or seam exists;
- the production or test-support code its removal unlocks;
- risk, and the focused validation command.

## Preservation

- **The keeper must catch a representative fault before its duplicate goes.**
  Make one deliberate fault in the production owner that the deleted test
  would have caught, confirm the keeper fails, then restore the source byte
  for byte and confirm with a diff.
- Have an independent reviewer compare the deleted coverage against the
  keepers. They look for contracts that lost their only proof, and for new
  assertions that cannot fail, such as a rejection row the production code
  never reaches.
- **Never lower a coverage floor.** Don't lower an existing coverage threshold,
  per-path floor, or its tolerance, and don't replace a per-path floor with an
  aggregate allowance.
- If a deletion touches a shared harness or retires a whole test layer, run
  the full suite before merge, not only the suites a PR run selects.
- Name the operational risks that are still untested after the change.
- Before it lands: the smallest owner and sibling tests on the final head; for a
  removed source-inspection or plan assertion, the script or dry run that owns
  the contract; formatter, linter and `git diff --check`; the repository's
  changed-file gate; an independent review of the final diff.

This skill doesn't authorize a commit, push or merge, installing a CI gate, deleting
tests in a repository you don't own, or touching production data.

---

Adapted from the `test-audit` skill in OpenClaw, © 2026 OpenClaw Foundation,
under the MIT License. See [NOTICE.md](../../NOTICE.md) for provenance and
changes, and [LICENSE-OPENCLAW](../../LICENSE-OPENCLAW) for the license text.
