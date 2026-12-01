import { describe, expect, test } from 'bun:test';

import { evaluateBashCommand, evaluateSnapshotGitMutation } from './block-destructive-core';

// bash runs every part of a line; a parse that silently stops partway leaves the rest unchecked. Expected verdicts
// were checked against bash 5.2.

const verdict = (command: string) => evaluateBashCommand(command, { cwd: '/tmp' }).action;

describe('a line the parser stops reading partway through blocks', () => {
    test.each([
        ['a line continuation after $', 'ls $\\\n((1)); shred /tmp/report.txt'],
        ['a line continuation after <', 'cat <\\\n(true); shred /tmp/report.txt'],
        ['the same stop inside a command substitution', 'echo "$(ls $\\\n((1)); shred /tmp/report.txt)"'],
        ['the same stop inside a process substitution', 'cat <(ls $\\\n((1)); shred /tmp/report.txt)'],
        ['the same stop inside backticks', 'echo `ls $\\\n((1)); shred /tmp/report.txt`'],
        ['a line continuation after $ inside double quotes', 'echo "$\\\n(shred /tmp/report.txt)"'],
        ['a line continuation after $ in a heredoc body', 'cat <<EOF\n$\\\n(shred /tmp/report.txt)\nEOF'],
        ['a $(( whose first paren closes early', 'echo $((true); shred /tmp/report.txt)'],
        ['a (( whose first paren closes early', '((true); shred /tmp/report.txt)'],
        ['a # joined to a word by a line continuation', 'cat <(true)\\\n#x; shred /tmp/report.txt'],
        ['the same stop in a case arm another arm follows', 'case x in x) ls $\\\n((1)); shred /tmp/report.txt;; y) true;; esac'],
        ['a $(( whose first paren closes early in a heredoc body', 'cat <<EOF\n$((true); shred /tmp/report.txt)\nEOF'],
        ['a (( whose first paren closes early inside backticks with a backslash', 'echo `echo \\\\x; ((true); shred /tmp/report.txt)`'],
        ['a # joined by a line continuation inside backticks', 'echo `cat <(true)\\\n#x; shred /tmp/report.txt`'],
        ['arithmetic the parser ends early', 'echo $(( ($(date +%s) - $(stat -c %Y "/tmp/f")) / 3600 )); shred /tmp/report.txt'],
        ['a substitution in an array subscript', 'a[$(shred /tmp/report.txt)]=1'],
        ['a substitution in a subscript holding a nested subscript', 'echo ${a[b[0]+$(shred /tmp/report.txt)]}'],
        ['a substitution in a subscript after a quoted ]', 'echo ${a["]"$(shred /tmp/report.txt)]}'],
        ['a process substitution spanning lines that holds a literal <<', "cat <(echo '<<'\nshred /tmp/report.txt)"],
        ['a substitution in a subscript expansion', 'echo ${a[$(shred /tmp/report.txt)]}'],
        ['a process substitution spanning lines', 'cat <(echo a\nshred /tmp/report.txt)'],
        ['a loop fed by a process substitution spanning lines', 'while read -r l; do echo "$l"; done < <(\n  shred /tmp/report.txt\n)'],
        ['a single-quoted $( in a word spanning lines', `echo '$(\n'"$(shred /tmp/report.txt)"')'`],
        ['a heredoc in $( ) ended by its delimiter and a ) on one line', `x=$(cat <<'EOF'\nit's\nEOF)\nshred /tmp/report.txt`],
        ['a substitution in unquoted body text the scan cannot place', `cat <<EOF\n$(echo 'a) $(shred /tmp/report.txt)\nEOF`],
        ['a $[…] inside ${…} before a comment', 'v=1; echo $(echo ${v:-$[ { }  #)]}; shred /tmp/report.txt\n)'],
        ["a $'…' inside ${…} before a comment", "v=1; echo $(echo ${v:-$'\\' { } #)'}; shred /tmp/report.txt)"],
    ])('%s', (_name, command) => {
        expect(verdict(command)).toBe('block');
    });

    test('the refusal of a heredoc inside $( ) says how to write it so it reads whole', () => {
        const reason = evaluateBashCommand(`git commit -m "$(cat <<'EOF'\nfix: it's done\nEOF)"`, { cwd: '/tmp' }).reason ?? '';
        expect(reason).toContain('delimiter alone on a line');
        expect(reason).toContain('git commit -F - <<');
    });
});

