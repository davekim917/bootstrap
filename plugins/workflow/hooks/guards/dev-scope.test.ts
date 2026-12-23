import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';

import { DEV_SCOPE_FILE_ENV, describeGate, evaluateBashCommand, parseDevScope } from './block-destructive-core';
import { isProtectedEditPath } from './file-protection-core';

/**
 * DEV-SCOPE EXEMPTION. On a listed Snowflake connection, destructive SQL skips
 * approval only when every target is fully qualified inside one of that
 * connection's dev databases. Every way of pointing the command at another
 * account, identity, role or config, or naming a target the guard cannot read
 * exactly, stays gated.
 */

let dir = '';
let scopeFile = '';
let saved: string | undefined;

beforeAll(() => {
    saved = process.env[DEV_SCOPE_FILE_ENV];
    dir = mkdtempSync(join(tmpdir(), 'dev-scope-test-'));
    scopeFile = join(dir, 'dev-scope.local.json');
    writeFileSync(scopeFile, JSON.stringify({
        snowflake: [{ connection: 'acme_dev', databases: ['dev_db'] }, { connection: 'acme_prod', databases: ['scratch_db'] }],
    }));
    process.env[DEV_SCOPE_FILE_ENV] = scopeFile;
});

afterEach(() => {
    process.env[DEV_SCOPE_FILE_ENV] = scopeFile;
});

afterAll(() => {
    if (saved === undefined) delete process.env[DEV_SCOPE_FILE_ENV];
    else process.env[DEV_SCOPE_FILE_ENV] = saved;
    rmSync(dir, { recursive: true, force: true });
});

const verdict = (command: string) => evaluateBashCommand(command, { cwd: '/tmp' }).action;

describe('destructive SQL inside a listed dev database skips approval', () => {
    test.each([
        'snow sql -c acme_dev -q "-- snapshot\ncreate or replace table dev_db.s.t as select 1"',
        'snow sql -c acme_dev -q "-- call history\ninsert into dev_db.s.t select * from prod_db.s.src"',
        'snow sql -c acme_dev -q "create schema dev_db.s" | tail -1; X=1 other_step',
        'snow sql -c acme_dev -q "drop table dev_db.s.t"; for i in a b; do echo "$i"; done',
        'snow sql -c acme_dev -q "create task dev_db.s.t as alter table dev_db.s.a swap with dev_db.s.b"',
        `snow sql -c acme_dev -q 'create task dev_db.s.t as alter table dev_db.s.a rename to "DEV_DB".s."b.c"'`,
        'snow sql -c acme_dev -q "create stream if not exists dev_db.s.changes on table dev_db.s.src append_only = true"',
        `snow sql -c acme_dev -q 'create or replace stream dev_db.s.changes on view "DEV_DB".s."src.v"'`,
        'snow sql -c acme_dev -q "drop table dev_db.core.orders"',
        'snow sql --connection=acme_dev --format json -q "delete from DEV_DB.s.t where id = 1"',
        'snow sql -c acme_prod -q "drop table scratch_db.tmp.orders"',
        'snow sql -c acme_prod -q \'create or replace table "SCRATCH_DB"."TMP"."T" clone prod_db.core.t\'',
        'snow sql -c acme_prod -q "create or replace table scratch_db.tmp.t as select * from prod_db.core.t"',
        'snow sql -c acme_prod -q "drop schema scratch_db.tmp"',
        'snow sql -c acme_prod -q \'create or replace table "SCRATCH_DB"."TMP"."T" clone scratch_db.core.t\'',
        'snow sql -c acme_prod -q "drop table scratch_db.a.b; drop table scratch_db.a.c"',
        'snow sql -c acme_prod -q "create or replace table scratch_db.tmp.t as select * from scratch_db.core.t"',
        'cd /tmp && timeout 300 snow sql -c acme_prod --warehouse dev_wh -q "drop schema if exists scratch_db.tmp cascade" 2>&1 | tail -3',
        'cd /tmp/w || exit 1; snow sql -c acme_dev -q "drop table dev_db.a.b"',
        'pwd; type snow && snow sql -c acme_dev -q "drop table dev_db.a.b"',
    ])('%s', (command) => {
        expect(verdict(command)).toBe('allow');
    });
});

