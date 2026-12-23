# Claim ledger (`claims.json`)

The ledger connects each claim in the deliverable to where it came from. File paths are
relative to the ledger's folder.

```json
{
  "ask": {
    "deliverable_id": "new-customers-by-year",
    "request": "How many new customers have we had since launch, by year?",
    "from": "the CFO's email, 2026-09-22",
    "measure": "new customer accounts (first completed order), Online and Studio combined and deduplicated, by calendar year, through 2026-09-23 17:00 PT",
    "premise": "Studio is now the main source of new customers",
    "reference": {"what": "finance dashboard, new Online customers tile", "where": "finance dashboard, Growth page",
                  "claim": "dash_online_2025"},
    "choices": [
      {"name": "period", "chosen": "calendar years since launch", "decided_by": "requester",
       "where": "the CFO's email: \"since launch, by year\""},
      {"name": "customer", "chosen": "an account, so someone with two accounts counts twice",
       "decided_by": "reference", "where": "the finance dashboard counts accounts"},
      {"name": "studio_entry", "chosen": "first completed service", "decided_by": "author",
       "headline": "studio_share_2025", "alternatives": [{"value": "any studio order", "result": "studio_share_2025_any"}]}
    ]
  },
  "sources": {
    "q1":  {"type": "query", "sql": "query.sql", "result": "results.csv",
            "as_of": "2026-09-23T17:00:00-07:00", "grain": "customer account"},
    "acs": {"type": "web", "url": "https://example.gov/acs/...", "retrieved": "2026-09-24",
            "effective": "2025-12-11", "entity": "Riverton city (ACS 2020-24, B16001)"},
    "memo": {"type": "doc", "ref": "the CFO's email, 2026-09-22"}
  },
  "claims": [
    {"id": "online_ever", "value": 1281949, "source": "q1",
     "locate": {"where": {"Year": "Total"}, "column": "New Online customers"},
     "anchors": ["Online ever: 1.28M"]},
    {"id": "both_ever", "value": 36419, "expr": "online_ever + studio_ever - unique_ever",
     "anchors": ["36K did both"]},
    {"id": "riverton_bilingual", "value": 64.2, "unit": "%", "source": "acs",
     "quote": "Bilingual 41,380 of 64,452 (64.2%)", "anchors": ["64.2% bilingual"]},
    {"id": "online_2013", "value": 412, "source": "q1",
     "locate": {"where": {"Year": "2013"}, "column": "New Online customers"},
     "omit": "in the attached CSV only"}
  ],
  "relations": ["online_ever + studio_ever - both_ever == unique_ever"],
  "exempt": ["100 Main St", "(555) 555-0100"]
}
```

## Ask

What the deliverable has to answer, written before any query. The verifier checks the
deliverable against it, and checks it against the request itself.

- **`deliverable_id`**: the name every verifier round of this deliverable is logged under, in every
  folder: 3 to 80 letters, digits, `_`, `.` or `-`. `verify`, `round`, `receipt` and `terminal` need
  it; `check` only validates its shape. The log also matches a deliverable by its `request` and
  `from`, so a new ID for the same request is refused. A revision the requester asks for after a send
  has a new request, and so a new deliverable.
- **`request`**: the ask in the requester's own words.
- **`from`**: where the request came from (message, thread, call transcript), so the
  verifier can read it.
- **`measure`**: exactly what is counted or summed and on what basis (retail sales or
  shipments to the retailer, product sales or product plus shipping), for which
  population, grain and period.
