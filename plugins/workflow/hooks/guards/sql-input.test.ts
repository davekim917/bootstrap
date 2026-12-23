import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { SQL_WRITE, evaluateBashCommand, extractCommands, sqlInputOf, sqlSkeleton } from './block-destructive-core';

/**
 * SQL FROM FILES. A SQL client's file input is read and scanned like an
 * argument, wherever the file is named: an option, a `<` redirect, a `cat`
 * piped in, or an include inside the SQL. A file too large to check gates.
 */

let dir = '';
beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'sql-input-test-'));
    writeFileSync(join(dir, 'bad.sql'), 'select 1;\ndrop table users;\n');
    writeFileSync(join(dir, 'ok.sql'), 'select 1;\n');
    writeFileSync(join(dir, 'safe.sql'), 'select 1;\n');
    writeFileSync(join(dir, 'huge.sql'), 'select 1;\n'.repeat(120_000));
    writeFileSync(join(dir, 'outer.sql'), `\\i ${join(dir, 'inner.sql')}\n`);
    writeFileSync(join(dir, 'inner.sql'), `\\i ${join(dir, 'bad.sql')}\n`);
    mkdirSync(join(dir, 'job'));
    writeFileSync(join(dir, 'job', 'outer.sql'), '\\ir drop.sql\n');
    writeFileSync(join(dir, 'job', 'drop.sql'), 'drop table users;\n');
    writeFileSync(join(dir, 'job', 'ok.sql'), 'select 1;\n');
    writeFileSync(join(dir, 'drop schema.sql'), 'drop schema s;\n');
    writeFileSync(join(dir, 'template.sql'), '<% action %> TABLE users;\n');
    writeFileSync(join(dir, 'include-template.sql'), '!source <% path %>\n');
    mkdirSync(join(dir, 'source'));
    writeFileSync(join(dir, 'source', 'only-here.sql'), 'drop table users;\n');
    writeFileSync(join(dir, 'meta-header.sql'), '\\set ON_ERROR_STOP on\ndrop table users;\n');
    writeFileSync(join(dir, 'quoted.sql'), `\\i '${join(dir, 'drop schema.sql')}'\n`);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// A destructive statement held only by the card every write takes would hide a broken destructive rule, so it reads apart.
const verdict = (command: string) => {
    const result = evaluateBashCommand(command, { cwd: dir });
    return result.action === 'gate' && result.reason?.includes(SQL_WRITE) && /\b(?:drop|delete|truncate)\b/i.test(command) ? 'held as a write only' : result.action;
};

describe('a destructive SQL file is gated however it reaches the client', () => {
    test.each([
        (d: string) => `snow sql -c example -f ${d}/bad.sql`,
        (d: string) => `snow sql -c example --filename=${d}/bad.sql`,
        (d: string) => `psql -h db.example -f ${d}/bad.sql`,
        (d: string) => `psql -h db.example < ${d}/bad.sql`,
        (d: string) => `cat ${d}/bad.sql | psql -h db.example`,
        (d: string) => `snow sql -c example -q "!source ${d}/bad.sql"`,
        (d: string) => `psql -h db.example -c "\\i ${d}/bad.sql"`,
        () => 'psql -h db.example -f bad.sql',
        (d: string) => `psql -h db.example -f ${d}/outer.sql`,
        (d: string) => `psql -h db.example -f ${d}/job/outer.sql`,
        (d: string) => `psql -h db.example -f ${d}/quoted.sql`,
        (d: string) => `psql -h db.example -f ${d}/meta-header.sql`,
        () => "psql -h db.example <<'SQL'\nselect 1 \\g\ndrop table users;\nSQL",
    ])('%#', (make) => {
        expect(verdict(make(dir))).toBe('gate');
    });
});

