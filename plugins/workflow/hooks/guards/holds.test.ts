import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { DEV_SCOPE_FILE_ENV, evaluateBashCommand } from './block-destructive-core';

/**
 * WHAT STILL ASKS A PERSON. Production data destroyed or overwritten, a service or database deleted, access given out,
 * paid resources created. SQL the guard can't read is refused when it goes to a database not listed as dev, never sent
 * for approval. Everything else runs.
 */

const SERVER = 'db.prod.example';
const PROD = 'psql -h db.prod.example -U app -d shop';
let dir = '';
const saved: Record<string, string | undefined> = {};

beforeAll(() => {
    for (const k of ['HOME', DEV_SCOPE_FILE_ENV, 'SHOP_DEV_URL']) saved[k] = process.env[k];
    dir = mkdtempSync(join(tmpdir(), 'holds-test-'));
    mkdirSync(join(dir, '.snowflake'));
    writeFileSync(join(dir, '.snowflake', 'connections.toml'), [
        '[wh_dev]', 'account = "ACME"', 'user = "DEV_USER"', 'database = "dev_db"', '',
        '[wh_prod]', 'account = "ACME"', 'user = "PROD_USER"', 'database = "shop_db"', '',
    ].join('\n'));
    writeFileSync(join(dir, 'dev-scope.local.json'), JSON.stringify({
        snowflake: [{ connection: 'wh_dev', databases: ['dev_db'] }, { connection: 'wh_prod', databases: ['dev_db'] }],
        render: { resources: ['dpg-aaaaaaaaaaaaaaaaaaaa-a', 'srv-aaaaaaaaaaaaaaaaaaaa'] },
        databaseUrlVariables: { SHOP_DEV_URL: { database: 'shop_dev', shown: 'docs/logins.md' } },
    }));
    mkdirSync(join(dir, '.dbt'));
    mkdirSync(join(dir, 'models'));
    writeFileSync(join(dir, '.dbt', 'profiles.yml'), 'shop:\n  target: dev\n  outputs:\n    dev: { type: snowflake, account: ACME, database: dev_db }\n    live: { type: snowflake, account: ACME, database: shop_db }\nlive:\n  target: live\n  outputs:\n    live: { type: snowflake, account: ACME, database: shop_db }\n');
    writeFileSync(join(dir, 'models', 'dbt_project.yml'), 'name: shop\nprofile: shop\n');
    for (const [name, target] of [['retry_live', 'live'], ['retry_dev', 'dev']]) {
        mkdirSync(join(dir, name, 'target'), { recursive: true });
        writeFileSync(join(dir, name, 'dbt_project.yml'), 'name: shop\nprofile: shop\n');
        writeFileSync(join(dir, name, 'target', 'run_results.json'), JSON.stringify({ args: { which: 'build', full_refresh: true, target } }));
    }
    mkdirSync(join(dir, 'shop'));
    writeFileSync(join(dir, 'shop', 'dbt_project.yml'), 'name: shop\nprofile: live\n');
    mkdirSync(join(dir, 'own'));
    writeFileSync(join(dir, 'own', 'dbt_project.yml'), 'name: shop\nprofile: shop\n');
    writeFileSync(join(dir, 'own', 'profiles.yml'), 'shop:\n  target: live\n  outputs:\n    live: { type: snowflake, account: ACME, database: shop_db }\n');
    for (const name of ['shop', 'retry_dev']) {
        mkdirSync(join(dir, name, 'macros'));
        writeFileSync(join(dir, name, 'macros', 'refresh.sql'), '{% macro refresh() %}{% do run_query("call core.refresh_orders()") %}{% endmacro %}');
    }
    writeFileSync(join(dir, 'delete.sql'), 'delete from orders where id = 1;');
    writeFileSync(join(dir, 'delete-check.sql'), 'select count(*) from orders;');
    writeFileSync(join(dir, 'role.sql'), 'use role loader;');
    writeFileSync(join(dir, 'dev-drop.sql'), 'use database dev_db;\ndrop table core.orders;');
    writeFileSync(join(dir, 'seed.mjs'), [
        "import pg from 'pg';", "const PROD_DB_NAME = 'shop';", 'const db = new pg.Client(process.env.DATABASE_URL);',
        "if (db.database === PROD_DB_NAME) throw new Error('refused');", "await db.query('delete from users');", '',
    ].join('\n'));
    const fallback = (value: string) => `import pg from 'pg';\nconst db = new pg.Client(process.env.SHOP_DB_URL || ${value});\nawait db.query('delete from users');\n`;
    writeFileSync(join(dir, 'fallback.mjs'), fallback(`'postgres://app:made-up@${SERVER}/shop'`));
    writeFileSync(join(dir, 'local.mjs'), fallback("'postgres://app:made-up@localhost:5432/shop'"));
    writeFileSync(join(dir, 'login.py'), "import os, psycopg2\nc = psycopg2.connect(host='db.prod.example', password=os.getenv('PW', 'made-up'))\nc.cursor().execute('delete from users')\n");
    writeFileSync(join(dir, 'either.mjs'), "import pg from 'pg';\nconst db = new pg.Client({ host: 'db.prod.example', password: process.env.PW ?? 'made-up' });\nawait db.query('delete from users');\n");
    writeFileSync(join(dir, 'conninfo.py'), "import psycopg2\npsycopg2.connect('host=db.prod.example password=made-up dbname=shop').cursor().execute('delete from users')\n");
    writeFileSync(join(dir, 'server.py'), "import os, psycopg2\nc = psycopg2.connect(host='db.prod.example', password=os.environ['PGPASSWORD'], dbname='shop')\nc.cursor().execute('delete from users')\n");
    process.env.HOME = dir;
    process.env.SHOP_DEV_URL = 'postgres://app@db.example/shop_dev?sslmode=require';
    process.env[DEV_SCOPE_FILE_ENV] = join(dir, 'dev-scope.local.json');
});

afterAll(() => {
    for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    }
    rmSync(dir, { recursive: true, force: true });
});

const verdict = (command: string) => evaluateBashCommand(command, { cwd: dir });

