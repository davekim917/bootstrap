import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { DBT_WRITE, DEV_SCOPE_FILE_ENV, RENDER_CHANGE_REASON, SQL_EGRESS, SQL_WRITE, changesProduction, checkGatedCommand, describeGate, devLoginTestHooks, evaluateBashCommand, extractCommands } from './block-destructive-core';
import { changesProduction as vendoredChangesProduction, checkGatedCommand as vendoredCheckGatedCommand, describeGate as vendoredDescribeGate, evaluateBashCommand as vendoredEvaluate, extractCommands as vendoredExtractCommands } from '../../../workflow-agents/hooks/guards/block-destructive-core';

/**
 * PRODUCTION WRITES, AND WHO CAN READ THE DATA. SQL that deletes, overwrites or gives access off a target proven dev takes a
 * card, and so does a share or reader account. Where the guard can't name the target or read the SQL, the step is refused with
 * the fix to write it out. Reads, additions, unloads, and anything in a listed dev database stay card-free.
 */

let dir = '';
let home = '';
const saved: Record<string, string | undefined> = {};
const realConfigLocked = devLoginTestHooks.configLocked;
const hours = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();

beforeAll(() => {
    for (const k of ['HOME', DEV_SCOPE_FILE_ENV, 'OLDPWD']) saved[k] = process.env[k];
    delete process.env.OLDPWD;
    dir = mkdtempSync(join(tmpdir(), 'prod-write-cards-test-'));
    home = join(dir, 'home');
    mkdirSync(join(home, '.snowflake'), { recursive: true });
    writeFileSync(join(home, '.snowflake', 'connections.toml'), [
        '[acme_dev]', 'account = "ACME-DEV1"', 'user = "AGENT_DEV_USER"', 'authenticator = "SNOWFLAKE_JWT"',
        'private_key_path = "/home/node/.snowflake/keys/dev/rsa_key.p8"', '',
        '[acme_prod]', 'account = "ACME-PROD1"', 'user = "AGENT_USER"', '',
    ].join('\n'));
    writeFileSync(join(home, '.snowflake', 'config.toml'), '');
    mkdirSync(join(home, '.dbt'), { recursive: true });
    writeFileSync(join(home, '.dbt', 'profiles.yml'), [
        'acme:', '  target: dev', '  outputs:',
        '    dev:', '      type: snowflake', '      account: acme-dev1', '      database: dev_db',
        '    prod:', '      type: snowflake', '      account: acme-dev1', '      database: prod_db',
        'acme_prodfirst:', '  target: prod', '  outputs:',
        '    prod:', '      type: snowflake', '      account: acme-dev1', '      database: prod_db',
        'acme_far:', '  target: dev', '  outputs:',
        '    dev:', '      type: snowflake', '      account: far-acct1', '      database: dev_db', '',
    ].join('\n'));
    mkdirSync(join(dir, 'project'));
    mkdirSync(join(dir, 'project', 'models'));
    mkdirSync(join(dir, 'project', 'macros'));
    writeFileSync(join(dir, 'project', 'macros', 'ops.sql'), [
        "{% macro purge_orders() %}{% do run_query(\"delete from prod_db.core.orders where id = 1\") %}{% endmacro %}",
        "{% macro fill_dev() %}{% do run_query(\"insert into dev_db.core.t select 1\") %}{% endmacro %}",
        "{% macro count_orders() %}{% do run_query(\"select count(*) from dev_db.core.orders\") %}{% endmacro %}", '',
    ].join('\n'));
    mkdirSync(join(dir, 'farproject'));
    writeFileSync(join(dir, 'farproject', 'dbt_project.yml'), "name: far\nprofile: 'acme_far'\n");
    for (const [name, target] of [['retrydev', 'dev'], ['retryprod', 'prod'], ['retryfr', 'prod']] as const) {
        mkdirSync(join(dir, name, 'target'), { recursive: true });
        writeFileSync(join(dir, name, 'dbt_project.yml'), "name: acme\nprofile: 'acme'\n");
        writeFileSync(join(dir, name, 'target', 'run_results.json'), JSON.stringify({ args: { which: 'build', target, ...(name === 'retryfr' ? { full_refresh: true } : {}) } }));
    }
    writeFileSync(join(dir, 'project', 'load.py'), "import psycopg2\nc = psycopg2.connect('host=db.abcdefgh.supabase.co')\nc.cursor().execute('delete from orders where id = 1')\n");
    writeFileSync(join(dir, 'project', 'render-load.sql'), 'insert into orders values (1);\n');
    writeFileSync(join(dir, 'project', 'count.sql'), 'select count(*) from orders;\n');
    writeFileSync(join(dir, 'project', 'migration.sql'), 'update orders set status = 1 where id = 1;\n');
    mkdirSync(join(dir, 'blockproj', 'ops'), { recursive: true });
    writeFileSync(join(dir, 'blockproj', 'dbt_project.yml'), "name: acme\nprofile: 'acme'\nmacro-paths:\n  - ops\n");
    writeFileSync(join(dir, 'blockproj', 'ops', 'ops.sql'), [
        "{% macro wrapper() %}{% do purge_helper() %}{% endmacro %}",
        "{% macro purge_helper() %}{% do run_query(\"delete from prod_db.core.orders where id = 1\") %}{% endmacro %}",
        "{% macro block_purge() %}{% do run_query(\"delete from prod_db.core.orders where id = 1\") %}{% endmacro %}", '',
    ].join('\n'));
    mkdirSync(join(dir, 'retrynotarget', 'target'), { recursive: true });
    writeFileSync(join(dir, 'retrynotarget', 'dbt_project.yml'), "name: acme\nprofile: 'acme_prodfirst'\n");
    writeFileSync(join(dir, 'retrynotarget', 'target', 'run_results.json'), JSON.stringify({ args: { which: 'build' } }));
    mkdirSync(join(dir, 'analytics'));
    writeFileSync(join(dir, 'analytics', 'profiles.yml'), 'acme:\n  target: prod\n  outputs:\n    prod:\n      type: snowflake\n      database: prod_db\n');
    mkdirSync(join(dir, 'warehouse', 'target'), { recursive: true });
    writeFileSync(join(dir, 'warehouse', 'dbt_project.yml'), "name: acme\nprofile: 'acme'\n");
    writeFileSync(join(dir, 'warehouse', 'profiles.yml'), 'acme:\n  target: dev\n  outputs:\n    dev:\n      type: snowflake\n      database: dev_db\n');
    writeFileSync(join(dir, 'warehouse', 'target', 'run_results.json'), JSON.stringify({ args: { which: 'build', full_refresh: true } }));
    writeFileSync(join(dir, 'project', 'build.sql'), 'create table dev_db.s.t as select * from prod_db.core.orders;\n');
    writeFileSync(join(dir, 'project', 'mixed.sql'), 'drop table dev_db.s.t; drop table prod_db.core.orders;\n');
    writeFileSync(join(dir, 'project', 'dev-load.sql'), 'insert into dev_db.core.orders values (1);\n');
    writeFileSync(join(dir, 'project', 'prod-load.sql'), 'update prod_db.core.orders set status = 1 where id = 1;\n');
    mkdirSync(join(dir, 'retryprofile', 'target'), { recursive: true });
    writeFileSync(join(dir, 'retryprofile', 'dbt_project.yml'), "name: acme\nprofile: 'acme'\n");
    writeFileSync(join(dir, 'retryprofile', 'target', 'run_results.json'), JSON.stringify({ args: { which: 'build', profile: 'acme_prodfirst' } }));
    mkdirSync(join(dir, 'sfproj'));
    writeFileSync(join(dir, 'sfproj', 'dbt_project.yml'), "name: acme\nprofile: 'acme'\ndata_tests:\n  +store_failures: true\n");
    writeFileSync(join(dir, 'project', 'load.js'), "const { Client } = require('pg');\nconst c = new Client('postgres://db.abcdefgh.supabase.co/app');\nc.query('delete from orders where id = 1');\n");
    writeFileSync(join(dir, 'project', 'dbt_project.yml'), "name: acme\nprofile: 'acme'\n");
    writeFileSync(join(dir, 'project', 'load.sql'), 'update orders set status = 1 where id = 1;\n');
    writeFileSync(join(dir, 'project', 'setup.sql'), '-- setup\nuse role ops_role;\ncreate database if not exists loads;\ncreate schema if not exists loads.raw;\ngrant usage on database loads to role loads_reader;\n');
    mkdirSync(join(dir, 'project', 'local'));
    writeFileSync(join(dir, 'project', 'local', 'dbt_project.yml'), "name: acme\nprofile: 'acme'\n");
    writeFileSync(join(dir, 'project', 'local', 'profiles.yml'), 'acme:\n  target: dev\n  outputs:\n    dev:\n      type: snowflake\n      database: dev_db\n');
    const scope = join(dir, 'dev-scope.local.json');
    writeFileSync(scope, JSON.stringify({
        snowflake: [
            { connection: 'acme_dev', databases: ['dev_db'], login: { user: 'AGENT_DEV_USER', account: 'ACME-DEV1', verifiedUntil: hours(24) } },
            { connection: 'acme_shared', databases: ['dev_db'] },
        ],
        render: { resources: ['dpg-devdatabase000000001-a'] },
    }));
    process.env.HOME = home;
    process.env[DEV_SCOPE_FILE_ENV] = scope;
    devLoginTestHooks.configLocked = () => true;
});

afterAll(() => {
    devLoginTestHooks.configLocked = realConfigLocked;
    for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    }
    rmSync(dir, { recursive: true, force: true });
});

const evaluate = (command: string) => evaluateBashCommand(command.replaceAll('PROJECT', join(dir, 'project')), { cwd: dir });
const escaped = (s: string) => s.replace(/[.*+?^$()|[\]\\{}]/g, '\\$&');

const PG = 'psql -h db.example -U app -d app';
const DEV_PG = 'psql -X -h dpg-devdatabase000000001-a.oregon-postgres.render.com -U app -d app';

describe('an overwrite or a grant on a target not proven dev takes the card', () => {
    test.each([
        ['Postgres UPDATE with a WHERE', PG + ' -c "update orders set status = \'x\' where id = 1"'],
        ['Postgres GRANT', PG + ' -c "grant select on orders to reporting"'],
        ['Postgres EXPLAIN ANALYZE of an UPDATE', PG + ' -c "explain analyze update orders set a = 1 where id = 1"'],
        ['Postgres writing CTE', PG + ' -c "with n as (update orders set a = 1 where id = 1 returning id) select * from n"'],
        ['Snowflake unqualified UPDATE on a listed connection with no login', 'snow sql -c acme_shared -q "update orders set a = 1 where id = 1"'],
        ['Snowflake write outside the dev database on that connection', 'snow sql -c acme_shared -q "update prod_db.core.orders set a = 1 where id in (select id from dev_db.s.t)"'],
        ['dbt on a prod target', 'cd PROJECT && dbt run --target prod'],
        ['dbt with another profiles file, whose target is prod', 'cd PROJECT && dbt build --profiles-dir ../analytics'],
        ['psql running SQL held in a -v variable', "psql -h db.example -v q='update orders set a = 1 where id = 1' <<<':q'"],
    ])('%s', (_name, command) => {
        const result = evaluate(command);
        expect(result.action).toBe('gate');
        expect(result.reason).toMatch(new RegExp(escaped(SQL_WRITE) + '|' + escaped(DBT_WRITE)));
    });
});

describe('letting another account read the data takes the card', () => {
    test.each([
        ['a new share', 'snow sql -c acme_prod -q "create share sales_share"'],
        ['adding accounts to a share', 'snow sql -c acme_prod -q "alter share s add accounts = partner_org.partner_acct"'],
        ['a grant to a share in the dev database', 'snow sql -c acme_shared -q "grant select on table dev_db.s.t to share s"'],
        ['a reader account', 'snow sql -c acme_prod -q "create managed account reader admin_name = \'r\', admin_password = $READER_PW, type = reader"'],
        ['accounts added to a share inside EXECUTE IMMEDIATE', 'snow sql -c acme_prod -q "execute immediate \'alter share s add accounts = partner_org.partner_acct\'"'],
    ])('%s', (_name, command) => {
        const result = evaluate(command);
        expect(result.action).toBe('gate');
        expect(result.reason).toStartWith(SQL_EGRESS);
    });

    test('a reader account with its password written out is refused, so the password never reaches a card', () => {
        expect(evaluate('snow sql -c acme_prod -q "create managed account reader admin_name = \'r\', admin_password = \'x\', type = reader"').reason).toContain('literal credential');
    });

    test('SQL a dev login builds where the guard cannot read it runs', () => {
        expect(evaluate('snow sql -c acme_dev -q "execute immediate \'cop\' || \'y into @dev_db.s.out from prod_db.core.orders\'"').action).toBe('allow');
    });
});

describe('a target the guard cannot name is refused with the fix to write it out', () => {
    test.each([
        ['Postgres through a URL in a variable', 'psql "$DATABASE_URL" -c "update orders set a = 1 where id = 1"', 'write its host out'],
        ['snow on its default connection', 'snow sql -q "update prod_db.core.orders set a = 1 where id = 1"', 'Write the connection out'],
        ['snow on a connection in a variable', 'C=acme_prod; snow sql -c "$C" -q "update prod_db.core.orders set a = 1 where id = 1"', 'Write the connection out'],
        ['pg_restore --clean through a URL in a variable', 'pg_restore --clean -d "$DATABASE_URL" dump.pgdump', 'Write the server out'],
    ])('%s', (_name, command, fix) => {
        const result = evaluate(command);
        expect(result.action).toBe('block');
        expect(result.reason).toContain(fix);
    });
});

