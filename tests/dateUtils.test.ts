import { describe, it, expect } from 'vitest';
import {
    formatDateToYYYYMMDD,
    toVnEndOfDay,
    toVnStartOfDay,
    getTimeFilterDateRange,
    isDateInFilterRange,
    getTodayYYYYMMDD,
} from '../src/utils/dateUtils';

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

    it('computes month/quarter/year boundaries accurately including day 31 & Q1->Q4 rollover without mutating input', () => {
        const refJan = new Date(2026, 0, 15, 0, 30, 0); // 2026-01-15 00:30 local
        const origTime = refJan.getTime();

        const thisMonth = getTimeFilterDateRange('Tháng này', undefined, refJan);
        expect(thisMonth.fromStr).toBe('2026-01-01');
        expect(thisMonth.toStr).toBe('2026-01-31');

        const prevMonth = getTimeFilterDateRange('Tháng trước', undefined, refJan);
        expect(prevMonth.fromStr).toBe('2025-12-01');
        expect(prevMonth.toStr).toBe('2025-12-31');

        const prevQuarter = getTimeFilterDateRange('Quý trước', undefined, refJan);
        expect(prevQuarter.fromStr).toBe('2025-10-01');
        expect(prevQuarter.toStr).toBe('2025-12-31');

        const prevYear = getTimeFilterDateRange('Năm trước', undefined, refJan);
        expect(prevYear.fromStr).toBe('2025-01-01');
        expect(prevYear.toStr).toBe('2025-12-31');

        const thisWeek = getTimeFilterDateRange('Tuần này', undefined, refJan);
        expect(thisWeek.fromStr).toBe('2026-01-12'); // Monday
        expect(thisWeek.toStr).toBe('2026-01-15');
        expect(refJan.getTime()).toBe(origTime); // Not mutated
    });

    it('handles Sunday cleanly for Tuần này and custom range string comparison', () => {
        const sunday = new Date(2026, 11, 6, 8, 0, 0); // Sun Dec 6 2026
        expect(getTodayYYYYMMDD(sunday)).toBe('2026-12-06');
        const thisWeek = getTimeFilterDateRange('Tuần này', undefined, sunday);
        expect(thisWeek.fromStr).toBe('2026-11-30'); // Mon Nov 30
        expect(thisWeek.toStr).toBe('2026-12-06');

        const decRange = getTimeFilterDateRange('Tháng này', undefined, sunday);
        expect(decRange.fromStr).toBe('2026-12-01');
        expect(decRange.toStr).toBe('2026-12-31');
        expect(isDateInFilterRange('2026-12-31', decRange)).toBe(true);
        expect(isDateInFilterRange('2026-11-30', decRange)).toBe(false);
    });
});