describe('asks a person', () => {
    test.each([
        ['rows deleted in a production Postgres', `${PROD} -c "delete from orders where id = 1"`],
        ['rows overwritten in a production Postgres', `${PROD} -c "update orders set total = 0 where id = 1"`],
        ['a role dropped through a variable the owner lists as dev', 'psql -X "$SHOP_DEV_URL" -c "drop role app"'],
        ['a role dropped through it after SQL the guard cannot read', `psql -X "$SHOP_DEV_URL" <<'SQL'\ndo $$ begin execute format('alter table %I add note text', 'orders'); drop role app; end $$;\nSQL`],
        ['another database dropped through it, beside work in its own', 'psql -X "$SHOP_DEV_URL" -c "delete from orders" -c "drop database shop"'],
        ['an upsert that overwrites', `${PROD} -c "insert into orders (id) values (1) on conflict (id) do update set total = 0"`],
        ['a delete committed inside a chain that rolls back', `${PROD} -c "begin; delete from orders; commit and chain; rollback;"`],
        ['a delete between two transactions that roll back', `${PROD} <<'SQL'\nbegin;\nrollback;\ndelete from orders;\nbegin;\nrollback;\nSQL`],
        ['a table dropped before a temporary one takes its name', `${PROD} -c "drop table orders; create temp table orders (id int)"`],
        ['a table dropped again after its temporary namesake', `${PROD} -c "create temp table orders (id int); drop table orders; drop table orders"`],
        ['a delete after connecting from dev to another server', "psql -h dpg-aaaaaaaaaaaaaaaaaaaa-a.ohio-postgres.render.com -c '\\connect postgresql://db.prod.example/shop' -c 'drop table orders'"],
        ['a delete passed through after a read', "render psql dpg-bbbbbbbbbbbbbbbbbbbb-a -c 'select 1' -- -c'drop table orders'"],
        ['a drop before the session moves to dev', 'snow sql -c wh_prod -q "drop table orders; use database dev_db"'],
        ['a stage named by schema, in the production session', 'snow sql -c wh_prod -q "copy into dev_db.core.t from @dev_db.stage purge = true"'],
        ['a grant on a table named like the dev database', 'snow sql -c wh_prod -q "grant select on table dev_db to role analyst"'],
        ['a production database dropped while a dev one is named', 'snow object drop database shop_db -c wh_prod --database dev_db'],
        ['a production database dropped after an option', 'snow object drop database --connection wh_dev shop_db'],
        ['a drop after a quoted switch back to production', `snow sql -c wh_prod -q 'use database dev_db; use database "SHOP_DB"; drop table orders'`],
        ['a service dropped', 'snow sql -c wh_prod -q "drop service shop_db.core.web"'],
        ['a service dropped by the CLI', 'snow object drop service shop_db.core.web -c wh_prod'],
        ['a grant on an integration, which belongs to the account', 'snow sql -c wh_dev -q "grant usage on integration partner_storage to role analyst"'],
        ['a drop in a cluster of psql options', "render psql dpg-bbbbbbbbbbbbbbbbbbbb-a -c 'select 1' -- -Xc 'drop table orders'"],
        ['a table dropped after the commit that ended its temporary namesake', `${PROD} -c "begin; create temp table orders (id int) on commit drop; commit; drop table orders"`],
        ['a dev task whose block deletes in production', 'snow sql -c wh_dev -q "create task dev_db.core.t warehouse = wh as begin delete from shop_db.core.orders; end;"'],
        ['a share opened after an unload', 'snow sql -c wh_prod -q "copy into @s from orders; alter share orders_share add accounts = other"'],
        ['an event table dropped', 'snow sql -c wh_prod -q "drop event table events"'],
        ['a role replaced', 'snow sql -c wh_prod -q "create or replace role analyst"'],
        ['a script that deletes on a server it names', `python3 -c "import psycopg2; psycopg2.connect('host=db.prod.example dbname=shop').cursor().execute('delete from orders')"`],
        ['a paid service created with an option first', 'render -o json services create --name api --type web_service --image docker.io/demo/shop:1 --plan starter --confirm'],
        ['a column dropped', `${PROD} -c "alter table orders drop column total"`],
        ['a delete read from a file', `${PROD} -f delete.sql`],
        ['a delete that is committed before a rollback', `${PROD} -c "begin; delete from orders; commit; begin; rollback;"`],
        ['a delete beside SQL that is built at run time', `${PROD} -f /dev/stdin <<'SQL'\ndelete from orders;\ndo $x$ begin execute format('drop table %I', 'orders'); end $x$;\nSQL`],
        ['a delete through render psql', 'render psql dpg-bbbbbbbbbbbbbbbbbbbb-a -c "delete from orders"'],
        ['a production database dropped', 'dropdb -h db.prod.example shop'],
        ['a production Snowflake table dropped', 'snow sql -c wh_prod -q "drop table shop_db.core.orders"'],
        ['a production Snowflake table replaced', 'snow sql -c wh_prod -q "create or replace table shop_db.core.orders as select 1"'],
        ['a dev task that deletes in production', 'snow sql -c wh_dev -q "create or replace task dev_db.core.t warehouse = wh as delete from shop_db.core.orders"'],
        ['a dev load that empties a production stage', 'snow sql -c wh_dev -q "copy into dev_db.core.t from @shop_db.core.s purge = true"'],
        ['dbt on production by an exported target', 'export DBT_TARGET=prod; dbt build'],
        ['a merge that overwrites', 'snow sql -c wh_prod -q "merge into shop_db.core.orders o using dev_db.core.n n on o.id = n.id when matched then update set o.total = n.total"'],
        ['an unqualified name on a connection whose own database is production', 'snow sql -c wh_prod -q "drop table orders"'],
        ['a production table on a connection listed for dev', 'snow sql -c wh_dev -q "drop table shop_db.core.orders"'],
        ['dbt on a production target', 'dbt run --target prod --select orders'],
        ['a script that deletes on a production connection', `python3 - <<'PY'\nimport subprocess\nsubprocess.run(['snow', 'sql', '-c', 'wh_prod', '-q', "delete from shop_db.core.orders where id = 1"])\nPY`],
        ['a script pointed at production by a variable', `DATABASE_URL="$SHOP_PROD_URL" node -e "import pg from 'pg'; await db.query('delete from orders where id = 1')"`],
        ['a production procedure the snow CLI runs', 'snow snowpark execute procedure "core.refresh_orders()" -c wh_prod'],
        ['a production procedure after an option', 'snow snowpark execute -c wh_dev procedure "shop_db.core.refresh_orders(1)"'],
        ['a production procedure named through identifier()', `snow snowpark execute procedure "identifier('shop_db.core.refresh_orders')()" -c wh_dev`],
        ['a drop written after a dev procedure', 'snow snowpark execute procedure "dev_db.core.refresh_orders(); drop table shop_db.core.orders" -c wh_prod'],
        ['a drop written after a function', 'snow snowpark execute function "core.total(1); drop table shop_db.core.orders" -c wh_prod'],
        ['a procedure with a word more than its call', 'snow snowpark execute procedure "dev_db.core.refresh_orders()" now -c wh_dev'],
        ['another kind of object the snow CLI would run', 'snow snowpark execute view "dev_db.core.v" -c wh_dev'],
        ['a procedure behind an option the guard does not know', 'snow snowpark execute --later procedure "dev_db.core.refresh_orders()" -c wh_dev'],
        ['a script that names production, outside scratch-pg run', 'node seed.mjs'],
        ['such a script after one that scratch-pg run started', 'scratch-pg run shop -- node seed.mjs; node seed.mjs'],
        ['such a script handed an expanded word by scratch-pg run', 'scratch-pg run shop -- node seed.mjs "$TARGET"'],
        ['such a script handed an expanded setting', 'scratch-pg run shop --set TARGET="$TARGET" -- node seed.mjs'],
        ['such a script on a database in a variable', 'scratch-pg run "$DB" -- node seed.mjs'],
        ['such a script with something piped in', 'echo "$TARGET" | scratch-pg run shop -- node seed.mjs'],
        ['such a script with a file as its input', 'scratch-pg run shop -- node seed.mjs < target.txt'],
        ['such a script with an expanded here-string', 'scratch-pg run shop -- node seed.mjs <<< "$TARGET"'],
        ['such a script with a file of settings', 'scratch-pg run shop -- node --env-file=.env seed.mjs'],
        ['such a script with a file of settings in quotes', 'scratch-pg run shop -- node "--env-file=.env" seed.mjs'],
        ['such a script with a setting that leads to a home folder', 'scratch-pg run shop --set SNOWFLAKE_HOME=/home/node/.snowflake -- node seed.mjs'],
        ['such a script with a setting that leads to a file of settings', 'scratch-pg run shop --set DOTENV_CONFIG_PATH=./.env.production -- node seed.mjs'],
        ['such a script with a setting that loads a file', 'scratch-pg run shop --set NODE_OPTIONS=--require=/work/login.js -- node seed.mjs'],
        ['such a script with a setting that leaves /tmp', 'scratch-pg run shop --set XDG_CONFIG_HOME=/tmp/../home/node/.config -- node seed.mjs'],
        ['a script with a login of its own in an address', 'scratch-pg run shop -- node fallback.mjs'],
        ['a script with a login of its own in settings', 'scratch-pg run shop -- python3 login.py'],
        ['a script with a login of its own for when the variable is not set', 'scratch-pg run shop -- node either.mjs'],
        ['a script with a login of its own in a connection string', 'scratch-pg run shop -- python3 conninfo.py'],
        ['such a script on a database whose name the tool refuses', 'scratch-pg run 1shop -- node seed.mjs'],
        ['such a script with its environment changed', 'scratch-pg run shop -- env TARGET=x node seed.mjs'],
        ['such a script with credentials put back', 'scratch-pg run shop -- onecli run -- node seed.mjs'],
        ['such a script as another user', 'scratch-pg run shop -- sudo node seed.mjs'],
        ['such a script behind an option scratch-pg run does not have', 'scratch-pg run shop --keep-env x -- node seed.mjs'],
        ['such a script with a production server on the line', 'scratch-pg run shop -- node seed.mjs --host=db.prod.example'],
        ['such a script with a production setting on the line', 'scratch-pg run shop --set SHOP_PROD_URL=x -- node seed.mjs'],
        ['code on the line that names a production connection', `scratch-pg run shop -- python3 - <<'PY'\nimport subprocess\nsubprocess.run(['snow', 'sql', '-c', 'wh_prod', '-q', 'delete from shop_db.core.orders'])\nPY`],
        ['a production psql behind scratch-pg run', `scratch-pg run shop -- ${PROD} -c 'drop table orders'`],
        ['a table dropped in a production MySQL', 'mysql -h db.prod.example -e "drop table orders"'],
        ['a login created', `createuser -h db.prod.example app_reader`],
        ['default access changed for new tables', `${PROD} -c "alter default privileges in schema public grant select on tables to app_reader"`],
        ['a routine that deletes, created and called', `${PROD} -c 'create function f() returns void language plpgsql as $f$ begin delete from orders; end $f$; select f()'`],
        ['a drop on a dev connection moved to another login', 'export SNOWFLAKE_CONNECTIONS_WH_DEV_USER=ADMIN; snow sql -c wh_dev -q "drop table orders"'],
        ['a dev connection read from another config file', 'snow --config-file=/srv/other.toml sql -c wh_dev -q "update orders set total = 0 where id = 1"'],
        ['a Render database deleted', 'render postgres delete dpg-bbbbbbbbbbbbbbbbbbbb-a --confirm'],
        ['a bucket emptied', 'aws s3 rm s3://shop-backups --recursive'],
        ['the trash emptied', 'trash-empty'],
        ['a grant on production', 'snow sql -c wh_prod -q "grant select on table shop_db.core.orders to role analyst"'],
        ['a login key set', "snow sql -c wh_prod -q \"alter user app_svc set rsa_public_key = 'x'\""],
        ['a user dropped', 'snow sql -c wh_prod -q "drop user app_svc"'],
        ['a role dropped', 'snow sql -c wh_prod -q "drop role analyst"'],
        ['a login key taken off', 'snow sql -c wh_prod -q "alter user app_svc unset rsa_public_key_2"'],
        ['a stored secret replaced', "snow sql -c wh_prod -q \"alter secret shop_db.core.api_key set secret_string = 'x'\""],
        ['a Postgres role dropped', `${PROD} -c "drop role app_reader"`],
        ['a Postgres login dropped', 'dropuser -h db.prod.example app_reader'],
        ['row security turned off', `${PROD} -c "alter table orders disable row level security"`],
        ['a masking policy taken off', 'snow sql -c wh_prod -q "alter table shop_db.core.people modify column email unset masking policy"'],
        ['data shared with another account', 'snow sql -c wh_prod -q "alter share orders_share add accounts = other"'],
        ['a paid service created', 'render services create --name api --type web_service'],
        ['a dynamic table dropped', 'snow sql -c wh_prod -q "drop dynamic table shop_db.core.orders"'],
        ['a dynamic table replaced', 'snow sql -c wh_prod -q "create or replace dynamic table shop_db.core.orders target_lag = downstream warehouse = wh as select 1"'],
        ['a table altered into another shape', 'snow sql -c wh_prod -q "create or alter table shop_db.core.orders (id int)"'],
        ['a type dropped with the columns that use it', `${PROD} -c "drop type order_status cascade"`],
        ['a DROP split by a backslash the shell leaves in', "snow sql -c wh_prod -q 'DROP TAB\\\nLE t'"],
        ['a kind of object the guard has never heard of', 'snow sql -c wh_prod -q "drop data vault shop_db.core.v"'],
        ['a column whose name is like a rule', `${PROD} -c "alter table orders drop identity"`],
        ['values rewritten by a new column type', `${PROD} -c "alter table orders alter column total type int using total::int"`],
        ['the days a table can be brought back cut', 'snow sql -c wh_prod -q "alter table shop_db.core.orders set data_retention_time_in_days = 0"'],
        ['files overwritten by an unload', 'snow sql -c wh_prod -q "copy into @shop_db.core.exports from shop_db.core.orders overwrite = true"'],
        ['a login switched back on', 'snow sql -c wh_prod -q "alter user app_svc set disabled = false"'],
        ['a role dropped beside a temporary table of its name', 'snow sql -c wh_prod -q "create temporary table analyst (id int); drop role analyst"'],
        ['a drop after a move to dev in a comment', "snow sql -c wh_prod -q '-- USE DATABASE DEV_DB for a dev run\ndrop table if exists orders'"],
        ['a drop after a move to dev that may not happen', "snow sql -c wh_prod -q 'begin if (:x) then use database dev_db; end if; drop table orders; end'"],
        ['a delete after a reconnect inside a rehearsal', `${PROD} <<'SQL'\nbegin;\n\\connect shop\ndelete from orders;\nrollback;\nSQL`],
        ['a delete after a file run inside a rehearsal', `${PROD} <<'SQL'\nbegin;\n\\i delete-check.sql\ndelete from orders;\nrollback;\nSQL`],
        ['a table dropped after its temporary namesake left with its own statement', `${PROD} <<'SQL'\ncreate temp table orders (id int) on commit drop;\ndrop table orders;\nSQL`],
        ['a table emptied beside a temporary one', `${PROD} -c "create temp table t (id int); truncate t, orders"`],
        ['a server whose name only begins like a dev one', "psql -X -h dpg-aaaaaaaaaaaaaaaaaaaa-a.prod.example -c 'drop table orders'"],
        ['a reconnect to a server whose name only begins like a dev one', "psql -X -h dpg-aaaaaaaaaaaaaaaaaaaa-a.ohio-postgres.render.com -c '\\connect shop app dpg-aaaaaaaaaaaaaaaaaaaa-a.prod.example' -c 'drop table orders'"],
        ['a full refresh on a target the guard cannot place', 'dbt run --profiles-dir /srv/dbt --target live --full-refresh'],
        ['a full refresh on a production profile', 'dbt build --project-dir models --target live --full-refresh'],
        ['seeds dropped and loaded again', 'dbt seed --full-refresh --target prod'],
        ['infrastructure destroyed by apply', 'terraform apply -destroy -auto-approve'],
        ['infrastructure changed without its plan being read', 'terraform -chdir=infra apply -auto-approve'],
        ['a volume claim deleted', 'kubectl delete pvc postgres-data -n production'],
        ['a namespace deleted, options first', 'kubectl -n production delete namespace shop'],
        ['a volume deleted beside a workload', 'kubectl delete deployment/web pvc/postgres-data'],
        ['whatever a manifest names deleted', 'kubectl delete -f shop.yaml'],
        ['a Docker volume deleted', 'docker volume rm prod-postgres-data'],
        ['a container deleted with its volumes', 'docker rm -fv shop-db'],
        ['a Cloudflare Worker deleted, whatever its name says', 'cf workers scripts delete revoke-sessions --force'],
        ['a table dropped after its temporary namesake was renamed', `${PROD} -c "create temp table orders (id int); alter table orders rename to orders_tmp; drop table orders"`],
        ['a table dropped in another schema than its temporary namesake', 'snow sql -c wh_prod -q "create temporary table orders (id int); use schema shop_db.core; drop table orders"'],
        ['a delete after a dev server hands over to a named service', "psql -X -h dpg-aaaaaaaaaaaaaaaaaaaa-a.ohio-postgres.render.com -c '\\connect service=production' -c 'drop table orders'"],
        ['a delete after any reconnect from a dev server', "psql -X -h dpg-aaaaaaaaaaaaaaaaaaaa-a.ohio-postgres.render.com -c '\\connect postgresql://dpg-aaaaaaaaaaaaaaaaaaaa-a.ohio-postgres.render.com/reporting' -c 'drop table scratch'"],
        ['a grant on an external volume, which belongs to the account', 'snow sql -c wh_prod -q "use database dev_db; grant usage on external volume cloud_data to role analyst"'],
        ['a tag taken off a column it masks', 'snow sql -c wh_prod -q "alter table shop_db.core.people modify column email unset tag gov.pii"'],
        ['a dbt retry of a full refresh on production', 'dbt retry --project-dir retry_live'],
        ['a dbt run that may be in a production project', 'cd models; cd ../shop; dbt run'],
        ['a volume claim deleted after a global flag and its value', 'kubectl --request-timeout 30s delete pvc postgres-data -n production'],
        ['a Kubernetes deployment deleted', 'kubectl delete deployment web -n production'],
        ['a Kubernetes deployment deleted after a global flag and its value', 'kubectl --request-timeout 30s delete deployment/web -n production'],
        ['a volume claim deleted as a dry run', 'kubectl delete pvc postgres-data --dry-run=client'],
        ['a pod deleted after its namespace', 'kubectl delete -n production pod web --force'],
        ['a drop after a move to dev that is not the first statement', `snow sql -c wh_prod -q "select 'update complete'; use database dev_db; drop table core.scratch"`],
        ['a volume claim deleted after a flag the guard does not know', 'kubectl -n auth --warnings-as-errors delete pvc postgres-data'],
        ['a procedure called before the session moves to dev', 'snow sql -c wh_prod -q "call core.refresh_orders(); use database dev_db"'],
        ['a task run before the session moves to dev', 'snow sql -c wh_prod -q "execute task core.nightly; use database dev_db"'],
        ['a full refresh that may run in another folder', 'cd models; dbt build --target dev --full-refresh'],
        ['a retry that may run in another folder', 'cd retry_dev; dbt retry'],
        ['a volume claim deleted after a context named like a workload', 'kubectl delete --context pods pvc postgres-data -n production'],
        ['a volume claim deleted in a namespace named like a command', 'kubectl -n auth delete pvc postgres-data --request-timeout 30s'],
        ['every pod of a namespace deleted', 'kubectl delete pods --all -n production'],
        ['the Time Travel length of a production table taken off', 'snow sql -c wh_prod -q "alter table shop_db.core.orders unset data_retention_time_in_days"'],
        ['a dbt run that may be in a project with profiles of its own', 'cd models; cd ../own; dbt run'],
        ['a view dropped with whatever depends on it', `${PROD} -c "drop view order_totals cascade"`],
        ['a key dropped with whatever depends on it', `${PROD} -c "alter table orders drop constraint orders_pkey cascade"`],
        ['a table dropped after a schema change with a comment in it', `${PROD} -c "create temp table orders (id int); set /* now */ schema 'core'; drop table orders"`],
        ['a table dropped after a string that may change the schema', "snow sql -c wh_prod -q \"create temporary table orders (id int); execute immediate 'use schema shop_db.core'; drop table orders\""],
        ['a file overwritten on a production stage, with a dev one in a comment', 'snow sql -c wh_prod -q "put file:///tmp/orders.csv /* @dev_db.core.incoming */ @shop_db.core.incoming overwrite = true"'],
        ['a routine dropped with whatever depends on it', `${PROD} -c "drop function order_total cascade"`],
        ['a procedure called in a production Postgres', `${PROD} -c "call refresh_orders()"`],
        ['a procedure called in production Snowflake', 'snow sql -c wh_prod -q "call shop_db.core.refresh_orders()"'],
        ['a task run in production', 'snow sql -c wh_prod -q "execute task shop_db.core.nightly"'],
        ['a procedure named by a text, in a dev session', `snow sql -c wh_prod -q "use database dev_db; call identifier('shop_db.core.refresh_orders')()"`],
        ['a macro that calls a procedure in production', 'dbt run-operation refresh --project-dir shop'],
        ['a materialized view replaced', 'snow sql -c wh_prod -q "create or replace materialized view shop_db.core.v as select 1"'],
        ['files overwritten on a production stage from a dev one', 'snow sql -c wh_prod -q "copy into @shop_db.core.exports from (select * from @dev_db.core.stage) overwrite = true"'],
        ['a disk overwritten', 'dd if=/dev/zero of=/dev/sda'],
        ['SQL handed to a dbt macro on production', `dbt run-operation run_query --project-dir shop --args '{sql: "drop table core.orders"}'`],
        ['such SQL as JSON, joined to its option', `dbt run-operation run_query --project-dir shop --args='{"sql": "delete from core.orders"}'`],
        ['such SQL as block text over several lines', `dbt run-operation run_query --project-dir shop --args 'sql: |\n  select 1;\n  truncate table core.orders;\n'`],
        ['such SQL in a list below other values', `dbt run-operation run_query --project-dir shop --args "{name: nightly, steps: [{sql: select 1}, {sql: 'drop schema core'}]}"`],
        ['such SQL in --vars', `dbt run-operation run_query --project-dir shop --vars '{sql: "drop table core.orders"}'`],
        ['such SQL in --vars that names a database', `dbt run-operation run_query --project-dir shop --vars '{sql: "drop database shop_db"}'`],
        ['such SQL from a variable the line sets', `Q='drop table core.orders'; dbt run-operation run_query --target prod --args "{sql: '$Q'}"`],
        ['such SQL from a variable, in a substitution', `Q='drop table core.orders'; OUT=$(dbt run-operation run_query --target prod --args "{sql: '$Q'}" 2>&1)`],
        ['such SQL that names its table by a variable', `dbt run-operation run_query --project-dir shop --args "{sql: 'drop table core.$T'}"`],
        ['such SQL started by a Python runner', `uv run dbt run-operation run_query --project-dir shop --args '{sql: "drop table core.orders"}'`],
        ['such SQL started by xargs', `echo orders | xargs -I{} dbt run-operation run_query --project-dir shop --args '{sql: "drop table core.{}"}'`],
        ['such SQL on a target that only its name shows to be production', `dbt run-operation run_query --target prod --args '{sql: "drop table core.orders"}'`],
        ['such SQL on a dev target that names a production table', `dbt run-operation run_query --project-dir models --args '{sql: "drop table shop_db.core.orders"}'`],
        ['a production procedure called by a dbt macro', `dbt run-operation run_query --project-dir shop --args '{sql: "call core.refresh_orders()"}'`],
        ['a production task run by a dbt macro', `dbt run-operation run_query --project-dir shop --args '{sql: "execute task core.nightly"}'`],
        ['files removed from a production stage by a dbt macro', `dbt run-operation run_query --project-dir shop --args '{sql: "rm @core.incoming"}'`],
        ['a drop behind a condition handed to a dbt macro', `dbt run-operation run_query --project-dir shop --args '{where: "id = 1; drop table core.orders"}'`],
    ])('%s', (_name, command) => {
        expect(verdict(command).action).toBe('gate');
    });
});

