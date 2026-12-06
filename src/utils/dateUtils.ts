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
