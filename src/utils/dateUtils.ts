export const formatDate = (date: string | Date | null | undefined): string => {
    if (!date) return '';
    const d = new Date(date);
    if (isNaN(d.getTime())) return '';
    const day = String(d.getDate()).padStart(2, '0');
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const year = d.getFullYear();
    return `${day}/${month}/${year}`;
};

export const formatDateTime = (date: string | Date | null | undefined): string => {
    if (!date) return '';
    const d = new Date(date);
    if (isNaN(d.getTime())) return '';
    const day = String(d.getDate()).padStart(2, '0');
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const year = d.getFullYear();
    const hours = String(d.getHours()).padStart(2, '0');
    const minutes = String(d.getMinutes()).padStart(2, '0');
    return `${day}/${month}/${year} ${hours}:${minutes}`;
};

/**
 * Formats a date or timestamp into YYYY-MM-DD in local time (e.g. UTC+7),
 * avoiding off-by-one day shifts when ISO strings end in Z / UTC midnight-7h.
 */
export const formatDateToYYYYMMDD = (date: string | Date | null | undefined): string => {
    if (!date) return '';
    if (typeof date === 'string') {
        const trimmed = date.trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
            return trimmed;
        }
        // Date-only prefix without time/timezone info
        if (!trimmed.includes('T') && !trimmed.includes('Z') && !/[+-]\d{2}:?\d{2}$/.test(trimmed)) {
            const match = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
            if (match) return match[1];
        }
    }
    const d = typeof date === 'string' ? new Date(date) : date;
    if (isNaN(d.getTime())) return '';
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
};

export const toVnStartOfDay = (yyyyMmDd: string): string => `${yyyyMmDd}T00:00:00+07:00`;

export const toVnEndOfDay = (yyyyMmDd: string): string => `${yyyyMmDd}T23:59:59.999+07:00`;

/**
 * Normalizes a plain YYYY-MM-DD lower bound into VN start-of-day TIMESTAMPTZ
 * (`YYYY-MM-DDT00:00:00+07:00`) while passing full ISO timestamps through unchanged.
 */
export const normalizeDbStartDate = (dateStr?: string | null): string | undefined => {
    if (!dateStr) return undefined;
    const trimmed = dateStr.trim();
    if (!trimmed) return undefined;
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
        return toVnStartOfDay(trimmed);
    }
    return trimmed;
};

/**
 * Normalizes a plain YYYY-MM-DD upper bound into VN end-of-day TIMESTAMPTZ
 * (`YYYY-MM-DDT23:59:59.999+07:00`) so non-midnight TIMESTAMPTZ rows on the end date
 * are never silently excluded by PostgreSQL's `<= 'YYYY-MM-DD 00:00:00+00'` cast.
 */
export const normalizeDbEndDate = (dateStr?: string | null): string | undefined => {
    if (!dateStr) return undefined;
    const trimmed = dateStr.trim();
    if (!trimmed) return undefined;
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
        return toVnEndOfDay(trimmed);
    }
    return trimmed;
};

export const getTodayYYYYMMDD = (now: Date = new Date()): string => formatDateToYYYYMMDD(now);

export interface TimeFilterDateRange {
    fromDate: Date | null;
    toDate: Date | null;
    fromStr?: string;
    toStr?: string;
}

/**
 * Computes local-calendar start/end Date objects and YYYY-MM-DD bounds for
 * FilterBar labels without UTC off-by-one shifts or Date mutation bugs.
 */
export const getTimeFilterDateRange = (
    filter: string,
    customDates?: { from?: Date | string; to?: Date | string },
    nowInput: Date = new Date()
): TimeFilterDateRange => {
    const now = new Date(nowInput.getTime());
    const startOf = (d: Date): Date => {
        const res = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
        return res;
    };
    const endOf = (d: Date): Date => {
        const res = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);
        return res;
    };

    let fromDate: Date | null = null;
    let toDate: Date | null = null;

    switch (filter) {
        case 'Hôm nay': {
            fromDate = startOf(now);
            toDate = endOf(now);
            break;
        }
        case 'Hôm qua': {
            const y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
            fromDate = startOf(y);
            toDate = endOf(y);
            break;
        }
        case 'Tuần này': {
            const day = now.getDay();
            const diffToMonday = day === 0 ? -6 : 1 - day;
            const mon = new Date(now.getFullYear(), now.getMonth(), now.getDate() + diffToMonday);
            fromDate = startOf(mon);
            toDate = endOf(now);
            break;
        }
        case 'Tháng này': {
            fromDate = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
            toDate = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
            break;
        }
        case 'Tháng trước': {
            fromDate = new Date(now.getFullYear(), now.getMonth() - 1, 1, 0, 0, 0, 0);
            toDate = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59, 999);
            break;
        }
        case 'Quý này': {
            const quarter = Math.floor(now.getMonth() / 3);
            fromDate = new Date(now.getFullYear(), quarter * 3, 1, 0, 0, 0, 0);
            toDate = new Date(now.getFullYear(), (quarter + 1) * 3, 0, 23, 59, 59, 999);
            break;
        }
        case 'Quý trước': {
            const prevQuarter = Math.floor(now.getMonth() / 3) - 1;
            const qYear = prevQuarter < 0 ? now.getFullYear() - 1 : now.getFullYear();
            const qMonth = prevQuarter < 0 ? 9 : prevQuarter * 3;
            fromDate = new Date(qYear, qMonth, 1, 0, 0, 0, 0);
            toDate = new Date(qYear, qMonth + 3, 0, 23, 59, 59, 999);
            break;
        }
        case 'Năm nay': {
            fromDate = new Date(now.getFullYear(), 0, 1, 0, 0, 0, 0);
            toDate = new Date(now.getFullYear(), 11, 31, 23, 59, 59, 999);
            break;
        }
        case 'Năm trước': {
            fromDate = new Date(now.getFullYear() - 1, 0, 1, 0, 0, 0, 0);
            toDate = new Date(now.getFullYear() - 1, 11, 31, 23, 59, 59, 999);
            break;
        }
        case 'Tùy chọn': {
            if (customDates?.from) {
                const rawFrom = typeof customDates.from === 'string'
                    ? new Date(`${formatDateToYYYYMMDD(customDates.from)}T00:00:00`)
                    : customDates.from;
                if (!isNaN(rawFrom.getTime())) fromDate = startOf(rawFrom);
            }
            if (customDates?.to) {
                const rawTo = typeof customDates.to === 'string'
                    ? new Date(`${formatDateToYYYYMMDD(customDates.to)}T00:00:00`)
                    : customDates.to;
                if (!isNaN(rawTo.getTime())) toDate = endOf(rawTo);
            }
            break;
        }
        case 'All time':
        case 'All':
        default:
            return { fromDate: null, toDate: null };
    }

    return {
        fromDate,
        toDate,
        fromStr: fromDate ? formatDateToYYYYMMDD(fromDate) : undefined,
        toStr: toDate ? formatDateToYYYYMMDD(toDate) : undefined,
    };
};

/**
 * Checks whether a date string / timestamp falls inside a local YYYY-MM-DD range
 * safely (handles plain YYYY-MM-DD as well as UTC/offset ISO timestamps).
 */
export const isDateInFilterRange = (
    dateValue: string | Date | null | undefined,
    range: TimeFilterDateRange
): boolean => {
    if (!range.fromDate && !range.toDate) return true;
    const ymd = formatDateToYYYYMMDD(dateValue);
    if (!ymd) return false;
    if (range.fromStr && ymd < range.fromStr) return false;
    if (range.toStr && ymd > range.toStr) return false;
    return true;
};