describe('a SQL file another program on the line writes first is refused with the way to run it', () => {
    test.each([
        ['output redirected into it', "sed 's/a/b/' bad.sql > ok.sql && psql -h db.example -f ok.sql"],
        ['output appended to it', 'python3 make_sql.py >> ok.sql; snow sql -c example -f ok.sql'],
        ['a copy over it', 'cp bad.sql ok.sql; psql -h db.example -f ok.sql'],
        ['a move over it, spelled another way', 'mv bad.sql ./job/../ok.sql; snow sql -c example -f ok.sql'],
        ['a copy into its directory', 'cp /srv/new/ok.sql job/; psql -h db.example -f job/ok.sql'],
        ['a copy into its directory with -t', 'cp -t job /srv/new/ok.sql; psql -h db.example -f job/ok.sql'],
        ['a directory copied over its directory', 'cp -r /srv/new/. job; psql -h db.example -f job/ok.sql'],
        ['files a glob names', 'cp /srv/new/*.sql job/; psql -h db.example -f job/ok.sql'],
        ['a path in a variable', 'F=ok.sql; cp bad.sql "$F"; snow sql -c example -f ok.sql'],
        ['a file in a directory moved into place', 'mv /srv/new/job .; psql -h db.example -f job/ok.sql'],
        ['a file read on stdin', 'python3 make_sql.py > ok.sql; psql -h db.example < ok.sql'],
        ['a file piped in', 'python3 make_sql.py > ok.sql; cat ok.sql | psql -h db.example'],
        ['a file the SQL includes', "python3 make_sql.py > ok.sql; psql -h db.example -c '\\i ok.sql'"],
    ])('%s', (_name, command) => {
        const result = evaluateBashCommand(command, { cwd: dir });
        expect(result.action).toBe('block');
        expect(result.reason).toContain('a file another program on the line writes first');
        expect(result.reason).toContain('Write the file in one call, then run it in the next with its path written out');
    });

    test.each([
        ['SQL that drops a table', 'snow sql -c example -q "drop table users" -f ok.sql'],
        ['SQL that sends data out', `snow sql -c example -q "copy into 's3://example-bucket/x/' from t" -f ok.sql`],
        ['a program the client runs', "psql -h db.example -c '\\! git push --force' -f ok.sql"],
        ['output that goes to a disk device', 'psql -h db.example -f ok.sql > /dev/sda'],
    ])('the refusal wins over the card for %s in the same step', (_name, step) => {
        expect(evaluateBashCommand(step, { cwd: dir }).action).toBe('gate');
        const result = evaluateBashCommand(`python3 make_sql.py > ok.sql; ${step}`, { cwd: dir });
        expect(result.action).toBe('block');
        expect(result.reason).toContain('Write the file in one call, then run it in the next');
    });

    test.each([
        ['a file the line writes out itself', "cat > ok.sql <<'EOF'\nselect 2;\nEOF\nsnow sql -c example -f ok.sql"],
        ['a file other programs only read', "head -5 ok.sql; sed -n '1,3p' ok.sql | wc -l; grep -c select ok.sql; psql -h db.example -f ok.sql"],
        ['a copy of it taken first', 'cp ok.sql ok.sql.bak; snow sql -c example -f ok.sql'],
        ['a directory copied beside it', 'cp -a /srv/new job/; psql -h db.example -f job/ok.sql'],
        ['files of another kind copied into its directory', 'cp *.csv "$D"/*.json job/; psql -h db.example -f job/ok.sql'],
        ['a file of the same name in another directory', 'cp /srv/new/ok.sql ok.sql; cd job && psql -h db.example -f ok.sql'],
        ['another file in its directory', 'cp /srv/new/notes.md job/; python3 plot.py > job/plot.csv; psql -h db.example -f job/ok.sql'],
        ['its own results, used by the next steps', 'snow sql -c example -f ok.sql --format json > out.json 2> out.err; jq length out.json > n.txt; cp out.json last.json; snow sql -c example -f safe.sql'],
        ['a write after the step', 'psql -h db.example -f ok.sql; python3 make_sql.py > ok.sql'],
    ])('%s runs as before', (_name, command) => {
        expect(verdict(command)).toBe('allow');
    });
});

describe('a read-only SQL file is not', () => {
    test.each([
        (d: string) => `snow sql -c example -f ${d}/ok.sql`,
        (d: string) => `psql -h db.example < ${d}/ok.sql`,
        (d: string) => `cat ${d}/ok.sql | psql -h db.example`,
    ])('%#', (make) => {
        expect(verdict(make(dir))).toBe('allow');
    });
});

test('a SQL file too large to check gates', () => {
    expect(verdict(`snow sql -c example -f ${dir}/huge.sql`)).toBe('gate');
});

test.each([['LF', '\n'], ['CRLF', '\r\n']])('a SQL file with a long run of blank %s lines is read in bounded time, and what follows them still counts', (_name, end) => {
    const blank = end.repeat(100_000);
    writeFileSync(join(dir, 'blank-ok.sql'), `${blank}select 1;\n`);
    writeFileSync(join(dir, 'blank-drop.sql'), `${blank}  drop table users;\n`);
    writeFileSync(join(dir, 'blank-snow.sql'), `${blank}\t!source ${join(dir, 'bad.sql')}\n`);
    writeFileSync(join(dir, 'blank-psql.sql'), `${blank}\t\\i ${join(dir, 'bad.sql')}\n`);
    const started = process.cpuUsage();
    for (const [command, action] of [
        ['snow sql -c example -f blank-ok.sql', 'allow'], ['psql -h db.example -f blank-ok.sql', 'allow'], ['mysql -h db.example < blank-ok.sql', 'allow'],
        ['snow sql -c example -f blank-drop.sql', 'gate'], ['psql -h db.example -f blank-drop.sql', 'gate'], ['mysql -h db.example < blank-drop.sql', 'gate'],
        ['snow sql -c example -f blank-snow.sql', 'gate'], ['psql -h db.example -f blank-psql.sql', 'gate'],
    ]) {
        expect([command, verdict(command)]).toEqual([command, action]);
    }
    // CPU time, since a busy host stretches the clock.
    const { user, system } = process.cpuUsage(started);
    expect((user + system) / 1000).toBeLessThan(20_000);
}, 120_000);

test('a file path the command proves is read: a variable with a known value, or a plain top-level cd', () => {
    expect(verdict(`f=${dir}/bad.sql; psql -h db.example -f "$f"`)).toBe('gate');
    expect(verdict(`cd ${dir} && snow sql -c example -f bad.sql`)).toBe('gate');
    expect(verdict(`D=${dir}; cd $D; psql -h db.example -f bad.sql`)).toBe('gate');
    expect(verdict(`f=${dir}/ok.sql; psql -h db.example -f "$f"`)).toBe('allow');
    expect(verdict(`cd ${dir}; snow sql -c example -f ok.sql`)).toBe('allow');
});

test('a cd the step does not depend on leaves both directories possible, and each is read', () => {
    expect(verdict(`cd /does/not/exist || psql -h db.example -f bad.sql`)).toBe('gate');
    expect(verdict(`cd /does/not/exist; psql -h db.example -f bad.sql`)).toBe('gate');
    expect(evaluateBashCommand(`cd /does/not/exist && psql -f bad.sql`, { cwd: dir }).reason).toContain("bad.sql, a file that isn't there yet");
});

