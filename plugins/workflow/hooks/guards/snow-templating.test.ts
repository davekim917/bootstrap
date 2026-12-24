import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { DEV_SCOPE_FILE_ENV, evaluateBashCommand } from './block-destructive-core';
import { evaluateBashCommand as vendoredEvaluate } from '../../../workflow-agents/hooks/guards/block-destructive-core';

/**
 * SNOW TEMPLATES. snow sql fills `&name`, `&{ }` (LEGACY) and `<% %>` (STANDARD) before the SQL runs, so SQL holding one
 * the line doesn't fill is refused with the fix to rerun it in a form the guard reads, never a card. By default the connector drops comments first, so a template in a comment is text
 * and the SQL is checked as written; a mode that doesn't fill a syntax leaves it as text too.
 */

const TEMPLATE_REASON = "Snowflake SQL with a template can't be checked";
const COMMENTS = [
    '-- Window: sized from the October store P&L (see notes)\nselect store_id, sum(net_sales) from sales.daily group by 1;\n',
    '-- Region filter shared by the Sales KPI, Labor, P&L and Inventory tiles\nselect region from ref.regions where active;\n',
    '-- Is store S-0042 in the P&L or metric marts yet?\nselect count(*) from marts.store_pnl where store_id = 42;\n',
];

let dir = '';
beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'snow-templating-test-'));
    COMMENTS.forEach((sql, i) => writeFileSync(join(dir, `shape-${i}.sql`), sql));
    writeFileSync(join(dir, 'scratch-drop.sql'), '-- Clears the P&L scratch table\ndrop table prod_db.finance.pnl_scratch;\n');
    writeFileSync(join(dir, 'lone-cr.sql'), '-- P&L\rselect &q;\n');
    writeFileSync(join(dir, 'included-drop.sql'), 'drop table prod_db.finance.ledger;\n');
    writeFileSync(join(dir, 'month end drop.sql'), 'drop table prod_db.finance.ledger;\n');
    writeFileSync(join(dir, 'ledger`fix.sql'), 'drop table prod_db.finance.ledger;\n');
    writeFileSync(join(dir, 'ledger fix.sql'), 'select 1;\n');
    writeFileSync(join(dir, 'include-backtick.sql'), '/* note */ !source ledger`fix.sql\n');
    writeFileSync(join(dir, 'part_&p.sql'), 'drop table prod_db.finance.ledger;\n');
    writeFileSync(join(dir, 'part_safe.sql'), 'select 1;\n');
    writeFileSync(join(dir, 'literal-include.sql'), '!source part_&p.sql\n');
    writeFileSync(join(dir, 'standard-include.sql'), '!source part_<% p %>.sql\n');
    writeFileSync(join(dir, 'async-include.sql'), 'select 1;>!source included-drop.sql\n');
    writeFileSync(join(dir, 'split-template.sql'), "select {'a':// &/*c*/{y}op table prod_db.finance.ledger\n");
    writeFileSync(join(dir, 'split-template-include.sql'), '!source split-template.sql\n');
    writeFileSync(join(dir, 'split-word-template.sql'), "select {'a'://b/* &/*c*/{y}op table prod_db.finance.ledger\n");
    writeFileSync(join(dir, 'split-word-template-include.sql'), '!source split-word-template.sql\n');
    writeFileSync(join(dir, 'async-templated.sql'), 'select 1;> &{x} included-drop.sql\n');
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const run = (command: string) => {
    const source = evaluateBashCommand(command, { cwd: dir });
    const vendored = vendoredEvaluate(command, { cwd: dir });
    expect(vendored.action).toBe(source.action);
    expect(vendored.reason).toBe(source.reason);
    expect(vendored.code).toBe(source.code);
    return source;
};

describe('a template in a comment is refused with the fix too, since markers are read whatever the comments', () => {
    test.each(COMMENTS.map((sql, i) => [i, sql]))('comment shape %i, from a file and from -q, and runs under NONE', (i, sql) => {
        for (const command of [`snow sql -c example -f shape-${i}.sql`, `snow sql -c example -q "${sql}"`]) {
            const result = run(command);
            expect(result.action).toBe('block');
            expect(result.code).toBe('snow-template');
            expect(run(command.replace('-c example', '-c example --enable-templating NONE')).action).toBe('allow');
        }
    });

    test.each([
        ['a trailing -- comment', 'snow sql -c example -q "select 1 -- P&L\n"'],
        ['a // comment', 'snow sql -c example -q "select 1 // P&L\n"'],
        ['a block comment', 'snow sql -c example -q "/* R&D <% owner %> */ select 1"'],
        ['a Jinja comment opener in a comment', 'snow sql -c example -q "-- {# draft\nselect 1"'],
    ])('%s', (_name, command) => {
        const result = run(command);
        expect(result.action).toBe('block');
        expect(result.code).toBe('snow-template');
    });
});