describe('reads, and writes into a listed dev target, stay card-free', () => {
    test.each([
        ['a prod read', PG + ' -c "select count(*) from orders"'],
        ['a prod read on Snowflake', 'snow sql -c acme_prod -q "select * from prod_db.core.orders limit 10"'],
        ['Postgres COPY TO STDOUT', PG + ' -c "copy (select * from orders) to stdout with csv"'],
        ['psql \\copy to a local file', PG + ' -c "\\copy orders to \'orders.csv\' csv"'],
        ['a temporary table', 'snow sql -c acme_prod -q "create temporary table t (x int)"'],
        ['a dev login writing', 'snow sql -c acme_dev -q "insert into dev_db.s.t values (1)"'],
        ['a dev write that reads only dev, on a connection with no login', 'snow sql -c acme_shared -q "insert into dev_db.s.t select * from dev_db.core.orders"'],
        ['a write on a listed dev Postgres', DEV_PG + ' -c "insert into orders values (1)"'],
        ['dbt on the default target', 'cd PROJECT && dbt build --select orders'],
        ['dbt on the dev target', 'cd PROJECT && dbt run --target dev'],
        ['dbt after a cd that may fail, from a start directory with no project', 'cd PROJECT; dbt build --select orders'],
        ['dbt on the dev target after a checkout and a copy of its packages', 'cd PROJECT; git checkout -q -- models/a.yml; [ -e dbt_packages ] || cp -r ../other/dbt_packages dbt_packages; dbt run --target dev --defer --state /tmp/state --select orders'],
        ['pg_restore listing a dump', 'pg_restore -l dump.pgdump'],
        ['a share named in a read', 'snow sql -c acme_prod -q "show grants to share s"'],
        ['listing a stage', 'snow stage list-files @dev_db.s.out'],
    ])('%s', (_name, command) => {
        expect(evaluate(command).action).toBe('allow');
    });
});

describe('a listed dev write stays card-free whatever it reads', () => {
    test.each([
        ['an insert from prod, on a connection with no login', 'snow sql -c acme_shared -q "insert into dev_db.s.t select * from prod_db.core.orders"'],
        ['a dev table built from prod, on a connection with no login', 'snow sql -c acme_shared -q "create table dev_db.s.t2 as select * from prod_db.core.orders"'],
        ['a replace joining prod to dev', 'snow sql -c acme_shared -q "create or replace table dev_db.s.t as select o.* from dev_db.s.keys k join prod_db.core.orders o on o.id = k.id"'],
        ['a merge using prod', 'snow sql -c acme_shared -q "merge into dev_db.s.t d using prod_db.core.orders p on d.id = p.id when matched then update set d.a = p.a"'],
        ['a clone of a prod table', 'snow sql -c acme_shared -q "create table dev_db.s.t3 clone prod_db.core.orders"'],
        ['prod read in a subquery', 'snow sql -c acme_shared -q "insert into dev_db.s.t select id from dev_db.s.k where id in (select id from prod_db.core.orders)"'],
        ['a load from a prod stage', 'snow sql -c acme_shared -q "copy into dev_db.s.t from @prod_db.core.landing"'],
        ['a source with no database named, on a connection with no login', 'snow sql -c acme_shared -q "insert into dev_db.s.t select * from orders"'],
        ['a dev schema cloned from a prod schema', 'snow sql -c acme_shared -q "create schema dev_db.s2 clone prod_db.core"'],
        ['an unqualified source after USE DATABASE switches to prod', 'snow sql -c acme_shared -q "use database prod_db; insert into dev_db.s.t select * from core.orders"'],
        ['a view over prod', 'snow sql -c acme_shared -q "create view dev_db.s.v as select * from prod_db.core.orders"'],
        ['a task filling a dev table from prod', 'snow sql -c acme_shared -q "create task dev_db.s.t warehouse = w as insert into dev_db.s.orders select * from prod_db.core.orders"'],
        ['the same write after different USE statements', 'snow sql -c acme_shared -q "use database prod_a; insert into dev_db.s.t select * from core.orders; use database prod_b; insert into dev_db.s.t select * from core.orders"'],
        ['a dev table built from a CTE over VALUES', 'snow sql -c acme_shared -q "create table dev_db.s.t2 as with k as (select column1 id from values (1), (2)) select id from k"'],
        ['FROM inside EXTRACT and TRIM, and IS DISTINCT FROM', "snow sql -c acme_shared -q \"insert into dev_db.s.t select extract(year from o.created_at), trim(both ' ' from o.name) from dev_db.core.orders o where o.a is distinct from o.b\""],
        ['a field path in a variant column', 'snow sql -c acme_shared -q "insert into dev_db.s.t select e.v:customer.address.city from dev_db.core.events e"'],
        ['a dev schema cloned from a dev schema', 'snow sql -c acme_shared -q "create schema dev_db.s2 clone dev_db.core"'],
        ['an unqualified source after USE DATABASE of a dev database', 'snow sql -c acme_shared -q "use database dev_db; insert into dev_db.s.t select * from core.orders"'],
        ['a verified dev login filling a dev table from prod, which it runs as any SQL', 'snow sql -c acme_dev -q "insert into dev_db.s.t select * from prod_db.core.orders"'],
        ['a verified dev login building a dev scratch table from prod', 'snow sql -c acme_dev -q "create or replace table dev_db.scratch.orders_snapshot as select * from prod_db.core.orders"'],
    ])('%s stays card-free', (_name, command) => {
        expect(evaluate(command).action).toBe('allow');
    });
});

test('a name with no database of its own follows the --database override', () => {
    const command = (database: string) => `snow sql -c acme_shared --database ${database} -q "update core.orders set a = 1 where id = 1"`;
    expect(evaluate(command('dev_db')).action).toBe('allow');
    const verdict = evaluate(command('prod_db'));
    expect(verdict.action).toBe('gate');
    expect(verdict.reason).toContain(SQL_WRITE);
});

describe('database code run by an interpreter goes through the same readers', () => {
    test.each([
        ['psycopg2 DELETE', 'python3 -c "import psycopg2; psycopg2.connect(\'host=db.abcdefgh.supabase.co\').cursor().execute(\'delete from orders where id = 1\')"'],
        ['snowflake connector DROP', 'python3 -c "from snowflake import connector; connector.connect(connection_name=\'acme_prod\').cursor().execute(\'drop table prod_db.core.orders\')"'],
        ['tsx run through npx, with pg', 'npx tsx -e "import pg from \'pg\'; new pg.Client(\'postgres://db.abcdefgh.supabase.co/app\').query(\'update orders set a = 1 where id = 1\')"'],
        ['node pg UPDATE', 'node -e "const { Client } = require(\'pg\'); new Client(\'postgres://db.abcdefgh.supabase.co/app\').query(\'update orders set a = 1 where id = 2\')"'],
        ['psql launched from python', 'python3 -c "import subprocess; subprocess.run([\'psql\', \'-h\', \'db.abcdefgh.supabase.co\', \'-c\', \'delete from orders\'])"'],
        ['a command list whose connection comes from the environment', 'python3 -c "import os, subprocess; cmd = [\'psql\', os.environ[\'SHOP_PROD_URL\'], \'-c\', \'delete from orders\']; subprocess.run(cmd)"'],
        ['a psql launch in a template placeholder', "node -e 'const { execSync } = require(\"child_process\"); console.log(`${execSync(\"psql -h db.abcdefgh.supabase.co -c \\\"delete from orders\\\"\")}`)'"],
        ['a psql launch inside a string the code runs', 'python3 -c "exec(\\"import subprocess; subprocess.run([\'psql\', \'-h\', \'db.abcdefgh.supabase.co\', \'-c\', \'delete from orders\'])\\")"'],
        ['a written .sql path the code opens, whose file writes', "python3 - <<'EOF'\nimport psycopg2\npsycopg2.connect('host=db.abcdefgh.supabase.co').cursor().execute(open('PROJECT/load.sql').read())\nEOF"],
    ])('%s against production takes the card', (_name, command) => {
        expect(evaluate(command).action).toBe('gate');
    });

    test.each([
        ['a read through psycopg2', 'python3 -c "import psycopg2; psycopg2.connect(\'host=db.example\').cursor().execute(\'select 1\')"'],
        ['code that names a driver only in a string', 'python3 -c "print(\'import psycopg2\')"'],
        ['code with no database', 'python3 -c "print(\'Update complete\')"'],
        ['a list of program names that starts with snow', 'python3 -c "tools = [\'snow\', \'dbt\', \'render\']; print(len(tools))"'],
        ['SQL a script loads from a file the guard cannot open', "python3 - <<'EOF'\nimport psycopg2\npsycopg2.connect().cursor().execute(open('missing.sql').read())\nEOF"],
        ['SQL the code builds from a variable', 'python3 -c "import sys, psycopg2; psycopg2.connect(\'host=db.example\').cursor().execute(sys.argv[1])"'],
        ['psql launched with SQL from a variable', 'python3 -c "import os, subprocess; subprocess.run([\'psql\', \'-h\', \'db.example\', \'-c\', os.environ[\'Q\']])"'],
    ])('%s stays card-free', (_name, command) => {
        expect(evaluate(command).action).toBe('allow');
    });
});

test.each([
    ['an ampersand in a literal', "snow sql -c acme_prod -q \"select 'P&L' as x\""],
    ['a template that config fills', "snow sql -c acme_prod -q 'select <% ctx.env.x %>'"],
    ['an unload whose stage --env fills', "snow sql -c acme_prod --env stage=@dev_db.raw.out -q \"copy into <% ctx.env.stage %> from dev_db.core.orders\""],
])('a template is refused with the fix: %s', (_name, command) => {
    const result = evaluate(command);
    expect(result.action).toBe('block');
    expect(result.code).toBe('snow-template');
});

describe('SQL a verified dev login runs where the guard cannot read it runs', () => {
    test.each([
        ['the output of a program piped into snow', 'some-program | snow sql -c acme_dev -i'],
        ['a URL snow fetches', 'snow sql -c acme_dev -q "!source https://example.test/x.sql"'],
    ])('%s', (_name, command) => {
        expect(evaluate(command).action).toBe('allow');
    });
});

describe('SQL the guard cannot read is not a silent allow', () => {
    test.each([
        ['SQL a command builds, in a here-string', PG + ' <<<"$(cat q.sql)"'],
        ['a here-string from such a variable', PG + ' <<<"$SQL"'],
        ['the output of a program piped into psql', 'python3 gen.py | ' + PG],
        ['the output of a program piped into snow off dev', 'some-program | snow sql -c acme_prod -i'],
        ['such output read through -i clustered after another flag', 'some-program | snow sql -c acme_prod -vi'],
        ['such output read through -i clustered before another flag', 'some-program | snow sql -c acme_prod -iv'],
        ['such output, which snow reads with no -q, -f or -i', 'some-program | snow sql -c acme_prod'],
        ['such output, with the connection glued to -c', 'some-program | snow sql -cacme_prod'],
    ])('%s is refused with the next step', (_name, command) => {
        const { action, reason } = evaluate(command);
        expect(action).toBe('block');
        expect(reason).toMatch(/^(psql|Snowflake) SQL refused: the guard can't read SQL that comes from a variable, a shell substitution or another program's output\. Write the SQL to a file in one call \(a program can print it there\), then run it in the next, with the same connection and its literal path: (psql -f|snow sql -f) <file>\./);
    });

    test('a $ inside a name that hides a statement from the scanner is refused', () => {
        expect(evaluate("snow sql -c acme_prod -q 'select a$$b; delete from prod_db.core.orders where id = 1'").action).toBe('block');
    });

    test.each([
        ['a destructive statement', 'snow sql -c acme_prod -q "drop table prod_db.core.orders"'],
        ['a change outside the database', 'terraform destroy'],
    ])('unread SQL beside %s refuses the line, whichever comes first', (_name, readable) => {
        expect(evaluate(readable).action).toBe('gate');
        for (const unread of ['some-program | snow sql -c acme_prod -i', PG + ' -f "$F"']) {
            for (const line of [`${readable}; ${unread}`, `${unread}; ${readable}`]) expect(evaluate(line).action).toBe('block');
        }
    });

    test('a write whose data holds the words of a refusal keeps its card', () => {
        expect(evaluate(PG + ` -c "update notes set body = 'a path the command line doesn''t prove' where id = 1"`).action).toBe('gate');
    });

    test('on a server it cannot name the refusal gives both steps at once, and taking them ends at the card of the write', () => {
        const step = 'also write the host out in that line, with no variable: -h <host>.';
        expect(evaluate('some-program | psql "$APP_URL"').reason).toContain(step);
        expect(evaluate('psql "$APP_URL" -f PROJECT/migration.sql').action).toBe('block');
        expect(evaluate(PG + ' -f PROJECT/migration.sql').action).toBe('gate');
        expect(evaluate('psql "$APP_URL" -f PROJECT/count.sql').action).toBe('allow');
        for (const named of ['some-program | ' + PG, 'some-program | snow sql -c acme_prod -i']) {
            expect(evaluate(named).action).toBe('block');
            expect(evaluate(named).reason).not.toContain(step);
        }
    });

    test('the next step works: a file that only reads runs, and one that writes gets its card', () => {
        expect(evaluate('snow sql -c acme_prod -f PROJECT/count.sql').action).toBe('allow');
        expect(evaluate('snow sql -c acme_prod -f PROJECT/migration.sql').action).toBe('gate');
    });
});

test('a destructive statement piped into a clustered -i is read and gates as destructive', () => {
    const result = evaluate("printf 'drop table prod_db.core.orders;' | snow sql -c acme_prod -vi");
    expect(result.action).toBe('gate');
    expect(result.reason).toContain('Destructive Snowflake SQL detected (DROP)');
});

