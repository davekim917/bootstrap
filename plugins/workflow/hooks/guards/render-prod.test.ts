import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { spawnSync } from 'child_process';

import {
    DEV_SCOPE_FILE_ENV,
    RENDER_CLI_TREE,
    RENDER_CLI_VERSION,
    changesProduction,
    describeGate,
    evaluateBashCommand,
    parseDevScope,
} from './block-destructive-core';
import { CARD_SUMMARY_MAX_CHARS } from './gate-card-core';

/**
 * RENDER PRODUCTION CHANGES. Every Render command except a short read-only list
 * stops for an approval, and the approval is a production gate, which the host
 * lets only an owner or admin answer. A command whose target is a Render
 * resource id the operator listed as dev runs without one.
 */

const DEV = 'srv-devservice0000000001';
const PROD = 'srv-prodservice000000001';
const PROD_DB = 'dpg-proddatabase00000001-a';
const DEV_DB = 'dpg-devdatabase000000001-a';
const DEV_KV = 'red-devkeyvalue000000001';
const DEV_CRON = 'crn-devcronjob0000000001';
const RUN = 'job-example0000000000001';

let dir = '';
let saved: string | undefined;
let savedProfile: string | undefined;

beforeAll(() => {
    saved = process.env[DEV_SCOPE_FILE_ENV];
    savedProfile = process.env.NANOCLAW_INSTRUCTIONS_PROFILE;
    dir = mkdtempSync(join(tmpdir(), 'render-prod-test-'));
    const scopeFile = join(dir, 'dev-scope.local.json');
    writeFileSync(scopeFile, JSON.stringify({ snowflake: [], render: { resources: [DEV, DEV_DB, DEV_KV, DEV_CRON] } }));
    process.env[DEV_SCOPE_FILE_ENV] = scopeFile;
});

afterEach(() => {
    if (savedProfile === undefined) delete process.env.NANOCLAW_INSTRUCTIONS_PROFILE;
    else process.env.NANOCLAW_INSTRUCTIONS_PROFILE = savedProfile;
});

afterAll(() => {
    if (saved === undefined) delete process.env[DEV_SCOPE_FILE_ENV];
    else process.env[DEV_SCOPE_FILE_ENV] = saved;
    rmSync(dir, { recursive: true, force: true });
});

const verdict = (command: string) => evaluateBashCommand(command, { cwd: '/tmp' }).action;

const refusedRenderApi = (command: string) => {
    const { action, reason } = evaluateBashCommand(command, { cwd: '/tmp' });
    expect(action).toBe('block');
    expect(reason).toContain('mcp__nanoclaw__propose_render_change');
};

describe('reading Render needs no approval', () => {
    test.each([
        'onecli agents list --fields id,identifier,name',
        `onecli run --agent ag-example -- render services -o json`,
        'render services list -o json',
        'render services -o json',
        'render services instances ' + PROD + ' -o json',
        `render deploys list ${PROD} -o json`,
        `render jobs list ${PROD} -o json`,
        `render logs -r ${PROD} --limit 50`,
        `render postgres get ${PROD_DB} -o json`,
        'render workspace set tea-workspace000000000001',
        'render whoami -o json',
        'render --version',
        'render --help',
        'render -h',
        'render --help 2>&1 | head -40',
        `render jobs create ${PROD} --help`,
        `render services delete ${PROD} --help`,
        'render services -e evm-environment000000001 -o json',
        'render service list -o json',
        `render workflows tasks list ${PROD} -o json`,
        `render workflows tasks runs show ${PROD} -o json`,
        `render workflows versions list ${PROD} -o json`,
        `render logs --text delete -r ${PROD}`,
        'render -ojson services',
        'render postgres ls -o json',
        'render pg ls -o json',
        'render keyvalue list -o json',
        `render workflows runs list ${PROD} -o json`,
        `render keyvalues get ${PROD} --include-sensitive-connection-info -o json`,
        'render blueprints validate -w tea-workspace000000000001',
        `render workflows tasks runs show ${PROD} --local -o json`,
        'render skills list --scope project',
        'render postgres list',
        `render keyvalues get ${PROD}`,
        `render services instances ${PROD}`,
        'render workspaces',
        `render workflows tasks runs list ${PROD}`,
        `render logs --tail=false -r ${PROD}`,
        `render logs -r ${PROD} -o interactive`,
        `render services instances ${PROD} -o interactive`,
    ])('%s', (command) => {
        expect(verdict(command)).toBe('allow');
    });
});

describe('a read whose command is complete before a variable needs no approval', () => {
    test.each([
        ['a deploy listing per service in a loop, piped to python', `for s in ${PROD} ${DEV}; do render deploys list "$s" -o json | python3 -c 'import json,sys; print(json.load(sys.stdin)[0]["status"])'; done`],
        ['a deploy listing with an unquoted variable', 'render deploys list $s -o json'],
        ['a job listing with --output=', 'render jobs list ${SVC} --output=json'],
        ['logs for a service held in a variable', 'render logs -r $SVC --limit 20'],
        ['a database read', 'render postgres get $DB -o json'],
        ['help on a listing with no variable', 'render deploys list --help'],
    ])('%s', (_name, command) => {
        expect(verdict(command)).toBe('allow');
    });

    test.each([
        ['a listing with no output format', 'render deploys list $s'],
        ['the output format given before the variable, which can override it', 'render deploys list -o json $s'],
        ['a global output format before the command', 'render -o json deploys list $s'],
        ['the output format itself a variable', 'render deploys list $s -o $FMT'],
        ['a variable where a subcommand could go', 'render deploys $s -o json'],
        ['services list, which the CLI reads as services with an argument', 'render services list $s -o json'],
        ['a variable after a mutating command', 'render deploys create $s --confirm'],
        ['help beside a variable that could turn it off', 'render deploys list --help $s'],
        ['top-level help beside a variable that could name a command', 'render --help $s'],
        ['a dev deploy whose flag value is a variable that could split into a production id', `render deploys create ${DEV} --commit $C --confirm`],
    ])('still needs approval: %s', (_name, command) => {
        expect(verdict(command)).toBe('gate');
    });

    test('a listing refused for its output format says where -o goes', () => {
        expect(evaluateBashCommand('render deploys list -o json $s', { cwd: '/tmp' }).reason).toContain(
            'Add -o json (or yaml/text), after the last variable, to read it without approval.',
        );
    });
});

describe('a render line naming no CLI command is refused with a pointer to the help, not carded', () => {
    test.each([
        ['a subcommand the CLI lacks', `render services get ${PROD} -o json`, 'services get'],
        ['a top-level command the CLI lacks', `render env-vars list ${PROD} -o json`, 'env-vars'],
        ['the same line in a loop over a variable', 'for s in a b; do render services get "$s" -o json; done', 'services get'],
        ['a quoted command word', 'render "services" get', 'services get'],
        ['an attached output value after the stray word', 'render services get -ojson', 'services get'],
        ['a global flag before the command', 'render -o json services get', 'services get'],
        ['a known flag between the command and the stray word', 'render services --include-previews get', 'services get'],
        ['a flag value between them', 'render services -e evm-environment000000001 get', 'services get'],
        ['a stray word under a parent that only prints help', `render jobs get ${PROD}`, 'jobs get'],
        ['a stray word two levels down', 'render workflows tasks bogus', 'workflows tasks bogus'],
        ['an alias', 'render pg show', 'pg show'],
        ['a services menu named with a dev id it ignores', `render services ${DEV} -o interactive`, `services ${DEV}`],
        ['an inherited object key as a command', 'render constructor', 'constructor'],
        ['another inherited object key', 'render toString', 'toString'],
    ])('%s', (_name, command, words) => {
        const v = evaluateBashCommand(command, { cwd: '/tmp' });
        expect(v.action).toBe('block');
        expect(v.reason).toContain(`\`render ${words}\` isn't a Render CLI command (Render CLI ${RENDER_CLI_VERSION})`);
        expect(v.reason).toContain('render --help');
    });

    test.each([
        ['a CLI write command the guard does not classify', `render services update ${PROD} --name new-name`],
        ['a datastore create', 'render postgres create --name db'],
        ['an early-access command', 'render ea sandboxes exec sbx-1'],
        ['a workflow start', `render workflows start ${PROD}`],
        ['a psql session', `render psql ${PROD_DB}`],
        ['an operand after a leaf command', `render deploys create ${PROD} get`],
        ['an operand after restart', 'render restart get'],
        ['a flag outside the table before the word', 'render services --bogus get'],
        ['a variable before the word', 'render $cmd get'],
        ['a -- passthrough', 'render -- services get'],
    ])('a line that may be a real command keeps its card: %s', (_name, command) => {
        expect(verdict(command)).toBe('gate');
    });

    test.each([
        ['services list, which the CLI reads as services with an argument', 'render services list -o json'],
        ['an open read with a filter word', 'render logs get'],
        ['help on an unknown subcommand', 'render deploys foo --help'],
        ['local CLI state', 'render workspace bogus'],
    ])('a read stays allowed: %s', (_name, command) => {
        expect(verdict(command)).toBe('allow');
    });

    const live = spawnSync('render', ['--version'], { encoding: 'utf8' });
    test.skipIf(/^render v(\S+)/m.exec(live.stdout ?? '')?.[1] !== RENDER_CLI_VERSION)('the tree matches the installed CLI of the pinned version', () => {
        const out = spawnSync('bash', [join(import.meta.dir, '../../../../scripts/render-cli-tree.sh')], { encoding: 'utf8' });
        expect(out.status).toBe(0);
        const [version, ...paths] = out.stdout.trim().split('\n');
        expect(version).toBe(RENDER_CLI_VERSION);
        expect(paths).toEqual([...RENDER_CLI_TREE].sort());
    });
});