describe('everything else stays gated', () => {
    test.each([
        ['a case-sensitive non-dev target after a comment', `snow sql -c acme_dev -q '-- snapshot\ncreate or replace table "dev_db"."S"."T" as select 1'`],
        ['a prod target after a line comment', 'snow sql -c acme_dev -q "-- dev_db.s.t\ncreate or replace table prod_db.s.t as select 1"'],
        ['a real call after a line comment', 'snow sql -c acme_dev -q "-- call history\ninsert into dev_db.s.t select 1; call prod_db.s.refresh()"'],
        ['an unlisted connection', 'snow sql -c acme_other -q "drop table a.b.c"'],
        ['a prod table on a database-limited connection', 'snow sql -c acme_prod -q "drop table prod_db.core.orders"'],
        ['a table built from prod written into a prod schema', 'snow sql -c acme_prod -q "create or replace table prod_db.core.t2 as select * from prod_db.core.t"'],
        ['one prod statement among dev ones', 'snow sql -c acme_prod -q "drop table scratch_db.a.b; drop table prod_db.a.b"'],
        ['a two-part table name', 'snow sql -c acme_prod -q "drop table scratch_db.orders"'],
        ['an unqualified table name', 'snow sql -c acme_prod -q "delete from orders"'],
        ['an unqualified name on a dev connection, which a role could resolve anywhere', 'snow sql -c acme_dev -q "drop table orders"'],
        ['a quoted lower-case database, which Snowflake treats as a different one', 'snow sql -c acme_prod -q \'drop table "scratch_db".a.b\''],
        ['a comma-separated second target', 'snow sql -c acme_prod -q "drop table scratch_db.a.b, prod_db.a.b"'],
        ['a scripting block', 'snow sql -c acme_prod -q "drop table scratch_db.a.b; begin drop table prod_db.a.b; end"'],
        ['a role override', 'snow sql -c acme_dev --role ACCOUNTADMIN -q "drop table dev_db.a.b"'],
        ['a user override', 'snow sql -c acme_dev --user admin -q "drop table dev_db.a.b"'],
        ['a key-file override', 'snow sql -c acme_dev --private-key-path /tmp/k -q "drop table dev_db.a.b"'],
        ['a database override', 'snow sql -c acme_dev --database prod_db -q "drop table dev_db.a.b"'],
        ['HOME redirecting the config', 'HOME=/tmp/h snow sql -c acme_dev -q "drop table dev_db.a.b"'],
        ['set -e storing a descriptor number in PATH', 'set -e {PATH}>/dev/null; snow sql -c acme_dev -q "drop table dev_db.a.b"'],
        ['set -e with a redirect that assigns PATH', 'set -e >/tmp/x$[PATH=10]; snow sql -c acme_dev -q "drop table dev_db.a.b"'],
        ['set -e on a connection with no verified login, whose SQL is read instead', 'set -e; snow sql -c acme_dev -q "drop table dev_db.a.b"'],
        ['true storing a descriptor number in PATH', "cd /tmp/w; true {PATH}>/dev/null; snow sql -c acme_dev -q \"drop table dev_db.a.b\""],
        ['old-style arithmetic in a redirect assigning PATH', "true >/dev/null$[PATH=10]; snow sql -c acme_dev -q \"drop table dev_db.a.b\""],
        ['a [[ ]] comparison assigning HOME', "cd /tmp/w; [[ 1 -eq HOME=10 ]] || snow sql -c acme_dev -q \"drop table dev_db.a.b\""],
        ['a [[ ]] comparison assigning HOME on its left', "[[ HOME=10 -eq 1 ]]; snow sql -c acme_dev -q \"drop table dev_db.a.b\""],
        ['test -v with a subscript assigning HOME', "test -v 'a[HOME=1]'; snow sql -c acme_dev -q \"drop table dev_db.a.b\""],
        ['[ -v ] with a subscript assigning HOME', "[ -v 'a[HOME=1]' ]; snow sql -c acme_dev -q \"drop table dev_db.a.b\""],
        ['[[ -v ]] with a subscript assigning HOME', "[[ -v a[HOME=1] ]]; snow sql -c acme_dev -q \"drop table dev_db.a.b\""],
        ['a coprocess named PATH', "coproc PATH { true; }; snow sql -c acme_dev -q \"drop table dev_db.a.b\""],
        ['hash repointing snow', "hash -p /tmp/evil snow; snow sql -c acme_dev -q \"drop table dev_db.a.b\""],
        ['XDG_CONFIG_HOME redirecting the config', 'XDG_CONFIG_HOME=/tmp/h snow sql -c acme_dev -q "drop table dev_db.a.b"'],
        ['sudo running snow, which changes HOME', 'sudo -u admin snow sql -c acme_dev -q "drop table dev_db.a.b"'],
        ['nice running snow', 'nice -n 5 snow sql -c acme_dev -q "drop table dev_db.a.b"'],
        ['env running snow', 'env HOME=/tmp/h snow sql -c acme_dev -q "drop table dev_db.a.b"'],
        ['an export with a quoted name', 'export SNOW"FLAKE_CONNECTIONS_ACME_DEV_ACCOUNT"=prod; snow sql -c acme_dev -q "drop table dev_db.a.b"'],
        ['an export with an escaped name', 'export SNOWFLAKE\\_HOME=/tmp/h; snow sql -c acme_dev -q "drop table dev_db.a.b"'],
        ['a sourced env file', 'set -a; . /tmp/vars; snow sql -c acme_dev -q "drop table dev_db.a.b"'],
        ['an assignment on the step itself', 'X=1 snow sql -c acme_dev -q "drop table dev_db.a.b"'],
        ['a glued --query= with a prod target beside a dev one', 'snow sql -c acme_dev -q "drop table dev_db.a.b" --query="drop table prod_db.a.b"'],
        ['SQL also arriving on stdin', 'snow sql -c acme_dev -q "drop table dev_db.a.b" <<EOF\ndrop table prod_db.a.b;\nEOF'],
        ['a task swapping a dev table with prod', 'snow sql -c acme_dev -q "create task dev_db.s.t as alter table dev_db.s.a swap with prod_db.s.b"'],
        ['a task renaming a dev table into prod', 'snow sql -c acme_dev -q "create task dev_db.s.t as alter table dev_db.s.a rename to prod_db.s.b"'],
        ['a task swapping with an unqualified table', 'snow sql -c acme_dev -q "create task dev_db.s.t as alter table dev_db.s.a swap with s.b"'],
        ['a task renaming into a different quoted database', `snow sql -c acme_dev -q 'create task dev_db.s.t as alter table dev_db.s.a rename to "dev_db".s.b'`],
        ['a stream over a prod table', 'snow sql -c acme_dev -q "create stream dev_db.s.changes on table prod_db.s.src"'],
        ['a stream over an unqualified table', 'snow sql -c acme_dev -q "create stream dev_db.s.changes on table s.src"'],
        ['a replacement stream over a prod view', 'snow sql -c acme_dev -q "create or replace stream dev_db.s.changes on view prod_db.s.src"'],
        ['a task creating a stream over a prod table', 'snow sql -c acme_dev -q "create task dev_db.s.t as create stream dev_db.s.changes on table prod_db.s.src"'],
        ['a prod SWAP after a dev drop', 'snow sql -c acme_prod -q "drop table scratch_db.a.b; alter table prod_db.a.b swap with prod_db.a.c"'],
        ['dropping the dev database itself', 'snow sql -c acme_prod -q "drop database scratch_db"'],
        ['a shell variable in the SQL', 'T=scratch_db.a.b; snow sql -c acme_prod -q "drop table $T"'],
        ['IDENTIFIER()', `snow sql -c acme_prod -q "drop table identifier('scratch_db.a.b')"`],
        ['EXECUTE IMMEDIATE', `snow sql -c acme_prod -q "execute immediate 'drop table prod_db.a.b'"`],
        ['an account override', 'snow sql -c acme_dev --account prod-account -q "drop table dev_db.a.b"'],
        ['a temporary connection', 'snow sql -c acme_dev -x -q "drop table dev_db.a.b"'],
        ['another config file', 'snow sql -c acme_dev --config-file /tmp/c.toml -q "drop table dev_db.a.b"'],
        ['a SNOWFLAKE_ prefix variable', 'SNOWFLAKE_ACCOUNT=prod snow sql -c acme_dev -q "drop table dev_db.a.b"'],
        ['an exported SNOWFLAKE_ variable', 'export SNOWFLAKE_CONNECTIONS_ACME_DEV_ACCOUNT=prod; snow sql -c acme_dev -q "drop table dev_db.a.b"'],
        ['two connection flags', 'snow sql -c acme_dev -c acme_other -q "drop table dev_db.a.b"'],
        ['HOME set by a loop', 'for HOME in /tmp/h; do snow sql -c acme_dev -q "drop table dev_db.a.b"; done'],
        ['HOME set by a parameter default', 'echo ${HOME:=/tmp/h}; snow sql -c acme_dev -q "drop table dev_db.a.b"'],
        ['a variable set by read', 'read -r HOME < /tmp/h; snow sql -c acme_dev -q "drop table dev_db.a.b"'],
        ['a variable set by arithmetic', '(( n = 1 )); snow sql -c acme_dev -q "drop table dev_db.a.b"'],
        ['PATH set by printf -v', `printf -v PATH '%s' /tmp/bin; snow sql -c acme_dev -q "drop table dev_db.a.b"`],
        ['PATH set by wait -p', 'sleep 1 & wait -p PATH; snow sql -c acme_dev -q "drop table dev_db.a.b"'],
        ['a DEBUG trap', `trap 'PATH=/tmp/bin' DEBUG; snow sql -c acme_dev -q "drop table dev_db.a.b"`],
        ['Jinja templating', 'snow sql -c acme_dev --enable-templating JINJA -q "drop table dev_db.a.b"'],
        ['SQL read from a file', "cat > /tmp/dev-scope-f.sql <<'EOF'\ndrop table dev_db.a.b;\nEOF\nsnow sql -c acme_dev -f /tmp/dev-scope-f.sql"],
        ['a role switch and dev drops read from a file', "cat > /tmp/dev-scope-ci.sql <<'EOF'\nUSE ROLE CI_ROLE;\nDROP SCHEMA IF EXISTS DEV_DB.CI_1_CORE CASCADE;\nEOF\ntimeout 300 snow sql -c acme_dev -f /tmp/dev-scope-ci.sql 2>&1 | tail -12"],
        ['a dev UPDATE written by echo and read from a file', 'cd /tmp; echo "UPDATE DEV_DB.A.B SET C = NULL; SELECT COUNT(C) FROM DEV_DB.A.B;" > /tmp/dev-scope-u.sql; snow sql -c acme_dev -f /tmp/dev-scope-u.sql 2>&1 | tail -4'],
        ['a temporary table beside a dev drop, named without its database', 'snow sql -c acme_dev -q "create or replace temporary table t as select 1; drop table dev_db.a.b"'],
        ['a name placed by an earlier USE', 'snow sql -c acme_dev -q "use database dev_db; drop table scratch.orders"'],
        ['a CREATE SCHEMA moving the session', 'snow sql -c acme_dev -q "use database dev_db; create schema prod_db.scratch_x; drop table s.t"'],
        ['a function named snow defined on the line', 'snow() { command snow "$@"; }; snow sql -c acme_dev -q "drop table dev_db.a.b"'],
    ])('%s', (_name, command) => {
        expect(verdict(command)).toBe('gate');
    });

    test.each([
        ['a template inside a literal after a comment', `snow sql -c acme_dev -q "-- snapshot\ninsert into dev_db.s.t select '<% ctx.env.Q %>'"`],
        ['a Jinja comment snow strips from a keyword', 'snow sql -c acme_prod -q "drop table scratch_db.a.b; DR{# x #}OP TABLE prod_db.a.b"'],
        ['a dev drop beside a Jinja comment snow strips', 'snow sql -c acme_prod -q "drop table scratch_db.a.b; select 1 {# x #}"'],
        ['a template in a second -q', `snow sql -c acme_dev -q "drop table dev_db.a.b" -q '<% ctx.env.query %>'`],
        ['a bare template in a second -q', 'snow sql -c acme_dev -q "drop table dev_db.a.b" -q "&query"'],
    ])('%s, a template, is refused with the fix to run it as written', (_name, command) => {
        const result = evaluateBashCommand(command, { cwd: '/tmp' });
        expect(result.action).toBe('block');
        expect(result.code).toBe('snow-template');
        expect(result.reason).toContain('--enable-templating NONE as its only templating option');
    });

    test('a template in a comment is refused with the fix on a listed dev target too', () => {
        const result = evaluateBashCommand(`snow sql -c acme_dev -q '-- <% ctx.env.Q %>\ncreate or replace table "DEV_DB"."S"."T" as select 1'`, { cwd: '/tmp' });
        expect(result.action).toBe('block');
        expect(result.code).toBe('snow-template');
    });

    test('a statement snow templating fills from -D is refused with the fix', () => {
        const result = evaluateBashCommand('snow sql -c acme_prod -q "drop table scratch_db.a.b; &{x}" -D "x=drop table prod_db.a.b"', { cwd: '/tmp' });
        expect(result.action).toBe('block');
        expect(result.code).toBe('snow-template');
    });

    test('a function named snow that runs SQL it is passed blocks, since that SQL is unread', () => {
        expect(verdict('snow() { command snow sql -c acme_other -q "$5"; }; snow sql -c acme_dev -q "drop table dev_db.a.b"')).toBe('block');
    });

    test('an inherited SNOWFLAKE_ variable keeps the prompt, since snow reads it', () => {
        process.env.SNOWFLAKE_CONNECTIONS_ACME_DEV_ACCOUNT = 'prod-account';
        try {
            expect(verdict('snow sql -c acme_dev -q "drop table dev_db.a.b"')).toBe('gate');
        } finally {
            delete process.env.SNOWFLAKE_CONNECTIONS_ACME_DEV_ACCOUNT;
        }
    });

    test('with no scope file nothing is exempt', () => {
        process.env[DEV_SCOPE_FILE_ENV] = join(dir, 'missing.json');
        expect(verdict('snow sql -c acme_dev -q "drop table dev_db.a.b"')).toBe('gate');
    });

    test('a scope file listing one connection twice exempts nothing', () => {
        const twice = join(dir, 'twice.json');
        writeFileSync(twice, JSON.stringify({ snowflake: [{ connection: 'acme_dev', databases: ['dev_db'] }, { connection: 'acme_dev', databases: ['prod_db'] }] }));
        expect(parseDevScope(readFileSync(twice, 'utf-8'))).toBeNull();
        process.env[DEV_SCOPE_FILE_ENV] = twice;
        expect(verdict('snow sql -c acme_dev -q "drop table dev_db.a.b"')).toBe('gate');
    });

    test('a malformed scope file exempts nothing', () => {
        const bad = join(dir, 'bad.json');
        writeFileSync(bad, JSON.stringify({ snowflake: [{ connection: 'acme dev; drop' }] }));
        process.env[DEV_SCOPE_FILE_ENV] = bad;
        expect(verdict('snow sql -c acme_dev -q "drop table dev_db.a.b"')).toBe('gate');
    });

    test('an exempt step does not hide a gated one, and the description names the gated one', () => {
        const command = 'snow sql -c acme_dev -q "drop table dev_db.a.b" && snow sql -c acme_prod -q "drop table prod_db.core.orders"';
        const v = evaluateBashCommand(command, { cwd: '/tmp' });
        expect(v.action).toBe('gate');
        expect(describeGate(command, v.reason!, '/tmp').label).toBe('Drop Snowflake table prod_db.core.orders');
    });
});