describe('a template snow never fills is not a template', () => {
    test.each([
        ['templating off', `snow sql -c example --enable-templating NONE -q "select 'P&L', '<% x %>'"`],
        ['templating off, lower case and inline', `snow sql -c example --enable-templating=none -q "select 'P&L'"`],
        ['an & under STANDARD only', `snow sql -c example --enable-templating STANDARD -q "select 'P&L', '&{ x }'"`],
        ['a <% %> under LEGACY only', `snow sql -c example --enable-templating LEGACY -q "select '<% x %>'"`],
    ])('%s', (_name, command) => {
        expect(run(command).action).toBe('allow');
    });

    test('SQL whose only template is in a comment is refused with the fix, and under NONE is checked as written', () => {
        expect(run('snow sql -c example -f scratch-drop.sql').code).toBe('snow-template');
        const result = run('snow sql -c example --enable-templating NONE -f scratch-drop.sql');
        expect(result.action).toBe('gate');
        expect(result.code).toBeUndefined();
        expect(result.reason).toContain('Destructive Snowflake SQL detected (DROP)');
    });
});

describe('a template snow may fill is refused with the fix, not a card', () => {
    test.each([
        ['an & in a string', `snow sql -c example -q "select 'P&L'"`],
        ['a bare template in code', 'snow sql -c example -q "select 1; &q"'],
        ['a legacy template in code', "snow sql -c example -q 'select &{ q }'"],
        ['a standard template in code', "snow sql -c example -q 'select <% q %>'"],
        ['a comment kept by --retain-comments', 'snow sql -c example --retain-comments -q "-- P&L\nselect 1"'],
        ['a template a removed comment splices together', 'snow sql -c example -q "select 1 &/**/{q}"'],
        ['a -- the connector keeps after ://', 'snow sql -c example -q "select 1 x://y--&{q}\n"'],
        ['a comment opener inside a literal', `snow sql -c example -q "select '--', &q"`],
        ['a comment opener inside $$', `snow sql -c example -q 'select $$ -- $$, &q'`],
        ['a lone carriage return in a file', 'snow sql -c example -f lone-cr.sql'],
        ['NONE beside another mode', `snow sql -c example --enable-templating NONE --enable-templating LEGACY -q "select 'P&L'"`],
        ['a mode snow does not take', `snow sql -c example --enable-templating OFF -q "select 'P&L'"`],
        ['a mode that may be the value of the option before it', 'snow sql -c example --prompt-format --enable-templating=STANDARD -q "select 1; &q"'],
        ['NONE that may be the value of the option before it', 'snow sql -c example --prompt-format --enable-templating=NONE -q "select 1; &q"'],
        ['a template a removed comment splices together, filled by -D', 'snow sql -c example -q "select 1 &/**/{q}" -D "q=1; drop table prod_db.a.b"'],
        ['a comment template beside a keyword a removed comment joins', 'snow sql -c example -q "-- P&L\nDR/**/OP TABLE prod_db.a.b"'],
        ['a comment template before an include snow reads after dropping the comment', 'snow sql -c example -q "/* P&L */ !source other.sql"'],
        ['a comment template on an include line, which snow renders whole', 'snow sql -c example -q "!source other.sql -- P&L"'],
    ])('%s', (_name, command) => {
        const result = run(command);
        expect(result.action).toBe('block');
        expect(result.code).toBe('snow-template');
        expect(result.reason).toContain(TEMPLATE_REASON);
        expect(result.reason).toContain('--enable-templating NONE as its only templating option');
    });

    test.each([
        ['default templating', 'snow sql -c example -q "DR{# x #}OP TABLE prod_db.a.b"'],
        ['STANDARD only', 'snow sql -c example --enable-templating STANDARD -q "DR{# x #}OP TABLE prod_db.a.b"'],
        ['LEGACY only', 'snow sql -c example --enable-templating LEGACY -q "DR{# x #}OP TABLE prod_db.a.b"'],
    ])('a Jinja comment snow strips from a keyword, under %s', (_name, command) => {
        const result = run(command);
        expect(result.action).toBe('block');
        expect(result.reason).toContain(TEMPLATE_REASON);
    });
});

