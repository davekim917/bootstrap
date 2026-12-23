---
name: team
description: >
  Do one step of delivering a change: plan (ground a technical plan and get its risky decisions
  reviewed), build (build, test and repair authorized work with one retained sub-agent), debug
  (diagnose a failure to its root cause and verify a bounded fix), review (independent,
  source-backed review of a plan or an implementation), ship (validate the evidence and publish),
  auto (the whole run from an approved plan: build, review and ship, merge included) or retro (the mistakes agents repeat in a session, a time
  window or a PR range, and the check that would stop each). Load for "/team plan" and the like, or
  when asked in plain words for one of these on real work: "plan the implementation of X", "review
  this diff", "run a retro on last week". It does the step; whether something should exist, how to
  build it, or whether data can be trusted is advice (wwed, wwpd, wwdd).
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
| `auto` | the whole run from an approved plan: build, review, then ship, which merges where the rules allow it | [steps/auto.md](steps/auto.md) |
| `retro` | finds the mistakes agents repeat and ranks how to turn each into a check | [steps/retro.md](steps/retro.md) |

Read a step's file when its turn comes, and follow it. Where a file names another step
(`/team build`), read that step's file then; never load one that isn't running.

**`auto`, `ship` and `retro` never start on your own judgment.** `auto` and `retro` need a person to
ask for them. `ship` needs a person, or an upstream step of this workflow. Plain words pick `auto`
only when someone asks for the whole run. "Take it to a PR" is not that: do the steps it needs and
stop at the open pull request.
