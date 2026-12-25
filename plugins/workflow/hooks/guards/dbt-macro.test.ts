import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { DEV_SCOPE_FILE_ENV, describeGate, evaluateBashCommand } from './block-destructive-core';

/**
 * dbt run-operation. A macro's SQL sits in Jinja strings and template text, so the guard hands those to the SQL scanner
 * without rendering anything: a macro that deletes on a target not listed as dev names its statement on the card, any other runs free.
 */

let project = '';
let savedScope: string | undefined;
let savedHome: string | undefined;
const inProject = (command: string) => evaluateBashCommand(command, { cwd: project });

const macro = (name: string, body: string) => `{% macro ${name}(dry_run='false') %}\n${body}\n{% endmacro %}\n`;

beforeAll(() => {
    project = mkdtempSync(join(tmpdir(), 'dbt-macro-test-'));
    writeFileSync(join(project, 'dbt_project.yml'), 'name: example\nprofile: example\n');
    // The profile's targets build in a listed dev database, or in prod.
    const output = (database: string) => `      type: snowflake\n      account: example-acct1\n      database: ${database}\n`;
    // The staged ~/.dbt profiles file: one in the project directory isn't trusted.
    savedHome = process.env.HOME;
    process.env.HOME = join(project, 'home');
    mkdirSync(join(project, 'home', '.dbt'), { recursive: true });
    writeFileSync(join(project, 'home', '.dbt', 'profiles.yml'), `example:\n  target: dev\n  outputs:\n    dev:\n${output('dev_db')}    drops:\n${output('dev_db')}    prod:\n${output('prod_db')}live:\n  target: prod\n  outputs:\n    prod:\n${output('prod_db')}`);
    for (const [name, profile] of [['live', 'live'], ['templated', 'example']]) {
        mkdirSync(join(project, name));
        writeFileSync(join(project, name, 'dbt_project.yml'), `name: ${name}\nprofile: ${profile}\n`);
    }
    writeFileSync(join(project, 'templated', 'profiles.yml'), `live:\n  target: prod\nexample:\n  target: 'dev'\n  outputs:\n    dev:\n${output('dev_db')}      password: "{{ env_var('PW') }}"\n`);
    writeFileSync(join(project, 'dev-scope.local.json'), JSON.stringify({ snowflake: [{ connection: 'example_dev', databases: ['dev_db'], dbtAccounts: ['example-acct1'] }] }));
    savedScope = process.env[DEV_SCOPE_FILE_ENV];
    process.env[DEV_SCOPE_FILE_ENV] = join(project, 'dev-scope.local.json');
    mkdirSync(join(project, 'macros', 'ops'), { recursive: true });
    mkdirSync(join(project, 'dbt_packages', 'pkg', 'macros'), { recursive: true });
    writeFileSync(join(project, 'macros', 'reads.sql'), macro('reads', `{% set r = run_query("select count(*) from s.t") %}{{ log(r) }}`));
    writeFileSync(join(project, 'macros', 'commented.sql'), macro('commented', `{# first check; drop table s.t once this ships #}{% do run_query('select 1') %}`));
    writeFileSync(join(project, 'macros', 'ops', 'drops.sql'), macro('drops', `{% do run_query('DROP TABLE IF EXISTS s.t') %}`));
    writeFileSync(join(project, 'macros', 'deletes.sql'), macro('deletes', `{% set q = run_query("delete from s.t where d < '2020-01-01'") %}`));
    writeFileSync(join(project, 'macros', 'block.sql'), macro('block', `{% set q %}truncate table s.t{% endset %}{% do run_query(q) %}`));
    writeFileSync(join(project, 'macros', 'relation.sql'), macro('relation', `{% do adapter.drop_relation(this) %}`));
    writeFileSync(join(project, 'macros', 'leaves.sql'), macro('leaves', `{% do run_query('drop schema prod_db.core cascade') %}`));
    writeFileSync(join(project, 'macros', 'grants.sql'), macro('grants', `{% do run_query('grant select on table prod_db.core.orders to role analyst') %}`));
    writeFileSync(join(project, 'macros', 'sweep.sql'), macro('sweep', `{% set q %}select 'drop ' || kind || ' ' || name from s.objects{% endset %}{% for c in run_query(q).columns[0].values() %}{% do run_query(c) %}{% endfor %}`));
    writeFileSync(join(project, 'dbt_packages', 'pkg', 'macros', 'tool.sql'), macro('tool', `{% do run_query('select 1') %}`));
    writeFileSync(join(project, 'dbt_packages', 'pkg', 'macros', 'wipe.sql'), macro('wipe', `{% do run_query('drop schema s') %}`));
});

afterAll(() => {
    if (savedHome === undefined) delete process.env.HOME;
    else process.env.HOME = savedHome;
    if (savedScope === undefined) delete process.env[DEV_SCOPE_FILE_ENV];
    else process.env[DEV_SCOPE_FILE_ENV] = savedScope;
    rmSync(project, { recursive: true, force: true });
});