describe('a file psql runs that is not there yet is refused, as snow refuses it', () => {
    test.each([
        'psql -h db.example -f fresh_a.sql',
        'psql -h db.example --file=fresh_a.sql',
        'psql -h db.example --file fresh_a.sql',
        'psql -h db.example -ffresh_a.sql',
        'psql -h db.example -Xqf fresh_a.sql',
        'F=fresh_a.sql; psql -h db.example -f "$F"',
        'psql -h db.example < fresh_a.sql',
        'cp bad.sql fresh_a.sql && psql -h db.example -f fresh_a.sql',
        'python3 make_sql.py > fresh_a.sql; psql -h db.example -f fresh_a.sql',
        'cat fresh_a.sql | psql -h db.example',
        'python3 make_sql.py && psql -h db.example -f ok.sql -f fresh_a.sql',
        'psql -f fresh_a.sql',
    ])('%s', (command) => {
        const result = evaluateBashCommand(command, { cwd: dir });
        expect(result.action).toBe('block');
        expect(result.reason).toContain("a file that isn't there yet");
        expect(result.reason).toContain('Write the file in one call, then run it in the next with its path written out');
    });

    test('a file the line writes out in full is read and runs', () => {
        expect(verdict("cat > fresh_b.sql <<'EOF'\nselect 1;\nEOF\npsql -h db.example -f fresh_b.sql")).toBe('allow');
    });
});

test('env -C with a relative directory resolves from where the command starts', () => {
    expect(verdict(`env -C job psql -h db.example -f drop.sql`)).toBe('gate');
});

test('text piped through tee into a file is what that file holds', () => {
    expect(verdict(`echo 'DROP TABLE users' | tee fresh.sql; psql -h db.example -f fresh.sql`)).toBe('gate');
});

test('-f - reads the pipe', () => {
    expect(verdict(`printf 'DROP TABLE users;' | psql -h db.example -f -`)).toBe('gate');
});

test('a file written under one name and run through a variable holding it is the same file', () => {
    expect(verdict(`echo 'DROP TABLE users' > fresh2.sql; f=fresh2.sql; psql -h db.example -f "$f"`)).toBe('gate');
});

test('a cd inside a command substitution does not move the shell the client runs in', () => {
    expect(verdict(`echo "$(cd /tmp)"; psql -h db.example -f bad.sql`)).toBe('gate');
});

test('a file cat feeds through tee is what tee writes', () => {
    expect(verdict(`cat bad.sql | tee fresh3.sql; psql -h db.example -f fresh3.sql`)).toBe('gate');
});

test('printf output is scanned operand by operand, as it formats them', () => {
    expect(verdict(`printf '%s' 'DROP TABLE users;' | psql -h db.example`)).toBe('gate');
});

test('a pipeline inside an if feeds its client like a top-level one', () => {
    expect(verdict(`if echo 'DROP TABLE users' | psql -h db.example; then :; fi`)).toBe('gate');
});

test('env -C with a variable directory reads the file from that directory', () => {
    expect(evaluateBashCommand(`D=${dir}; env -C "$D" psql -h db.example -f bad.sql`, { cwd: '/' }).action).toBe('gate');
});

test('a write after the SQL client does not count as the file it read', () => {
    expect(verdict(`psql -f safe.sql; echo 'DROP TABLE users' > safe.sql`)).toBe('allow');
});

test('many SQL readers over a deep variable chain resolve in bounded time', () => {
    const chain = 'A0=/;' + Array.from({ length: 1000 }, (_, i) => `A${i + 1}=$A${i};`).join('');
    const reader = 'psql ' + Array.from({ length: 16 }, (_, i) => `-f g${i}`).join(' ') + ';';
    const started = Date.now();
    verdict(chain + 'N=f;' + 'cd $A1000;echo>$N;'.repeat(64) + reader.repeat(400));
    expect(Date.now() - started).toBeLessThan(3000);
});

test('a SQL client inside a command substitution after a cd reads the file there', () => {
    expect(evaluateBashCommand(`cd ${dir} && echo "$(psql -h db.example -f bad.sql)"`, { cwd: '/' }).action).toBe('gate');
});

// SQL that is only an expansion the line doesn't fill, or a command's output, can't be read, so it can't be ruled out as a write.
test('SQL that is wholly an unfilled expansion is refused with the next step', () => {
    for (const command of [`psql -h db.example <<<"$UNKNOWN"`, `psql -h db.example <<EOF\n$(cat q.sql)\nEOF`]) {
        const result = evaluateBashCommand(command, { cwd: dir });
        expect(result.action).toBe('block');
        expect(result.reason).toContain('Write the SQL to a file in one call');
    }
});

test('a quoted heredoc is not variable-expanded', () => {
    expect(verdict(`sql='DROP TABLE users'; psql <<'EOF'\n$sql\nEOF`)).toBe('allow');
    expect(verdict(`sql='DROP TABLE users'; psql -h db.example <<EOF\n$sql\nEOF`)).toBe('gate');
});

