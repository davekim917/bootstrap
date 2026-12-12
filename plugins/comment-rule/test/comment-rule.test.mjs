import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { checkChange, checkFileAgainstHead, countTree } from '../lib/check.mjs';
import { editedFiles, feedbackMessage } from '../lib/feedback.mjs';
import { CommentRuleFeedback } from '../hooks/opencode-comment-rule.mjs';
import { prohibitedForms } from '../lib/forms.mjs';
import { exemptions, sqlRatchetLines } from '../lib/ratchet.mjs';
import { languageOf, scanMany } from '../lib/scan.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(HERE, 'fixtures');
const CLI = path.join(HERE, '..', 'bin', 'comment-rule.mjs');
const HOOK = path.join(HERE, '..', 'hooks', 'post-edit.mjs');

function commentLineNumbers(file, text) {
  const [result] = scanMany([{ file, text, language: languageOf(file, text) }]);
  assert.equal(result.error, undefined, result.error);
  return [...result.lines.keys()].map((line) => line + 1).sort((a, b) => a - b);
}

const expected = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'expected.json'), 'utf8'));
for (const [name, lines] of Object.entries(expected)) {
  test(`counts the comment lines of fixture ${name}`, () => {
    const text = fs.readFileSync(path.join(FIXTURES, name), 'utf8');
    assert.deepEqual(commentLineNumbers(name, text), lines);
  });
}

test('SQL dialects set the extra line markers and backslash escapes', () => {
  const text = "select 1 # hash\nselect 2 // slash\nselect 'can\\'t -- text' -- real\nselect 'C:\\' -- ansi ends at the quote\n";
  const scan = (sqlDialect) => [...scanMany([{ file: 'q.sql', text, language: 'sql', sqlDialect }])[0].lines.keys()];
  assert.deepEqual(scan('ansi'), [2, 3]);
  assert.deepEqual(scan('snowflake'), [1, 2]);
  assert.deepEqual(scan('mysql'), [0, 2]);
  const bigquery = "select '''it's fine''' as v\n-- real\nselect \"\"\"a \\\"\"\" -- b\"\"\" as w\n";
  assert.deepEqual([...scanMany([{ file: 'b.sql', text: bigquery, language: 'sql', sqlDialect: 'bigquery' }])[0].lines.keys()], [1]);
  const mysql = 'select value--1 as adjusted\nselect 1 --\tspaced\nselect 2 --\n';
  assert.deepEqual([...scanMany([{ file: 'm.sql', text: mysql, language: 'sql', sqlDialect: 'mysql' }])[0].lines.keys()], [1, 2]);
});

test('a Python file the interpreter cannot parse is an error, never a partial count', () => {
  const [result] = scanMany([{ file: 'bad.py', text: '# note\ndef f(:\n    """doc"""\n', language: 'python' }]);
  assert.match(result.error, /unparsable/);
});

test('an unknown file type is not counted', () => {
  assert.equal(languageOf('notes.md', '# heading'), null);
  assert.equal(languageOf('config.yaml', '# comment'), null);
  assert.equal(languageOf('Makefile', '# comment'), null);
});

const CONTEXT = { ownOwner: 'acme', ticketPrefixes: ['ABC'] };

test('flags file:line citations', () => {
  for (const text of [
    '// see src/router.ts:42',
    '# handled in lib/check.mjs:10 already',
    '-- copied from models/orders.sql:7',
    '// Dockerfile:12 pins this',
    '// https://github.com/acme/app/blob/main/src/a.ts#L10',
  ]) {
    assert.ok(prohibitedForms(text, CONTEXT).includes('file-line-citation'), text);
  }
  for (const text of ['// listens on localhost:8080', '// image:1.3.14', '// at 12:30 UTC', '// ratio 16:9', '// see https://example.com:8443/a.ts']) {
    assert.ok(!prohibitedForms(text, CONTEXT).includes('file-line-citation'), text);
  }
});

test('flags PR, issue and ticket history', () => {
  for (const text of [
    '// fixed in PR #1234',
    '# see issue 57',
    '-- GH-812 regression',
    '// upstream owner/repo#99 changed this',
    '// bare reference #2241',
    '// ABC-123: follow-up',
    '// https://github.com/acme/app/pull/77',
  ]) {
    assert.ok(prohibitedForms(text, CONTEXT).includes('history-reference'), text);
  }
  for (const text of [
    '// argument #1 is the path',
    '// PKCS #11 token',
    '// color: #123',
    '// UTF-8 and SHA-256',
    '// https://github.com/other-org/lib/issues/12 documents the quirk',
    '#region setup',
  ]) {
    assert.ok(!prohibitedForms(text, CONTEXT).includes('history-reference'), text);
  }
});

