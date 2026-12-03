import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { evaluateBashCommand } from './block-destructive-core';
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
        expect(run(`snow sql -c example -q ${JSON.stringify(sql)}`).action).toBe('allow');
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
    ])('%s', (_name, command) => {
        const result = run(command);
        expect(result.action).toBe('gate');
        expect(result.reason).toContain(TEMPLATE_REASON);
        expect(result.reason).toContain('--enable-templating NONE');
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
