# Redaction for transcript excerpts. Over-redaction is the intended failure mode.
# Split on literals, not `splits`: the regex form is quadratic on long transcript text in jq 1.7.

def _keyword: "(?:passw(?:or)?d|passphrase|passcode|secret|token|(?:api|access|private|signing|encryption|account|shared|master|service|auth|deploy|license)[ _-]?key|connection[ _-]?string|credential|signature|cookie(?=[A-Za-z0-9_-])|(?:pass|pwd|pw|auth|sig|dsn)(?![A-Za-z]))[A-Za-z0-9_.-]*";
def _closed($q): "(?<\($q)>\\\\*[\"'`])(?:(?!(?<!\\\\)\\k<\($q)>)[\\s\\S])*(?<!\\\\)\\k<\($q)>";
def _bare($q): "(?:\\\\.|[^\\s\"'`]|(?=[\"'`][^\\s,;:)}\\]|&>])" + _closed($q) + "|[\"'`](?=[^\\s,;:)}\\]|&>]))+";
# A shell, JSON (escaped at any depth), YAML or prose value. A call, list or object runs to the end of its line
# (of the text when it opens a block), and an unclosed quote runs to the end of the text.
def _value:
  "(?:(?!\\$\\{\\w+\\}(?:[\\s\"']|\\z))[^\\s\"'`]*[(\\[{](?:[ \\t]*\\r?\\n[\\s\\S]*|[^\\n]*)|" + _closed("q1") + "(?:(?![,;:)}\\]|&>])" + _bare("q2") + ")?"
  + "|\\\\*[\"'`][\\s\\S]*"
  + "|" + _bare("q3") + ")";
def _pairs: "(?:;\\s*[\\w.-]+=[^\\s;\"'`]*)*";
def _marker_only: "(?!\\\\*[\"'`]?\\[REDACTED:[a-z-]+\\](?:[\\s\"'`\\\\,;)}\\]&]|\\z))";

def _bool_cred_flag:
  test("^--?(?:(?:no|skip|without|disable|ask|prompt)-(?:[a-z]+-)*?(?:auth|pass(?:w(?:or)?d)?|token|secret|key|cookie)s?(?:-warning|-stdin|-pass)?|(?:proxy-)?anyauth|password-stdin|with-token|(?:store|key)passwd|(?:ntlm|negotiate|aws|iam|oauth2?)-auth)$"; "i");

# Tokenizes shell segments while preserving every character verbatim so non-CLI text passes through unchanged.
def _cli_tokens:
  [scan("\\\\\\r?\\n|&&|\\|\\||[|;&]|\\r\\n|\\r|\\n|[ \\t]+|(?:\\\\\"(?:(?!\\\\\")[\\s\\S])*(?:\\\\\"|\\z)|\\\\(?:[^\\r\\n]|\\z)|\\$\\((?:[^()\\r\\n]|\\([^()\\r\\n]*\\))*(?:\\)|\\z)|(?<=[A-Za-z0-9])'\\S* \\S*'(?=[ \\t\\r\\n,;:)}\\]|&>]|\\z)|(?<=[A-Za-z0-9]{2})'|'[^']*(?:'|\\z)|\"(?:\\\\[\\s\\S]|[^\"\\\\])*(?:\"|\\z)|`(?:\\\\[\\s\\S]|[^`\\\\])*(?:`|\\z)|[^ \\t\\r\\n|;&'\"`\\\\])+")]
  | map(
      if test("^(?:&&|\\|\\||[|;&]|\\r\\n|\\r|\\n)$") then {k: "sep", v: .}
      elif test("^(?:[ \\t]|\\\\\\r?\\n)+$") then {k: "ws", v: .}
      else {k: "word", v: .} end
    );

def _argv_arrays:
  gsub("(?<arr>\\[\\s*\"(?:\\\\.|[^\"\\\\])*\"(?:\\s*,\\s*\"(?:\\\\.|[^\"\\\\])*\")*\\s*\\])";
    (.arr | try fromjson catch null) as $a
    | if ($a | type) == "array" then "[" + ([$a[] | tostring | if test("[\\s\"'|;&]") then tojson else . end] | join(" ")) + "]" else .arr end);

