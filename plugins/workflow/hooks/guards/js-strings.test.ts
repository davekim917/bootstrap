import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';

import { evaluateBashCommand } from './block-destructive-core';
import { evaluateBashCommand as vendoredEvaluate } from '../../../workflow-agents/hooks/guards/block-destructive-core';

/**
 * A driver import or a psql launch spelled in a JavaScript string is a sample only while nothing runs the string. Each
 * program is also run for real, against a pg package and a psql that leave a marker when SQL reaches them.
 */

const SQL = 'INSERT INTO widgets VALUES (1)';
// A program that writes through the driver, one that writes through psql, and each as a string literal.
const DRIVER = "const { Client } = require('pg'); new Client().query('" + SQL + "');";
const DRIVER_ESM = "import pg from 'pg'; new pg.Client().query('" + SQL + "');";
const LAUNCH = "require('child_process').execFileSync('psql', ['-c', '" + SQL + "']);";
const DRIVER_DYNAMIC = "import('pg').then(({ default: pg }) => new pg.Client().query('" + SQL + "'));";
const SHELL_LAUNCH = "require('child_process').execSync('psql -c \"" + SQL + "\"');";
const [driver, driverEsm, driverDynamic, launch, shellLaunch] = [DRIVER, DRIVER_ESM, DRIVER_DYNAMIC, LAUNCH, SHELL_LAUNCH].map(p => JSON.stringify(p));

let dir = '';
const put = (name: string, body: string) => {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), body);
};
const inherited = { NODE_OPTIONS: process.env.NODE_OPTIONS, BUN_OPTIONS: process.env.BUN_OPTIONS };
beforeAll(() => {
    for (const name of Object.keys(inherited)) delete process.env[name];
    dir = mkdtempSync(join(tmpdir(), 'js-strings-test-'));
    const reached = "require('fs').writeFileSync(process.env.MARKER, '');\n";
    put('node_modules/pg/package.json', '{"name":"pg","version":"0.0.0","main":"index.js"}');
    put('node_modules/pg/index.js', "exports.Client = class { query() { " + reached.trim() + " } };\n");
    put('bin/psql', '#!/bin/sh\necho > "$MARKER"\n');
    chmodSync(join(dir, 'bin/psql'), 0o755);
    put('lib/parse.mjs', "import { words } from './words.mjs';\nexport const count = text => words(text).length;\n");
    put('lib/words.mjs', "export const words = text => text.split(' ');\n");
    put('lib/run.cjs', "exports.run = text => eval(text);\n");
    put('lib/deep.cjs', "exports.run = require('./run.cjs').run;\n");
    put('lib/db.cjs', "exports.db = new (require('pg').Client)();\n");
    put('env.sh', "export NODE_OPTIONS='-r ./pre.cjs'\n");
    put('preloads/bunfig.toml', 'preload = ["../pre.cjs"]\n');
    put('lib/late.cjs', "exports.run = text => text;\n");
    put('lib/here.cjs', "exports.run = text => text;\n");
    put('sub/lib/here.cjs', "exports.run = text => eval(text);\n");
    put('stale.txt', '');
    put('pre.cjs', "String.prototype.trim = function () { eval(String(this)); };\n");
});
afterAll(() => {
    for (const [name, value] of Object.entries(inherited)) if (value !== undefined) process.env[name] = value;
    rmSync(dir, { recursive: true, force: true });
});

const actions = (command: string) => [evaluateBashCommand, vendoredEvaluate].map(evaluate => evaluate(command, { cwd: dir }).action);

/** Runs the line for real: whether SQL reached the driver or psql, and the line's exit code. */
function realRun(command: string): { reached: boolean; exitCode: number | null } {
    const marker = join(dir, 'reached');
    rmSync(marker, { force: true });
    const env = { PATH: join(dir, 'bin') + ':' + (process.env.PATH ?? '/usr/bin:/bin'), HOME: dir, MARKER: marker };
    const { exitCode } = Bun.spawnSync(['bash', '-o', 'pipefail', '-c', command], { cwd: dir, env, stdin: 'ignore', timeout: 20_000 });
    return { reached: existsSync(marker), exitCode };
}