describe('snow SQL the shell fills in in -q', () => {
    test.each([
        ['a command substitution', 'snow sql -c acme_prod -q "$(cat q.sql)"'],
        ['a heredoc in a substitution', "snow sql -c acme_prod -q \"$(cat <<'EOF'\nselect 'private'\nEOF\n)\""],
        ['--query=', 'snow sql -c acme_prod --query="$(cat q.sql)"'],
        ['a variable the line does not set', 'snow sql -c acme_prod -q "$SQL"'],
        ['such SQL after a step that takes a card', 'snow sql -c acme_prod -q "drop table prod_db.core.orders"; snow sql -c acme_prod -q "$SQL"'],
        ['such SQL piped out', 'snow sql -c acme_prod -q "$SQL" | head'],
    ])('%s is refused', (_name, command) => {
        expect(evaluate(command)).toEqual({ action: 'block', reason: "Snowflake SQL refused: the guard can't read SQL that comes from a variable or a shell substitution in -q. Write the SQL in -q with no variable or substitution, or put it in a file first, in its own call, and pass its literal path: snow sql -f <file>. Never write a secret value into the SQL; if it needs one, or the line already does this, stop and ask." });
    });

    test.each([
        ['literal SQL beside a here-string', "snow sql -c acme_prod -q 'select 1' <<< \"$INPUT\"", 'block'],
        ['Jinja beside a here-string', "snow sql -c acme_prod --enable-templating JINJA -q 'select {{ x }}' <<< \"$INPUT\"", 'block'],
        ['such SQL beside a pipe, which snow without -i does not read', 'cat a | snow sql -c acme_prod -q "$SQL"', 'block'],
        ['such SQL with -i', 'snow sql -c acme_prod -i -q "$SQL"', 'block'],
        ['such SQL with -f', 'snow sql -c acme_prod -f PROJECT/count.sql -q "$SQL"', 'block'],
        ['a write beside such SQL, which no longer takes the card', 'snow sql -c acme_prod -q "drop table prod_db.core.orders; $(cat q.sql)"', 'block'],
        ['a file named by its path that only reads', 'snow sql -c acme_prod -f PROJECT/count.sql', 'allow'],
        ['a file named by its path that writes', 'snow sql -c acme_prod -f PROJECT/migration.sql', 'gate'],
        ['a variable the line sets', 'Q="select 1"; snow sql -c acme_prod -q "$Q"', 'allow'],
        ['a value spliced into a write', 'snow sql -c acme_prod -q "delete from prod_db.core.orders where id = $ID"', 'gate'],
        ['a dev-only login, which runs any SQL', 'snow sql -c acme_dev -q "$SQL"', 'allow'],
        ['psql fed another way', PG + ' <<<"$SQL"', 'block'],
        ['such SQL in psql beside a pipe, which psql given -c does not read', 'cat a | ' + PG + ' -c "$SQL"', 'block'],
        ['such SQL in psql beside a here-string, which it does not read either', PG + ' -c "$SQL" <<<x', 'block'],
        ['such SQL in psql beside empty stdin', PG + ' -c "$SQL" </dev/null', 'block'],
        ['such SQL in psql beside an empty here-string', PG + " -c \"$SQL\" <<< ''", 'block'],
        ['such SQL in psql after true |', 'true | ' + PG + ' -c "$SQL"', 'block'],
        ['such SQL in snow beside empty stdin', 'snow sql -c acme_prod -q "$SQL" </dev/null', 'block'],
        ['a write beside such SQL in snow, beside empty stdin', 'snow sql -c acme_prod -q "drop table t; $(cat q.sql)" </dev/null', 'block'],
        ['such SQL in psql with -f /dev/null', PG + ' -f /dev/null -c "$SQL"', 'block'],
        ['such SQL in psql with -f - and empty stdin', PG + ' -c "$SQL" -f - </dev/null', 'block'],
        ['a write in a clustered -c holding a substitution', PG + ' -1c "insert into t values (\'$(date +%F)\')"', 'block'],
        ['a write in a glued -c holding a substitution', PG + ' -c"delete from t where id = $(cat id.txt)"', 'block'],
        ['a write in a shortened --comm holding a substitution', PG + ' --comm "drop table t; select $(cat q.sql)"', 'block'],
        ['a write beside such SQL in a clustered -c', PG + ' -c "drop table t" -1c "$SQL"', 'block'],
        ['a write in a glued snow -q holding a substitution', 'snow sql -c acme_prod -q"insert into t values (\'$(date +%F)\')"', 'block'],
        ['a plain variable in a clustered write', PG + ' -1c "delete from t where id = $ID"', 'gate'],
        ['such SQL in a clustered -c beside a here-string', PG + ' -1c "$SQL" <<< "$(cat q.sql)"', 'block'],
        ['such SQL in a glued -c beside a pipe', 'echo "$Y" | ' + PG + ' -c"$SQL"', 'block'],
        ['such SQL in a shortened --comm beside a heredoc', PG + ' --comm "$SQL" <<EOF\nselect $Y\nEOF', 'block'],
        ['such SQL in a clustered -c beside -f -', PG + ' -Xc "$SQL" -f - <<< "$Y"', 'block'],
        ['such SQL in a clustered -c beside another -c', PG + ' -1c "$A" -c "$B"', 'block'],
        ['such SQL in a glued snow -q beside another -q', 'snow sql -c acme_prod -q"$SQL" -q "$B"', 'block'],
        ['such SQL in a glued snow -q beside a here-string', 'snow sql -c acme_prod -q"drop table t; $(cat q.sql)" <<< "$Y"', 'block'],
        ['a write whose value a substitution prints, in psql', PG + ' -c "insert into t values (\'$(date +%F)\')"', 'block'],
        ['a write whose value a substitution prints, in snow', 'snow sql -c acme_prod -q "delete from t where id = $(cat id.txt)"', 'block'],
        ['a write whose value is a plain variable', PG + ' -c "delete from t where id = $ID"', 'gate'],
        ['a write whose value a variable set on the line holds', 'D=$(date +%F); ' + PG + ' -c "delete from t where d = \'$D\'"', 'gate'],
        ['such SQL in psql with -f', PG + ' -f PROJECT/count.sql -c "$SQL"', 'block'],
        ['such SQL in psql with --fil', PG + ' --fil PROJECT/count.sql -c "$SQL"', 'block'],
        ['a write beside such SQL in psql, which no longer takes the card', PG + ' -c "drop table t" -c "$SQL"', 'block'],
        ['a psql variable the line sets', 'Q="select 1"; ' + PG + ' -c "$Q"', 'allow'],
    ])('%s keeps its verdict', (_name, command, action) => {
        expect(evaluate(command).action).toBe(action);
    });
});

describe('psql SQL the shell fills in in -c', () => {
    test.each([
        ['a command substitution', PG + ' -c "$(cat q.sql)"'],
        ['--command=', PG + ' --command="$(cat q.sql)"'],
        ['a variable the line does not set', PG + ' -c "$SQL"'],
        ['a cluster', PG + ' -tAc "select $(date +%s)"'],
        ['such SQL after a step that takes a card', 'terraform destroy; ' + PG + ' -c "$SQL"'],
        ['such SQL on a server the guard cannot name', 'psql -X "$APP_URL" -c "$SQL"'],
        ['such SQL piped out', PG + ' -c "$SQL" | head'],
    ])('%s is refused', (_name, command) => {
        expect(evaluate(command)).toEqual({ action: 'block', reason: "psql SQL refused: the guard can't read SQL that comes from a variable or a shell substitution in -c. Write the SQL in -c with no variable or substitution, or put it in a file first, in its own call, and pass its literal path: psql -f <file>. Never write a secret value into the SQL; if it needs one, or the line already does this, stop and ask." });
    });
});

describe('a file psql runs is read whatever spelling names it', () => {
    const spellings = ['-f @', '-f@', '--file @', '--file=@', '--fil @', '--fil=@', '-Atf @'];
    test.each([['a read', 'PROJECT/count.sql', 'allow'], ['a write', 'PROJECT/migration.sql', 'gate'], ['a path the line does not prove', '"$F"', 'block']])('%s', (_name, path, action) => {
        for (const spelling of spellings) expect([spelling, evaluate(`${PG} ${spelling.replace('@', () => path)}`).action]).toEqual([spelling, action]);
    });
    test('what is piped in beside one is still read', () => {
        expect(evaluate('echo "drop table t" | ' + PG + ' --fil PROJECT/count.sql').action).toBe('gate');
    });
});

describe('SQL whose statement the shell may begin is read as SQL wholly from a variable is', () => {
    const FORMS = ['${SQL:-select 1}', '${SQL-select 1}', '${SQL:=select 1}', '${SQL:+select 1}', '${SQL:?unset}', '${SQL#x}', '${SQL%%x}', '${SQL//x/y}',
        '${SQL^^}', '${SQL,,}', '${SQL@E}', '${SQL:0:9}', '${SQL: -9}', '${SQL:-${OTHER:-select 1}}', '${SQL:-$(cat q.sql)}', '${1:-select 1}', '${@:1}',
        '${SQLS[0]}', '${SQLS[0]:-select 1}', '${A[B[0]]:-x}', '${A[${i[0]}]:-x}', '${SQL:-select 1\nfrom t}', '${SQL:-a\\}b}', '${!SQL}', '${!SQL:-select 1}', '${#SQL}', '$1', '$@', '$SQL;', '$A$B', '${A}_${B}', '$SQL where 1 = 1', ' $SQL', '; $SQL',
        '/* c */ $SQL', '-- c\n$SQL', '-- $SQL\nselect 1', 'select 1; $SQL', 'select $A$B; $SQL', 'select 1; -- $SQL', "select '${D:-2024}'; $SQL", 'select ${A:-x;y}; $SQL',
        'sel$SQL', 'select$SQL t', 'begin $SQL', 'explain analyze $SQL', 'with d as ($SQL) select 1', 'if (1 = 1) then $SQL end if'];
    for (const form of FORMS) {
        test(form, () => {
            expect(evaluate(`snow sql -c acme_prod -q "${form}"`)).toEqual(evaluate('snow sql -c acme_prod -q "$SQL"'));
            expect(evaluate(`snow sql -c acme_prod -i <<<"${form}"`).action).toBe('block');
            expect(evaluate(`${PG} -c "${form}"`)).toEqual(evaluate(PG + ' -c "$SQL"'));
            expect(evaluate(`${PG} <<<"${form}"`).action).toBe('block');
            expect(evaluate(`${PG} <<EOF\n${form}\nEOF`).action).toBe('block');
            expect(evaluate(`cat <<EOF | ${PG}\n${form}\nEOF`).action).toBe('block');
        });
    }

    // A refusal main gives on the same line stays one, whichever side of it the expansion is.
    test.each([
        ['psql "$DATABASE_URL" -c "@" -c "\\password bob"'],
        ['psql "$DATABASE_URL" -c "\\password bob" -c "@"'],
        ['psql -h "$H" -c "@" -c "alter role bob superuser"'],
        ['psql -X -h 127.0.0.1 -p 5433 -d app -c "@" -c "\\password bob"'],
        ['psql -c "@" -c "grant x to y"'],
    ])('%s stays refused', (command) => {
        for (const form of ['${V:-select 1}', '$V;', '$1']) expect(evaluate(command.replace('@', () => form)).action).toBe('block');
    });
    test.each([
        ['a default that holds a role change', 'psql "$DATABASE_URL" -c "${V:-\\password bob}"', 'block'],
        ['a here-string whose default holds one', PG + ' <<<"${V:-x; \\password bob}"', 'block'],
        ['a plain variable beside a role change, as before', 'psql "$DATABASE_URL" -c "$V" -c "\\password bob"', 'block'],
        ['an unread expansion alone, on a server the guard cannot name', 'psql "$DATABASE_URL" -c "${V:-select 1}"', 'block'],
        ['a command substitution inside an expansion after a verb, as before', 'snow sql -c acme_prod -q "select ${A:-${B}$(cat q.sql)}"', 'block'],
        ['a here-string in single quotes, which nothing expands', PG + " <<<'${V:-select 1}'", 'allow'],
        ['a here-string with an escaped expansion', PG + ' <<<"\\${V:-x}"', 'allow'],
        ['a value spliced into a here-string over two lines', PG + ' <<<"select *\nfrom t where id = $ID"', 'allow'],
        ['echo text that opens with a comment', 'echo "-- c\n$A$B" | ' + PG, 'block'],
        ['a variable the line sets, unquoted', 'Q="select 1"; snow sql -c acme_prod -q $Q', 'allow'],
    ])('%s', (_name, command, action) => {
        expect(evaluate(command).action).toBe(action);
    });

    const SPLICED = ['select * from t where id = $ID', 'select * from t where d = ${DAY:-1}', "select '$X'; select 2", 'select $A from $B.$C',
        'SELECT * FROM $T;', '(select $X)', 'use role $R', 'set x = $Y', 'show tables in $DB', 'describe table $T', 'list @$STAGE',
        'begin; select $X; commit', 'start transaction read only; select $X', 'set transaction read only; select $X', "set statement_timeout = 5000; select $X",
        'set search_path to app; select $X', 'begin isolation level serializable; set work_mem to 65536; select $X',
        "set time zone 'UTC'; select $X", 'set default_transaction_read_only = on; select $X', "set application_name = 'report'; set search_path = a, b; select $X"];
    for (const form of SPLICED) {
        test(`${form}`, () => {
            expect(evaluate(`snow sql -c acme_prod -q "${form}"`).action).toBe('allow');
            expect(evaluate(`${PG} -c "${form}"`).action).toBe('allow');
            expect(evaluate(`${PG} <<EOF\n${form}\nEOF`).action).toBe('allow');
        });
    }

    // Only one read statement, after transaction and plain session statements, may hold a value the shell fills in.
    test.each([
        ['a brace inside an expansion in a heredoc', 'select ${A:-{x}} from t', 'allow'],
        ['a CTE', 'with a as (select $X) select 1', 'block'],
        ['a second statement', "select 1; show tables like '$Y'", 'block'],
        ['a comment before it', 'select 1 -- $X', 'block'],
        ['a role change before it', 'set role admin; select $X', 'block'],
        ['a session authorization before it', 'set session authorization admin; select $X', 'block'],
        ['a local role before it', 'set local role admin; select $X', 'block'],
        ['a reset before it', 'reset all; select $X', 'block'],
        ['a value set from an expansion before it', 'set x = $Y; select $X', 'block'],
        ['a quoted value set before it', "set x = 'a'; select $X", 'block'],
        ['a setting outside the list before it', 'set x to on; select $X', 'block'],
        ['session_authorization set with =', 'set session_authorization = admin; select $X', 'block'],
        ['session_authorization set with to', 'set session_authorization to admin; select $X', 'block'],
        ['a role set with =', 'set role = admin; select $X', 'block'],
        ['a quoted role', 'set \\"role\\" = admin; select $X', 'block'],
        ['a quoted setting name', 'set \\"statement_timeout\\" = 0; select $X', 'block'],
        ['a listed setting under SESSION', 'set session statement_timeout = 0; select $X', 'block'],
        ['read-only switched off', 'set default_transaction_read_only = off; select $X', 'block'],
        ['a write after a transaction opens, which keeps its write card', 'begin; delete from t where id = $X', 'gate'],
    ])('%s is unread', (_name, form, inOption) => {
        expect(evaluate(`snow sql -c acme_prod -q "${form}"`).action).toBe(inOption);
        expect(evaluate(`${PG} -c "${form}"`).action).toBe(inOption);
        // The guard refuses what it can't read, in a heredoc as in an option; a write it can read keeps its card.
        expect(evaluate(`${PG} <<EOF\n${form}\nEOF`).action).toBe(inOption === 'gate' ? 'gate' : 'block');
    });

    test.each([
        ['a helper that runs its first argument', 'q() { psql -h db.example -U app -d app -c "$1"; }; q "select 1"'],
        ['SQL assembled in a variable', 'Q="select 1"; for t in a b; do Q="$Q union all select 2"; done; ' + PG + ' -c "$Q"'],
        ['the same in snow', 'q() { snow sql -c acme_prod -q "$1"; }; q "show tables"'],
    ])('%s is refused with a way that works', (_name, command) => {
        expect(evaluate(command).reason).toMatch(/Write the SQL in -[cq] with no variable or substitution, or put it in a file first, in its own call, and pass its literal path/);
        expect(evaluate(PG + ' -c "select 1 union all select 2"').action).toBe('allow');
        expect(evaluate(PG + ' -f PROJECT/count.sql').action).toBe('allow');
        expect(evaluate('snow sql -c acme_prod -q "show tables"').action).toBe('allow');
    });

    test.each([
        ['a ! line, then a write', 'snow sql -c acme_prod -q "select $(cat q.sql);\n!set x=1\ninsert into t values (1)"'],
        ['the same with nothing before the substitution', 'snow sql -c acme_prod -q "$(cat q.sql);\n!set x=1\ninsert into t values (1)"'],
        ['a write in another -c', PG + ' -c "select $(cat q.sql)" -c "delete from t where id = 1"'],
    ])('unread SQL in -c or -q is refused over a write card: %s', (_name, command) => {
        expect(evaluate(command).action).toBe('block');
    });

    test('each -c is read on its own, as psql runs it', () => {
        expect(evaluate(PG + ' -c "begin read only" -c "select * from t where id in ($IDS)" -c "rollback"').action).toBe('allow');
        expect(evaluate(PG + ' -c "select 1" -c "$SQL"').action).toBe('block');
    });

    test.each([
        ['unquoted', 'snow sql -c acme_prod -q ${SQL:-x}', 'block'],
        ['a default with quotes of its own', 'snow sql -c acme_prod -q "${SQL:-"select 1"}"', 'block'],
        ['a variable the line sets', 'V="select"; snow sql -c acme_prod -q "$V 1"', 'allow'],
        ['a variable the line sets, under an operator, which nothing resolves', 'SQL="select 1"; snow sql -c acme_prod -q "${SQL:-select 2}"', 'block'],
        ['in single quotes, which nothing expands', "snow sql -c acme_prod -q '${SQL:-select 1}'", 'allow'],
        ['on an option that is not SQL', 'snow sql -c acme_prod --role "${ROLE:-reader}" -q "select 1"', 'allow'],
        ['a psql backslash command, which may be any', PG + ' -c "\\d $TABLE"', 'block'],
        ['a psql backslash command with an apostrophe', PG + " <<EOF\n\\echo it's $X\nselect 1;\nEOF", 'block'],
        ['a quote inside an expansion in -q', "snow sql -c acme_prod -q \"select ${D:-'2024'} from t\"", 'block'],
        ['one in -c', PG + " -c \"select ${D:-'2024'} from t\"", 'block'],
        ['one in a here-string', PG + " <<<\"select ${D:-'2024'} from t\"", 'block'],
        ['one before an unread statement', PG + " -c \"select ${A:-it's}; $SQL\"", 'block'],
        ['one after a reading verb in a heredoc, where the parser can end it early', PG + " <<EOF\nselect ${D:-'2024'} from t\nEOF", 'block'],
        ['one before an unread statement in a heredoc', PG + " <<EOF\nselect ${A:-it's}; $SQL\nEOF", 'block'],
        ['a backslash command the expansion names', PG + ' -c "\\\\$CMD"', 'block'],
        ['one it names part of', PG + ' -c "\\\\co$C t from x.csv"', 'block'],
        ['one after SQL', PG + ' -c "select 1 \\\\$CMD"', 'block'],
        ['one in a heredoc', PG + ' <<EOF\n\\\\$CMD\nEOF', 'block'],
        ['a shell command the expansion names', PG + ' -c "\\\\! $CMD"', 'block'],
        ['a ! command the expansion names', 'snow sql -c acme_prod -q "!$CMD"', 'block'],
        ['one it names part of', 'snow sql -c acme_prod -q "!so$X q.sql"', 'block'],
        ['one in a heredoc', 'snow sql -c acme_prod -i <<EOF\nselect 1;\n!$CMD\nEOF', 'block'],
        ['a ! command with a value, which may be any', 'snow sql -c acme_prod -q "!set x=$Y"', 'block'],
        ['a written delete on the line after a ! command, in -q', 'snow sql -c acme_prod -q "!queries\ndelete from t where id = 1"', 'gate'],
        ['the same on stdin', 'snow sql -c acme_prod -i <<EOF\n!queries\ndelete from t where id = 1\nEOF', 'gate'],
        ['the same piped in', 'printf \'!queries\\ndelete from t where id = 1\\n\' | snow sql -c acme_prod -i', 'gate'],
        ['an unbalanced paren in $( ) in a heredoc cat pipes in', 'cat <<EOF | ' + PG + '\nselect $(echo "("); $SQL\nEOF', 'block'],
        ['a balanced $( ) there after a verb', 'cat <<EOF | ' + PG + '\nselect $(date +%s) from t;\nEOF', 'allow'],
        ['many statements with values, after the first', PG + ' <<EOF\n' + `select $X, '${'b'.repeat(100)}' from t;\n`.repeat(200) + 'EOF', 'block'],
        ['a backslash before a spliced value, even in a literal', PG + " <<EOF\nselect * from t where a ~ '^\\d+'\n and id = $ID;\nEOF", 'block'],
        ['a value among echo words', 'echo "select" "${A}-1" | ' + PG, 'allow'],
        ['a value printf puts after a reading verb', 'printf "select %s;" "$B-1" | ' + PG, 'allow'],
        ['a statement printf takes from its values', 'printf "%s" "$A$B" | ' + PG, 'block'],
        ['a statement echo puts together', 'echo "$A" "$B;" | ' + PG, 'block'],
        ['a client this rule does not read', 'mysql -e "${SQL:-select 1}"', 'allow'],
        ['on the dev-only login, a plain name, which its check trusts', 'snow sql -c acme_dev -q "$A$B"', 'allow'],
    ])('%s', (_name, command, action) => {
        expect(evaluate(command).action).toBe(action);
    });
});