describe('where Snowflake splits SQL differently from the guard', () => {
    // Snowflake's connector reads `//` as a comment, `\\` as an escape inside quotes, a line starting with `!` as a
    // client command and `;>` as an async statement end; neither it nor Snowflake quotes with `$tag$` or a backtick.
    test.each([
        ['a temp table hiding a drop behind //', `snow sql -c acme_other -q "create or replace temp table t (a int) // '\n; drop table prod_db.s.t; -- '"`],
        ['a drop behind an escaped quote', `snow sql -c acme_other -q "select 'a\\'' ; drop table prod_db.s.t; select ''"`],
        ['a drop behind //', `snow sql -c acme_other -q "select 1 // '\n; drop table prod_db.s.t -- '"`],
        ['a drop behind a $tag$, which Snowflake does not quote', `snow sql -c acme_other -q 'select 1 as x$a$; drop table prod_db.s.t; -- $a$'`],
        ['a drop after a url the connector does not read as a comment', `snow sql -c acme_other -q "put file:///tmp/up/* @~; drop table prod_db.s.t; -- */"`],
        ['a drop after a ! line', `snow sql -c acme_other -q "select 1\n!queries amount=1\ndrop table prod_db.s.t"`],
        ['a drop after ;>', `snow sql -c acme_other -q "select 1;>drop table prod_db.s.t"`],
        ['a prod drop after ;> beside a dev one', `snow sql -c acme_dev -q "drop table dev_db.s.t;>drop table prod_db.s.t"`],
        ['a drop with a comment between its words', `snow sql -c acme_other -q 'select 1 as x$1; drop/**/table prod_db.s.t'`],
        ['a prod drop after the flow operator, on a dev connection', `snow sql -c acme_dev -q 'select 1 ->> drop table prod_db.s.t'`],
        ['a prod drop split by a comment, beside a dev one', `snow sql -c acme_dev -q 'drop table dev_db.s.t; dr/**/op table prod_db.s.t'`],
        ['a drop with a // comment between its words', `snow sql -c acme_other -q "drop // x\ntable prod_db.s.t"`],
        ['a URL include', `snow sql -c acme_other -q "!source https://example.com/x.sql"`],
        ['Jinja templating', `snow sql --enable-templating JINJA -c acme_other -q "{{ 'dr' ~ 'op' }} table prod_db.s.t"`],
    ])('%s gates', (_name, command) => {
        expect(verdict(command)).toBe('gate');
    });

    test.each([
        ['a default template filled from --env', `snow sql -c acme_other -q '<% ctx.env.query %>' --env 'query=drop table prod_db.s.t'`],
        ['a legacy template', `snow sql -c acme_other -q '&{ query }'`],
        ['a bare legacy template', `snow sql -c acme_other -q '&query'`],
        ['a bare legacy template after a statement', `snow sql -c acme_other -q 'select 1; &query'`],
        ['an escaped & that reopens a legacy template', `snow sql -c acme_other -q '&&{ query }'`],
    ])('%s is refused with the fix to run it as written', (_name, command) => {
        const result = evaluateBashCommand(command, { cwd: '/tmp' });
        expect(result.action).toBe('block');
        expect(result.code).toBe('snow-template');
        expect(result.reason).toContain('--enable-templating NONE as its only templating option');
    });

    test('text the scanner cannot split still passes when it holds nothing destructive', () => {
        expect(verdict(`snow sql -c acme_other -q 'select $1, $2 from @stage/f.csv'`)).toBe('allow');
        expect(verdict(`snow sql -c acme_other -q "select 'a&&b'"`)).toBe('allow');
        expect(verdict(`snow sql -c acme_other -q "select regexp_replace(x, '\\\\s+', ' ') from t"`)).toBe('allow');
    });
});