describe('is refused with the way to write it', () => {
    test.each([
        ['production SQL from a variable', 'snow sql -c wh_prod -q "$SQL"', '-f <file>'],
        ['production SQL from another program', `python3 make.py | ${PROD}`, '-f <file>'],
        ['production SQL built at run time', `${PROD} -c 'do $x$ begin execute format($q$truncate %I$q$, tbl); end $x$'`, '-f <file>'],
        ['a script run from a stage', 'snow stage execute @shop_db.core.code/x.sql -c wh_prod', '-f <file>'],
        ['a script run from a repository', 'snow git execute @shop_db.core.repo/branches/main/x.sql -c wh_prod', '-f <file>'],
        ['a file passed through render psql', "render psql dpg-bbbbbbbbbbbbbbbbbbbb-a -c 'select 1' -- -f later.sql", 'after -c in single quotes'],
        ['Jinja on production', 'snow sql -c wh_prod --enable-templating JINJA -q "select 1"', 'Leave out --enable-templating'],
        ['snow with an option before its command', 'snow --debug sql -c wh_prod -q "drop table orders"', 'only --config-file goes there'],
        ['files removed behind scratch-pg run', 'scratch-pg run shop -- rm -rf /home/node/work', 'trash'],
        ['files removed behind the tool, run by a shell with an option', 'bash -e "$SPG" run shop -- rm -rf /home/node/work', 'trash'],
        ['files removed behind the tool, run by a shell whose options end', 'bash -- /app/skills/scratch-postgres/scratch-pg run shop -- rm -rf /home/node/work', 'trash'],
        ['files removed behind the tool in a variable', '$SPG run shop -- rm -rf /home/node/work', 'trash'],
        ['a psql that scratch-pg run starts', `scratch-pg run shop -- psql -c 'drop table orders'`, 'scratch-pg psql'],
        ['a procedure with an option before snowpark', 'snow --no-auto-upgrade snowpark execute procedure "shop_db.core.refresh_orders()" -c wh_prod', 'only --config-file goes there'],
        ['a dev Postgres write that a startup file could move', "psql -h dpg-aaaaaaaaaaaaaaaaaaaa-a.ohio-postgres.render.com -d shop -c 'delete from orders'", 'Add -X'],
        ['production SQL from a variable through render psql', 'render psql dpg-bbbbbbbbbbbbbbbbbbbb-a -c "$SQL"', 'after -c in single quotes'],
        ['a production file that is not there yet', `${PROD} -f later.sql`, 'Write the file in one call'],
        ['SQL from a file, handed to a dbt macro on production', `dbt run-operation run_query --project-dir shop --args "{sql: '$(cat fix.sql)'}"`, 'Write the value out in --args'],
        ['all of a dbt macro\'s arguments in an unset variable, on production', `dbt run-operation run_query --project-dir shop --args "$ARGS"`, 'Write the value out in --args'],
        ['an unset variable among a dbt macro\'s arguments, on production', `dbt run-operation run_query --project-dir shop --args "{schema: core, $MORE}"`, 'Write the value out in --args'],
        ['a dbt macro\'s argument whose name is in a variable, on production', `dbt run-operation run_query --project-dir shop --args "{$KEY: core}"`, 'Write the value out in --args'],
        ['a variable below a dbt macro\'s SQL argument, on production', `dbt run-operation run_query --project-dir shop --args "{sql: {before: ['$Q']}}"`, 'Write the value out in --args'],
        ['a variable in a plain argument of a dbt macro and in its SQL, on production', `dbt run-operation run_query --project-dir shop --args "{sql: '$Q', table: '$Q'}"`, 'Write the value out in --args'],
        ['such a list that the SQL argument refers to, on production', `dbt run-operation run_query --project-dir shop --args "{names: &names ['$Q'], sql: *names}"`, 'Write the value out in --args'],
        ['a dbt macro\'s SQL that xargs fills in whole, on production', `cat statements.txt | xargs -I{} dbt run-operation run_query --project-dir shop --args '{sql: "{}"}'`, 'Write the value out in --args'],
        ['all of a dbt macro\'s arguments from xargs, on production', 'cat args.txt | xargs -d "\\n" -n1 dbt run-operation run_query --project-dir shop --args', 'Write the value out in --args'],
        ['git clean', 'git -C /srv/app clean -fd', 'trash <path>'],
        ['a force push', 'git push --force origin feature', '--force-with-lease'],
        ['a forced refspec', 'git push origin +feature', '--force-with-lease'],
    ])('%s', (_name, command, hint) => {
        const v = verdict(command);
        expect(v.action).toBe('block');
        expect(v.reason).toContain(hint);
    });

    test('a refusal anywhere on the line comes before an approval', () => {
        expect(verdict('aws s3 rm s3://shop-backups --recursive; git clean -fd').action).toBe('block');
    });
});