function git(repo, ...args) {
  return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
}

const created = [];
test.after(() => {
  for (const dir of created) fs.rmSync(dir, { recursive: true, force: true });
});

function makeRepo(files) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'comment-rule-'));
  created.push(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'user.name', 'test');
  git(repo, 'config', 'commit.gpgsign', 'false');
  git(repo, 'config', 'core.hooksPath', '/dev/null');
  write(repo, files);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'base');
  git(repo, 'checkout', '-q', '-b', 'change');
  return repo;
}

function write(repo, files) {
  for (const [file, text] of Object.entries(files)) {
    const target = path.join(repo, file);
    if (text === null) {
      fs.rmSync(target);
      continue;
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
  }
}

function commit(repo, files) {
  write(repo, files);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'change');
}

test('net growth is reported with each new comment line, never failed', () => {
  const repo = makeRepo({ 'a.ts': '// one\nexport const a = 1;\n', 'b.py': '# two\nb = 2\n' });
  commit(repo, { 'a.ts': '// one\n// added\nexport const a = 1;\n' });
  const result = checkChange({ repo, base: 'main', head: 'HEAD' });
  assert.equal(result.status, 'pass');
  assert.equal(result.net, 1);
  assert.deepEqual(result.files[0].new_comment_lines, [{ line: 2, text: '// added' }]);
});

test('an added prohibited form fails even when the count shrinks; untouched history is not flagged', () => {
  const repo = makeRepo({ 'q.sql': '-- old note from PR #4321\n-- two\n-- three\nselect 1;\n' });
  commit(repo, { 'q.sql': '-- old note from PR #4321\n-- see models/x.sql:9\nselect 1;\n' });
  const result = checkChange({ repo, base: 'main', head: 'HEAD' });
  assert.equal(result.net, -1);
  assert.equal(result.status, 'fail');
  assert.deepEqual(
    result.files[0].findings.map(({ line, rule }) => [line, rule]),
    [[2, 'file-line-citation']],
  );
});

test('the working tree is the default head', () => {
  const repo = makeRepo({ 'run.sh': '#!/bin/sh\necho hi\n' });
  write(repo, { 'run.sh': '#!/bin/sh\n# new\necho hi\n' });
  const result = checkChange({ repo, base: 'main' });
  assert.equal(result.head, 'WORKTREE');
  assert.equal(result.net, 1);
});

test('frozen files never earn credit, excluded files never count, and the base config governs', () => {
  const repo = makeRepo({
    '.comment-rule.json': JSON.stringify({ frozen: ['migrations/*.sql'], exclude: ['generated/**'] }),
    'migrations/001.sql': '-- a\n-- b\nselect 1;\n',
    'src/x.ts': 'export const x = 1;\n',
  });
  commit(repo, {
    'migrations/001.sql': 'select 1;\n',
    'migrations/002.sql': '-- new migration note\nselect 2;\n',
    'generated/api.ts': '// generated\n// generated\nexport {};\n',
    'vendor/lib.ts': '// vendored\nexport {};\n',
    '.comment-rule.json': JSON.stringify({ frozen: ['migrations/*.sql'], exclude: ['generated/**', 'vendor/**'] }),
  });
  const result = checkChange({ repo, base: 'main', head: 'HEAD' });
  assert.deepEqual(
    result.files.map((file) => [file.path, file.net]),
    [
      ['migrations/002.sql', 1],
      ['vendor/lib.ts', 1],
    ],
  );
});

test('the config comes from the base tip, even when it landed after the branch point, never from the head', () => {
  const repo = makeRepo({ 'src/x.ts': 'export const x = 1;\n' });
  git(repo, 'checkout', '-q', 'main');
  commit(repo, { '.comment-rule.json': JSON.stringify({ exclude: ['generated/**'] }) });
  git(repo, 'checkout', '-q', 'change');
  commit(repo, {
    'generated/api.ts': '// generated\nexport {};\n',
    'src/y.ts': '// narration\nexport {};\n',
    '.comment-rule.json': JSON.stringify({ exclude: ['generated/**', 'src/**'] }),
  });
  const result = checkChange({ repo, base: 'main', head: 'HEAD' });
  assert.deepEqual(result.files.map((file) => [file.path, file.net]), [['src/y.ts', 1]]);
});

