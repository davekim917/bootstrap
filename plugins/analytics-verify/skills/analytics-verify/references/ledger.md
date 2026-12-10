# Claim ledger (`claims.json`)

The ledger connects each claim in the deliverable to where it came from. File paths are
relative to the ledger's folder.

```json
{
  "ask": {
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
    alternative exists, give `no_alternative` with the reason instead.

The check fails a ledger without `request`, `from`, `measure`, `premise`, `reference` or
a `choices` list, and refuses the old `assumptions` field by name. It fails a reference
claim that isn't a shown number, an alternative result that isn't read from a result
file (directly, or through an `expr` whose every root is) or reads no cell the headline
doesn't, and an alternative that
flips the headline's sign (+ to - or to zero) but is only `omit`ted: the answer depends on that choice, so the deliverable shows both readings.
`changed` reports an edited ask, and the verifier starts over from the question.

## Tier

`"tier"` is `"full"` (the default when absent) or `"light"`, by the test in the skill's
Which loop. `check` fails a light ledger with more than one `query` or `file` source, a
source declaring `code` or `diagnostics`, or a `web` source. The verifier checks the
decision risk and that it is a chat reply. `check` also warns when a greeting names
someone the ask doesn't. `round` records the tier round 1 started under, and a tier edited
later can lower the cap but never raise it.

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
  without dereferencing symlinks) by `evidence-sha256: <sha256>  <path>` in the
  verifier's report header so in-place edits or symlink swaps after review fail `receipt`
  and surface in `changed`.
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
changed   OLD NEW [--old-ledger A --new-ledger B [--old-report R] [--prompt P]]  # the re-check's scope and prompt
hash      FILE...
labels    claims.json DELIVERABLE...         # each shown number beside what its source calls it
receipt   verify-r2.md claims.json DELIVERABLE...
round     claims.json --family other|same    # before each verifier round; refuses one past the cap
          [--check] [--reset WORDS --from WHERE]
close     verify-r2.md old.json claims.json old.md new.md   # close a round on its own replacements
reformat  verify-r2.md claims.json VERIFIED FINAL   # receipt, then FINAL differs only in formatting
```

Exit status: 0 pass, 1 findings, 2 input the script can't check.

- `check` reads Markdown, text and HTML. It reads PDF only when `pdftotext` is
  installed; otherwise check the HTML or Markdown the PDF is rendered from.
- `reproduce` compares on declared keys and reports duplicate keys, missing rows,
  null-versus-zero, unit changes (`50%` vs `50`), and each cell that moved within
  tolerance (as drift, not a match). It refuses a table with duplicate column names or
  ragged rows.
- `receipt` reads only the header block at the very top of the report, and fails if
  those fields appear anywhere else. When any `query` or `file` source declares `code` or
  `diagnostics`, `receipt` also requires a matching `evidence-sha256: <sha256>  <path>`
  header line bound to each ledger-declared path (relative to the ledger's folder,
  without dereferencing symlinks) so in-place edits or symlink swaps after review fail
  verification. `changed` validates prior reports against both the old deliverable and
  old ledger and fails closed when the baseline is missing or ambiguous.
  `family:` is `other` or `same`. It fails a report
  that doesn't open with a `## Frame` section right after the header giving `Question:`,
  `Measure:`, `Choices:`, `Reference:` and `Answers it:` once each. A CLEAR report fails
  if it still lists items under Wrong, Stale or Unsupported, or if its Frame doesn't say
  `Choices: ok`, `Reference: reconciled`, `bridged` or `none`, and `Answers it: yes`. A
  same-family CLEAR also fails when the highest-numbered cross-family `verify-r<k>.md`
  beside it left its Frame open: one folder holds one deliverable's ledger and its
  verification rounds. It shows the Frame was filled in, not that it's
  right.
