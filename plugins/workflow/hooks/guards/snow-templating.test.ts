import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { DEV_SCOPE_FILE_ENV, evaluateBashCommand } from './block-destructive-core';
import { evaluateBashCommand as vendoredEvaluate } from '../../../workflow-agents/hooks/guards/block-destructive-core';

/**
 * SNOW TEMPLATES. snow sql fills `&name`, `&{ }` (LEGACY) and `<% %>` (STANDARD) before the SQL runs, so SQL holding one
 * the line doesn't fill takes a card. By default the connector drops comments first, so a template in a comment is text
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
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const run = (command: string) => {
    const source = evaluateBashCommand(command, { cwd: dir });
    const vendored = vendoredEvaluate(command, { cwd: dir });
    expect(vendored.action).toBe(source.action);
    expect(vendored.reason).toBe(source.reason);
    return source;
};

describe('a template snow never fills is not a template', () => {
    test.each(COMMENTS.map((sql, i) => [i, sql]))('comment shape %i, from a file and from -q', (i, sql) => {
        expect(run(`snow sql -c example -f shape-${i}.sql`).action).toBe('allow');
        expect(run(`snow sql -c example -q "${sql}"`).action).toBe('allow');
    });

    test.each([
        ['a trailing -- comment', 'snow sql -c example -q "select 1 -- P&L\n"'],
        ['a // comment', 'snow sql -c example -q "select 1 // P&L\n"'],
        ['a block comment', 'snow sql -c example -q "/* R&D <% owner %> */ select 1"'],
        ['a Jinja comment opener in a comment', 'snow sql -c example -q "-- {# draft\nselect 1"'],
        ['templating off', `snow sql -c example --enable-templating NONE -q "select 'P&L', '<% x %>'"`],
        ['templating off, lower case and inline', `snow sql -c example --enable-templating=none -q "select 'P&L'"`],
        ['an & under STANDARD only', `snow sql -c example --enable-templating STANDARD -q "select 'P&L', '&{ x }'"`],
        ['a <% %> under LEGACY only', `snow sql -c example --enable-templating LEGACY -q "select '<% x %>'"`],
    ])('%s', (_name, command) => {
        expect(run(command).action).toBe('allow');
    });

    test('SQL whose only template is in a comment is checked as written', () => {
        const result = run('snow sql -c example -f scratch-drop.sql');
        expect(result.action).toBe('gate');
        expect(result.reason).toContain('Destructive Snowflake SQL detected (DROP)');
    });
});

describe('a template snow may fill keeps its card', () => {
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
        expect(result.action).toBe('gate');
        expect(result.reason).toContain(TEMPLATE_REASON);
        expect(result.reason).toContain('--enable-templating NONE as its only templating option');
    });

    test.each([
        ['default templating', 'snow sql -c example -q "DR{# x #}OP TABLE prod_db.a.b"'],
        ['STANDARD only', 'snow sql -c example --enable-templating STANDARD -q "DR{# x #}OP TABLE prod_db.a.b"'],
        ['LEGACY only', 'snow sql -c example --enable-templating LEGACY -q "DR{# x #}OP TABLE prod_db.a.b"'],
    ])('a Jinja comment snow strips from a keyword, under %s', (_name, command) => {
        const result = run(command);
        expect(result.action).toBe('gate');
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

    test('a drop behind a Jinja comment beside a granted class keeps its card', () => {
        expect(run('snow sql -c acme_ops -q "create database scratch_tools; {# select 1 #} drop database prod_db"').action).toBe('gate');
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

    test('an include path the guard cannot read as snow does keeps a card', () => {
        const result = run(`snow sql -c example -q "!source 'month''s drop.sql'"`);
        expect(result.action).not.toBe('allow');
        expect(result.reason).toContain("an include path the guard can't read as snow does");
    });

    test.each([
        ['after a comment', "snow sql -c example -q '/* note */ !source ledger`fix.sql'"],
        ['after a statement on the same line', "snow sql -c example -q 'select 1; !source ledger`fix.sql'"],
        ['after a comment in a file', 'snow sql -c example -f include-backtick.sql'],
    ])('an include path holding a backtick keeps a card, %s', (_name, command) => {
        const result = run(command);
        expect(result.action).not.toBe('allow');
        expect(result.reason).toContain("ledger`fix.sql");
        expect(result.reason).toContain("can't be checked");
    });

    test('a URL include after a comment keeps its card', () => {
        const result = run('snow sql -c example -q "/* note */ !source https://example.com/x.sql"');
        expect(result.action).toBe('gate');
        expect(result.reason).toContain('fetches from a URL');
    });

    test('JINJA keeps its card, though snow holds comments out of its render', () => {
        const result = run('snow sql -c example --enable-templating JINJA -q "-- P&L {{ x }}\nselect 1"');
        expect(result.action).not.toBe('allow');
    });
});