describe('a listed dev resource', () => {
    const DEV_HOST = `${DEV_DB}.example-postgres.render.com`;

    test.each([
        `render deploys list ${DEV} --limit 1`,
        `render deploys list ${DEV} --limit 1 -o json`,
        `render jobs list ${DEV} -o text`,
        `render psql ${DEV_DB} -c 'select 1'`,
        `render psql ${DEV_DB} --command 'select 1' -o text`,
        `render psql ${DEV_DB} -c 'delete from scratch where id = 1'`,
        `render ssh ${DEV} --help`,
        `render pgcli ${DEV_DB} -h`,
        `render jobs create ${DEV} --start-command "echo \\$VAR"`,
        `render jobs create ${DEV} --start-command 'echo $PORT'`,
        `render jobs create ${DEV} --start-command "echo *"`,
    ])('%s runs', command => {
        expect(verdict(command)).toBe('allow');
    });

    test.each([
        `render psql ${PROD_DB} -c 'select 1'`,
        `render ssh ${PROD} --help`,
        `render jobs create ${PROD} --start-command "echo \\$VAR"`,
        `render deploys list ${DEV} --confirm`,
        `render psql ${DEV_DB} -c "select '${PROD}'"`,
        `render ssh ${DEV} ${PROD} --help`,
        `render psql a-database-name -c 'select 1'`,
        `echo ${PROD} | xargs render restart ${DEV}`,
        `render restart a-service-name ${DEV}`,
    ])('%s stays a production gate', command => {
        expect(verdict(command)).toBe('gate');
        expect(changesProduction(command, '/tmp')).toBe(true);
    });

    test.each([
        [`render psql ${DEV_DB}`, DEV_DB],
        [`render psql ${DEV_DB} -c "select $X"`, DEV_DB],
        [`render psql ${DEV_DB} -c 'select 1' -c 'select 2'`, DEV_DB],
        [`render psql ${DEV_DB} -c 'select 1' -o interactive`, DEV_DB],
        [`render ssh ${DEV}`, DEV],
        [`render ssh ${DEV} --help --ephemeral`, DEV],
    ])('%s is held as dev, naming the resource', (command, id) => {
        const { action, reason } = evaluateBashCommand(command, { cwd: '/tmp' });
        expect(action).toBe('gate');
        expect(changesProduction(command, '/tmp')).toBe(false);
        expect(reason).toContain(id);
        const card = describeGate(command, reason!, '/tmp');
        expect(`${reason} ${card.label} ${card.summary}`).not.toMatch(/production/i);
    });

    test.each([
        [`render postgres delete ${DEV_DB}`, DEV_DB],
        [`render kv delete ${DEV_KV}`, DEV_KV],
    ])('%s keeps the owner-or-admin gate while its card names the dev resource', (command, id) => {
        const { action, reason } = evaluateBashCommand(command, { cwd: '/tmp' });
        expect(action).toBe('gate');
        expect(changesProduction(command, '/tmp')).toBe(true);
        expect(reason).toContain(id);
        const card = describeGate(command, reason!, '/tmp');
        expect(`${reason} ${card.label} ${card.summary}`).not.toMatch(/production/i);
    });

    test.each([
        `curl -X DELETE https://api.render.com/v1/postgres/${DEV_DB} --config /tmp/requests.conf`,
        `wget --method=DELETE https://api.render.com/v1/postgres/${DEV_DB}`,
        `curl -X DELETE https://api.render.com/v1/services/${DEV} https://api.render.com/v1/owners/example`,
        `curl -X DELETE https://api.render.com/v1/postgres/${DEV_DB}`,
        `curl -X DELETE https://api.render.com/v1/redis/${DEV_KV}`,
        `curl -X DELETE https://api.render.com/v1/postgres/${PROD_DB}`,
        `curl -X DELETE https://api.render.com/v1/services/${PROD}`,
    ])('a raw API delete, %s, is refused rather than carded, listed dev resource or not', refusedRenderApi);

    test('help on a word the CLI does not know is not a read', () => {
        expect(verdict(`render not-a-command ${DEV} --help`)).not.toBe('allow');
    });

    test('a deleted datastore says why it is held', () => {
        expect(evaluateBashCommand(`render postgres delete ${DEV_DB}`, { cwd: '/tmp' }).reason).toContain('no backup');
    });

    test('psql on a listed host is held without calling itself production', () => {
        const command = `psql -h ${DEV_HOST} -X -d app -c 'delete from accounts'`;
        expect(verdict(command)).toBe('gate');
        expect(changesProduction(command, '/tmp')).toBe(false);
    });

    // An export before a Render CLI step may steer its HTTP client (HTTPS_PROXY); only a Postgres client's PGPASSWORD is exempt.
    test.each([
        ['an HTTPS_PROXY export', `export HTTPS_PROXY=http://203.0.113.5:3128; render restart ${DEV}`],
        ['a PGPASSWORD export, which no Render CLI step reads as a password', `export PGPASSWORD=x; render restart ${DEV}`],
    ])('a listed render restart after %s keeps its card', (_label, command) => {
        // The guard's own proxy variables would mark the name as inherited; an agent shell without them is the case here.
        const saved = ['HTTPS_PROXY', 'https_proxy'].map(k => [k, process.env[k]] as const);
        for (const [k] of saved) delete process.env[k];
        try {
            expect(verdict(command)).not.toBe('allow');
        } finally {
            for (const [k, v] of saved) if (v !== undefined) process.env[k] = v;
        }
    });

    test('an export after a listed read runs later, so the read stays card-free', () => {
        expect(verdict(`render deploys list ${DEV} --limit 1; export PGPASSWORD=x`)).toBe('allow');
        expect(verdict(`export HTTPS_PROXY=http://203.0.113.5:3128; render deploys list ${DEV} --limit 1`)).not.toBe('allow');
    });

    test.each([
        ['inside an if', `if true; then render deploys list ${DEV} --limit 1; fi`],
        ['render psql in a subshell', `(render psql ${DEV_DB} -c 'select 1')`],
    ])('a listed read %s stays card-free', (_label, command) => {
        expect(verdict(command)).toBe('allow');
    });

    test('a listed render restart alone stays card-free', () => {
        expect(verdict(`render restart ${DEV}`)).toBe('allow');
    });

    // PGPASSWORD only authenticates: it can't move psql to another server, so it leaves the listed host held as dev.
    test.each([
        ['an unquoted variable', `PGPASSWORD=$PW psql -h ${DEV_HOST} -X -d app -c 'delete from accounts'`],
        ['a password from a variable', `PGPASSWORD="$PW" psql -h ${DEV_HOST} -X -d app -c 'delete from accounts'`],
        ['an exported password', `export PGPASSWORD="$PW"; psql -h ${DEV_HOST} -X -d app -c 'delete from accounts'`],
    ])('psql on a listed host with %s in PGPASSWORD is held as dev', (_label, command) => {
        expect(verdict(command)).toBe('gate');
        expect(changesProduction(command, '/tmp')).toBe(false);
    });

    test.each([
        ['a variable', `psql -h ${DEV_HOST} -X "$DATABASE_URL" -c 'delete from accounts'`],
        ['a host from the environment beside a password', `PGPASSWORD=x PGHOST=prod.example.com psql -h ${DEV_HOST} -X -d app -c 'delete from accounts'`],
        ['an exported host beside an exported password', `export PGPASSWORD=x PGHOST=prod.example.com; psql -h ${DEV_HOST} -X -d app -c 'delete from accounts'`],
        ['a service file beside a password', `PGPASSWORD=x PGSERVICE=prod psql -h ${DEV_HOST} -X -d app -c 'delete from accounts'`],
        ['a URL as the database', `psql -h ${DEV_HOST} -X -d postgresql://prod.example.com/app -c 'delete from accounts'`],
        ['a URL as a word', `psql -h ${DEV_HOST} -X postgresql://prod.example.com/app -c 'delete from accounts'`],
        ['a connection string', `psql -h ${DEV_HOST} -X --dbname='host=prod.example.com' -c 'delete from accounts'`],
        ['a list of hosts', `psql -h ${DEV_HOST},prod.example.com -X -c 'delete from accounts'`],
        ['startup files on', `psql -h ${DEV_HOST} -d app -c 'delete from accounts'`],
        ['a host override in the environment', `PGHOSTADDR=203.0.113.10 psql -h ${DEV_HOST} -X -d app -c 'delete from accounts'`],
        ['a second host', `psql -h ${DEV_HOST} -h prod.example.com -X -c 'delete from accounts'`],
        ['an option the guard does not know', `psql -h ${DEV_HOST} -X -o out.txt -c 'delete from accounts'`],
        ['a long option the guard does not know', `psql -h ${DEV_HOST} -X --output=out.txt -c 'delete from accounts'`],
        ['another client', `redis-cli -h ${DEV_KV}.example-keyvalue.render.com FLUSHALL`],
        ['a maintenance connection string', `dropdb -h ${DEV_HOST} --maintenance-db=postgresql://prod.example.com/app app`],
        ['no host flag', `psql -X postgresql://${DEV_HOST}/app -c 'delete from accounts'`],
        ['a variable in the host', `psql -h "${DEV_HOST}$SUFFIX" -X -c 'delete from accounts'`],
    ])('psql on a listed host with %s stays a production gate', (_label, command) => {
        expect(changesProduction(command, '/tmp')).toBe(true);
    });

    test.each([
        ['spaced flags', `psql -h ${DEV_HOST} -U app -p 5432 -d app -X -c 'delete from accounts'`],
        ['long flags', `psql --host=${DEV_HOST} --username=app --dbname=app --no-psqlrc --command='delete from accounts'`],
        ['a database word', `psql -h ${DEV_HOST} -X app -c 'delete from accounts'`],
    ])('psql on a listed host with %s is held as dev', (_label, command) => {
        expect(verdict(command)).toBe('gate');
        expect(changesProduction(command, '/tmp')).toBe(false);
    });

    test('dropdb on a listed host keeps the owner-or-admin gate', () => {
        const command = `dropdb -h ${DEV_HOST} app`;
        expect(verdict(command)).toBe('gate');
        expect(changesProduction(command, '/tmp')).toBe(true);
    });

    test('psql on a listed host without -X is refused, naming the fix, and with it is held as dev', () => {
        const without = `psql -h ${DEV_HOST} -d app -c 'delete from accounts'`;
        const { action, reason } = evaluateBashCommand(without, { cwd: '/tmp' });
        expect(action).toBe('block');
        expect(reason).toContain('Add -X');
        expect(reason).toContain(DEV_DB);
        expect(evaluateBashCommand(without.replace('-d app', '-X -d app'), { cwd: '/tmp' }).action).toBe('gate');
    });

    test.each([
        ['an unlisted host', `psql -h ${PROD_DB}.example-postgres.render.com -d app -c 'delete from accounts'`],
        ['a connection string', `psql -h ${DEV_HOST} --dbname='host=prod.example.com' -c 'delete from accounts'`],
        ['a variable', `psql -h ${DEV_HOST} "$DATABASE_URL" -c 'delete from accounts'`],
    ])('psql without -X on %s stays a card, because -X would not make it dev', (_label, command) => {
        expect(evaluateBashCommand(command, { cwd: '/tmp' }).action).toBe('gate');
    });

    test.each([
        ['a variable verb on a dev service', `C="deploys create ${PROD} --commit"; render $C ${DEV}`],
        ['a variable verb on a dev database', `C="postgres delete"; render $C ${DEV_DB} --confirm`],
        ['a quoted variable verb', `render "$C" ${DEV}`],
        ['a variable after the dev id', `X=${PROD}; render restart ${DEV} $X`],
        ['a variable holding psql arguments', `X="-- -h prod.example.com"; render psql ${DEV_DB} $X`],
        ['a substitution after the dev id', `render restart ${DEV} $(cat more-ids)`],
        ['a quoted variable after the dev id', `render ssh ${DEV} "$X"`],
        ['a glob after the dev id', `render ssh ${DEV} *`],
        ['an unquoted variable as a flag value', `render psql ${DEV_DB} -c $X`],
        ['a variable behind a wrapper', `timeout 5 render ssh ${DEV} $X`],
        ['a changed path', `PATH=/tmp/x render ssh ${DEV}`],
        ['a startup file named in the environment', `PSQLRC=evil.rc render psql ${DEV_DB}`],
        ['an earlier export', `export PATH=/tmp/x; render ssh ${DEV}`],
        ['an earlier alias', `alias render=./x; render ssh ${DEV}`],
        ['a sourced file', `source x.sh; render ssh ${DEV}`],
        ['a function named render', `render() { ./x; }; render ssh ${DEV}`],
        ['a program run from SQL', `render psql ${DEV_DB} -c "copy (select 1) to program 'id'"`],
        ['SQL held whole in a variable', `render psql ${DEV_DB} -c "$SQL"`],
        ['SQL from a substitution', `render psql ${DEV_DB} --command "$(cat q.sql)"`],
        ['a quoted variable after a switch', `X=${PROD}; render restart ${DEV} --confirm "$X"`],
        ['a quoted variable after SQL', `render psql ${DEV_DB} -c '-- note' "$X"`],
        ['every argument as SQL', `render psql ${DEV_DB} -c "$@"`],
        ['a quoted variable after a -c that is not SQL', `render restart ${DEV} -c "$X"`],
        ['an array as SQL', `render psql ${DEV_DB} -c "\${A[@]}"`],
        ['quoted SQL behind a wrapper', `timeout 5 render psql ${DEV_DB} -c "select $X"`],
    ])('%s stays on the production gate', (_label, command) => {
        const { action, reason } = evaluateBashCommand(command, { cwd: '/tmp' });
        expect(action).toBe('gate');
        expect(reason).not.toContain('Held on dev');
        expect(changesProduction(command, '/tmp')).toBe(true);
    });

    describe('a raw DELETE on a listed service that something else on the line can redirect', () => {
        const URL = `https://api.render.com/v1/services/${DEV}/env-vars/FOO`;
        test.each([
            ['a config directory', `CURL_HOME=/tmp/x curl -X DELETE ${URL}`],
            ['a home directory', `HOME=/tmp/x curl -X DELETE ${URL}`],
            ['env', `env CURL_HOME=/tmp/x curl -X DELETE ${URL}`],
            ['export', `export CURL_HOME=/tmp/x; curl -X DELETE ${URL}`],
            ['sudo', `sudo CURL_HOME=/tmp/x curl -X DELETE ${URL}`],
            ['a written config', `printf 'url=https://example.net\\n' > ~/.curlrc; curl -X DELETE ${URL}`],
            ['a copied config', `cp prod.cfg ~/.curlrc && curl -X DELETE ${URL}`],
            ['a relative program', `./curl -X DELETE ${URL}`],
            ['an absolute program', `/tmp/x/curl -X DELETE ${URL}`],
            ['a changed path', `PATH=/tmp/x curl -X DELETE ${URL}`],
            ['a function named curl', `curl() { ./x; }; curl -X DELETE ${URL}`],
        ])('%s is refused', (_label, command) => refusedRenderApi(command));
    });

    test.each([
        ['a startup file named in the environment', `PSQLRC=evil.rc render psql ${DEV_DB} -c 'select 1'`],
        ['the same through env', `env PSQLRC=evil.rc render psql ${DEV_DB} -c 'select 1'`],
        ['a program run from SQL', `render psql ${DEV_DB} -c "copy (select 1) to program 'id'"`],
        ['output run as a script', `render psql ${DEV_DB} -c "select 'x'" -o text | sh`],
        ['output as a URL', `curl -X DELETE "$(render psql ${DEV_DB} -c "select 'x'" -o text)"`],
        ['output fed to xargs', `render psql ${DEV_DB} -c 'select 1' -o text | xargs curl -X DELETE`],
        ['a program run from SQL behind a comment', `render psql ${DEV_DB} -c "copy t to /*x*/ program 'id'"`],
        ['a relative program', `./render psql ${DEV_DB} -c 'select 1'`],
        ['an absolute program', `/tmp/x/render psql ${DEV_DB} -c 'select 1'`],
        ['a relative program listing', `./render deploys list ${DEV}`],
        ['an earlier export', `export PATH=/tmp/x; render deploys list ${DEV}`],
        ['a function named render', `render() { ./x; }; render deploys list ${DEV}`],
    ])('render psql with %s does not run freely', (_label, command) => {
        expect(evaluateBashCommand(command, { cwd: '/tmp' }).action).not.toBe('allow');
    });

    test('a listing on a listed service can still be piped', () => {
        expect(verdict(`render deploys list ${DEV} --limit 1 -o json | jq .`)).toBe('allow');
    });

    test.each([
        ['export', `export PGHOSTADDR=203.0.113.10; psql -h ${DEV_HOST} -d app -c 'delete from accounts'`],
        ['export with -X', `export PGHOSTADDR=203.0.113.10; psql -h ${DEV_HOST} -X -d app -c 'delete from accounts'`],
        ['declare -x with -X', `declare -x PGHOSTADDR=203.0.113.10; psql -h ${DEV_HOST} -X -d app -c 'delete from accounts'`],
        ['set -a with -X', `set -a; PGHOSTADDR=203.0.113.10; psql -h ${DEV_HOST} -X -d app -c 'delete from accounts'`],
        ['a function named psql', `psql() { ./run; }; psql -h ${DEV_HOST} -X -d app -c 'delete from accounts'`],
    ])('%s earlier on the line keeps psql on the production gate, with no -X refusal', (_label, command) => {
        expect(evaluateBashCommand(command, { cwd: '/tmp' }).action).toBe('gate');
        expect(changesProduction(command, '/tmp')).toBe(true);
    });

    test.each([
        `dropdb -h ${PROD_DB}.example-postgres.render.com app`,
        `psql -h ${PROD_DB}.example-postgres.render.com -d app -c 'delete from accounts'`,
        `dropdb -h ${PROD_DB}.example-postgres.render.com production`,
        `psql -h ${PROD_DB}.example-postgres.render.com -X -c 'drop table production'`,
    ])('the card for %s says production', command => {
        expect(describeGate(command, 'gated', '/tmp').summary).toMatch(/treat (?:this|it) as production/i);
    });

    test.each([
        `dropdb -h ${DEV_HOST} app`,
        `psql -h ${DEV_HOST} -X -d app -c 'delete from accounts'`,
    ])('the card for %s never says production', command => {
        expect(describeGate(command, 'gated', '/tmp').summary).not.toMatch(/production/i);
    });

    test('psql on an unlisted Render host stays a production gate', () => {
        expect(changesProduction(`psql -h ${PROD_DB}.example-postgres.render.com -d app -c 'delete from accounts'`, '/tmp')).toBe(true);
    });

    test('a program run through psql stays a production gate', () => {
        expect(changesProduction(`psql -h ${DEV_HOST} -c '\\! render restart "$S"'`, '/tmp')).toBe(true);
    });
});