describe('a variable the owner lists as dev', () => {
    const SQL = '-c "delete from orders"';
    const STEP = `psql -X "$SHOP_DEV_URL" ${SQL}`;
    const REFUSED = "doesn't prove that psql connects with it";
    test.each([
        ['without -X', `psql "$SHOP_DEV_URL" ${SQL}`, 'Add -X'],
        ['set on the line', `SHOP_DEV_URL=$OTHER_URL; ${STEP}`, REFUSED],
        ['set by a command whose name is a variable', `C=read; $C SHOP_DEV_URL < url.txt; ${STEP}`, REFUSED],
        ['set later in the body of a loop', `while true; do ${STEP}; SHOP_DEV_URL=$OTHER_URL; done`, REFUSED],
        ['set through braces that become an option', `printf {-v,SHOP_DEV_URL} %s "$OTHER_URL"; ${STEP}`, REFUSED],
        ['with another search path', `PATH=/srv/bin:$PATH; ${STEP}`, REFUSED],
        ['with the real psql hidden from the search', `EXECIGNORE=/usr/bin/psql; ${STEP}`, REFUSED],
        ['with code loaded into psql', `PERL5OPT=-Mx ${STEP}`, REFUSED],
        ['with an address that wins over it', `PGHOSTADDR=10.0.0.1 ${STEP}`, REFUSED],
        ['through a psql elsewhere', `/srv/bin/${STEP}`, REFUSED],
        ['through a psql elsewhere, in quotes', `"/srv/bin/psql" -X "$SHOP_DEV_URL" ${SQL}`, REFUSED],
        ['outside quotes', `psql -X $SHOP_DEV_URL ${SQL}`, REFUSED],
        ['with a host beside it', `psql -X "$SHOP_DEV_URL" -h db.example ${SQL}`, REFUSED],
        ['with a port beside it', `psql -X "$SHOP_DEV_URL" -p 6543 ${SQL}`, REFUSED],
        ['with an operand after -d', `psql -X -d "$SHOP_DEV_URL" app ${SQL}`, REFUSED],
        ['with a second operand', `psql -X "$SHOP_DEV_URL" app ${SQL}`, REFUSED],
        ['with an expansion that can become -d', `psql -X "$SHOP_DEV_URL" -q"$FLAGS" ${SQL}`, REFUSED],
        ['with an array that can add a -d', `psql -X "$SHOP_DEV_URL" -c "\${QUERIES[@]}" ${SQL}`, REFUSED],
        ['then \\connect', "psql -X \"$SHOP_DEV_URL\" <<'SQL'\n\\c shop\ndelete from orders;\nSQL", "can't name"],
        ['with a default beside it', `psql -X "\${SHOP_DEV_URL:-$OTHER_URL}" ${SQL}`, "can't name"],
        ['as plain text', `psql -X '$SHOP_DEV_URL' ${SQL}`, "can't name"],
        ['as the user, not the database', `psql -X -d "$OTHER_URL" "$SHOP_DEV_URL" ${SQL}`, "can't name"],
        ['as an option, with its name as the database', `psql -X -v "$SHOP_DEV_URL" -d '$SHOP_DEV_URL' ${SQL}`, "can't name"],
        ['with text joined to it', `psql -X "$SHOP_DEV_URL"x ${SQL}`, "can't name"],
        ['with text before it', `psql -X x"$SHOP_DEV_URL" ${SQL}`, "can't name"],
        ['a name every object has', `psql -X "$constructor" ${SQL}`, "can't name"],
        ['with dropdb', 'dropdb "$SHOP_DEV_URL"', "can't name"],
        ['a longer name', `psql -X "$SHOP_DEV_URL_OLD" ${SQL}`, "can't name"],
    ])('%s is refused with its fix', (_name, command, hint) => {
        const v = verdict(command);
        expect(v.action).toBe('block');
        expect(v.reason).toContain(hint);
    });

    test.each([
        ['PGHOST', 'db.example', 'PGHOST is set in this environment'],
        ['PGPORT', '6543', 'PGPORT is set in this environment'],
        ['PGSERVICE', 'shop', 'PGSERVICE is set in this environment'],
        ['SHOP_DEV_URL', 'postgres://app@db.example/shop', "doesn't name the database it is listed for, shop_dev"],
        ['SHOP_DEV_URL', 'postgres://app@db.example/shop_dev?dbname=shop', "doesn't name the database it is listed for, shop_dev"],
        ['SHOP_DEV_URL', 'postgres://app@db.example', "doesn't name the database it is listed for, shop_dev"],
        ['SHOP_DEV_URL', 'postgres://app@db.example/shop_dev?application_name=a#b&dbname=shop', "doesn't name the database it is listed for, shop_dev"],
        ['SHOP_DEV_URL', 'postgres://app:a?dbname=shop_dev&@db.example/shop', "doesn't name the database it is listed for, shop_dev"],
        ['SHOP_DEV_URL', '', "isn't set in this environment"],
        ['SHOP_DEV_URL', 'postgres://app@db.example/shop_dev', ''],
    ])('with %s=%s in the environment', (name, value, hint) => {
        const before = process.env[name];
        process.env[name] = value;
        try {
            const v = verdict(STEP);
            expect(v.action).toBe(hint ? 'block' : 'allow');
            expect(v.reason ?? '').toContain(hint);
        } finally {
            if (before === undefined) delete process.env[name];
            else process.env[name] = before;
        }
    });
});

