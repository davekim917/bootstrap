# comments: what the code can't keep true

A comment the code can't check rots, and the next reader trusts it. Keep only those a reader would get
something wrong without. Adapted from a prompt by Matt Pocock.

The counts come from `comment-rule.mjs` (SKILL.md, "Scripts from sibling plugins"), written
`comment-rule` below; its review prompt is `../review/lost-constraint.md` from that file. It needs Node
22+, `python3` for Python, and TypeScript 5 or 6 for TS/JS, from the audited repository or from
`npm ci --ignore-scripts` in a writable copy of the `comment-rule` plugin. It parses TypeScript,
JavaScript, Python, SQL with dbt Jinja, and shell; audit other files in scope by hand.

## Not comments: never touched

- **Text a tool reads.** Lint and type-checker directives (`eslint-disable`, `@ts-expect-error`,
  `# type: ignore`, `# noqa`, `# pragma: no cover`, `shellcheck disable=`), formatter and coverage
  markers, triple-slash references, `@__PURE__` and bundler comments, `sourceMappingURL`, encoding
  lines, shebangs, license and SPDX headers, and any comment a test, script or generator searches for.
  Unsure: search the repository and its tooling config for the text first.
- **Docstrings read at run time** (CLI help, API or schema generators, doctests, `__doc__`) and the
  published reference docs of a library's public API. Other docstrings and JSDoc are classified.
- **Generated, vendored and frozen files** (applied migrations, snapshots).
- **dbt.** `description:` fields and `{% docs %}` blocks are documentation. In `.sql`,
  `-- depends_on: {{ ref('...') }}` declares a dependency the parser can't see, and dbt renders Jinja
  inside `--` and `/* */`, so a SQL comment holding `{{ }}` or `{% %}` is code. `/*+ ... */` is an
  optimizer hint. Only `{# #}` and SQL comments with no Jinja are comments.

## Six categories

When two fit, the first in this order wins, and the other's action still applies if it has one. An
outside system's fact is never deleted: whatever the category, it stays, trimmed, as an External quirk.

| Category | The comment | Action |
|---|---|---|
| Stale | names code, behaviour or a plan that no longer exists or matches | Delete. If the code stopped doing what it promised, that gap is an issue, filed like an Excuse. |
| Excuse | admits a shortcut: "hack", "temporary", "for now", a TODO to do it properly | Delete it and file an issue for the shortcut. |
| Constraint | states a rule the code could enforce: a limit, an ordering, non-null, "keep in sync with", "callers must" | Enforce it in a test, type, assert or lint rule, then delete it. That is a code change with its own pull request; until then the comment stays. |
| External quirk | states a fact about an outside system the code can't check: an API, a file format, a vendor or warehouse bug | Keep, trimmed to the fact: no history, no ticket numbers. Under a ratchet it starts with `external:`. |
| Decision record | records why this design over the obvious one | Move it to the repository's decision home, then delete it. If it only stops one line being "fixed" back, it is a Constraint. |
| Tautology | repeats the name, the signature, the next line; a section banner | Delete. |

Each verdict has its evidence: for Stale what changed (`git log -S`, a search for the symbol), for a
Constraint the check that would fail, for an External quirk the outside system, for a Tautology the code
that already says all of it. Without that a comment is **unknown**: it stays and is listed.

**Most wrong deletions are called Tautology.** Take the comment away and ask what a reader would now
get wrong. A reason ("so", "because", "only"), another program's behaviour, an edge case, a unit or
a caller's duty isn't in the code's own words, however short the line: it belongs to another
category.

# Audit

1. **Baseline.** `comment-rule count --by-file --json --repo <repo> [<path>...]`.
2. **Scope.** One directory, package or dbt model folder that you can read in full. In a whole
   repository, start with the files that have most and name the rest as not covered.
3. **Ledger**, in the scratch directory: path, the symbol it sits on, the comment's first line,
   category, evidence, action. Read each comment with its code, never from a search result alone.