test('a Python helper that never answers makes check exit 2 instead of hanging', () => {
  const repo = makeRepo({ 'a.py': 'a = 1\n' });
  commit(repo, { 'a.py': '# note\na = 1\n' });
  const hang = path.join(repo, 'hang.sh');
  fs.writeFileSync(hang, "#!/bin/sh\ntrap '' TERM\nexec sleep 600\n", { mode: 0o755 });
  const started = Date.now();
  const run = spawnSync(process.execPath, [CLI, 'check', '--repo', repo, '--base', 'main', '--head', 'HEAD'], {
    encoding: 'utf8',
    env: { ...process.env, COMMENT_RULE_PYTHON: hang, COMMENT_RULE_PYTHON_TIMEOUT_MS: '1000' },
    timeout: 20_000,
    killSignal: 'SIGKILL',
  });
  assert.equal(run.status, 2, run.stdout + run.stderr);
  assert.match(run.stdout, /could not check a\.py: python3 unavailable: no result within 1000 ms/);
  assert.ok(Date.now() - started < 10_000);
});

test('a rename compares the file with its old self', () => {
  const repo = makeRepo({ 'old/name.py': '"""Doc."""\n# note\nx = 1\ny = 2\nz = 3\n' });
  fs.mkdirSync(path.join(repo, 'new'));
  git(repo, 'mv', 'old/name.py', 'new/name.py');
  git(repo, 'commit', '-q', '-m', 'rename');
  const result = checkChange({ repo, base: 'main', head: 'HEAD' });
  assert.equal(result.status, 'pass');
  assert.deepEqual(result.files.map((file) => [file.path, file.old_path, file.net]), [['new/name.py', 'old/name.py', 0]]);
});

test('a rename across languages scans each side with its own parser', () => {
  const repo = makeRepo({ 'a.sh': '# original\nx=1\n' });
  git(repo, 'mv', 'a.sh', 'a.py');
  git(repo, 'commit', '-q', '-m', 'rename');
  const result = checkChange({ repo, base: 'main', head: 'HEAD' });
  assert.equal(result.status, 'pass');
  assert.equal(result.net, 0);
});

test('an unreadable changed file is an error, never deletion credit', { skip: process.getuid?.() === 0 }, () => {
  const repo = makeRepo({ 'run.sh': '#!/bin/sh\n# one\necho hi\n' });
  write(repo, { 'run.sh': '#!/bin/sh\n# one\n# two\necho hi\n' });
  fs.chmodSync(path.join(repo, 'run.sh'), 0o000);
  try {
    assert.throws(() => checkChange({ repo, base: 'main' }), /EACCES/);
  } finally {
    fs.chmodSync(path.join(repo, 'run.sh'), 0o644);
  }
});

test('a submodule update and a directory replaced by a file are not read as source', () => {
  const repo = makeRepo({ 'd/a.ts': '// a\nexport {};\n' });
  const sha = git(repo, 'rev-parse', 'HEAD').trim();
  git(repo, 'update-index', '--add', '--cacheinfo', `160000,${sha},vendor/lib`);
  git(repo, 'commit', '-q', '-m', 'add gitlink');
  git(repo, 'update-index', '--cacheinfo', `160000,${git(repo, 'rev-parse', 'HEAD').trim()},vendor/lib`);
  git(repo, 'commit', '-q', '-m', 'move gitlink');
  assert.equal(checkChange({ repo, base: 'main', head: 'HEAD' }).status, 'pass');
  fs.rmSync(path.join(repo, 'd'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'd'), 'now a file\n');
  assert.deepEqual(countTree(repo).errors, []);
});

test('the CLI prints JSON and exits 1 on a prohibited form, 2 when it cannot check', () => {
  const repo = makeRepo({ 'a.js': 'const a = 1;\n' });
  commit(repo, { 'a.js': '// see PR #5150 for why\nconst a = 1;\n' });
  const fail = spawnSync(process.execPath, [CLI, 'check', '--repo', repo, '--base', 'main', '--head', 'HEAD', '--json'], {
    encoding: 'utf8',
  });
  assert.equal(fail.status, 1, fail.stderr);
  assert.equal(JSON.parse(fail.stdout).net, 1);
  const missing = spawnSync(process.execPath, [CLI, 'check', '--repo', repo, '--base', 'no-such-ref'], { encoding: 'utf8' });
  assert.equal(missing.status, 2);
});