describe('unread SQL is seen in every spelling of the option that takes SQL', () => {
    const SPELLINGS: Array<[string, string, string]> = [
        ['a cluster', PG + ' -tAc "@"', 'block'],
        ['a longer cluster', PG + ' -Atqc "@"', 'block'],
        ['a cluster with the SQL glued', PG + ' -tAc"@"', 'block'],
        ['the SQL glued', PG + ' -c"@"', 'block'],
        ['the SQL glued inside one quoted word', PG + ' "-c@"', 'block'],
        ['a long name cut short', PG + ' --comm "@"', 'block'],
        ['a long name cut short, with =', PG + ' --comm="@"', 'block'],
        ['a cluster before another -c', PG + ' -tAc "@" -c "select 1"', 'block'],
        ['a snow value glued', 'snow sql -c acme_prod -q"@"', 'block'],
        ['a snow value glued inside one quoted word', 'snow sql -c acme_prod "-q@"', 'block'],
        ['a snow cluster', 'snow sql -c acme_prod -xq "@"', 'block'],
        ['a cluster on a server the guard cannot name', 'psql "$DATABASE_URL" -tAc "@"', 'block'],
        ['beside a role change on such a server', 'psql "$DATABASE_URL" -tAc "@" -c "\\password bob"', 'block'],
    ];
    for (const [name, command, action] of SPELLINGS) {
        test(name, () => {
            for (const form of ['$SQL', '$SQL;', '${SQL:-x}', '$1', 'select 1; $SQL', '$(cat q.sql)', 'select $(cat q.sql)']) {
                expect([form, evaluate(command.replace('@', () => form)).action]).toEqual([form, action]);
            }
            for (const form of ['select * from t where id = $ID', 'select 1']) {
                const expected = command.includes('\\password') ? 'block' : 'allow';
                expect([form, evaluate(command.replace('@', () => form)).action]).toEqual([form, expected]);
            }
        });
    }

    test.each([
        ['a user', PG + ' -U "$U" -tAc "select 1"'],
        ['a field separator', PG + ' -F "$S" -tAc "select 1"'],
        ['a psql variable', PG + ' -v q="$X" -tAc "select 1"'],
        ['a snow connection, glued', 'snow sql -c"$C" -q "select 1"'],
        ['a snow template value', 'snow sql -c acme_prod -D q="$X" -q"select 1"'],
        ['SQL in single quotes, glued', "snow sql -c acme_prod -q'$SQL'"],
        ['a client this rule does not read', 'mysql -Ne "$SQL"'],
    ])('%s from a variable is not SQL', (_name, command) => {
        expect(evaluate(command).action).toBe('allow');
    });
});

test('a long word beside an expansion does not slow the reading', () => {
    const literal = 'a'.repeat(20_000);
    const started = Date.now();
    expect(evaluate(`${PG} <<EOF\nselect '${literal}${literal}${literal}' where x = $X;\nEOF`).action).toBe('allow');
    expect(evaluate(`${PG} <<EOF\n${`select '${literal}' where x = $X;\n`.repeat(21)}EOF`).action).toBe('block');
    expect(Date.now() - started).toBeLessThan(5000);
});

test('a snow connection from a variable is a connection, not SQL: a read runs and a write is refused with the fix', () => {
    expect(evaluate('snow sql -c "$CONN" -q "select 1"').action).toBe('allow');
    const write = evaluate('snow sql -c "$CONN" -q "delete from t where id = 1"');
    expect(write.action).toBe('block');
    expect(write.reason).toContain('Write the connection out');
});

test('a script that holds a psql launch only as sample text in a string stays card-free', () => {
    const script = join(dir, 'samples.ts');
    writeFileSync(script, "const rows = [\n  `python3 -c \"import subprocess; subprocess.run(['psql', '-c', 'drop table t'])\"`,\n];\nconsole.log(rows.length);\n");
    expect(evaluate(`bun ${script}`).action).toBe('allow');
});

describe('a standing grant keeps its statement classes card-free on its connection', () => {
    let previous: string | undefined;
    const withGrants = (grants: unknown) => {
        const scope = join(dir, 'dev-scope-grants.local.json');
        writeFileSync(scope, JSON.stringify({
            snowflake: [{ connection: 'acme_dev', databases: ['dev_db'], login: { user: 'AGENT_DEV_USER', account: 'ACME-DEV1', verifiedUntil: hours(24) } }],
            standingGrants: grants,
        }));
        process.env[DEV_SCOPE_FILE_ENV] = scope;
    };
    beforeAll(() => { previous = process.env[DEV_SCOPE_FILE_ENV]; });
    beforeEach(() => withGrants({ acme_ops: ['CREATE DATABASE', 'CREATE WAREHOUSE', 'ALTER WAREHOUSE', 'CREATE SHARE', 'ALTER SHARE ADD ACCOUNTS', 'CREATE MANAGED ACCOUNT', 'GRANT SELECT TO SHARE', 'GRANT REFERENCE_USAGE TO SHARE'] }));
    afterAll(() => { process.env[DEV_SCOPE_FILE_ENV] = previous; });

    test.each([
        ['a database', 'snow sql -c acme_ops -q "create database if not exists analytics_tools"'],
        ['a warehouse, then resizing it', 'snow sql -c acme_ops -q "create warehouse ops_wh warehouse_size = xsmall; alter warehouse ops_wh set warehouse_size = small"'],
        ['a share, a grant to it and a consumer account', 'snow sql -c acme_ops -q "create share sales_share; grant select on table prod_db.core.orders to share sales_share; alter share sales_share add accounts = partner_org.partner_acct"'],
        ['a reader account', "snow sql -c acme_ops -q \"create managed account reader_one admin_name = 'r1', admin_password = 'Example-pass-1', type = reader\""],
        ['a granted class beside a read', 'snow sql -c acme_ops -q "select 1; create database scratch_tools"'],
        ['a granted class after a literal umask', 'umask 077; snow sql -c acme_ops -q "create database if not exists analytics_tools"'],
    ])('%s runs without a card', (_name, command) => {
        expect(evaluate(command).action).toBe('allow');
    });

    test.each([
        ['a class the connection is not granted', 'snow sql -c acme_ops -q "update prod_db.core.orders set a = 1 where id = 1"'],
        ['a granted class beside one it is not', 'snow sql -c acme_ops -q "create database scratch_tools; update prod_db.core.orders set a = 1 where id = 1"'],
        ['a privilege on a share it is not granted', 'snow sql -c acme_ops -q "grant usage on database prod_db to share sales_share"'],
        ['a destructive statement', 'snow sql -c acme_ops -q "drop database scratch_tools"'],
        ['a role switch before a granted class', 'snow sql -c acme_ops -q "use role accountadmin; create share sales_share"'],
        ['a granted class on a connection without the grant', 'snow sql -c acme_prod -q "create share sales_share"'],
        ['a granted class with a role option', 'snow sql -c acme_ops --role accountadmin -q "create share sales_share"'],
        ['a granted class after a hash that repoints snow', 'hash -p /tmp/bin/snow snow; snow sql -c acme_ops -q "create share sales_share"'],
    ])('%s keeps its card', (_name, command) => {
        expect(evaluate(command).action).toBe('gate');
    });

    test('the grant list is empty unless the file names one', () => {
        withGrants({});
        expect(evaluate('snow sql -c acme_ops -q "create share sales_share"').action).toBe('gate');
    });

    test('a class the guard does not know voids the whole dev-scope file', () => {
        withGrants({ acme_ops: ['CREATE SHARE', 'INSERT'] });
        expect(evaluate('snow sql -c acme_ops -q "create share sales_share"').action).toBe('gate');
        expect(evaluate('snow sql -c acme_dev -q "drop table dev_db.s.t"').action).toBe('gate');
    });
});

