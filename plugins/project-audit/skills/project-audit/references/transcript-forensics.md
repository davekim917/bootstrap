# Transcript forensics

How to read raw session logs for Track 1 without loading them whole, leaking secrets, or
overstating coverage. Every recipe here is read-only.

## Shapes change — sample first

Log formats change between CLI versions. Before trusting any recipe, list the record
shapes in one recent file and adjust field names to what you see. These two commands
print only keys and type names, never content:

```bash
jq -c 'keys' "$f" | sort | uniq -c | sort -rn | head
jq -r '.type' "$f" | sort | uniq -c
```

## Setup: window, roots, redaction, caps

Secrets in a transcript must never reach your own tool output, because that output is
itself logged. Redact inside `jq`, before printing, and print excerpts only.

```bash
SINCE=$(date -u -d '14 days ago' +%FT%TZ 2>/dev/null || date -u -v-14d +%FT%TZ)  # GNU || BSD
UNTIL=$(date -u +%FT%TZ)
ROOTS=$(git worktree list --porcelain | sed -n 's/^worktree //p' | jq -R . | jq -sc .)
SCRATCH=$(mktemp -d)   # outside the repo

cat > "$SCRATCH/redact.jq" <<'JQ'
def redact:
  gsub("-----BEGIN [A-Z ]*PRIVATE KEY-----[\\s\\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)"; "[REDACTED:private-key]")
  | gsub("(?<h>(proxy-authorization|authorization|set-cookie|cookie))(?<q>[\"']?)\\s*:\\s*[^\\r\\n]+"; "\(.h)\(.q): [REDACTED:auth-header]"; "i")
  | gsub("bearer\\s+[A-Za-z0-9._~+/=-]{8,}"; "Bearer [REDACTED:token]"; "i")
  | gsub("eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}"; "[REDACTED:jwt]")
  | gsub("(AKIA|ASIA)[0-9A-Z]{16}"; "[REDACTED:aws-key]")
  | gsub("AIza[0-9A-Za-z_-]{35}"; "[REDACTED:google-api-key]")
  | gsub("\\b(sk|pk|rk)[-_][A-Za-z0-9_-]{16,}"; "[REDACTED:api-key]")
  | gsub("\\b(ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}"; "[REDACTED:github-token]")
  | gsub("\\bxox[abposr]-[A-Za-z0-9-]{10,}"; "[REDACTED:chat-token]")
  | gsub("://[^\\s:/@]+:[^\\s@]+@"; "://[REDACTED:url-credentials]@")
  | gsub("(?<k>[A-Za-z0-9_-]*(password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)[A-Za-z0-9_-]*)(?<kq>[\"']?)(?<sep>\\s*[:=]\\s*)(?<vq>[\"']?)(?!\\[REDACTED:)[^\\s\"',;]+"; "\(.k)\(.kq)\(.sep)\(.vq)[REDACTED:secret]"; "i")
  | gsub("[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}"; "[REDACTED:email]");
def excerpt($n): tostring | redact | .[0:$n];
# Message content may be a string, an array of parts, null or missing.
def content_text: if type=="string" then . elif type=="array" then ([.[]? | select(type=="object" and (.type=="text" or .type=="input_text")) | .text? // ""] | join(" ")) else "" end;
JQ

# Newest first with sizes. GNU find; on BSD: find ... -exec stat -f '%m %z %N' {} + | sort -rn
inwindow() { [ -d "$1" ] || return 0; find "$1" -name "$2" -type f -newermt "$SINCE" -printf '%T@ %s %p\n' | sort -rn; }
# Keep at most 150 files and 200 MB; report what the cap cut.
cap() { awk -v n=150 -v max=209715200 '{ if (c < n && b + $2 <= max) { c++; b += $2; sub(/^[^ ]+ [^ ]+ /, ""); print } else cut++ }
  END { print "capped out: " cut+0 " files" > "/dev/stderr" }'; }
# Lines that are not valid JSON, per file: count them as skipped, never guess their content.
badlines() { jq -R -n '[inputs | (fromjson? | 0) // 1] | add // 0' "$1"; }
```