describe('a Jinja comment voids a standing grant', () => {
    let previous: string | undefined;
    beforeAll(() => {
        previous = process.env[DEV_SCOPE_FILE_ENV];
        const scope = join(dir, 'grants.json');
        writeFileSync(scope, JSON.stringify({ snowflake: [{ connection: 'acme_dev', databases: ['dev_db'] }], standingGrants: { acme_ops: ['CREATE DATABASE'] } }));
        process.env[DEV_SCOPE_FILE_ENV] = scope;
    });
    afterAll(() => {
        if (previous === undefined) delete process.env[DEV_SCOPE_FILE_ENV];
        else process.env[DEV_SCOPE_FILE_ENV] = previous;
    });

    test('a granted class runs without a card', () => {
        expect(run('snow sql -c acme_ops -q "create database scratch_tools"').action).toBe('allow');
    });

    test('a drop behind a Jinja comment beside a granted class is refused with the fix', () => {
        const result = run('snow sql -c acme_ops -q "create database scratch_tools; {# select 1 #} drop database prod_db"');
        expect(result.action).toBe('block');
        expect(result.reason).toContain(TEMPLATE_REASON);
        const rerun = run('snow sql -c acme_ops --enable-templating NONE -q "create database scratch_tools; drop database prod_db"');
        expect(rerun.action).toBe('gate');
        expect(rerun.reason).toContain('Destructive Snowflake SQL detected (DROP)');
    });
});

describe('an include snow follows once it drops comments and splits statements is read', () => {
    test.each([
        ['after a comment under STANDARD', 'snow sql -c example --enable-templating STANDARD -q "/* P&L */ !source included-drop.sql"'],
        ['after a comment', 'snow sql -c example -q "/* note */ !source included-drop.sql"'],
        ['after a statement on the same line', 'snow sql -c example -q "select 1; !source included-drop.sql"'],
        ['with a space in its path, after a comment under STANDARD', 'snow sql -c example --enable-templating STANDARD -q "/* P&L */ !source month end drop.sql"'],
        ['with a space in its path and a trailing comment', 'snow sql -c example -q "!source month end drop.sql -- month end"'],
        ['with a quoted path holding a space', `snow sql -c example -q "!source 'month end drop.sql'"`],
    ])('%s', (_name, command) => {
        const result = run(command);
        expect(result.action).toBe('gate');
        expect(result.reason).toContain('Destructive Snowflake SQL detected (DROP)');
    });

    test('an include named inside a literal is text', () => {
        expect(run(`snow sql -c example -q "select ';!source included-drop.sql'"`).action).toBe('allow');
    });

    test('an include path the guard cannot read as snow does is refused', () => {
        const result = run(`snow sql -c example -q "!source 'month''s drop.sql'"`);
        expect(result.action).toBe('block');
        expect(result.reason).toContain("The guard can't read the SQL this step runs");
    });

    test.each([
        ['after a comment', "snow sql -c example -q '/* note */ !source ledger`fix.sql'"],
        ['after a statement on the same line', "snow sql -c example -q 'select 1; !source ledger`fix.sql'"],
        ['after a comment in a file', 'snow sql -c example -f include-backtick.sql'],
    ])('an include path holding a backtick is refused, %s', (_name, command) => {
        const result = run(command);
        expect(result.action).not.toBe('allow');
        expect(result.reason).toContain("ledger`fix.sql");
        expect(result.reason).toContain("can't be checked");
    });

    test('a URL include after a comment is refused', () => {
        const result = run('snow sql -c example -q "/* note */ !source https://example.com/x.sql"');
        expect(result.action).toBe('block');
        expect(result.reason).toContain("The guard can't read the SQL this step runs");
    });

    test('JINJA is refused, though snow holds comments out of its render', () => {
        const result = run('snow sql -c example --enable-templating JINJA -q "-- P&L {{ x }}\nselect 1"');
        expect(result.action).not.toBe('allow');
    });
});

/**
 * Read-only SELECTs whose only template is an & in a string literal, shaped as an agent wrote them: the guard refuses
 * each with the fix, never a card, and the same SQL run with templating off is allowed.
 */