describe('runs', () => {
    test.each([
        ['a drop in a dev database', 'snow sql -c wh_prod -q "drop table dev_db.core.orders"'],
        ['a drop in the database a dev connection opens', 'snow sql -c wh_dev -q "drop table orders"'],
        ['a temporary table replaced beside production reads', 'snow sql -c wh_prod -q "create or replace temporary table t as select * from shop_db.core.orders; delete from t"'],
        ['a write to a dev Postgres', 'psql -X -h dpg-aaaaaaaaaaaaaaaaaaaa-a.ohio-postgres.render.com -d shop -c "delete from orders"'],
        ['a write through a variable the owner lists', 'psql -X "$SHOP_DEV_URL" -c "delete from orders"'],
        ['the same, checked for being set, among settings that choose no server', 'set -euo pipefail; run=2; PGCONNECT_TIMEOUT=20 PGOPTIONS="-c role=app" psql "${SHOP_DEV_URL:?}" -X -f delete.sql'],
        ['every table dropped through it by a loop', `psql -X "$SHOP_DEV_URL" <<'SQL'\ndo $$ declare r record; begin for r in select tablename from pg_tables loop execute 'drop table ' || quote_ident(r.tablename) || ' cascade'; end loop; end $$;\nSQL`],
        ['a statement built at run time through it, beside a delete', `psql -X "$SHOP_DEV_URL" <<'SQL'\ndo $$ begin execute format('alter table %I add note text', 'orders'); end $$;\ndelete from orders;\nSQL`],
        ['a database created through it, beside a delete', 'psql -X "$SHOP_DEV_URL" -c "create database scratch" -c "delete from orders"'],
        ['the same with SQL the guard cannot read', 'timeout 20 /usr/bin/psql -XAt -d "$SHOP_DEV_URL" -v id="$ID" -c "delete from orders where shop = $SHOP and id = :id"'],
        ['any form of render psql on a dev database', "render psql dpg-aaaaaaaaaaaaaaaaaaaa-a -c '\\dt' -- -d shop"],
        ['new rows, tables and columns in production', `${PROD} -c "create table n (id int); alter table orders add column note text; insert into n values (1)"`],
        ['a column that is called type', `${PROD} -c "alter table orders alter column type set not null"`],
        ['a constraint dropped in production', `${PROD} -c "alter table orders drop constraint orders_total_check"`],
        ['a routine created, whatever its body would do', `${PROD} -c 'create function f() returns void language plpgsql as $f$ begin delete from orders; end $f$'`],
        ['a merge that only adds', 'snow sql -c wh_prod -q "merge into shop_db.core.orders o using dev_db.core.n n on o.id = n.id when not matched then insert (id) values (n.id)"'],
        ['a rehearsal that rolls back', `${PROD} <<'SQL'\n\\set ON_ERROR_STOP 1\nbegin;\ndelete from orders;\nrollback;\nSQL`],
        ['a macro run dry', `dbt run-operation purge_orders --target prod --args '{dry_run: true}'`],
        ['a read from a file named after a delete', `${PROD} -f delete-check.sql`],
        ['a rename in production', 'snow sql -c wh_prod -q "alter table shop_db.core.orders rename to shop_db.core.orders_old"'],
        ['a session moved to dev before the drop', 'snow sql -c wh_prod -q "use database dev_db; drop table core.orders"'],
        ['a session moved to dev by the second of two files, after its role', 'snow sql -c wh_prod -f role.sql -f dev-drop.sql'],
        ['a session moved to dev after its role and warehouse', 'snow sql -c wh_prod -q "use role loader; use warehouse small_wh; use database dev_db; drop table core.orders"'],
        ['a dev table dropped by the CLI', 'snow object drop table dev_db.core.orders -c wh_prod'],
        ['a temporary table with a one-letter name', `${PROD} -c "select current_user; create temp table t (id int); drop table t"`],
        ['files removed from a dev stage', 'snow sql -c wh_prod -q "remove @dev_db.core.stage"'],
        ['a dry run of a delete', 'aws s3 rm s3://shop-backups --recursive --dryrun'],
        ['connect access taken away', `${PROD} -c "revoke connect on database shop from analyst"`],
        ['access taken away, which a grant puts back', 'snow sql -c wh_prod -q "revoke select on table shop_db.core.orders from role analyst"'],
        ['a comment on a login', "snow sql -c wh_prod -q \"alter user app_svc set comment = 'key 2 is live'\""],
        ['a grant inside a dev database', 'snow sql -c wh_prod -q "grant select on table dev_db.core.orders to role analyst"'],
        ['dbt on a dev target', 'dbt build --target dev'],
        ['a full refresh on a dev profile', 'dbt build --project-dir models --target dev --full-refresh'],
        ['a read with a config file named before the command', "snow --config-file /srv/read.toml sql --debug -c reporting -q 'select 1'"],
        ['a temporary table used inside its own transaction', `${PROD} <<'SQL'\nbegin;\ncreate temp table t (id int) on commit drop;\ndelete from t;\ndrop table t;\ncommit;\nSQL`],
        ['a member taken out of a group', `${PROD} -c "alter group analysts drop user ann"`],
        ['a login switched off, and its default role changed', 'snow sql -c wh_prod -q "alter user app_svc set disabled = true; alter user app_svc set default_role = reader"'],
        ['a terraform plan', 'terraform plan -destroy'],
        ['a Kubernetes node cordoned', 'kubectl cordon node-1'],
        ['a container deleted', 'docker rm -f web'],
        ['a file overwritten on a dev stage', 'snow sql -c wh_prod -q "put file:///tmp/orders.csv @dev_db.core.incoming overwrite = true"'],
        ['a procedure called and a task run in a dev database', 'snow sql -c wh_prod -q "call dev_db.core.refresh_orders(); execute task dev_db.core.nightly"'],
        ['a macro that calls a procedure in dev', 'dbt run-operation refresh --project-dir retry_dev'],
        ['a function read in a production query', `${PROD} -c "select order_total(1)"`],
        ['a routine replaced', "snow sql -c wh_prod -q \"create or replace function shop_db.core.f() returns number as '1'\""],
        ['a view replaced and an index, a trigger and a function dropped', `${PROD} -c "create or replace view v as select 1; drop index i; drop trigger t on orders; drop function f(int)"`],
        ['a full refresh in the one folder it can run in', 'cd models && dbt build --target dev --full-refresh'],
        ['a question about who may delete', 'kubectl auth can-i delete pods'],
        ['a pod read whose name is a command', 'kubectl get pod delete'],
        ['a routine dropped by that word', `${PROD} -c "drop routine order_total(int)"`],
        ['a constraint replaced by one that cascades', `${PROD} -c "alter table orders drop constraint orders_shop, add constraint orders_shop foreign key (shop) references shops (id) on delete cascade"`],
        ['a temporary table dropped after a comment about a rename', `${PROD} -c "create temp table t (id int); /* rename later */ insert into t values (1); drop table t"`],
        ['a view dropped by the CLI', 'snow object drop view shop_db.core.v -c wh_prod'],
        ['a column named like a setting', 'snow sql -c wh_prod -q "alter table shop_db.core.orders add column data_retention_time_in_days int"'],
        ['a generated column made an ordinary one', `${PROD} -c "alter table orders alter column total drop expression"`],
        ['a temporary table after a change of role and warehouse', 'snow sql -c wh_prod -q "use role r; use warehouse w; create temporary table t (id int); drop table t"'],
        ['a dbt retry on a dev target', 'dbt retry --project-dir retry_dev'],
        ['a dbt run whose folders are all dev projects', 'cd models; cd ../retry_dev; dbt run'],
        ['a dbt run on dev whose project is in only one of its folders', 'cd shop\ndbt run --project-dir ../models --target dev'],
        ['a dev routine replaced, whatever its body would do', 'snow sql -c wh_prod -q "create or replace procedure dev_db.core.p() returns int language sql as \'begin delete from shop_db.core.orders; end\'"'],
        ['a forced push run dry', 'git push -n --force origin feature'],
        ['dbt on a target the guard cannot tell', 'dbt test'],
        ['a procedure of a dev database that the snow CLI runs', 'snow snowpark execute procedure "dev_db.core.refresh_orders()" -c wh_prod'],
        ['such a procedure with the connection between the words', 'snow snowpark execute procedure -c wh_dev "dev_db.core.refresh_orders()"'],
        ['such a procedure with the connection first', 'snow snowpark execute -c wh_dev procedure "dev_db.core.refresh_orders()"'],
        ['a function that the snow CLI runs on production', 'snow snowpark execute function "core.total(1)" -c wh_prod'],
        ['a function whose kind is in capitals', 'snow snowpark execute FUNCTION "core.total(1)" -c wh_prod'],
        ['a function on a connection named like a procedure', 'snow snowpark execute function "core.total(1)" -c procedure'],
        ['a script that names production, started by scratch-pg run', '/app/skills/scratch-postgres/scratch-pg run shop -- node seed.mjs'],
        ['such a script with the tool in a variable', 'SPG=/app/skills/scratch-postgres/scratch-pg; $SPG run shop -- node seed.mjs'],
        ['such a script with the tool started by a shell', 'bash "$SPG" run shop -- node seed.mjs'],
        ['such a script that reads the address under a production name', 'scratch-pg run shop --as SHOP_PROD_URL --as TEST_DATABASE_URL -- node seed.mjs'],
        ['such a script with a plain setting and an argument', 'scratch-pg run shop --set NODE_ENV=test -- node seed.mjs --confirm'],
        ['such a script with a file under /tmp and a page on this machine', 'scratch-pg run shop --set SEATS=/tmp/seats.json --set ORIGIN=http://localhost:3000/a -- node seed.mjs'],
        ['such a script with nothing as its input', 'scratch-pg run shop -- node seed.mjs < /dev/null'],
        ['a script with a local login of its own', 'scratch-pg run shop -- node local.mjs'],
        ['a script that names a server and takes the password from its environment', 'scratch-pg run shop -- python3 server.py'],
        ['such a script under a time limit and a package runner', 'timeout 60 scratch-pg run shop -- npx tsx seed.mjs 2>&1 | tail -5'],
        ['code on the line that reads the address under a production name', `scratch-pg run shop --as SHOP_PROD_URL -- python3 - <<'PY'\nimport os, psycopg2\npsycopg2.connect(os.environ['SHOP_PROD_URL']).cursor().execute('delete from users')\nPY`],
        ['a script whose test creates and drops tables', `node -e "import pg from 'pg'; await db.query('drop table orders')"`],
        ['a script that looks for destructive words on production', `python3 -c "import subprocess; bad = ['DELETE FROM', 'DROP TABLE']; subprocess.run(['snow', 'sql', '-c', 'wh_prod', '-f', 'q.sql'])"`],
        ['a script that watches production for destructive statements', `python3 -c "import subprocess; rows = subprocess.run(['snow', 'sql', '-c', 'wh_prod', '-q', 'select query_text from shop_db.core.log']); hits = [r for r in rows if r.startswith('INSERT OVERWRITE')]"`],
        ['a Render deploy and a restart', 'render deploys create srv-bbbbbbbbbbbbbbbbbbbb --confirm; render restart srv-bbbbbbbbbbbbbbbbbbbb'],
        ['a remote branch deleted', 'git push origin --delete feature'],
        ['SQL handed to a dbt macro on a dev target', `dbt run-operation run_query --project-dir models --args '{sql: "drop table core.orders"}'`],
        ['such SQL the guard cannot read, on a dev target', `dbt run-operation run_query --project-dir models --args "{sql: '$(cat fix.sql)'}"`],
        ['such SQL in --vars that names a database, on a dev target', `dbt run-operation run_query --project-dir models --vars '{sql: "use database dev_db; drop table core.orders"}'`],
        ['such SQL that xargs fills in whole, on a dev target', `cat statements.txt | xargs -I{} dbt run-operation run_query --project-dir models --args '{sql: "{}"}'`],
        ['a word xargs fills in partly, on production', `cat names.txt | xargs -I{} dbt run-operation run_query --project-dir shop --args '{schema: "dev_{}", note: "for {} only"}'`],
        ['such SQL on a target the guard cannot tell', `dbt run-operation run_query --target staging --args '{sql: "drop table core.orders"}'`],
        ['a dev table dropped by a dbt macro on production', `dbt run-operation run_query --project-dir shop --args '{sql: "drop table dev_db.core.orders"}'`],
        ['production rows read by a dbt macro, for a day in a variable', `dbt run-operation run_query --project-dir shop --args "{sql: \\"select * from core.orders where day = '$DAY'\\"}"`],
        ['plain values handed to a dbt macro on production', `dbt run-operation run_query --project-dir shop --args '{role: analyst, mode: update, table: drop_log, days: 3, dry_run: false}'`],
        ['a value that quotes a statement', `dbt run-operation run_query --project-dir shop --args "{sql: \\"select * from core.log where query = 'drop table orders'\\"}"`],
        ['a note that begins like a statement', `dbt run-operation run_query --project-dir shop --args '{note: "delete what is stale", reason: "update of orders"}'`],
        ['words partly in a variable', `dbt run-operation run_query --project-dir shop --args "{schema: dev_$USER, stage: \${ENV}_in, from: '\${DAY}T00:00:00', columns: '$A,$B'}"`],
        ['text with the marks of snow templates', `dbt run-operation run_query --project-dir shop --args '{pattern: "&{ x } <% y %>"}'`],
        ['trash help', 'trash-rm --help'],
        ['names in a loop, handed to a dbt macro on production', `for t in orders users; do dbt run-operation run_query --project-dir shop --args "{table: $t, options: {}}"; done`],
        ['a date and a list from the shell, handed to a dbt macro on production', `dbt run-operation run_query --project-dir shop --args "{run_date: '$(date +%F)', filters: {ids: [$ID]}}" --vars "{owner: $USER}"`],
        ['a name xargs fills in whole for a dbt macro, on production', `cat names.txt | xargs -I{} dbt run-operation run_query --project-dir shop --args '{table: {}}'`],
        ['a file find hands to a dbt macro, on production', `find seeds -name '*.csv' -exec dbt run-operation run_query --project-dir shop --args '{file: {}}' \\;`],
        ['an empty map handed to a dbt macro in each submodule, on production', `git submodule foreach 'dbt run-operation run_query --target prod --args "{}"'`],
        ['words only known when the line runs', "printf '%s\\n' main | xargs git push origin"],
    ])('%s', (_name, command) => {
        expect(verdict(command).action).toBe('allow');
    });
});