test('a ratchet fails a ratcheted file whose counted comment lines grow, and only that', () => {
  const repo = makeRepo({
    '.comment-rule.json': JSON.stringify({ ratchet: ['models/**'] }),
    'models/a.sql': '-- why the join is left\n-- second line\nselect 1;\n',
    'models/b.sql': 'select 2;\n',
    'scripts/c.py': 'c = 1\n',
  });
  commit(repo, {
    'models/a.sql': 'select 1;\n',
    'models/b.sql': '-- why the join is left\n{# external: the warehouse truncates names at 255 bytes #}\n-- depends_on: {{ ref("a") }}\n/*+ BROADCAST(t) */\nselect 2;\n',
    'models/new.sql': '-- narration\nselect 3;\n',
    'scripts/c.py': '# unratcheted narration\nc = 1\n',
  });
  const result = checkChange({ repo, base: 'main', head: 'HEAD' });
  assert.equal(result.status, 'fail');
  assert.equal(result.findings, 0);
  assert.deepEqual(result.ratchet.grew, [
    { path: 'models/b.sql', growth: 1 },
    { path: 'models/new.sql', growth: 1 },
  ]);
  const b = result.files.find((file) => file.path === 'models/b.sql').ratchet;
  assert.deepEqual([b.base, b.head, b.growth], [0, 1, 1]);
  assert.deepEqual(
    b.exempt_new.map(({ line, reason }) => [line, reason]),
    [[2, 'external'], [3, 'directive'], [4, 'directive']],
  );
  assert.equal(result.files.find((file) => file.path === 'scripts/c.py').ratchet, undefined);
  const allowed = checkChange({ repo, base: 'main', head: 'HEAD', allow: ['models/b.sql'] });
  assert.equal(allowed.status, 'fail');
  assert.deepEqual(allowed.ratchet.grew[0], { path: 'models/b.sql', growth: 1, allowed: true });
  assert.equal(checkChange({ repo, base: 'main', head: 'HEAD', allow: ['models/b.sql', 'models/new.sql'] }).status, 'pass');
});

test('a ratchet passes a change that only removes comments, and reads its globs from the base', () => {
  const repo = makeRepo({ 'src/a.ts': '// one\n// two\nexport const a = 1;\n' });
  git(repo, 'checkout', '-q', 'main');
  commit(repo, { '.comment-rule.json': JSON.stringify({ ratchet: ['src/**'] }) });
  git(repo, 'checkout', '-q', 'change');
  commit(repo, { 'src/a.ts': '// one\nexport const a = 1;\n', 'src/b.ts': '// growth\nexport {};\n', '.comment-rule.json': '{}' });
  const result = checkChange({ repo, base: 'main', head: 'HEAD' });
  assert.deepEqual(result.ratchet.grew, [{ path: 'src/b.ts', growth: 1 }]);

  const clean = makeRepo({ '.comment-rule.json': JSON.stringify({ ratchet: ['**'] }), 'a.py': '# one\n# two\na = 1\n' });
  commit(clean, { 'a.py': '# one\na = 1\n' });
  const shed = checkChange({ repo: clean, base: 'main', head: 'HEAD' });
  assert.equal(shed.status, 'pass');
  assert.deepEqual(shed.ratchet.grew, []);
});

test('without ratchet globs, growth is never failed and the result has no ratchet field', () => {
  const repo = makeRepo({ 'a.ts': 'export const a = 1;\n' });
  commit(repo, { 'a.ts': '// narration\nexport const a = 1;\n' });
  const result = checkChange({ repo, base: 'main', head: 'HEAD' });
  assert.equal(result.status, 'pass');
  assert.equal('ratchet' in result, false);
  assert.equal('ratchet' in result.files[0], false);
});

function exemptLines(file, text, sqlDialect = 'ansi') {
  const language = languageOf(file, text);
  if (language === 'sql') return [...sqlRatchetLines(text, sqlDialect).reasons].map(([line, reason]) => [line + 1, reason]);
  const [scan] = scanMany([{ file, text, language }]);
  return [...exemptions(text, scan.ranges)].map(([line, reason]) => [line + 1, reason]);
}

test('tool directives are exempt and narration that merely mentions a tool is not', () => {
  const ts = [
    '// eslint-disable-next-line no-console',
    '/// <reference types="node" />',
    '// eslint improved this loop',
    '/* eslint-disable',
    '   no-console */',
    'export const a = 1; // @ts-expect-error',
  ].join('\n');
  assert.deepEqual(exemptLines('a.ts', ts), [[1, 'directive'], [2, 'directive'], [4, 'directive'], [5, 'directive'], [6, 'directive']]);
  const py = '# -*- coding: utf-8 -*-\nx = f()  # type: ignore[attr]\ny = 1  # noqa: E501\n# pragma: no cover\n# pragma is narration\n';
  assert.deepEqual(exemptLines('a.py', py), [[1, 'directive'], [2, 'directive'], [3, 'directive'], [4, 'directive']]);
  const sql = "-- depends_on: {{ ref('a') }}\n-- depends_on: a cached result\n/*+\n  BROADCAST(t)\n*/\n-- noqa: LT05\nselect 1;\n";
  assert.deepEqual(exemptLines('m.sql', sql), [[1, 'directive'], [3, 'directive'], [6, 'directive']]);
  assert.deepEqual(exemptLines('m.sql', 'select 1;\n-- narration with a bare {{\nselect 2;\n'), []);
  assert.deepEqual(exemptLines('m.sql', "select 1;\n-- narration {{ '}}'\nselect 2;\n"), []);
});

