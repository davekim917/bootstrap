import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';

import { DEV_SCOPE_FILE_ENV, devLoginTestHooks, evaluateBashCommand } from './block-destructive-core';

/**
 * TRUSTED DEV LOGIN. A dev-scope entry may name the login its connection signs in as. When the Snowflake CLI's own
 * config shows that connection signing in as that user on that account, and a grants check vouched for the login
 * recently, any SQL on the connection skips approval: Snowflake itself refuses writes outside the dev databases.
 * Anything that could point the command at another login keeps the card. The container mounts that config
 * read-only; these tests stand in for the mount through `devLoginTestHooks`, except where they test it.
 */

let dir = '';
let home = '';
let scopeFile = '';
const saved: Record<string, string | undefined> = {};
const realConfigLocked = devLoginTestHooks.configLocked;
const hours = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();

function writeScope(login: Record<string, unknown> | undefined, connection = 'acme_dev') {
    writeFileSync(scopeFile, JSON.stringify({ snowflake: [{ connection, databases: ['dev_db'], ...(login ? { login } : {}) }] }));
}

function writeConnections(text: string, config = '') {
    writeFileSync(join(home, '.snowflake', 'connections.toml'), text);
    writeFileSync(join(home, '.snowflake', 'config.toml'), config);
}

const GOOD_CONNECTIONS = [
    '[acme_dev]',
    'account = "ACME-DEV1"',
    'user = "AGENT_DEV_USER"',
    'role = "AGENT_DEV"',
    'authenticator = "SNOWFLAKE_JWT"',
    'private_key_path = "/home/node/.snowflake/keys/dev/rsa_key.p8"',
    '',
    '[acme_admin]',
    'account = "ACME-DEV1"',
    'user = "ADMIN_USER"',
    '',
].join('\n');

const verdict = (command: string) => evaluateBashCommand(command, { cwd: '/tmp' }).action;

// What NanoClaw writes into the container: every staged connection carries a query tag.
const STAGED_CONNECTIONS = GOOD_CONNECTIONS.replace(/^(\[[a-z_]+\])$/gm, '$1\nsession_parameters = { QUERY_TAG = "nanoclaw:agent:session" }');

beforeAll(() => {
    for (const k of ['HOME', DEV_SCOPE_FILE_ENV, 'DEV_LOGIN_TEST_EXPORTED', 'OLDPWD']) saved[k] = process.env[k];
    process.env.DEV_LOGIN_TEST_EXPORTED = '1';
    // bash exports OLDPWD from startup even when the hook's own environment lacks it.
    delete process.env.OLDPWD;
    dir = mkdtempSync(join(tmpdir(), 'dev-login-test-'));
    home = join(dir, 'home');
    mkdirSync(join(home, '.snowflake'), { recursive: true });
    scopeFile = join(dir, 'dev-scope.local.json');
    process.env.HOME = home;
    process.env[DEV_SCOPE_FILE_ENV] = scopeFile;
    devLoginTestHooks.configLocked = () => true;
});

afterEach(() => {
    writeScope({ user: 'AGENT_DEV_USER', account: 'ACME-DEV1', verifiedUntil: hours(24) });
    writeConnections(GOOD_CONNECTIONS);
});

afterAll(() => {
    devLoginTestHooks.configLocked = realConfigLocked;
    for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    }
    rmSync(dir, { recursive: true, force: true });
});

test('a verified dev login does not run a template the guard cannot read: it is refused with the fix', () => {
    const result = evaluateBashCommand(`snow sql -c acme_dev -q '<% ctx.env.q %>' --env 'q=drop table t'`, { cwd: '/tmp' });
    expect(result.action).toBe('block');
    expect(result.code).toBe('snow-template');
});