describe('a macro in the project', () => {
    test.each([
        ['a read-only macro', 'dbt run-operation reads'],
        ['a read-only macro with options around it', `dbt -q run-operation reads --target dev --args '{a: 1}' 2>&1 | tail -3`],
        ['a drop that is only a Jinja comment', 'dbt run-operation commented'],
        ['a package macro named with its package', 'dbt run-operation pkg.tool'],
        ['a macro with no file, alone on the line', 'dbt run-operation a_dbt_builtin'],
        ['a macro named through a variable', 'dbt run-operation "$M"'],
        ['an option before a read-only macro', 'dbt run-operation --threads 1 reads'],
        ['a known option whose value matches a macro', 'dbt run-operation reads --target drops'],
    ])('%s runs with no card', (_label, command) => {
        expect(inProject(command).action).toBe('allow');
    });

    test.each([
        ['a macro on the dev target that drops a schema in production', 'dbt run-operation leaves --target dev'],
        ['a macro that gives out access on production', 'dbt run-operation grants --target prod'],
    ])('%s takes a card', (_label, command) => {
        expect(inProject(command).action).toBe('gate');
    });

    test('a read-only macro on a target whose database is not listed as dev runs as on main', () => {
        expect(inProject(`dbt -q run-operation reads --target prod --args '{a: 1}' 2>&1 | tail -3`).action).toBe('allow');
    });

    test.each([
        ['a string passed to run_query', 'dbt run-operation drops --target prod', 'DROP TABLE'],
        ['a filtered delete', 'dbt run-operation deletes --target prod', 'delete'],
        ['a set block', 'dbt run-operation block --target prod', 'truncate'],
        ['an adapter call', 'dbt run-operation relation --target prod', 'adapter.drop_relation'],
        ['a package macro', 'dbt run-operation wipe --target prod', 'drop schema'],
        ['a package macro named with its package', 'dbt run-operation pkg.wipe --target prod', 'drop schema'],
        ['a project named by --project-dir', `cd /tmp && dbt run-operation drops --project-dir PROJECT --target prod`, 'DROP TABLE'],
        ['a switch before the name', 'dbt run-operation --quiet drops --target prod', 'DROP TABLE'],
        ['an unknown option before the name', 'dbt run-operation --future-option on drops --target prod', 'DROP TABLE'],
        ['an option with a value before the name', 'dbt run-operation --threads 1 drops --target prod', 'DROP TABLE'],
        ['a run from a folder inside the project', 'cd PROJECT/macros/ops && dbt run-operation drops --target prod', 'DROP TABLE'],
    ])('%s gates and names what it runs', (_label, command, statement) => {
        const verdict = evaluateBashCommand(command.replace('PROJECT', project), { cwd: project });
        expect(verdict.action).toBe('gate');
        expect((verdict.reason ?? '').toLowerCase()).toContain(statement.toLowerCase());
    });
});

describe('a macro that builds its own drop statements', () => {
    test.each([
        ['yaml form', `dbt run-operation sweep --target prod --args "{dry_run: 'true'}"`],
        ['json form', `dbt run-operation sweep --target prod --args '{"dry_run": "true"}'`],
        ['beside another argument', `dbt run-operation sweep --target prod --args '{schema: s, dry_run: true}'`],
    ])('a literal dry run runs with no card (%s)', (_label, command) => {
        expect(inProject(command).action).toBe('allow');
    });

    test.each([
        ['no arguments', 'dbt run-operation sweep --target prod'],
        ['dry_run false', `dbt run-operation sweep --target prod --args "{dry_run: 'false'}"`],
        ['arguments the line does not show', 'dbt run-operation sweep --target prod --args "$ARGS"'],
        ['a dry run built from a variable', `dbt run-operation sweep --target prod --args "{dry_run: $D}"`],
        ['a dry run beside a variable that could override it', `dbt run-operation sweep --target prod --args "{dry_run: true, $MORE}"`],
        ['a key that only ends in dry_run', `dbt run-operation sweep --target prod --args '{not_dry_run: true}'`],
        ['a dry run nested under another key', `dbt run-operation sweep --target prod --args '{"dry_run": false, "options": {"dry_run": true}}'`],
        ['a repeated --args, where dbt keeps the last', `dbt run-operation sweep --target prod --args '{dry_run: true}' --args '{dry_run: false}'`],
        ['a dry run only under another key', `dbt run-operation sweep --target prod --args '{options: {dry_run: true}}'`],
        ['a repeated key, which leaves the real value unclear', `dbt run-operation sweep --target prod --args '{dry_run: true, dry_run: false}'`],
    ])('%s holds', (_label, command) => {
        expect(inProject(command).action).toBe('gate');
    });

    test('a dry-run argument does not excuse a macro that deletes outright', () => {
        expect(inProject(`dbt run-operation drops --target prod --args "{dry_run: 'true'}"`).action).toBe('gate');
    });
});