test('an external: block runs over consecutive standalone line comments of one kind, and no further', () => {
  const ts = [
    '// external: the API returns 200 with ok:false on errors',
    '// so check the body, not the status',
    'export const a = 1;',
    '// narration after the code line',
    '// external: the browser fires blur before click',
    '/* a separate block comment */',
  ].join('\n');
  assert.deepEqual(exemptLines('a.ts', ts), [[1, 'external'], [2, 'external'], [5, 'external']]);
  const sql = [
    '{# external: the warehouse truncates names at 255 bytes #}',
    '-- an ordinary comment below a closed block',
    "select 1 -- external: the driver drops trailing spaces",
    "select 2 -- an unrelated trailing comment",
    '/* external: one block',
    '   on two lines */',
    '-- not part of it',
  ].join('\n');
  assert.deepEqual(exemptLines('m.sql', sql), [[1, 'external'], [3, 'external'], [5, 'external']]);
  const py = 'def f():\n    """Doc."""\n    # external: the API pads ids\n    # to twelve digits\n    return 1\n# narration\n';
  assert.deepEqual(exemptLines('a.py', py), [[3, 'external'], [4, 'external']]);
  assert.deepEqual(exemptLines('m.sql', '{# {% if x %} narration #}\nselect 1;\n'), []);
});

test('a marker added above existing narration is listed, and a comment moved into a covered file is growth', () => {
  const repo = makeRepo({
    '.comment-rule.json': JSON.stringify({ ratchet: ['**'] }),
    'a.ts': '// the old narration\nexport const a = 1;\n',
    'b.ts': '// external: the vendor rounds half to even\n// and truncates at four places\nexport const b = 1;\n',
    'c.ts': 'export const c = 1;\n',
  });
  commit(repo, {
    'a.ts': '// external: the cache returns stale rows\n// the old narration\nexport const a = 1;\n',
    'b.ts': 'export const b = 1;\n',
    'c.ts': 'export const c = 1;\n// and truncates at four places\n',
  });
  const result = checkChange({ repo, base: 'main', head: 'HEAD' });
  const a = result.files.find((file) => file.path === 'a.ts').ratchet;
  assert.deepEqual([a.base, a.head, a.growth], [1, 0, -1]);
  assert.deepEqual(a.exempt_new.map(({ line }) => line), [1, 2]);
  assert.deepEqual(result.ratchet.grew, [{ path: 'c.ts', growth: 1 }]);
});

test('the ratchet reads covered SQL line by line, so string literals cannot hide a comment', () => {
  const repo = makeRepo({
    '.comment-rule.json': JSON.stringify({ ratchet: ['models/**'] }),
    'models/pair.sql': "{# /* #}\nselect '{{' as open_marker;\nselect '}}' as close_marker;\n",
    'models/var.sql': "select 1 as x\nwhere d > '{{ var('start') }}'\n",
    'models/hidden.sql': "select '{{' as marker;\n",
    'other/pair.sql': "select '{{' as open_marker;\nselect '}}' as close_marker;\n",
  });
  commit(repo, {
    'models/pair.sql': "{# /* #}\nselect '{{' as open_marker;\n-- hidden narration\nselect '}}' as close_marker;\n",
    'models/var.sql': "select 1 as x\n-- narration\nwhere d > '{{ var('start') }}'\n",
    'models/hidden.sql': "select '{{' as marker;\n-- hidden narration\n",
    'other/pair.sql': "select '{{' as open_marker;\n-- hidden narration\nselect '}}' as close_marker;\n",
  });
  const result = checkChange({ repo, base: 'main', head: 'HEAD' });
  assert.deepEqual(result.ratchet.grew, [
    { path: 'models/hidden.sql', growth: 1 },
    { path: 'models/pair.sql', growth: 1 },
    { path: 'models/var.sql', growth: 1 },
  ]);
  assert.equal(result.files.some((file) => file.path === 'other/pair.sql'), false);
});