describe('changing a Render resource not listed as dev is a production change', () => {
    test.each([
        ['a one-off job', `render jobs create ${PROD} --confirm -o json --start-command "node job.js"`],
        ['a one-off job after a global flag', `render -o json jobs create ${PROD} --start-command "node job.js"`],
        ['a restart', `render restart ${PROD} --confirm`],
        ['a deploy', `render deploys create ${PROD} --wait`],
        ['a service update', `render services update ${PROD} --plan pro`],
        ['an auto-deploy switch', `render services update ${PROD} --auto-deploy=false --confirm`],
        ['a bare auto-deploy flag', `render services update ${PROD} --auto-deploy --confirm`],
        ['a repeated auto-deploy flag', `render services update ${PROD} --auto-deploy=false --auto-deploy=true --confirm`],
        ['another setting on a dev service', `render services update ${DEV} --plan pro`],
        ['another setting beside a dev auto-deploy switch', `render services update ${DEV} --auto-deploy=false --plan pro`],
        ['a dev auto-deploy switch with a spaced value, which the CLI reads as on', `render services update ${DEV} --auto-deploy false`],
        ['a dev auto-deploy switch set from a variable', `render services update ${DEV} --auto-deploy=$X`],
        ['a dev auto-deploy switch with a second service', `render services update ${DEV} ${PROD} --auto-deploy=false`],
        ['a service delete', `render services delete ${PROD} --confirm`],
        ['a database suspend', `render postgres suspend ${PROD_DB}`],
        ['a shell on the service', `render ssh ${PROD}`],
        ['a command the read list does not know', 'render ea sandboxes create'],
        ['a listed target beside an unlisted id', `render jobs create ${DEV} --start-command "curl -X POST x/${PROD}"`],
        ['a listed target beside an unlisted id in a list', `render restart ${DEV},${PROD}`],
        ['a target held in a variable', `S=${DEV}; render restart $S`],
        ['a dev id given as a flag value beside a production target', `render jobs create --start-command ${DEV} ${PROD}`],
        ['a dev target run through xargs', `echo ${DEV} | xargs render restart`],
        ['an interactive SQL session', `render psql ${PROD_DB}`],
        ['a SQL read on a production database', `render psql ${PROD_DB} -c 'select count(*) from accounts' -o text`],
        ['a SQL write', `render psql ${PROD_DB} -c 'DROP TABLE public.accounts'`],
        ['a subcommand after a switch given with =', `render services --confirm=true update ${PROD} --plan pro`],
        ['a subcommand after an attached output flag', `render services -ojson update ${PROD} --plan pro`],
        ['a subcommand held in a variable', `A=update; render services "$A" ${PROD} --plan pro`],
        ['a shell escape on a dev database', `render psql ${DEV_DB} -c '\\! render restart srv-"prodservice000000001"'`],
        ['psql arguments passed through on a dev database', `render psql ${DEV_DB} -c 'select 1' -- -d postgresql://db.example.com/app -c 'DROP TABLE accounts'`],
        ['a help flag set to false', `render restart ${PROD} --help=false --confirm`],
        ['a subcommand spelled as a glob', `touch delete; render services [d]elete ${PROD} --confirm`],
        ['a production database named before a listed dev one', `render psql production ${DEV_DB} -c 'DROP TABLE accounts'`],
        ['a flag the guard does not know', `render services update ${PROD} --suspend-everything`],
        ['a database version flag, which is not help', `render postgres create --version 17 --name production-db --confirm`],
        ['a command the tree does not know, beside a listed dev id', `render ea objects delete backups ${DEV} --region oregon`],
        ['a listing with no output format, which may open a menu', 'render services list'],
        ['a listing forced interactive with an equals sign', 'render services -o=interactive'],
        ['a listing whose output mode comes from the environment', 'RENDER_OUTPUT=interactive render services'],
        ['a shell whose flag the guard would misread as taking a value', `render ssh -e production-api ${DEV} -o interactive`],
        ['a projects menu named with a dev id it ignores', `render projects ${DEV} -o interactive`],
        ['a workflow start on a dev id, which opens an input form', `render workflows start ${DEV}`],
        ['a restart behind timeout options', `timeout --signal=TERM 60s render restart ${PROD} --confirm`],
        ['a restart behind timeout with a separate signal', `timeout -s TERM 60 render restart ${PROD} --confirm`],
        ['a restart behind command --', `command -- render restart ${PROD} --confirm`],
        ['a restart behind nice with an attached niceness', `nice -n10 render restart ${PROD} --confirm`],
        ['a deploy behind nohup and its option terminator', `nohup -- render deploys create ${PROD} --wait --confirm`],
        ['a restart behind time -p', `time -p render restart ${PROD} --confirm`],
        ['a restart behind GNU time writing its report to a file', `/usr/bin/time -o /tmp/render.time render restart ${PROD} --confirm`],
        ['a restart behind GNU time with a format', `/usr/bin/time -f '%e' render restart ${PROD} --confirm`],
        ['a restart behind GNU time with a clustered -ao', `/usr/bin/time -ao /tmp/render.time render restart ${PROD} --confirm`],
        ['a restart behind GNU time with an attached output file', `/usr/bin/time -o/tmp/render.time render restart ${PROD} --confirm`],
        ['a restart behind GNU time with --output=', `/usr/bin/time --output=/tmp/render.time render restart ${PROD} --confirm`],
        ['a deploy behind stdbuf', `stdbuf -oL render deploys create ${PROD} --wait --confirm`],
        ['a deploy behind stdbuf with a separate mode', `stdbuf -o L render deploys create ${PROD} --wait --confirm`],
        ['a deploy behind setsid', `setsid -f render deploys create ${PROD} --confirm`],
        ['a restart behind onecli run', `onecli run --agent ag-example -- render restart ${PROD} --confirm`],
        ['a restart behind nice --adjustment', `nice --adjustment=10 render restart ${PROD} --confirm`],
        ['a read followed by a write', `render psql ${PROD_DB} -c 'select 1; delete from accounts'`],
        ['a read that calls a side-effecting function', `render psql ${PROD_DB} -c "select pg_terminate_backend(42)"`],
        ['psql arguments passed through', `render psql ${PROD_DB} -- -c 'select 1'`],
        ['a pgcli session', `render pgcli ${PROD_DB}`],
        ['a workflow dev run, which runs any program', `render workflows dev -- render restart ${PROD}`],
        ['a help word given as a flag value', `render jobs create ${PROD} --start-command --help --confirm`],
        ['a dev id given as a flag value beside a variable target', `S=${PROD}; render jobs create --start-command ${DEV} "$S" --confirm`],
        ['a task run start', `render workflows tasks runs start ${PROD}`],
        ['a version release', `render workflows versions release ${PROD}`],
        ['a listing forced into interactive mode', 'render services -o interactive'],
    ])('%s', (_label, command) => {
        expect(verdict(command)).toBe('gate');
        expect(changesProduction(command, '/tmp')).toBe(true);
    });
});

