# Test campaign

A campaign classifies every test one subsystem owns (a package, a plugin, a core area) and lands as a
series of bounded pull requests. The `test-audit` skill's rules and [tests.md](tests.md)'s "Changes"
apply to every step. Finish a step before starting the next. Steps 1 to 5 change nothing; their
findings go in the audit's report for approval.

It closes on **completeness and containment**: every declaration classified with evidence, no
uncontained side effect left but accepted exceptions. No deletion or line target. Set a CI-time target
only after profiling a pilot.

1. **Baseline** at a pinned main commit: test and test-support lines, production apart; each test
   file's pass or fail; CI duration for the suites; the coverage numbers and every floor that applies.
   Keep baseline failures in their own list: a kept test that fails may be a real bug.
   *Done when every test file in scope has a recorded result.*
2. **Lanes.** Split the surface along production owner boundaries, not file name prefixes, including
   the subsystem's cases at shared boundaries and its end-to-end harness tests. A lane is a unit of
   review, not of staffing. *Done when every test file belongs to exactly one lane.* A truncated
   listing is not an inventory: rerun it in smaller pieces.
3. **Containment.** Review every test for external side effects; contain each or record it as an
   accepted exception with its reason and lane. *Done when every test has a reviewed status.* A lower
   escape count is not one: an allowlist can hide an escape.
4. **Ledger per lane.** Read every test in full with its parameter tables, fixtures and shared setup,
   and the production owners with their callers, history and CI routing. One mark per declaration, per
   row where rows differ, each with an evidence line. Judge the assertions, not the name.
   - `R` retain: the contract and the bug it catches. A move to a better file stays `R`.
   - `F` fix: keep the contract, repair the assertion.
   - `C` consolidate: the keeper that absorbs the assertion first.
   - `D` delete: the proof that remains, or why no contract exists.
   - `U` unknown: never deleted, never counted as coverage.
5. **Layer plan.** A second read-only pass takes the ledger as input, corrects it, and looks for a
   redundant *layer*, such as several suites replaying one helper through the same mock around a
   stronger suite at the real transport. The keeper is the cheapest boundary that proves the contract;
   a separate integration test stays only for a distinct risk. *Done when each lane names its retired
   files, a keeper per contract, the assertions to carry into it, and the production seams it unlocks.*
   Seams that make tests safe stay.
6. **Cutover,** after approval: containment fixes first as their own pull requests, then one lane or one
   coherent part per pull request.
   - Before deleting a `C`, or a `D` that cites remaining proof, run the representative-fault check
     on its keeper and record the red result. A `D` with no contract needs its written reason and the
     preservation reviewer's agreement.
   - Register moved suites in CI routing and inventories. Keep every coverage floor.
   - Run the full suite if a shared harness is touched or a layer retired. One owner at a time changes
     shared harnesses.
   - Write the test-ownership rules this campaign's mistakes showed were missing into the subsystem's
     contributor or agent instructions.
7. **Preservation review.** Independent reviewers compare the complete diff's deleted coverage with the
   keepers, one per boundary group; split it where a tool truncates the file list. For each gap, restore
   the contract and repeat the fault check. *Done when every gap is restored or rejected with source evidence.*
8. **Product defects.** A baseline failure that survives into a keeper is a bug: fix it at its owner in
   its own commit and prove it through the real flow, with a control run that shows the old behaviour.
   Unrelated discrepancies are follow-ups.
9. **When main moves.** A decision on a file main has changed lapses: reread and decide again, whichever
   edit came first. A deletion is never kept automatically. Give every test main added a mark, and
   rerun the lane's suites on the updated head.

Report as tests.md says, plus the baseline and final counts and CI duration measured the same way,
lanes, retired layers and keepers, gaps found with the faults that proved each keeper, and defects with
control and candidate proof.