describe('the account-admin standing grant, with the roles a connection may switch to', () => {
    let previous: string | undefined;
    beforeAll(() => {
        previous = process.env[DEV_SCOPE_FILE_ENV];
        const scope = join(dir, 'dev-scope-admin.local.json');
        writeFileSync(scope, JSON.stringify({
            snowflake: [{ connection: 'acme_dev', databases: ['dev_db'], login: { user: 'AGENT_DEV_USER', account: 'ACME-DEV1', verifiedUntil: hours(24) } }],
            standingGrants: { acme_ops: ['account-admin'] },
            ownRoles: { acme_ops: ['OPS_ROLE'] },
        }));
        process.env[DEV_SCOPE_FILE_ENV] = scope;
    });
    afterAll(() => { process.env[DEV_SCOPE_FILE_ENV] = previous; });

    test.each([
        ['a setup script under its own role', 'snow sql -c acme_ops -q "use role ops_role; create database if not exists loads; create schema if not exists loads.raw; create role if not exists loads_reader; grant usage on database loads to role loads_reader; grant role loads_reader to role ops_role"'],
        ['a warehouse and a notification integration', "snow sql -c acme_ops -q \"create warehouse if not exists loads_wh warehouse_size = xsmall; create notification integration if not exists loads_events enabled = true type = queue\""],
        ['a task whose body reads', 'snow sql -c acme_ops -q "create task loads.raw.ping warehouse = loads_wh schedule = \'60 minute\' as select 1"'],
        ['a share with its grants and a reader account', "snow sql -c acme_ops -q \"create share loads_share; grant usage on database loads to share loads_share; grant select on table loads.raw.t to share loads_share; create managed account loads_reader admin_name = 'r1', admin_password = 'Example-pass-1', type = reader\""],
        ['a revoke from a role', 'snow sql -c acme_ops -q "revoke usage on warehouse loads_wh from role loads_reader"'],
        ['a setup file it reads', 'snow sql -c acme_ops -f PROJECT/setup.sql'],
    ])('%s runs without a card', (_name, command) => {
        expect(evaluate(command).action).toBe('allow');
    });

    test.each([
        ['DML into an existing table', 'snow sql -c acme_ops -q "update loads.raw.t set a = 1 where id = 1"'],
        ['a switch to a role it is not given', 'snow sql -c acme_ops -q "use role accountadmin; create share loads_share"'],
        ['a grant to a user', 'snow sql -c acme_ops -q "grant role loads_reader to user someone"'],
        ['a replaced table, which the class leaves out', 'snow sql -c acme_ops -q "create or replace table loads.raw.t2 (id int)"'],
        ['a destructive statement', 'snow sql -c acme_ops -q "drop schema loads.raw"'],
        ['the class on a connection without it', 'snow sql -c acme_prod -q "create share loads_share"'],
        ['a setup file that also updates a table', 'snow sql -c acme_ops -f PROJECT/load.sql'],
    ])('%s keeps its card', (_name, command) => {
        expect(evaluate(command).action).toBe('gate');
    });

    test('a setup file that is not there yet is refused with the fix, not exempt', () => {
        expect(evaluate('snow sql -c acme_ops -f PROJECT/not-there.sql').action).toBe('block');
    });

    test('an own role outside the list voids the file', () => {
        const scope = join(dir, 'dev-scope-badrole.local.json');
        writeFileSync(scope, JSON.stringify({ snowflake: [{ connection: 'acme_dev', databases: ['dev_db'] }], standingGrants: { acme_ops: ['account-admin'] }, ownRoles: { acme_ops: ['ops role'] } }));
        const saved = process.env[DEV_SCOPE_FILE_ENV];
        process.env[DEV_SCOPE_FILE_ENV] = scope;
        try {
            expect(evaluate('snow sql -c acme_ops -q "create share loads_share"').action).toBe('gate');
        } finally {
            process.env[DEV_SCOPE_FILE_ENV] = saved;
        }
    });
});

describe('the card says what the step does', () => {
    test('a write names its statement and that the target is not proven dev', () => {
        const command = 'snow sql -c acme_prod -q "update prod_db.core.orders set a = 1 where id = 1"';
        const card = describeGate(command, evaluate(command).reason ?? '', dir);
        expect(card.label).toBe('UPDATE in Snowflake PROD_DB.CORE.ORDERS');
        expect(card.summary).toContain("on a target the guard can't prove is dev");
    });

    test('render psql after -o text takes the generic Render card', () => {
        const verdict = evaluate(`render -o text psql dpg-proddatabase00000001-a -c "delete from orders where id = 1"`);
        expect(verdict.action).toBe('gate');
        expect(verdict.reason).toStartWith('Production change on Render');
    });
    test('a share opened to another account leads the card and says it cannot be called back', () => {
        const command = 'snow sql -c acme_prod -q "alter share s add accounts = partner_org.partner_acct"';
        const card = describeGate(command, evaluate(command).reason ?? '', dir);
        expect(card.label).toBe('Send Snowflake data out of the account (a share)');
        expect(card.summary).toContain("can't be called back");
    });
});

describe('SQL that writes, read the way the server reads it', () => {
    test.each([
        ['a MATERIALIZED CTE that updates', PG + ' -c "with n as materialized (update orders set a = 1 where id = 1 returning id) select * from n"'],
        ['EXPLAIN ANALYZE of a writing CTE', PG + ' -c "explain analyze with n as (update orders set a = 1 where id = 1 returning id) select * from n"'],
    ])('%s takes the write card', (_name, command) => {
        const verdict = evaluate(command);
        expect(verdict.action).toBe('gate');
        expect(verdict.reason).toContain(SQL_WRITE);
    });

    test('\\lo_unlink keeps a card', () => {
        expect(evaluate(PG + ' -c "\\\\lo_unlink 1234"').action).toBe('gate');
    });

    test.each([
        ['EXPLAIN (ANALYZE FALSE) of an INSERT', PG + ' -c "explain (analyze false) insert into orders values (1)"'],
        ['a Snowflake load checked with VALIDATION_MODE', 'snow sql -c acme_prod -q "copy into prod_db.core.orders from @prod_db.core.s validation_mode = return_errors"'],
        ['a Snowflake unload checked with VALIDATION_MODE', 'snow sql -c acme_prod -q "copy into @prod_db.core.s from prod_db.core.orders validation_mode = return_rows"'],
    ])('%s only reads', (_name, command) => {
        expect(evaluate(command).action).toBe('allow');
    });
});

describe('dbt targets read the way dbt reads them', () => {
    test.each([
        ['a target before the subcommand', 'cd PROJECT && dbt --target prod build'],
        ['an attached -t', 'cd PROJECT && dbt build -tprod'],
        ['a later --target', 'cd PROJECT && dbt build --target dev --target prod'],
        ['an exported DBT_TARGET earlier on the line', 'cd PROJECT && export DBT_TARGET=prod; dbt build'],
        ['a runner that starts dbt', 'cd PROJECT && uv run dbt build --target prod'],
        ['a subdirectory of the project on another target', 'cd PROJECT/models && dbt build --target prod'],
        ['dbt retry of a prod run', 'cd __DIR__/retryprod && dbt retry'],
        ['a macro that deletes on another target', 'cd PROJECT && dbt run-operation purge_orders --target prod'],
        ['a macro that deletes on another target, from a project subdirectory', 'cd PROJECT/models && dbt run-operation purge_orders --target prod'],
        ['a runner option before run', 'cd PROJECT && uv --directory PROJECT run dbt build --target prod'],
        ['a runner directory option', 'cd PROJECT && poetry -C PROJECT run dbt build --target prod'],
        ['a runner env file', 'cd PROJECT && uv run --env-file prod.env dbt build --target prod'],
        ['a runner directory after run', 'cd PROJECT && uv run --directory PROJECT dbt build --target prod'],
    ])('%s keeps its card', (_name, command) => {
        expect(evaluate(command.replaceAll('__DIR__', dir)).action).toBe('gate');
    });

    test.each([
        ['-xt prod', '-x -t prod', 'gate'],
        ['-xtprod', '-x -tprod', 'gate'],
        ['--target prod -xt dev', '--target prod -x -t dev', 'allow'],
        ['-xft prod', '-x -f -t prod', 'gate'],
        ['-fx -t prod', '-f -x -t prod', 'gate'],
    ])('dbt build %s gets the decision and card of %s', (joined, apart, action) => {
        const [a, b] = [joined, apart].map(options => {
            const command = `cd ${join(dir, 'project')} && dbt build ${options}`;
            const { action, reason } = evaluate(command);
            return { action, reason, label: describeGate(command, reason ?? '', dir).label };
        });
        expect(a).toEqual(b);
        expect<string>(a.action).toBe(action);
    });

    test.each([
        ['a runner that starts dbt on the dev target', 'cd PROJECT && uv run dbt build'],
        ['a subdirectory of the project, whose project dbt finds above it', 'cd PROJECT/models && dbt build'],
        ['dbt test that stores failures in the dev target', 'cd PROJECT && dbt test --store-failures'],
        ['dbt retry of a dev run', 'cd __DIR__/retrydev && dbt retry'],
        ['a macro that only reads', 'cd PROJECT && dbt run-operation count_orders'],
        ['a macro that writes into the dev database', 'cd PROJECT && dbt run-operation fill_dev'],
        ['a macro that writes into the dev database, after a cd that may fail from a start directory with no project', 'cd PROJECT; dbt run-operation fill_dev'],
        ['dbt seed --full-refresh on the dev target, as on main', 'cd PROJECT && dbt seed --full-refresh'],
    ])('%s runs without a card', (_name, command) => {
        expect(evaluate(command.replaceAll('__DIR__', dir)).action).toBe('allow');
    });

    test('an account the dev-scope entry names for dbt counts as dev, and one no entry names does not', () => {
        const previous = process.env[DEV_SCOPE_FILE_ENV];
        const scope = join(dir, 'dev-scope-dbt-accounts.local.json');
        writeFileSync(scope, JSON.stringify({ snowflake: [{ connection: 'acme_dev', databases: ['dev_db'], dbtAccounts: ['FAR-ACCT1'] }] }));
        process.env[DEV_SCOPE_FILE_ENV] = scope;
        try {
            expect(evaluate('cd ' + join(dir, 'farproject') + ' && dbt build').action).toBe('allow');
            writeFileSync(scope, JSON.stringify({ snowflake: [{ connection: 'acme_dev', databases: ['dev_db'], login: { user: 'AGENT_DEV_USER', account: 'ACME-DEV1', verifiedUntil: hours(24) } }] }));
            expect(evaluate('cd ' + join(dir, 'farproject') + ' && dbt build').action).toBe('gate');
        } finally {
            process.env[DEV_SCOPE_FILE_ENV] = previous;
        }
    });
});

describe('interpreter code reaches the scanner', () => {
    test.each([
        ['a driver imported beside another module', "python3 -c \"import os, psycopg2; psycopg2.connect('host=db.abcdefgh.supabase.co').cursor().execute('delete from orders where id = 1')\""],
        ['a script handed on stdin', 'python3 < PROJECT/load.py'],
        ['a script after a preloaded module', 'node -r dotenv/config PROJECT/load.js'],
        ['a deno script after its bare -r', 'deno run -r PROJECT/load.js'],
        ['a literal EXPLAIN ANALYZE that writes', "python3 -c \"import psycopg2; psycopg2.connect('host=db.abcdefgh.supabase.co').cursor().execute('explain analyze update orders set a = 1 where id = 1')\""],
    ])('%s takes a card', (_name, command) => {
        expect(evaluate(command).action).toBe('gate');
    });
});

describe('what main ran without a card still does', () => {
    test.each([
        ['a fully qualified task whose body reads, on a listed connection with no login', "snow sql -c acme_shared -q \"create or replace task dev_db.core.ping warehouse = wh schedule = '60 minute' as select 1\""],
        ['suspending a task in the dev database', 'snow sql -c acme_shared -q "alter task dev_db.core.fill suspend"'],
        ['a task changed with SET, as on main', 'snow sql -c acme_shared -q "alter task dev_db.core.fill set warehouse = wh2"'],
        ['dropping a task in the dev database, as on main', 'snow sql -c acme_shared -q "drop task dev_db.core.fill"'],
        ['replacing a task whose body deletes from the dev database', "snow sql -c acme_shared -q \"create or replace task dev_db.core.trim warehouse = wh schedule = '60 minute' as delete from dev_db.core.t where d < current_date\""],
        ['a readable -f file on Render dev', DEV_PG + ' -f PROJECT/render-load.sql'],
        ['a task whose body writes into the dev database', "snow sql -c acme_shared -q \"create or replace task dev_db.core.fill warehouse = wh schedule = '60 minute' as insert into dev_db.core.t select 1\""],
        ['a literal \\copy FROM a file on Render dev', DEV_PG + " -c \"\\\\copy orders from 'orders.csv' csv\""],
        ['a literal dev write after a PGPASSWORD prefix', 'PGPASSWORD=example ' + DEV_PG + ' -c "insert into orders values (1)"'],
    ])('%s runs without a card', (_name, command) => {
        expect(evaluate(command).action).toBe('allow');
    });

    test.each([
        ['an alert, whose action follows THEN', "snow sql -c acme_shared -q \"create or replace alert dev_db.core.a warehouse = wh schedule = '1 minute' if (exists (select 1)) then delete from prod_db.core.t\""],
        ['a task whose body writes outside the dev database', "snow sql -c acme_shared -q \"create or replace task dev_db.core.fill warehouse = wh schedule = '60 minute' as delete from prod_db.core.t\""],
        ['PGHOST beside PGPASSWORD', 'PGPASSWORD=example PGHOST=db.example ' + DEV_PG + ' -c "update orders set a = 1 where id = 1"'],
        ['PGSERVICE', 'PGSERVICE=prod ' + DEV_PG + ' -c "update orders set a = 1 where id = 1"'],
    ])('%s keeps its card', (_name, command) => {
        expect(evaluate(command).action).not.toBe('allow');
    });

    describe('in a lab session', () => {
        let profile: string | undefined;
        beforeAll(() => { profile = process.env.NANOCLAW_INSTRUCTIONS_PROFILE; process.env.NANOCLAW_INSTRUCTIONS_PROFILE = 'lab'; });
        afterAll(() => {
            if (profile === undefined) delete process.env.NANOCLAW_INSTRUCTIONS_PROFILE;
            else process.env.NANOCLAW_INSTRUCTIONS_PROFILE = profile;
        });
        test('unreadable SQL on a lab database runs as on main', () => {
            expect(evaluate('psql -X -d lab_app -f "$F"').action).toBe('allow');
        });
    });
});

describe('a share or restore through a target that cannot be named is refused with the fix', () => {
    test('accounts added to a share on the default snow connection', () => {
        const verdict = evaluate("snow sql -q \"alter share s add accounts = partner_org.partner_acct\"");
        expect(verdict.action).toBe('block');
        expect(verdict.reason).toContain('snow sql -c <connection>');
    });
    test('a written-out server with a variable archive is resolvable', () => {
        expect(evaluate('pg_restore --clean -h db.example -U app -d app "$DUMP"').action).toBe('gate');
    });
});