- `round` counts the rounds in the ledger's folder: the `verify-r<N>.md` reports
  (the highest `N`, or how many there are, whichever is larger) and the
  `verify-rounds.log` it appends to. It prints the next round's number, the report name
  and a status line to post, and records the round. Running it again before that round's
  report exists names the same round. Each start also writes `verify-inputs-r<N>.json`:
  the ledger's SHA-256 and every source file's (`sql`, `result`, `path`, `code`,
  `diagnostics`). `--check` records nothing (the verifier's use).
  Past the tier's cap (3 rounds for `"tier": "full"`, 2 for `"light"`) it refuses
  (exit 1) unless `more-rounds.json` beside the ledger grants that round:
  ```json
  {"grants": [{"rounds": [4], "words": "ok, run one more check", "from": "the thread reply, 2026-12-09 14:02"}]}
  ```
  Each grant lists the round numbers it allows (from the cap plus one to 99, none granted
  twice, none skipped), the
  person's own `words` and `from`, where and when they said them. A file that doesn't
  hold this shape stops every command that reads it (exit 2). `changed` with ledgers
  refuses to prepare an ungranted round past the cap. It lists a claim as carried (no
  re-query or re-derivation in the re-check) only when a `verify-r<N>.md` covers the old
  deliverable and ledger, that round's `verify-inputs-r<N>.json` recorded the old ledger,
  and none of the claim's source files changed since. Otherwise it carries nothing and
  says why. A source file edited in place reopens every claim on that source. `receipt` fails a report when its
  folder holds one, counting a report under any other name as one more round. It also
  fails a report when a later `verify-r<k>.md` on the same ledger and deliverable isn't
  CLEAR: the latest round decides. It prints every grant, for the stamp.
- `round` also takes `--family other|same` on every recorded round: whether the verifier
  about to run is another model family. It writes it to `verify-inputs-r<N>.json`, and
  `receipt` fails a report whose `family:` differs. `--reset "<words>" --from "<where>"`
  starts the count again after a requester's follow-up changed the request, measure,
  premise or reference (it refuses when none changed); earlier grants lapse.
  `.analytics-verify-rounds.json`, in the folder above, counts each request's rounds
  across sibling folders, so a new folder for the same request keeps counting.
- `changed` with ledgers scopes the re-check. It restarts the Frame only when the
  request, measure, premise or reference changed, and lists choices added or edited to
  check alone. A claim is carried only when a `verify-r<N>.md` covers the old
  deliverable and ledger, lists the claim under Confirmed (and under no open heading),
  that round's `verify-inputs-r<N>.json` recorded the old ledger, and none of the
  claim's source files, source fields or dependencies changed since. Unchanged claims
  the report didn't confirm are re-checked. It lists changed text and claims no finding
  of that report names. `--prompt P` writes the verifier's re-check prompt.
- `close` closes a round with no verifier run. Every Wrong, Stale and Unsupported row of
  the report has a quoted "Replace with" (or `cut`); the Frame is clear; the new file is
  the old one with exactly those replacements (compared after normalizing); the ledger
  differs only in claims whose anchors sit inside a replacement or a Ledger notes row;
  declared evidence is unchanged; and `check` passes. It writes `verify-r<N>-close.md`,
  CLEAR, which `receipt` accepts and which counts as no extra round.
- `reformat` is for formatting after the receipt. It runs every `receipt` check on the
  verified file, then every `check` rule on the reformatted one against the same ledger,
  with the same anchors, and compares each claim's displayed form (precision, qualifier,
  sign, currency symbol or code, row-key labels). Any changed word inside an anchor, or
  any number, fails. Slack link labels (`<url|99K>`) read as their label, here and in
  `check`. A file edited while it runs fails. PASS prints the SHA-256 of the bytes it
  checked.
- `labels` prints each number the deliverable shows, with the heading (or table header)
  above it, beside what its source calls it: the column and row, the quote, the doc or
  the formula. Every appearance is listed, in the deliverable's order. It judges
  nothing; the verifier reads it to catch the right number under the wrong label. It
  names a heading only when it can be sure: a `#` or Setext heading, an all-bold line or
  an HTML `h1`-`h6` directly above the number's paragraph; a list item's parent or
  lead-in; a pipe table's header row. Otherwise the entry shows only its line (never an
  older heading): read the header in the deliverable.
