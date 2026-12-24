import { describe, expect, test } from 'bun:test';

import { evaluateBashCommand } from './block-destructive-core';

const evaluate = (command: string) => evaluateBashCommand(command, { cwd: '/srv/example-repo' });

describe('writes to the standard streams, and reads of a device, pass', () => {
    test.each([
        ['echo x > /dev/null'],
        ['echo x > /dev/stdout'],
        ['echo x 2> /dev/stderr'],
        ['echo x 2>/dev/null >/dev/null'],
        ['cat notes.txt > out.txt'],
        ['echo x | tee out.txt'],
        ['lsblk /dev/sda'],
        ['blkid /dev/nvme0n1p1'],
        ['ls -l /dev/disk/by-id/'],
        ['df -h /dev/mapper/vg-root'],
        ['ls /dev/sda 2>/dev/null'],
    ])('%s', (command) => {
        expect(evaluate(command).action).toBe('allow');
    });
});