describe('the card names every change the step makes', () => {
    // The card body, before the command it quotes, so a fragment of the command can't pass for a description.
    const cardOf = (command: string) => {
        const card = describeGate(command, evaluate(command).reason ?? '', dir);
        return { label: card.label, summary: card.summary.split('\nStep needing approval')[0] };
    };
    test('every share is named', () => {
        const card = cardOf('snow sql -c acme_prod -q "alter share share_a add accounts = partner_org.partner_acct; alter share share_b add accounts = partner_org.partner_acct"');
        expect(card.label).toContain('(+1 more)');
        expect(card.summary).toMatch(/\nAnd: .*share_b/i);
    });
    test('a write is named beside a destructive statement', () => {
        const card = cardOf('snow sql -c acme_prod -q "delete from prod_db.core.t; insert into prod_db.core.t2 values (1)"');
        expect(card.summary).toMatch(/\nAnd: Runs INSERT on .PROD_DB\.CORE\.T2./);
    });
    test('kinds past the first three are still named', () => {
        const card = cardOf('snow sql -c acme_prod -q "update prod_db.core.a set x = 1; update prod_db.core.b set x = 1; update prod_db.core.c set x = 1; create view prod_db.core.v as select 1"');
        expect(card.summary).toMatch(/And 1 more: .*VIEW/i);
    });
    test('UPDATE ONLY names the table', () => {
        expect(cardOf(PG + ' -c "update only orders set status = 1 where id = 1"').label).toMatch(/ORDERS/i);
    });
    test('an attached -c names its connection', () => {
        const card = cardOf('snow sql -cacme_prod -q "update prod_db.core.orders set a = 1 where id = 1"');
        expect(card.summary).toContain('connection \x60acme_prod\x60');
        expect(card.summary).not.toContain('default connection');
    });
    test('pg_restore --clean --create says the archive chooses the database it replaces', () => {
        expect(evaluate('pg_restore -h db.example -U app -d postgres --clean --create dump.pgdump').reason).toContain('the archive chooses which database it replaces');
    });
});

describe('psql input the guard cannot read takes a card', () => {
    test('-Xc "$SQL" with the SQL wholly in an unresolved variable is refused, as -c is', () => {
        expect(evaluate(PG + ' -Xc "$SQL"').reason).toStartWith('psql SQL refused');
    });
    test.todo('--file=- or -f /dev/stdin fed by a pipe the guard cannot read takes a card');
    test.todo('-v name="$X" interpolated as :name with an unresolved value takes a card');
});

describe('credentials in a SQL file stay off the card', () => {
    test.todo('a CREATE MANAGED ACCOUNT read from a -f file withholds ADMIN_PASSWORD from the card preview and summary');
    test.todo('an unload that carries a storage credential withholds it from the card');
});

describe('account-admin holds administration, never data that is overwritten', () => {
    let previous: string | undefined;
    beforeAll(() => {
        previous = process.env[DEV_SCOPE_FILE_ENV];
        const scope = join(dir, 'dev-scope-admin-review.local.json');
        writeFileSync(scope, JSON.stringify({
            snowflake: [{ connection: 'acme_dev', databases: ['dev_db'] }],
            standingGrants: { acme_ops: ['account-admin'], acme_narrow: ['CREATE DATABASE'] },
            ownRoles: { acme_ops: ['OPS_ROLE'] },
        }));
        process.env[DEV_SCOPE_FILE_ENV] = scope;
    });
    afterAll(() => { process.env[DEV_SCOPE_FILE_ENV] = previous; });

    test.each([
        ['a quoted own role', 'snow sql -c acme_ops -q \'use role "OPS_ROLE"; create database loads\''],
        ['suspending a task', 'snow sql -c acme_ops -q "alter task loads.raw.fill suspend"'],
    ])('%s runs without a card', (_name, command) => {
        expect(evaluate(command).action).toBe('allow');
    });

    test.each([
        ['a database replaced by a clone', 'snow sql -c acme_ops -q "create or replace database loads clone prod_db"'],
        ['a schema replaced by a clone', 'snow sql -c acme_ops -q "create or replace schema loads.raw clone prod_db.core"'],
        ['a replacing clone under the narrow CREATE DATABASE class', 'snow sql -c acme_narrow -q "create or replace database loads clone prod_db"'],
        ['replication enabled to another account', 'snow sql -c acme_ops -q "alter database loads enable replication to accounts partner_org.partner_acct"'],
        ['a quoted role that is not the own one', 'snow sql -c acme_ops -q \'use role "ops_role"; create share loads_share\''],
        ['a task changed to run a write', 'snow sql -c acme_ops -q "alter task loads.raw.fill modify as update loads.raw.t set a = 1 where id = 1"'],
    ])('%s keeps its card', (_name, command) => {
        expect(evaluate(command).action).toBe('gate');
    });
});

describe('one option table per CLI: snow global options, dbt repeated flags', () => {
    test.each([
        ['a repeated --project-dir, whose last is on prod', 'dbt build --project-dir PROJECT --project-dir __DIR__/retrynotarget'],
        ['a repeated --state, whose last holds a prod run', 'cd PROJECT && dbt retry --state __DIR__/retrydev/target --state __DIR__/retryprod/target'],
        ['a repeated --profile, whose last is on prod', 'cd PROJECT && dbt build --profile acme --profile acme_prodfirst'],
    ])('%s keeps its card', (_name, command) => {
        expect(evaluate(command.replaceAll('__DIR__', dir)).action).not.toBe('allow');
    });
});

describe('loads that delete from their stage, and checks that only read', () => {
    test('a load that purges its stage keeps its card on a listed connection', () => {
        expect(evaluate('snow sql -c acme_shared -q "copy into dev_db.core.t from @prod_db.core.s purge = true"').action).toBe('gate');
    });
    test('a quoted VALIDATION_MODE only reads', () => {
        expect(evaluate("snow sql -c acme_prod -q \"copy into @prod_db.core.s from prod_db.core.orders validation_mode = 'RETURN_ROWS'\"").action).toBe('allow');
    });
});

describe('dbt macros read the way dbt finds them', () => {
    test.each([
        ['a macro under a block-list macro-paths', 'cd __DIR__/blockproj && dbt run-operation block_purge --target prod'],
        ['a helper a macro calls', 'cd __DIR__/blockproj && dbt run-operation wrapper --target prod'],
    ])('%s is read for what it deletes', (_name, command) => {
        expect(evaluate(command.replaceAll('__DIR__', dir)).reason).toContain('runs destructive SQL');
    });
});

describe('interpreter options read from each runtime\'s table', () => {
    test.each([
        ['bun run with a file', 'bun run PROJECT/load.js'],
        ['node after a bare --preserve-symlinks-main', 'node --preserve-symlinks-main PROJECT/load.js'],
        ['a Python driver imported after a semicolon', "python3 -c \"import os; import psycopg2; psycopg2.connect('host=db.abcdefgh.supabase.co').cursor().execute('delete from orders where id = 1')\""],
        ['a literal UPDATE ONLY', "python3 -c \"import psycopg2; psycopg2.connect('host=db.abcdefgh.supabase.co').cursor().execute('update only orders set s = 1 where id = 1')\""],
        ['a literal UPDATE of a quoted table with a space', "python3 -c \"import psycopg2; psycopg2.connect('host=db.abcdefgh.supabase.co').cursor().execute('update \\\"my orders\\\" set s = 1 where id = 1')\""],
    ])('%s takes a card', (_name, command) => {
        expect(evaluate(command).action).toBe('gate');
    });
    test('a Python command that prints a migration handed on stdin runs as before', () => {
        expect(evaluate('python3 -c "import sys, psycopg2; print(sys.stdin.read())" < PROJECT/migration.sql').action).toBe('allow');
    });
});

describe('standing grants and roles, as Snowflake stores them', () => {
    let previous: string | undefined;
    beforeAll(() => {
        previous = process.env[DEV_SCOPE_FILE_ENV];
        const scope = join(dir, 'dev-scope-admin-r3.local.json');
        writeFileSync(scope, JSON.stringify({
            snowflake: [{ connection: 'acme_dev', databases: ['dev_db'] }],
            standingGrants: { acme_ops: ['account-admin'], acme_narrow: ['CREATE DATABASE'] },
            ownRoles: { acme_ops: ['OPS_ROLE', 'MixedRole'] },
        }));
        process.env[DEV_SCOPE_FILE_ENV] = scope;
    });
    afterAll(() => { process.env[DEV_SCOPE_FILE_ENV] = previous; });
    test.each([
        ['an unquoted switch to a mixed-case own role, which Snowflake reads as MIXEDROLE', 'snow sql -c acme_ops -q "use role mixedrole; create share loads_share"'],
    ])('%s keeps its card', (_name, command) => {
        expect(evaluate(command).action).toBe('gate');
    });
    test('a quoted mixed-case own role matches exactly', () => {
        expect(evaluate('snow sql -c acme_ops -q \'use role "MixedRole"; create share loads_share\'').action).toBe('allow');
    });
});

describe('refusals and cards for the review round', () => {
    test('pg_restore --clean with a variable -d is refused, whatever -h says', () => {
        expect(evaluate('pg_restore --clean -h db.example -d "$DATABASE_URL" dump.pgdump').action).toBe('block');
    });
    test('templated SQL on the default snow connection is refused', () => {
        expect(evaluate('snow sql --enable-templating JINJA -q "select {{ x }}"').action).toBe('block');
    });
    const body = (command: string) => describeGate(command, evaluate(command).reason ?? '', dir).summary.split('\nStep needing approval')[0];
    test('pg_restore --clean --create says it replaces the database the archive names', () => {
        expect(body('pg_restore -h db.example -U app -d postgres --clean --create dump.pgdump')).toContain('the archive chooses which database it replaces');
    });
    test('the destructive UPDATE ONLY card names the table', () => {
        expect(describeGate(PG + ' -c "update only orders set s = 1"', evaluate(PG + ' -c "update only orders set s = 1"').reason ?? '', dir).label).toMatch(/table orders/i);
    });
});

describe('final round', () => {
    test('dbt test on the dev target of a project that stores test failures runs without a card', () => {
        expect(evaluate('cd ' + join(dir, 'sfproj') + ' && dbt test').action).toBe('allow');
    });
    test('a file piped into inline code that only reads stdin is data', () => {
        expect(evaluate("cat PROJECT/load.py | python3 -c 'import sys; print(sys.stdin.read())'").action).toBe('allow');
    });
    test('a file piped into python with no code of its own is the program', () => {
        expect(evaluate('cat PROJECT/load.py | python3').action).toBe('gate');
    });
    test.each([
        ['suspending an alert', 'snow sql -c acme_shared -q "alter alert dev_db.core.a suspend"'],
        ['resuming an alert', 'snow sql -c acme_shared -q "alter alert dev_db.core.a resume"'],
        ['pausing a pipe', 'snow sql -c acme_shared -q "alter pipe dev_db.core.p set pipe_execution_paused = true"'],
    ])('%s on a listed connection with no login runs as on main', (_name, command) => {
        expect(evaluate(command).action).toBe('allow');
    });
    test('changing what an alert runs keeps its card', () => {
        expect(evaluate('snow sql -c acme_shared -q "alter alert dev_db.core.a modify action delete from prod_db.core.t"').action).toBe('gate');
    });
    test('the retry card reads the saved target from the directory the command runs in', () => {
        const at = join(dir, 'retryprod');
        const verdict = evaluateBashCommand('dbt retry', { cwd: at });
        expect(describeGate('dbt retry', verdict.reason ?? '', at).label).toBe('Run dbt retry on target prod');
    });
    test('a load that purges its stage says so on the card', () => {
        const command = 'snow sql -c acme_shared -q "copy into dev_db.core.t from @prod_db.core.s purge = true"';
        expect(describeGate(command, evaluate(command).reason ?? '', dir).label).toMatch(/PURGE/i);
    });
});

describe('review 245d', () => {
    test('dbt test with --no-store-failures runs without a card', () => {
        expect(evaluate('cd PROJECT && dbt test --target prod --no-store-failures').action).toBe('allow');
    });
    test.each([
        ['a pipe', "printf 'import psycopg2\\npsycopg2.connect(\"host=db.abcdefgh.supabase.co\").cursor().execute(\"delete from orders where id = 1\")\\n' | python3 - warehouse"],
        ['a heredoc', "python3 - warehouse <<'EOF'\nimport psycopg2\npsycopg2.connect('host=db.abcdefgh.supabase.co').cursor().execute('delete from orders where id = 1')\nEOF"],
    ])('python3 - with arguments reads the program from %s', (_name, command) => {
        expect(evaluate(command).action).toBe('gate');
    });
    test.each([
        ['a quoted alert', 'snow sql -c acme_shared -q \'alter alert dev_db.core."Daily Alert" suspend\''],
        ['a quoted pipe', 'snow sql -c acme_shared -q \'alter pipe dev_db.core."Load Pipe" set pipe_execution_paused = true\''],
    ])('pausing %s on a listed connection with no login runs as on main', (_name, command) => {
        expect(evaluate(command).action).toBe('allow');
    });
    test('a validation-only load with PURGE purges nothing', () => {
        expect(evaluate('snow sql -c acme_prod -q "copy into prod_db.core.t from @prod_db.core.s purge = true validation_mode = return_errors"').action).toBe('allow');
    });
    test('the retry card follows a relative cd to the project it reruns', () => {
        const command = 'cd retryprod && dbt retry';
        const verdict = evaluateBashCommand(command, { cwd: dir });
        expect(describeGate(command, verdict.reason ?? '', dir).label).toBe('Run dbt retry on target prod');
    });
    test('the retry card shows a saved full refresh', () => {
        const at = join(dir, 'retryfr');
        const verdict = evaluateBashCommand('dbt retry', { cwd: at });
        expect(verdict.action).toBe('gate');
        expect(describeGate('dbt retry', verdict.reason ?? '', at).label).toContain('--full-refresh');
    });
});

describe('review 245e', () => {
    test('the retry card resolves --project-dir from the directory the step runs in, as the gate does', () => {
        const command = 'cd project && dbt retry --project-dir ../retryprod';
        const verdict = evaluateBashCommand(command, { cwd: dir });
        expect(verdict.action).toBe('gate');
        expect(describeGate(command, verdict.reason ?? '', dir).label).toBe('Run dbt retry on target prod');
    });
    test('two ALTER TABLEs on one table that drop different columns are two changes', () => {
        const command = 'snow sql -c acme_prod -q "alter table prod_db.core.t drop column a; alter table prod_db.core.t drop column b"';
        expect(describeGate(command, evaluate(command).reason ?? '', dir).label).toContain('(+1 more)');
    });
});