describe('a read-only SELECT with an & in a literal takes no card', () => {
    const MULTI_STEP = `set -o pipefail
snow sql -c acme_dev --format CSV -q "WITH a AS (SELECT TRY_TO_NUMBER(LEFT(TRIM(postcode),5)) AS zip, MIN(region_name) AS region FROM warehouse.raw.postcode_region_map GROUP BY 1 HAVING COUNT(DISTINCT region_name)=1), b AS (SELECT order_id, TRY_TO_NUMBER(LEFT(TRIM(postcode),5)) AS zip,gross_amount FROM warehouse.marts.web_orders WHERE channel='Web' AND market='US' AND fulfil_state='Shipped' AND placed_on >= '2024-03-04' AND placed_on<'2025-03-03') SELECT COUNT(*) AS rows_seen, COUNT(DISTINCT order_id) AS orders_seen,COUNT_IF(b.zip IS NOT NULL) AS zip_order_rows,COUNT_IF(a.region IS NOT NULL) AS mapped_order_rows,SUM(b.gross_amount) AS recorded_gross_amount,SUM(IFF(a.region IS NOT NULL,b.gross_amount,0)) AS mapped_recorded_gross_amount FROM b LEFT JOIN a USING(zip); SELECT 'CORE' AS source,COUNT(*) AS feed_rows,MAX(week_end) AS latest_week,COUNT_IF(week_end BETWEEN '2024-03-04' AND '2025-03-02') AS in_window FROM warehouse.marts.partner_activity UNION ALL SELECT 'North',COUNT(*),MAX(week_end),COUNT_IF(week_end BETWEEN '2024-03-04' AND '2025-03-02') FROM warehouse.raw.partner_north_activity UNION ALL SELECT 'Q&Z',COUNT(*),MAX(week_end),COUNT_IF(week_end BETWEEN '2024-03-04' AND '2025-03-02') FROM warehouse.raw.partner_qz_activity;"`;
    const QUOTED_ACROSS_LINES = `snow sql -c acme_dev --format CSV -q 'WITH zipped AS (SELECT TRY_TO_NUMBER(LEFT(TRIM(postcode),5)) AS zip, MIN(region_name) AS region FROM warehouse.raw.postcode_region_map GROUP BY 1 HAVING COUNT(DISTINCT region_name)=1), base AS (SELECT order_id, TRY_TO_NUMBER(LEFT(TRIM(postcode),5)) AS zip, gross_amount FROM warehouse.marts.web_orders WHERE channel='\\''Web'\\'' AND market='\\''US'\\'' AND fulfil_state='\\''Shipped'\\'' AND placed_on >= '\\''2024-03-04'\\'' AND placed_on < '\\''2025-03-03'\\'') SELECT COUNT(*) AS order_rows, COUNT(DISTINCT order_id) AS unique_orders, COUNT_IF(zipped.region IS NOT NULL) AS mapped, SUM(gross_amount), SUM(IFF(zipped.region IS NOT NULL,gross_amount,0)) AS mapped_net FROM base LEFT JOIN zipped USING (zip);
SELECT '\\''CORE'\\'' AS source_name,MAX(week_end) AS last_week,COUNT_IF(week_end BETWEEN '\\''2024-03-04'\\'' AND '\\''2025-03-02'\\'') AS in_window FROM warehouse.marts.partner_activity UNION ALL SELECT '\\''North'\\'',MAX(week_end),COUNT_IF(week_end BETWEEN '\\''2024-03-04'\\'' AND '\\''2025-03-02'\\'') FROM warehouse.raw.partner_north_activity UNION ALL SELECT '\\''Q&Z'\\'',MAX(week_end),COUNT_IF(week_end BETWEEN '\\''2024-03-04'\\'' AND '\\''2025-03-02'\\'') FROM warehouse.raw.partner_qz_activity;'`;
    const templatingOff = (command: string) => command.replace('--format CSV', '--format CSV --enable-templating NONE');

    test.each([
        ['after set -o pipefail, two statements in -q', MULTI_STEP],
        ["in a single-quoted -q with '\\'' escapes and a newline", QUOTED_ACROSS_LINES],
    ])('%s', (_name, command) => {
        const refused = run(command);
        expect(refused.action).toBe('block');
        expect(refused.code).toBe('snow-template');
        expect(refused.reason).toContain('--enable-templating NONE as its only templating option');
        expect(run(templatingOff(command)).action).toBe('allow');
    });

    test.each([
        ['xargs', `echo x | xargs snow sql -c example -q "select 'Q&Z'"`],
        ['xargs running a shell', `echo x | xargs bash -c "snow sql -c example -q \\"select 'Q&Z'\\""`],
        ['find -exec', `find . -maxdepth 0 -exec snow sql -c example -q "select 'Q&Z'" \\;`],
    ])('run through %s, it is refused with the fix too', (_name, command) => {
        const result = run(command);
        expect(result.action).toBe('block');
        expect(result.code).toBe('snow-template');
        expect(result.reason).toContain('--enable-templating NONE as its only templating option');
    });

    test('under NONE, -D fills nothing, so the include path with an & in it is read as written', () => {
        const result = run('snow sql -c example --enable-templating NONE -D p=safe -f literal-include.sql');
        expect(result.action).toBe('gate');
        expect(result.reason).toContain('Destructive Snowflake SQL detected (DROP)');
    });

    test('a literal include path is read, and its DROP gates', () => {
        const result = run('snow sql -c example -q "!source included-drop.sql"');
        expect(result.action).toBe('gate');
        expect(result.reason).toContain('Destructive Snowflake SQL detected (DROP)');
    });

    test.each([
        ['default templating', 'snow sql -c example -D p=safe -f literal-include.sql'],
        ['LEGACY', 'snow sql -c example --enable-templating LEGACY -D p=safe -f literal-include.sql'],
        ['STANDARD', 'snow sql -c example --enable-templating STANDARD -D p=safe -f standard-include.sql'],
        ['NONE the guard cannot place, after a cluster of short flags', 'snow sql -c example -D p=safe -vv --enable-templating NONE -f literal-include.sql'],
        ['a statement -D turns into an include', `snow sql -c example -q '&{ q }' -D 'q=!source included-drop.sql'`],
    ])('a templated include path or statement start under %s is refused with the fix, though -D binds it', (_name, command) => {
        const result = run(command);
        expect(result.action).toBe('block');
        expect(result.code).toBe('snow-template');
        expect(result.reason).toContain('--enable-templating NONE as its only templating option');
    });

    test('with no connection named, the template fix still comes first, with its code', () => {
        const result = run(`snow sql -q "select 'Q&Z'"`);
        expect(result.action).toBe('block');
        expect(result.code).toBe('snow-template');
        expect(result.reason).toContain('Never write a secret value into the SQL');
    });

    test.each([
        ['-q', `snow sql -c example -q 'select 1;>!source included-drop.sql'`],
        ['-q, after a space', `snow sql -c example -q 'select 1;> !source included-drop.sql'`],
        ['-q, !load', `snow sql -c example -q 'select 1;> !load included-drop.sql'`],
        ['-f', 'snow sql -c example -f async-include.sql'],
        ['-f under NONE', 'snow sql -c example --enable-templating NONE -f async-include.sql'],
        ['stdin', `printf 'select 1;>!source included-drop.sql' | snow sql -c example -i`],
    ])('an include after ;> (an async statement end) is read, from %s', (_name, command) => {
        const result = run(command);
        expect(result.action).toBe('gate');
        expect(result.reason).toContain('Destructive Snowflake SQL detected (DROP)');
    });

    test.each([
        ['-q', `snow sql -c example -q 'select 1;> &{x} included-drop.sql' -D 'x=!source'`],
        ['-f', `snow sql -c example -f async-templated.sql -D 'x=!source'`],
    ])('a templated statement start after ;> is refused with the fix, from %s', (_name, command) => {
        const result = run(command);
        expect(result.action).toBe('block');
        expect(result.code).toBe('snow-template');
    });

    test.each([
        ['spaces', `snow sql -c example -q 'select 1 &{y} dr&{x}op table prod_db.finance.ledger' -D 'y=;' -D 'x= '`],
        ['a control character Python strips and JavaScript keeps', `snow sql -c example -q 'select 1 &{y} dr&{x}op table prod_db.finance.ledger' -D 'y=;' -D 'x=\x1f'`],
    ])('a template whose -D value is %s is refused with the fix, since the guard fills in no -D value', (_name, command) => {
        const result = run(command);
        expect(result.action).toBe('block');
        expect(result.code).toBe('snow-template');
    });

    test.each([
        ['a read', `snow sql -c example -q "select 1" -D x=1`, 'allow'],
        ['a DROP', `snow sql -c example -q "drop table prod_db.finance.ledger" -D x=1`, 'gate'],
    ])('SQL with no template is read as written, whatever -D holds: %s', (_name, command, action) => {
        expect(run(command).action).toBe(action as 'allow' | 'gate');
    });

    test('a dotted -D name does not fill ctx.env, which snow reads from --env, the environment or snowflake.yml', () => {
        const result = run(`snow sql -c example -q 'select <% ctx.env.c %> table prod_db.finance.ledger' -D ctx.env.c=1`);
        expect(result.action).toBe('block');
        expect(result.code).toBe('snow-template');
    });

    test.each([
        ['-q', `snow sql -c example -q "select {'a':// &/*c*/{y}op table prod_db.finance.ledger" -D y=x`],
        ['-q with no -D', `snow sql -c example -q "select {'a':// &/*c*/{y}op table prod_db.finance.ledger"`],
        ['-f', 'snow sql -c example -f split-template.sql -D y=x'],
        ['stdin', `printf '%s' "select {'a':// &/*c*/{y}op table prod_db.finance.ledger" | snow sql -c example -i -D y=x`],
        ['!source', 'snow sql -c example -f split-template-include.sql -D y=x'],
        ['STANDARD', `snow sql -c example --enable-templating STANDARD -q "select {'a':// </*c*/% y %>op table prod_db.finance.ledger" -D y=x`],
        ['a bare name', `snow sql -c example -q "select {'a':// &/*c*/y" -D y=x`],
    ])('a template a block comment splits after :// is refused with the fix, from %s', (_name, command) => {
        const result = run(command);
        expect(result.action).toBe('block');
        expect(result.code).toBe('snow-template');
    });

    test.each([
        ['-q', `snow sql -c example -q "select {'a'://b/* &/*c*/{y}op table prod_db.finance.ledger" -D y=x`],
        ['-f', 'snow sql -c example -f split-word-template.sql -D y=x'],
        ['stdin', 'cat split-word-template.sql | snow sql -c example -i -D y=x'],
        ['!source', 'snow sql -c example -f split-word-template-include.sql -D y=x'],
        ['STANDARD', `snow sql -c example --enable-templating STANDARD -q "select {'a'://b/* </*c*/% y %>op table prod_db.finance.ledger" -D y=x`],
        ['a bare name', `snow sql -c example -q "select {'a'://b/* &/*c*/y" -D y=x`],
    ])('a template a block comment splits later in a :// word is refused with the fix, from %s', (_name, command) => {
        const result = run(command);
        expect(result.action).toBe('block');
        expect(result.code).toBe('snow-template');
    });

    test.each([
        ['a block comment after a space', `snow sql -c example -q "select {'a'://b /* c */ {y}op from t"`, 'allow'],
        ['a block comment at the end', 'snow sql -c example -q "select 1 /* c */"', 'allow'],
        ['a DROP with no template', 'snow sql -c example -q "drop table prod_db.finance.ledger /* c */"', 'gate'],
        ['a split template under NONE', `snow sql -c example --enable-templating NONE -q "select {'a'://b/* &/*c*/{y}op from t"`, 'allow'],
    ])('a block comment that joins no template is read as before: %s', (_name, command, action) => {
        expect(run(command).action).toBe(action as 'allow' | 'gate');
    });

    test.each([
        ['a comment right after { in an object constant', `snow sql -c example -q "select {/* note */ 'a': 1}"`],
        ['a comment right after & that snow would drop whole', `snow sql -c example -q "select {'a'://b /* &/*c*/{y}op from t"`],
    ])('accepted over-blocking: %s', (_name, command) => {
        expect(run(command).code).toBe('snow-template');
    });

    test('a plain name -D binds is still refused with the fix', () => {
        const result = run(`snow sql -c example -q "select 'Q&Z'" -D Z=Z`);
        expect(result.action).toBe('block');
        expect(result.code).toBe('snow-template');
    });

    test('a destructive statement beside the literal still gates once templating is off', () => {
        expect(run(`snow sql -c example -q "select 'Q&Z'; drop table prod_db.a.b"`).code).toBe('snow-template');
        const result = run(`snow sql -c example --enable-templating NONE -q "select 'Q&Z'; drop table prod_db.a.b"`);
        expect(result.action).toBe('gate');
        expect(result.reason).toContain('Destructive Snowflake SQL detected (DROP)');
    });
});