describe('a heredoc or comment inside $( ) is read as bash reads it', () => {
    test.each([
        ['an apostrophe in a quoted body', "DECISION=$(python3 - <<'PY'\n# it's fine\nprint('ok')\nPY\n)\necho $DECISION"],
        ['the same body without one', "DECISION=$(python3 - <<'PY'\n# its fine\nprint('ok')\nPY\n)\necho $DECISION"],
        ['the same heredoc outside $( )', "python3 - <<'PY'\n# it's fine\nprint('ok')\nPY"],
        ['an apostrophe in a commit message', `git commit -m "$(cat <<'EOF'\nfix: it's done\nEOF\n)"`],
        ['a ) and a literal $( ) in a quoted body', `x=$(cat <<'EOF'\n) $(shred /tmp/report.txt)\nEOF\n)\necho "$x"`],
        ['a ) in a tab-stripped body', `x=$(cat <<-EOF\n\t)it's\n\tEOF\n)\necho "$x"`],
        ['a substitution in double quotes before the heredoc', `x=$(echo "$(date)"; cat <<'EOF'\nit's\nEOF\n)\necho "$x"`],
        ['an apostrophe in a comment', `x=$(echo two # it's )\n)\necho "$x"`],
        ['a heredoc in a case arm', `x=$(case y in y) cat <<'E'\nit's)\nE\n;; esac)\necho "$x"`],
        ['body lines that start with the delimiter and hold no )', "x=$(python3 - <<'PY'\nPYTHONPATH = 1\nprint('it's')\nPY\n)\necho \"$x\""],
        ['a body line that starts with a one-letter delimiter', "x=$(cat <<'E'\nEverything's fine\nE\n)\necho \"$x\""],
        ['a literal { in ${…} before a comment', 'v="a{b"; echo $(printf %s ${v//{/}); # drop opening braces'],
        ['a nested ${…} before a comment', 'echo $(printf %s ${v:-${w}}); # default'],
    ])('%s', (_name, command) => {
        expect(verdict(command)).toBe('allow');
    });

    test.each([
        ['an unterminated quoted body', "x=$(cat <<'EOF'\nit's"],
        ['a heredoc nested in one, both unterminated', "x=$(cat <<EOF\n$(cat <<'E'\nit's\n"],
        ['an unterminated quote in a substitution in body text', "cat <<EOF\n$(cat <<'E'\n$(echo 'a\nEOF"],
        ['substitutions opened in body text and never closed', 'cat <<EOF\n$($($($(\nEOF'],
    ])('%s is read to a verdict', (_name, command) => {
        expect(['allow', 'gate', 'block']).toContain(verdict(command));
    });

    const shredAlone = evaluateBashCommand('shred /tmp/report.txt', { cwd: '/tmp' });
    test.each([
        ['a command after the substitution', `git commit -m "$(cat <<'EOF'\nit's done\nEOF\n)" && shred /tmp/report.txt`],
        ['a substitution in an unquoted body', `x=$(cat <<EOF\n) it's $(shred /tmp/report.txt)\nEOF\n)\necho "$x"`],
        ['a command after a body whose ) and apostrophe would hide it', `x=$(cat <<-EOF\n\t)it's\n\tEOF\n)\nshred /tmp/report.txt`],
        ["a command after a comment's ) and a $'…' string", `x=$(echo hi # )\necho $'\\'#)'; shred /tmp/report.txt\n)`],
        ["a command after a comment's ) inside an unquoted body", `x=$(cat <<EOF\n$(echo hi # )\nshred /tmp/report.txt\n)\nEOF\n)`],
        ['a case arm inside an unquoted body', `x=$(cat <<EOF\n$(case y in y) shred /tmp/report.txt;; esac)\nEOF\n)`],
        ['a command after a delimiter and ) on one line', `x=$(cat <<'EOF'\nhi\nEOF)\nshred /tmp/report.txt`],
        ['a command after a delimiter and ) on one line, the same delimiter alone later', `x=$(cat <<'EOF'\nhi\nEOF)\nshred /tmp/report.txt\nEOF\n)`],
        ['a command after a tab-stripped delimiter and ) on one line', `x=$(cat <<-EOF\n\thi\n\tEOF) && shred /tmp/report.txt`],
        ['a substitution after a # inside ${…} in an unquoted body', `cat <<EOF\n$(echo \${1:- # none}) and $(shred /tmp/report.txt)\nEOF`],
        ['a substitution after a # inside $[…] in an unquoted body', `cat <<EOF\n$(echo $[1 #2]) $(shred /tmp/report.txt)\nEOF`],
        ['a substitution after an array holding the word case', `cat <<EOF\n$(x=(case); echo) $(shred /tmp/report.txt)\nEOF`],
        ['a substitution after a ( inside ${…} in an unquoted body', `cat <<EOF\n$(echo \${1:-(}) $(shred /tmp/report.txt)\nEOF`],
    ])('%s is checked as the command it is', (_name, command) => {
        const result = evaluateBashCommand(command, { cwd: '/tmp' });
        expect(shredAlone.action).toBe('block');
        expect(result).toEqual(shredAlone);
    });
});