describe('a verified dev login runs any SQL without a card', () => {
    beforeAll(() => {
        writeScope({ user: 'AGENT_DEV_USER', account: 'ACME-DEV1', verifiedUntil: hours(24) });
        writeConnections(GOOD_CONNECTIONS);
        // The files these lines read exist before the line runs, as they do when an earlier call wrote them.
        for (const f of ['dev-login-never-written.sql', 'q.sql', 'w/a.sql', 'w/b.sql', 'w/setup.sql', 'w/test.sql', 'w/teardown.sql', 'w/q/preserve.sql', 'gen/rowcheck.sql']) {
            mkdirSync(dirname(join(dir, 'tmp', f)), { recursive: true });
            writeFileSync(join(dir, 'tmp', f), 'select 1;\n');
        }
        writeFileSync(join(home, 'q.sql'), 'select 1;\n');
        mkdirSync(join(home, '.dbt'), { recursive: true });
        writeFileSync(join(home, '.dbt', 'profiles.yml'), 'acme:\n  target: dev\n  outputs:\n    dev:\n      type: snowflake\n      account: ACME-DEV1\n      database: dev_db\n');
        writeFileSync(join(dir, 'tmp', 'w', 'dbt_project.yml'), "name: acme\nprofile: 'acme'\n");
    });
    test.each([
        ['a prod drop, which the login cannot do', 'snow sql -c acme_dev -q "drop table prod_db.s.t"'],
        ['a file it reads', 'snow sql -c acme_dev -f /tmp/dev-login-never-written.sql'],
        ['a file written on the line', `python3 gen.py > /tmp/q.sql; snow sql -c acme_dev -f /tmp/q.sql`],
        ['a file that is not there yet', 'snow sql -c acme_dev -f /tmp/dev-login-not-there.sql'],
        ['a role and database of its own choosing', 'snow sql --connection=acme_dev --role OTHER --database prod_db -q "delete from s.t"'],
        ['after a cd', 'cd /tmp && snow sql -c acme_dev -q "truncate table s.t"'],
        ['under timeout', 'timeout 60 snow sql -c acme_dev -q "drop schema s"'],
        ['commands after the step and beside it in a pipeline', 'snow sql -c acme_dev -q "drop table t" 2>&1 | python3 -c "import sys"; HOME=/x; echo done'],
        ['a pipeline before the step', 'cat a | grep b; snow sql -c acme_dev -q "drop table t"'],
        ['external programs before the step', `sed -i 's/a/b/' /tmp/q.sql && python3 gen.py; timeout 60 snow sql -c acme_dev -f /tmp/q.sql`],
        ['PATH named on the line', 'ls $PATH; snow sql -c acme_dev -q "drop table t"'],
        ['HOME read on the line', 'cd $HOME/work && snow sql -c acme_dev -q "drop table t"'],
        ['a steering name inside the SQL itself', `snow sql -c acme_dev -q "select 'PATH', home_dir from s.t"`],
        ['a file under HOME', 'snow sql -c acme_dev -f "$HOME/q.sql"'],
        ['a shell variable the environment does not hold', 'S=dev_db.scratch; snow sql -c acme_dev -q "drop table $S.t"'],
        ['a name the Snowflake connector reads, assigned but not exported', 'TMPDIR=/tmp/w; snow sql -c acme_dev -q "drop table t"'],
        ['a quoted variable as an option value', 'R=DEV_RW; snow sql -c acme_dev --role "$R" -q "drop table t"'],
        ['echo before the step', 'echo hi; snow sql -c acme_dev -q "drop table t"'],
        ['echo to stderr before the step', 'echo start >&2 && snow sql -c acme_dev -q "drop table t"'],
        ['a loop that only prints', 'for n in a "$b"; do echo "== $n"; done; snow sql -c acme_dev -q "drop table t"'],
        ['a loop running a program, output discarded', 'for f in a b; do grep -c x "$f.log"; done > /dev/null 2>&1; snow sql -c acme_dev -q "drop table t"'],
        ['several steps with a printing loop between them', [
            'cd /tmp/w && timeout 900 snow sql -c acme_dev -f /tmp/w/a.sql > /tmp/w/a.out 2>&1',
            'grep -E "SUCCESS|rror" /tmp/w/a.out | cut -c1-160',
            'for n in one two; do echo "== $n"; done',
            'timeout 900 snow sql -c acme_dev -f /tmp/w/b.sql > /tmp/w/b.out 2>&1',
        ].join('; ')],
        ['set -e at the top of a script', [
            'set -e',
            'cd /tmp/w',
            'a=/tmp/w/out',
            `snow sql -c acme_dev -q 'TRUNCATE TABLE DEV_DB.S.T' > "$a/reset.log" 2>&1`,
            'for pass in empty normal; do',
            '    extra=()',
            '    if [ "$pass" = empty ]; then extra=(--empty); fi',
            // dbt builds in its target's listed dev database; a `cd` without `&&` leaves the start directory possible.
            '    dbt build --project-dir /tmp/w --select t "${extra[@]}" > "$a/dbt-$pass.log" 2>&1',
            'done',
        ].join('\n')],
        ['an output option, which chooses nothing about the login', 'snow sql -c acme_dev --enable-templating NONE -f /tmp/w/rates.sql -o output_format=csv > /tmp/w/rates.out'],
        ['short options with their values attached', 'snow sql -c acme_dev -ooutput_format=csv -Dday=1 -f/tmp/w/rates.sql'],
        ['a write with an output option', 'snow sql -c acme_dev --option output_file=/tmp/w/drop.log -q "drop table t"'],
        ['set -euo pipefail before the step', 'set -euo pipefail; snow sql -c acme_dev -q "drop table t"'],
        ['set +e and set -o errexit before the step', 'set +e; set -o errexit; snow sql -c acme_dev -q "drop table t"'],
        ['a file read through a filter pipeline', 'snow sql -c acme_dev -f /tmp/gen/rowcheck.sql 2>&1 | grep -E "^\\| " | grep -v "successfully created\\|^| status " | tail -8'],
        ['setup, test and teardown files in one line', [
            'cd /tmp && snow sql -c acme_dev -f /tmp/w/setup.sql --format csv 2>&1 | tail -3',
            'snow sql -c acme_dev -f /tmp/w/test.sql --format csv 2>&1 | tee /tmp/w/test.out',
            'snow sql -c acme_dev -f /tmp/w/teardown.sql --format csv 2>&1 | tail -2',
        ].join('; ')],
        ['a file named by a quoted variable set on the line', 'cd /tmp/w/q; F=/tmp/w/q/preserve.sql; snow sql -c acme_dev --format csv -f "$F" > preserve.out 2> preserve.stderr; tail -4 preserve.out; head -3 preserve.stderr'],
        ['a file written by a heredoc, read through a quoted variable', "A=/tmp/w; cat > $A/freeze.sql <<'EOF'\ncreate or replace table dev_db.s.t as select * from prod_db.s.t;\nEOF\ncd /tmp; timeout 600 snow sql -c acme_dev -f \"$A/freeze.sql\" --format csv > $A/freeze.out 2>&1; tail -16 $A/freeze.out"],
    ])('%s', (_name, command) => {
        expect(verdict(command.replaceAll('/tmp/', `${dir}/tmp/`))).toBe('allow');
    });
});

// Data sent out of the account takes a card even on a dev login, when the SQL spells it out.
describe('a dev login and data leaving the account', () => {
    test('a COPY INTO an external location takes the card on a dev login', () => {
        const result = evaluateBashCommand(`snow sql -c acme_dev -q "copy into 's3://example-bucket/x' from dev_db.s.t"`, { cwd: '/tmp' });
        expect(result.action).toBe('gate');
        expect(result.reason).toStartWith('Data leaving the account');
    });
});

