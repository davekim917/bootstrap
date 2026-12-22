# Turns one raw transcript into redacted event records plus one coverage record.
include "redact";

def content_text:
  if type == "string" then .
  elif type == "array" then [.[] | if type == "string" then . elif type == "object" then (.text? | strings) else empty end] | join("\n")
  elif type == "object" then (.text? // .content? // "" | tostring)
  else "" end;

# Epoch milliseconds, or null when the value is not an unambiguous instant (a local time without an offset is not).
def to_ms:
  if type == "number" then (if . > 100000000000 then . else . * 1000 end) | floor
  elif type == "string" then
    ((capture("^(?<d>\\d{4}-\\d\\d-\\d\\d)[Tt ](?<t>\\d\\d:\\d\\d:\\d\\d)(?:[.,](?<f>\\d+))?(?<z>[Zz]|(?<sg>[+-])(?<oh>\\d\\d):?(?<om>\\d\\d))$")? // null) as $m
    | if $m == null then null
      else (try ("\($m.d)T\($m.t)Z" | fromdateiso8601) catch null) as $s
        | if $s == null then null
          else ($s * 1000) + ((($m.f // "0") + "000")[0:3] | tonumber)
            - (if $m.sg == null then 0 else (($m.oh | tonumber) * 60 + ($m.om | tonumber)) * 60000 * (if $m.sg == "-" then -1 else 1 end) end)
          end
      end)
  else null end;

# The one interval convention: [since, until).
def in_window($since; $until): . >= $since and . < $until;
def local_path: sub("^file://"; "");
def under($roots): local_path as $p
  | any($roots[]; . as $r | $p == $r or ($p | startswith(($r | rtrimstr("/")) + "/")));

def signature: gsub("\\[[A-Za-z][^\\]]*\\]"; "R") | gsub("\"[^\"]*\"|'[^']*'"; "Q") | gsub("[0-9]+"; "N") | gsub("\\s+"; " ") | .[0:120];
def user_class:
  [ (select(test("^\\s*\\[Request interrupted"; "i")) | "interrupt"),
    (select(test("^\\s*(?:no|nope|stop|wait|wrong)\\b|\\b(?:i (?:said|told you|asked)|again|revert|undo|that'?s (?:wrong|not)|not what i|still (?:broken|wrong|not|failing)|why did you|you (?:broke|forgot|ignored|missed)|don'?t|instead)\\b"; "i")) | "correction?") ]
  | first // "other";
def error_class:
  .[0:400]
  | if test("hook error|permission denied|permission to use|has been denied|user (?:rejected|doesn't want)|operation not permitted|not allowed"; "i") then "denied"
  elif test("timed out|timeout after|exceeded.{0,20}timeout"; "i") then "timeout" else "error" end;

# An argv array loses its word boundaries when joined, and redaction needs them: quote any word a shell would,
# after a flag or NAME= prefix. The script handed to `sh -c` stays as written, and so does a word that is itself a
# run of flags, unless its first flag names a credential.
def argv_word:
  if test("[\\s\"'`|;&]") then capture("^(?<p>--?[\\w-]+=|[A-Za-z_][\\w.-]*=|-[A-Za-z](?=[^\\s-]))?(?<v>[\\s\\S]*)$") | "\(.p // "")\(.v | tojson)" else . end;
def argv_text:
  map(tostring) as $a
  | [range($a | length) as $i
      | if $i > 1 and ($a[$i - 1] | test("^-(?:[a-z]*c|Command)$")) and any($a[:$i - 1][]; test("(?:^|[/\\\\])(?:(?:ba|z|da|k)?sh|pwsh|powershell)(?:\\.exe)?$")) then $a[$i]
        else $a[$i] | argv_word end]
  | join(" ");

# What identifies a call: its command or target. Any other argument is reported by key name only.
def call_text:
  if type == "string" then (. as $raw | (try fromjson catch null) as $j
    | if ($j | type) == "object" then $j | call_text
      elif test("^\\*\\*\\* Begin Patch") then [scan("\\*\\*\\* (?:Add|Update|Delete) File: [^\\n]+")] | join(" ")
      else $raw end)
  elif type == "object" then
    ((.command? // .cmd? // .file_path? // .path? // .notebook_path? // .pattern? // .query? // .url?) as $v
    | if $v == null then "keys: " + (keys | join(",")) elif ($v | type) == "array" then $v | argv_text else $v | tostring end)
  else "" end;

def harness_text: test("^\\s*(?:<(?:command-|system|local-command|task-notification|teammate-message|bash-|environment_context|user_instructions|permissions |guardian_|recommended_plugins|skill|user_action>|turn_aborted>|codex_internal_context|multi_agent_|command_sessions|tools>)|# AGENTS\\.md instructions|This session is being continued from a previous conversation)");

# Each *_events filter maps one record to unredacted candidates; `render` is the only way text leaves this file.
def claude_events($tools):
  if .type == "user" then
    (if .isSidechain == true or .isMeta == true or .isCompactSummary == true or ((.origin?.kind? // "human") != "human") then empty
     else (.message.content? | content_text) as $t | select($t | test("\\S")) | select($t | harness_text | not)
       | {kind: "user", src: (.promptSource? // "unlabeled"), t: $t} end),
    (.message.content? | arrays | .[] | objects | select(.type == "tool_result" and .is_error == true)
      | {kind: "tool_error", id: .tool_use_id?, tool: ($tools[.tool_use_id? // ""] // "unknown"), t: (.content | content_text)})
  elif .type == "attachment" and .attachment.type? == "queued_command" and .attachment.origin?.kind? == "human" then
    {kind: "user", src: "queued", t: (.attachment.prompt? | content_text)} | select(.t | test("\\S"))
  elif .type == "assistant" then
    .message.content? | arrays | .[] | objects | select(.type == "tool_use")
      | {kind: "tool_call", id, tool: (.name // "unnamed"), t: (.input | call_text)}
  else empty end;

def output_failure:
  if type == "object" and .success? == false then "failed"
  else content_text as $t
    | ((try ($t | fromjson | .metadata.exit_code) catch null) // null) as $json
    | if ($json | type) == "number" then (if $json == 0 then empty else "exit \($json)" end)
      else (($t | split("\nOutput:")[0]) // "" | .[0:400]) as $head
        | if $head | test("^Script failed") then "script failed"
          else ($head | capture("(?:^|\\n)(?:Exit code: |Process exited with code )(?<c>-?[1-9][0-9]*)") | "exit \(.c)") end
      end
  end;

# tier: the same turn or command can be logged in more than one shape; select_tiers keeps the best copy.
def codex_events($tools):
  .payload as $p
  | if ($p | type) != "object" then empty
    elif .type == "event_msg" and $p.type == "user_message" then {kind: "user", src: "event", tier: 1, t: ($p.message | content_text)}
    elif .type == "event_msg" and $p.type == "item_completed" and $p.item.type? == "UserMessage" then {kind: "user", src: "event", tier: 2, t: ($p.item.content | content_text)}
    elif .type == "event_msg" and $p.type == "item_completed" and $p.item.type? == "CommandExecution" then
      ({id: $p.item.id?} + ($p.item | (.cwd? | strings) as $dir | {cwd: $dir} // {})) as $at
      | ($at + {kind: "tool_call", src: "exec", tool: "command", t: ($p.item | call_text)}),
        (select(($p.item.exit_code? // 0) != 0 or $p.item.status? == "failed")
          | $at + {kind: "tool_error", src: "exec", tool: "command", status: "exit \($p.item.exit_code? // "unknown")", t: ($p.item.aggregated_output? // "" | content_text)})
    elif .type != "response_item" then empty
    elif $p.type == "message" and $p.role == "user" then
      {kind: "user", src: "item", tier: 3, t: ($p.content | if type == "array" then map(select((.text? // "") | harness_text | not)) else . end | content_text)}
    elif ($p.type // "" | test("call$")) then {kind: "tool_call", src: "call", id: $p.call_id?, tool: ($p.name // $p.type), t: ($p.arguments? // $p.input? // $p.action? | call_text)}
    elif ($p.type // "" | test("call_output$")) then
      ($p.output | output_failure) as $status
      | {kind: "tool_error", src: "output", id: $p.call_id?, tool: ($tools[$p.call_id? // ""] // "unknown"), status: $status, t: ($p.output | content_text)}
    else empty end
  | select(.kind != "user" or ((.t | test("\\S")) and (.t | harness_text | not)));

# norm: length without whitespace, for matching copies of a turn. Not `gsub`, which is quadratic on long text in jq 1.7.
def render:
  .t as $t
  | ({user: "user", tool_call: "command", tool_error: "output"}[.kind]) as $form
  | ($t | safe_excerpt($form; 300)) as $x
  | del(.t, .cwd) + {
      class: (if .kind == "user" then ($t | strip_blocks | user_class) elif .kind == "tool_error" then ($t | error_class) else null end),
      chars: ($t | length), lines: ($t | split("\n") | length),
      excerpt: $x.text, withheld: $x.withheld }
    + (if .tier then {norm: ($t | explode | map(select(. > 32)) | [length, (reduce .[] as $c (0; (. * 31 + $c) % 2147483647))])} else {} end)
    + (if .kind == "tool_call" then {sig: (if $x.text then $x.text | signature else "withheld:\($t | length)" end)} else {} end)
  | with_entries(select(.value != null));

# Run as: jq -R -n -c. Emits events, then one coverage record.
def extract($h; $roots; $since; $until):
  foreach ((inputs | [.]), null) as $in (
    {sid: null, cwd: null, cwds: [], tools: {}, out: [], sub: false, meta: false,
     n: {lines: 0, malformed: 0, untimed: 0, no_cwd: 0, other_cwd: 0, withheld: 0}};
    .out = []
    | if $in == null or .sub then .
      else (try ($in[0] | fromjson) catch null) as $r
        | .n.lines += 1
        | if ($r | type) != "object" then (if $in[0] | test("\\S") then .n.malformed += 1 else . end)
          else
            (if $h == "claude" then
               .cwd = (($r.cwd | strings | select(. != "")) // .cwd)
               | .sid = ($r.sessionId // .sid)
               | reduce (select($r.type == "assistant") | $r.message.content? | arrays | .[] | objects | select(.type == "tool_use" and .id != null)) as $u (.; .tools[$u.id] = $u.name)
             else
               (if ($r.type == "session_meta" or $r.type == "turn_context") then
                  .cwd = (($r.payload.cwd? | strings | select(. != "")) // .cwd)
                  | (.cwd // "" | under($roots)) as $mine
                  | ($r.timestamp | to_ms) as $ms | if $ms and .cwd != null then .cwds += [[$ms, $mine]] else . end
                else . end)
               | (if $r.type == "session_meta" and (.meta | not) then
                    .meta = true | .sid = $r.payload.id
                    | .sub = (($r.payload.source? | type) == "object" or ($r.payload.session_id? != null and $r.payload.session_id != $r.payload.id))
                  else . end)
               | (if $r.type == "response_item" and ($r.payload.type? // "" | test("call$")) and $r.payload.call_id? != null then .tools[$r.payload.call_id] = ($r.payload.name? // $r.payload.type) else . end)
             end)
            | . as $s
            | [$r | if $s.sub then empty elif $h == "claude" then claude_events($s.tools) else codex_events($s.tools) end] as $cand
            | if ($cand | length) == 0 then .
              else ($r.timestamp | to_ms) as $ms
                | if $ms == null then .n.untimed += 1
                  elif ($ms | in_window($since; $until) | not) then .
                  else reduce $cand[] as $c (.;
                    ($c.cwd // .cwd) as $dir
                    | if $dir == null then .n.no_cwd += 1
                      elif ($dir | under($roots) | not) then .n.other_cwd += 1
                      else .out += [{h: $h, s: (.sid // "unknown"), ts: $r.timestamp, ms: $ms, uid: ($r.uuid? // null)} + ($c | render)] end)
                  end
              end
          end
      end;
    if $in == null then {kind: "coverage", h: $h, s: .sid, subagent: .sub, cwds} + .n else .out[] end);

# Input: one file's events. A user turn is dropped only when a better tier logged that same turn: same text, within
# five seconds, each copy used once. A turn that only a lower tier logged is a distinct turn and stays.
def select_tiers:
  to_entries
  | ([map(select(.value.tier)) | group_by([.value.norm, .value.excerpt])[]
      | reduce sort_by([.value.tier, .value.ms])[] as $e ({kept: [], drop: []};
          (first(.kept | to_entries[]
             | select(.value | .tier < $e.value.tier and (.ms - $e.value.ms | fabs) <= 5000 and (.used | index($e.value.tier) | not)) | .key) // null) as $i
          | if $i == null then .kept += [{tier: $e.value.tier, ms: $e.value.ms, used: []}]
            else .kept[$i].used += [$e.value.tier] | .drop += [$e.key] end)
      | .drop[] | {key: tostring, value: true}] | from_entries) as $copies
  | map(select($copies[.key | tostring] | not) | .value)
  | any(.[]; .src == "exec") as $exec
  | map(select(($exec and (.src == "call" or .src == "output") and (.tool | test("^(?:exec|exec_command|shell|local_shell|local_shell_call|container\\.exec)$")) and .status != "script failed") | not)
      | del(.tier, .norm))
  | (map(select(.kind != "coverage" and .withheld != null)) | length) as $w
  | .[] | if .kind == "coverage" then .withheld = $w else . end;

# Codex prompt history has no directory. A prompt belongs to the turn it started, whose directory is logged within
# one second after it; otherwise to the directory already in force. A later change is a different turn. $cwds: [[ms, in this project], ...] for one session.
def prompt_in_project($cwds):
  . as $ms
  | (first($cwds[] | select(.[0] >= $ms and .[0] <= $ms + 1000)) // ($cwds | map(select(.[0] <= $ms)) | last) // ($cwds[0] | select(. != null and .[0] >= $ms and .[0] <= $ms + 5000))) as $at
  | $at != null and $at[1];

def local_excerpt: safe_excerpt("output"; 300) | .text // "(withheld: \(.withheld))";

# A project-local log line's time: {ms}, {ms: null} when it has a time that cannot be placed, or null when it has none.
# $offset ("Z", "+01:00" or "") applies to times written without one.
def line_time($offset):
  def text_time:
    (capture("^(?:(?:\\[(?![0-9])[^\\]\\n]{0,30}\\][ \\t]{0,3}){1,2}(?:(?i:trace|debug|info|notice|warn|warning|error|err|fatal|critical|crit):?[ \\t]{0,3})?|(?:(?i:trace|debug|info|notice|warn|warning|error|err|fatal|critical|crit)):?[ \\t]{0,3}(?:\\[(?![0-9])[^\\]\\n]{0,30}\\][ \\t]{0,3})?|[A-Za-z][A-Za-z0-9_./-]*[-_./0-9][A-Za-z0-9_./-]{0,29}(?:[ \\t]*\\|)?[ \\t]{1,3}(?:\\[(?![0-9])[^\\]\\n]{0,30}\\][ \\t]{0,3})?)?[ \\t]{0,3}\\[?(?<d>\\d{4}-\\d\\d-\\d\\d)[Tt ](?<t>\\d\\d:\\d\\d:\\d\\d)(?:[.,](?<f>\\d+))?(?: ?(?<z>[Zz]\\b|UTC|GMT|[+-]\\d\\d:?\\d\\d))?") // null) as $m
    | if $m == null then null
      else {ms: ("\($m.d)T\($m.t).\($m.f // "0")\(if $m.z == null then $offset elif $m.z | test("^[+-]") then $m.z else "Z" end)" | to_ms)} end;
  . as $line
  | ((try fromjson catch null) | objects | (.timestamp? // .time? // .ts? // .created_at?) | values) // null
  | if type == "number" then {ms: to_ms} elif type == "string" then (text_time // {ms: null}) else $line | text_time end;

# Input: raw lines. Untimed lines belong to the timed line above them.
def local_entries($offset; $since; $until; $mtime; $n):
  reduce .[] as $l ([]; ($l | line_time($offset)) as $at
    | if $at != null or length == 0 then . + [{at: $at, first: $l, rest: []}] else .[-1].rest += [$l] end)
  | map({at, text: ([.first] + .rest | join("\n"))})
  | if any(.[]; .at != null) then
      map(select(.at.ms != null and (.at.ms | in_window($since; $until)))) as $in
      | (map(select(.at.ms == null)) | length) as $unplaced
      | "  \($in | length) entries in the window, last \([$in | length, $n] | min) shown · \(length - ($in | length) - $unplaced) outside it · \($unplaced) not shown because their time has no offset or is missing\(if $unplaced > 0 and $offset == "" then " (pass the log's offset, e.g. +00:00)" else "" end)",
        ($in[-$n:][] | "\(.at.ms / 1000 | floor | todate) \(.text | local_excerpt)")
    elif length == 0 then "  no complete lines read"
    elif $mtime >= $until then "  no line times, and the file was written after the window: nothing shown"
    else "  no line times: placed only by the file's last write, so older lines may be included", (.[0].text | split("\n")[-20:] | join("\n") | local_excerpt) end;
