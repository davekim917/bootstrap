# Transcript forensics

How to read raw session logs for Track 1 without loading them whole, leaking secrets or
overstating coverage. The logs are only ever read; everything written goes under
`$SCRATCH`, outside the repo.

Track 1 covers **Claude Code** and **Codex** logs, plus agent logs kept inside the project.
Antigravity (`agy`) and other harnesses have no recipe here: use logs the user provides or
the project keeps, and otherwise report Track 1 as unsupported for that harness. Never
report it as "no sessions found".

## The tools

| File | Job |
|---|---|
| [forensics.sh](forensics.sh) | Setup, discovery, the per-file extraction loop, coverage and the views below |
| [forensics.jq](forensics.jq) | Window, project scope and event selection, one record at a time |
| [redact.jq](redact.jq) | Redaction, pasted-block stripping and the withhold rule |

Use these files; never retype the filters or run ad hoc `jq`, `cat` or `grep` that prints log
content. A secret printed once is logged again in this session's own transcript.

## Setup: window, roots, scratch

Shell variables do not survive between agent tool calls, so setup writes them to
`$SCRATCH/lib.sh` and every later command sources that file. Sourcing it with a bound
missing, or running a command without it, fails instead of returning an empty result.

```bash
REFERENCES="/absolute/path/to/this/references/directory"
bash "$REFERENCES/forensics.sh" setup "$PWD"        # last 14 days; prints the lib.sh path
# or an explicit window: setup "$PWD" 2026-01-01T00:00:00Z 2026-01-15T00:00:00-05:00
```

- The window is half-open, `[SINCE, UNTIL)`, everywhere. Timestamps, with fractional seconds
  and any offset, are compared as epoch milliseconds. A record with no usable timestamp is
  counted, not guessed.
- Repo roots start as this clone's worktrees. `forensics add-root` adds one by hand.

## Extract

One harness at a time. The commands after the first line are the same for `codex`.

```bash
. "/path/printed/by/setup/lib.sh"
forensics discover claude      # writes $SCRATCH/claude-files; honours MAX_FILES and MAX_BYTES
forensics extract claude       # loops over $SCRATCH/claude-files into $SCRATCH/claude-events
```

**Run a large pass in the background.** Extraction takes roughly 30 seconds per 30 MB of log, so
a pass near the 200 MB cap outlives most tool timeouts, and a killed pass leaves no events
file. Above about 30 MB, start `extract` as a background task (or with `nohup`, output to
`$SCRATCH`), wait for its coverage report, and only then read the events.

**Discover** matches logs to the project by the `cwd` recorded inside them (directory slugs
are lossy), adds other clones whose `origin` is the same remote, then caps newest first.
It lists what it left out: files over the cap by date, size and name, files with no `cwd`,
unreadable files, and every other working directory with its file count. Read that last
list: a deleted Claude Code worktree of this project shows up there because its remote can
no longer be checked. Run `forensics add-root "/that/path"` and discover again.

**Extract** scopes each record, not each file: a turn taken after the session moved to
another directory is excluded and counted. It drops text the harness wrote (command
output, reminders, task notifications, compaction summaries, messages from other agents)
and skips Codex sub-agent rollouts, whose "user" turns were written by another agent.
Malformed lines are counted; a file whose extraction fails is named.

`forensics coverage claude` reprints the coverage report. Copy its numbers into the audit.

## Read the events

Start with counts, then classes, then only the excerpts you may cite.

```bash
. "/path/printed/by/setup/lib.sh"
forensics summary                      # counts by harness, kind, class and source; no text
forensics show user "correction?"      # likely corrections and interruptions first
forensics show user interrupt
forensics show tool_error denied       # denied, timeout or error
forensics retries                      # 3+ near-identical calls in a row with a failure among them
forensics repeats 30                   # the same call in two or more sessions
forensics history claude               # typed prompts, including sessions whose log is gone
```

- `correction?` is a phrase match. It finds candidates and misses polite ones: read the
  excerpt before counting it, and skim `show user other` when the count looks low.
- `src` says how sure the attribution is. Claude Code: `typed` and `queued` are a person,
  `sdk` is a script. Codex: `event` is a logged user message; `item` is a user-role message
  that may include injected context, so call it less certain in the report.
