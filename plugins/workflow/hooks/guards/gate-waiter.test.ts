import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { pollDeliveredSteps } from './block-destructive-core';

describe('a waiting gate keeps a heartbeat the host can see', () => {
    let sqlite: typeof import('bun:sqlite');
    let dir: string;
    beforeEach(async () => {
        sqlite = await import('bun:sqlite');
        dir = mkdtempSync(join(tmpdir(), 'gate-waiters-'));
    });
    afterEach(() => {
        mock.module('bun:sqlite', () => sqlite);
        rmSync(dir, { recursive: true, force: true });
    });

    /** The `delivered` table stays empty for `emptyReads` reads, then holds the owner's rejection. */
    function host(emptyReads: number): void {
        let reads = 0;
        mock.module('bun:sqlite', () => ({
            Database: class {
                exec(): void {}
                prepare() {
                    return { get: () => (++reads > emptyReads ? { status: 'failed', gate_receipt: null, error: null } : undefined) };
                }
                close(): void {}
            },
        }));
    }

    test('from its first read until it has the answer, then gone', () => {
        host(2);
        const steps = pollDeliveredSteps('gate-1-abc', 60_000, 'receipt', undefined, join(dir, 'waiters'));
        expect(steps.next()).toEqual({ value: 500, done: false });
        expect(existsSync(join(dir, 'waiters', 'gate-1-abc'))).toBe(true);
        expect(steps.next()).toEqual({ value: 500, done: false });
        expect(steps.next()).toEqual({ value: 'denied', done: true });
        expect(existsSync(join(dir, 'waiters', 'gate-1-abc'))).toBe(false);
    });

    test('none for a request id that is not a plain name', () => {
        host(0);
        expect([...pollDeliveredSteps('../escape', 60_000, 'receipt', undefined, join(dir, 'waiters'))]).toEqual([]);
        expect(existsSync(join(dir, 'escape'))).toBe(false);
        expect(existsSync(join(dir, 'waiters'))).toBe(false);
    });
});