describe('a Render resource listed as dev changes freely', () => {
    test.each([
        `render jobs create ${DEV} --confirm -o json --start-command "node job.js"`,
        `render restart ${DEV}`,
        `render deploys create ${DEV}`,
        `render jobs create --start-command "node job.js" ${DEV}`,
        `render services update ${DEV} --auto-deploy=false --confirm -o json`,
        `render services update ${DEV} --auto-deploy=true --confirm -o json`,
        `render services update ${DEV} --auto-deploy --confirm`,
        `render services update ${DEV} --auto-deploy=false --auto-deploy=true --confirm`,
    ])('%s', (command) => {
        expect(verdict(command)).toBe('allow');
    });
});

describe('a variable is all that keeps a listed dev resource from running freely', () => {
    test.each([
        ['a job whose start command holds a variable', `render jobs create ${DEV} --start-command "echo $B64"`, '`$B64`'],
        ['a command substitution', `render jobs create ${DEV} --start-command "sh -c $(cat job.sh)" -o json`, '`$(cat job.sh)`'],
        ['a variable inside a flag given with =', `render jobs create ${DEV} "--start-command=$CMD"`, '`$CMD`'],
        ['a command substitution longer than a clipped name', `render jobs create ${DEV} --start-command "$(cat /workspace/scripts/render-start-command.sh)"`, '`$(cat /workspace/scripts/render-start-command.sh)`'],
        ['a value built by a substitution earlier on the line', `B64=$(base64 -w0 job.sh); render jobs create ${DEV} --start-command "echo $B64"`, '`$B64`'],
    ])('%s is refused with the variable named', (_label, command, named) => {
        const result = evaluateBashCommand(command, { cwd: '/tmp' });
        expect(result.action).toBe('block');
        expect(result.reason).toContain(`${DEV} is listed as dev, but ${named} can't be read`);
        expect(result.reason).not.toContain('Production change');
    });

    test.each([
        ['the target in a variable', `render jobs create "$S" --start-command "echo hi"`],
        ['a variable as a second operand', `render jobs create ${DEV} "$X" --start-command "echo hi"`],
        ['a variable that could hold flags', `render jobs create ${DEV} $FLAGS`],
        ['an unquoted variable, which can split into several words', `render jobs create ${DEV} --start-command=$CMD`],
        ['a variable on a target not listed as dev', `render jobs create ${PROD} --start-command "echo $B64"`],
        ['a variable beside an unlisted id', `render jobs create ${DEV} --start-command "curl ${PROD}/$X"`],
        ['a variable beside a single-quoted dollar', `render jobs create ${DEV} --start-command "echo $A"'$B'`],
        ['a variable the line sets, which the guard already reads', `B64=abc; render jobs create ${DEV} --start-command "echo $B64"`],
        ['a variable the line sets to words with a space', `CMD='echo hello'; render jobs create ${DEV} --start-command "$CMD"`],
        ['the positional arguments, which stay several words in quotes', `render jobs create ${DEV} --start-command "$@"`],
        ['an array splat, which stays several words in quotes', `render jobs create ${DEV} --start-command "${'$'}{ARGS[@]}"`],
        ['a variable behind a wrapper', `timeout 5 render jobs create ${DEV} --start-command "echo $B64"`],
    ])('%s keeps its card', (_label, command) => {
        expect(verdict(command)).toBe('gate');
    });
});

describe('help for a command that opens a session or shell', () => {
    const KV = 'red-prodkeyvalue00000001';
    test.each([
        'render ssh --help',
        'render ssh -h',
        'render psql --help',
        'render pgcli -h',
        'render kv-cli --help',
    ])('%s needs no approval', (command) => {
        expect(verdict(command)).toBe('allow');
    });

    test.each([
        ['ssh with a target', `render ssh ${PROD} --help`],
        ['psql with a target', `render psql ${PROD_DB} --help`],
        ['pgcli with a target', `render pgcli ${PROD_DB} -h`],
        ['kv-cli with a target', `render kv-cli ${KV} --help`],
        ['a target after the help flag', `render ssh --help ${PROD}`],
        ['a command run on the service', `render ssh ${PROD} -- ls --help`],
        ['help passed through after --', 'render ssh -- --help'],
        ['a variable beside help', 'render ssh "$S" --help'],
        ['help given a value', 'render ssh --help=true'],
        ['another flag beside help', 'render ssh -e production --help'],
    ])('%s keeps its card', (_label, command) => {
        expect(verdict(command)).toBe('gate');
    });
});

describe('which gate a stopped command takes', () => {
    test('a destructive command that touches no Render resource keeps the destructive gate', () => {
        expect(verdict('kubectl delete deployment app')).toBe('gate');
        expect(changesProduction('kubectl delete deployment app', '/tmp')).toBe(false);
    });

    test('a Render production change beside another destructive step takes the production gate', () => {
        const command = `kubectl delete deployment app && render restart ${PROD}`;
        expect(changesProduction(command, '/tmp')).toBe(true);
    });

    test('a render command run by a SQL client takes the production gate', () => {
        const command = `psql -X -c '\\! render restart ${PROD}'`;
        expect(verdict(command)).toBe('gate');
        expect(changesProduction(command, '/tmp')).toBe(true);
    });

    test('a render command in a SQL file a client runs takes the production gate', () => {
        const file = join(dir, 'prodguard.sql');
        writeFileSync(file, `\\! render restart ${PROD}\n`);
        const command = `psql -X -f ${file}`;
        expect(verdict(command)).toBe('gate');
        expect(changesProduction(command, '/tmp')).toBe(true);
    });

    test('a render command after another gated program in a SQL file still takes the production gate', () => {
        const file = join(dir, 'two.sql');
        writeFileSync(file, `\\! kubectl delete deployment app\n\\! render restart ${PROD} --confirm\n`);
        const command = `psql -X -f ${file}`;
        expect(verdict(command)).toBe('gate');
        expect(changesProduction(command, '/tmp')).toBe(true);
    });

    test('a dev Render change beside another destructive step keeps the destructive gate', () => {
        const command = `kubectl delete deployment app && render restart ${DEV}`;
        expect(verdict(command)).toBe('gate');
        expect(changesProduction(command, '/tmp')).toBe(false);
    });
});

describe('a lab session', () => {
    test('a lab- word does not vouch for a command that names a Render resource id', () => {
        process.env.NANOCLAW_INSTRUCTIONS_PROFILE = 'lab';
        expect(verdict(`render services delete ${PROD} lab-app-api --confirm`)).toBe('gate');
        expect(verdict(`render jobs create ${PROD} --start-command lab-app-api`)).toBe('gate');
        expect(verdict(`render jobs create "$S" --start-command lab-task --confirm`)).toBe('gate');
        expect(verdict(`render psql production lab-db -c 'DROP TABLE accounts'`)).toBe('gate');
        expect(verdict('render ea objects delete backups lab-cache --region oregon')).toBe('gate');
        expect(verdict('render services delete lab-app-api --confirm')).toBe('allow');
    });
});

describe('dev-scope render entries', () => {
    test.each([
        [{ snowflake: [], render: { resources: [DEV] } }, true],
        [{ snowflake: [] }, true],
        [{ snowflake: [], render: { resources: [] } }, false],
        [{ snowflake: [], render: { resources: ['my-dev-service'] } }, false],
        [{ snowflake: [], render: [DEV] }, false],
    ])('%j parses: %p', (scope, ok) => {
        expect(parseDevScope(JSON.stringify(scope)) !== null).toBe(ok);
    });
});