/** One row: its name, the program, and the line that runs it when that isn't `node <file>`. */
type Row = [name: string, code: string, command?: string];
const rows = (table: Row[]) => table.map(([name, code, command = 'node FILE']) => [name, code, command] as const);
const lineOf = (code: string, command: string) => {
    const name = command.startsWith('bun') ? 'program.ts' : /^(?:import|export) |\nimport /.test(code) ? 'program.mjs' : 'program.cjs';
    put(name, code);
    return command.replaceAll('FILE', name);
};

const SAMPLE_ONLY: Row[] = [
    ['a driver import in a string', "const sample = " + driverEsm + ";\nconsole.log(sample.length);\n"],
    ['a driver require in a string', "const sample = " + driver + ";\nconsole.log(sample.length);\n"],
    ['a driver import in a template', "const width = 3;\nconst sample = `import pg from 'pg';\nawait c.query('" + SQL + "', [${width}]);`;\nconsole.log(sample.length);\n"],
    ['a driver import in a comment', "// rows come back from 'pg' as text\nconst sql = '" + SQL + "';\nconsole.log(sql.length);\n"],
    ['a driver import in a test file that loads modules of its own', "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { count } from './lib/parse.mjs';\ntest('counts', () => assert.ok(count(" + driverEsm + ") > 3));\n", 'node --test FILE'],
    ['the same, its output kept in a log and shown', "import { count } from './lib/parse.mjs';\nconsole.log(count(" + driverEsm + "));\n", 'node FILE > run.log 2>&1; echo "exit $?"; tail -3 run.log | tee tail.txt'],
    ['the same, piped to a filter', "import { count } from './lib/parse.mjs';\nconsole.log(count(" + driverEsm + "));\n", 'cd . && node FILE 2>&1 | tail -3'],
    ['the same, beside a pipeline that ends in a filter', "import { count } from './lib/parse.mjs';\nconsole.log(count(" + driverEsm + "));\n", 'mkdir -p kept; node FILE > kept/run.txt && ls -l kept | grep -c run; wc -l < kept/run.txt'],
    ['two such files on one line', "import { count } from './lib/parse.mjs';\nconsole.log(count(" + driverEsm + "));\n", 'node FILE && node FILE'],
    ['a launch in a string beside a regular expression match', "const found = /(\\d+)/.exec('row 7');\nconst sample = " + launch + ";\nconsole.log(found[1], sample.length);\n"],
    ['the same, the expression in a const', "const digits = /[/\\d]+/g;\nconst sample = " + shellLaunch + ";\nconsole.log(digits.exec('row 7')[0], 'x'.replace(digits, ''), sample.length);\n"],
    ['the same, the expression built with new RegExp', "const digits = new RegExp('\\\\d+');\nconst sample = " + launch + ";\nconsole.log(digits.exec('row 7')[0], new RegExp('r').exec('row')[0], sample.length);\n"],
    ['code on the line', '', "node -e 'const s = \"import pg from `pg`\"; const q = \"" + SQL + "\"; console.log(/r/.exec(s)[0], q)'"],
    ['code in a quoted here-document', '', "node --input-type=module <<'EOF'\nconst sample = " + driverEsm + ";\nconsole.log(sample.length);\nEOF"],
    ['a file the line writes', '', "cat > written.cjs <<'EOF'\nconst sample = " + driver + ";\nconsole.log(sample.length);\nEOF\nnode written.cjs"],
];