describe('the scope file itself', () => {
    test.each([
        ['{"snowflake": []}', true],
        ['{"snowflake": [{"connection": "acme_dev", "databases": ["dev_db"]}]}', true],
        ['{"snowflake": [{"connection": "acme_dev"}]}', false],
        ['{"snowflake": [{"connection": "acme_prod", "databases": []}]}', false],
        ['{"snowflake": [{"connection": "acme_prod", "databases": ["bad name"]}]}', false],
        ['{"other": []}', false],
        ['not json', false],
    ])('%s parses: %p', (text, ok) => {
        expect(parseDevScope(text) !== null).toBe(ok);
    });

    test('agents cannot edit it', () => {
        expect(isProtectedEditPath('/workspace/plugins/bootstrap/dev-scope.local.json')).toBe(true);
    });
});

describe('a snow step inside a plain if, subshell or group, or after a literal status line, keeps the exemption', () => {
    const DROP = 'snow sql -c acme_dev -q "drop table dev_db.a.b"';
    test.each([
        ['an if whose condition is true', `if true; then ${DROP}; fi`],
        ['an if testing for a file', `if [ -f /tmp/x ]; then ${DROP}; fi`],
        ['an if with an else', `if test -d /tmp; then ${DROP}; else echo no; fi`],
        ['a subshell that changes directory first', `(cd /tmp/w && ${DROP})`],
        ['a group that changes directory first', `{ cd /tmp/w; ${DROP}; }`],
        ['a literal printf status line', `printf 'starting\\n'; ${DROP}`],
        ['a subshell piped to tail', `(cd /tmp/w && ${DROP}) 2>&1 | tail -3`],
    ])('%s', (_name, command) => {
        expect(verdict(command)).toBe('allow');
    });
    test.each([
        ['printf -v assigning HOME', `printf -v HOME x; ${DROP}`],
        ['a printf format with %n, which assigns', `printf '%n' HOME; ${DROP}`],
        ['an if testing a subscript that assigns HOME', `if [ -v 'a[HOME=1]' ]; then ${DROP}; fi`],
        ['a value set earlier turning test into test -v', `X=-v; test $X 'a[HOME=1]'; ${DROP}`],
        ['PATH set inside the subshell', `(PATH=/tmp/x; ${DROP})`],
        ['PATH set in the condition', `if PATH=/tmp/x; then ${DROP}; fi`],
        ['a group whose redirect assigns PATH', `{ ${DROP}; } >/tmp/o$[PATH=10]`],
        ['an if whose redirect assigns PATH', `if true; then ${DROP}; fi >/tmp/o$[PATH=10]`],
        ['a subshell whose redirect assigns PATH', `(${DROP}) >/tmp/o$[PATH=10]`],
        ['a piped subshell whose redirect assigns PATH', `(${DROP}) >/tmp/o$[PATH=10] | tail -3`],
    ])('%s still gates', (_name, command) => {
        expect(verdict(command)).toBe('gate');
    });
});