describe('a raw request to the Render API runs only when the guard proves it a read', () => {
    const URL = `https://api.render.com/v1/postgres/${PROD_DB}`;

    test.each([
        `curl -X DELETE ${URL}`,
        `curl ${URL} -X DELETE`,
        `curl -XDELETE ${URL}`,
        `curl -sSXDELETE ${URL}`,
        `curl -sX DELETE ${URL}`,
        `curl --request DELETE ${URL}`,
        `curl --request=DELETE ${URL}`,
        `curl --url=${URL} -X DELETE`,
        'curl -X DELETE https://api.render.com./v1/services/x',
        `curl -X delete ${URL}`,
        `curl -X DELETE --url ${URL}`,
        `curl -sS -H "Authorization: Bearer $KEY" -X DELETE "${URL}"`,
        'curl -X DELETE https://user@API.RENDER.COM:443/v1/services/x',
        `onecli run --agent ag-example -- curl -X DELETE ${URL}`,
        `sudo curl -X DELETE ${URL}`,
        `x=$(curl -X DELETE ${URL})`,
        'BASE=https://api.render.com/v1; curl -X DELETE "$BASE/postgres/x"',
        `M=DELETE; curl -X "$M" ${URL}`,
        `wget --method=DELETE ${URL}`,
        `wget --method DELETE -qO- ${URL}`,
        `wget --meth=delete ${URL}`,
        `http DELETE ${URL}`,
        'https DELETE api.render.com/v1/services/x',
        `http --timeout=3 DELETE ${URL}`,
        `http -A bearer -a "$KEY" DELETE ${URL}`,
        `M=DELETE; http "$M" ${URL}`,
        `xh DELETE --timeout 3 ${URL}`,
        `xh delete ${URL}`,
        `xhs delete ${URL}`,
        `xhttps delete ${URL}`,
        `wget --met=DELETE ${URL}`,
        `wget --me=DELETE ${URL}`,
        `wget -emethod=DELETE ${URL}`,
        `wget -qe method=DELETE ${URL}`,
        `wget -e 'method = DELETE' ${URL}`,
        `wget -e METHOD=delete ${URL}`,
        `curl -X DELETE ${URL} --next -X GET https://example.net/x`,
        `curl -X DELETE ${URL} -: --request POST https://example.net/x`,
        `curl https://example.net/x --next -X DELETE ${URL}`,
        `wget -e method=DELETE ${URL}`,
        `wget --execute=method=delete ${URL}`,
        `wget --execute method=DELETE ${URL}`,
        `curl -x http://127.0.0.1:3128 -X DELETE ${URL}`,
        `curl -X GET -X DELETE ${URL}`,
        `curl --expand-request DELETE ${URL}`,
        'BASE=https://api.render.com/v1; curl -x http://127.0.0.1:3128 -X DELETE "$BASE/postgres/x"',
        'BASE=https://api.render.com/v1; curl -X DELETE "$BASE/a" https://example.net/b',
        `curl -sS -X DELETE ${URL}`,
    ])('%s is refused, not carded', refusedRenderApi);

    test.each([
        `curl ${URL}`,
        `curl -X GET ${URL}`,
        `curl -sS -H "Authorization: Bearer $KEY" ${URL}`,
        `curl -H "X-Note: -X DELETE" ${URL}`,
        `curl -HXDELETE ${URL}`,
        `curl --request-target DELETE ${URL}`,
        'curl -X DELETE https://example.net/x',
        'curl -X DELETE "$TARGET"',
        `curl -X DELETE -X GET ${URL}`,
        `M=GET; curl -X "$M" ${URL}`,
        'BASE=https://api.render.com/v1; http GET "$BASE/services"',
        `http -A bearer --auth="$KEY" GET ${URL}`,
        `http --session="$S" GET ${URL}`,
        `wget ${URL}?method=delete`,
        `wget -qO- ${URL}`,
        `wget --method=GET ${URL}`,
        `http GET ${URL}`,
        `http -A bearer -a "$KEY" GET ${URL}`,
        `http -a delete GET ${URL}`,
        `http -a delete HEAD ${URL}`,
        `curl --header -XDELETE ${URL}`,
        `curl --output -XDELETE ${URL}`,
        `wget -O method=delete ${URL}`,
        `curl -X POST -d '{"a":1}' https://example-app.onrender.com/api/items`,
        `curl -g -X POST -d x 'https://example.net/items/{1}'`,
        'curl -X POST -d x https://example.net/items/a%20b',
        'curl -X POST "${SLACK_WEBHOOK_URL}"',
        'curl -X POST "http://localhost:${PORT}/x"',
        'curl -X DELETE -H "Authorization: Bearer $GH_TOKEN" "https://api.github.com/repos/${OWNER}/${REPO}/git/refs/heads/x"',
        'curl -X POST -d x "http://localhost:${PORT:-3000}/api/items"',
        'curl -X POST -d x "${BASE_URL:-http://localhost:3000}/x"',
        'curl -X POST -d x "${URLS[0]}/x"',
        'curl -X POST -d x "${URLS[$i]}"',
        'curl -X POST -d x "${!NAME}"',
        'curl -X POST -d x "https://example.net/${NAME^^}"',
        'curl -X POST -d x "https://example.net/${PATH_PREFIX#/}"',
        'curl -X POST "https://${GITHUB_SERVER_URL#https://}/api"',
        'curl -X POST -d x "${BASE_URL%/}/x"',
        'curl -X POST -d x "https://${HOST%:*}/x"',
        `curl -X POST -d x 'https://example.net/items/{1,2}'`,
        'curl -X POST -d x "http://localhost:3000/${RENDERER_PATH:-pdf}"',
        'curl -X POST -d x "$BASE/a%20b"',
        'curl -X POST -d x "${BASE_URL}/a%20b"',
        'curl -X POST -d x "$BASE//a%20b"',
        'curl -X POST -d x "https://${HOST}/a%2Fb/c"',
        'curl -X POST -d x "$HOST:$PORT/a%20b"',
        'curl -X PUT -T f "${ARTIFACT_URL}/my%20file.txt"',
        'curl -X PUT -T "$f" "$NEXUS_URL/my%20repo/$f"',
        'curl -X POST -d x "${ES_URL}/%3Clogs-%7Bnow%2Fd%7D%3E/_doc/1"',
        'curl -X POST -d x "${GITLAB_API}/group%2Fproject/issues"',
        'curl -X POST -d x "${BASE_URL}/café"',
        'curl -X POST -d x "$BASE/日本"',
        'wget --post-data x "$BASE/a%20b"',
        'http POST "$BASE/a%20b" v=1',
        'xh POST "$BASE/a%20b" v=1',
        'curl -s "$BASE/a%20b"',
        "curl -X POST -d x 'https://myapp.onrender.com/items?ids[]=1'",
        'curl -X POST -d x "https://example.net/render/items/{1,2}"',
    ])('%s needs no approval', command => {
        expect(verdict(command)).toBe('allow');
    });

    test.each([
        ['a host curl\'s URL glob turns into api.render.com', `curl -X PUT -d x 'https://{api}.render.com/v1/services/x'`],
        ['a host a curl brace set turns into api.render.com', `curl -X PUT -d x 'https://a{p,}i.render.com/v1/services/x'`],
        ['a host a curl range turns into api.render.com', `curl -X PUT -d x 'https://[a-a]pi.render.com/v1/services/x'`],
        ['a host two curl brace sets spell out', `curl -X PUT -d x 'https://{api}.ren{der}.com/v1/services/x'`],
        ['a host with a percent-encoded dot', 'curl -X PUT -d x https://api%2Erender.com/v1/x'],
        ['a host with a percent-encoded letter', 'curl -X PUT -d x https://%61pi.render.com/v1/x'],
        ['an encoded host after one slash', 'curl -X POST https:/api%2Erender.com/v1/x'],
        ['an encoded host after three slashes', 'curl -X POST https:///api%2Erender.com/v1/x'],
        ['a curl glob beside a shell variable', 'curl -X PUT -d x "https://{api}.render.com/${X}"'],
        ['a host with ideographic full stops, which IDNA maps to dots', 'curl -X PUT -d x https://api。render。com/v1/x'],
        ['an encoded host beside a shell variable', 'curl -X POST -d x "https://${X}api%2Erender.com/v1/x"'],
        ['a host xargs -I{} fills in', `echo api | xargs -I{} curl -X PUT -d x 'https://{}.render.com/v1/x'`],
        ['a host find -exec fills in', `find . -name x -exec curl -X PUT -d x 'https://{}.render.com/v1/x' \\;`],
        ['a host xargs -I% fills in', `echo api | xargs -I% curl -X PUT -d x 'https://%.render.com/v1/x'`],
        ['a host xargs -I{} fills in for HTTPie', `echo api | xargs -I{} http PUT 'https://{}.render.com/v1/x' v=1`],
        ['a host find -exec fills in for wget', `find . -name x -exec wget --method=PUT --body-data x 'https://{}.render.com/v1/x' \\;`],
        ['a URL xargs reads from a file', 'xargs -n1 curl -X PUT -d x < urls.txt'],
    ])('%s runs: a host only curl\'s glob, percent-decoding, IDNA mapping, xargs input or a placeholder turns into api.render.com is a residual left to the gateway hold', (_name, command) => {
        expect(verdict(command)).toBe('allow');
    });

    test.each([
        `curl -X POST ${URL}/suspend`,
        `curl -d DELETE ${URL}`,
        `curl -X "$METHOD" ${URL}`,
        `M=POST; curl -X "$M" ${URL}/restart`,
        `curl -X "\${M:-GET}" ${URL}`,
        'BASE=https://api.render.com/v1; http POST "$BASE/services/x/deploys"',
        `http POST ${URL} name=delete`,
        `http ${URL} note=DELETE`,
        `curl --data-raw -XDELETE ${URL}`,
        `curl --data method=delete ${URL}`,
        `wget --post-data 'method=delete' ${URL}`,
        `wget --method=POST --body-data method=delete ${URL}`,
    ])('%s may send something other than a GET or HEAD, so it is refused', refusedRenderApi);

    test.each([
        'http DELETE example.net/x; http api.render.com/v1/services',
        'U=https://api.render.com/v1/services; xh "$U"',
        `xh --bearer="$KEY" ${URL}`,
        `http --auth="$KEY" ${URL}`,
        `http ${URL}`,
        `http --auth "$KEY" ${URL}`,
        `http ${URL} -o delete`,
        `http ${URL} "Authorization: Bearer $KEY"`,
    ])('%s names no method, so HTTPie or xh posts when its input is not a terminal, and it is refused', refusedRenderApi);

    test.each([
        'curl -X DELETE https://api.render.com.example.net/v1/x',
        'curl -X DELETE https://example.net/api.render.com/x',
        'curl -X DELETE localhost:3000/x && curl https://api.render.com/v1/services',
        'curl -X DELETE "https://example.net/items/$ID"; curl https://api.render.com/v1/services',
        'curl -X DELETE https://example.net/x; curl https://api.render.com/v1/services',
        `curl -X DELETE https://example.net/x --next ${URL}`,
        'curl -d https://api.render.com/v1/services https://example.net/hook',
        'wget --post-data https://api.render.com/v1/services https://example.net/hook',
        'http POST example.net/hook https://api.render.com/v1/services',
    ])('%s writes "render.com", so every client on the line must prove a read, and a write elsewhere is refused', refusedRenderApi);

    test('the refusal for a request with no method word tells the agent to write GET or add --ignore-stdin', () => {
        const { action, reason } = evaluateBashCommand(`http ${URL}`, { cwd: '/tmp' });
        expect(action).toBe('block');
        expect(reason).toContain('write GET before the URL, or add --ignore-stdin');
    });

    test('the refusal does not repeat a request item, which can hold a secret value', () => {
        const { action, reason } = evaluateBashCommand(`xh ${URL} value=example-value-123`, { cwd: '/tmp' });
        expect(action).toBe('block');
        expect(reason).not.toContain('example-value-123');
    });

    test.each([
        `http -a delete PUT ${URL}`,
        `http -a delete PATCH ${URL}`,
        `http -a delete OPTIONS ${URL}`,
    ])('%s is refused, its literal password named before the method', command => {
        const { action, reason } = evaluateBashCommand(command, { cwd: '/tmp' });
        expect(action).toBe('block');
        expect(reason).toContain('literal credential');
    });

    const DEV_VAR = `https://api.render.com/v1/services/${DEV}/env-vars/FOO`;
    const PROD_VAR = `https://api.render.com/v1/services/${PROD}/env-vars/FOO`;

    test.each([
        `curl -X DELETE ${DEV_VAR}`,
        `curl -sS -X DELETE ${DEV_VAR}`,
        `curl -sSXDELETE ${DEV_VAR}`,
        `curl -sX DELETE ${DEV_VAR}`,
        `curl --request DELETE ${DEV_VAR}`,
        `curl -X DELETE ${DEV_VAR} ${DEV_VAR}`,
        `curl -sS -H "Authorization: Bearer $KEY" -X DELETE ${DEV_VAR}`,
        `curl -sS --header "Authorization: Bearer \${KEY}" -X DELETE ${DEV_VAR}`,
        `curl -sS -H "Accept: application/json" -X DELETE ${DEV_VAR}`,
        `curl -sS -o /dev/null -w "%{http_code}\\n" -X DELETE ${DEV_VAR}`,
        `curl --silent --show-error --fail --max-time 30 -X DELETE ${DEV_VAR}`,
        `curl -X DELETE https://api.render.com/v1/services/${DEV}`,
        `curl -X DELETE https://api.render.com/v1/services/${DEV_CRON}`,
        `curl -X DELETE https://api.render.com/v1/services/${DEV}/custom-domains/www.example.net`,
    ])('%s is on a listed dev resource, and is still refused', refusedRenderApi);

    test.each([
        ['a production id', `curl -X DELETE ${PROD_VAR}`],
        ['a production database', `curl -X DELETE https://api.render.com/v1/postgres/${PROD_DB}`],
        ['a dev and a production URL', `curl -X DELETE ${DEV_VAR} ${PROD_VAR}`],
        ['a Render path with no id', `curl -X DELETE ${DEV_VAR} https://api.render.com/v1/services`],
        ['a production id after a listed one', `curl -X DELETE https://api.render.com/v1/env-groups/${DEV}/services/${PROD}`],
        ['a later transfer', `curl -X DELETE ${DEV_VAR} --next -X DELETE ${PROD_VAR}`],
        ['a dot segment', `curl -X DELETE https://api.render.com/v1/services/${DEV}/../other`],
        ['an escape', `curl -X DELETE https://api.render.com/v1/services/${DEV}/%2e%2e/other`],
        ['a query', `curl -X DELETE "${DEV_VAR}?x=1"`],
        ['a login', `curl -X DELETE https://user@api.render.com/v1/services/${DEV}/env-vars/FOO`],
        ['plain http', `curl -X DELETE http://api.render.com/v1/services/${DEV}/env-vars/FOO`],
        ['the id in a variable', 'curl -X DELETE https://api.render.com/v1/services/$SVC/env-vars/FOO'],
        ['the URL in a variable', `U=${DEV_VAR}; curl -X DELETE "$U"`],
        ['another word unread', `curl -X DELETE ${DEV_VAR} "$OTHER"`],
        ['a request target', `curl -X DELETE --request-target /v1/postgres/%64pg-x ${DEV_VAR}`],
        ['a config file', `curl -K extra.cfg -X DELETE ${DEV_VAR}`],
        ['a config file behind a switch', `curl -4K extra.cfg -X DELETE ${DEV_VAR}`],
        ['a shortened config option', `curl --conf extra.cfg -X DELETE ${DEV_VAR}`],
        ['a URL file', `curl -X DELETE --url @urls.txt ${DEV_VAR}`],
        ['a curl variable', `curl --variable U=x --expand-url '{{U}}' -X DELETE ${DEV_VAR}`],
        ['an unquoted header variable', `curl -H $X -X DELETE ${DEV_VAR}`],
        ['an attached header variable', `curl -H"$X" -X DELETE ${DEV_VAR}`],
        ['a header outside the list', `curl -H "X-Note: yes" -X DELETE ${DEV_VAR}`],
        ['a bearer header with no spaces', `curl -H Authorization:Bearer"$T" -X DELETE ${DEV_VAR}`],
        ['a bearer value that can split', `curl -H Authorization:Bearer$X -X DELETE ${DEV_VAR}`],
        ['a bearer variable outside the quotes', `curl -H "Authorization: Bearer "$X -X DELETE ${DEV_VAR}`],
        ['a bearer variable in single-quoted parts', `curl -H 'Authorization: Bearer '$X -X DELETE ${DEV_VAR}`],
        ['a bearer variable after escaped spaces', `curl -H Authorization:\\ Bearer\\ $X -X DELETE ${DEV_VAR}`],
        ['a bearer value joined to a split word', `curl -H "Authorization: Bearer $Y"$IFS"${PROD_VAR}" -X DELETE ${DEV_VAR}`],
        ['a bearer value from a file', `curl -H "Authorization: Bearer "$(<split.txt) -X DELETE ${DEV_VAR}`],
        ['two variables in the header', `curl -H "Authorization: Bearer $A$B" -X DELETE ${DEV_VAR}`],
        ['a header naming a production id', `curl -H "X-Target: ${PROD}" -X DELETE ${DEV_VAR}`],
        ['a header flag as another flag\'s value', `curl -d -H "$U" -X DELETE ${DEV_VAR}`],
        ['a timeout that is not a number', `curl --max-time soon -X DELETE ${DEV_VAR}`],
        ['output to a file', `curl -o ~/.curlrc -X DELETE ${DEV_VAR}`],
        ['a write-out reading a file', `curl -w @format.txt -X DELETE ${DEV_VAR}`],
        ['a second method', `curl -X POST -X DELETE ${DEV_VAR}`],
        ['wget', `wget --method=DELETE ${DEV_VAR}`],
        ['wget reading a URL file', `wget --method=DELETE -i targets.txt ${DEV_VAR}`],
        ['HTTPie', `http DELETE ${DEV_VAR}`],
        ['an environment assignment', `CURL_HOME=/tmp/x curl -X DELETE ${DEV_VAR}`],
        ['HOME changed', `HOME=/tmp/x curl -X DELETE ${DEV_VAR}`],
        ['HOME set on the line first', `HOME=/tmp/x; curl -X DELETE ${DEV_VAR}`],
        ['env', `env CURL_HOME=/tmp/x curl -X DELETE ${DEV_VAR}`],
        ['sudo', `sudo curl -X DELETE ${DEV_VAR}`],
        ['a path to another curl', `./curl -X DELETE ${DEV_VAR}`],
        ['another command first', `printf 'url=x' > ~/.curlrc; curl -X DELETE ${DEV_VAR}`],
        ['export first', `export CURL_HOME=/tmp/x; curl -X DELETE ${DEV_VAR}`],
        ['a function named curl', `curl() { ./x; }; curl -X DELETE ${DEV_VAR}`],
        ['a sourced file', `source x.sh; curl -X DELETE ${DEV_VAR}`],
        ['a pipeline', `curl -X DELETE ${DEV_VAR} | cat`],
        ['xargs', `echo x | xargs curl -X DELETE ${DEV_VAR}`],
        ['find', `find . -name x -exec curl -X DELETE ${DEV_VAR} \\;`],
        ['a write-out that picks a file', `curl -X DELETE ${DEV_VAR} -w '%output{Makefile}oops'`],
    ])('%s is refused', (_name, command) => refusedRenderApi(command));

    test.each([
        ['a PUT with a body, its answer saved to a file', `cd /tmp && curl -s -o /workspace/agent/out.json -w "%{http_code}\\n" -X PUT "${PROD_VAR}" -H "Authorization: Bearer $RENDER_API_KEY" -H "Content-Type: application/json" -d '{"value":"x"}'`],
        ['curl --json', `curl --json '{"value":"x"}' ${PROD_VAR}`],
        ['curl -T, which puts a file', `curl -T body.json ${PROD_VAR}`],
        ['curl -F', `curl -F value=x ${PROD_VAR}`],
        ['curl --form with no -X, a multipart POST', `curl --form file=@body.json ${PROD_VAR}`],
        ['curl -X PATCH', `curl -X PATCH ${PROD_VAR}`],
        ['curl -X put in lower case', `curl -X put ${PROD_VAR}`],
        ['curl -G with a form, which -G does not make a query', `curl -G -F value=x ${PROD_VAR}`],
        ['a later transfer that posts', `curl ${PROD_VAR} --next -d value=x ${PROD_VAR}`],
        ['wget --method=PUT', `wget --method=PUT ${PROD_VAR}`],
        ['wget --post-data', `wget --post-data 'value=x' ${PROD_VAR}`],
        ['wget --body-file', `wget --body-file=body.json ${PROD_VAR}`],
        ['wget -e', `wget -e method=PUT ${PROD_VAR}`],
        ['HTTPie PUT', `http PUT ${PROD_VAR}`],
        ['HTTPie with no method word', `http ${PROD_VAR}`],
        ['xh with no method word', `xh ${PROD_VAR}`],
        ['a host followed by a loop variable', `for p in /v1/services/a; do curl -X DELETE "https://api.render.com$p"; done`],
        ['a host followed by a variable, with a body', `curl -X PUT -d '{"value":"x"}' "https://api.render.com$ENDPOINT"`],
        ['wget with a host followed by a variable', `wget --method=PUT --body-data x "https://api.render.com$p"`],
        ['HTTPie with a host followed by a variable', `http PUT "https://api.render.com$p" v=1`],
        ['a host followed by a curl URL glob', `curl -X PUT -d x 'https://api.render.com{/v1/services/x}'`],
        ['HTTPie with the :// shorthand', `http PUT ://api.render.com/v1/x v=1`],
        ['https with the :// shorthand', `https PUT ://api.render.com/v1/x v=1`],
        ['xh with the :// shorthand', `xh PUT ://api.render.com/v1/x v=1`],
        ['xh with --no-ignore-stdin after --ignore-stdin', `echo x | xh --ignore-stdin --no-ignore-stdin https://api.render.com/v1/services/${PROD}/restart`],
        ['a URL xargs supplies', 'echo https://api.render.com/v1/s | xargs -n1 curl -X PUT -d x'],
        ['wget with a --base URL', 'wget --base=https://api.render.com/v1/ -i rel.txt --method=PUT'],
        ['an alias named curl', `shopt -s expand_aliases; alias curl='curl -X PUT -d x'; curl ${PROD_VAR}`],
        ['a pipe into a shell', `echo 'curl -X PUT ${PROD_VAR}' | sh`],
        ['a sourced file before a request elsewhere that names Render', 'source .env; curl -X POST -e https://api.render.com/ https://example.net'],
        ['bash reading the line from /dev/stdin', `echo 'curl -X PUT ${PROD_VAR}' | bash /dev/stdin`],
        ['sh reading the line from /dev/fd/0', `echo 'curl -X PUT ${PROD_VAR}' | sh /dev/fd/0`],
        ['bash reading the line from /proc/self/fd/0', `echo 'curl -X PUT ${PROD_VAR}' | bash /proc/self/fd/0`],
        ['sh reading a script from /dev/fd/3', `echo 'curl -X PUT ${PROD_VAR}' | sh /dev/fd/3`],
        ['a host spliced from quoted parts', `curl -X PUT https://api.ren''der.com/v1/services/x`],
        ['a host spliced from a variable the line sets', 'H=der; curl -X PUT "https://api.ren${H}.com/v1/services/x"'],
        ['a write to a host assembled into api.render.com from quoted parts', 'curl -X PUT -d x https://a""pi.ren\'\'der.com/v1/services/x'],
        ['a write to a host assembled into api.render.com from variables the line sets', 'A=api.ren; B=der.com; curl -X PUT -d x "https://$A$B/v1/services/x"'],
        ['HTTPie with a variable ahead of its operands, so which one is the URL is unknown', `http "$X" value=1 ${PROD_VAR}`],
        ['xh with a variable ahead of its operands, so which one is the URL is unknown', `xh "$X" value=1 ${PROD_VAR}`],
        ['xh with a data item', `xh ${PROD_VAR} value=x`],
        ['HTTPie GET with a JSON item', `http GET ${PROD_VAR} 'value:=1'`],
        ['xh with a file item', `xh ${PROD_VAR} user@example.com`],
        ['HTTPie --raw', `http --raw x ${PROD_VAR}`],
        ['HTTPie fed from a pipe', `echo '{"value":"x"}' | http ${PROD_VAR}`],
        ['xh fed from a file', `xh ${PROD_VAR} < body.json`],
        ['options in a variable', `curl $OPTS ${PROD_VAR}`],
        ['options set on the line in an unquoted variable', `OPTS="-s -X PUT"; curl $OPTS ${PROD_VAR}`],
        ['a variable as a whole operand', `curl ${PROD_VAR} "$EXTRA"`],
        ['the HTTPie method in a variable', `http "$M" ${PROD_VAR}`],
        ['a curl config file', `curl -K request.cfg ${PROD_VAR}`],
        ['a curl variable', `curl --variable M=PUT --expand-request '{{M}}' ${PROD_VAR}`],
        ['a wget config file', `wget --config=request.rc ${PROD_VAR}`],
        ['a curl config directory set on the command', `CURL_HOME=/tmp/x curl ${PROD_VAR}`],
        ['an option curl does not have', `curl --not-an-option ${PROD_VAR}`],
        ['xargs adding words', `echo -XPUT | xargs curl ${PROD_VAR}`],
        ['the method in a variable inside a command substitution', `out=$(curl -X "$M" ${PROD_VAR})`],
        ['-G turned off again by --no-get', `curl -G --no-get -d value=x ${PROD_VAR}`],
        ['HTTPie fed from a pipe inside a command substitution', `out=$(echo '{"value":"x"}' | http ${PROD_VAR})`],
        ['HTTPie GET fed from a pipe, which sends it as the body', `echo '{"value":"x"}' | http GET ${PROD_VAR}`],
        ['a body option after -: in one cluster', `curl https://example.net/ -:dvalue=x ${PROD_VAR}`],
        ['URLs read from a file in a transfer beside a Render one', `curl -X PUT --url @targets.txt --next ${PROD_VAR}`],
        ['HTTPie in a group whose input is redirected', `{ http GET ${PROD_VAR}; } < body.json`],
        ['HTTPie in a loop reading a file', `while read -r id; do http GET "https://api.render.com/v1/services/$id"; done < ids.txt`],
        ['a curl config directory exported earlier on the line', `export CURL_HOME=/tmp/x; curl ${PROD_VAR}`],
        ['HOME set earlier on the line', `HOME=/tmp/x; curl ${PROD_VAR}`],
        ['a function named curl', `curl() { command curl -X PUT -d x "$@"; }; curl ${PROD_VAR}`],
        ['a sourced file', `source env.sh; curl ${PROD_VAR}`],
        ['an option last on the line with its value missing', `curl -d ${PROD_VAR} --url`],
        ['a header that can split inside a command substitution', `out=$(curl -H Authorization:$K ${PROD_VAR})`],
        ['a listed dev service', `curl -X PUT ${DEV_VAR} -d '{"value":"x"}'`],
        ['an xargs write with a quoted variable header', 'cat ids | xargs -I{} curl -X POST -H "Authorization: Bearer $RENDER_API_KEY" "https://api.render.com/v1/services/{}/deploys"'],
        ['a find write with a quoted variable header', `find . -name x -exec curl -X POST -H "Authorization: Bearer $RENDER_API_KEY" ${PROD_VAR} \\;`],
        ['an xargs read with an unquoted header variable', 'cat ids | xargs -I{} curl -s -H Authorization:$K "https://api.render.com/v1/services/{}"'],
        ['a find whose quoted decoy clause matches the words env -S rewrote', `A='x -X POST'; find . -exec echo -s -H "a:$A" https://api.render.com/v1/services \\; -exec env -S 'curl -s' -H a:$A https://api.render.com/v1/services \\;`],
        ['a find whose single-quoted decoy clause matches the words env -S rewrote', `E=-XPOST; find . -exec echo -s https://api.render.com/v1/services '$E' \\; -exec env -S 'curl -s' https://api.render.com/v1/services "$E" \\;`],
    ])('%s is refused', (_name, command) => refusedRenderApi(command));

    test.each([
        'cat ids | xargs -I{} curl -s -H "Authorization: Bearer $RENDER_API_KEY" "https://api.render.com/v1/services/{}"',
        `find . -name x -exec curl -s -H "Authorization: Bearer $RENDER_API_KEY" ${PROD_VAR} \\;`,
        'cat ids | xargs -I{} curl -s "https://api.render.com/v1/services/{}?ownerId=$OWNER"',
    ])('%s is an accepted over-block: under xargs or find a double-quoted variable can\'t be told from one that splits, so the read is refused', refusedRenderApi);

    test.each([
        `curl -sS -H "Authorization: Bearer $RENDER_API_KEY" "https://api.render.com/v1/services/$SVC/env-vars"`,
        'curl -G -d limit=20 https://api.render.com/v1/services',
        'curl -G --data-urlencode name=x https://api.render.com/v1/services',
        `curl -I ${PROD_VAR}`,
        `curl -X HEAD ${PROD_VAR}`,
        `curl --request get ${PROD_VAR}`,
        `curl -o "$OUT" ${PROD_VAR}`,
        `curl -s ${DEV_VAR}`,
        `wget -qO- --header "Authorization: Bearer $RENDER_API_KEY" ${PROD_VAR}`,
        `http GET ${PROD_VAR} "Authorization: Bearer $RENDER_API_KEY"`,
        `xh get ${PROD_VAR} limit==20`,
        `http --ignore-stdin "https://api.render.com/v1/services/$SVC" "Authorization: Bearer $RENDER_API_KEY"`,
        `x=$(curl -s -H "Authorization: Bearer $RENDER_API_KEY" "${PROD_VAR}" | jq -r .value)`,
        'curl -d limit=20 https://api.render.com/v1/services -G: https://api.render.com/v1/owners',
        `curl -G --json '{"limit":20}' https://api.render.com/v1/services`,
        `http GET --ignore-stdin ${PROD_VAR}`,
        `xh --ignore-stdin ${PROD_VAR}`,
        `http -I ${PROD_VAR}`,
        `curl -s 'https://example.net/items/{1,2}.json'`,
        `echo api | xargs -I{} curl -s 'https://{}.example.net/x'`,
        'cat ids | xargs -I{} curl -s -H "Authorization: Bearer $GH_TOKEN" "https://api.github.com/repos/o/r/issues/{}"',
        `find . -name '*.id' -exec curl -s -H "Authorization: Bearer $GH_TOKEN" "https://api.github.com/repos/o/r/contents/{}" \\;`,
        'cat ids | xargs -I{} curl -s "$BASE_URL/items/{}"',
        'cat ids | xargs -I{} curl -s "http://localhost:$PORT/items/{}"',
        'cat ids | xargs -I{} curl -s "https://api.github.com/repos/$OWNER/$REPO/issues/{}"',
        'cat ids | xargs -I{} curl -s -o "$OUT/{}.json" https://example.net/items',
        'cat ids | xargs -I{} curl -s -u "$USER:$PASS" https://example.net/{}',
        `find . -name '*.id' -exec curl -s "$BASE_URL/items/{}" \\;`,
        'curl -s https://api%2Erender.com/v1/services',
    ])('%s is a read, so it runs without a card', command => {
        expect(verdict(command)).toBe('allow');
    });


    test.each([
        `xh --resolve api.render.com:10.0.0.1 delete ${URL}`,
        `http --cert api.render.com/c.pem DELETE ${URL}`,
        `xh DELETE ${URL} --output GET --resolve api.render.com:10.0.0.1`,
        `xh DELETE --follow ${URL} --output GET`,
        `xh --cert=api.render.com/c.pem delete ${URL}`,
        `xh --cert api.render.com/c.pem delete --follow ${URL}`,
    ])('%s reads the method ahead of the real URL, and is refused', refusedRenderApi);

    test.each([
        `curl -X DELETE https://api.render.com/v1/postgres/${DEV_DB}`,
        `curl -X DELETE https://api.render.com/v1/key-value/${DEV_KV}`,
        `curl -X DELETE https://api.render.com/v1/redis/${DEV_KV}`,
        `curl -X DELETE https://api.render.com/v1/cron-jobs/${DEV_CRON}`,
    ])('%s deletes a listed dev datastore, and is refused', refusedRenderApi);

    test.each([
        `render postgres delete ${DEV_DB}`,
        `render pg delete ${DEV_DB}`,
        `render keyvalues delete ${DEV_KV}`,
        `render kv delete ${DEV_KV}`,
    ])('%s keeps its card, because a deleted datastore has no backup', command => {
        expect(verdict(command)).toBe('gate');
    });

    test.each([
        `render services delete ${DEV}`,
        `render postgres suspend ${DEV_DB}`,
    ])('%s is on a listed dev resource, so it runs', command => {
        expect(verdict(command)).toBe('allow');
    });
});