test('SQL held in a shell variable is expanded where a client reads it', () => {
    for (const command of [
        `B='DROP TABLE users;'; psql -h db.example -c "$B"`,
        `B='DROP TABLE users;'; psql -h db.example -c "\${B}"`,
        `B='DROP TABLE users;'; psql -h db.example --command="$B"`,
        `B='DROP TABLE users;'; echo "$B" | psql -h db.example`,
        `B='DROP TABLE users;'; printf '%s\n' "$B" | psql -h db.example`,
        `T=users; psql -h db.example -c "DROP TABLE $T"`,
        `B='DROP TABLE users;'; cat <<EOF | psql -h db.example\n$B\nEOF`,
        `B='DROP TABLE users;'; echo "$B" > q.sql && psql -h db.example -f q.sql`,
        `export B='DROP TABLE users;'; mysql -e "$B"`,
        `B='DROP TABLE users;'; echo $B | psql -h db.example`,
        `B='DROP TABLE users;'; printf '%s\\n' $B | psql -h db.example`,
        `B='-e DROP TABLE users;'; echo $B | psql -h db.example`,
        `FMT='DROP TABLE users;'; B='-v x'; printf "$FMT" $B | psql -h db.example`,
    ]) {
        expect(verdict(command)).toBe('gate');
    }
    for (const command of [
        `B='SELECT 1;'; psql -c "$B"`,
        `B='SELECT 1;'; echo "$B" | psql`,
        `B='DROP TABLE users;'; echo "$B"`,
        `B='DROP TABLE users;'; cat <<'EOF' | psql\n$B\nEOF`,
        `B='-- DROP TABLE users;'; echo "$B" | psql`,
        `B='-- DROP TABLE users;'; echo $B | psql`,
        `B='-v x DROP TABLE users;'; printf $B | psql`,
        `O=-v; SQL='DROP TABLE users;'; printf $O x "$SQL" | psql`,
        `B='-e DROP TABLE users;'; echo 'SELECT 1; --' $B | psql`,
        `B='SELECT 1'; echo 'DROP TABLE users;' | psql -c "$B"`,
    ]) {
        expect(verdict(command)).toBe('allow');
    }
    // The guard reads a SQL file before the line runs, so a file whose path the line doesn't prove, or that the client
    // itself may write before reading it, can't be checked.
    for (const command of [
        `snow sql -c example -f "$SQL_FILE"`,
        `psql -h db.example <<'SQL'\n\\copy (select 'DROP TABLE users;') to '/tmp/sql-input-generated.sql'\n\\i /tmp/sql-input-generated.sql\nSQL`,
        `psql -h db.example -o /tmp/sql-input-generated.sql -c "select 'DROP TABLE users;'" -c '\\i /tmp/sql-input-generated.sql'`,
        `psql -h db.example <<'SQL'\n\\lo_export 123 /tmp/sql-input-generated.sql\n\\i /tmp/sql-input-generated.sql\nSQL`,
        `psql -h db.example <<'SQL'\n\\! echo DROP TABLE users > /tmp/sql-input-generated.sql\n\\i /tmp/sql-input-generated.sql\nSQL`,
    ]) {
        expect(evaluateBashCommand(command, { cwd: '/tmp' }).reason ?? '').toContain("can't be checked");
    }
    const readable = join(dir, 'already-there.sql');
    writeFileSync(readable, 'select 1;');
    for (const command of [
        `snow sql -c example -f ${readable} | tail -1`,
        `snow sql -c example -f ${readable}; python3 gen.py`,
        `snow sql -c example -q "describe table a.b.c" < /dev/null | python3 -c "import json"`,
        `snow sql -c example -q "select 1"; snow sql -c example -f ${readable}`,
    ]) {
        expect(verdict(command)).toBe('allow');
    }
    // A variable naming a file is a path, never SQL; this one's spaces keep the guard from proving the path, so it
    // asks rather than read a file it can't name.
    for (const command of [`F='DROP TABLE ok.sql'; psql -h db.example -f "$F"`, `F='DROP TABLE ok.sql'; cat "$F" | psql -h db.example`]) {
        const reason = evaluateBashCommand(command, { cwd: '/tmp' }).reason ?? '';
        expect(reason).toContain("can't be checked");
        expect(reason).not.toContain('Destructive');
    }
});

test('a SQL file the line does not prove is refused with the fix, for snow and for psql', () => {
    const refused = evaluateBashCommand(`snow sql -c example -f "$SQL_FILE"`, { cwd: '/tmp' });
    expect(refused.action).toBe('block');
    expect(refused.reason).toContain('Write each path out');
    expect(evaluateBashCommand(`for q in *.sql; do snow sql -c example -f "$q"; done`, { cwd: '/tmp' }).action).toBe('block');
    const psql = evaluateBashCommand(`psql -h db.example -f "$SQL_FILE"`, { cwd: '/tmp' });
    expect(psql.action).toBe('block');
    expect(psql.reason).toContain('F=query.sql; psql -f "$F"');
});