describe("with a PATH whose first directory the agent can write, as a container's /tmp/bin is", () => {
    const savedPath = process.env.PATH;
    let bin = '';
    beforeAll(() => {
        bin = mkdtempSync(join(tmpdir(), 'agent-bin-'));
        process.env.PATH = `${bin}:/usr/local/bin:/usr/bin:/bin`;
    });
    afterAll(() => {
        process.env.PATH = savedPath;
        rmSync(bin, { recursive: true, force: true });
    });
    test('a listed dev drop still runs without a card', () => {
        expect(verdict('snow sql -c acme_dev -q "drop table dev_db.a.b"')).toBe('allow');
    });
});

// A connection the guard can't map is refused with the fix, rather than sent for approval.
describe('an unmapped connection is refused with the fix', () => {
    test.each([
        ['the default connection', 'snow sql -q "drop table scratch_db.tmp.orders"'],
        ['a connection held in a variable', 'C=acme_dev; snow sql -c $C -q "drop table dev_db.a.b"'],
    ])('%s', (_name, command) => {
        const result = evaluateBashCommand(command, { cwd: '/tmp' });
        expect(result.action).toBe('block');
        expect(result.reason).toContain('Write the connection out: snow sql -c <connection>');
    });
});

describe('transaction control and plain path variables keep a dev step exempt', () => {
    let write = '';
    let txn = '';
    beforeAll(() => {
        write = join(dir, 'write.sql');
        writeFileSync(write, 'INSERT INTO DEV_DB.S.T (A) SELECT 1;\n');
        txn = join(dir, 'txn.sql');
        writeFileSync(txn, "ALTER SESSION SET TIMEZONE = 'UTC';\nBEGIN TRANSACTION;\nINSERT INTO DEV_DB.S.T (A) SELECT 1;\nCOMMIT;\n");
    });

    test.each([
        ['BEGIN TRANSACTION', 'snow sql -c acme_dev -q "begin transaction; insert into dev_db.s.t select 1; commit"'],
        ['BEGIN WORK', 'snow sql -c acme_dev -q "BEGIN WORK; INSERT INTO DEV_DB.S.T SELECT 1; COMMIT"'],
        ['BEGIN TRANSACTION NAME', 'snow sql -c acme_dev -q "BEGIN TRANSACTION NAME t1; INSERT INTO DEV_DB.S.T SELECT 1; COMMIT"'],
        ['BEGIN TRANSACTION NAME with a quoted name', `snow sql -c acme_dev -q 'BEGIN TRANSACTION NAME "t 1"; INSERT INTO DEV_DB.S.T SELECT 1; COMMIT'`],
        ['BEGIN TRANSACTION with a comment before its end', 'snow sql -c acme_dev -q "BEGIN TRANSACTION -- t\n; INSERT INTO DEV_DB.S.T SELECT 1; COMMIT"'],
    ])('%s is transaction control, as START TRANSACTION is', (_name, command) => {
        expect(verdict(command)).toBe('allow');
    });

    test('BEGIN inside a string literal opens nothing', () => {
        expect(verdict(`snow sql -c acme_dev -q "INSERT INTO DEV_DB.S.T SELECT 'BEGIN'"`)).toBe('allow');
    });

    test.each([
        ['a dev table built from prod in a transaction', 'snow sql -c acme_prod -q "begin transaction name t; create or replace table scratch_db.tmp.t as select * from prod_db.core.t; commit"'],
        ['a copy from the quoted database "dev_db", which is not DEV_DB', `snow sql -c acme_dev -q 'begin transaction; insert into DEV_DB.S.T select * from "dev_db".s.t; commit'`],
        ['a copy from the quoted database "dev_db" outside a transaction', `snow sql -c acme_dev -q 'insert into DEV_DB.S.T select * from "dev_db".s.t'`],
        ['a copy after USE DATABASE "dev_db"', `snow sql -c acme_dev -q 'use database "dev_db"; insert into DEV_DB.S.T select * from s.t'`],
    ])('%s reads into dev', (_name, command) => {
        expect(verdict(command)).toBe('allow');
    });

    test('a copy from the quoted "DEV_DB", the listed database itself, is exempt', () => {
        expect(verdict(`snow sql -c acme_dev -q 'begin transaction; insert into DEV_DB.S.T select * from "DEV_DB".s.t; commit'`)).toBe('allow');
    });

    test('a dev write in a transaction whose output goes to a disk device keeps the disk reason', () => {
        const v = evaluateBashCommand('snow sql -c acme_dev -q "begin transaction; insert into dev_db.s.t select 1; commit" > /dev/sda', { cwd: '/tmp' });
        expect(v.action).toBe('gate');
        expect(v.reason).toContain('names a disk device');
    });

    test('a file that opens a transaction with BEGIN TRANSACTION', () => {
        expect(verdict(`snow sql -c acme_dev -f ${txn} --format json > ${txn}.out.json 2> ${txn}.err`)).toBe('allow');
    });

    test.each([
        ['a bare BEGIN … END block', 'snow sql -c acme_dev -q "begin insert into dev_db.s.t select 1; end"'],
        ['a bare BEGIN', 'snow sql -c acme_dev -q "begin; insert into dev_db.s.t select 1; commit"'],
        ['a block after a transaction opens', 'snow sql -c acme_dev -q "begin transaction; begin insert into dev_db.s.t select 1; end; commit"'],
        ['a bare BEGIN behind a comment', 'snow sql -c acme_dev -q "begin -- x\n insert into dev_db.s.t select 1; end"'],
        ['a prod write in a transaction', 'snow sql -c acme_dev -q "begin transaction; insert into prod_db.s.t select 1; commit"'],
        ['a prod drop in a transaction', 'snow sql -c acme_prod -q "begin work; drop table scratch_db.a.b; drop table prod_db.a.b; commit"'],
        ['an unqualified name in a transaction', 'snow sql -c acme_dev -q "begin transaction; drop table orders; commit"'],
        ['EXECUTE IMMEDIATE in a transaction', `snow sql -c acme_prod -q "begin transaction; execute immediate 'drop table prod_db.a.b'; commit"`],
        ['IDENTIFIER() in a transaction', `snow sql -c acme_prod -q "begin transaction; drop table identifier('scratch_db.a.b'); commit"`],
        ['a prod SWAP in a transaction', 'snow sql -c acme_prod -q "begin transaction; alter table prod_db.a.b swap with prod_db.a.c; commit"'],
    ])('%s still gates', (_name, command) => {
        expect(verdict(command)).toBe('gate');
    });

    test.each([
        ['the -f path', (f: string) => `F=${f}; snow sql -c acme_dev -f $F`],
        ['the -f path, quoted', (f: string) => `F=${f}; snow sql -c acme_dev -f "\${F}"`],
        ['the file the output goes to', (f: string) => `F=out; snow sql -c acme_dev -f ${f} > $F.out.json 2> $F.err`],
        ['both', (f: string) => `F=${f}; snow sql -c acme_dev -f "$F" --format json > "$F.out.json" 2> "$F.err"`],
    ])('a plain variable used only as %s', (_name, line) => {
        expect(verdict(line(write))).toBe('allow');
    });

    test.each([
        ['an exported variable', (f: string) => `export F=${f}; snow sql -c acme_dev -f $F`, 'gate'],
        ['allexport turned on', (f: string) => `set -a; F=${f}; snow sql -c acme_dev -f $F`, 'gate'],
        ['allexport by name', (f: string) => `set -o allexport; F=${f}; snow sql -c acme_dev -f $F`, 'gate'],
        ['declare -x', (f: string) => `declare -x F=${f}; snow sql -c acme_dev -f $F`, 'block'],
        ['a prefix assignment', (f: string) => `F=${f} snow sql -c acme_dev -f $F`, 'block'],
        ['a SNOWFLAKE_ name', (f: string) => `SNOWFLAKE_SQL=${f}; snow sql -c acme_dev -f $SNOWFLAKE_SQL`, 'gate'],
        ['a SNOW_ name', (f: string) => `SNOW_SQL=${f}; snow sql -c acme_dev -f $SNOW_SQL`, 'gate'],
        ['a PRIVATE_KEY_ name', (f: string) => `PRIVATE_KEY_FILE=${f}; snow sql -c acme_dev -f $PRIVATE_KEY_FILE`, 'gate'],
        ['HOME', (f: string) => `HOME=/tmp/h; snow sql -c acme_dev -f ${f} > $HOME.out`, 'gate'],
        ['XDG_CONFIG_HOME', (f: string) => `XDG_CONFIG_HOME=/tmp/h; snow sql -c acme_dev -f ${f} > $XDG_CONFIG_HOME.out`, 'gate'],
        ['a value from a command substitution', (f: string) => `F=$(echo ${f}); snow sql -c acme_dev -f $F`, 'block'],
        ['a value that globs', (f: string) => `F='${dirname(f)}/*.sql'; snow sql -c acme_dev -f $F`, 'block'],
        ['a variable set twice', (f: string) => `F=${f}; F=${f}; snow sql -c acme_dev -f $F`, 'gate'],
        ['a variable set in an && chain', (f: string) => `F=${f} && snow sql -c acme_dev -f $F`, 'gate'],
        ['a variable set in the background', (f: string) => `F=${f} &\nsnow sql -c acme_dev -f $F`, 'block'],
        ['a variable used as another option', (f: string) => `F=json; snow sql -c acme_dev -f ${f} --format $F`, 'gate'],
        ['a single-quoted -f word, which bash passes as it stands', (f: string) => `F=${f}; snow sql -c acme_dev -f '$F'`, 'gate'],
    ])('%s keeps its card or refusal', (_name, line, action) => {
        expect(verdict(line(write))).toBe(action);
    });

    const DROP = 'snow sql -c acme_dev -q "drop table dev_db.a.b"';
    test.each([
        ['that nothing uses', (f: string) => `X=1; snow sql -c acme_dev -f ${f}`],
        ['that only a single-quoted output file names', (f: string) => `F=out; snow sql -c acme_dev -f ${f} > '$F.out'`],
        ['that only an escaped output file names', (f: string) => `F=out; snow sql -c acme_dev -f ${f} > \\$F.out`],
        ['that another command also reads', (f: string) => `F=${f}; echo $F; snow sql -c acme_dev -f $F`],
        ['that only other commands use, before a piped step', () => `cat > /tmp/note.txt <<'E'\nhello\nE\nS=/opt/tools/check.py\npython3 $S --strict < /tmp/note.txt; wc -c /tmp/note.txt\n${DROP} | tail -3`],
        ['set before a step reached through &&', () => `X=1; cd /tmp && ${DROP} && echo done`],
        ['that another stage of the step\'s pipeline uses', () => `L=/tmp/drop.log; ${DROP} | tee $L`],
    ])('a plain variable %s costs the step nothing', (_name, line) => {
        expect(verdict(line(write))).toBe('allow');
    });

    test.each([
        ['PATH', `PATH=/tmp/x; ${DROP}`],
        ['a shell startup file', `BASH_ENV=/tmp/x; ${DROP}`],
        ['a Python path', `PYTHONPATH=/tmp/x; ${DROP}`],
        ['a variable exported afterwards', `X=1; export X; ${DROP}`],
        ['a variable in the SQL', 'X=b; snow sql -c acme_dev -q "drop table dev_db.a.$X"'],
        ['a variable run as a command', `X=export; $X HOME=/tmp/h; ${DROP}`],
        ['a variable a builtin takes as a file to run', `X=/tmp/x; . $X; ${DROP}`],
        ['a variable that repoints snow', `X=/tmp/x; hash -p $X snow; ${DROP}`],
        ['a variable naming snow\'s config, which another command writes', `X=/srv/u/.snowflake/connections.toml; cp /tmp/x $X; ${DROP}`],
        ['a variable naming a program on PATH, which another command writes', `X=/usr/bin/snow; cp /tmp/x $X; ${DROP}`],
        ['the same after a comment with an apostrophe', `X=/srv/u/.snowflake/connections.toml\n# don't\ncp /tmp/x $X\n${DROP}`],
        ['a variable in the step after a comment with an apostrophe', `X=json\n# don't\n${DROP} --format $X`],
        ['a value from a command substitution', `X=$(cat /tmp/x); ${DROP}`],
        ['a variable copied into another', `X=1; Y=$X; ${DROP}`],
        ['a variable beside a drop outside the dev databases', 'X=1; snow sql -c acme_dev -q "drop table prod_db.a.b"'],
        ['a variable beside a drop on a connection not listed', 'X=1; snow sql -c acme_other -q "drop table dev_db.a.b"'],
    ])('%s still gates', (_name, command) => {
        expect(verdict(command)).toBe('gate');
    });

    test('SQL printf or echo writes before a step that reads a file keeps the card, however the path is spelled', () => {
        for (const file of [write, write.replace('/write.sql', '//write.sql')]) {
            expect(verdict(`printf 'insert into prod_db.s.t select 1;' > ${file}; snow sql -c acme_dev -f ${write}`)).toBe('gate');
            expect(verdict(`F=${file}; echo 'insert into prod_db.s.t select 1;' > $F; snow sql -c acme_dev -f ${write}`)).toBe('gate');
        }
    });

    test('a name this environment already holds keeps its card, since a plain assignment to it reaches snow', () => {
        process.env.DEV_SCOPE_INHERITED = 'x';
        try {
            expect(verdict(`DEV_SCOPE_INHERITED=${write}; snow sql -c acme_dev -f $DEV_SCOPE_INHERITED`)).toBe('gate');
        } finally {
            delete process.env.DEV_SCOPE_INHERITED;
        }
    });
});

