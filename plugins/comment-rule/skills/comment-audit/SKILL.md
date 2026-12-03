---
name: comment-audit
description: >
  A batched audit of the code comments in one bounded scope: classify every
  comment (stale, excuse, constraint, external quirk, decision record,
  tautology), then delete, file, move or enforce each one, one scope per pull
  request, behind a per-file ratchet so the count only falls. Load it when
  asked to audit, sweep, cut or ratchet comments in a repository or part of
  one, in TypeScript/JavaScript, Python, SQL or dbt.
---

# Comment audit

A comment the code can't check rots. It is true when written, the code moves,
and the next reader trusts the comment over the code. An audit takes one
bounded scope, classifies every comment in it, and keeps only the ones a
reader would get something wrong without. Adapted from a prompt by Matt
Pocock.

The checker is `plugins/comment-rule/bin/comment-rule.mjs` in the bootstrap
plugin repository, written `comment-rule` below; the review prompt is
`plugins/comment-rule/review/lost-constraint.md` beside it. Look for them two
directories above this file first. A runtime that copies only the skill's
own directory leaves them out, so then look in the bootstrap checkout:
`/workspace/plugins/bootstrap/` in a NanoClaw container, `~/plugins/bootstrap/`
on a host, or a fresh clone of the bootstrap plugin repository. It
needs Node 22+, `python3` for Python files, and TypeScript 5 or 6 for TS/JS
files, from the audited repository or from `npm ci --ignore-scripts` in
`plugins/comment-rule` (not possible on a read-only mount).

## Not comments: never touched

- **Text a tool reads.** Lint and type-checker directives (`eslint-disable`,
  `@ts-expect-error`, `# type: ignore`, `# noqa`, `# pragma: no cover`,
  `shellcheck disable=`), formatter and coverage markers, triple-slash
  references, `@__PURE__` and bundler magic comments, `sourceMappingURL`,
  encoding lines, shebangs, license and SPDX headers, and any comment a test,
  script or generator searches for. Unsure whether a tool reads it: search the
  repo and its tooling config for the text first.
- **Docstrings read at runtime** (CLI help, API or schema generators,
  doctests, `__doc__`), and the published reference docs of a library's
  public API. Both are code or documentation. Other docstrings and JSDoc are
  classified like comments.
- **Generated, vendored and frozen files** (applied migrations, snapshots).
- **dbt.** `description:` fields in YAML and `{% docs %}` blocks are
  documentation. In `.sql`, `-- depends_on: {{ ref('...') }}` is how dbt
  learns a dependency its parser can't see, and dbt renders Jinja inside `--`
  and `/* */` comments, so a SQL comment containing `{{ }}` or `{% %}` is
  code. `/*+ ... */` is an optimizer hint. Only `{# #}` comments and SQL
  comments with no Jinja are comments. The ratchet still counts a new SQL
  comment holding Jinja, other than `depends_on`; the reviewer allows it.

## Six categories

Classify each comment in scope into one. When two fit, the first in this
order wins, and the other's action still applies if it has one (an Excuse
that also states a rule the code relies on files the issue and queues the
constraint). An outside system's fact is never deleted: an Excuse that
carries one keeps that fact, trimmed, as an External quirk, and only the
excuse goes.

| Category | The comment | Action |
|---|---|---|
| Stale | names code, behaviour or a plan that no longer exists or no longer matches | Delete. If the code no longer does what the comment promised, that gap is an issue, filed like an Excuse. |
| Excuse | admits a shortcut: "hack", "temporary", "for now", "workaround until", a TODO to do it properly | Delete the excuse and file an issue for the shortcut. An outside system's fact in it stays, trimmed, as an External quirk. |
| Constraint | states a rule the code could enforce: a limit, an ordering, non-null, "keep in sync with", "callers must" | Enforce it in a test, type, assert or lint rule, then delete it. Enforcement is a code change, so it lands in its own PR; until then the comment stays. |
| External quirk | states a fact about an outside system the code can't check: an API's behaviour, a file format, a vendor or warehouse bug | Keep, trimmed to the fact: no history, no PR, issue or ticket numbers. Under a ratchet it starts with `external:`. |
| Decision record | records a non-obvious decision: why this design over the obvious one, a trade-off someone would otherwise undo | Move it to the repo's decision home, then delete it. If it only stops one line being "fixed" back to the obvious version, it is a Constraint: a test that fails on the obvious version guards it better. |
| Tautology | repeats what the code shows: the name, the signature, the next line, a section banner | Delete. |