- Calls are compared by command or target with numbers, quoted text and secrets normalized.
  Other arguments appear by key name only.
- `retries` counts a failure against the call whose ID it carries. Failures that match no
  extracted call are counted on stderr, not guessed.
- `history codex` keeps only prompts typed while the session was in this project.
- Codex failures come from a non-zero exit code or a failure status in the output header,
  not from the words "exit code" inside a log.

## Redaction

Excerpts are redacted before they are written or printed. Pasted blocks, code fences,
heredocs and `NAME=value` lines are dropped first. An excerpt is **withheld**, with its
class, length and location kept, when the text is one large inline block or when something
that looks like a credential survives redaction. Do not open the raw log to recover one:
cite the location and paraphrase from the surrounding events, or ask the user.

Pattern redaction is a floor, not a guarantee. Reread every excerpt before it goes in the
report, and treat a missed secret as a finding: tell the user where it is so they can
rotate it, without repeating it. Full commit SHAs are redacted too, because they look like
hex keys.

## When a log shape changes

Log formats change between CLI versions. If a harness reports files but few or no events,
compare the record shapes with what `forensics.jq` selects. These print only keys and type
names:

```bash
. "/path/printed/by/setup/lib.sh"
LOG=$(head -1 "$SCRATCH/codex-files")
jq -R -r 'fromjson? | objects | [.type, .payload.type?, .payload.item.type?] | map(strings) | join("/")' "$LOG" | sort | uniq -c | sort -rn
jq -R -c 'fromjson? | objects | keys' "$LOG" | sort | uniq -c | sort -rn | head
```

A new shape is a coverage gap. Name it in the report.

## Where the logs are

- **Claude Code:** `~/.claude/projects/<cwd-slug>/<session-id>.jsonl`, sub-agents in
  `<session-id>/subagents/`, prompt history in `~/.claude/history.jsonl`.
  `CLAUDE_CONFIG_DIR` overrides `~/.claude`.
- **Codex:** `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` (and zstd-compressed `rollout-*.jsonl.zst`, expanded into `$SCRATCH`), `~/.codex/archived_sessions/`,
  prompt history in `~/.codex/history.jsonl`. `CODEX_HOME` overrides `~/.codex`.
- **Project-local:** `.agent/`, `logs/`, a repo-level `.claude/`, CI artifacts from agent
  runs. List files and sizes, then read each through the extractor, never with `cat` or `tail`:

```bash
. "/path/printed/by/setup/lib.sh"
forensics local logs/agent.log            # newest 1 MB; LOCAL_BYTES changes the cap
forensics local logs/agent.log +00:00     # the offset of times written without one
```

  It skips a file last written before the window, keeps only entries whose own time is inside
  it, redacts them, and counts the rest. A log with no line times is placed only by its last
  write; it says so, and so must the report.

## Classifying what you extract

| Signal | What counts | Not a signal |
|---|---|---|
| Correction | The user redirects, rejects, reverts or restates an instruction already given | A new requirement the agent could not have known |
| Retry loop | The same tool call, or a near-identical command, three or more times in a row with failures between | Polling a long job on purpose |
| Stall | A long gap or many turns with no file, test or state change | Waiting on a human gate |
| Wasted turns | Work later reverted, or rebuilt because a fact was not checked first | Exploration that changed the plan |
| Repeated manual step | The same sequence typed or run in several sessions | A one-off setup |

Cluster by cause: "ran tests from the wrong directory" and "forgot the workspace flag" may
be one class ("test command is not discoverable"). Count occurrences and distinct
sessions separately; one bad session repeating itself is weaker evidence than the same
mistake across a week.

## Citing

- `claude:<session-id> <ISO timestamp>` or `codex:<session-id> <ISO timestamp>`, as printed
  by `show`, plus an excerpt of 160 characters or fewer.
- Paraphrase the user's words only when the exact wording does not matter, and say so.

## Coverage line (always report)

```text
Window [2026-01-01T00:00:00Z, 2026-01-15T00:00:00Z) · Claude Code: 41 found, 12 matched, 10 scanned, 2 over cap (named), 3 malformed lines · Codex: 12 found, 5 matched, 5 scanned (2 sub-agent rollouts skipped) · history: scanned · project-local: none · agy: not supported
```

The figures above are a format example, not a target.