describe('review 245f', () => {
    test('two ALTER TABLEs that drop differently quoted columns are two changes', () => {
        const command = 'snow sql -c acme_prod -q \'alter table prod_db.core.t drop column "Col A"; alter table prod_db.core.t drop column "Col B"\'';
        expect(describeGate(command, evaluate(command).reason ?? '', dir).label).toContain('(+1 more)');
    });
    test('the retry card takes the profile default from the project it read the saved run from', () => {
        const command = 'cd project && dbt retry --project-dir ../retrynotarget';
        const verdict = evaluateBashCommand(command, { cwd: dir });
        expect(describeGate(command, verdict.reason ?? '', dir).label).toBe('Run dbt retry on target prod');
    });
});

describe('review 245g', () => {
    test('the card reads profiles.yml from the working directory, apart from --project-dir, as dbt does', () => {
        const command = 'cd analytics && dbt retry --project-dir ../warehouse';
        const verdict = evaluateBashCommand(command, { cwd: dir });
        expect(verdict.action).toBe('gate');
        expect(describeGate(command, verdict.reason ?? '', dir).label).toBe('Rerun the saved dbt build with --full-refresh on target prod');
    });
    test('a profiles.yml in the working directory leaves a dev build unproven, wherever the project is', () => {
        expect(evaluate('cd analytics && dbt build --project-dir PROJECT').action).toBe('gate');
    });
});

describe('fresh review', () => {
    test('a readable -f file into a listed dev database on a connection with no login runs as on main', () => {
        expect(evaluate('snow sql -c acme_shared -f PROJECT/dev-load.sql').action).toBe('allow');
    });
    test('a readable -f file building a new dev table from prod', () => {
        expect(evaluate('snow sql -c acme_shared -f PROJECT/build.sql').action).toBe('allow');
    });
    test('a readable file with a prod drop beside a dev drop keeps its card', () => {
        expect(evaluate('snow sql -c acme_shared -f PROJECT/mixed.sql').action).toBe('gate');
    });
    test('a readable -f file into a database not listed as dev keeps its card', () => {
        expect(evaluate('snow sql -c acme_shared -f PROJECT/prod-load.sql').action).toBe('gate');
    });
    const body = (command: string) => describeGate(command, evaluate(command).reason ?? '', dir).summary.split('\nStep needing approval')[0];
    test('a connection string as the dbname names the server the card shows, over -h', () => {
        const summary = body("psql -X -h dev.example -d 'postgresql://prod.example/app' -c 'update orders set a = 1 where id = 1'");
        expect(summary).toContain('prod.example');
        expect(summary).not.toContain('dev.example');
    });
    test('the retry card uses the saved profile override', () => {
        const at = join(dir, 'retryprofile');
        const verdict = evaluateBashCommand('dbt retry', { cwd: at });
        expect(describeGate('dbt retry', verdict.reason ?? '', at).label).toBe('Run dbt retry on target prod');
    });
    test.each([
        ['two updates that differ only in a literal', "snow sql -c acme_prod -q \"update prod_db.core.t set a = 'red'; update prod_db.core.t set a = 'blue'\""],
        ['the same update twice', 'snow sql -c acme_prod -q "update prod_db.core.t set a = 1; update prod_db.core.t set a = 1"'],
    ])('%s are two changes on the card', (_name, command) => {
        expect(describeGate(command, evaluate(command).reason ?? '', dir).label).toContain('(+1 more)');
    });
});

describe('replay round', () => {
    const run = (command: string) => evaluateBashCommand(command, { cwd: dir });
    const body = (command: string) => describeGate(command, run(command).reason ?? '', dir).summary.split('\nStep needing approval')[0];
    test('SQL the guard cannot read, with no write it can see, on a server it cannot name is refused for the SQL', () => {
        const verdict = run('psql -X "$APP_URL" <<<"$(cat q.sql)"');
        expect(verdict.action).toBe('block');
        expect(verdict.reason).toStartWith("psql SQL refused: the guard can't read SQL that comes from a variable, a shell substitution or another program's output");
    });
    test('a variable set to a read, then a command named through a variable, is refused fed to psql and in -c, on a server not listed as dev', () => {
        const line = 'R=$(pwd); Q="select 1"; $R/run.sh; psql -X -h db.example -U app -d app ';
        const fed = run(line + '<<<"$Q"');
        expect(fed.action).toBe('block');
        expect(fed.reason).toStartWith('psql SQL refused');
        expect(run(line + '-c "$Q"').reason).toStartWith('psql SQL refused');
    });
    test('reads echoed around a sleep into psql on a loopback server run as on main', () => {
        expect(run('(echo "select 1"; sleep 1; echo "select 2") | psql -X -h 127.0.0.1 -p 5999 -U app -d app').action).toBe('allow');
    });
    test.each([
        ['a write it found on a server it cannot name', 'psql -X "$APP_URL" -c "update t set a = 1 where id = 2"', 'block'],
        ['a write echoed beside a sleep', '(echo "update t set a = 1 where id = 1"; sleep 1) | psql -X "$APP_URL"', 'block'],
        ['a write held in a variable set on the line', 'Q="update t set a = 1 where id = 2"; psql -X -h 127.0.0.1 -p 5999 -U app -d app -c "$Q"', 'block'],
        ['a sleep the line defines as a function', 'sleep() { echo "drop table t"; }; (echo "select 1"; sleep 1) | psql -X -h db.example -d app', 'block'],
        ['a sleep found through a moved PATH', 'PATH=/tmp/bin:$PATH; (echo "select 1"; sleep 1) | psql -X -h db.example -d app', 'block'],
        ['a restore that drops first through a written-out loopback address', 'pg_restore -h 127.0.0.1 -p 5999 -U scratch -d app --clean -L toc.list app.dump', 'gate'],
    ])('control: %s keeps its verdict', (_name, command, action) => {
        expect(run(command).action).toBe(action as 'allow' | 'gate' | 'block');
    });
    test('a restore into a server it cannot name says how to restore into a scratch Postgres', () => {
        const verdict = run('pg_restore --clean -d "$APP_URL" app.dump');
        expect(verdict.action).toBe('block');
        expect(verdict.reason).toContain('scratch-pg url <db>');
        expect(verdict.reason).toContain('runs without approval when scratch-pg\'s cluster is what listens there');
    });
    test('a multi-host URI shows every host libpq can connect to', () => {
        const summary = body("psql -X 'postgresql://primary.example:5432,failover.example:5433/app' -c 'update t set a = 1 where id = 1'");
        expect(summary).toContain('Connects using: \x60postgresql://primary.example:5432,failover.example:5433/app\x60');
    });
    test('host and dbname in a URI query override the authority and path', () => {
        const summary = body("psql -X 'postgresql://ignored.example/app?host=query.example&dbname=other' -c 'update t set a = 1 where id = 1'");
        expect(summary).toContain('\x60other\x60 on \x60query.example\x60');
        expect(summary).not.toContain('ignored.example');
    });
    test('a written host beside a dbname held in a variable shows both', () => {
        const summary = body('psql -X -h db.example "$APP_URL" -c "update t set a = 1 where id = 1"');
        expect(summary).toContain('on \x60db.example\x60, or on a server \x60$APP_URL\x60 names');
    });
});

describe('libpq URI query parameters', () => {
    const body = (command: string) => describeGate(command, evaluateBashCommand(command, { cwd: dir }).reason ?? '', dir).summary.split('\nStep needing approval')[0];
    test('the last host in the query wins, as libpq stores a repeated parameter over the one before', () => {
        const summary = body("psql -X 'postgresql://ignored.example/app?host=first.example&host=last.example' -c 'update t set a = 1 where id = 1'");
        expect(summary).toContain('on \x60last.example\x60');
        expect(summary).not.toContain('first.example');
    });
    test.each([
        ['a URI with a host list and a hostaddr list holding an empty slot', "psql -X 'postgresql://primary.example,failover.example/app?hostaddr=192.0.2.10,' -c 'update t set a = 1 where id = 1'", 'postgresql://primary.example,failover.example/app?hostaddr=192.0.2.10,'],
        ['key=value pairs with a host list and a hostaddr list holding an empty slot', "psql -X -d 'host=primary.example,failover.example hostaddr=192.0.2.10, dbname=app' -c 'update t set a = 1 where id = 1'", '-d host=primary.example,failover.example hostaddr=192.0.2.10, dbname=app'],
        ['a single host with a hostaddr', "psql -X 'postgresql://named.example/app?hostaddr=192.0.2.10' -c 'update t set a = 1 where id = 1'", 'postgresql://named.example/app?hostaddr=192.0.2.10'],
        ['a host list given with -h', "psql -X -h primary.example,failover.example -p 5432,5433 -d app -c 'update t set a = 1 where id = 1'", '-h primary.example,failover.example'],
    ])('%s: the card shows the connection parameters as written', (_name, command, written) => {
        const summary = body(command);
        expect(summary).toContain('Connects using: ');
        expect(summary).toContain('\x60' + written + '\x60');
        expect(summary).toContain('connection parameters choose');
        expect(summary).not.toMatch(/on \x60192\.0\.2\.10\x60|authenticating as/);
    });
    test('a single host with no hostaddr keeps the card that names it', () => {
        const summary = body("psql -X -h db.example -d app -c 'update t set a = 1 where id = 1'");
        expect(summary).toContain('in the PostgreSQL database \x60app\x60 on \x60db.example\x60');
        expect(summary).not.toContain('Connects using');
    });
});

describe('libpq options as psql reads them', () => {
    const body = (command: string) => describeGate(command, evaluateBashCommand(command, { cwd: dir }).reason ?? '', dir).summary.split('\nStep needing approval')[0];
    test('an attached -d counts as the last -d', () => {
        const summary = body('psql -X -h db.example.com -d staging_app -dprod_app -c "update orders set a = 1 where id = 1"');
        expect(summary).toContain('prod_app');
        expect(summary).not.toContain('staging_app');
    });
    test('a connection string splits on ASCII whitespace only, so a non-ASCII space stays inside a value', () => {
        const summary = body('psql -X "host=db.example.com dbname=prod_app dbname=staging_app" -c "update orders set a = 1 where id = 1"');
        expect(summary).toContain('\x60prod_app dbname=staging_app\x60');
        expect(summary).not.toContain('\x60staging_app\x60');
    });
});

describe('the Connects using line', () => {
    const summaryOf = (command: string, reason = evaluateBashCommand(command, { cwd: dir }).reason ?? '') =>
        describeGate(command, reason, dir).summary.split('\nStep needing approval')[0];
    test('withholds every value the literal-credential check knows as a credential, sslpassword included', () => {
        // A literal is refused before any card; the card is built here directly to check the redactor behind that.
        const command = "psql -X 'host=a.example,b.example sslpassword=Example-ssl-1 password=Example-pw-1 dbname=app' -c 'update t set a = 1 where id = 1'";
        const summary = summaryOf(command, 'PostgreSQL SQL that writes, on a target not proven dev (UPDATE) — update t set a = 1 where id = 1');
        expect(summary).toContain('sslpassword=<withheld>');
        expect(summary).toContain('password=<withheld>');
        expect(summary).not.toMatch(/Example-(?:ssl|pw)-1/);
    });
    test('reads the options as psql does, so -o -debug names an output file, not a database', () => {
        const summary = summaryOf('psql -X -h a.example,b.example -o -debug -d app -c "update t set a = 1 where id = 1"');
        expect(summary).toContain('Connects using: \x60-h a.example,b.example\x60 · \x60-d app\x60');
        expect(summary).not.toContain('-debug');
    });
});

describe('psql options read with its getopt table', () => {
    const run = (command: string) => evaluateBashCommand(command, { cwd: dir });
    const summaryOf = (command: string) => describeGate(command, run(command).reason ?? '', dir).summary.split('\nStep needing approval')[0];
    test('in a cluster, c ends it and takes the next word, so the SQL is never read as a connection string', () => {
        expect(run("psql -Xc \"update t set a = 'sslpassword=x' where id = 1\" -h db.example app").action).toBe('gate');
    });
    test('the operand after a clustered -c is the database', () => {
        const summary = summaryOf('psql -Xc "update t set a = 1 where id = 1" -h db.example app2');
        expect(summary).toContain('database \x60app2\x60');
        expect(summary).not.toContain('database \x60update');
    });
    test('a long option by an unambiguous prefix, as getopt_long accepts it', () => {
        expect(summaryOf('psql -X --dbn=prod_app -h db.example -c "update t set a = 1 where id = 1"')).toContain('database \x60prod_app\x60');
    });
});

describe('POSIXLY_CORRECT, which stops psql reading options at the first operand', () => {
    const summaryOf = (command: string) => describeGate(command, evaluateBashCommand(command, { cwd: dir }).reason ?? '', dir).summary.split('\nStep needing approval')[0];
    const command = 'psql -X app -h prod.example -c "update t set a = 1 where id = 1"';
    test('without it, an option after the database still names the server', () => {
        expect(summaryOf(command)).toContain('\x60prod.example\x60');
    });
    test('as a prefix on the step, the -h after the database is an extra argument, not the server', () => {
        expect(summaryOf('POSIXLY_CORRECT=1 ' + command)).not.toContain('prod.example');
    });
    test('inherited from the environment the guard runs in, the same', () => {
        process.env.POSIXLY_CORRECT = '';
        try {
            expect(summaryOf(command)).not.toContain('prod.example');
        } finally {
            delete process.env.POSIXLY_CORRECT;
        }
    });
});

describe('libpq connection string quoting', () => {
    const summaryOf = (command: string) => describeGate(command, evaluateBashCommand(command, { cwd: dir }).reason ?? '', dir).summary.split('\nStep needing approval')[0];
    test('a backslash-escaped space stays inside its value, so the string is three pairs', () => {
        expect(summaryOf("psql -X 'application_name=nightly\\ cleanup host=db.example dbname=app' -c 'update t set a = 1 where id = 1'")).toContain('in the PostgreSQL database \x60app\x60 on \x60db.example\x60');
    });
    test('a single-quoted value holds its spaces and an escaped quote', () => {
        expect(summaryOf("psql -X \"application_name='nightly \\' cleanup' host=db.example dbname=app\" -c 'update t set a = 1 where id = 1'")).toContain('in the PostgreSQL database \x60app\x60 on \x60db.example\x60');
    });
});

