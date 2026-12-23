# code: broken, silent, drifting, over-built or dead

This is not a review of a change: follow whole flows through code nobody has just touched.

# Audit

**Start with what matters.** List the entry points (routes, commands, jobs, hooks, public functions)
and the project's own promise in its README. Read the history for files fixed again and again and for
reverts. Take the flows where a fault costs most, and name the ones you didn't get to.

**A field guide** holds checks that are easy to miss in one kind of project. Read it only when the
project is of that kind:

| The project has | Read |
|---|---|
| pipelines, dbt, notebooks, experiments, ML or event tracking | [fields/data.md](../fields/data.md) |
| an LLM agent, CLI, MCP server, plugin, skill or hook | [fields/agents.md](../fields/agents.md) |
| a web app, API or site | [fields/web.md](../fields/web.md) |
| Terraform, Kubernetes, containers or a deploy pipeline | [fields/infra.md](../fields/infra.md) |
| an iOS or Android app | [fields/mobile.md](../fields/mobile.md) |
| backtests, signals or orders | [fields/trading.md](../fields/trading.md) |

## 1. Trace each flow to its end

Input → validation → state and storage → output and side effects, the retry, the second run and the
half-finished run included. Bugs live where one layer assumes another checked. At each boundary ask
what the other side really sends, and open it: the caller, the schema, the tool's documented output.

## 2. Errors that vanish

Swallowed exceptions, ignored exit statuses, unchecked pipes, retries that end in success-shaped
output, defaults (empty list, zero, "unknown") that hide broken data or config, a guard or check that
lets everything through when it can't run. The finding is what the person would wrongly believe.

## 3. Things that must agree

Diff the pairs: code against schema, docs and help text against behaviour, the same constant or rule
in two places, committed config against what reads it, versions across manifests, a list in a test
against the list in the code. Say which side is right.

## 4. Over-built

Each finding names its cost and the first reversible step, never a rewrite.

- Near-copies with renamed variables, wrappers that only forward, the same check at every layer
  instead of once at the boundary, several patterns for one job.
- An interface, factory or plugin system with one implementation; config nobody varies; a queue,
  service or cache one process and one table would carry.
- Hand-rolled work the standard library, the framework or an installed dependency already does.
- A local fix that has to touch unrelated modules (`git log --name-only` shows what changes together).

## 5. Dead

Unused exports, files, flags, config, environment variables and dependencies. "Unused" is PROVEN only
after checking string-built imports, reflection, config-driven entry points, plugin registries, deploy
and CI files, and published names other projects may use.

## Before you list one

Most false alarms come from four places. Check each:

- **The guard is elsewhere:** in a caller, a wrapper, the framework, the shell's own options.
- **It's deliberate:** a comment, a test, a commit message or the docs says why.
- **It can't happen:** no input that reaches the code triggers it. Write that input down, or drop it.
- **It doesn't matter:** nothing a person would notice changes. Style is not a finding.

Where a small script settles it, run one on a copy and quote the output.

# Changes

One cause per pull request, fixed where it is owned and not where it shows. A bug fix comes with a test
that fails before it. Delete dead code in its own pull request, apart from behaviour changes.