describe('anything that could point the command at another login keeps the card', () => {
    afterEach(() => {
        writeScope({ user: 'AGENT_DEV_USER', account: 'ACME-DEV1', verifiedUntil: hours(24) });
        writeConnections(GOOD_CONNECTIONS);
    });
    test.each([
        ['an account override', 'snow sql -c acme_dev -a OTHER-ACCT -q "drop table t"'],
        ['a long account override', 'snow sql -c acme_dev --account=OTHER-ACCT -q "drop table t"'],
        ['an account override beside attached options', 'snow sql -c acme_dev -ooutput_format=csv --account=OTHER-ACCT -q "drop table t"'],
        ['the admin connection attached to its option', 'snow sql -c acme_dev -cacme_admin -q "drop table t"'],
        ['a user override', 'snow sql -c acme_dev --user ADMIN_USER -q "drop table t"'],
        ['a key override', 'snow sql -c acme_dev --private-key-file /tmp/k.p8 -q "drop table t"'],
        ['an authenticator override', 'snow sql -c acme_dev --authenticator externalbrowser -q "drop table t"'],
        ['a host override', 'snow sql -c acme_dev --host evil.example -q "drop table t"'],
        ['a temporary connection', 'snow sql -x --account A --user U -q "drop table t"'],
        ['a config file', 'snow sql --config-file /tmp/c.toml -c acme_dev -q "drop table t"'],
        ['two connections', 'snow sql -c acme_dev -c acme_admin -q "drop table t"'],
        ['two connections, the trusted one last', 'snow sql -c acme_admin -c acme_dev -q "drop table t"'],
        ['the admin connection', 'snow sql -c acme_admin -q "drop table t"'],
        ['SNOWFLAKE_HOME on the command', 'SNOWFLAKE_HOME=/tmp/sf snow sql -c acme_dev -q "drop table t"'],
        ['HOME set on the line', 'HOME=/tmp/h; snow sql -c acme_dev -q "drop table t"'],
        ['PATH set on the line', 'PATH=/tmp/bin; snow sql -c acme_dev -q "drop table t"'],
        ['a loop over PATH', 'for PATH in /tmp/bin; do snow sql -c acme_dev -q "drop table t"; done'],
        ['a HOME default', 'echo ${HOME:=/tmp/h}; snow sql -c acme_dev -q "drop table t"'],
        ['arithmetic', '(( HOME = 1 )); snow sql -c acme_dev -q "drop table t"'],
        ['an arithmetic expansion', 'n=$((HOME=1)); snow sql -c acme_dev -q "drop table t"'],
        ['old-style arithmetic', 'echo $[HOME=1]; snow sql -c acme_dev -q "drop table t"'],
        ['arithmetic in an array subscript', 'echo ${a[HOME=1]}; snow sql -c acme_dev -q "drop table t"'],
        ['arithmetic in a substring offset', 'echo ${x:HOME=1}; snow sql -c acme_dev -q "drop table t"'],
        ['a [[ ]] test', '[[ HOME -eq 1 ]]; snow sql -c acme_dev -q "drop table t"'],
        ['an indexed assignment', 'a[HOME=1]=x; snow sql -c acme_dev -q "drop table t"'],
        ['printf -v', `printf -v X '%s' 1; snow sql -c acme_dev -q "drop table t"`],
        ['a builtin outside the neutral set before the step', `hash -p /tmp/bin/snow snow; snow sql -c acme_dev -q "drop table t"`],
        ['echo writing a file', `echo x > /tmp/h/.snowflake/connections.toml; snow sql -c acme_dev -q "drop table t"`],
        ['echo appending to a file', `echo x >> /tmp/h/.snowflake/config.toml; snow sql -c acme_dev -q "drop table t"`],
        ['echo writing through a duplicated descriptor', `echo x >&3; snow sql -c acme_dev -q "drop table t"`],
        ['echo reading a here-string', `echo x <<< y; snow sql -c acme_dev -q "drop table t"`],
        ['echo running a command substitution', 'echo $(touch /tmp/x); snow sql -c acme_dev -q "drop table t"'],
        ['echo running a backtick substitution', 'echo `touch /tmp/x`; snow sql -c acme_dev -q "drop table t"'],
        ['echo running a process substitution', 'echo <(touch /tmp/x); snow sql -c acme_dev -q "drop table t"'],
        ['echo with an assignment prefix', 'X=1 echo hi; snow sql -c acme_dev -q "drop table t"'],
        ['printf assigning through %n', `printf '%n' HOME; snow sql -c acme_dev -q "drop table t"`],
        ['printf assigning through %n in a loop body', `for n in a; do printf '%n' PATH; done; snow sql -c acme_dev -q "drop table t"`],
        ['a loop over an integer variable, whose value is arithmetic', `for RANDOM in 'HOME=0'; do :; done; snow sql -c acme_dev -q "drop table t"`],
        ['assigning an integer variable an arithmetic value', `OPTIND='PATH=0'; snow sql -c acme_dev -q "drop table t"`],
        ['echo of arithmetic built by brace expansion', 'echo {$,}[HOME=1]; snow sql -c acme_dev -q "drop table t"'],
        ['a loop word building a subscript by brace expansion', 'for n in {$,}{a[HOME=1]}; do :; done; snow sql -c acme_dev -q "drop table t"'],
        ['an external command with arithmetic built by brace expansion', 'ls {$,}[HOME=1]; snow sql -c acme_dev -q "drop table t"'],
        ['a loop over OLDPWD', 'for OLDPWD in /x; do :; done; snow sql -c acme_dev -q "drop table t"'],
        ['a loop over the command hash', 'for BASH_CMDS in /tmp/evil; do :; done; snow sql -c acme_dev -q "drop table t"'],
        ['a loop over HOME before the step', 'for HOME in /tmp/h; do echo; done; snow sql -c acme_dev -q "drop table t"'],
        ['a loop over a name the environment holds', 'for DEV_LOGIN_TEST_EXPORTED in x; do echo; done; snow sql -c acme_dev -q "drop table t"'],
        ['a loop over a command substitution', 'for n in $(touch /tmp/x); do echo $n; done; snow sql -c acme_dev -q "drop table t"'],
        ['a loop over a backtick substitution', 'for n in `touch /tmp/x`; do echo $n; done; snow sql -c acme_dev -q "drop table t"'],
        ['a loop writing a file', 'for n in a; do echo $n; done > /tmp/f; snow sql -c acme_dev -q "drop table t"'],
        ['a loop body writing a file', 'for n in a; do echo $n > /tmp/f; done; snow sql -c acme_dev -q "drop table t"'],
        ['a loop body running a builtin', 'for n in a; do hash -p /tmp/evil snow; done; snow sql -c acme_dev -q "drop table t"'],
        ['a loop body running its variable', 'for n in /tmp/evil; do $n; done; snow sql -c acme_dev -q "drop table t"'],
        ['a loop nested in a loop', 'for n in a; do for m in b; do echo; done; done; snow sql -c acme_dev -q "drop table t"'],
        ['a loop with no word list', 'for n; do echo $n; done; snow sql -c acme_dev -q "drop table t"'],
        ['a loop joined to the step by &&', 'for n in a; do echo; done && snow sql -c acme_dev -q "drop table t"'],
        ['an arithmetic loop', 'for ((i=0; i<1; i++)); do echo; done; snow sql -c acme_dev -q "drop table t"'],
        ['a while loop', 'while false; do echo; done; snow sql -c acme_dev -q "drop table t"'],
        ['echo in a brace group', '{ echo hi; }; snow sql -c acme_dev -q "drop table t"'],
        ['echo in a subshell', '( echo hi ); snow sql -c acme_dev -q "drop table t"'],
        ['echo storing a descriptor number in HOME', 'echo hi {HOME}>/dev/null; snow sql -c acme_dev -q "drop table t"'],
        ['printf storing a descriptor number in PATH', 'printf ok {PATH}>&2; snow sql -c acme_dev -q "drop table t"'],
        ['a loop storing a descriptor number in PATH', 'for n in a; do :; done {PATH}>/dev/null; snow sql -c acme_dev -q "drop table t"'],
        ['true storing a descriptor number in HOME', 'true {HOME}>/dev/null; snow sql -c acme_dev -q "drop table t"'],
        ['cd storing a descriptor number in HOME', 'cd /tmp {HOME}>/dev/null && snow sql -c acme_dev -q "drop table t"'],
        ['EXECIGNORE set on the line', 'EXECIGNORE=/usr/local/bin/snow; snow sql -c acme_dev -q "drop table t"'],
        ['a loop over EXECIGNORE', 'for EXECIGNORE in /usr/local/bin/snow; do :; done; snow sql -c acme_dev -q "drop table t"'],
        ['test -v with an array subscript', `test -v 'a[HOME=1]'; snow sql -c acme_dev -q "drop table t"`],
        ['jobs -x running a command', `jobs -x export HOME=/tmp/other; snow sql -c acme_dev -q "drop table t"`],
        ['arithmetic in a redirect', `ls > $((HOME=1)); snow sql -c acme_dev -q "drop table t"`],
        ['arithmetic in an array assignment', `a=( $((HOME=1)) ); snow sql -c acme_dev -q "drop table t"`],
        ['printf with an option held in a variable', `OPT=-v; printf "$OPT" HOME /tmp/other; snow sql -c acme_dev -q "drop table t"`],
        ['printf with a quoted option', `printf '-v' HOME /tmp/other; snow sql -c acme_dev -q "drop table t"`],
        ['printf with an escaped option', `printf \\-v HOME /tmp/other; snow sql -c acme_dev -q "drop table t"`],
        ['printf with a brace-expanded option', `printf {-v,} HOME /tmp/other; snow sql -c acme_dev -q "drop table t"`],
        ['printf with a globbed option', `printf -[v] HOME /tmp/other; snow sql -c acme_dev -q "drop table t"`],
        ['a builtin that changes shell state', 'shopt -s lastpipe; snow sql -c acme_dev -q "drop table t"'],
        ['hash repointing snow', 'hash -p /tmp/evil snow; snow sql -c acme_dev -q "drop table t"'],
        ['set -a, which exports what the line assigns', 'set -a; X=1; snow sql -c acme_dev -q "drop table t"'],
        ['set -k, which hands the step assignments among its arguments', 'set -k; snow sql -c acme_dev --format HOME=/tmp/h -q "drop table t"'],
        ['set -e with a redirect that assigns PATH', 'set -e >/tmp/x$[PATH=10]; snow sql -c acme_dev -q "drop table prod_db.s.t"'],
        ['set -e with a here-string that assigns PATH', 'set -e <<<$[PATH=10]; snow sql -c acme_dev -q "drop table prod_db.s.t"'],
        ['set -e storing a descriptor number in PATH', 'set -e {PATH}>/dev/null; snow sql -c acme_dev -q "drop table prod_db.s.t"'],
        ['set -o allexport', 'set -o allexport; snow sql -c acme_dev -q "drop table t"'],
        ['set -x, which expands PS4', 'set -x; snow sql -c acme_dev -q "drop table t"'],
        ['set -e beside -a', 'set -e -a; snow sql -c acme_dev -q "drop table t"'],
        ['set -eo with an option outside the error ones', 'set -eo posix; snow sql -c acme_dev -q "drop table t"'],
        ['set replacing the positional parameters', 'set -- -e; snow sql -c acme_dev -q "drop table t"'],
        ['set with an assignment prefix', 'HOME=/tmp/h set -e; snow sql -c acme_dev -q "drop table t"'],
        ['a file named by an unquoted variable, which can split into options', "A=/tmp/w; cat > $A/freeze.sql <<'EOF'\ndrop table dev_db.s.t;\nEOF\ncd /tmp; timeout 600 snow sql -c acme_dev -f $A/freeze.sql --format csv > $A/freeze.out 2>&1"],
        ['cd and a loop writing files before the step', 'cd /tmp/w && for i in 1 2; do timeout 900 python3 load.py --apply > /tmp/gen/fx$i.json 2>&1; echo "exit $?"; done; snow sql -c acme_dev -q "drop schema if exists dev_db.lane" 2>&1 | tail -2'],
        ['a loop writing a file from a brace group before the step', [
            "mkdir -p /tmp/w && cd /tmp/w && for M in a b; do T=$(echo $M | tr '-' '_'); { echo \"create or replace table dev_db.s.t_$T as\"; sed -e 's/x/y/' /tmp/in_$M.sql; echo ';'; } > run_$T.sql; done; grep -n x run_*.sql",
            "cat > /tmp/q.sql <<'EOF'\ncreate or replace table dev_db.s.t as select * from dev_db.s.t;\nEOF",
            "cat > /tmp/q.sql <<'EOF'\nselect count(*) from dev_db.s.t;\nEOF",
            'snow sql -c acme_dev -f /tmp/q.sql 2>&1 | grep -v "New version"',
        ].join('\n')],
        ['exit with arithmetic that assigns', 'cd /tmp/w || exit $((HOME=1)); snow sql -c acme_dev -q "drop table t"'],
        ['type with arithmetic that assigns', 'type $[PATH=1]; snow sql -c acme_dev -q "drop table t"'],
        ['a command name that expands', '$CMD x; snow sql -c acme_dev -q "drop table t"'],
        ['arithmetic in an external command', 'ls $((HOME=1)); snow sql -c acme_dev -q "drop table t"'],
        ['assigning any name the environment holds', 'DEV_LOGIN_TEST_EXPORTED=x; snow sql -c acme_dev -q "drop table t"'],
        ['a subshell holding the step', '( snow sql -c acme_dev -q "drop table t" )'],
        ['a loop over a shell variable', 'for i in 1 2; do snow sql -c acme_dev -q "drop table t$i"; done'],
        ['PYTHONPATH named on the line', 'PYTHONPATH=/tmp/x; snow sql -c acme_dev -q "drop table t"'],
        ['a SNOWFLAKE_ name on the line', 'SNOWFLAKE_HOME=/tmp/sf; snow sql -c acme_dev -q "drop table t"'],
        ['a coprocess', 'coproc snow sql -c acme_dev -q "drop table t"'],
        ['a step xargs runs', `echo t | xargs -I{} snow sql -c acme_dev -q "drop table {}"`],
        ['a literal step xargs runs', `echo t | xargs -I{} snow sql -c acme_dev -q "drop table t"`],
        ['a literal step find runs', `find /tmp -maxdepth 0 -exec snow sql -c acme_dev -q "drop table t" \\;`],
        ['a step find runs', `find /tmp -name q.sql -exec snow sql -c acme_dev -f {} \\;`],
        ['an exported variable', 'export SNOWFLAKE_CONNECTIONS_ACME_DEV_USER=ADMIN_USER; snow sql -c acme_dev -q "drop table t"'],
        ['an unquoted variable that splits into more options', `R='DEV_RW --user ADMIN_USER'; snow sql -c acme_dev --role $R -q "drop table t"`],
        ['an unquoted command substitution', 'snow sql -c acme_dev --role $(cat /tmp/r) -q "drop table t"'],
        ['an unquoted glob', 'snow sql -c acme_dev --role DEV* -q "drop table t"'],
        ['"$@" in the step', 'snow sql -c acme_dev --role "$@" -q "drop table t"'],
        ['a function named snow', 'snow() { command snow "$@"; }; snow sql -c acme_dev -q "drop table t"'],
    ])('%s', (_name, command) => {
        expect(verdict(command)).toBe('gate');
    });

    test('arithmetic in the step itself blocks, since a substitution builds that SQL', () => {
        expect(verdict('snow sql -c acme_dev -q "drop table t$((HOME=1))"')).toBe('block');
    });

    test('a function named snow that runs SQL it is passed blocks, since that SQL is unread', () => {
        expect(verdict('snow() { command snow sql -c acme_admin -q "$5"; }; snow sql -c acme_dev -q "drop table t"')).toBe('block');
    });

    test('a subscript split from its $ by a line continuation is unreadable, so it blocks', () => {
        expect(verdict('echo $\\\n{a[HOME=1]}; snow sql -c acme_dev -q "drop table t"')).toBe('block');
    });

    test('a config reached through a symlink is never trusted', () => {
        const target = join(dir, 'elsewhere.toml');
        const link = join(home, '.snowflake', 'connections.toml');
        writeFileSync(target, GOOD_CONNECTIONS);
        rmSync(link);
        symlinkSync(target, link);
        try {
            expect(verdict('snow sql -c acme_dev -q "drop table prod_db.s.t"')).toBe('gate');
        } finally {
            rmSync(link);
            writeConnections(GOOD_CONNECTIONS);
        }
    });

    test('a config the agent can write is never trusted', () => {
        devLoginTestHooks.configLocked = realConfigLocked;
        try {
            expect(verdict('snow sql -c acme_dev -q "drop table prod_db.s.t"')).toBe('gate');
        } finally {
            devLoginTestHooks.configLocked = () => true;
        }
    });

    test.each([
        ['no verification', { user: 'AGENT_DEV_USER', account: 'ACME-DEV1' }],
        ['an expired verification', { user: 'AGENT_DEV_USER', account: 'ACME-DEV1', verifiedUntil: hours(-1) }],
        ['a verification dated too far ahead', { user: 'AGENT_DEV_USER', account: 'ACME-DEV1', verifiedUntil: hours(24 * 30) }],
        ['an unparseable date', { user: 'AGENT_DEV_USER', account: 'ACME-DEV1', verifiedUntil: 'soon' }],
        ['a different user', { user: 'ADMIN_USER', account: 'ACME-DEV1', verifiedUntil: hours(24) }],
        ['a different account', { user: 'AGENT_DEV_USER', account: 'ACME-PROD', verifiedUntil: hours(24) }],
    ])('the scope entry has %s', (_name, login) => {
        writeScope(login);
        expect(verdict('snow sql -c acme_dev -q "drop table prod_db.s.t"')).toBe('gate');
    });

    test.each([
        ['the connection is missing', '[acme_admin]\nuser = "ADMIN_USER"\naccount = "ACME-DEV1"\n', ''],
        ['the connection is defined twice', `${GOOD_CONNECTIONS}\n[acme_dev]\nuser = "ADMIN_USER"\naccount = "ACME-DEV1"\n`, ''],
        ['a key is set twice', '[acme_dev]\naccount = "ACME-DEV1"\nuser = "ADMIN_USER"\nuser = "AGENT_DEV_USER"\n', ''],
        ['it signs in with a password', `${GOOD_CONNECTIONS.replace('role = "AGENT_DEV"', 'password = "x"')}`, ''],
        ['it reads a token file', `${GOOD_CONNECTIONS.replace('role = "AGENT_DEV"', 'token_file_path = "/tmp/t"')}`, ''],
        ['it signs in through OAuth', GOOD_CONNECTIONS.replace('authenticator = "SNOWFLAKE_JWT"', 'authenticator = "OAUTH"'), ''],
        ['it names no key', GOOD_CONNECTIONS.replace('private_key_path = "/home/node/.snowflake/keys/dev/rsa_key.p8"', ''), ''],
        ['a header quoted differently', GOOD_CONNECTIONS.replace('[acme_dev]', '["acme_dev"]') + '\n[ acme_dev ]\nuser = "ADMIN_USER"\n', ''],
        ['a value that is not a string', GOOD_CONNECTIONS.replace('role = "AGENT_DEV"', 'role = 1'), ''],
    ])('%s', (_name, connections, config) => {
        writeConnections(connections, config);
        expect(verdict('snow sql -c acme_dev -q "drop table prod_db.s.t"')).toBe('gate');
    });
});