test('an ordinary dbt model: Jinja, depends_on and external: lines are exempt, narration counts, a -- inside a string is a false positive', () => {
  const model = [
    "{{ config(materialized='incremental', unique_key='order_id') }}",
    "-- depends_on: {{ ref('stg_orders') }}",
    '{# external: the source resends late rows for three days #}',
    'with orders as (',
    "    select * from {{ ref('stg_orders') }}",
    '    {% if is_incremental() %}',
    '    where updated_at > (select max(updated_at) from {{ this }})',
    '    {% endif %}',
    ')',
    'select order_id, amount from orders',
    '',
  ].join('\n');
  const repo = makeRepo({ '.comment-rule.json': JSON.stringify({ ratchet: ['models/**'] }), 'models/orders.sql': model });
  commit(repo, {
    'models/orders.sql': model.replace('select order_id,', "-- totals in cents\nselect order_id, 'a -- b' as label,"),
  });
  const result = checkChange({ repo, base: 'main', head: 'HEAD' });
  const orders = result.files.find((file) => file.path === 'models/orders.sql').ratchet;
  assert.deepEqual([orders.base, orders.head, orders.growth], [0, 2, 2]);
  assert.deepEqual(exemptLines('models/orders.sql', model), [[2, 'directive'], [3, 'external']]);
});

test('the ratchet counts the line markers the configured SQL dialect adds', () => {
  const grown = (sqlDialect, line) => {
    const repo = makeRepo({ '.comment-rule.json': JSON.stringify({ ratchet: ['models/**'], sqlDialect }), 'models/a.sql': 'select 1 as a\n' });
    commit(repo, { 'models/a.sql': `select 1 as a ${line}\n` });
    return checkChange({ repo, base: 'main', head: 'HEAD' }).ratchet.grew;
  };
  assert.deepEqual(grown('bigquery', '# ordinary comment'), [{ path: 'models/a.sql', growth: 1 }]);
  assert.deepEqual(grown('mysql', '# ordinary comment'), [{ path: 'models/a.sql', growth: 1 }]);
  assert.deepEqual(grown('snowflake', '// ordinary comment'), [{ path: 'models/a.sql', growth: 1 }]);
  assert.deepEqual(grown('ansi', '# not a comment'), []);
  assert.deepEqual(grown('ansi', '// not a comment'), []);
  assert.deepEqual(grown('snowflake', '# not a comment'), []);
  const closing = sqlRatchetLines('{# opens\n   closes #}\nselect 1;\n', 'bigquery').lines;
  assert.deepEqual([...closing.keys()], [0, 1]);
});

test('in a covered SQL file, Jinja exempts only the dbt depends_on directive, never a comment after a string literal', () => {
  const repo = makeRepo({ '.comment-rule.json': JSON.stringify({ ratchet: ['models/**'] }), 'models/a.sql': 'select 1 as a\n' });
  commit(repo, { 'models/a.sql': 'select \'-- {{ "x" }}\' as label -- ordinary prose\n' });
  assert.deepEqual(checkChange({ repo, base: 'main', head: 'HEAD' }).ratchet.grew, [{ path: 'models/a.sql', growth: 1 }]);
  assert.deepEqual(exemptLines('m.sql', "-- {{ var('start') }} is the first day we trust\n"), []);
  assert.deepEqual(exemptLines('m.sql', "-- depends_on: {{ ref('a') }} because the macro hides it\n"), []);
  assert.deepEqual(exemptLines('m.sql', "select order_id -- depends_on: {{ ref('orders') }}\n"), []);
  assert.deepEqual(exemptLines('m.sql', "-- depends_on: {{ ref('pkg', 'a') }}\n-- depends_on: {{ ref('b', v=2) }}\n"), [[1, 'directive'], [2, 'directive']]);
});

test('in a covered SQL file, a quote before the first marker voids every exemption on that line', () => {
  const hidden = [
    "select '-- noqa' as x -- real prose",
    "select '-- external: x' as l -- real prose",
    "select '/*+ x' as l -- real prose",
    'select "-- noqa" as x -- real prose',
    'select `-- noqa` as x -- real prose',
    "select 'a' as l -- external: the driver pads ids",
  ].join('\n');
  assert.deepEqual(exemptLines('m.sql', hidden), []);
  assert.deepEqual(exemptLines('m.sql', "select 1 as x -- noqa: LT05\nselect 2 -- external: the driver's ids pad\n"), [[1, 'directive'], [2, 'external']]);
  const repo = makeRepo({ '.comment-rule.json': JSON.stringify({ ratchet: ['models/**'] }), 'models/a.sql': 'select 1 as a\n' });
  commit(repo, { 'models/a.sql': "select '-- noqa' as x -- real prose\n" });
  assert.deepEqual(checkChange({ repo, base: 'main', head: 'HEAD' }).ratchet.grew, [{ path: 'models/a.sql', growth: 1 }]);
});

