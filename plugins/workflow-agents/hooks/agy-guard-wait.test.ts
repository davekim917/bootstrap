import { afterEach, describe, expect, mock, test } from 'bun:test';

import * as realCore from './guards/block-destructive-core';

const CORE = './guards/block-destructive-core';
const REAL = { ...realCore };
const HOUR = 60 * 60 * 1000;

afterEach(() => {
    REAL.nameGateWait(0, 0);
    mock.module(CORE, () => REAL);
});

/** What the agy guard files for one gated command, its wait named as its main() names it from `namedWait`. */
async function filedWait(namedWait: string | undefined): Promise<number | undefined> {
    let filed: Record<string, unknown> = {};
    mock.module(CORE, () => ({
        ...REAL,
        writeGateRequest: (...args: Parameters<typeof REAL.writeGateRequest>): string => {
            filed = JSON.parse((REAL.gateRequestContent as (...a: unknown[]) => string)('gate-1', ...args));
            return 'gate-1';
        },
        pollDeliveredSteps: function* (): Generator<number, 'timeout', void> {
            return 'timeout';
        },
    }));
    const { nameAgyGateWait } = await import('./agy-guard');
    nameAgyGateWait(namedWait, Date.now());
    REAL.runNanoclawGate('psql -h db.example.com -U app -d app -c "DELETE FROM app.events WHERE id = 1"', 'Destructive SQL');
    return filed.waitMs as number | undefined;
}

describe('the agy guard files the wait agy-supervisor derived from its registration', () => {
    test('four hours, from a four-hour registration', async () => {
        const waitMs = await filedWait('14400');
        expect(waitMs).toBeLessThanOrEqual(4 * HOUR);
        expect(waitMs).toBeGreaterThan(4 * HOUR - 5_000);
    });

    test.each([
        ['no wait from the supervisor', undefined],
        ['a malformed one', '4h'],
    ])('%s: none filed, so the host keeps the hour', async (_what, namedWait) => {
        expect(await filedWait(namedWait)).toBeUndefined();
    });
});