Evidence: a Stale verdict names what changed (`git log -S`, a search for the
symbol); a Constraint is written as the check that would fail; an External
quirk names the outside system. A comment you can't classify with evidence is
**unknown**: it stays and is listed in the report.

## Once per repository

1. **Decision home.** Find the existing one: `docs/adr/`, `docs/decisions/`,
   `adr/`, a design-docs folder, or wherever the README or contributor guide
   says decisions go. Use its format and numbering. Only when none exists,
   create `docs/adr/NNNN-<slug>.md` (0001 upward) with Context, Decision and
   Consequences, in the language and terms the repo's docs use. Never start a
   second home beside an existing one.
2. **Tracker.** Excuse issues go where the repo's own issues live.
3. **Ratchet.** Wire it (below) as its own PR before the first deletion batch,
   so batches shed lines that can't grow back.
4. **Baseline.** `comment-rule count --by-file --repo <repo> [<path>...]`.
   Keep the total; the report estimates against it.

## One batch, one pull request

Scope: one directory, package or dbt model folder, small enough that a
reviewer reads every hunk. In dbt a comment edit changes the model's raw
body, so `state:modified` selects it and slim CI rebuilds it: size a dbt
batch by the models it touches as well as the lines.

1. **Inventory.** `comment-rule count --by-file --json --repo <repo> <scope>`
   for the counts, then read every file. Keep a ledger: path, the symbol it
   sits on, the comment's first line, category, evidence, action.
2. **Apply, comments only.** Delete Stale, Excuse and Tautology comments,
   keeping any outside system's fact an Excuse carried.
   Write each Decision record to the decision home and delete it. Trim
   External quirks. Leave Constraint comments and list them for their
   enforcement PR. Remove a blank line or banner a deletion leaves dangling,
   and nothing else: no reformatting, renames or fixes.