describe('the connection as NanoClaw stages it, with a query tag', () => {
    const buildFile = [
        'cd /workspace/artifacts/demo/build; cat > sql/02_build.sql <<\'EOF\'',
        'create schema if not exists dev_db.scratch_demo;',
        'create or replace table dev_db.scratch_demo.orders as select 1 id;',
        'select count(*) from dev_db.scratch_demo.orders;',
        'EOF',
        'snow sql -c acme_dev --format csv -f sql/02_build.sql > results/02.csv 2>&1; cat results/02.csv',
    ].join('\n');
    const editFile = [
        'cd /workspace/artifacts/demo/build; python3 - <<\'EOF\'',
        "p='sql/02_build.sql'; s=open(p).read(); open(p,'w').write(s.replace('1 id', '2 id'))",
        'EOF',
        'grep -n "id" sql/02_build.sql',
        'snow sql -c acme_dev --format csv -f sql/02_build.sql > results/02.csv 2>&1; tail -12 results/02.csv',
    ].join('\n');
    const wrapped = 'cd /workspace/artifacts/demo/build && snow sql -c acme_dev --format csv -f /workspace/artifacts/demo/build/sql/04.sql > results/04.csv 2>results/04.err; cat results/04.csv; head -3 results/04.err; wc -l results/04.csv; tail -n 2 results/04.csv';

    // The same wrapper around a prod statement: the trusted login is all that lets it through.
    const wrappedProd = 'cd /workspace/artifacts/demo/build && snow sql -c acme_dev --format csv -q "drop table prod_db.s.t" > results/04.csv 2>results/04.err; cat results/04.csv; head -3 results/04.err';

    beforeEach(() => {
        writeScope({ user: 'AGENT_DEV_USER', account: 'ACME-DEV1', verifiedUntil: hours(24) });
        writeConnections(STAGED_CONNECTIONS);
        mkdirSync(join(dir, 'workspace/artifacts/demo/build/sql'), { recursive: true });
        writeFileSync(join(dir, 'workspace/artifacts/demo/build/sql/02_build.sql'), 'select 1 id;\n');
        writeFileSync(join(dir, 'workspace/artifacts/demo/build/sql/04.sql'), 'select 1;\n');
    });

    test.each([
        ['a SQL file written on the line, then run', buildFile],
        ['a SQL file edited by a script, then run', editFile],
        ['a cd, output redirected to files, read-only commands after', wrapped],
        ['the same wrapper around a statement outside the dev databases', wrappedProd],
    ])('%s runs without a card', (_name, command) => {
        expect(verdict(command.replaceAll('/workspace/', `${dir}/workspace/`))).toBe('allow');
    });


    test.each([
        ['an env assignment on the step', 'TZ=UTC snow sql -c acme_dev -q "drop table prod_db.s.t"'],
        ['a SNOWFLAKE_ name on the line', 'SNOWFLAKE_CONNECTIONS_ACME_DEV_USER=ADMIN_USER snow sql -c acme_dev -q "drop table prod_db.s.t"'],
        ['an account override', 'cd /tmp && snow sql -c acme_dev --account OTHER-ACCT -q "drop table prod_db.s.t" > /tmp/o.csv'],
        ['a connection with no trusted login, on a non-dev statement', 'cd /tmp && snow sql -c acme_admin -q "drop table prod_db.s.t" > /tmp/o.csv 2>&1; cat /tmp/o.csv'],
    ])('%s keeps the card', (_name, command) => {
        expect(verdict(command)).toBe('gate');
    });

    test('a SNOWFLAKE_ variable in the environment keeps the card', () => {
        process.env.SNOWFLAKE_CONNECTIONS_ACME_DEV_USER = 'ADMIN_USER';
        try {
            expect(verdict(wrappedProd)).toBe('gate');
        } finally {
            delete process.env.SNOWFLAKE_CONNECTIONS_ACME_DEV_USER;
        }
    });

    test('a trailing command that deletes is still stopped on its own account', () => {
        const result = evaluateBashCommand(`${wrapped}; rm -rf /srv/data`, { cwd: '/tmp' });
        expect(result.action).toBe('block');
        expect((result as { reason?: string }).reason).toStartWith('BLOCKED: rm is not allowed');
    });

    test('an expired verification keeps the card', () => {
        writeScope({ user: 'AGENT_DEV_USER', account: 'ACME-DEV1', verifiedUntil: hours(-1) });
        expect(verdict(wrappedProd)).toBe('gate');
    });

    test.each([
        ['another session parameter', 'session_parameters = { TIMEZONE = "UTC" }'],
        ['a second parameter beside the tag', 'session_parameters = { QUERY_TAG = "t", TIMEZONE = "UTC" }'],
        ['a tag that is not a string', 'session_parameters = { QUERY_TAG = 1 }'],
        ['session parameters that are not a table', 'session_parameters = "QUERY_TAG=t"'],
    ])('a connection with %s is not trusted', (_name, line) => {
        writeConnections(GOOD_CONNECTIONS.replace('[acme_dev]', `[acme_dev]\n${line}`));
        expect(verdict('snow sql -c acme_dev -q "drop table prod_db.s.t"')).toBe('gate');
    });
});