test('a frozen file renamed to a frozen path is neither counted nor growth', () => {
  const repo = makeRepo({
    '.comment-rule.json': JSON.stringify({ ratchet: ['**'], frozen: ['migrations/**'] }),
    'migrations/old.sql': '-- applied\nselect 1;\nselect 2;\nselect 3;\n',
  });
  git(repo, 'mv', 'migrations/old.sql', 'migrations/new.sql');
  git(repo, 'commit', '-q', '-m', 'rename');
  const result = checkChange({ repo, base: 'main', head: 'HEAD' });
  assert.equal(result.status, 'pass');
  assert.deepEqual(result.ratchet.grew, []);
});

test('count lists each file under the given paths with --by-file', () => {
  const repo = makeRepo({ 'models/a.sql': '-- a\n-- b\nselect 1;\n', 'models/b.sql': '-- c\nselect 1;\n', 'src/x.ts': '// d\nexport {};\n' });
  assert.equal('files' in countTree(repo), false);
  assert.deepEqual(countTree(repo, { paths: ['models'], byFile: true }).files, [
    { path: 'models/a.sql', language: 'sql', comment_lines: 2 },
    { path: 'models/b.sql', language: 'sql', comment_lines: 1 },
  ]);
  const run = spawnSync(process.execPath, [CLI, 'count', '--repo', repo, '--by-file', 'src'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^\s+1 {2}src\/x\.ts$/m);
});

test('--own-typescript never loads TypeScript from the checked repository', () => {
  const repo = makeRepo({ 'a.ts': 'export const a = 1;\n' });
  commit(repo, {
    'node_modules/typescript/index.js': 'module.exports = { createSourceFile() {} };\n',
    'a.ts': '// narration\nexport const a = 1;\n',
  });
  const run = (...flags) =>
    spawnSync(process.execPath, [CLI, 'check', '--repo', repo, '--base', 'main', '--head', 'HEAD', ...flags], { encoding: 'utf8' });
  const fromRepo = run();
  assert.equal(fromRepo.status, 2, fromRepo.stdout);
  assert.match(fromRepo.stdout, /could not check a\.ts/);
  const own = run('--own-typescript');
  assert.equal(own.status, 0, own.stdout);
  assert.match(own.stdout, /1 new comment line\(s\) to judge, net \+1/);

  const nested = path.join(repo, 'checker');
  for (const dir of ['bin', 'lib']) fs.cpSync(path.join(HERE, '..', dir), path.join(nested, dir), { recursive: true });
  const installed = path.join(HERE, '..', 'node_modules');
  const fromNested = spawnSync(
    process.execPath,
    [path.join(nested, 'bin', 'comment-rule.mjs'), 'check', '--repo', repo, '--base', 'main', '--head', 'HEAD', '--own-typescript'],
    { encoding: 'utf8', env: { ...process.env, NODE_PATH: installed } },
  );
  assert.equal(fromNested.status, 0, fromNested.stdout);
});

test('an untracked file is new: every comment line in it is growth', () => {
  const repo = makeRepo({ 'keep.ts': 'export {};\n' });
  write(repo, { 'fresh.ts': '// a\n// b\nexport const f = 1;\n' });
  const result = checkFileAgainstHead(path.join(repo, 'fresh.ts'));
  assert.equal(result.net, 2);
  assert.equal(checkFileAgainstHead(path.join(repo, 'README.md')), null);
});

test('edited files come from Claude, OpenCode and apply_patch inputs', () => {
  const cwd = '/work/repo';
  assert.deepEqual(editedFiles({ file_path: '/work/repo/a.ts', old_string: 'x' }, cwd), ['/work/repo/a.ts']);
  assert.deepEqual(editedFiles({ filePath: 'b.py' }, cwd), ['/work/repo/b.py']);
  const patch = '*** Begin Patch\n*** Update File: src/c.sql\n@@\n-x\n+y\n*** Add File: notes.md\n+hi\n*** Update File: d.sh\n*** Move to: e.sh\n*** End Patch';
  assert.deepEqual(editedFiles({ command: patch }, cwd), ['/work/repo/src/c.sql', '/work/repo/d.sh', '/work/repo/e.sh']);
});

test('feedback names each prohibited form once per session and nothing else', () => {
  const result = {
    key: '/r/a.ts',
    path: 'a.ts',
    net: 2,
    new_comment_lines: [
      { line: 2, text: '// b' },
      { line: 3, text: '// see PR #12' },
    ],
    findings: [{ line: 3, rule: 'history-reference', text: '// see PR #12' }],
  };
  const reported = new Map();
  const first = feedbackMessage([result], reported);
  assert.match(first, /a\.ts:3 history reference: \/\/ see PR #12/);
  assert.doesNotMatch(first, /\/\/ b/);
  assert.equal(feedbackMessage([result], reported), null);
  assert.equal(feedbackMessage([{ ...result, findings: [] }], new Map()), null);
});

test('the post-edit hook returns additionalContext for a prohibited form and stays silent otherwise', () => {
  const repo = makeRepo({ 'a.ts': 'export const a = 1;\n', 'doc.md': 'x\n' });
  write(repo, { 'a.ts': '// see PR #5150 for why\nexport const a = 1;\n' });
  const run = (input) =>
    spawnSync(process.execPath, [HOOK], { input: JSON.stringify(input), encoding: 'utf8', env: { ...process.env, TMPDIR: repo } });
  const grown = run({ session_id: 's1', cwd: repo, tool_name: 'Edit', tool_input: { file_path: path.join(repo, 'a.ts') } });
  assert.equal(grown.status, 0);
  const output = JSON.parse(grown.stdout).hookSpecificOutput;
  assert.equal(output.hookEventName, 'PostToolUse');
  assert.match(output.additionalContext, /a\.ts:1 history reference/);
  const codex = run({
    session_id: 's2',
    cwd: repo,
    tool_name: 'apply_patch',
    tool_input: { command: '*** Begin Patch\n*** Update File: a.ts\n*** End Patch' },
  });
  assert.match(JSON.parse(codex.stdout).hookSpecificOutput.additionalContext, /a\.ts/);
  const markdown = run({ session_id: 's1', cwd: repo, tool_name: 'Write', tool_input: { file_path: path.join(repo, 'doc.md') } });
  assert.equal(markdown.stdout, '');
  const garbage = spawnSync(process.execPath, [HOOK], { input: 'not json', encoding: 'utf8' });
  assert.equal(garbage.status, 0);
  assert.equal(garbage.stdout, '');
});

test('the OpenCode module appends feedback once per session and never throws', async () => {
  const repo = makeRepo({ 'keep.ts': 'export {};\n' });
  write(repo, { 'q.ts': '// see PR #5150 for why\nexport const q = 1;\n' });
  const hooks = await CommentRuleFeedback({ directory: repo });
  const edit = async (sessionID, args, tool = 'edit') => {
    const output = { title: '', output: 'done', metadata: {} };
    await hooks['tool.execute.after']({ tool, sessionID, callID: 'c', args }, output);
    return output.output;
  };
  assert.match(await edit('s1', { filePath: 'q.ts' }), /q\.ts:1 history reference/);
  assert.equal(await edit('s1', { filePath: 'q.ts' }), 'done');
  assert.match(await edit('s2', { patchText: '*** Begin Patch\n*** Update File: q.ts\n*** End Patch' }, 'apply_patch'), /q\.ts/);
  assert.equal(await edit('s3', null), 'done');
  assert.equal(await edit('s3', { filePath: 'q.ts' }, 'read'), 'done');
});

test('OpenCode 2 preserves results and adds feedback once per session after successful edits only', async () => {
  const { default: plugin } = await import('../hooks/opencode2/index.mjs');
  const repo = makeRepo({ 'keep.ts': 'export {};\n' });
  write(repo, { 'q.ts': '// see PR #5150 for why\nexport const q = 1;\n' });
  let after;
  await plugin.setup({
    location: { directory: repo },
    tool: { hook: async (name, fn) => {
      assert.equal(name, 'execute.after');
      after = fn;
    } },
  });
  const patchText = '*** Begin Patch\n*** Update File: q.ts\n@@\n-a\n+b\n*** End Patch';
  const failed = { status: 'error', tool: 'patch', input: { patchText }, sessionID: 'child', error: { message: 'failed' } };
  const original = structuredClone(failed);
  await after(failed);
  assert.deepEqual(failed, original);
  const edit = async (sessionID, tool, content) => {
    const result = { output: 'done', content, metadata: { files: [] } };
    const input = tool === 'patch' ? { patchText } : { path: 'q.ts' };
    const event = { sessionID, status: 'completed', tool, input, result, codemode: true };
    await after(event);
    assert.equal(event.result.output, 'done');
    assert.deepEqual(event.result.metadata, result.metadata);
    return event.result.content;
  };
  const prior = [{ type: 'text', text: 'existing' }];
  const patched = await edit('child', 'patch', prior);
  assert.deepEqual(patched[0], prior[0]);
  assert.match(patched[1].text, /q\.ts:1 history reference/);
  assert.equal(await edit('child', 'write', 'unchanged'), 'unchanged');
  assert.equal(await edit('parent', 'read', 'unchanged'), 'unchanged');
  const edited = await edit('parent', 'edit', 'edited');
  assert.equal(edited[0].text, 'edited');
  assert.match(edited[1].text, /comment-rule/);
  const written = await edit('other', 'write', []);
  assert.equal(written[0].text, 'done');
  assert.match(written[1].text, /comment-rule/);
});