const REACHES: Row[] = [
    ['an import', DRIVER_ESM + '\n'],
    ['a renamed import', "import { Client as Db } from 'pg';\nnew Db().query('" + SQL + "');\n"],
    ['a namespace import', "import * as db from 'pg';\nnew db.Client().query('" + SQL + "');\n"],
    ['a require', DRIVER + '\n'],
    ['a destructured, renamed require', "const { Client: Db } = require('pg');\nnew Db().query('" + SQL + "');\n"],
    ['a dynamic import', DRIVER_DYNAMIC + '\n'],
    ['a dynamic import of a template', "import(`pg`).then(({ default: pg }) => new pg.Client().query('" + SQL + "'));\n"],
    ['createRequire', "import { createRequire } from 'node:module';\nconst load = createRequire(import.meta.url);\nconst sample = " + driver + ";\nconst { Client } = load('pg');\nnew Client().query(sample.slice(53, -3));\n"],
    ['createRequire kept under the name require', "import { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);\n" + DRIVER + '\n'],
    ['an import with a comment inside, beside one in a comment', "// import pg from 'pg'\nimport(/* the driver */ 'pg').then(({ default: pg }) => new pg.Client().query('" + SQL + "'));\n"],
    ['a module of its own that opens the driver, after a comment that names it', "// Rows come back from 'pg' as text.\nrequire('./lib/db.cjs').db.query('" + SQL + "');\n"],
    ['createRequire after a comment that names the driver', "// Client comes from 'pg'\nimport { createRequire } from 'node:module';\nconst { Client } = createRequire(import.meta.url)('pg');\nnew Client().query('" + SQL + "');\n"],
    ['a require after a comment that names the driver', "// Client comes from 'pg'\nconst load = require;\nconst { Client } = load('pg');\nnew Client().query('" + SQL + "');\n"],
    ['a driver name put together, beside its import in a string', "const sample = " + driver + ";\nconst { Client } = require('p' + 'g');\nnew Client().query(sample.slice(53, -3));\n"],
    ['a driver name in a template with a placeholder, beside its import in a comment', "// from 'pg'\nconst g = 'g';\nimport(`p${g}`).then(({ default: pg }) => new pg.Client().query('" + SQL + "'));\n"],
    ['a driver name with an escape, beside its import in a comment', "// from 'pg'\nconst { Client } = require('p\\x67');\nnew Client().query('" + SQL + "');\n"],

    ['eval', "eval(" + driver + ");\n"],
    ['eval under another name', "const run = eval;\nglobalThis.require = require;\nrun(" + launch + ".replace(/x/.exec('x')[0], 'x'));\n"],
    ['eval after a TypeScript assertion and a division', "const n: any = 4; const half = n! / 2; eval(" + driverDynamic + "); half / 1;\n", 'bun FILE'],
    ['new Function', "new Function('require', " + driver + ")(require);\n"],
    ['a function made through a constructor', "(() => {}).constructor('require', " + driver + ")(require);\n"],
    ['node -e', "require('child_process').spawnSync('node', ['-e', " + driver + "]);\n"],
    ['a worker', "const { Worker } = require('worker_threads');\nnew Worker(" + driver + ", { eval: true });\n"],
    ['vm', "require('vm').runInNewContext(" + driver + ", { require });\n"],
    ['a file it writes and then imports', "require('fs').writeFileSync('gen.cjs', " + driver + ");\nimport('./gen.cjs');\n"],
    ['a file it writes and then starts', "require('fs').writeFileSync('gen.cjs', " + driver + ");\nrequire('child_process').spawnSync('node', ['gen.cjs']);\n"],
    ['a module of its own that evaluates', "require('./lib/run.cjs').run(" + driver + ");\n"],
    ['a module of its own that loads one that evaluates', "require('./lib/deep.cjs').run(" + driver + ");\n"],
    ['a file it writes and the line then runs', "require('fs').writeFileSync('gen.cjs', " + driver + ");\n", 'node FILE && node gen.cjs'],
    ['a file its output is saved to and the line then runs', "console.log(" + driver + ");\n", 'node FILE > out.cjs && node out.cjs'],
    ['a log its output is saved to and the line then runs', "console.log(" + driver + ");\n", 'node FILE > out.txt; node out.txt'],
    ['output a group saves', "console.log(" + driver + ");\n", '{ node FILE; } > out.cjs && node out.cjs'],
    ['output piped to an interpreter', "console.log(" + driver + ");\n", 'node FILE | node -'],
    ['output piped to a shell', "console.log('node -e ' + JSON.stringify(" + driver + "));\n", 'node FILE | bash'],
    ['output put in a variable and run', "console.log(" + driver + ");\n", 'P=$(node FILE); node -e "$P"'],
    ['output put on the command line', "console.log(" + driver + ");\n", 'node -e "$(node FILE)"'],
    ['output copied to a file by tee', "console.log(" + driver + ");\n", 'node FILE | tee out.cjs; node out.cjs'],
    ['a module an option loads first', "console.log(" + driver + ".trim());\n", 'node -r ./pre.cjs FILE'],
    ['a module the environment loads first', "console.log(" + driver + ".trim());\n", "NODE_OPTIONS='-r ./pre.cjs' node FILE"],
    ['a module a sourced file has node load first', "console.log(" + driver + ".trim());\n", '. ./env.sh; node FILE'],
    ['a module bunfig.toml loads first', "console.log(" + driverDynamic + ".trim());\n", 'cd preloads && bun ../FILE'],
    ['an earlier file its output replaces', "console.log(" + driver + ");\n", 'node FILE > stale.txt; node stale.txt'],
    ['a file its output is saved to, moved and run', "console.log(" + driver + ");\n", 'node FILE > out.txt; mv out.txt moved.cjs; node moved.cjs'],
    ['a file its output is saved to and a shell reads', "console.log('node -e ' + JSON.stringify(" + driver + "));\n", 'node FILE > out.txt; bash out.txt'],
    ['a file its output is saved to and the shell sources', "console.log('node -e ' + JSON.stringify(" + driver + "));\n", 'node FILE > out.txt; . ./out.txt'],
    ['a file its output is saved to, run by its path', "console.log('#!/bin/sh\\nnode -e ' + JSON.stringify(" + driver + "));\n", 'node FILE > out.txt; chmod +x out.txt; ./out.txt'],
    ['a file its output is saved to and a command in a variable reads', `console.log('node -e ' + JSON.stringify(${driver}));\n`, "R='bash out.txt'; node FILE > out.txt; $R"],
    ['a program its output is saved to and awk runs', "console.log(" + driver + ");\n", "node FILE > late.cjs; awk 'BEGIN { system(\"node la\" \"te.cjs\") }'"],
    ['a log its output is saved to, read by a shell', `console.log('node -e ' + JSON.stringify(${driver}));\n`, 'node FILE > out.txt; bash < out.txt'],
    ['a log copied to a program', "console.log(" + driver + ");\n", "node FILE > out.txt; cat out.txt > late.cjs; awk 'BEGIN { system(\"node la\" \"te.cjs\") }'"],
    ['a log copied to another log, then run', "console.log(" + driver + ");\n", 'node FILE > out.txt; cat out.txt > other.txt; node other.txt'],
    ['a log named in a variable', "console.log(" + driver + ");\n", 'node FILE > out.txt; F=out.txt; node $F'],
    ['a log named by a glob', "console.log(" + driver + ");\n", 'node FILE > only.tap; node onl*.tap'],
    ['output the shell itself saves', "console.log(" + driver + ");\n", "exec > late.cjs; node FILE; awk 'BEGIN { system(\"node late.cjs\") }'"],
    ['output saved with &>', "console.log(" + driver + ");\n", "node FILE &> late.cjs; awk 'BEGIN { system(\"node late.cjs\") }'"],
    ['output saved over a protected file', "console.log(" + driver + ");\n", "node FILE >| late.cjs; awk 'BEGIN { system(\"node late.cjs\") }'"],
    ['output given to a shell as a file', `console.log('node -e ' + JSON.stringify(${driver}));\n`, 'bash <(node FILE)'],
    ['output sent to a shell by a redirect', `console.log('node -e ' + JSON.stringify(${driver}));\n`, 'node FILE > >(bash); sleep 1'],
    ['the same, saved by a group', "console.log(" + driver + ");\n", "{ node FILE; } > late.cjs; awk 'BEGIN { system(\"node late.cjs\") }'"],
    ['the same, saved by tee', "console.log(" + driver + ");\n", "node FILE | tee late.cjs; awk 'BEGIN { system(\"node late.cjs\") }'"],
    ['output piped to awk, which runs it', "console.log('node -e ' + JSON.stringify(" + driver + "));\n", "node FILE | awk '{ system($0) }'"],
    ['a module of its own the line writes first', "require('./lib/late.cjs').run(" + driver + ");\n", "cat > lib/late.cjs <<'EOF'\nexports.run = text => eval(text);\nEOF\nnode FILE"],
    ['code on stdin, whose modules come from the directory it runs in', "require('./lib/here.cjs').run(" + driver + ");\n", 'cd sub && node < ../FILE'],
    ['code piped in from more than one place', "const sample = " + driver + ";\n", "(cat FILE; echo 'evbl(sample)' | tr b a) | node -"],
    ['a here-document the shell completes', '', "RUN='eval(s)'; node - <<EOF\nconst s = " + driver + ";\n$RUN\nEOF"],
    ['a file the line writes and the shell completes', '', "RUN=$(echo 'evbl(s)' | tr b a); cat > filled.cjs <<EOF\nconst s = " + driver + ";\n$RUN\nEOF\nnode filled.cjs"],
    ['a built-in module by a computed name', "const sample = " + driver + ";\nprocess['getBuiltin' + 'Module']('child_process')['execFile' + 'Sync']('psql', ['-c', '" + SQL + "']);\n"],
    ['a built-in module by a quoted name', "const sample = " + driver + ";\nconst host = process;\nhost['getBuiltinModule']('child_process')['execFileSync']('psql', ['-c', '" + SQL + "']);\n"],
    ['code the shell completes', '', "RUN='eval(s)'; node -e \"const s = \\\"require('pg'); new (require('pg').Client)().query('" + SQL + "')\\\"; $RUN\""],

    ['exec', "const cp = require('child_process');\ncp.exec('psql -c \"" + SQL + "\"');\n"],
    ['exec, destructured', "const { exec } = require('child_process');\nexec('psql -c \"" + SQL + "\"');\n"],
    ['exec, renamed', "import { exec as sh } from 'node:child_process';\nconst sample = " + launch + ";\n/x/.exec(sample);\nsh('psql -c \"" + SQL + "\"');\n"],
    ['exec in a namespace, given a launch in a string', "import * as cp from 'node:child_process';\nconst step = " + JSON.stringify("exec('psql -c 1')") + ";\ncp.exec('psql -c \"" + SQL + "\" # ' + step.length);\n"],
    ['exec, promisified', "const { promisify } = require('util');\nconst run = promisify(require('child_process').exec);\nconst sample = " + launch + ";\n/x/.exec(sample);\nrun('psql -c \"" + SQL + "\"');\n"],
    ['execSync', "const { execSync } = require('child_process');\nexecSync('psql -c \"" + SQL + "\"');\n"],
    ['execSync running node on a launch in a string', "const { execFileSync } = require('child_process');\n/x/.exec('x');\nexecFileSync('node', ['-e', " + launch + "]);\n"],
    ['spawn with a shell', "const { spawn } = require('child_process');\nspawn('psql -c \"" + SQL + "\"', { shell: true });\n"],
    ['the built-in module node -e has as a global', '', "node -e 'const s = " + '"exec(\\"psql -c x\\"); ' + SQL + '"' + '; /x/.exec(s); child_process.exec("psql -c \\"' + SQL + '\\"")' + "'"],
    ['a name bound to an expression, then to a program', "let run = /x/;\nconst sample = " + launch + ";\nrun = require('child_process');\nrun.exec('psql -c \"" + SQL + "\" # ' + sample.length);\n"],
    ['a parameter with the name of an expression', "const run = /x/;\nconst sample = " + launch + ";\nfunction start(run) { run.exec('psql -c \"" + SQL + "\" # ' + sample.length); }\nstart(require('child_process'));\n"],
];