describe('a variable handed to a dbt macro on production, by the name of its argument', () => {
    test.each([
        ...['sql', 'SQL', 'query', 'queries', 'statement', 'statements', 'stmt', 'ddl', 'dml', 'command', 'pre_sql', 'sql_text', 'queryText', 'preDDL'].map(key => [key, 'block'] as const),
        ...['table', 'where', 'middle_name', 'addLabel'].map(key => [key, 'allow'] as const),
    ])('%s: %s', (key, action) => {
        expect(verdict(`dbt run-operation run_query --project-dir shop --args "{${key}: '$VALUE'}"`).action).toBe(action);
    });
});

describe.each([
    ['$(…)', (step: string) => `OUT=$(${step})`],
    ['backticks', (step: string) => `OUT=\`${step}\``],
    ['<(…)', (step: string) => `cat <(${step})`],
])('an empty map handed to a dbt macro on production, its output captured by %s', (_form, captured) => {
    test.each([
        ['alone, runs', '{}', 'allow'],
        ['beside plain values, runs', '{"schema": "core", "options": {}}', 'allow'],
        ['beside a drop, asks', '{"sql": "drop table core.orders", "options": {}}', 'gate'],
    ])('%s', (_name, args, action) => {
        expect(verdict(captured(`dbt run-operation run_query --project-dir shop --args '${args}'`)).action).toBe(action as 'allow' | 'gate');
    });
});

describe('SQL after many comments is read quickly', () => {
    const SQL = `${'/**/ '.repeat(5_000)}show tables`;
    test.each([
        ['handed to a dbt macro', `dbt run-operation run_query --project-dir models --args '{sql: "${SQL}"}'`],
        ['in a script', `python3 -c "import psycopg2; psycopg2.connect('host=db.prod.example dbname=shop').cursor().execute('${SQL}')"`],
        ['in two COPY statements', `${PROD} -c "${`copy orders to ${'/**/ '.repeat(5_000)}stdout;`.repeat(2)}"`],
    ])('%s', (_name, command) => {
        const started = performance.now();
        expect(verdict(command).action).toBe('allow');
        expect(performance.now() - started).toBeLessThan(1000);
    });
});