describe('a SQL file named through a value on the line', () => {
    const snow = (path: string) => `snow sql -c example -f ${path}`;
    const loop = (words: string, path: string) => `for t in ${words}; do ${snow(path)}; done`;
    const inDir = (command: string) => evaluateBashCommand(command.replace('DIR', dir), { cwd: dir }).action;

    beforeAll(() => {
        mkdirSync(join(dir, 'loop'), { recursive: true });
        for (const name of ['read_a', 'read_b']) writeFileSync(join(dir, 'loop', `${name}.sql`), 'select 1;');
        writeFileSync(join(dir, 'loop', 'writes.sql'), 'drop table accounts;');
        symlinkSync('/etc/hostname', join(dir, 'loop', 'outside.sql'));
    });

    test.each([
        ['a directory set on the line', `D=DIR/loop; ${snow('$D/read_a.sql')}`],
        ['a file written on the line', `D=DIR/loop; cat > $D/written.sql <<'SQL'\nselect 1;\nSQL\n${snow('$D/written.sql')}`],
    ])('%s runs on read-only files', (_label, command) => {
        expect(inDir(command)).toBe('allow');
    });

    test('a directory set on the line holds when the file writes', () => {
        expect(inDir(`D=DIR/loop; ${snow('$D/writes.sql')}`)).toBe('gate');
    });

    test.each([
        ['a path outside the working tree', `D=/etc; ${snow('$D/hostname')}`, snow('/etc/hostname')],
        ['a symlink out of the working tree', `D=DIR/loop; ${snow('$D/outside.sql')}`, snow('DIR/loop/outside.sql')],
    ])('%s is read like the path written out', (_label, command, literal) => {
        expect(inDir(command)).toBe('allow');
        expect(inDir(command)).toBe(inDir(literal));
    });

    test.each([
        ['a file that is not there', `D=DIR/loop; ${snow('$D/missing.sql')}`],
        ['a file a program generates on the line', `F=DIR/loop/generated.sql; python3 gen.py; timeout 500 ${snow('"$F"')} | tail -5`],
        ['a written-out path that is not there', snow('DIR/loop/missing.sql')],
        ['a written-out path a program generates on the line', `python3 gen.py; ${snow('DIR/loop/generated.sql')} | tail -5`],
    ])('%s is refused with the next-call fix', (_label, command) => {
        const refused = evaluateBashCommand(command.replace('DIR', dir), { cwd: dir });
        expect(refused.action).toBe('block');
        expect(refused.reason).toContain('run it in the next');
    });

    test('a file that is not there keeps its card on another client, and a written-out one still runs there', () => {
        expect(inDir(`D=DIR/loop; duckdb app.db -f $D/missing.sql`)).toBe('gate');
        expect(inDir(`duckdb app.db -f DIR/loop/missing.sql`)).toBe('allow');
    });

    test.each([
        ['a loop over written-out words', loop('read_a read_b', 'loop/$t.sql')],
        ['a loop beside a directory', `D=DIR/loop; ${loop('read_a', '$D/$t.sql')}`],
        ['a loop that changes the directory on each pass', `D=DIR/loop; for t in read_a read_b; do ${snow('"$D/$t.sql"')}; D=elsewhere; done`],
        ['a single-quoted path', loop('read_a', "'loop/$t.sql'")],
        ['a loop over a glob', loop('loop/*.sql', '$t')],
        ['a variable from an earlier call', snow('$EARLIER/read_a.sql')],
        ['a value from a substitution', `D=$(pwd); ${snow('$D/loop/read_a.sql')}`],
    ])('%s is refused with the fix', (_label, command) => {
        const refused = evaluateBashCommand(command.replace('DIR', dir), { cwd: dir });
        expect(refused.action).toBe('block');
        expect(refused.reason).toContain('Write each path out');
    });
});

