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

describe('a dd whose line writes to a disk device is held', () => {
    test.each([
        ['dd if=x of=/dev/sda'],
        ['dd if=x > /dev/sda'],
        ['dd if=x >> /dev/nvme0n1'],
        ['dd if=x | tee /dev/sda'],
        ['dd if=x | sudo tee /dev/sda'],
        ['dd if=x 2>/dev/sda 1>&2'],
        ['dd if=x 2> /dev/sda'],
        ['dd if=x >&2 2>/dev/sda'],
        ['dd if=x &> /dev/sda'],
        ['(dd if=x) > /dev/sda'],
        ['{ dd if=x; } > /dev/sda'],
        ['f() { dd if=x; }; f > /dev/sda'],
        ['exec > /dev/sda; dd if=x'],
        ['dd if=x > out.bin; cat out.bin > /dev/sda'],
    ])('%s', (command) => {
        expect(verdict(command)).toBe('gate');
    });
});