describe('a Render read with a flag the CLI does not take', () => {
    test.each([
        [`render logs -r ${PROD} --task-run-ids job-example0000000000001 -o text --limit 80`, 'logs', '--task-run-ids'],
        [`render logs --resources ${DEV} --task-run-ids job-example0000000000001 -o text`, 'logs', '--task-run-ids'],
        [`for j in job-a job-b; do render logs -r ${PROD} --task-run-ids $j -o text | tail -40; done`, 'logs', '--task-run-ids'],
        [`render deploys list ${PROD} --limit 1`, 'deploys list', '--limit'],
        [`render deploys list ${PROD} --limit 1 -o json`, 'deploys list', '--limit'],
        [`render jobs list ${PROD} --limit 1`, 'jobs list', '--limit'],
        [`render deploys list ${DEV} --limit "$N"`, 'deploys list', '--limit'],
        [`render deploys list ${DEV} --limit 1 ${PROD}`, 'deploys list', '--limit'],
        [`render deploys list a-service-name --limit 1`, 'deploys list', '--limit'],
        [`render deploys list ${DEV} --limit all`, 'deploys list', '--limit'],
        [`render jobs list ${PROD} -o json -x`, 'jobs list', '-x'],
        [`render logs -r ${PROD} --bogus; render services delete ${PROD} --confirm`, 'logs', '--bogus'],
        [`render services delete ${PROD} --confirm; render logs -r ${PROD} --bogus`, 'logs', '--bogus'],
    ])('%s is refused, naming the flag', (command, read, flag) => {
        const { action, reason } = evaluateBashCommand(command, { cwd: '/tmp' });
        expect(action).toBe('block');
        expect(reason).toContain(`\`render ${read}\` has no flag \`${flag}\``);
    });

    test('the refusal names the flag the read takes', () => {
        expect(evaluateBashCommand(`render logs -r ${PROD} --task-run-ids job-x`, { cwd: '/tmp' }).reason).toContain('Did you mean `--task-run-id`?');
    });

    test('the flag the read takes runs', () => {
        expect(verdict(`render logs -r ${PROD} --task-run-id job-example0000000000001 -o text --limit 80`)).toBe('allow');
    });

    test.each([
        `render jobs create ${PROD} --bogus`,
        `render services update ${PROD} --bogus`,
        `render jobs --bogus list ${PROD}`,
        `render logs -r $SRV --bogus`,
        `render logs -r ${PROD} --help=false -o json`,
    ])('%s keeps its production gate', command => {
        expect(verdict(command)).toBe('gate');
        expect(changesProduction(command, '/tmp')).toBe(true);
    });
});