describe('a SQL file path held in a variable set on the line gets the verdict of the path written out', () => {
    let q = '';
    const run = (command: string) => evaluateBashCommand(command.replaceAll('Q', q), { cwd: '/' });
    const CLIENTS: Array<[string, (path: string) => string]> = [
        ['snow -f', p => `snow sql -c example --format csv -f ${p}`],
        ['snow --filename', p => `snow sql -c example --filename ${p}`],
        ['psql -f', p => `psql -h db.example -f ${p}`],
        ['psql <', p => `psql -h db.example < ${p}`],
        ['duckdb -f', p => `duckdb -f ${p}`],
    ];
    // Each pair is [through a variable, written out]; the step runs after a cd, so a relative path has two candidates.
    const SHAPES: Array<[string, (c: (p: string) => string) => [string, string]]> = [
        ['cd; then assignment', c => [`cd Q; F=report_a.sql; ${c('"$F"')}`, `cd Q; ${c('"report_a.sql"')}`]],
        ['cd && assignment &&', c => [`cd Q && F=report_a.sql && ${c('"$F"')}`, `cd Q && ${c('"report_a.sql"')}`]],
        ['an absolute value, no cd', c => [`F=Q/report_a.sql; ${c('"$F"')}`, c('"Q/report_a.sql"')]],
        ['an absolute value after cd;', c => [`cd /; F=Q/report_a.sql; ${c('"$F"')}`, `cd /; ${c('"Q/report_a.sql"')}`]],
    ];

    beforeAll(() => {
        q = mkdtempSync(join(tmpdir(), 'sql-var-path-'));
        writeFileSync(join(q, 'report_a.sql'), 'select region, sum(amount) from sales group by 1;\n');
        writeFileSync(join(q, 'report_b.sql'), 'select count(*) from visits;\n');
        writeFileSync(join(q, 'report_c.sql'), 'select 1;\n');
        writeFileSync(join(q, 'cleanup.sql'), 'select 1;\ndrop table staging_orders;\n');
    });
    afterAll(() => rmSync(q, { recursive: true, force: true }));

    for (const [client, c] of CLIENTS) {
        test.each(SHAPES.map(([label, shape]) => [label, ...shape(c)]))(`${client}: %s`, (_label, viaVariable, literal) => {
            expect(run(viaVariable).action).toBe('allow');
            expect(run(viaVariable).action).toBe(run(literal).action);
        });
    }

    test('the four-query chain from the incident runs when every file is a SELECT', () => {
        const step = (n: string) => `F=report_${n}.sql; snow sql -c example --format csv -f "$F" > report_${n}.csv`;
        expect(run(`cd Q; ${['a', 'b', 'c', 'a'].map(step).join('; ')}`).action).toBe('allow');
    });

    test('a DROP in one file of the chain is caught and named, as it is for the path written out', () => {
        const chain = (path: string) => `cd Q; F=report_a.sql; snow sql -c example -f "$F" > a.csv; F=cleanup.sql; snow sql -c example -f ${path} > b.csv`;
        const viaVariable = run(chain('"$F"'));
        expect(viaVariable.action).toBe('gate');
        expect(viaVariable.reason).toContain('drop table staging_orders');
        expect(viaVariable.reason).toBe(run(chain('cleanup.sql')).reason);
    });

    // An unprovable path keeps the refusal snow already gives it (a fix the agent can make), and another client's card.
    test.each([
        ['a glob loop', `cd Q; for F in *.sql; do CLIENT; done`],
        ['a command substitution', `cd Q; F=$(ls report_a.sql); CLIENT`],
        ['an assignment after ||', `cd Q; true || F=report_a.sql; CLIENT`],
        ['an assignment in an if', `cd Q; if true; then F=report_a.sql; fi; CLIENT`],
        ['a value reassigned in a branch', `cd Q; F=report_a.sql; [ -e x ] && F=cleanup.sql; CLIENT`],
        ['an assignment inside an && chain the step is outside of', `cd Q && F=report_a.sql; CLIENT`],
    ])('%s is not proven', (_label, command) => {
        const snow = run(command.replace('CLIENT', 'snow sql -c example -f "$F"'));
        expect(snow.action).toBe('block');
        expect(snow.reason).toContain("$F, a path the command line doesn't prove");
        expect(snow.reason).toContain('outside any `&&` or `||` chain');
        const psql = run(command.replace('CLIENT', 'psql -h db.example -f "$F"'));
        expect(psql.action).toBe('block');
        expect(psql.reason).toContain("$F, a path the command line doesn't prove");
    });

    // A file the line may create with a writer the guard doesn't model, or a value the shell reads differently from
    // the guard, is held for a variable path when no candidate exists yet.
    test.each([
        ['a file a cp makes on the line', `cd Q; cp cleanup.sql fresh.sql; F=fresh.sql; duckdb app.db -f "$F"`],
        ['an array element set after the value', `cd Q; F=cleanup.sql; F[1]=missing.sql; sqlite3 local.db < "$F"`],
    ])('%s needs approval', (_label, command) => {
        const verdict = run(command);
        expect(verdict.action).toBe('gate');
        expect(verdict.reason).toContain("a file that isn't there yet");
    });

    test('an include naming a shell variable is held when the variable names nothing there', () => {
        writeFileSync(join(q, 'outer_include.sql'), '.read $F\n');
        const verdict = run(`cd Q; F=missing.sql; sqlite3 local.db < outer_include.sql`);
        expect(verdict.action).toBe('gate');
        expect(verdict.reason).toContain("a file that isn't there yet");
    });

    // /dev/stdin is the client's stdin, so what is piped or redirected in is what gets read, wherever the guard runs.
    test.each([
        ['written out', `echo 'drop table staging_orders;' | snow sql -c example -f /dev/stdin`],
        ['through a variable', `F=/dev/stdin; echo 'drop table staging_orders;' | snow sql -c example -f "$F"`],
        ['to psql from a heredoc', `psql -h db.example -f /dev/stdin <<'SQL'\ndrop table staging_orders;\nSQL`],
        ['as /proc/self/fd/0', `echo 'drop table staging_orders;' | duckdb -f /proc/self/fd/0`],
        ['before a second file', `echo 'drop table staging_orders;' | psql -h db.example -f /dev/stdin -f Q/report_a.sql`],
        ['after a second file, through a variable', `F=/dev/stdin; echo 'drop table staging_orders;' | psql -h db.example -f Q/report_a.sql -f "$F"`],
        ['as - beside a second file', `echo 'drop table staging_orders;' | psql -h db.example -f Q/report_a.sql -f -`],
        ['spelled unnormalized', `echo 'drop table staging_orders;' | snow sql -c example -f /dev/../dev/./stdin`],
        ['through a symlink in the tree', `echo 'drop table staging_orders;' | snow sql -c example -f Q/stdin_link.sql`],
    ])('SQL piped to a client reading /dev/stdin is scanned, %s', (_label, command) => {
        if (!existsSync(join(q, 'stdin_link.sql'))) symlinkSync('/dev/stdin', join(q, 'stdin_link.sql'));
        const verdict = run(command);
        expect(verdict.action).toBe('gate');
        expect(verdict.reason).toContain('drop table staging_orders');
    });

    test('a SELECT piped to a client reading /dev/stdin runs', () => {
        expect(run(`echo 'select 1;' | snow sql -c example -f /dev/stdin`).action).toBe('allow');
        expect(run(`psql -h db.example -f /dev/stdin <<'SQL'\nselect 1;\nSQL`).action).toBe('allow');
    });

    test.each([
        ['another descriptor', `snow sql -c example -f /dev/fd/3 3< Q/cleanup.sql`],
        ['a descriptor through a variable', `F=/proc/self/fd/4; psql -h db.example -f "$F"`],
    ])('%s in place of a SQL file needs approval', (_label, command) => {
        const verdict = run(command);
        expect(verdict.action).toBe('gate');
        expect(verdict.reason).toContain('a device, pipe or socket, not a file');
    });
});

test('a snow file holding a template is refused with the fix, whatever -D holds', () => {
    for (const command of [
        `snow sql -c example -f template.sql -D action=DROP`,
        `snow sql -c example -f template.sql -D action=SELECT`,
        `snow sql -c example -f include-template.sql -D path=bad.sql`,
        `snow sql -c example -f include-template.sql -D path=ok.sql`,
    ]) {
        const result = evaluateBashCommand(command, { cwd: dir });
        expect(result.action).toBe('block');
        expect(result.code).toBe('snow-template');
    }
});