3. **Prove no code changed.**
   - TypeScript/JavaScript: each changed file transpiled with comments
     removed (`ts.transpileModule(text, { compilerOptions: { removeComments:
     true } })`, or the repo's own build) gives the same output at base and
     head, and typecheck, lint and tests pass. A diff that looks comment-only
     can still change code: deleting `/*\n*/` after `return` changes what it
     returns.
   - Python: for each changed file, `ast.dump(ast.parse(text))` is the same
     at base and head once the docstring (a string constant as the first
     statement of the module or of a class or function body) is dropped from
     the base side wherever the head removed it, and tests pass. A body left
     empty fails to parse, which is the point.
   - dbt: each changed model's `depends_on` in `target/manifest.json` after
     `dbt parse` is the same at base and head, and its `dbt compile` output
     is the same once SQL comments are stripped.
   - Anything else: build and tests pass and every hunk sits inside a comment.
4. **Review.** A fresh-context reviewer runs the lost-constraint prompt with `{{BASE}}` set
   to the merge base. A Decision record moved faithfully into the decision
   home in the same diff is not lost. A LOST finding restores the comment as
   its `restore_as` until the enforcement it names exists; WRONG and CITATION
   findings are fixed in the batch.
5. **File the issues.** One per shortcut, in the repo's tracker, written for
   the code owner rather than an agent: what the shortcut is and where (file
   and function, never a line number), what it costs or risks, what a proper
   fix looks like, and the deleted comment's text.
6. **Report**, in the PR body and to whoever asked:
   - count per category, kept and unknown included;
   - lines shed: the net of `comment-rule check --json` for the batch;
   - issues filed, records written, constraints queued;
   - comment lines left in scope, and an estimate for the rest of the repo
     (the baseline times this batch's shed rate), labelled an estimate.

## Constraint enforcement

Each queued Constraint becomes a check in a separate code PR: a test that
fails when the rule is broken, a type that makes the violation
unrepresentable, an assert that throws, or a lint rule. That PR deletes the
comment its check replaces. A test that only asserts the comment's text is
not enforcement. If no check is practical, the comment was an External quirk
or a Decision record: reclassify it.

## The ratchet

The ratchet fails a change that adds counted comment lines to a covered file.
Existing comments stay until a batch reaches them; new ones need an exemption.

In a covered SQL file the ratchet does not lex: every line containing `--`,
`/*`, `{#` or the configured `sqlDialect`'s line marker (Snowflake `//`,
BigQuery and MySQL `#`) counts as one comment line. A string literal holding
one therefore counts too; that false positive, like a genuine move, is what
the allow line below is for. The inner lines of a multi-line `/* */` or
`{# #}` block do not count, only the line that opens it, except that under a
`#` dialect a `{# #}` block's closing line counts as well. A line inside a
string literal opened on an earlier line is read as if no string were open.

Exempt, in SQL only on a line with no quote (`'`, `"`, a backtick) before
its first marker: tool directives, dbt's `-- depends_on: {{ ref('...') }}`
directive (nothing else on the line), and a comment that starts `external:` (`// external: ...`, `# external: ...`,
`-- external: ...`, `{# external: ... #}`). A block comment is one comment;
a line comment on its own line carries the marker on to the same kind of
line comment on each line directly below it. The marker is self-declared, so
the checker lists every newly exempt line, including existing narration a
new marker now covers, and the reviewer confirms each is an outside system's
quirk.

Wire it the way the repo already lints:

- **The repo already reports comment growth** in its own lint or hygiene
  script: make that script fail on per-file growth, with these exemptions.
  Don't add a second checker beside it.
- **Otherwise** list the covered paths in `.comment-rule.json` at the repo
  root, `{"ratchet": ["src/**", "models/**"]}`: the audited scopes, or
  `**` to stop new comments everywhere now. `comment-rule check --repo .
  --base <base ref> --head <head ref>` then exits 1 when a covered file's
  counted lines grow. The config is read from the tip of `--base`, so a PR
  can't exempt itself. Run it beside the repo's other lint checks (its CI workflow,
  pre-commit or merge gate), pinned to a commit of this plugin, with
  `--own-typescript` wherever it checks a PR it does not trust.
- A gate that already runs `comment-rule check` enforces the ratchet only
  when it runs this plugin at 2.1.0 or later (a gate pinned to an older
  commit ignores the config until its pin moves) and the commit it passes
  as `--base` carries the config. A gate that passes the PR's merge base
  as `--base`, as NanoClaw's merge gate does, reads the config as of the
  branch point: a PR branched before the config landed is not ratcheted
  until it is rebased onto a base that has it.

A comment moved into a covered file is growth there, even when the same
change deletes it elsewhere. Whether it is a genuine move, or a SQL false
positive, is the reviewer's call. When it is, the PR body carries one line per file,
`Comment-ratchet-allow: <path> (<moved from path, or why it is no comment>)`, and the gate passes
`--allow <path>`, which reports that file's growth without failing on it.

## Languages

`comment-rule` parses TypeScript/JavaScript, Python (docstrings and other
bare string statements count), SQL including dbt Jinja (`--`, `/* */`,
`{# #}`; set `sqlDialect` in `.comment-rule.json` for Snowflake `//` or
BigQuery and MySQL `#`), and shell. YAML, Markdown and other files are not
counted; audit their comments by hand only when the scope includes them.