def _protect_escaped_spaces:
  explode as $c
  | length as $n
  | {i: 0, bs: 0, stack: [], out: []}
  | until(.i >= $n;
      $c[.i] as $ch
      | if $ch == 92 then .bs += 1 | .out += [92] | .i += 1
        elif $ch == 34 and .bs > 0 then
          .bs as $b
          | (if (.stack | length) > 0 and .stack[-1] == $b then .stack = .stack[:-1]
             elif (.stack | length) == 0 or $b > .stack[-1] then .stack += [$b]
             else . end)
          | .bs = 0 | .out += [34] | .i += 1
        elif $ch == 32 and any(.stack[]; . >= 2) then .bs = 0 | .out += [1] | .i += 1
        else .bs = 0 | .out += [$ch] | .i += 1 end)
  | .out | implode;

def redact_cli_flags:
  _argv_arrays | _protect_escaped_spaces
  |
  def flush:
    if (.semi | length) > 0 then .out += .semi | .semi = [] | .cmd = null | .expect = null | .cookie = false
    else . end;
  def next_expect($w):
    if $w == "--cookie" or (.cmd == "curl" and $w == "-b") then "cookie"
    elif ($w | test("^(?:-[uU]|--(?:proxy-)?user)$")) then "user"
    elif (.cmd == "p_secret" and $w == "-p") or (.cmd == "redis-cli" and $w == "-a") then "secret"
    elif ($w | test("^(?:--[a-z][a-z0-9-]*|-(?:password|storepass|keypass))$")) and ($w | _bool_cred_flag | not) and ($w | test(_keyword)) then "secret"
    else null end;
  def redact_embedded:
    def inner($q): .e as $e | .b | if (test("[ \t]")) and (contains("-")) then $q + redact_cli_flags + $e else $q + . + $e end;
    gsub("\"(?<b>(?:\\\\[\\s\\S]|[^\"\\\\])+)(?<e>\"|\\z)"; inner("\""))
    | gsub("'(?<b>[^']+)(?<e>'|\\z)"; inner("'"))
    | gsub("`(?<b>(?:\\\\[\\s\\S]|[^`\\\\])+)(?<e>`|\\z)"; inner("`"))
    | gsub("\\$\\((?<b>[^)\\r\\n]+)(?<e>\\)|\\z)"; inner("$("));
  def handle_word($w):
    if .expect != null then
      if .expect == "user" then
        if ($w | contains(":")) then .out += ["[REDACTED:user-credentials]"] | .expect = null
        else .expect = null | handle_word($w) end
      elif .expect == "cookie" then
        .out += ["[REDACTED:cookie]"] | .expect = next_expect($w) | .cookie = (.expect == null)
      else
        .out += ["[REDACTED:secret]"] | .expect = next_expect($w)
      end
    else
      ($w | sub("^[A-Za-z_][A-Za-z0-9_]*="; "") | sub("^\\$\\("; "") | sub("^[[(]+"; "") | sub("^[\"']"; "") | sub("[\"']$"; "") | sub("^.*/"; "")) as $base
      | (if ($w | contains("://")) or .cmd != null then .
         elif $base == "curl" then .cmd = "curl"
         elif ($base | test("^(?:mysql\\w*|mariadb\\w*|sshpass|login)$")) then .cmd = "p_secret"
         elif $base == "redis-cli" then .cmd = "redis-cli"
         else . end)
      | if ($w | _bool_cred_flag) then .out += [$w]
        elif $w == "--cookie" then .out += [$w] | .expect = "cookie"
        elif ($w | test("^--cookie=.+")) then .out += ["--cookie=[REDACTED:cookie]"] | .cookie = true
        elif .cmd == "curl" and ($w | test("^-[A-Za-z]*b$")) then .out += [$w] | .expect = "cookie"
        elif .cmd == "curl" and ($w | test("^-[A-Za-z]*b.+")) then
          .out += [($w | capture("^(?<f>-[A-Za-z]*b)") | "\(.f) [REDACTED:cookie]")] | .cookie = true
        elif .cmd == "p_secret" and $w == "-p" then .out += [$w] | .expect = "secret"
        elif .cmd == "p_secret" and ($w | test("^-p.+")) then .out += ["-p [REDACTED:secret]"]
        elif .cmd == "redis-cli" and $w == "-a" then .out += [$w] | .expect = "secret"
        elif .cmd == "redis-cli" and ($w | test("^-a.+")) then .out += ["-a [REDACTED:secret]"]
        elif ($w | test("^(?:-[A-Za-z]*[uU]|--(?:proxy-)?user)$")) then .out += [$w] | .expect = "user"
        elif ($w | test("^--(?:proxy-)?user=.*:")) then
          .out += [($w | sub("=.*$"; "=[REDACTED:user-credentials]"))]
        elif ($w | test("^-[A-Za-z]*[uU].*:")) then
          .out += [($w | capture("^(?<f>-[A-Za-z]*[uU])") | "\(.f) [REDACTED:user-credentials]")]
        elif ($w | test("^-{1,2}[A-Za-z0-9_-]+=.+")) then
          ($w | capture("^(?<f>-{1,2}[A-Za-z0-9_-]+)=(?<v>[\\s\\S]+)$")) as $m
          | if ($m.f | _bool_cred_flag | not) and ($m.f | test(_keyword; "i")) then .out += ["\($m.f)=[REDACTED:secret]"]
            else .out += [$w | redact_embedded] end
        elif ($w | test("^-{1,2}[A-Za-z0-9_-]+$")) and ($w | test(_keyword; "i")) then
          .out += [$w] | .expect = "secret"
        else .out += [$w | redact_embedded] end
    end;
  _cli_tokens as $ts
  | reduce range(0; $ts | length) as $i ({out: [], cmd: null, expect: null, cookie: false, semi: [], nl: false}; $ts[$i] as $t |
    if .nl and $t.k != "ws" then .expect = null | .nl = false else . end
    | if $t.k == "sep" then
      (.out | join("")) as $prev
      | if $t.v == "&" and ((($prev | test("[^\\s]$")) and (($prev | test("[\\s;&|]$")) | not)) or (($ts[$i + 1].v // "") | startswith(">"))) then
          .out += ["&"]
        elif .cookie and $t.v == ";" and (.semi | length) == 0 then .semi = [$t.v]
        elif .expect != null and ($t.v | test("^[\\r\\n]+$")) then
          flush | .out += [$t.v] | .cmd = null | .cookie = false | .nl = true
        else flush | .out += [$t.v] | .cmd = null | .expect = null | .cookie = false end
    elif $t.k == "ws" then
      (if .nl then (if ($t.v | test("^[ \\t]+$")) then . else .expect = null end) | .nl = false else . end)
      | if (.semi | length) > 0 then .semi += [$t.v]
      else .out += [$t.v] | .cookie = false end
    else
      if (.semi | length) > 0 then
        if ($t.v | test("^[\\w.-]+=")) then .semi = [] | .cookie = true
        else flush | handle_word($t.v) end
      else handle_word($t.v) end
    end)
  | (if (.semi | length) > 0 then .out += .semi else . end)
  | .out | join("") | (explode | map(if . == 1 then 32 else . end) | implode);

def redact:
  gsub("-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\\s\\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|\\z)"; "[REDACTED:private-key]")
  # The end of a key whose start was cut off by a byte or line cap.
  | gsub("\\A[\\s\\S]*-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----"; "[REDACTED:private-key]")
  | gsub("https?://(?:hooks\\.slack\\.com|(?:[a-z]+\\.)?discord(?:app)?\\.com/api/webhooks|[a-z0-9.-]+\\.webhook\\.office\\.com)/[^\\s\"'`<>]+"; "[REDACTED:webhook-url]"; "i")

  | gsub("(?<f>(?:^|[\\s\"'`(,;])-{1,2}[A-Za-z0-9-]*[ \\t]+)(?<v>\\\\+\"(?:[^\"\\r\\n]|\\\\\")*?\\\\+\")";
    if (.f | test("token|pass|secret|key|cookie|auth|pwd|cred|user"; "i")) and (.v | explode | any(. == 32 or . == 9 or . == 1)) then .f + "[REDACTED:secret]" else .f + .v end)
  | redact_cli_flags
  | gsub("(?<h>(?:proxy-)?authorization|(?:set-)?cookies?)(?<k>\\\\*[\"'`]?\\]?\\s*[:=])\\s*(?:[^\\r\\n]*[(\\[{][ \\t]*\\r?\\n[\\s\\S]*|[^\\r\\n]+)"; "\(.h)\(.k) [REDACTED:auth-header]"; "i")
  | gsub("(?<h>(?:(?:proxy-)?authorization|(?:set-)?cookies?)\\\\*[\"'`]\\s*,)\\s*" + _value; "\(.h) [REDACTED:auth-header]"; "i")
  | gsub("(?<h>\\bcookies?\\b[^\\n=]{0,24}?\\s[\"'`]?)[\\w.-]+=[^\\s;\"'`]+" + _pairs; "\(.h)[REDACTED:cookie]"; "i")
  | gsub("(?<k>(?:[?&]|&amp;|\\\\u0026)key=)[^\\s&#\"'`<>\\\\]+"; "\(.k)[REDACTED:secret]"; "i")
  | gsub("(?<s>[a-z][a-z0-9+.-]*://)(?:[^\\s\"/@:]*:[^\\s\"]*|[^\\s\"/@:]{8,})@"; "\(.s)[REDACTED:url-credentials]@"; "i")
  | gsub("\\bbearer\\s+[A-Za-z0-9._~+/=-]{8,}"; "Bearer [REDACTED:token]"; "i")
  | gsub("\\bbasic\\s+[A-Za-z0-9+/=_-]{12,}"; "Basic [REDACTED:token]"; "i")
  | gsub("eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}(?:\\.[A-Za-z0-9_-]*)?"; "[REDACTED:jwt]")
  | gsub("(?<![A-Za-z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}"; "[REDACTED:aws-key]")
  | gsub("AIza[0-9A-Za-z_-]{30,}|GOCSPX-[0-9A-Za-z_-]{10,}|(?<![A-Za-z0-9])ya29\\.[0-9A-Za-z._-]{10,}"; "[REDACTED:google-credential]")
  | gsub("(?<![A-Za-z0-9])(?:sk|pk|rk)[-_][A-Za-z0-9_-]{16,}"; "[REDACTED:api-key]")
  | gsub("(?<![A-Za-z0-9])(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{16,}"; "[REDACTED:github-token]")
  | gsub("(?<![A-Za-z0-9])gl(?:pat|dt|rt|ptt|cbt|soat)-[A-Za-z0-9_.-]{10,}"; "[REDACTED:gitlab-token]")
  | gsub("(?<![A-Za-z0-9])(?:npm_|hf_)[A-Za-z0-9]{20,}|(?<![A-Za-z0-9])(?:pypi-|dop_v1_|shp(?:at|ss|ca)_|whsec_|lin_api_|dapi)[A-Za-z0-9_-]{20,}|(?<![A-Za-z0-9])SG\\.[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}"; "[REDACTED:vendor-token]")
  | gsub("(?<![A-Za-z0-9])(?:xox[a-z]|xapp|xwfp)-[A-Za-z0-9-]{10,}"; "[REDACTED:chat-token]")
  | gsub("(?<k><(?!/)[^<>\\s]*?" + _keyword + "[^<>]*>)[^<]+"; "\(.k)[REDACTED:secret]"; "i")
  | gsub("(?<k>\\bconfigure\\s+set\\s+\\S+\\s+)" + _value; "\(.k)[REDACTED:secret]"; "i")
  | gsub("(?<f>\\blogin\\s+\\S+\\s+password)\\s+\\S+"; "\(.f) [REDACTED:secret]"; "i")
  | gsub("(?<k>" + _keyword + "\\\\*[\"'`]?\\]?\\s*(?::\\s*[A-Za-z_][\\w.\\[\\]| ]{0,40}?=(?!=)|:=|=>|->|={1,3}|:)\\s*)" + _marker_only
      + "(?:[|>][+-]?[ \\t]*\\r?\\n(?:[ \\t]+[^\\n]*(?:\\n|\\z))+|" + _value + ")"; "\(.k)[REDACTED:secret]"; "i")
  | gsub("(?<k>(?:" + _keyword + "|identified\\s+by)\\s+(?:(?:is|was|are)\\s+(?:now\\s+|still\\s+)?)?)(?=\\\\*[\"'`])" + _marker_only + _value; "\(.k)[REDACTED:secret]"; "i")
  | gsub("(?<k>" + _keyword + "\\s+(?:is|was)\\s+(?:now\\s+|still\\s+)?)" + _marker_only + _value; "\(.k)[REDACTED:secret]"; "i")
  | gsub("(?<![A-Za-z0-9._%+-])(?!git@)[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}"; "[REDACTED:email]")
  | gsub("(?<![\\w-])\\d{3}-\\d{2}-\\d{4}(?![\\w-])|(?<![\\w+])\\+\\d[\\d ().-]{8,}\\d"; "[REDACTED:pii]")
  | gsub("(?<![A-Za-z0-9])[A-Fa-f0-9]{32,}(?![A-Za-z0-9])"; "[REDACTED:opaque]")
  | gsub("(?<![A-Za-z0-9/+=])(?=[A-Za-z0-9/+=]*[0-9])(?=[A-Za-z0-9/+=]*[a-z])(?=[A-Za-z0-9/+=]*[A-Z])[A-Za-z0-9/+=]{40}(?![A-Za-z0-9/+=])"; "[REDACTED:opaque]")
  | gsub("(?<![A-Za-z0-9+_=-])(?=[A-Za-z0-9+_=-]*[0-9])(?=[A-Za-z0-9+_=-]*[a-z])(?=[A-Za-z0-9+_=-]*[A-Z])[A-Za-z0-9+_=-]{24,}"; "[REDACTED:opaque]");

# Blocks a person pasted or a harness injected: dropped before redaction, never quoted.
def strip_blocks:
  gsub("<system-reminder>[\\s\\S]*?(?:</system-reminder>|\\z)"; "")
  | gsub("<pasted_content[\\s\\S]*?(?:</pasted_content[^>]*>|\\z)"; "[pasted block omitted]")
  | gsub("(?<fence>```+|~~~+)[\\s\\S]*?(?:\\k<fence>|\\z)"; "[code block omitted]")
  | gsub("<<-?\\s*\\\\?[\"']?(?<tag>\\w+)[\"']?[^\\n]*\\n[\\s\\S]*?(?:\\n[ \\t]*\\k<tag>(?!\\w)|\\z)"; "[heredoc omitted]");
def strip_env_lines:
  [split("\n")[] | if test("^\\s*(?:export\\s+|set\\s+)?[A-Za-z_][A-Za-z0-9_.]*\\s*=\\s*\\S") then "[env line omitted]" else . end] | join("\n");

# True when redacted text still looks like it carries a credential the patterns could not isolate.
def unsafe:
  gsub("\\[REDACTED:[a-z-]+\\]"; " ")
  | test("-----BEGIN|password-stdin|--with-token|chpasswd|\\bsecrets?\\s+(?:set|put)\\b|\\bsudo\\s+-\\w*S\\b")
    or test("(?:passw(?:or)?d|passphrase|secret|credential|(?:api|access|private)[ _-]?key)[^\\n]{0,40}?(?<=\\s)(?=\\S*[0-9])(?=\\S*[A-Za-z])\\S{8,}"; "i");

# {text} or {withheld: reason}. $kind: "user", "command" or "output".
def safe_excerpt($kind; $n):
  strip_blocks
  | if (length > 4000 or (split("\n") | length) > 20) and $kind != "output" then {withheld: "large-inline-block"}
    else .[0:4000]
      | redact
      | (if $kind == "command" then . else strip_env_lines end)
      | if unsafe then {withheld: "possible-unredacted-credential"}
        else {text: ([split("\n")[] | rtrimstr("\r") | select(test("\\S"))] | (if $kind == "output" then .[0:5] else . end) | join(" ⏎ ") | .[0:$n])} end
    end;