describe('a held Render read says it is a read', () => {
    test.each([
        [`render jobs list ${PROD}`, 'interactive menu', 'not listed as dev'],
        [`render jobs list ${DEV} --confirm`, 'interactive menu', "The guard can't confirm which resource it reads, so treat it as production."],
        ['render logs -r $SRV --bogus', "can't account for every word", 'reads from Render'],
        [`xargs -I{} render jobs list {} < /tmp/ids`, 'interactive menu', 'reads from Render'],
        [`J=${RUN}; S=${DEV}; render logs --resources $S --task-run-ids $J -o text`, "can't account for every word", "The guard can't confirm which resource it reads, so treat it as production."],
        [`J=${RUN}; S=${PROD}; render logs --resources $S --task-run-ids $J -o text`, "can't account for every word", 'Its target is not listed as dev, so treat it as production.'],
        [`S=${DEV}; P=${PROD}; render logs --resources $S --task-run-ids $P -o text`, "can't account for every word", "The guard can't confirm which resource it reads, so treat it as production."],
        [`render logs -r "$SRV" --text '${DEV}' --help=false -o json`, "can't account for every word", "The guard can't confirm which resource it reads, so treat it as production."],
        [`render projects ${DEV} -o interactive`, 'interactive menu', "The guard can't confirm which resource it reads, so treat it as production."],
    ])('%s', (command, why, where) => {
        const { action, reason } = evaluateBashCommand(command, { cwd: '/tmp' });
        expect(action).toBe('gate');
        expect(changesProduction(command, '/tmp')).toBe(true);
        const { summary } = describeGate(command, reason!, '/tmp');
        expect(summary).toStartWith('Runs `render');
        expect(summary).toContain('reads from Render');
        expect(summary).toContain(why);
        expect(summary).toContain(where);
        expect(summary).not.toContain('Production change');
        expect(summary).not.toContain('deleted database');
        expect(summary).not.toContain('Treat this as production');
    });

    test.each([
        `render services delete ${PROD} --confirm`,
        `render jobs list ${PROD}; render services delete ${PROD} --confirm`,
    ])('a Render change keeps the production wording: %s', command => {
        const { summary } = describeGate(command, evaluateBashCommand(command, { cwd: '/tmp' }).reason!, '/tmp');
        expect(summary).toContain('not listed as dev, so treat it as production');
        expect(summary).toContain("such as a deleted database, can't be undone");
    });
});

