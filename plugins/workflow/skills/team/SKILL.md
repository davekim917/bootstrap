---
name: team
description: >
  Deliver a change in steps, each its own word: plan (ground a technical plan and get its risky
  decisions reviewed), build (build, test and repair authorized work with one retained sub-agent),
  debug (diagnose a failure to its root cause and verify a bounded fix), review (independent,
  source-backed review of a plan or an implementation), ship (validate the evidence and publish),
  auto (approved plan to pull request) and retro (which mistakes agents repeat in delivered work,
  and what check would stop each). Load for "/team plan", or when asked in plain words to plan,
  build, debug, review, ship or look back on a piece of work with the team workflow.
argument-hint: "plan | build | debug | review | ship | auto | retro  [what]"
---

# /team: one step of a delivery

`/team plan <what>` runs one step on what follows it. Asked in plain words, pick the same step:
"diagnose why the import fails" is `debug`. Say which step you picked, then start. With no word and
no ask that names a step, ask which one; never run them all.

| Word | What it does | File |
|---|---|---|
| `plan` | grounds a technical plan, writes `plan.md`, and has consequential decisions reviewed | [steps/plan.md](steps/plan.md) |
| `build` | builds, tests and repairs authorized work in one retained sub-agent session | [steps/build.md](steps/build.md) |
| `debug` | finds the root cause of a failure and verifies a bounded fix | [steps/debug.md](steps/debug.md) |
| `review` | reviews a plan (`--plan`) or an implementation (`--implementation`) with independent context | [steps/review.md](steps/review.md) |
| `ship` | validates the evidence and publishes within existing authority | [steps/ship.md](steps/ship.md) |
| `auto` | carries an approved plan through build, review and ship | [steps/auto.md](steps/auto.md) |
| `retro` | finds the mistakes agents repeat and ranks how to turn each into a check | [steps/retro.md](steps/retro.md) |

Read a step's file when its turn comes, and follow it. Where a file names another step
(`/team build`), read that step's file then; never load one that isn't running.

**`auto`, `ship` and `retro` never start on your own judgment.** `auto` and `retro` need a person to
ask for them. `ship` needs a person, or an upstream step of this workflow.