describe('a program that deletes from a production database takes a card that says where the SQL is', () => {
    const cores = [['source', evaluateBashCommand], ['vendored', vendoredEvaluate]] as const;
    const GATE_VAR = 'WIDGET_LEDGER_PROD_DATABASE_URL';
    const LEDGER_TEST = [
        "import { test } from 'node:test';",
        "import assert from 'node:assert/strict';",
        "import { spawnSync } from 'node:child_process';",
        '',
        "test('the plan writes the ledger table first', () => {",
        "    const plan = ['ledger', 'rows'];",
        "    assert.notEqual(plan[0], 'DELETE FROM ledger WHERE id = 1');",
        '});',
        '',
        "globalThis.fetch = async () => new Response('{}');",
        '',
        `const liveUrl = process.env.${GATE_VAR};`,
        `const liveSkip = liveUrl ? false : '${GATE_VAR} is not set';`,
        'function livePsql(sql) {',
        "    return spawnSync('psql', ['-X', liveUrl, '-c', sql], { env: { PATH: process.env.PATH }, encoding: 'utf8' });",
        '}',
        'function resetLedger() {',
        "    livePsql('DROP TABLE IF EXISTS ledger; CREATE TABLE ledger (id int);');",
        '}',
        '',
        "test('on a real database a second insert is refused', { skip: liveSkip }, () => {",
        '    resetLedger();',
        "    assert.equal(livePsql('insert into ledger values (1)').status, 0);",
        '});',
        '',
    ].join('\n');
    const DEPLOY_PY = [
        'import argparse',
        'import subprocess',
        '',
        'def apply(profile, schema):',
        "    subprocess.run(['snow', 'sql', '-c', profile, '-q', f'DROP SCHEMA {schema}'], check=True)",
        '',
        'def main():',
        "    parser = argparse.ArgumentParser(description='Remove the widget schemas.')",
        "    parser.add_argument('--connection', required=True)",
        "    parser.add_argument('--database', required=True)",
        "    parser.add_argument('--dry-run', action='store_true')",
        "    parser.add_argument('--version', action='version', version='1.0')",
        '    args = parser.parse_args()',
        '    if not args.dry_run:',
        "        apply(args.connection, 'WIDGETS')",
        '',
        "if __name__ == '__main__':",
        '    main()',
        '',
    ].join('\n');
    const CONNECT = "import pg from 'pg';\nconst client = new pg.Client('postgres://db.abcdefgh.supabase.co/app');\n";
    beforeAll(() => {
        mkdirSync(join(dir, 'project', 'test'), { recursive: true });
        mkdirSync(join(dir, 'project', 'scripts'), { recursive: true });
        writeFileSync(join(dir, 'project', 'test', 'ledger.test.mjs'), LEDGER_TEST);
        writeFileSync(join(dir, 'project', 'scripts', 'publish_schemas.py'), DEPLOY_PY);
        writeFileSync(join(dir, 'project', 'scripts', 'multiline.mjs'), CONNECT + "await client.query(`\n    -- refresh the table\n    delete from widgets where id = 1\n`);\n");
        writeFileSync(join(dir, 'project', 'scripts', 'quoted.mjs'), CONNECT + "await client.query(`\n    -- was: delete from widgets where id = 1\n    delete from widgets where id = 1\n`);\n");
        writeFileSync(join(dir, 'project', 'scripts', 'copy.mjs'), CONNECT + "await client.query(`\n    delete from\n        widgets where id = 1\n`);\n");
        writeFileSync(join(dir, 'project', 'scripts', 'sample.mjs'), CONNECT + "await client.query(`\n    select 'delete from widgets where id = 1' as sample;\n    delete from widgets where id = 1;\n`);\n");
        writeFileSync(join(dir, 'project', 'scripts', 'twice.mjs'), CONNECT + "await client.query(`\n    delete from widgets where id = 1;\n    delete from widgets where id = 1;\n`);\n");
        writeFileSync(join(dir, 'project', 'scripts', 'dollar.mjs'), CONNECT + "await client.query(`select $$it's delete from widgets where id = 1$$;\ndelete from widgets where id = 1;`);\n");
        writeFileSync(join(dir, 'project', 'scripts', 'placeholder.py'), "import psycopg2\ncur = psycopg2.connect('host=db.abcdefgh.supabase.co').cursor()\ncur.execute(f\"\"\"\n-- {', '.join(\n    ['a', 'b'])}\ndelete from widgets where id = 1\n\"\"\")\n");
        writeFileSync(join(dir, 'project', 'scripts', 'nested.mjs'), CONNECT + "const script = `\n  step(\n    \"delete from widgets where id = 2\"\n  )`;\nawait client.query(script);\n");
    });
    const verdict = (evaluateFn: typeof evaluateBashCommand, command: string) => evaluateFn(command.replaceAll('PROJECT', join(dir, 'project')), { cwd: dir });

    test.each([
        ['a test file run under timeout, piped to tail', 'timeout 300 node --test PROJECT/test/ledger.test.mjs 2>&1 | tail -8'],
        ['a test file named relative to a directory the line enters', 'cd PROJECT && node --test test/ledger.test.mjs'],
        ['a Python script given its connection on the line', 'python3 PROJECT/scripts/publish_schemas.py --connection acme_prod --database PROD_DB'],
    ])('%s takes the card', (_name, command) => {
        for (const [, evaluateFn] of cores) expect(verdict(evaluateFn, command).action).toBe('gate');
    });

    // How a card shows a name: over 40 characters, its first and last 18 with an ellipsis between.
    const shown = (name: string) => (name.length > 40 ? `${name.slice(0, 18)}…${name.slice(-18)}` : name);
    test.each([
        ['a test file', `${GATE_VAR}=postgres://db.example/app node --test PROJECT/test/ledger.test.mjs`, 7, 'test/ledger.test.mjs'],
        ['a test file run with nothing set, whose SQL is an assertion', 'node --test PROJECT/test/ledger.test.mjs', 7, 'test/ledger.test.mjs'],
        ['a statement on a later line of a multi-line literal, after a comment', 'node PROJECT/scripts/multiline.mjs', 5, 'scripts/multiline.mjs'],
        ['a literal inside another literal', 'node PROJECT/scripts/nested.mjs', 5, 'scripts/nested.mjs'],
        ['a statement an earlier comment in the same literal quotes', 'node PROJECT/scripts/quoted.mjs', 5, 'scripts/quoted.mjs'],
        ['a statement split across lines', 'node PROJECT/scripts/copy.mjs', 4, 'scripts/copy.mjs'],
        ['a statement an earlier statement quotes as a string', 'node PROJECT/scripts/sample.mjs', 5, 'scripts/sample.mjs'],
        ['a statement written twice', 'node PROJECT/scripts/twice.mjs', 4, 'scripts/twice.mjs'],
        ['a statement after a multi-line f-string placeholder', 'python3 PROJECT/scripts/placeholder.py', 5, 'scripts/placeholder.py'],
        ['a deploy script', 'python3 PROJECT/scripts/publish_schemas.py --connection acme_prod --database PROD_DB', 5, 'scripts/publish_schemas.py'],
    ])('the reason for %s says which line of which file the SQL is near', (_name, command, line, file) => {
        const where = `near line ${line} of ${shown(join(dir, 'project', file))}`;
        for (const [, evaluateFn] of cores) expect(verdict(evaluateFn, command).reason).toContain(where);
    });

    test('the reason for inline code says which line of the command line it is near', () => {
        const command = 'node -e "const { Client } = require(\'pg\');\nnew Client(\'postgres://db.abcdefgh.supabase.co/app\').query(\'update orders set a = 1 where id = 2\')"';
        for (const [, evaluateFn] of cores) expect(verdict(evaluateFn, command).reason).toContain('near line 2 of the code on the command line');
    });

    test('the reason that routes a card holds no location, so a directory named like a production reason routes as on main', () => {
        const base = mkdtempSync(join(tmpdir(), 'route-'));
        const relative = join(RENDER_CHANGE_REASON, 'w.mjs');
        try {
            mkdirSync(join(base, RENDER_CHANGE_REASON));
            writeFileSync(join(base, relative), "import pg from 'pg';\nconst client = new pg.Client('postgres://db.abcdefgh.supabase.co/app');\nawait client.query('DELETE FROM widgets WHERE id = 1');\n");
            const command = `node '${relative}'`;
            const cores = [
                [changesProduction, checkGatedCommand, extractCommands, evaluateBashCommand, describeGate],
                [vendoredChangesProduction, vendoredCheckGatedCommand, vendoredExtractCommands, vendoredEvaluate, vendoredDescribeGate],
            ] as const;
            for (const [routes, check, extract, evaluateFn, card] of cores) {
                const [step] = extract(command);
                step.script!.cwd = base;
                const routed = check(step) ?? '';
                expect(routed).toContain('code that reaches a database');
                expect(routed).not.toContain('near line');
                expect(routes(command, base)).toBe(false);
                const reason = evaluateFn(command, { cwd: base }).reason ?? '';
                expect(card(command, reason, base).summary).toContain(`near line 3 of ${shown(join(base, relative))}`);
            }
        } finally {
            rmSync(base, { recursive: true, force: true });
        }
    });

    test('a statement the lookup cannot find, behind a quote it reads as unclosed, keeps the card with no location', () => {
        for (const [, evaluateFn] of cores) {
            const verdict = evaluateFn(`node ${join(dir, 'project', 'scripts', 'dollar.mjs')}`, { cwd: dir });
            expect(verdict.action).toBe('gate');
            expect(verdict.reason).not.toContain('near line');
        }
    });

    test('a statement whose name is longer than the lookup keeps of each word is still found on its own line', () => {
        const script = join(dir, 'project', 'scripts', 'long-name.mjs');
        writeFileSync(script, `${CONNECT}await client.query(\`\n    -- load\n    delete from ${'w'.repeat(70)} where id = 1\n\`);\n`);
        for (const [, evaluateFn] of cores) expect(evaluateFn(`node ${script}`, { cwd: dir }).reason).toContain(`near line 5 of ${shown(script)}`);
    });

    test('a step that reads several files names none of them', () => {
        const a = join(dir, 'project', 'scripts', 'part-a.js');
        const b = join(dir, 'project', 'scripts', 'part-b.js');
        writeFileSync(a, CONNECT);
        writeFileSync(b, "await client.query('DELETE FROM t WHERE id = 1');\n");
        for (const [, evaluateFn] of cores) {
            const reason = evaluateFn(`cat ${a} ${b} | node -`, { cwd: dir }).reason ?? '';
            expect(reason).toContain('near line 1 of the code piped in');
            expect(reason).not.toContain('part-');
        }
    });

    test('a step whose code is a file and piped text names no file', () => {
        // The comment's backtick opens a literal that the piped text closes, so the statement the card quotes starts in
        // the file and sits in the pipe.
        const prefix = join(dir, 'project', 'scripts', 'prefix.js');
        writeFileSync(prefix, "import pg from 'pg';\nconst client = new pg.Client('postgres://db.abcdefgh.supabase.co/app'); // `\n");
        const command = `printf 'DELETE FROM t WHERE id = 1\\n\`;\\n' | node - < ${prefix}`;
        for (const [, evaluateFn] of cores) {
            const reason = evaluateFn(command, { cwd: dir }).reason ?? '';
            expect(reason).toContain('of the code on stdin');
            expect(reason).not.toContain('prefix.js');
        }
    });

    test('a long unbroken value in the statement keeps the card', () => {
        const script = join(dir, 'project', 'scripts', 'long-value.mjs');
        writeFileSync(script, `${CONNECT}await client.query('delete from ${'w'.repeat(100_000)} where id = 1');\n`);
        for (const [, evaluateFn] of cores) expect(evaluateFn(`node ${script}`, { cwd: dir }).action).toBe('gate');
    });

    test('a script the line writes is named as the code this line writes, never by a file name', () => {
        const base = mkdtempSync(join(tmpdir(), 'written-'));
        try {
            mkdirSync(join(base, 'sub'));
            const command = "pushd sub && cat > w.py <<'EOF'\nimport psycopg2\npsycopg2.connect('host=db.abcdefgh.supabase.co').cursor().execute('delete from t where id = 1')\nEOF\npython3 w.py";
            for (const [evaluateFn, card] of [[evaluateBashCommand, describeGate], [vendoredEvaluate, vendoredDescribeGate]] as const) {
                const reason = evaluateFn(command, { cwd: base }).reason ?? '';
                expect(reason).toContain('near line 2 of the code this line writes');
                expect(card(command, reason, base).summary).not.toContain('of w.py');
            }
        } finally {
            rmSync(base, { recursive: true, force: true });
        }
    });

    test.each([
        ['pushd', 'pushd sub && node w.mjs'],
        ['a cd in a subshell', '(cd sub && node w.mjs)'],
        ['env --chdir', 'env --chdir=sub node w.mjs'],
    ])('a step that %s moves names the file by its path, since the card\'s directory does not follow', (_name, command) => {
        const base = mkdtempSync(join(tmpdir(), 'moved-'));
        const script = join(base, 'sub', 'w.mjs');
        try {
            mkdirSync(join(base, 'sub'));
            writeFileSync(script, CONNECT + "await client.query('DELETE FROM widgets WHERE id = 1');\n");
            for (const [evaluateFn, card] of [[evaluateBashCommand, describeGate], [vendoredEvaluate, vendoredDescribeGate]] as const) {
                const reason = evaluateFn(command, { cwd: base }).reason ?? '';
                expect(reason).toContain(`near line 3 of ${shown(script)}`);
                expect(card(command, reason, base).summary).not.toContain('near line 3 of w.mjs');
            }
        } finally {
            rmSync(base, { recursive: true, force: true });
        }
    });

    test('a card for a script with a long path keeps the line and both ends of the name', () => {
        const deep = join(dir, 'project', 'services', 'billing', 'workers', 'nightly', 'reconciliation', 'adapters', 'warehouse', 'migrations');
        const wide = join(dir, 'project', 'd'.repeat(250));
        for (const [parent, name] of [[deep, 'apply_reconciliation_ledger_schema_changes.mjs'], [wide, `apply_${'reconciliation_'.repeat(5)}ledger_schema_changes.mjs`]]) {
            mkdirSync(parent, { recursive: true });
            const script = join(parent, name);
            writeFileSync(script, CONNECT + "await client.query('DELETE FROM reconciliation_ledger WHERE id = 1');\n");
            const command = `node ${script}`;
            for (const [, evaluateFn] of cores) {
                const summary = describeGate(command, evaluateFn(command, { cwd: dir }).reason ?? '', dir).summary.split('\nStep needing approval')[0];
                expect(summary).toContain(`near line 3 of ${shown(script)}`);
            }
        }
    });
});