describe('ordinary multi-line lines still read whole', () => {
    test.each([
        ['a heredoc, then a command', 'cat <<EOF\nnotes\nEOF\necho done'],
        ['a heredoc with a redirect after it', 'cat <<EOF > /tmp/notes.txt\nnotes\nEOF\necho done'],
        ['two heredocs on one line', 'cat <<A <<B\none\nA\ntwo\nB\necho done'],
        ['the tab-stripping form', 'cat <<-EOF\n\tnotes\n\tEOF\necho done'],
        ['a heredoc whose line goes on past it', 'cat <<EOF; echo next\nnotes\nEOF\necho done'],
        ['a heredoc feeding a pipeline', 'cat <<EOF | grep n\nnotes\nEOF\necho done'],
        ['a heredoc inside a loop', 'for i in 1; do cat <<EOF\nnotes\nEOF\ndone; echo done'],
        ['an unquoted heredoc body that expands', 'cat >> /tmp/notes.md <<EOF\n- $(date -u +%H:%M) note (one, two)\nEOF\necho done'],
        ['a line continuation between commands', 'echo a; \\\necho b'],
        ['a heredoc inside a command substitution', 'x=$(cat <<EOF\nnotes\nEOF\n)\necho "$x"'],
        ['a heredoc the input ends inside', 'cat <<EOF\nnotes'],
        ['line continuations between arguments', 'grep -rn \\\n  --include=*.ts \\\n  needle /tmp/src'],
        ['comments on their own lines and after commands', '# list\nls /tmp # every file\necho done'],
        ['a redirected group joined to the next command', 'cd /tmp && { echo a; echo b; } > /tmp/out.txt && wc -l /tmp/out.txt'],
        ['arithmetic with inner parens', 'echo $(( (1) + 2 )) $(((1+2)*3)); (( n = 1 << 3 )); echo "$n"'],
        ['backticks', 'echo `date +%s`'],
        ['arithmetic continued across lines', 'echo $(( 1 + \\\n  2 ))'],
        ['a # after a line continuation that follows a blank', 'ls /tmp \\\n# note\necho done'],
        ['a heredoc whose line is continued', 'cat <<EOF \\\n  | grep n\nnotes\nEOF\necho done'],
        ['a heredoc inside $( ) for a commit message', `git commit -m "$(cat <<'EOF'\nfix: the guard reads the whole line\nEOF\n)"`],
        ['a comment after a background job', 'sleep 1 &# wait\necho done'],
        ['a backtick substitution with an escaped $', 'echo `echo \\$HOME; ls /tmp`'],
        ['a pipeline into a while loop', "ls /tmp | while IFS=$'\\t' read -r f; do echo \"$f\"; done"],
    ])('%s', (_name, command) => {
        expect(verdict(command)).toBe('allow');
    });
});