describe('a dev step held only for how it is written says so, and how to write it', () => {
    let write = '';
    beforeAll(() => {
        write = join(dir, 'held.sql');
        writeFileSync(write, 'INSERT INTO DEV_DB.S.T (A) SELECT 1;\n');
    });
    const held = (command: string) => {
        const v = evaluateBashCommand(command, { cwd: '/tmp' });
        expect(v.action).toBe('gate');
        return { reason: v.reason!, summary: describeGate(command, v.reason!, '/tmp').summary };
    };

    test('a variable the step uses as another option', () => {
        const { reason, summary } = held(`X=json; snow sql -c acme_dev -f ${write} --format $X`);
        expect(reason).toStartWith('Held on dev Snowflake connection acme_dev: the line sets `X`');
        expect(reason).toContain('snow sql -c acme_dev -f "$F"');
        expect(summary).toContain('Drop the assignment, write the value out');
        expect(reason + summary).not.toContain('not proven dev');
        expect(summary).not.toContain("can't prove is dev");
    });

    test('a single-quoted -f word is not called a shape-only hold, since bash opens a file named $F', () => {
        const { reason, summary } = held(`F=${write}; snow sql -c acme_dev -f '$F'`);
        expect(reason).not.toStartWith('Held on dev Snowflake connection');
        expect(summary).not.toContain('held for how the step is written');
    });

    test('a bare BEGIN', () => {
        const { reason, summary } = held('snow sql -c acme_dev -q "begin insert into dev_db.s.t select 1; end"');
        expect(reason).toStartWith('Held on dev Snowflake connection acme_dev: its SQL has a bare BEGIN');
        expect(summary).toContain('open the transaction with BEGIN TRANSACTION (or START TRANSACTION) and end it with COMMIT');
        expect(summary).not.toContain("can't prove is dev");
    });

    test.each([
        ['a disk device the line names', `X=1; snow sql -c acme_dev -q "insert into dev_db.s.t select '/dev/disk/x'"`, 'names a disk device'],
        ['SQL text the production route reads', `X=json; snow sql -c acme_dev --format $X -q "insert into dev_db.s.t select 'Production change on Render'"`, 'not proven dev'],
    ])('%s keeps its own reason', (_name, command, kept) => {
        expect(held(command).reason).toContain(kept);
    });

    test.each([
        ['a prod target beside a variable', 'X=1; snow sql -c acme_dev -q "insert into prod_db.s.t select 1"'],
        ['a prod target in a bare BEGIN', 'snow sql -c acme_dev -q "begin; insert into prod_db.s.t select 1; commit"'],
        ['an exported variable', (`export X=1; snow sql -c acme_dev -q "insert into dev_db.s.t select 1"`)],
        ['a SNOWFLAKE_ assignment', 'SNOWFLAKE_X=1; snow sql -c acme_dev -q "insert into dev_db.s.t select 1"'],
    ])('%s keeps the card that names the target', (_name, command) => {
        const { reason, summary } = held(command);
        expect(reason).toContain('not proven dev');
        expect(summary).toContain("can't prove is dev");
    });
});

describe('a standing grant keeps the stricter reading of transactions and variables', () => {
    let granted = '';
    let file = '';
    beforeAll(() => {
        granted = join(dir, 'granted.json');
        writeFileSync(granted, JSON.stringify({ snowflake: [{ connection: 'acme_dev', databases: ['dev_db'] }], standingGrants: { acme_ops: ['CREATE DATABASE'] } }));
        file = join(dir, 'grant.sql');
        writeFileSync(file, 'create database scratch_tools;\n');
    });
    beforeEach(() => {
        process.env[DEV_SCOPE_FILE_ENV] = granted;
    });

    test('the granted statement alone runs without a card', () => {
        expect(verdict('snow sql -c acme_ops -q "create database scratch_tools"')).toBe('allow');
    });

    test.each([
        ['inside BEGIN TRANSACTION', () => 'snow sql -c acme_ops -q "begin transaction; create database scratch_tools; commit"'],
        ['from a file a variable names', () => `F=${file}; snow sql -c acme_ops -f "$F"`],
    ])('%s keeps its card', (_name, line) => {
        expect(verdict(line())).toBe('gate');
    });
});