- **`premise`**: what the requester believes or will decide, in their words ("conversion
  is down", "this goes to investors"), or "none stated". A headline that contradicts it
  needs a bridge before it.
- **`reference`**: the number the requester already reads for this measure (a dashboard
  tile, a wiki metric, last quarter's deck): `what` it is, `where` it lives, and `claim`,
  the ledger claim that holds its value, which the deliverable must show. Or `{"none":
  "searched: <where>"}`.
- **`choices`**: every decision that could change the headline: period, population,
  exclusions, basis, which date field, comparison set, or author-defined acceptance
  gates, thresholds, and screening rules. `[]` only if the request fixes all
  of them. Each has a `name`, what was `chosen`, and `decided_by`:
  - `requester`: `where` quotes the message that settles it.
  - `reference`: `where` names the reference's convention it follows (the dashboard reads
    YTD, so the answer does too).
  - `author`: you picked it. `headline` is the claim the conclusion rests on, and
    `alternatives` lists the other reasonable picks, each with `result`: a claim of its
    own holding the headline rerun under it, read from a result file like any other
    number. If no
    alternative exists, give `no_alternative` with the reason instead. `rel_tolerance` (optional,
    above 0 and at most 10) sets how far an alternative may move the headline's size before both
    readings must be shown; without it the threshold is a quarter (`0.25`), and any other value
    prints a NOTE for the verifier. The shift is the larger size over the smaller, minus one, so a
    halving and a doubling are both `1`, and a collapse toward zero is never within tolerance.

The check fails a ledger without `request`, `from`, `measure`, `premise`, `reference` or
a `choices` list, and refuses the old `assumptions` field by name. It fails a reference
claim that isn't a shown number, an alternative result that isn't read from a result
file (directly, or through an `expr` whose every root is) or reads no cell the headline
doesn't, and an alternative that is only `omit`ted while it
flips the headline's sign (+ to - or to zero) or shifts its size by the choice's `rel_tolerance` or more
(a quarter by default; a zero headline has no relative size, so any move off zero reads as a sign
change): the answer depends on that choice, so the deliverable shows both readings. A `%` and a
`ratio` are compared in the same terms (a ratio times 100); a headline and an alternative where only
one is a percentage fail, since their sizes can't be compared.
`changed` reports an edited ask, with each field that moved before and after, and the verifier starts over from the question.

## Sources

| type | required | notes |
|---|---|---|
| `query` | `sql`, `result`, `as_of`, `grain` | `as_of` is the exact cutoff, an ISO datetime with timezone. A value that doesn't parse fails; a date alone, or a time without an offset, fails once a shown claim rests on the source and warns otherwise. `grain` is what one row counts. Optional: `code`, `diagnostics`. |
| `file` | `path` | Give an `as_of` too. Optional: `code`, `diagnostics`. |
| `web` | `url`, `retrieved`, `entity` | `entity` is the exact business, place or body. `effective` is the date of the evidence itself; without it, the check warns that the source is undated. |
| `doc` | `ref` | Who said it, where and when. |

Optional fields on `query` and `file` sources (all backwards-compatible):

- **`code`**: a relative file path (string) or non-empty list of relative file paths to
  the script, model, notebook, dbt model, or LookML file(s) that produced the result.
  Each declared path must exist on disk, is hashed by SHA-256 (`NOTE evidence` in
  `check`), and is bound to its ledger-declared path (relative to the ledger's folder,
  without dereferencing symlinks) by an `evidence` entry in the verifier's verdict block,
  so in-place edits or symlink swaps after review fail `receipt` and surface in `changed`.
- **`diagnostics`**: a relative file path to run-health telemetry, training-matrix sanity
  checks, or reconciliation output. Must exist on disk when declared and is SHA-256 bound
  in `receipt` and `changed` the same way as `code`.

A source date (`as_of`, `retrieved`, `effective`) more than a day after `--today` fails.

## Claims

What needs a claim: [What needs a ledger entry](verifier-brief.md#what-needs-a-ledger-entry).

- **`id`**: letters, digits and `_` only, so relations can use it.
- **`value`**: a number, a numeric string (for exact decimals: `"90071992547409.93"`), or
  text for a non-numeric fact. A text value that is an ISO date or datetime also checks
  that the numbers in its anchors come from that date.
- **`source` or `expr`**: exactly one. `expr` derives the value from other claims
  (`+ - * /`, parentheses, numbers) and must equal `value`.
- **`locate`** (required for a number from a `query` or `file` source, refused for any
  other source): where to read it. A text value is compared with the cell as text. A
  cell written as a percentage needs `"unit": "%"`.
  - For a CSV, `{"where": {"<col>": "<value>"}, "column": "<col>"}`. Exactly one row
    must match.
  - For JSON, `{"json": "[0].field"}`.
- **`quote`** (required for `web`): the source's own words. For a number, the quote must
  show it exactly. If the quote gives only a bound ("50+ mojitos & drinks"), the claim
  may only repeat that bound ("50+", not "50" or "more than 50", nor a rounded "at most
  1K" for "at most 1,499"), its value must be the bound's number exactly, and no `expr`
  or relation may use it. When the quote's wording is one the check won't read ("50
  accounts or more"), declare the bound yourself: `"bound": ">="`. The verifier checks that
  the quote actually supports the claim.
- **`unit`**: set it to `%` or `ratio` for percentages. A `%` display only matches a
  `%` or `ratio` claim, and a ratio is multiplied by 100.
- **`bound`**: `>=`, `>`, `<=` or `<`, for a source that states only a bound in wording
  the check won't read. The quote must still show the number, and `bound` can't be set
  when the quote's own wording already reads (exactly, or as a different bound).
- **`magnitude`**: `true` lets an unsigned display show a negative value ("fell 6.6%" for
  -6.6). Without it, signs must match, and "+7" never shows -7.
- **`labels`**: numbers that name something in the anchor rather than state a value
  ("#42 on the **50** Best list"). Each must appear as a number in this claim's `quote`.
  Numbers in a claim's `locate.where` values are labels automatically once the file
  confirms the row: the row key "2014" in "2014 17K".
- **`anchors` or `omit`**: exactly one.
  - `anchors` are text copied from the deliverable that shows this claim, with the words
    around the number ("36K did both", not "36K").
  - `omit` is the reason the claim isn't shown. "In the attached table only" is a normal
    reason for cells the prose doesn't repeat.

## What `check` enforces

- Every number in the deliverable is accounted for: it is the value of a claim whose
  anchor holds it, a label of that claim, or inside an `exempt` snippet.
  - This includes years, dates, `1e6`, currency codes (`USD1200`, `SEK1200`) and
    spelled-out numbers from "two" to "ninety-nine". A lone "one" is not checked, and a
    qualifier attached to it ("at least one") belongs to it. Hyphenated spelled fractions
    ("one-third") fail. Spaced ones aren't recognized: "three quarters" reads as 3 and
    "a quarter" as no number. Write every fraction in digits (75%, 1/3).
  - A digit run right after other letters is an identifier and is skipped (Q1, H2,
    B03001, Acme01), unless the letters are three capitals, which read as a currency
    code. The output lists every identifier it skipped.
  - Two identifier shapes are skipped without a declaration and listed in the note: a
    40- or 64-character hex hash and a canonical UUID (8-4-4-4-12 hex), each holding a
    letter and a digit and not followed by `.`, `-` or `+` and digits. A failure on a
    number inside a hex-like run of 7 or more characters, such as a short commit hash,
    says the run looks like an identifier: declare it. Digits joined by a lone `x` are
    plain numbers (`10x20mm` is 10 and 20, never 20 million); `0x10` reads as before.
  - Commit hashes, session ids and other identifiers with digits in them are read as
    numbers unless you declare them. Add `"identifiers": ["9f4b80e", "sess-4170001-xk"]`
    to the ledger. Each is an exact string of at least 7 characters from letters, digits
    and `_ . : -`, starting and ending with a letter or digit, with at least one letter,
    not itself a number, and not declared twice. Only whole occurrences
    are masked (not `9f4b80e1` or `é...` words, and not one followed by a hyphen).
    `check` and `receipt` print the declared list first: the verifier reviews it like
    an exemption, since a declaration such as `FY2024-revenue-12M` hides its figure.
  - A number that can't be represented, or whose exact size after its scale is 1e100 or
    more or under 1e-100, fails as unreadable and matches nothing, whatever is exempt.
    Known limit: a number written with more than 1,000 digits after the point (e.g.
    `1.000…0`) is refused as unreadable even when its value is ordinary.
  - Displays it can't read exactly fail with "rephrase": spelled-out numbers with
    hundred, thousand or dozen, negated qualifiers ("not over 50"), a spaced minus
    after a word ("Revenue - 7%", which may be a dash).
  - Numbers in parentheses read as written: "4.6 (1,947)", "survey (2024)", "($50)" is
    50. A negative value in the ledger needs a signed display ("-$50") or
    `"magnitude": true`. The check can't tell that "($50)" means a loss when the ledger
    also says 50; write negatives with their sign.
  - Each number reads the one qualifier attached to it (right before or right after).
    Bound wording attached to no number ("up to a total of 50", "50 accounts or more")
    makes every number in its sentence fail. Approximation words and "over", "under",
    "above" and "below" count only when attached, so "surveyed 50 customers about
    onboarding" and "over the last 12 months" read fine. A bullet or a blank line ends
    a sentence.
  - Line-start list markers and URLs are also skipped.
  - A number inside an anchor that nothing accounts for fails. A range ("12-15 days")
    is two claims sharing one anchor.
  - One number has one role: a value or date owned by exactly one claim, a label any
    number of claims can share, or part of an `exempt` snippet. An anchor holds exactly
    one number that shows its claim's value, and no two claims can show through the same
    number: "Revenue was 5; headcount was 5" is two claims, each anchored to its own 5.
  - An `exempt` snippet is a name, address, phone number or identifier, never a
    quantity. It fails when it is one bare number or holds a date or time, a
    percentage, a currency amount, a scaled, signed, bounded or decimal number, a bare
    year, or a count ("someone with 2 accounts": rephrase, or give the number a claim).
    It allows a phone number; an identifier (`repo#123`, `DATA-2099`, `v0.4.2`, a commit
    hash, `file.ts:40-52`, a whole number of four or more digits with no separator that
    isn't a year, a value assigned in code, a run of bare numbers such as axis labels); a
    number after a capitalized word mid-sentence or at the snippet's end ("an Atlas 5.2
    run", "Suite 200"); a number after a document-structure word such as step, row, slide
    or dashboard ("step 2"); and a number before a capitalized word or a list marker and
    one ("100 Main St", "01 · Scope").
- Each anchor is in the deliverable, and every appearance shows the claim's value. For
  a date claim, each date shown is checked field by field: "9/23" must be September 23,
  and "5pm" must be the claim's hour.
  - The shown number must equal the value rounded to the precision displayed: `1.23M`
    matches 1,234,567.
  - A comparator must be true: "more than 70%" fails for 64.2, "<1K" passes for 412, and
    "50+" passes for 50. The qualifiers read are: more than, over, above, exceeding, at
    least, a minimum of, less than, fewer than, under, below, at most, up to, a maximum
    of, no more than, no less than, nearly, almost; and after the number, "+", "or more",
    "and up", "plus", "or less", "or fewer".
  - "About", "around" and "~" don't loosen the match. "Nearly" and "almost" mean below
    the number and within its rounding: "nearly 50" fails for 50 and for 49.4.
- Each claim is shown or omitted on purpose.
- Every declared `"code"` or `"diagnostics"` path on a `query` or `file` source exists on
  disk (and its SHA-256 digest is printed as `NOTE evidence`). Any `query` or `file` CSV
  source is streamed up to `100,001` rows; if its data-row count equals a classic API/BI
  row cap (`500`, `1,000`, `5,000`, `10,000`, `50,000`, `100,000`), or if the CSV cannot
  be decoded or parsed, `check` always emits `WARN truncation` for the verifier to
  confirm via pagination metadata or an independent total count.
- Every absence, universal or causal sentence ("no", "never", "all", "every", "because",
  "drove", "led to" and the like) that no claim's anchor covers is listed as `WARN
  strength`. It judges nothing: bind it to a claim, rewrite it to what the evidence
  shows, or leave it only when it states no fact (an instruction, a recommendation, a
  name).
- Every relation holds (`==`, `<=`, `>=`, `<`, `>`, with an optional `"tolerance"`).
- Every `expr` claim derives from other claims, with no circles, down to sourced claims.
- Arithmetic is exact decimal: 1,000,000,001 is not 1,000,000,000.

## Commands

```
check     LEDGER DELIVERABLE...          # all files share one ledger
scaffold  RESULT.csv --source q1 --key Year [--columns A,B] [--prefix new_]
reproduce DELIVERED.csv RERUN.csv --key Year [--rel-tol 0.001] [--abs-tol 0]
changed   OLD NEW [--old-ledger A --new-ledger B [--old-report R]]  # link destinations and evidence digests count
hash      FILE...
labels    claims.json DELIVERABLE...         # each shown number beside what its source calls it
verify    claims.json DELIVERABLE... --notes N --author-family F [--runner codex|subagent] [--cut] [--fresh]
verify    claims.json DELIVERABLE... --collect   # publish the open subagent round's report
verdict   verify-r2.md [--ledger claims.json]    # the verifier checks its own verdict block
receipt   verify-r2.md claims.json DELIVERABLE...
round     claims.json [--unreachable verify-rN.md]   # the deliverable's budget; mark a start never run
terminal  core.json --verified-ledger claims.json --pair verified.md core.md   # after END
```

`verify`, `verdict`, `receipt`, `round` and `terminal` take `--state-dir` (default
`$ANALYTICS_VERIFY_STATE_DIR`, else `$XDG_STATE_HOME/analytics-verify`, else
`~/.local/state/analytics-verify`): the folder of deliverable logs. Tests point it at a temporary
folder.

Exit status: 0 pass, 1 findings, 2 input the script can't check; `verify` adds 3 no report, 4 timeout,
5 subagent started (collect when it ends), and above 128 a signal stopped it.

- `check` reads Markdown, text and HTML. It reads PDF only when `pdftotext` is
  installed; otherwise check the HTML or Markdown the PDF is rendered from.
- `reproduce` compares on declared keys and reports duplicate keys, missing rows,
  null-versus-zero, unit changes (`50%` vs `50`), and each cell that moved within
  tolerance (as drift, not a match). It refuses a table with duplicate column names or
  ragged rows.
- `changed` validates a prior report's verdict block against both the old deliverable and old
  ledger, compares its evidence digests, and fails closed when the baseline is missing or
  ambiguous. With both ledgers it also lists, as advice, each `+` line that shares no four
  words in a row with the `says` of an open Blocking item in the prior report (nor does the
  removed line it most resembles): "No prior finding matched". Paraphrased fixes land there
  too, and the verifier checks every `+` line regardless. When it can't be computed it says
  "advisory not computed" and why, and `changed` still exits 0 with everything else.
- `labels` prints each number the deliverable shows, with the heading (or table header)
  above it, beside what its source calls it: the column and row, the quote, the doc or
  the formula. Every appearance is listed, in the deliverable's order. It judges
  nothing; the verifier reads it to catch the right number under the wrong label. It
  names a heading only when it can be sure: a `#` or Setext heading, an all-bold line or
  an HTML `h1`-`h6` directly above the number's paragraph; a list item's parent or
  lead-in; a pipe table's header row. Otherwise the entry shows only its line (never an
  older heading): read the header in the deliverable.

## The deliverable log and its budget

Every verifier round is logged in one file per deliverable in the state folder, named by
`ask.deliverable_id`, wherever the working folder is. The first start fixes the budget from
`verifier.json`: `max_rounds` (default 4, the last of them the cut round), the wall clock
`deliverable_deadline_minutes` (default 45, counted from the first start) and `min_effort` (default
high). A later edit to `verifier.json` applies to new deliverables only.

- Every start counts, a timeout included, except one marked `round --unreachable <report>` before any
  report for it exists and before its run's deadline; the fourth unreachable start in a row ends the
  deliverable. The wall clock runs through unreachable retries. A timeout (`verify` or `--collect`
  exit 4) is written to the log, and a start that timed out can't be marked unreachable.
- A round is the cut round when it is the last by count, when `--cut` asks, when it retries an
  unreachable cut, or when the clock left is shorter than one run's deadline.
- Each run's deadline is `deadline_minutes` (default 18; `verify --deadline-minutes` overrides it) or
  the time left on the deliverable's clock, whichever is sooner.
- END comes when the cut round has run, the rounds are spent, the clock has passed, or the verifier was
  unreachable too often. After END, `verify` starts nothing and `round` prints END; `terminal` is the
  only way forward.
- A new folder, a new `deliverable_id` for the same request, or a report written outside `verify` can't
  reset any of this: `receipt` reads the log too. Nor can taking an ID another deliverable's log
  holds: a ledger whose request differs from the one its ID's log opened with is refused when another
  log holds that request. A log line that doesn't hold its shape (a start after the cut round ran
  included) stops every command (exit 2); leave the file as the script wrote it.

## Verifier runs

`verify` is the only way to run a verifier, a subagent included. It starts the round in the log, names
the report (`verify-r<N>.md`, numbered above every report in the folder and every one the log names, so
it never overwrites a report), and hands the verifier the brief, your `--notes` after it, and a "This
verification" block naming the round, the deliverable, the verifier's family and the Blocking IDs
earlier rounds used.

- **Codex (default).** Model, effort, service tier, sandbox, family and deadline come from
  `verifier.json`. The verifier works in the deliverable's folder (`-C`) with `sandbox`
  (`workspace-write`), or `container_sandbox` (`danger-full-access`) inside a NanoClaw agent container
  (`NANOCLAW_ASSISTANT_NAME` set and `/.dockerenv` present), where the container is the boundary and
  the verifier needs the author's data access. `verify` returns when the verifier's turn ends (even if
  its process lingers), stops everything it started, and records the actual `model:` and
  `reasoning effort:` from the last run header printed before the verifier's first shell call; one
  missing or unrecognized is recorded as `unknown` (an unknown effort is a `LOW-EFFORT CHECK`). Cleanup stops the verifier's process group and every descendant it saw while
  polling, signalled through a pidfd so a reused pid is never hit (without pidfd support they are
  named, not signalled); a tool that detaches and is orphaned between two polls can escape it. A
  `verify` killed outright (SIGKILL) cannot stop its verifier; its report stays at
  `verify-r<N>.draft.md` (`.resumed.draft.md` for a resumed session), which no receipt accepts and
  which can't be marked unreachable, and that start still counts.
- **Sessions.** A re-check continues the last round's codex session when that round ran in this folder,
  its report is still the bytes `verify` published and reads as a verdict, and its `verify-r<N>.session`
  record was written for it; otherwise it runs fresh and says why. The cut round, `--fresh`, and the
  round after a resumed CLEAR always run fresh: a resumed round can't clear (it exits 1 and the next
  `verify` confirms fresh). Source files edited in place since the last report are named to the resumed
  verifier.
- **Subagent.** `--runner subagent --verifier-family F --verifier-model M --verifier-effort E` writes the
  full prompt to `verify-r<N>.prompt.md` and exits 5. Start one fresh-context subagent on that model at
  that effort, set explicitly, with exactly that text; it writes `verify-r<N>.draft.md`. Then
  `verify ... --collect` publishes the draft, inside the run's deadline, and prints the receipt. The
  stamp takes the model from the subagent's own verdict and the lower of the effort you asked for and
  the effort it reports.
- **Never** start a verifier in the background or poll it with `sleep`, `pgrep` or a loop: a `pgrep -f`
  pattern matches the polling shell's own command line. Run `verify` in the foreground with a shell
  timeout above the run's deadline; if your shell backgrounds it anyway, wait for its completion notice.

## Receipt

`receipt` reads only the report's verdict block, and the deliverable log. It fails when:

- the block is missing, duplicated, not valid JSON, repeats a key, or breaks the schema in the brief's
  Report section (required keys, exact types, no unknown keys, enums, non-empty strings, IDs, digit-free
  Notes and caveats, `verdict` CLEAR exactly when `blocking` is empty, the Frame gates for CLEAR,
  `decision_fit` "no" exactly when a Blocking item says so);
- the report wasn't started by `verify` for this deliverable, wasn't published by it with these exact
  bytes, started past the round budget or the wall clock, or names another round or deliverable;
- the verdict claims another verifier family than `verify` ran, or (for codex) another effort than the
  run header shows;
- a round-two-or-later Blocking item breaks the freeze: `carried` with an ID the last finished round
  didn't raise, or a new item reusing an earlier ID; an earlier round's report that is gone or no
  longer the bytes `verify` published fails it too, since the freeze can't be checked;
- any deliverable, the ledger, or a declared `"code"` or `"diagnostics"` file isn't the bytes in the
  block (evidence is bound by its ledger-declared path, relative to the ledger's folder, without
  dereferencing symlinks);
- the verdict isn't CLEAR, the round came from a resumed session, or it is a same-family CLEAR after
  the latest finished cross-family round left the Frame open or was a resumed CLEAR.

It prints a `STAMP:` line (the verifier's model, family, effort and runner, the round of the budget,
and `SAME-FAMILY CHECK` or `LOW-EFFORT CHECK` when they apply: copy those into your stamp), then the
Notes for the requester. It shows the block was filled in and bound to these bytes, not that it is
right: a receipt shows what a verifier wrote, not who wrote it.

## Terminal

`terminal` ships a verified core after END, from the last round `verify` published (never an older one).
You keep the files that round verified (`--verified-ledger` and each `--pair`'s first file) and edit
copies into the core. It refuses (`NOT_SENT`) unless:

- the last report reads, passes the schema and its round checks, and says `core_stands: "yes"`;
- that round ran fresh (a resumed round can't clear, so it can't stand for a verified core), and, if it
  was same-family, the latest finished cross-family round didn't leave the Frame open or clear resumed;
- the core ledger is the verified ledger with claims only removed, moved from `anchors` to `omit`, or
  left without an anchor that was cut (at least one stays, copied as verified), and every claim an open
  Blocking item names, and every claim whose `expr` derives from one, is left out. An anchor may go only
  when the core holds its text nowhere and every copy in the verified files sat on one line. One that ran
  over several lines is never dropped: cut the claim's other lines too and move it to `omit`. Unusual markup
  can hide a copy: a link title over two lines, a comment over several lines, an entity such as `&nbsp;`;
- each core file is its verified file with lines only removed, plus blank lines, one heading that says
  "Not verified" or "Unresolved", and each open Blocking item's `caveat` as a line of its own;
- every open Blocking item's caveat is there, none of their `says` text is, and `check` passes on the
  core.

`VERIFIED_CORE` prints the stamp, the unresolved IDs and the Notes. Before END it prints `NOT_READY`.