Pattern redaction is a floor, not a guarantee. Prefer counts and classifications to
text, read longer excerpts only for the records you will cite, and never print pasted
blocks (`pastedContents`, large inline pastes) at all.

## Claude Code

- **Sessions:** `~/.claude/projects/<cwd-slug>/<session-id>.jsonl`, one JSON record per
  line. Sub-agent sessions sit in `<session-id>/subagents/`. Records carry `type`
  (`user`, `assistant` and bookkeeping types), `sessionId`, `timestamp` (ISO), `cwd`,
  `isSidechain`, `message`, and flags such as `isMeta` and `isCompactSummary` on
  records the harness wrote rather than the user typed.
- **Prompt history:** `~/.claude/history.jsonl` — one typed prompt per line with
  `display`, `project`, `sessionId` and `timestamp` (epoch milliseconds). The fastest
  way to find correction phrases across many sessions.
- **The slug is lossy** (separators and dots both become `-`). Match on the parsed `cwd`.

```bash
# Filter to this repo and its worktrees FIRST, then cap.
inwindow ~/.claude/projects '*.jsonl' | while read -r t s f; do
  jq -R -n -e --argjson roots "$ROOTS" 'first(inputs | fromjson? | .cwd? // empty) as $c
    | any($roots[]; . as $r | $c == $r or ($c | startswith($r + "/")))' "$f" >/dev/null 2>&1 \
    && echo "$t $s $f"
done | cap > "$SCRATCH/claude-files"

# Typed user turns inside the window, harness-written records excluded.
jq -R -c -L "$SCRATCH" --arg since "$SINCE" --arg until "$UNTIL" 'include "redact";
  fromjson? | objects | select(.type=="user" and (.isSidechain|not) and (.isMeta|not)
    and (.isCompactSummary|not) and .timestamp >= $since and .timestamp <= $until)
  | (.message.content? // null | content_text) as $t
  | select($t != "" and ($t | test("^<(command|system|local-command)") | not))
  | {s:.sessionId, ts:.timestamp, text:($t | excerpt(300))}' "$f"

# Tool errors inside the window.
jq -R -c -L "$SCRATCH" --arg since "$SINCE" --arg until "$UNTIL" 'include "redact";
  fromjson? | objects | select(.type=="user" and .timestamp >= $since and .timestamp <= $until)
  | .timestamp as $ts | .sessionId as $s
  | .message.content? | arrays | .[] | select(type=="object" and .type=="tool_result" and .is_error==true)
  | {s:$s, ts:$ts, err:(.content | content_text | excerpt(200))}' "$f"

# Shell commands the agent ran inside the window, redacted, for retry-loop and repeated-step detection.
jq -R -r -L "$SCRATCH" --arg since "$SINCE" --arg until "$UNTIL" 'include "redact";
  fromjson? | objects | select(.type=="assistant" and .timestamp >= $since and .timestamp <= $until)
  | .message.content? | arrays | .[] | select(type=="object" and .type=="tool_use" and .name=="Bash")
  | .input.command? | strings | excerpt(200)' "$f" \
  | sort | uniq -c | sort -rn | head -20

# Prompt history for this repo and its worktrees (same subdirectory match) in the window.
to_ms() { echo $(( $(date -u -d "$1" +%s 2>/dev/null || date -u -j -f %FT%TZ "$1" +%s) * 1000 )); }
[ -f ~/.claude/history.jsonl ] && jq -R -c -L "$SCRATCH" --argjson roots "$ROOTS" \
  --argjson since "$(to_ms "$SINCE")" --argjson until "$(to_ms "$UNTIL")" 'include "redact";
  fromjson? | objects | select((.project | type=="string") and .timestamp >= $since and .timestamp <= $until)
  | select(.project as $p | any($roots[]; . as $r | $p == $r or ($p | startswith($r + "/"))))
  | {s:.sessionId, ts:(.timestamp / 1000 | floor | todate), text:(.display? // "" | excerpt(300))}' ~/.claude/history.jsonl
```

## Codex