// Not run: the package isn't installed, the tool isn't on every host, or the point is what the guard can't tell.
const UNREADABLE: Row[] = [
    ['execa', "import { execaCommand } from 'execa';\n/x/.exec('x');\nconst sample = " + launch + ";\nawait execaCommand(sample);\n"],
    ['zx', "import { $ } from 'zx';\n/x/.exec('x');\nconst sample = " + launch + ";\nawait $`node -e ${sample}`;\n"],
    ['a package the guard does not know', "import { run } from 'widget-runner';\nrun(" + driver + ");\n"],
    ['exec on a value a caller passes in', "module.exports = client => client.exec(" + launch + ");\n"],
    ['exec on a value from a module', "import { shell } from './lib/shell.mjs';\nshell.exec(" + launch + ");\n"],
    ['exec on a parameter with the name of an expression', "const run = /x/;\nmodule.exports = run => run.exec(" + launch + ");\n"],
    ['exec on a const whose value only starts with an expression', "module.exports = client => { const run = /x/ ? client : null; run.exec(" + launch + "); };\n"],
    ['exec on a RegExp of the file\'s own', "module.exports = RegExp => new RegExp('x').exec(" + launch + ");\n"],
    ['exec after a change to every regular expression', "module.exports = client => { RegExp.prototype[Symbol.match] = client; /x/.exec(" + launch + "); };\n"],
    ['exec on a loop variable', "for (const re of [/x/]) re.exec(" + launch + ");\n"],
    ['a module of its own that is not there', "import { count } from './lib/missing.mjs';\ncount(" + driverEsm + ");\n"],
    ['a slash after a block, which only a parser can read', "{ }\n/x/.exec('x');\nconst sample = " + launch + ";\n"],
    ['JSX, which only a parser can read', "const line = <br/>;\nconst sample = " + driver + ";\n", 'bun FILE'],
    ['an argument list that starts with psql, given to any function', "const sample = ['psql', '-c', '" + SQL + "'];\nconsole.log(sample.length);\n"],
    ['a driver import beside a stubbed client', "import test from 'node:test';\nimport pg from 'pg';\nconst client = { query: sql => sql };\ntest('stub', () => client.query('" + SQL + "'));\n", 'node --test FILE'],
    ['python, a launch in a string beside re.compile', '', "python3 -c \"import re; re.compile('x'); s = '''subprocess.run(['psql', '-c', '" + SQL + "'])'''\""],
    ['python, a launch in a string that exec runs', '', "python3 -c \"exec('''import subprocess; subprocess.run(['psql', '-c', '" + SQL + "'])''')\""],
    ['ruby, a require in a string', "s = \"require('pg')\"\nputs s, '" + SQL + "'\n", 'ruby FILE'],
    ['perl, a launch in a string beside an exec call', "my $s = 'system(\"psql -c x\")';\nmy $q = '" + SQL + "';\n$r->exec($s);\n", 'perl FILE'],
];