test('SQL reaching a client through a substitution pipe, -init, a template file, env -C, a flag cluster or pushd', () => {
    for (const command of [
        `result=$(printf 'DROP TABLE users;' | psql -h db.example)`,
        `echo "$(cat bad.sql | psql -h db.example)"`,
        `printf 'DROP TABLE users;' | sqlite3 -init ok.sql db.sqlite`,
        `printf 'DROP TABLE users;' | duckdb -init ok.sql`,
        `env -C source cat only-here.sql | psql -h db.example`,
        `psql -h db.example -Xc'DROP TABLE users'`,
        `psql -h db.example -Xqc 'DROP TABLE users'`,
        `pushd job && psql -h db.example -f drop.sql`,
        `psql -h db.example -XAtqc'DROP TABLE users'`,
        `x=$(if true; then printf 'DROP TABLE users' | psql -h db.example; fi)`,
        `x=$(for t in a; do cat bad.sql | psql -h db.example; done)`,
        `B='DROP TABLE users'; x=$(echo "$B" | psql -h db.example)`,
        `printf 'DROP TABLE users' | sqlite3 -lookaside 100 50 db.sqlite`,
        `printf 'DROP TABLE users' | sqlite3 -nonce token db.sqlite`,
        `printf 'DROP TABLE users' | sqlite3 -unknown-option x db.sqlite`,
        `x=$(printf 'DROP TABLE users' | { psql -h db.example; })`,
        `x=$(printf 'DROP TABLE users' | ( psql -h db.example ))`,
        `x=$(B='DROP TABLE users'; echo "$B" | psql -h db.example)`,
        `psql -h db.example -XXXXXXXXXXXXXXXXXXXXc'DROP TABLE users'`,
        `x=$(cd job; cat drop.sql | psql -h db.example)`,
        `x=$(printf '' | { cat bad.sql | psql -h db.example; })`,
        `B='DROP TABLE users'; x=$(echo "$B" | psql -h db.example; B='SELECT 1')`,
        `x=$(cd missing; cat bad.sql | psql -h db.example)`,
        `S='SELECT 1'; D='DROP TABLE users'; ` + 'x=$(echo "$S" | psql -h db.example); '.repeat(16) + 'x=$(echo "$D" | psql -h db.example)',
    ]) {
        expect(verdict(command)).toBe('gate');
    }
    expect(verdict('x=$(cd job; cat ok.sql | psql -h db.example)')).toBe('allow');
    for (const command of [
        `result=$(printf 'SELECT 1;' | psql)`,
        `printf 'select 1;' | sqlite3 -init ok.sql db.sqlite`,
        `psql -Xc'SELECT 1'`,
        `pushd job && psql -f ok.sql`,
        `pushd +1 && psql -c 'select 1'`,
        `printf 'DROP TABLE users' | sqlite3 -init ok.sql db.sqlite 'SELECT 1'`,
        `printf 'DROP TABLE users' | sqlite3 -readonly -json db.sqlite 'SELECT 1'`,
        `B='SELECT 1'; x=$(echo "$B" | psql)`,
        `x=$(B='SELECT 1'; echo "$B" | psql)`,
        `x=$(cd job; cat ok.sql | psql)`,
        `B='DROP TABLE users'; x=$(B='SELECT 1'; echo "$B" | psql)`,
        `printf 'DROP TABLE users' | psql -Xc'SELECT 1'`,
        `printf 'DROP TABLE users' | duckdb -init ok.sql -c 'SELECT 1'`,
    ]) {
        expect(verdict(command)).toBe('allow');
    }
});

test('deeply nested pipelines and many same-file writes resolve in bounded time', () => {
    const d = 2000;
    for (const command of [
        'echo x | ' + '{ echo x | '.repeat(d) + 'psql' + '; }'.repeat(d),
        'r=' + '$(echo x | '.repeat(d) + 'psql' + ')'.repeat(d),
        'echo>f;'.repeat(4000) + 'psql<f;'.repeat(4000),
        'echo a | ' + 'tee f | '.repeat(3000) + 'cat; ' + 'psql<f;'.repeat(3000),
        `printf '%s' '${'insert into t values (1); '.repeat(1200)}' > f; ` + 'psql<f;'.repeat(4500),
        'Q0="insert into t values (1); "; ' + Array.from({ length: 22 }, (_, i) => `Q${i + 1}="$Q${i}$Q${i}"; `).join('') + 'psql<<<"$Q22"',
    ]) {
        const started = Date.now();
        verdict(command);
        expect(Date.now() - started).toBeLessThan(3000);
    }
});

test('more writes to a SQL file than can be checked make it unknown, so the command gates', () => {
    expect(verdict(`echo 'DROP TABLE users;' > q.sql; ` + `echo 'SELECT 1;' >> q.sql; `.repeat(65) + 'psql -h db.example -f q.sql')).toBe('gate');
});

test('readers inside separate $(...) with different env -C directories resolve separately', () => {
    mkdirSync(join(dir, 'safe'), { recursive: true });
    writeFileSync(join(dir, 'safe', 'q.sql'), 'SELECT 1;');
    mkdirSync(join(dir, 'bad'), { recursive: true });
    writeFileSync(join(dir, 'bad', 'q.sql'), 'DROP TABLE users;');
    expect(verdict(`X=$(env -C ${dir}/safe psql -h db.example -f q.sql); Y=$(env -C ${dir}/bad psql -h db.example -f q.sql)`)).toBe('gate');
});

test('echo -e newlines are rendered before scanning', () => {
    expect(verdict(`echo -e "SELECT 1;\\nDROP TABLE users;" | psql -h db.example`)).toBe('gate');
    expect(verdict(`echo -e 'BEGIN;\\nDROP TABLE users;\\nCOMMIT;' | psql -h db.example`)).toBe('gate');
});

test('a pipeline inside a loop keeps its own input when the loop is itself a pipe stage', () => {
    expect(verdict(`psql -h db.example -Atc "select tablename from pg_tables" | grep tmp_ | while read t; do echo "DROP TABLE $t;" | psql -h db.example; done`)).toBe('gate');
});

test('many cds and writes before a SQL file resolve in bounded time', () => {
    const command = 'D=/;N=f;' + 'cd $D;echo>$N;'.repeat(4400) + 'psql ' + Array.from({ length: 16 }, (_, i) => `-f g${i}`).join(' ');
    const started = Date.now();
    verdict(command);
    expect(Date.now() - started).toBeLessThan(3000);
});