4. **Second look.** Reread every line marked for deletion against the code once more, on its own.
5. **Findings.** One row per category and batch, its count and its ledger; a Constraint, an Excuse
   or a Stale comment that exposes a real fault gets its own row. Give the count per category, kept
   and unknown included, and estimate the rest of the repository from the batch's rate, labelled an
   estimate.
6. Note the decision home (`docs/adr/`, `docs/decisions/` or wherever the contributor guide says), the
   issue tracker, and whether anything already fails on comment growth.

# Changes

Once per repository, before the first deletions: wire the ratchet as its own pull request, so lines
can't grow back. Write decisions in the existing home's format, numbering and language; only without
one, create `docs/adr/NNNN-<slug>.md` (0001 upward: Context, Decision, Consequences); never start a
second one.

**One scope, one pull request,** small enough that a reviewer reads every hunk. A dbt comment edit
changes the model's raw body, so `state:modified` selects it and slim CI rebuilds it: size a dbt batch
by the models it touches too.

1. **Comments only.** Delete Stale, Excuse and Tautology, trim External quirks, move Decision records,
   leave Constraints for their own pull request. Remove a blank line or banner a deletion leaves
   dangling. No reformatting, renames or fixes.
2. **Prove no code changed.**
   - TypeScript/JavaScript: each changed file transpiled with comments removed (`ts.transpileModule`
     with `removeComments: true`, or the repository's build) is the same at base and head, and
     typecheck, lint and tests pass. Deleting `/*\n*/` after `return` changes what it returns.
   - Python: `ast.dump(ast.parse(text))` is the same at base and head once a docstring the head removed
     is dropped from the base side, and tests pass. A body left empty fails to parse.
   - dbt: in a copy, with a read-only role or a throwaway target, once you have read its hooks and
     macros (otherwise leave this check open and say so): each changed model's `depends_on` after
     `dbt parse` is the same, and so is its `dbt compile` output with SQL comments stripped.
   - Anything else: build and tests pass and every hunk sits inside a comment.
3. **Review.** A fresh-context reviewer runs the lost-constraint prompt with `{{BASE}}` set to the merge
   base. A record moved faithfully in the same diff is not lost. A LOST finding restores the comment as
   its `restore_as` until the enforcement it names exists; WRONG and CITATION findings are fixed.
4. **File the issues,** one per shortcut, for the code owner: what it is and where (file and
   function, never a line number), what it costs or risks, what a proper fix looks like, and the
   deleted comment's text.
5. **Report** in the pull request: count per category, net lines (`comment-rule check --json`), issues
   filed, records written, constraints queued, lines left in scope.

**Enforcing a Constraint:** a test, type, assert or lint rule that fails when the rule is broken, in the
pull request that deletes the comment. A test of the comment's text is not enforcement. No practical
check: it was an External quirk or a Decision record.

## The ratchet

It fails a change that adds counted comment lines to a covered file. What counts and what is
exempt: https://github.com/davekim917/bootstrap#comment-rule.

- **The repository already reports comment growth** in its own lint: make that script fail on per-file
  growth, with the same exemptions. No second checker beside it.
- **Otherwise** list the covered paths in `.comment-rule.json` at the root, `{"ratchet": ["src/**"]}`:
  the audited scopes, or `**` for everywhere. Run `comment-rule check --repo . --base
  <base ref> --head <head ref>` beside the other lint checks, pinned to a commit of the plugin at
  2.1.0 or later (older ones ignore the config), with `--own-typescript` wherever it checks a pull
  request it doesn't trust.
- The config is read from `--base`, so a pull request can't exempt itself, and one branched before the
  config landed is not ratcheted where the gate passes its merge base.
- `external:` is self-declared: the reviewer confirms each newly exempt line the checker lists.
- A comment moved into a covered file counts as growth, and so does a SQL string holding a comment
  marker, or a SQL comment holding Jinja. When the reviewer agrees it is genuine, the body carries
  one line per file, `Comment-ratchet-allow: <path> (<moved from path, or why it is no comment>)`,
  and the gate passes `--allow <path>`.