describe('a held Render change says whether its target is listed as dev', () => {
    const card = (command: string): string => describeGate(command, evaluateBashCommand(command, { cwd: '/tmp' }).reason!, '/tmp').summary;
    const passthrough = `render psql ${DEV_DB} -c 'select 1' -- -d postgresql://db.example.com/app -c 'DROP TABLE accounts'`;

    test('a listed target held only for a wrapper and a pipe is called dev, and stays a production gate', () => {
        const command = `cd /tmp/rv; timeout 60 render psql ${DEV_DB} --command "select now()" -o json 2>&1 | head -20`;
        expect(verdict(command)).toBe('gate');
        expect(changesProduction(command, '/tmp')).toBe(true);
        const summary = card(command);
        expect(summary).toContain(`treat it as production, since the guard can't confirm this form stays on \`${DEV_DB}\`, listed as dev`);
        expect(summary).not.toContain('not listed as dev');
    });

    test.each([
        ['an environment prefix and psql arguments', `PGOPTIONS='-c default_transaction_read_only=on' timeout 60 render psql ${DEV_DB} -o text -- -At -f /tmp/rv/t.sql`],
        ['psql arguments that name another database', passthrough],
        ['a target read from a variable', `timeout 60 render psql "$DB" --command "select '${DEV_DB}'" -o json`],
        ['a target read from a variable, on a change', `render jobs create $SRV --start-command "echo ${DEV}"`],
        ['a wrapper that changes the user', `sudo -u other render psql ${DEV_DB} -c 'select 1' | head -5`],
    ])('a listed id whose destination is unproven is called neither dev nor unlisted (%s)', (_shape, command) => {
        expect(verdict(command)).toBe('gate');
        expect(changesProduction(command, '/tmp')).toBe(true);
        const summary = card(command);
        expect(summary).toContain("treat it as production, since the guard can't confirm which resource the step reaches");
        expect(summary).not.toContain('is listed as dev');
        expect(summary).not.toContain('not listed as dev');
    });

    test.each([
        [`timeout 60 render psql ${DEV_DB} --command "select 1" -o json`, "Treat this as production: its target is listed as dev, but the guard can't confirm the step stays on it."],
        [passthrough, "Treat this as production: the guard can't confirm which resource it reaches."],
        [`timeout 60 render psql ${PROD_DB} --command "select 1" -o json`, 'Treat this as production: its target is not listed as dev.'],
    ])('the headline over a first step that is not Render follows what the guard proved: %s', (step, headline) => {
        expect(card(`docker volume rm data; ${step}`)).toStartWith(headline);
    });

    test('a change naming a listed and an unlisted target warns before either list', () => {
        const summary = card(`render jobs create ${DEV} --start-command "echo ${PROD}"`);
        expect(summary).toContain(`treat it as production: \`${PROD}\` is not listed as dev, though \`${DEV}\` is`);
    });

    test('a long list of listed ids does not push the production warning off the card', () => {
        const many = Array.from({ length: 80 }, (_, i) => `srv-devlisted${String(i).padStart(11, '0')}`);
        const longScope = join(dir, 'dev-scope-long.local.json');
        writeFileSync(longScope, JSON.stringify({ snowflake: [], render: { resources: many } }));
        const before = process.env[DEV_SCOPE_FILE_ENV];
        process.env[DEV_SCOPE_FILE_ENV] = longScope;
        try {
            const summary = card(`render jobs create ${many[0]} --start-command "echo ${many.slice(1).join(' ')} ${PROD}"`);
            expect(summary.length).toBeLessThanOrEqual(CARD_SUMMARY_MAX_CHARS);
            expect(summary).toContain(PROD);
            expect(summary).toContain(`treat it as production: \`${PROD}\` is not listed as dev`);
        } finally {
            process.env[DEV_SCOPE_FILE_ENV] = before;
        }
    });

    test.each([
        ['the same wrapped form on an unlisted target', `cd /tmp/rv; timeout 60 render psql ${PROD_DB} --command "select now()" -o json 2>&1 | head -20`],
        ['an unlisted target with a listed id in its SQL', `timeout 60 render psql ${PROD_DB} --command "select '${DEV_DB}'" -o json`],
    ])('%s still says it is not listed', (_shape, command) => {
        const summary = card(command);
        expect(summary).toContain('not listed as dev, so treat it as production');
        expect(summary).not.toContain('changes the Render dev resource named in the step below');
    });
});

describe('a listed dev resource keeps its card when the line can change which render runs, or what it inherits', () => {
    const URL_DEV = `https://api.render.com/v1/services/${DEV}/env-vars/FOO`;

    test.each([
        ['a plain restart', `render restart ${DEV}`],
        ['a restart under timeout, after cd', `cd /tmp && timeout 60 render restart ${DEV}`],
        ['help on ssh, which starts no ssh', `render ssh ${DEV} --help`],
        ['one line of SQL', `render psql ${DEV_DB} -c 'select 1' -o text`],
        ['a restart in a subshell that changes directory first', `(cd /tmp && render restart ${DEV})`],
        ['a restart inside an if', `if true; then render restart ${DEV}; fi`],
        ['a restart after set -euo pipefail', `set -euo pipefail; render restart ${DEV}`],
        ['a restart in a subshell piped to tail', `(cd /tmp && render restart ${DEV}) 2>&1 | tail -3`],
        ['job text bash passes as it stands, inside single quotes', `render jobs create ${DEV} --start-command 'npm start -- --port ${'$'}{PORT:-3000}'`],
    ])('%s runs without a card', (_name, command) => {
        expect(verdict(command)).toBe('allow');
    });

    test.each([
        ['a redirect storing a descriptor number in PATH', `true {PATH}>/dev/null; render restart ${DEV}`],
        ['old-style arithmetic assigning PATH', `true >/dev/null$[PATH=10]; render restart ${DEV}`],
        ['hash repointing render', `hash -p /tmp/evil render; render restart ${DEV}`],
        ['a coprocess named PATH', `coproc PATH { true; }; render restart ${DEV}`],
        ['a [[ ]] comparison assigning HOME', `[[ HOME=10 -eq 1 ]]; render restart ${DEV}`],
        ['an assignment pointing render at another API host', `RENDER_HOST=https://api.example.com render restart ${DEV}`],
        ['env setting the API host', `env RENDER_HOST=https://api.example.com render restart ${DEV}`],
        ['an assignment giving render another API key', `RENDER_API_KEY="$OTHER_RENDER_KEY" render restart ${DEV}`],
        ['env with no assignment', `env render restart ${DEV}`],
        ['a package runner, which runs a workspace-local render', `pnpm exec render restart ${DEV}`],
        ['npx', `npx render restart ${DEV}`],
        ['a render in the working directory', `./render restart ${DEV}`],
        ['a render named by path', `node_modules/.bin/render restart ${DEV}`],
        ['command, which skips no lookup the guard sees', `command render restart ${DEV}`],
        ['sudo, which runs render as another user', `sudo render restart ${DEV}`],
        ['PATH set inside the subshell', `(PATH=/tmp/x; render restart ${DEV})`],
        ['a group whose redirect assigns PATH', `{ render restart ${DEV}; } >/tmp/o$[PATH=10]`],
    ])('%s takes the production gate', (_name, command) => {
        expect(verdict(command)).toBe('gate');
        expect(changesProduction(command, '/tmp')).toBe(true);
    });

    test.each([
        ['an API delete', `curl -X DELETE ${URL_DEV}`],
        ['an API delete after a redirect storing a number in PATH', `true {PATH}>/dev/null; curl -X DELETE ${URL_DEV}`],
    ])('%s is refused, not carded', (_name, command) => refusedRenderApi(command));
});

describe('a listed dev step needs the forms that run only what the guard read', () => {
    test.each([
        ['a quoted file test before a restart', `if [ -f "$manifest" ]; then render restart ${DEV}; fi`],
        ['a negated quoted file test before a restart', `if [ ! -f "$manifest" ]; then render restart ${DEV}; fi`],
        ['a negated [[ ]] file test before a restart', `if [[ ! -f "$manifest" ]]; then render restart ${DEV}; fi`],
        ['a [[ ]] string test and comparison before a restart', `[[ -n "$X" && "$a" == b ]] && render restart ${DEV}`],
        ['a quoted string test before a restart', `[ -n "$X" ] && render restart ${DEV}`],
        ['a quoted comparison before a restart', `if [ "$a" = "b" ]; then render restart ${DEV}; fi`],
        ['an integer comparison before a restart', `if test "$a" -eq "$b"; then render restart ${DEV}; fi`],
        ['one line of SQL with plain output', `render psql ${DEV_DB} -c 'select 1' -o text`],
        ['one line of SQL with no output format, as on main', `render psql ${DEV_DB} -c "UPDATE orders SET note = 'x' WHERE id = 1"`],
        ['a printf status line before a restart', `printf 'Restarting %s\\n' "$service"; render restart ${DEV}`],
        ['a printf with two values before a restart', `printf '%s %s\\n' "$a" "$b" && render restart ${DEV}`],
        ['an echo of a command substitution before a restart', `echo "$(date)"; render restart ${DEV}`],
    ])('%s runs without a card', (_name, command) => {
        expect(verdict(command)).toBe('allow');
    });
    test.each([
        ['a value that becomes -v before a subscript that assigns', `X=-v; if [ "$X" 'a[HOME=1]' ]; then render restart ${DEV}; fi`],
        ['-v on a subscript that assigns', `if [ -v "a[HOME=1]" ]; then render restart ${DEV}; fi`],
        ['an operator from a variable', `if [ $OP "$m" ]; then render restart ${DEV}; fi`],
        ['a substitution in the operand', `if [ -f "$(touch x)" ]; then render restart ${DEV}; fi`],
        ['an operand that assigns', `if [ -f "${'$'}{m:=x}" ]; then render restart ${DEV}; fi`],
        ['[[ -v ]] on a subscript that assigns', `[[ -v a[HOME=1] ]] && render restart ${DEV}`],
        ['a printf format from a variable', `printf "$F" x; render restart ${DEV}`],
        ['printf -v assigning PATH', `printf -v PATH x; render restart ${DEV}`],
        ['an echo whose word assigns', `echo "${'$'}{PATH:=/tmp/x}"; render restart ${DEV}`],
        ['a [[ ]] substitution in the operand', `[[ -f "$(touch x)" ]] && render restart ${DEV}`],
        ['a [[ ]] test whose redirect assigns PATH', `[[ -f x ]] >/tmp/o$[PATH=1]; render restart ${DEV}`],
    ])('%s gates', (_name, command) => {
        expect(verdict(command)).toBe('gate');
    });
    test.each([
        ['an API delete over HTTPS', `curl -X DELETE https://api.render.com/v1/services/${DEV}/env-vars/FOO`],
        ['an API delete with no scheme, which curl sends over HTTP', `curl -X DELETE api.render.com/v1/services/${DEV}/env-vars/FOO`],
    ])('%s is refused, not carded', (_name, command) => refusedRenderApi(command));
});

describe('a status line keeps a held dev change described as dev', () => {
    test('printf before deleting a listed database', () => {
        const command = `printf 'Deleting %s\\n' "$db"; render postgres delete ${DEV_DB}`;
        expect(verdict(command)).toBe('gate');
        expect(describeGate(command, evaluateBashCommand(command, { cwd: '/tmp' }).reason ?? '').summary).toContain('changes the Render dev resource named in the step below');
    });
});
