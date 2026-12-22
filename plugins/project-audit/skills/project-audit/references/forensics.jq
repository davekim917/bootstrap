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

# What identifies a call: its command or target. Any other argument is reported by key name only.
def call_text:
  if type == "string" then (. as $raw | (try fromjson catch null) as $j
    | if ($j | type) == "object" then $j | call_text
      elif test("^\\*\\*\\* Begin Patch") then [scan("\\*\\*\\* (?:Add|Update|Delete) File: [^\\n]+")] | join(" ")
      else $raw end)
  elif type == "object" then
    ((.command? // .cmd? // .file_path? // .path? // .notebook_path? // .pattern? // .query? // .url?) as $v
    | if $v == null then "keys: " + (keys | join(",")) elif ($v | type) == "array" then $v | map(tostring) | join(" ") else $v | tostring end)
  else "" end;

def harness_text: test("^\\s*(?:<(?:command-|system|local-command|task-notification|teammate-message|bash-|environment_context|user_instructions|permissions |guardian_|recommended_plugins|skill)|# AGENTS\\.md instructions|This session is being continued from a previous conversation)");

# Each *_events filter maps one record to unredacted candidates; `render` is the only way text leaves this file.
def claude_events($tools):
  if .type == "user" then
    (if .isSidechain == true or .isMeta == true or .isCompactSummary == true or ((.origin?.kind? // "human") != "human") then empty
     else (.message.content? | content_text) as $t | select($t | test("\\S")) | select($t | harness_text | not)
       | {kind: "user", src: (.promptSource? // "unlabeled"), t: $t} end),
    (.message.content? | arrays | .[] | objects | select(.type == "tool_result" and .is_error == true)
      | {kind: "tool_error", tool: ($tools[.tool_use_id? // ""] // "unknown"), t: (.content | content_text)})
  elif .type == "attachment" and .attachment.type? == "queued_command" and .attachment.origin?.kind? == "human" then
    {kind: "user", src: "queued", t: (.attachment.prompt? | content_text)} | select(.t | test("\\S"))
  elif .type == "assistant" then
    .message.content? | arrays | .[] | objects | select(.type == "tool_use")
      | {kind: "tool_call", tool: (.name // "unnamed"), t: (.input | call_text)}
  else empty end;

def output_failure:
  if type == "object" and .success? == false then "failed"
  else content_text as $t
    | ((try ($t | fromjson | .metadata.exit_code) catch null) // null) as $json
    | if ($json | type) == "number" then (if $json == 0 then empty else "exit \($json)" end)
      else ($t | split("\nOutput:")[0] | .[0:400]) as $head
        | if $head | test("^Script failed") then "script failed"
          else ($head | capture("(?:^|\\n)(?:Exit code: |Process exited with code )(?<c>-?[1-9][0-9]*)") | "exit \(.c)") end
      end
  end;

# tier: the same turn or command can be logged in more than one shape; select_tiers keeps the best one per file.
def codex_events($tools):
  .payload as $p
  | if ($p | type) != "object" then empty
    elif .type == "event_msg" and $p.type == "user_message" then {kind: "user", src: "event", tier: 1, t: ($p.message | content_text)}
    elif .type == "event_msg" and $p.type == "item_completed" and $p.item.type? == "UserMessage" then {kind: "user", src: "event", tier: 2, t: ($p.item.content | content_text)}
    elif .type == "event_msg" and $p.type == "item_completed" and $p.item.type? == "CommandExecution" then
      ($p.item | (.cwd? | strings) as $dir | {cwd: $dir} // {}) as $at
      | ($at + {kind: "tool_call", src: "exec", tool: "command", t: ($p.item | call_text)}),
        (select(($p.item.exit_code? // 0) != 0 or $p.item.status? == "failed")
          | $at + {kind: "tool_error", src: "exec", tool: "command", status: "exit \($p.item.exit_code? // "unknown")", t: ($p.item.aggregated_output? // "" | content_text)})
    elif .type != "response_item" then empty
    elif $p.type == "message" and $p.role == "user" then
      {kind: "user", src: "item", tier: 3, t: ($p.content | if type == "array" then map(select((.text? // "") | harness_text | not)) else . end | content_text)}
    elif ($p.type // "" | test("call$")) then {kind: "tool_call", src: "call", tool: ($p.name // $p.type), t: ($p.arguments? // $p.input? // $p.action? | call_text)}
    elif ($p.type // "" | test("call_output$")) then
      ($p.output | output_failure) as $status
      | {kind: "tool_error", src: "output", tool: ($tools[$p.call_id? // ""] // "unknown"), status: $status, t: ($p.output | content_text)}
    else empty end
  | select(.kind != "user" or ((.t | test("\\S")) and (.t | harness_text | not)));

def render:
  .t as $t
  | ({user: "user", tool_call: "command", tool_error: "output"}[.kind]) as $form
  | ($t | safe_excerpt($form; 300)) as $x
  | del(.t, .cwd) + {
      class: (if .kind == "user" then ($t | strip_blocks | user_class) elif .kind == "tool_error" then ($t | error_class) else null end),
      chars: ($t | length), lines: ($t | split("\n") | length),
      excerpt: $x.text, withheld: $x.withheld }
    + (if .kind == "tool_call" then {sig: (if $x.text then $x.text | signature else "withheld:\($t | length)" end)} else {} end)
  | with_entries(select(.value != null));

# Run as: jq -R -n -c. Emits events, then one coverage record.
def extract($h; $roots; $since; $until):
  foreach ((inputs | [.]), null) as $in (
    {sid: null, cwd: null, tools: {}, out: [], sub: false, meta: false,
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
               (if ($r.type == "session_meta" or $r.type == "turn_context") then .cwd = (($r.payload.cwd? | strings | select(. != "")) // .cwd) else . end)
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
    if $in == null then {kind: "coverage", h: $h, s: .sid, subagent: .sub} + .n else .out[] end);

# Tiers are judged on in-window, in-scope events only, so an older logging shape cannot suppress a newer one.
def select_tiers:
  (map(select(.kind == "user").tier // empty) | min) as $tier
  | any(.[]; .src == "exec") as $exec
  | map(select(.kind != "user" or .tier == null or .tier == $tier)
      | select(($exec and (.src == "call" or .src == "output") and (.tool | test("^(?:exec|exec_command|shell|local_shell|local_shell_call|container\\.exec)$")) and .status != "script failed") | not)
      | del(.tier))
  | (map(select(.withheld)) | length) as $w
  | .[] | if .kind == "coverage" then .withheld = $w else . end;
