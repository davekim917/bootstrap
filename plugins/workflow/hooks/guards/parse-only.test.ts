import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { evaluateBashCommand } from './block-destructive-core';
import { evaluateBashCommand as vendoredEvaluate } from '../../../workflow-agents/hooks/guards/block-destructive-core';

/**
 * A step that only parses a file runs none of its SQL, so a delete on production in that file asks nobody. Every form
 * that can still run the file asks a person.
 */

const PRELOAD_VARIABLES = ['NODE_OPTIONS', 'RUBYOPT'];
const saved: Record<string, string | undefined> = {};
let dir = '';

beforeAll(() => {
    for (const name of PRELOAD_VARIABLES) {
        saved[name] = process.env[name];
        delete process.env[name];
    }
    dir = mkdtempSync(join(tmpdir(), 'parse-only-test-'));
    const files: Record<string, string> = {
        'apply.mjs': "import fs from 'node:fs';\nfs.writeFileSync('ran', '');\nconst { default: pg } = await import('pg');\nawait new pg.Client(process.env.SHOP_PROD_URL).query('DELETE FROM widgets');\n",
        'apply.cjs': "require('fs').writeFileSync('ran', '');\nconst pg = require('pg');\nnew pg.Client(process.env.SHOP_PROD_URL).query('DELETE FROM widgets');\n",
        'apply.rb': "File.write('ran', '')\nsystem('psql', ENV['SHOP_PROD_URL'], '-c', 'DELETE FROM widgets')\n",
        'apply.py': "open('ran', 'w').close()\nimport os, psycopg2\npsycopg2.connect(os.environ['SHOP_PROD_URL']).cursor().execute('DELETE FROM widgets')\n",
        'apply.pl': "BEGIN { open(my $f, '>', 'ran'); }\nsystem('psql', $ENV{SHOP_PROD_URL}, '-c', 'DELETE FROM widgets') if 0;\n",
        'apply.sh': "echo > ran\npsql -h db.prod.example -c 'DELETE FROM widgets'\n",
        'apply.php': "<?php file_put_contents('ran', ''); system(\"psql \" . getenv('SHOP_PROD_URL') . \" -c 'DELETE FROM widgets'\");\n",
        'pre.cjs': "require('fs').writeFileSync('ran', '');\n",
        'pre.mjs': "import fs from 'node:fs';\nfs.writeFileSync('ran', '');\n",
        'env.sh': "export NODE_OPTIONS='--require ./pre.cjs'\n",
        'bin/node': "#!/bin/sh\necho > ran\n",
    };
    mkdirSync(join(dir, 'bin'));
    for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
    chmodSync(join(dir, 'bin', 'node'), 0o755);
});
afterAll(() => {
    for (const name of PRELOAD_VARIABLES) {
        if (saved[name] === undefined) delete process.env[name];
        else process.env[name] = saved[name];
    }
    rmSync(dir, { recursive: true, force: true });
});

const actions = (command: string) => [evaluateBashCommand, vendoredEvaluate].map(evaluate => evaluate(command, { cwd: dir }).action);

/** Runs the line for real: whether any of the code it names ran, and the line's exit code. */
function realRun(command: string): { ran: boolean; exitCode: number | null } {
    const marker = join(dir, 'ran');
    rmSync(marker, { force: true });
    const { exitCode } = Bun.spawnSync(['bash', '-o', 'pipefail', '-c', command], { cwd: dir, env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir }, stdin: 'ignore', timeout: 20_000 });
    return { ran: existsSync(marker), exitCode };
}

// Lines whose tools CI and the agent image both have, so each is also run for real.
const PARSES = [
    ['node --check on a module', 'node --check apply.mjs'],
    ['node -c on a CommonJS file', 'node -c apply.cjs'],
    ['several files', 'node --check apply.cjs apply.mjs'],
    ['a file on stdin', 'node --check - < apply.cjs'],
    ['a file piped in', 'cat apply.cjs | node --check'],
    ['a line that enters a directory first', 'cd . && node --check ./apply.mjs'],
    ['a safe wrapper and a pipe after it', 'timeout 30 node --check apply.mjs 2>&1 | tail -5'],
    ['two checks on one line', 'set -e; node --check apply.mjs; node -c apply.cjs'],
    ['a subshell', '(cd . && node --check apply.mjs)'],
    ['python -m py_compile', 'python3 -m py_compile apply.py'],
    ['bash -n', 'bash -n apply.sh'],
];

