import { describe, it, expect } from 'vitest';
import { formatDateToYYYYMMDD, toVnEndOfDay, toVnStartOfDay } from '../src/utils/dateUtils';

describe('dateUtils (UTC+7 timezone safety)', () => {
    it('preserves plain YYYY-MM-DD strings without shifting', () => {
        expect(formatDateToYYYYMMDD('2026-12-06')).toBe('2026-12-06');
    });

    it('converts UTC timestamp 17:30Z (00:30+07:00 next day) to local calendar date', () => {
        const iso = '2026-12-05T17:30:00.000Z';
        const d = new Date(iso);
        const expected = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        expect(formatDateToYYYYMMDD(iso)).toBe(expected);
        // When timezone offset is UTC+7, local calendar date is 2026-12-06
        if (d.getTimezoneOffset() === -420) {
            expect(formatDateToYYYYMMDD(iso)).toBe('2026-12-06');
        }
    });

    it('returns empty string for null, undefined, or invalid input', () => {
        expect(formatDateToYYYYMMDD(null)).toBe('');
        expect(formatDateToYYYYMMDD(undefined)).toBe('');
        expect(formatDateToYYYYMMDD('not-a-date')).toBe('');
    });

    it('builds VN (+07:00) start and end of day boundaries', () => {
        expect(toVnStartOfDay('2026-12-06')).toBe('2026-12-06T00:00:00+07:00');
        expect(toVnEndOfDay('2026-12-06')).toBe('2026-12-06T23:59:59.999+07:00');
    });
});
