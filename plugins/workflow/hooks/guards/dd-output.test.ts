import { describe, expect, test } from 'bun:test';

import { evaluateBashCommand } from './block-destructive-core';

const CWD = '/srv/example-repo';
const verdict = (command: string) => evaluateBashCommand(command, { cwd: CWD }).action;

describe('a dd that only writes to stdout, /dev/null or a file here passes', () => {
    test.each([
        ['dd if=x.js bs=1 skip=10 count=20'],
        ['dd if=x.js bs=1 skip=10 count=20 2>/dev/null'],
        ['dd if=x.js bs=1 count=20 > /dev/null'],
        ['dd if=x.js bs=1 count=20 > out.bin'],
        ['dd if=x.js bs=1 count=20 >> build/out.bin'],
    ])('%s', (command) => {
        expect(verdict(command)).toBe('allow');
    });
});
