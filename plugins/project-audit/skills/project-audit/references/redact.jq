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
def _gap: "(?:\\s|\\\\\\r?\\n)+";
def _pairs: "(?:;\\s*[\\w.-]+=[^\\s;\"'`]*)*";
def _marker_only: "(?!\\\\*[\"'`]?\\[REDACTED:[a-z-]+\\](?:[\\s\"'`\\\\,;)}\\]&]|\\z))";

def redact:
  gsub("-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\\s\\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|\\z)"; "[REDACTED:private-key]")
  # The end of a key whose start was cut off by a byte or line cap.
  | gsub("\\A[\\s\\S]*-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----"; "[REDACTED:private-key]")
  | gsub("https?://(?:hooks\\.slack\\.com|(?:[a-z]+\\.)?discord(?:app)?\\.com/api/webhooks|[a-z0-9.-]+\\.webhook\\.office\\.com)/[^\\s\"'`<>]+"; "[REDACTED:webhook-url]"; "i")
  | gsub("(?<h>(?:proxy-)?authorization|(?:set-)?cookies?)(?<k>\\\\*[\"'`]?\\]?\\s*[:=])\\s*(?:[^\\r\\n]*[(\\[{][ \\t]*\\r?\\n[\\s\\S]*|[^\\r\\n]+)"; "\(.h)\(.k) [REDACTED:auth-header]"; "i")
  | gsub("(?<h>(?:(?:proxy-)?authorization|(?:set-)?cookies?)\\\\*[\"'`]\\s*,)\\s*" + _value; "\(.h) [REDACTED:auth-header]"; "i")
  | gsub("(?<f>(?<![\\w-])--cookie|\\bcurl\\b[\\s\\S]*?\\s-b)(?:" + _gap + "|(?=[^\\s=-]))" + _value + _pairs; "\(.f) [REDACTED:cookie]")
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
  | gsub("(?<f>(?:(?<=[\\s\"'`(\\[,=])|\\A)-{1,2}[\\w-]*?" + _keyword + ")" + _gap + "(?!--[\\w-]*" + _keyword + ")(?!-[A-Za-z]*[uU]\\b)(?!-b\\b)" + "(?!--?(?:proxy-)?user\\b)" + "(?!--?[A-Za-z]*[uU]\\b)" + "(?!--cookie\\b)" + _marker_only + "(?:-[A-Za-z]{1,6}" + _gap + ")*" + _value; "\(.f) [REDACTED:secret]"; "i")
  | gsub("(?<f>(?<![\\w-])(?:-[A-Za-z]*[uU]|--(?:proxy-)?user))(?:=|" + _gap + ")?(?=\\\\*[\"'][^\\n]*:|[^\\s\"':]*:\\S)" + _value; "\(.f) [REDACTED:user-credentials]")
  | gsub("(?<f>\\b(?:mysql\\w*|mariadb\\w*|sshpass|login)\\b[^\\n|;&]*?\\s-p)\\s*" + _value; "\(.f) [REDACTED:secret]")
  | gsub("(?<f>\\bredis-cli\\b[^\\n|;&]*?\\s-a)" + _gap + _value; "\(.f) [REDACTED:secret]")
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