test('the card for SQL handed to a macro names the statement and the dbt target', () => {
    const command = `dbt run-operation run_query --target prod --args "{sql: 'drop table core.$T'}"`;
    const card = describeGate(command, inProject(command).reason ?? '', project);
    expect(card.label).toBe('Drop Snowflake table core.$T');
    expect(card.summary).toContain('in the dbt target `prod`');
    expect(card.summary).toContain('Database: dbt target `prod`');
});

test.each([
    ['set on the line', `DBT_TARGET=prod dbt run-operation run_query --args '{sql: "drop table core.orders"}'`, 'prod'],
    ['the profile starts with', `dbt run-operation run_query --args '{sql: "drop table prod_db.core.orders"}'`, 'dev'],
    ['of the one project it is held in', `cd live\ndbt run-operation run_query --args '{sql: "drop table core.orders"}'`, 'prod'],
    ['of its own profile in a file with templates', `cd templated && dbt run-operation run_query --args '{sql: "drop table prod_db.core.orders"}'`, 'dev'],
])('the card for such SQL names the dbt target %s', (_name, command, target) => {
    const card = describeGate(command, inProject(command).reason ?? '', project);
    expect(card.summary).toContain(`in the dbt target \`${target}\``);
    expect(card.summary).toContain(`Database: dbt target \`${target}\``);
});

test.each([
    ['the projects it may run in differ', 'cd live\ndbt run-operation run_query'],
    ['the step sets the target from a variable', 'DBT_TARGET=prod_$T dbt run-operation reads --profiles-dir templated'],
    ['the line exports the target from a variable', 'export DBT_TARGET="$T"; dbt run-operation reads --profiles-dir templated'],
    ['the step sets the profile', 'DBT_PROFILE=live dbt run-operation reads --profiles-dir templated'],
])('the card for such SQL names no dbt target when %s', (_name, step) => {
    const command = `${step} --args '{sql: "drop table prod_db.core.orders"}'`;
    const card = describeGate(command, inProject(command).reason ?? '', project);
    expect(card.summary).toContain("in the profile's default dbt target");
    expect(card.summary).not.toContain('dbt target `');
});

describe('a macro written on the line', () => {
    const written = (body: string) => `cat > macros/zz_tmp.sql <<'EOF'\n${macro('zz_tmp', body)}EOF\ndbt run-operation zz_tmp 2>&1 | tail -3; git clean -n macros/zz_tmp.sql`;

    test('a read-only one runs straight away', () => {
        expect(inProject(written(`{% do run_query('select 1') %}`)).action).toBe('allow');
    });

    test('a destructive one gates, and the card names the statement, not only what else is on the line', () => {
        const command = `cat > macros/zz_tmp.sql <<'EOF'\n${macro('zz_tmp', `{% do run_query('DROP TABLE IF EXISTS s.t') %}`)}EOF\ndbt run-operation zz_tmp --target prod; git push origin main`;
        const verdict = inProject(command);
        expect(verdict.action).toBe('gate');
        expect(verdict.reason).toContain('DROP TABLE');
        const card = describeGate(command, verdict.reason ?? '', project);
        expect(`${card.label} ${card.summary}`).toContain('DROP TABLE');
        expect(`${card.label} ${card.summary}`).not.toContain('--full-refresh');
    });
});

describe('a macro a program generates on the line', () => {
    test.each([
        ['after a semicolon', 'python3 gen.py; dbt run-operation generated --target prod'],
        ['in a chain', 'python3 gen.py && timeout 60 dbt run-operation generated --target prod 2>&1 | tail -3'],
    ])('is refused with the next-call fix (%s)', (_label, command) => {
        const verdict = inProject(command);
        expect(verdict.action).toBe('block');
        expect(verdict.reason).toContain('run it in the next');
    });

    test('a cd beside it is not a generator, so the retry is not refused too', () => {
        expect(inProject(`cd ${project} && dbt run-operation a_dbt_builtin`).action).toBe('allow');
    });
});

test('custom macro paths are read', () => {
    const other = mkdtempSync(join(tmpdir(), 'dbt-macro-paths-'));
    mkdirSync(join(other, 'lib'));
    writeFileSync(join(other, 'lib', 'drops.sql'), macro('drops', `{% do run_query('drop table s.t') %}`));
    writeFileSync(join(other, 'dbt_project.yml'), 'name: other\nmacro-paths: ["lib"]\n');
    expect(evaluateBashCommand('dbt run-operation drops --target prod', { cwd: other }).action).toBe('gate');
    writeFileSync(join(other, 'dbt_project.yml'), 'name: other\nmacro-paths:\n  - lib\n');
    expect(evaluateBashCommand('dbt run-operation drops --target prod', { cwd: other }).reason).toContain('dbt macro drops runs destructive SQL');
    rmSync(other, { recursive: true, force: true });
});

test('a full refresh keeps its own rule and its own card', () => {
    const verdict = inProject('dbt run --full-refresh --target prod');
    expect(verdict.action).toBe('gate');
    expect(describeGate('dbt run --full-refresh --target prod', verdict.reason ?? '', project).label).toContain('--full-refresh');
});