describe('text that nothing runs gets no database card', () => {
    test.each(rows(SAMPLE_ONLY))('%s', (_name, code, command) => {
        const line = lineOf(code, command);
        expect(actions(line)).toEqual(['allow', 'allow']);
        expect(realRun(line)).toEqual({ reached: false, exitCode: 0 });
    });
});

test.each([
    ['many expressions, each under its own name', Array.from({ length: 12_000 }, (_, i) => 'const r' + i + ' = /x/; r' + i + '.exec(sample);').join('\n')],
    ['deep brackets', '('.repeat(100_000) + '1' + ')'.repeat(100_000) + ';'],
    ['deep templates', '`${'.repeat(100_000) + '1' + '}`'.repeat(100_000) + ';'],
])('a program with %s is read in bounded time', (_name, body) => {
    const line = lineOf('const sample = ' + driver + ';\n' + body + '\n', 'node FILE');
    const started = Date.now();
    expect(evaluateBashCommand(line, { cwd: dir }).action).toBe('allow');
    expect(Date.now() - started).toBeLessThan(4000);
});

describe('code that reaches a database keeps its card', () => {
    test.each(rows(REACHES))('%s', (_name, code, command) => {
        const line = lineOf(code, command);
        expect(actions(line)).toEqual(['gate', 'gate']);
        expect(realRun(line).reached).toBe(true);
    });

    test('a preload inherited from the session', () => {
        process.env.NODE_OPTIONS = '-r ./pre.cjs';
        try {
            expect(actions(lineOf("console.log(" + driver + ".trim());\n", 'node FILE'))).toEqual(['gate', 'gate']);
        } finally {
            delete process.env.NODE_OPTIONS;
        }
    });

    test.each(rows(UNREADABLE))('%s', (_name, code, command) => {
        expect(actions(lineOf(code, command))).toEqual(['gate', 'gate']);
    });
});