test('a cd inside a branch leaves the starting directory a candidate', () => {
    expect(verdict(`if false; then cd /tmp; fi; psql -h db.example -f bad.sql`)).toBe('gate');
    expect(verdict(`if true; then cd /elsewhere; fi; psql -h db.example -f bad.sql`)).toBe('gate');
});

test('printf output is rendered from its format', () => {
    expect(verdict(`printf 'DROP %s users;' TABLE | psql -h db.example`)).toBe('gate');
});

test('a file cat feeds through tee also reaches the next stage', () => {
    expect(verdict(`cat bad.sql | tee copy.sql | psql -h db.example`)).toBe('gate');
});

test('a relative write after a cd matches the absolute path the client reads', () => {
    expect(verdict(`cd ${dir} && echo 'DROP TABLE users' > fresh4.sql && psql -h db.example -f ${dir}/fresh4.sql`)).toBe('gate');
});

test('text echoed to the terminal is not fed to a client that is not in its pipeline', () => {
    expect(verdict(`echo 'DROP TABLE users'; psql`)).toBe('allow');
    expect(verdict(`echo 'DROP TABLE users' | psql -h db.example`)).toBe('gate');
});

test('after a cd the command implies, a relative file is not read from the starting directory, where it names a different file', () => {
    expect(verdict(`cd ${dir}/job && psql -f ok.sql`)).toBe('allow');
    expect(evaluateBashCommand(`cd /elsewhere && psql -f bad.sql`, { cwd: dir }).reason).toContain("bad.sql, a file that isn't there yet");
});

test('a SQL client inside a substitution expands its own variables', () => {
    for (const command of [
        `B='DROP TABLE users;'; out=$(psql -h db.example -c "$B")`,
        "B='DROP TABLE users;'; out=`psql -h db.example -c \"$B\"`",
        `out=$(B='DROP TABLE users'; psql -h db.example -c "$B")`,
        `B='SELECT 1'; out=$(B='DROP TABLE users'; psql -h db.example -c "$B")`,
    ]) expect(verdict(command)).toBe('gate');
    expect(verdict(`B='SELECT 1'; out=$(psql -c "$B")`)).toBe('allow');
});

test('a short-option cluster ends at the first option that takes a value', () => {
    expect(verdict(`printf 'DROP TABLE users' | psql -h db.example -dproduction`)).toBe('gate');
    expect(verdict(`printf 'DROP TABLE users' | psql -XcSELECT`)).toBe('allow');
    expect(verdict(`printf 'SELECT 1' | psql -h db.example -Xc 'DROP TABLE users'`)).toBe('gate');
});

test('duckdb reads a one-dash long option as a flag, not -c with a value', () => {
    expect(verdict(`printf 'DROP TABLE users' | duckdb -csv`)).toBe('gate');
    expect(verdict(`printf 'DROP TABLE users' | duckdb -separator , db.duckdb`)).toBe('gate');
    expect(verdict(`printf 'DROP TABLE users' | duckdb -c 'SELECT 1'`)).toBe('allow');
});

test('a SQL file another command may rewrite is still read as it stands, so what it holds now blocks', () => {
    writeFileSync(join(dir, 'shell.sql'), '\\! rm -rf ~\n');
    for (const command of [
        `sed -i 's/a/b/' other.txt; psql -h db.example -f shell.sql`,
        `python3 x.py; psql -h db.example -f shell.sql`,
        `psql -h db.example -f shell.sql -o out.txt`,
        `echo '\\! rm -rf ~' > ~/sql-input-x.sql; psql -h db.example -f ~/sql-input-x.sql`,
        `echo '\\! rm -rf ~' > "$F"; psql -h db.example -f "$F"`,
    ]) {
        expect(verdict(command)).toBe('block');
    }
});


describe('an unquoted heredoc is also read the way bash passes it', () => {
    const texts = (command: string) => sqlInputOf(extractCommands(command).find(c => c.name === 'psql')!).texts;

    test('a backslash before $ is removed, so a dollar-quoted literal reads as one; the text as written is still read', () => {
        const body = String.raw`UPDATE t SET a = '\"q"', b = \$t\$v\$t\$, c = 'x\\y' WHERE id = 1;`;
        const read = texts(`psql <<SQL\n${body}\nSQL`);
        expect(read).toContain(`${body}\n`);
        expect(read).toContain(String.raw`UPDATE t SET a = '\"q"', b = $t$v$t$, c = 'x\y' WHERE id = 1;` + '\n');
    });

    test('a quoted heredoc is read only as written', () => {
        const body = String.raw`UPDATE t SET b = \$t\$v\$t\$ WHERE id = 1;`;
        expect(texts(`psql <<'SQL'\n${body}\nSQL`)).toEqual([`${body}\n`]);
    });
});

describe('the SQL lexer says where a literal or comment never closes', () => {
    test.each([
        ["UPDATE t SET a = 'x WHERE id = 1", 17],
        ['UPDATE t SET a = $$x WHERE id = 1', 17],
        ['UPDATE t SET a = $q$x$$ WHERE id = 1', 17],
        ['UPDATE t SET a = 1 /* WHERE id = 1', 19],
        ['UPDATE t SET a = "x WHERE id = 1', 17],
    ])('%s', (sql, at) => {
        expect(sqlSkeleton(sql).openAt).toBe(at);
    });

    test.each([
        "UPDATE t SET a = 'it''s', b = $q$a$b$q$ WHERE id = 1 -- trailing",
        'UPDATE t SET a = $$x$$ /* c */ WHERE id = 1',
    ])('%s closes everything', (sql) => {
        const { skeleton, openAt } = sqlSkeleton(sql);
        expect(openAt).toBe(-1);
        expect(skeleton).toContain('WHERE id = 1');
    });
});
