#!/usr/bin/env bash
# Track 1 transcript forensics. Reads agent logs, writes only under $SCRATCH, prints only redacted text.
# Usage is documented in transcript-forensics.md. Works with bash 3.2+, jq 1.6+, and GNU or BSD find.
set -uo pipefail

REFS=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
die() { echo "forensics: $*" >&2; exit 1; }
run_jq() { jq -L "$REFS" "$@"; }

# scheme://user:secret@host/owner/repo.git and git@host:owner/repo both become host/owner/repo. Never printed.
normalize_remote() {
  sed -E -e 's#^[A-Za-z][A-Za-z0-9+.-]*://##' -e 's#^[^/@]*@##' -e 's#^([^/:]+):([0-9]+/)?#\1/#' -e 's#/+$##' -e 's#\.git$##' | tr '[:upper:]' '[:lower:]'
}
remote_of() { git -C "$1" config --get remote.origin.url 2>/dev/null | normalize_remote; }

setup() {
  local repo=${1:-.} since=${2:-} until=${3:-} scratch bounds
  command -v jq >/dev/null || die "jq is required"
  repo=$(cd "$repo" 2>/dev/null && pwd -P) || die "not a directory: ${1:-.}"
  repo=$(git -C "$repo" rev-parse --show-toplevel 2>/dev/null || echo "$repo")
  bounds=$(run_jq -n -r --arg s "$since" --arg u "$until" 'include "forensics";
    (if $u == "" then now | todate else $u end) as $u | (if $s == "" then now - 14 * 86400 | todate else $s end) as $s
    | if ($s | to_ms) == null or ($u | to_ms) == null then error("bounds need a full ISO-8601 time with Z or an offset")
      elif ($s | to_ms) >= ($u | to_ms) then error("SINCE must be before UNTIL") else "\($s) \($u)" end') || die "bad window"
  umask 077
  scratch=$(mktemp -d) && scratch=$(cd "$scratch" && pwd -P) || die "mktemp failed"
  case "$scratch/" in "$repo"/*) rm -rf "$scratch"; die "TMPDIR is inside the repo; point it elsewhere" ;; esac
  { git -C "$repo" worktree list --porcelain 2>/dev/null | sed -n 's/^worktree //p'; echo "$repo"; } | sort -u | jq -R . | jq -s . > "$scratch/roots.json"
  {
    printf 'export SCRATCH=%q REPO=%q SINCE=%q UNTIL=%q FORENSICS=%q\n' "$scratch" "$repo" "${bounds% *}" "${bounds#* }" "$REFS/forensics.sh"
    # shellcheck disable=SC2016
    printf '%s\n' ': "${SINCE:?}" "${UNTIL:?}" "${SCRATCH:?}" "${REPO:?}"' 'forensics() { bash "$FORENSICS" "$@"; }'
  } > "$scratch/lib.sh"
  echo "$scratch/lib.sh"
}

need_setup() { : "${SINCE:?source lib.sh first}" "${UNTIL:?source lib.sh first}" "${SCRATCH:?source lib.sh first}" "${REPO:?source lib.sh first}"; }
sources() {
  case "$1" in
    claude) printf '%s\n' "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects" ;;
    codex) printf '%s\n' "${CODEX_HOME:-$HOME/.codex}/sessions" "${CODEX_HOME:-$HOME/.codex}/archived_sessions" ;;
    *) die "unknown harness: $1 (claude or codex)" ;;
  esac
}
since_epoch() { run_jq -n -r --arg s "$SINCE" 'include "forensics"; $s | to_ms / 1000 | floor'; }

# mtime<TAB>size<TAB>path, newest first. A file last written before SINCE cannot hold an in-window record.
list_files() {
  local dir pattern='*.jsonl' epoch
  epoch=$(since_epoch)
  [ "$1" = codex ] && pattern='rollout-*.jsonl'
  sources "$1" | while IFS= read -r dir; do
    [ -d "$dir" ] || continue
    if find --version >/dev/null 2>&1; then find "$dir/" -name "$pattern" -type f -printf '%T@\t%s\t%p\n'
    else find "$dir/" -name "$pattern" -type f -exec stat -f '%m%t%z%t%N' {} +; fi
  done | awk -F'\t' -v e="$epoch" '$1 >= e' | sort -rn
}

# Compressed rollouts, listed apart so a backup such as rollout-*.jsonl.bak is never read as a log.
list_compressed() {
  local dir epoch
  epoch=$(since_epoch)
  sources codex | while IFS= read -r dir; do
    [ -d "$dir" ] || continue
    if find --version >/dev/null 2>&1; then find "$dir/" -name 'rollout-*.jsonl.zst' -type f -printf '%T@\t%s\t%p\n'
    else find "$dir/" -name 'rollout-*.jsonl.zst' -type f -exec stat -f '%m%t%z%t%N' {} +; fi
  done | awk -F'\t' -v e="$epoch" '$1 >= e' | sort -rn
}

# Codex also stores rollouts zstd-compressed as rollout-*.jsonl.zst. Expand those into scratch so every later
# step reads plain JSONL; a compressed copy whose plain file still exists is dropped, and one that cannot be
# expanded is kept unreadable so coverage counts it.
expand_compressed() {
  local h=$1 out="$SCRATCH/$1" n=0 mtime size path plain dest
  [ "$h" = codex ] || return 0
  : > "$out-found.plain"
  while IFS=$'\t' read -r mtime size path; do
    case "$path" in
      *.jsonl.zst)
        plain=${path%.zst}
        if [ -e "$plain" ]; then continue; fi
        n=$((n + 1)); dest="$SCRATCH/codex-uncompressed/$n.jsonl"
        mkdir -p "$SCRATCH/codex-uncompressed"
        if command -v zstdcat >/dev/null 2>&1 && zstdcat -- "$path" > "$dest" 2>/dev/null; then
          printf '%s\t%s\t%s\n' "$mtime" "$(wc -c < "$dest" | tr -d ' ')" "$dest"
        else
          rm -f "$dest"; printf '%s\t%s\t%s\n' "$mtime" "$size" "$SCRATCH/codex-unreadable/$(basename "$path")"
        fi ;;
      *) printf '%s\t%s\t%s\n' "$mtime" "$size" "$path" ;;
    esac
  done < "$out-found" > "$out-found.plain"
  mv "$out-found.plain" "$out-found"
}

# path<TAB>match for every match of a pattern in the files listed on stdin. A batch with no match is not a failure.
grep_files() { tr '\n' '\0' | { LC_ALL=C xargs -0 grep -aH --null "$@" || true; } | tr '\0' '\t'; }

# Matches files to the project, resolves other clones by remote URL, then caps.
discover() {
  local h=$1 mine mtime size path cwd top n=0 bytes=0
  local max_files=${MAX_FILES:-150} max_bytes=${MAX_BYTES:-209715200}
  local out="$SCRATCH/$h"
  : > "$out-unreadable"; : > "$out-readable"; : > "$out-capped"; : > "$out-files"; : > "$out-clone-roots"
  list_files "$h" > "$out-found" || die "listing $h logs failed"
  if [ "$h" = codex ]; then list_compressed >> "$out-found" && sort -rn -o "$out-found" "$out-found" || die "listing compressed $h logs failed"; fi
  expand_compressed "$h" || die "expanding compressed $h logs failed"
  while IFS=$'\t' read -r mtime size path; do
    if [ -r "$path" ]; then printf '%s\n' "$path" >> "$out-readable"; else printf '%s\n' "$path" >> "$out-unreadable"; fi
  done < "$out-found"

  # A cheap text scan picks candidates; extraction scopes every record exactly.
  grep_files -oE '"cwd": ?"([^"\\]|\\.)*"' < "$out-readable" | LC_ALL=C awk '!seen[$0]++' |
    run_jq -R -n -c 'include "forensics"; inputs | capture("^(?<p>[^\t]*)\t\"cwd\": ?(?<c>.*)$") | .c |= ((try fromjson catch "") | local_path) | select(.c != "")' > "$out-cwds" || die "scanning $h logs failed"
  jq -r '.p' "$out-cwds" | LC_ALL=C sort -u > "$out-with-cwd"
  LC_ALL=C sort "$out-readable" | LC_ALL=C comm -23 - "$out-with-cwd" > "$out-no-cwd"

  mine=$(remote_of "$REPO")
  if [ -n "$mine" ]; then
    if [ "$h" = codex ]; then
      grep_files -m1 '"session_meta"' < "$out-readable" | cut -f2- | jq -R -r 'fromjson? | .payload | select(.git.repository_url? and .cwd?) | "\(.git.repository_url)\t\(.cwd)"' | sort -u |
        while IFS=$'\t' read -r path cwd; do [ "$(printf '%s\n' "$path" | normalize_remote)" = "$mine" ] && printf '%s\n' "$cwd"; done >> "$out-clone-roots"
    fi
    run_jq -r -n --slurpfile r "$SCRATCH/roots.json" 'include "forensics"; [inputs.c] | unique[] | select(under($r[0]) | not)' "$out-cwds" |
      while IFS= read -r cwd; do
        [ -d "$cwd" ] && top=$(git -C "$cwd" rev-parse --show-toplevel 2>/dev/null) && [ "$(remote_of "$cwd")" = "$mine" ] && printf '%s\n' "$top"
      done >> "$out-clone-roots"
  fi
  jq -R . "$out-clone-roots" | jq -s --slurpfile r "$SCRATCH/roots.json" '$r[0] + . | unique' > "$out-roots.json" || die "root resolution failed"

  run_jq -r -s --slurpfile r "$out-roots.json" 'include "forensics"; map(select(.c | under($r[0]) | not)) | group_by(.c) | map([(map(.p) | unique | length), .[0].c]) | sort_by(-.[0])[] | @tsv' "$out-cwds" > "$out-unmatched-cwds"
  run_jq -r --slurpfile r "$out-roots.json" 'include "forensics"; select(.c | under($r[0])) | .p' "$out-cwds" | LC_ALL=C sort -u > "$out-matched" || die "matching $h logs failed"
  while IFS=$'\t' read -r mtime size path; do
    if [ "$n" -lt "$max_files" ] && [ $((bytes + size)) -le "$max_bytes" ]; then
      n=$((n + 1)); bytes=$((bytes + size)); printf '%s\n' "$path" >> "$out-files"
    else printf '%s\t%s bytes\t%s\n' "$(date_of "$mtime")" "$size" "$path" >> "$out-capped"; fi
  done < <(LC_ALL=C awk -F'\t' 'NR == FNR { want[$0]; next } $3 in want' "$out-matched" "$out-found")
  coverage "$h"
}
date_of() { jq -n -r --arg t "$1" '$t | tonumber | floor | todate'; }

# The per-file loop: raw log in, redacted events and one coverage record out.
extract() {
  local h=$1 f part="$SCRATCH/$1-part" since until
  [ -f "$SCRATCH/$h-files" ] || die "run: forensics discover $h"
  since=$(run_jq -n --arg t "$SINCE" 'include "forensics"; $t | to_ms'); until=$(run_jq -n --arg t "$UNTIL" 'include "forensics"; $t | to_ms')
  : > "$SCRATCH/$h-failed"; : > "$SCRATCH/$h-raw-events"
  while IFS= read -r f; do
    if run_jq -R -n -c --arg h "$h" --slurpfile roots "$SCRATCH/$h-roots.json" --argjson since "$since" --argjson until "$until" \
      'include "forensics"; extract($h; $roots[0]; $since; $until)' "$f" 2>"$SCRATCH/$h-jq-error" |
      run_jq -s -c --arg f "$f" 'include "forensics"; [select_tiers] | .[] | if .kind == "coverage" then .file = $f else . end' > "$part"
    then cat "$part" >> "$SCRATCH/$h-raw-events"
    else printf '%s\n' "$f" >> "$SCRATCH/$h-failed"; echo "forensics: extraction failed: $f" >&2; fi
  done < "$SCRATCH/$h-files"
  # A resumed or forked session copies earlier records into a new file under the same uuid.
  jq -s -c '(map(select(.kind != "coverage")) | group_by(.uid) | map(if .[0].uid == null then .[] else (group_by([.kind, .id, .tool, .sig, .excerpt]) | .[] | .[0]) end) | sort_by(.ms)[] | del(.uid))' "$SCRATCH/$h-raw-events" > "$SCRATCH/$h-events" || die "merging $h events failed"
  jq -c 'select(.kind == "coverage")' "$SCRATCH/$h-raw-events" > "$SCRATCH/$h-coverage"
  coverage "$h"
}

count() { if [ -f "$1" ]; then wc -l < "$1" | tr -d ' '; else echo 'not run'; fi; }
coverage() {
  local h=$1 o="$SCRATCH/$1"
  echo "Window [$SINCE, $UNTIL) · $h: $(count "$o-found") found, $(count "$o-matched") matched this project, $(count "$o-files") within cap, $(count "$o-capped") over cap, $(count "$o-no-cwd") without a cwd, $(count "$o-unreadable") unreadable, $(count "$o-failed") failed to parse"
  [ -f "$o-coverage" ] && jq -s -r '"  scanned \(map(select(.subagent | not)) | length) files (\(map(select(.subagent)) | length) sub-agent rollouts skipped), \(map(.lines) | add // 0) lines · malformed lines \(map(.malformed) | add // 0) · records without a usable timestamp \(map(.untimed) | add // 0) · events outside this project \(map(.other_cwd) | add // 0) · events without a cwd \(map(.no_cwd) | add // 0) · excerpts withheld \(map(.withheld) | add // 0)"' "$o-coverage"
  local list
  for list in capped no-cwd unreadable failed; do
    [ -s "$o-$list" ] && { echo "  $list ($o-$list):"; head -20 "$o-$list" | sed 's/^/    /'; }
  done
  [ -s "$o-unmatched-cwds" ] && { echo "  $(count "$o-unmatched-cwds") other working directories, files each ($o-unmatched-cwds). Any that is this project: forensics add-root <path>"; head -20 "$o-unmatched-cwds" | sed 's/^/    /'; }
  return 0
}

add_root() { jq --arg p "${1%/}" '. + [$p] | unique' "$SCRATCH/roots.json" > "$SCRATCH/roots.next" && mv "$SCRATCH/roots.next" "$SCRATCH/roots.json"; }
events() {
  local h found=0
  for h in claude codex; do [ -f "$SCRATCH/$h-events" ] && found=1 && cat "$SCRATCH/$h-events"; done
  [ "$found" = 1 ] || die "run: forensics extract claude|codex"
}

summary() {
  events | jq -s -r 'group_by([.h, .kind, .class // "-", .src // "-"])[] | "\(length)\t\(map(.s) | unique | length) sessions\t\(.[0].h)\t\(.[0].kind)\t\(.[0].class // "-")\tsrc=\(.[0].src // "-")"' | sort -rn
}
show() {
  events | jq -r --arg k "${1:-user}" --arg c "${2:-}" 'select(.kind == $k and ($c == "" or .class == $c))
    | "\(.h):\(.s) \(.ts) [\(.class // .tool)\(if .status then ", \(.status)" else "" end), \(.chars) chars] \(.excerpt // "(withheld: \(.withheld))")"'
}
# Three or more consecutive calls with one signature in one session, with a failure among them. A failure belongs to
# the call whose id it carries, never to whichever call came last: calls run concurrently.
retries() {
  events | jq -s -r 'map(select(.kind != "user")) | group_by([.h, .s])[]
    | (map(select(.kind == "tool_error" and .id != null) | {key: (.id | tostring), value: 1}) | from_entries) as $failed
    | map(select(.kind == "tool_call")) | sort_by(.ms)
    | reduce .[] as $e ({runs: [], cur: null};
        ($failed[$e.id // "" | tostring] // 0) as $f
        | if .cur and .cur.key == [$e.tool, $e.sig] then .cur.n += 1 | .cur.fails += $f | .cur.last = $e.ts
        else .runs += [.cur | values] | .cur = {key: [$e.tool, $e.sig], n: 1, fails: $f, first: $e.ts, last: $e.ts, at: "\($e.h):\($e.s)", text: ($e.excerpt // "(withheld)")} end)
    | (.runs + [.cur | values])[] | select(.n >= 3 and .fails > 0)
    | "\(.n) calls, \(.fails) failures\t\(.at) \(.first) → \(.last)\t\(.key[0]): \(.text[0:160])"' | sort -rn
  events | jq -s -r '(map(select(.kind == "tool_call" and .id != null) | {key: "\(.h):\(.s):\(.id)", value: 1}) | from_entries) as $calls
    | map(select(.kind == "tool_error" and $calls["\(.h):\(.s):\(.id)"] == null)) | length | select(. > 0)
    | "retries: \(.) failures match no extracted call and are not counted above"' >&2
}
repeats() {
  events | jq -s -r 'map(select(.kind == "tool_call")) | group_by([.tool, .sig])[] | (map(.s) | unique | length) as $n | select($n >= 2)
    | "\($n) sessions, \(length) calls\t\(.[0].tool): \(.[0].excerpt // "(withheld)" | .[0:160])"' | sort -rn | head -"${1:-30}"
}
# Typed prompts, including sessions whose transcript is gone. Pasted contents are never read.
history() {
  local h=$1 file
  if [ "$h" = claude ]; then file="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/history.jsonl"; else file="${CODEX_HOME:-$HOME/.codex}/history.jsonl"; fi
  [ -r "$file" ] || { echo "history: $file not found or unreadable"; return 0; }
  if [ "$h" = codex ]; then
    [ -f "$SCRATCH/$h-coverage" ] || die "run: forensics extract codex"
    # Which project each session was in, and when: a session can change directory.
    jq -s -c 'map(select(.subagent | not)) | group_by(.s) | map({key: (.[0].s | tostring), value: (map(.cwds[]) | sort_by(.[0]))}) | from_entries' "$SCRATCH/$h-coverage" > "$SCRATCH/$h-sessions" || die "reading $h coverage failed"
  else echo '{}' > "$SCRATCH/$h-sessions"; fi
  run_jq -R -r --arg h "$h" --arg since "$SINCE" --arg until "$UNTIL" --slurpfile roots "$SCRATCH/$h-roots.json" --slurpfile ids "$SCRATCH/$h-sessions" 'include "redact"; include "forensics";
    fromjson? | objects | (.timestamp? // .ts? | to_ms) as $ms | select($ms != null and ($ms | in_window($since | to_ms; $until | to_ms)))
    | select(if $h == "claude" then (.project | strings | under($roots[0])) else (.session_id | tostring) as $s | $ids[0][$s] != null and ($ms | prompt_in_project($ids[0][$s])) end)
    | (.display? // .text? // "") as $t | ($t | safe_excerpt("user"; 300)) as $x
    | "\($h):\(.sessionId? // .session_id) \($ms / 1000 | floor | todate) [\($t | user_class)] \($x.text // "(withheld: \($x.withheld))")"' "$file" || die "reading $file failed"
  local bad; bad=$(jq -R -n '[inputs | select(test("\\S")) | (try (fromjson | type) catch "bad") | select(. != "object")] | length' "$file")
  echo "history: $bad malformed lines in $file" >&2
}

# A log kept inside the project: newest LOCAL_BYTES only, windowed line by line, redacted.
local_log() {
  local file=${1:?usage: forensics local <file> [offset of times that have none]} offset=${2:-} cap=${LOCAL_BYTES:-1048576} size mtime since until
  [ -f "$file" ] && [ -r "$file" ] || die "not a readable file: $file"
  case "$cap" in '' | *[!0-9]*) die "LOCAL_BYTES must be a whole number of bytes" ;; esac
  [[ "$offset" =~ ^(Z|[+-][0-9]{2}:?[0-9]{2})?$ ]] || die "offset must be Z or like +01:00: $offset"
  read -r size mtime < <(stat -L -c '%s %Y' "$file" 2>/dev/null || stat -L -f '%z %m' "$file") || die "cannot stat $file"
  if [ "$mtime" -lt "$(since_epoch)" ]; then echo "$file: last written $(date_of "$mtime"), before the window; not read"; return 0; fi
  echo "$file: read the last $((size < cap ? size : cap)) of $size bytes, last written $(date_of "$mtime")"
  since=$(run_jq -n --arg t "$SINCE" 'include "forensics"; $t | to_ms'); until=$(run_jq -n --arg t "$UNTIL" 'include "forensics"; $t | to_ms')
  # A capped read starts mid-line, so its first line is dropped.
  tail -c "$cap" "$file" | { if [ "$size" -gt "$cap" ]; then tail -n +2; else cat; fi; } |
    run_jq -R -n -r --arg offset "$offset" --argjson since "$since" --argjson until "$until" --argjson mtime "$((mtime * 1000))" \
      'include "forensics"; [inputs] | local_entries($offset; $since; $until; $mtime; 200)' || die "reading $file failed"
}

cmd=${1:-}; [ $# -gt 0 ] && shift
[ "$cmd" = setup ] || need_setup
case "$cmd" in
  setup | discover | extract | coverage | summary | show | retries | repeats | history) "$cmd" "$@" ;;
  add-root) add_root "$@" ;;
  local) local_log "$@" ;;
  *) die "commands: setup discover add-root extract coverage summary show retries repeats history local" ;;
esac