- **Sessions:** `~/.codex/sessions/YYYY/MM/DD/rollout-<timestamp>-<id>.jsonl`. Each line
  has `timestamp`, `type` and `payload`. `session_meta` carries `payload.cwd` and the
  session id; `response_item` carries messages (`payload.type=="message"`,
  `payload.role`), tool calls (`function_call`, `custom_tool_call`) and their outputs
  (`*_output`); `event_msg` carries lifecycle events and, in some versions, the typed
  prompt as `user_message`.
- **Prompt history:** `~/.codex/history.jsonl` — `session_id`, `ts` (epoch seconds), `text`.
- Codex also records injected environment context and instruction files as user-role
  messages. Prefer `user_message` events when a file has them. Otherwise fall back to
  user-role messages, drop the injected context blocks, and mark that attribution as
  less certain in the report. Cite with `session_meta.payload.id` (it matches the rollout
  file name); in sub-agent files `payload.session_id` is the parent's id instead.

```bash
inwindow ~/.codex/sessions 'rollout-*.jsonl' | while read -r t s f; do
  jq -R -n -e --argjson roots "$ROOTS" 'first(inputs | fromjson? | objects | select(.type=="session_meta") | .payload.cwd? // empty) as $c
    | any($roots[]; . as $r | $c == $r or ($c | startswith($r + "/")))' "$f" >/dev/null 2>&1 \
    && echo "$t $s $f"
done | cap > "$SCRATCH/codex-files"

# User turns inside the window, each carrying the file's session id. Uses user_message events
# when the file has any; otherwise user-role messages minus injected context. src says which.
jq -R -n -c -L "$SCRATCH" --arg since "$SINCE" --arg until "$UNTIL" 'include "redact";
  def injected: test("^\\s*(<environment_context>|<user_instructions>|<permissions instructions>|<guardian_context_omission>|# AGENTS\\.md instructions)");
  [inputs | fromjson? | objects] as $recs
  | (first($recs[] | select(.type=="session_meta") | .payload.id? // empty) // "missing-session-meta") as $sid
  | [$recs[] | select(.type=="event_msg" and .payload.type?=="user_message")
      | {src:"event", ts:.timestamp, t:(.payload.message? // null | content_text)}] as $ev
  | if ($ev | length) > 0 then $ev[]
    else $recs[] | select(.type=="response_item" and .payload.type?=="message" and .payload.role?=="user")
      | {src:"item", ts:.timestamp, t:(.payload.content? // null
          | if type=="array" then map(select((.text? // "") | injected | not)) else . end
          | content_text | if injected then "" else . end)}
    end
  | select(.t != "" and .ts >= $since and .ts <= $until)
  | {s:$sid, ts, src, text:(.t | excerpt(300))}' "$f"

# Tool calls by name inside the window, for retry loops.
jq -R -r --arg since "$SINCE" --arg until "$UNTIL" 'fromjson? | objects
  | select(.type=="response_item" and .timestamp >= $since and .timestamp <= $until)
  | select(.payload.type? // "" | strings | test("call$")) | .payload.name? // "unnamed"' "$f" \
  | sort | uniq -c | sort -rn
```

## Project-local logs

`.agent/`, `logs/`, a repo-level `.claude/`, CI artifacts from agent runs. Already scoped
to the project; still apply the window and the caps.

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

## Citing and redacting

- Cite as `claude:<session-id> <ISO timestamp>` or `codex:<session-id> <ISO timestamp>`,
  plus an excerpt of 160 characters or fewer.
- Redact before quoting: tokens, keys, passwords, cookies, bearer headers, connection
  strings, private hostnames when sensitive, emails and other PII → `[REDACTED:<kind>]`.
  Pasted content (`pastedContents`, large inline blocks) is the most common leak; never
  quote it wholesale.
- Paraphrase the user's words only when the exact wording does not matter, and say so.

## Coverage line (always report)

```text
Window 2026-01-01T00:00Z → 2026-01-14T23:59Z · Claude Code: 41 found, 38 scanned, 3 skipped (2 over size cap, 1 parse error) · Codex: 12 found, 12 scanned · history.jsonl: scanned · project-local: none
```

The figures above are a format example, not a target.