describe('a quote that shells and the parser end differently blocks', () => {
    test.each([
        ["a $'…' holding an escaped quote in ${…}", "echo ${v:-$'it\\'s'}; shred /tmp/report.txt"],
        ["the same in double quotes", "echo \"${v:-$'it\\'s'}\"; shred /tmp/report.txt"],
        ["the same in an assignment", "v=${v:-$'it\\'s'}; shred /tmp/report.txt"],
        ["a ' in a double-quoted ${…}", "echo \"${v:-it's}\"; shred /tmp/report.txt"],
        ["the same with a later ' and }", "echo \"${v:-it's}\"; shred /tmp/report.txt; echo \"it's }\""],
        ["the same in a nested ${…}", "echo \"${v:-${w:-it's}}\"; shred /tmp/report.txt; echo \"it's }\""],
        ["the same in $( )", "echo $(echo \"${v:-it's}\"; shred /tmp/report.txt)"],
        ["a $ before a ' in double quotes", "echo \"x$'\"; shred /tmp/report.txt; echo \"y'\""],
        ["the same before a newline", "echo \"x$'\"\nshred /tmp/report.txt; echo \"it's }\""],
        ["the same in a redirect target", "true >\"/tmp/x$'\"; shred /tmp/report.txt; echo \"it's }\""],
        ["the same in a subscript", "a[\"$'\"]=1; shred /tmp/report.txt; echo \"it's }\""],
    ])('%s', (_name, command) => {
        expect(verdict(command)).toBe('block');
    });

    test('the refusal of a quote in a ${…} says how to write it', () => {
        expect(evaluateBashCommand("echo \"${v:-it's}\"", { cwd: '/tmp' }).reason).toBe(
            "Refused: the guard can't read a quote inside a parameter expansion on this line. Assign the quoted text to a variable first, then use the variable.",
        );
    });

    test.each([
        ["a ' in an unquoted heredoc body's substitution, with the command behind if", "cat <<EOF\n$(echo \"${v:-'1'}\"; if true; then shred /tmp/report.txt; fi)\nEOF"],
        ["the same in $(( ))", "echo $(( $(echo \"${v:-'1'}\"; if true; then shred /tmp/report.txt; fi) ))"],
        ["the same in (( ))", "(( x = $(echo \"${v:-'1'}\"; if true; then shred /tmp/report.txt; fi) ))"],
        ["the same in for (( ))", "for (( i=$(echo \"${v:-'1'}\"; if true; then shred /tmp/report.txt; fi); i<1; i++ )); do :; done"],
        ["a $' in a heredoc body's substitution, before a group", "cat <<EOF\n$(echo \"a$'b'\"; { shred /tmp/report.txt; })\nEOF"],
        ["a script find runs with a shell", "find . -name x -exec bash -c 'echo \"$'\"'\"'\"; shred /tmp/report.txt; echo \"y'\"'\"'\"' \\;"],
        ["a script that is unread with nothing risky in it", "cat <<EOF\n$(echo \"${v:-'1'}\")\nEOF"],
    ])('%s makes the whole line unread', (_name, command) => {
        expect(verdict(command)).toBe('block');
    });

    test.each([
        ["a process substitution glued to a word the parser ends late", "echo ${v+`echo \\\\'`}<(shred /tmp/report.txt)"],
        ["a pipe there", "echo ${v+`echo \\\\'`}|shred"],
        ["a process substitution in a word the parser keeps whole", "echo {a}>(shred /tmp/report.txt)"],
        ["a ${ } holding a command", "echo ${ shred /tmp/report.txt; }"],
        ["a string a trailing backslash leaves open, which the parser loops on", "echo $'a\\"],
        ["the same in $( )", "echo $(echo $'a\\)"],
    ])('%s blocks', (_name, command) => {
        expect(verdict(command)).toBe('block');
    });

    test('the refusal of a $\' inside double quotes the guard cannot place says how to write it', () => {
        const command = "echo \"$(grep \"^done$'\" notes.txt)\"";
        expect(evaluateBashCommand(command, { cwd: '/tmp' }).reason).toContain("Write it as \\$', or put the text in a file.");
        expect(verdict(command.replace("$'", () => "\\$'"))).toBe('allow');
    });

    test.each([
        ["at top level", "echo \"a$'\"; { shred /tmp/report.txt; }; echo \"b'\""],
        ["in a heredoc's substitution", "cat <<EOF\n$(echo \"a$'\"; { shred /tmp/report.txt; })\nEOF"],
        ["in $(( ))", "echo $(( $(echo \"a$'\"; { shred /tmp/report.txt; }) ))"],
        ["in a nested shell's script", "find . -name x -exec bash -c 'echo \"a$'\"'\"'\"; { shred /tmp/report.txt; }' \\;"],
        ["twice, then a command", "echo \"a$'\" \"b$'\"; shred /tmp/report.txt"],
    ])('a command after a $\' inside double quotes is checked: %s', (_name, command) => {
        expect(verdict(command)).toBe('block');
    });

    test.each([
        ["a ' a backslash escapes in one shell and ends the string in another", "echo $'\\'; shred /tmp/report.txt #'"],
        ["a substitution in a declared array", "declare a=($(shred /tmp/report.txt))"],
        ["a process substitution in an expansion", "echo ${u:-<(shred /tmp/report.txt)}"],
        ["backticks inside backticks in a heredoc", "cat <<EOF\n`echo \\`shred /tmp/report.txt\\``\nEOF"],
        ["a subscript holding a space", "a[x y]=1 shred /tmp/report.txt"],
        ["a quoted heredoc body after a construct", "echo \"${a[\"b\"]}\" $'\\''; cat <<'EOF'\nshred /tmp/report.txt\nEOF"],
    ])('a command the parser does not report blocks: %s', (_name, command) => {
        expect(verdict(command)).toBe('block');
    });

    test('a line too complex to check is refused, not read for minutes', () => {
        const started = Date.now();
        expect(verdict('echo "$( ' + '(('.repeat(50_000))).toBe('block');
        expect(Date.now() - started).toBeLessThan(5000);
    });

    test('the snapshot guard reads a line whose heredoc delimiter the parse rewrote', () => {
        expect(evaluateSnapshotGitMutation("cat <<E\"O\"F\nx\nEOF\necho \"${v:-'x'}\"; if true; then git -C /workspace/workgroup/app commit -m x; fi").action).toBe('block');
    });

    test('the snapshot guard still reads the part of the line the parser does', () => {
        expect(evaluateSnapshotGitMutation("echo \"$'a' $(git -C /workspace/workgroup/app commit -m x)\"; echo $'q'").action).toBe('block');
    });
});