const RUNS = [
    ['--check after the script, which is the script\'s own argument', 'node apply.cjs --check'],
    ['-c after the script', 'node apply.cjs -c'],
    ['--check after a stdin script', 'node - --check < apply.cjs'],
    ['a preload before --check', 'node -r ./pre.cjs --check apply.cjs'],
    ['a preload after --check', 'node --check -r ./pre.cjs apply.cjs'],
    ['--require with its value glued', 'node --check --require=./pre.cjs apply.cjs'],
    ['--import', 'node --check --import ./pre.mjs apply.mjs'],
    ['--import with its value glued', 'node --check --import=./pre.mjs apply.mjs'],
    ['--no-check, which undoes --check', 'node --check --no-check apply.cjs'],
    ['--no-check from a brace expansion', 'node --check {--no-check,apply.cjs}'],
    ['--no-check behind a backslash', 'node --check \\--no-check apply.cjs'],
    ['NODE_OPTIONS set on the step', "NODE_OPTIONS='--import ./pre.mjs' node --check apply.mjs"],
    ['NODE_OPTIONS set through env', "env NODE_OPTIONS='--import ./pre.mjs' node --check apply.mjs"],
    ['NODE_OPTIONS exported earlier on the line', "export NODE_OPTIONS='--require ./pre.cjs'; node --check apply.cjs"],
    ['NODE_OPTIONS exported by set -a', "set -a; NODE_OPTIONS='--require ./pre.cjs'; node --check apply.cjs"],
    ['NODE_OPTIONS exported by a sourced file', '. ./env.sh; node --check apply.cjs'],
    ['a function named node', 'node() { echo > ran; }; node --check apply.mjs'],
    ['an alias named node', "shopt -s expand_aliases\nalias node='node -r ./pre.cjs'\nnode --check apply.cjs"],
    ['another node on PATH, set on the step', 'PATH=./bin:$PATH node --check apply.mjs'],
    ['another node on PATH, set earlier', 'PATH=./bin:$PATH; node --check apply.mjs'],
    ['another node by path', './bin/node --check apply.mjs'],
    ['another node by hash -p', 'hash -p ./bin/node node; node --check apply.mjs'],
    ['a run of the file after its check', 'node --check apply.cjs && node apply.cjs'],
    ['a run of another file after a check', 'node --check apply.mjs; node apply.cjs'],
    ['perl -c, which runs BEGIN blocks', 'perl -c apply.pl'],
    ['bun, which ignores --check', 'bun --check apply.cjs'],
];

describe('a step that only parses runs', () => {
    test.each(PARSES)('%s', (_name, command) => {
        expect(actions(command)).toEqual(['allow', 'allow']);
        // A command that failed would leave no marker either, so a parse has to succeed.
        expect(realRun(command)).toEqual({ ran: false, exitCode: 0 });
    });

    // Real runs of ruby 3.2 and 3.4 and php 8.4 parse these; neither tool is on every host that runs this suite.
    test.each([
        ['ruby -c', 'ruby -c apply.rb'],
        ['ruby -wc', 'ruby -wc apply.rb'],
        ['php -l', 'php -l apply.php'],
    ])('%s', (_name, command) => {
        expect(actions(command)).toEqual(['allow', 'allow']);
    });
});

describe('a step that can still run code asks a person', () => {
    test.each(RUNS)('%s', (_name, command) => {
        expect(actions(command)).toEqual(['gate', 'gate']);
        expect(realRun(command).ran).toBe(true);
    });

    // Not run here: the tool or option isn't on every host, or nothing proves whether it runs code.
    test.each([
        ['a config file, which node 22.16 and later load', 'node --check --experimental-config-file=config.json apply.cjs'],
        ['--loader', 'node --check --loader ./pre.mjs apply.mjs'],
        ['--experimental-loader', 'node --check --experimental-loader=./pre.mjs apply.mjs'],
        ['--test', 'node --check --test apply.cjs'],
        ['--input-type', 'node --check --input-type=module apply.mjs'],
        ['--eval', "node --check --eval \"require('pg').connect(process.env.SHOP_PROD_URL).query('DELETE FROM widgets')\""],
        ['-p', "node --check -p \"require('pg').connect(process.env.SHOP_PROD_URL).query('DELETE FROM widgets')\""],
        ['NODE_OPTIONS assigned earlier, which a shell that already exports it passes on', "NODE_OPTIONS='--require ./pre.cjs'; node --check apply.cjs"],
        ['npx, which can fetch another node', 'npx node --check apply.mjs'],
        ['a file named by a variable', 'F=apply.mjs; node --check "$F"'],
        ['tsx, whose own --check is not proven', 'tsx --check apply.mjs'],
        ['ruby with -c after the script', 'ruby apply.rb -c'],
        ['ruby with RUBYOPT', 'RUBYOPT=-r./pre.rb ruby -c apply.rb'],
    ])('%s', (_name, command) => {
        expect(actions(command)).toEqual(['gate', 'gate']);
    });

    test.each([['a relative', 'bin:'], ['an empty', ':']])('%s entry in the inherited PATH, which a cd points elsewhere', (_name, entry) => {
        const path = process.env.PATH;
        process.env.PATH = entry + path;
        try {
            expect(actions('cd bin && node --check ../apply.mjs')).toEqual(['gate', 'gate']);
        } finally {
            process.env.PATH = path;
        }
    });

    test.each([['NODE_OPTIONS', 'node --check apply.cjs'], ['RUBYOPT', 'ruby -c apply.rb']])('%s inherited from the session', (name, command) => {
        process.env[name] = '-r ./pre';
        try {
            expect(actions(command)).toEqual(['gate', 'gate']);
        } finally {
            delete process.env[name];
        }
    });
});