// A connection the guard can't map is refused with the fix, so the agent writes it out and a listed dev one runs.
describe('a connection the guard cannot map is refused with the fix', () => {
    beforeAll(() => {
        writeScope({ user: 'AGENT_DEV_USER', account: 'ACME-DEV1', verifiedUntil: hours(24) });
        writeConnections(GOOD_CONNECTIONS);
    });
    test.each([
        ['the --environment alias', 'snow sql --environment acme_dev -q "drop table t"'],
        ['no connection', 'snow sql -q "drop table t"'],
        ['the admin connection in a shell variable', 'C=acme_admin; snow sql -c $C -q "drop table t"'],
        ['even the dev connection in a shell variable', 'C=acme_dev; snow sql -c $C -q "drop table t"'],
        ['the dev connection in a quoted variable', 'C=acme_dev; snow sql -c "$C" -q "drop table prod_db.s.t"'],
    ])('%s', (_name, command) => {
        const result = evaluateBashCommand(command, { cwd: '/tmp' });
        expect(result.action).toBe('block');
        expect(result.reason).toContain('Write the connection out: snow sql -c <connection>');
    });

});

describe('a dbt step that signs in as the verified dev login', () => {
    const PROFILES = `acme:
  target: dev
  outputs:
    dev: &dev
      type: snowflake
      account: ACME-DEV1
      user: AGENT_DEV_USER
      role: AGENT_DEV
      authenticator: SNOWFLAKE_JWT
      private_key_path: /home/node/.dbt/keys/dev/rsa_key.p8
      database: dev_db
      warehouse: dev_wh
      schema: agent
      threads: 8
      query_tag: '{"app":"agent"}'
    admin:
      <<: *dev
      user: ADMIN_USER
    password:
      <<: *dev
      password: example
`;
    let project = '';
    const run = (command: string) => evaluateBashCommand(command, { cwd: project }).action;
    const writeProfiles = (text: string) => writeFileSync(join(home, '.dbt', 'profiles.yml'), text);

    beforeAll(() => {
        project = join(dir, 'project');
        mkdirSync(join(project, 'macros'), { recursive: true });
        mkdirSync(join(home, '.dbt'), { recursive: true });
        writeFileSync(join(project, 'dbt_project.yml'), 'name: acme\nprofile: acme\n');
        writeFileSync(join(project, 'macros', 'unload.sql'), "{% macro unload() %}{% do run_query(\"copy into 's3://example-bucket/x/' from t\") %}{% endmacro %}\n");
        writeFileSync(join(project, 'macros', 'wipe.sql'), "{% macro wipe() %}{% do run_query('drop table prod_db.core.t') %}{% endmacro %}\n");
    });
    beforeEach(() => {
        writeScope({ user: 'AGENT_DEV_USER', account: 'ACME-DEV1', verifiedUntil: hours(24) });
        writeProfiles(PROFILES);
    });

    // The form the refusal asks for.
    const PINNED = () => `dbt --target dev run --profiles-dir ${join(home, '.dbt')}`;

    test.each([
        ['a full refresh', 'PINNED --full-refresh'],
        ['a dbt Cloud setting and a variable that names a database', "DBT_CLOUD_INVOCATION_CONTEXT=ci PINNED --vars '{source_database: prod_db}'"],
        ['paths and models in variables', 'cd /srv/dbt*/ && S=/srv/state; PINNED --select $MODELS --state $S/prod > $S/run.log 2>&1'],
        ['settings that would choose another login', 'export DBT_TARGET=admin DBT_PROFILES_DIR=/srv/profiles; cp /srv/profiles.yml .; PINNED --full-refresh'],
        ['a variable inside an option', 'PINNED --full-refresh --select=$MODELS --vars="{day: $D}"'],
        ['the profiles directory in quotes', 'S=/srv/state; dbt --target dev run --profiles-dir "@dbt" --full-refresh --state $S'],
        ['a loop in a subshell', 'for m in a b; do (cd /srv/$m && PINNED --full-refresh --select $m); done'],
        ['a runner', 'uv run PINNED --full-refresh'],
        ['another dbt step with its own profiles directory', 'dbt deps --profiles-dir . && PINNED --full-refresh'],
    ])('runs without a card when it is pinned to that login: %s', (_name, command) => {
        expect(run(command.replace('PINNED', PINNED()).replace('@dbt', join(home, '.dbt')))).toBe('allow');
    });

    test.each([
        ['a full refresh', 'dbt run --full-refresh'],
        ['the target only after the subcommand', 'dbt run --full-refresh --target dev'],
        ['the profiles directory not first after the subcommand', 'dbt --target dev run --full-refresh --profiles-dir @dbt'],
        ['another profiles directory in a variable', 'X="--profiles-dir /srv/profiles"; PINNED --full-refresh $X'],
        ['an option made from a variable', 'X=profiles; PINNED --full-refresh --$X-dir /srv/profiles'],
        ['a runner', 'uv run dbt run --full-refresh'],
    ])('is refused with the way to pin it: %s', (_name, command) => {
        const result = evaluateBashCommand(command.replace('PINNED', PINNED()).replace('@dbt', join(home, '.dbt')), { cwd: project });
        expect(result.action).toBe('block');
        expect(result.reason).toContain(PINNED());
    });

    test('a plain build in the dev database still runs as written', () => {
        expect(run('dbt build --select orders')).toBe('allow');
    });

    test('only the account the login was checked on counts, not one the scope entry names for dbt', () => {
        writeProfiles(PROFILES.replace('account: ACME-DEV1', 'account: acme'));
        writeFileSync(scopeFile, JSON.stringify({ snowflake: [{ connection: 'acme_dev', databases: ['dev_db'], dbtAccounts: ['acme'], login: { user: 'AGENT_DEV_USER', account: 'ACME-DEV1', verifiedUntil: hours(24) } }] }));
        expect(run(`${PINNED()} --full-refresh`)).toBe('gate');
    });

    test.each([
        ['another login\'s target', 'dbt --target admin run --profiles-dir @dbt --full-refresh'],
        ['another login\'s target after the subcommand', 'dbt run --full-refresh --target admin'],
        ['a target that carries a password too', 'dbt --target password run --profiles-dir @dbt --full-refresh'],
        ['another profiles directory later', 'dbt --target dev run --profiles-dir @dbt --full-refresh --profiles-dir /srv/profiles'],
        ['another profiles directory, quoted apart', "dbt --target dev run --profiles-dir @dbt --full-refresh --profiles''-dir /srv/profiles"],
        ['another profiles directory in the environment', 'DBT_PROFILES_DIR=/srv/profiles dbt run --full-refresh'],
        ['another profiles directory under dbt\'s newer name', 'DBT_ENGINE_PROFILES_DIR=/srv/profiles dbt run --full-refresh'],
        ['a target from the environment', 'DBT_TARGET=admin dbt run --full-refresh'],
        ['a target exported first', 'export DBT_TARGET=admin; dbt run --full-refresh'],
        ['a folder the line does not spell out', 'cd /srv/dbt*/ && dbt run --full-refresh --target dev'],
        ['a folder in a variable the line does not set', 'cd "$P" && dbt run --full-refresh'],
        ['a target in a variable', 'dbt --target $T run --profiles-dir @dbt --full-refresh'],
        ['a retry, whose target is the saved run\'s', 'dbt --target dev retry --profiles-dir @dbt'],
        ['a macro held for the SQL in it', 'dbt --target dev run-operation --profiles-dir @dbt wipe'],
        ['a macro that sends data out', 'dbt --target dev run-operation --profiles-dir @dbt unload'],
    ])('keeps its card: %s', (_name, command) => {
        expect(run(command.replace('@dbt', join(home, '.dbt')))).toBe('gate');
    });

    test.each([
        ['whose default target is another login', 'dbt run --full-refresh', PROFILES.replace('target: dev', 'target: admin')],
        ['with a second profile that has another default target', 'dbt run --full-refresh', PROFILES + 'other:\n  target: admin\n  outputs: {}\n'],
        ['with a second profile whose dev target is another login', 'PINNED --full-refresh', PROFILES + 'other:\n  outputs:\n    dev: { type: snowflake, account: ACME-DEV1, user: ADMIN_USER }\n'],
        ['that reads its user from the environment', 'PINNED --full-refresh', PROFILES.replace('user: AGENT_DEV_USER', "user: \"{{ env_var('DBT_USER') }}\"")],
        ['on another account', 'PINNED --full-refresh', PROFILES.replace('account: ACME-DEV1', 'account: ACME-PROD')],
    ])('keeps its card with a profiles file %s', (_name, command, text) => {
        writeProfiles(text);
        expect(run(command.replace('PINNED', PINNED()))).toBe('gate');
    });

    test('keeps its card when the agent can write the profiles file, or the login was not checked lately', () => {
        devLoginTestHooks.configLocked = realConfigLocked;
        try {
            expect(run(`${PINNED()} --full-refresh`)).toBe('gate');
        } finally {
            devLoginTestHooks.configLocked = () => true;
        }
        writeScope({ user: 'AGENT_DEV_USER', account: 'ACME-DEV1', verifiedUntil: hours(-1) });
        expect(run(`${PINNED()} --full-refresh`)).toBe('gate');
    });
});