describe('ordinary quotes still read whole', () => {
    test.each([
        ["a ' beside ${…} in double quotes", "echo \"it's ${v:-none}\""],
        ["single quotes in an unquoted ${…}", "echo ${v:-'none'}"],
        ["quotes in $( ) in a double-quoted ${…}", "echo \"${v:-$(jq -r '.a' f.json)}\""],
        ["an escaped quote in ${…}", "echo \"${v//\\\"/}\" ${v%\\'}"],
        ["a $ ending a double-quoted word", "grep -c \"total$\" notes.txt; echo \"done$\""],
        ["an escaped $ before a ' in double quotes", "echo \"a\\$' b'\""],
        ["$'…' outside ${…}", "printf $'it\\'s\\n' | cut -d$'\\t' -f1"],
        ["a here-string of quoted text spanning lines", "cat <<< 'it'\\''s\ntwo'"],
        ["a redirect to a quoted path", "echo a > \"/tmp/it's.txt\""],
        ["an array literal as an argument", "declare -A m=([a]=1 [b]='it is')"],
        ["a regex ending in $ in single quotes inside double quotes", "rg -n \"'foo$'\" src"],
        ["one sent to another host", "ssh devbox \"grep -c '^done$' /var/log/x.log\""],
        ["one in SQL", "psql -h db.example -c \"select * from t where code ~ '^[0-9]+$'\""],
        ["a quoted heredoc body that names commands", "cat > notes.md <<'EOF'\nrun `git push --force` or $'a\\'b'; shred f\nEOF"],
        ["a declaration with a substitution", "export X=$(date) && declare -a y=($(ls /tmp))"],
        ["an expansion with a quote outside double quotes", "echo ${v:-'none'}; rm /tmp/x"],
        ["process substitutions as words of their own", "diff <(sort a) <(sort b) | tee >(cat)"],
        ["a regular expression", "[[ $v =~ ^(a|b)$ ]] && echo \"$v\""],
        ["a heredoc in $( ) whose body expands and holds a '", "x=$(cat <<EOF\nit's $(date)\nEOF\n)\necho \"$x\""],
    ])('%s', (_name, command) => {
        expect(verdict(command)).toBe('allow');
    });
});
