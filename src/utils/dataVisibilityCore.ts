import { formatDateToYYYYMMDD } from './dateUtils';

export const isVirtualDebtAccountName = (name?: string | null): boolean => {
    const trimmed = (name || '').trim();
    return trimmed === 'TK KN' || trimmed === 'TK Nợ NCC';
};

export const isVirtualDebtTransaction = (tx?: {
    account_name?: string | null;
    account?: { name?: string | null } | Array<{ name?: string | null }> | null;
    code?: string | null;
} | null): boolean => {
    if (!tx) return false;
    const relName = Array.isArray(tx.account) ? tx.account[0]?.name : tx.account?.name;
    const accName = tx.account_name ?? relName ?? null;
    if (isVirtualDebtAccountName(accName)) return true;
    const code = (tx.code || '').trim();
    return code.startsWith('PT(N)-') || code.startsWith('PC(N)-');
};

export interface AssigneeRecordLike {
    assigned_user_id?: string | number | null;
    employee_id?: string | number | null;
    assignees?: Array<{
        employee_id?: string | number | null;
        employee?: { id?: string | number | null } | null;
    }> | null;
}

/**
 * Matches an order/voucher/transaction/debt against an employee filter by checking BOTH
 * the header column (`assigned_user_id` / `employee_id`) AND the `*_assignees` junction rows,
 * without truncating co-assignees from the embedded array.
 */
export const matchesAssignedEmployee = (
    record: AssigneeRecordLike | null | undefined,
    employeeId?: number | string | null
): boolean => {
    if (employeeId === undefined || employeeId === null || employeeId === '') return true;
    if (!record) return false;
    const target = String(employeeId);
    if (record.assigned_user_id !== undefined && record.assigned_user_id !== null && String(record.assigned_user_id) === target) {
        return true;
    }
    if (record.employee_id !== undefined && record.employee_id !== null && String(record.employee_id) === target) {
        return true;
    }
    if (Array.isArray(record.assignees)) {
        return record.assignees.some((a) => {
            const id = a?.employee_id ?? a?.employee?.id;
            return id !== undefined && id !== null && String(id) === target;
        });
    }
    return false;
};

/**
 * Partners with zero rows in `vgvina_partner_facilities` are company-wide (shared) partners
 * and must remain visible when filtering by a specific branch.
 */
export const matchesPartnerFacilityFilter = (
    partnerFacilities: Array<{ facility_id?: string | null }> | null | undefined,
    facilityId?: string | null
): boolean => {
    if (!facilityId) return true;
    if (!partnerFacilities || partnerFacilities.length === 0) return true;
    return partnerFacilities.some((f) => f?.facility_id === facilityId);
};

export interface StatementActivityLike {
    id: string;
    code: string;
    date: string;
    description: string;
    increase: number;
    decrease: number;
    type: string;
    notes?: string;
    isOpening?: boolean;
}

export interface StatementSplitResult<T extends StatementActivityLike> {
    openingBalance: number;
    activities: Array<T & { isOpening?: boolean }>;
}

/**
 * Splits chronological partner ledger activities around `[fromStr .. toStr]` in VN local calendar,
 * accumulating all pre-period movements into `openingBalance` and prepending a synthetic
 * `OPENING_BALANCE` row when `fromStr` is active and `openingBalance !== 0`.
 */
export const splitStatementOpeningBalance = <T extends StatementActivityLike>(
    allChronological: T[],
    fromStr?: string,
    toStr?: string
): StatementSplitResult<T> => {
    let openingBalance = 0;
    const inPeriod: T[] = [];

    for (const act of allChronological) {
        const ymd = formatDateToYYYYMMDD(act.date);
        if (fromStr && ymd && ymd < fromStr) {
            openingBalance += (Number(act.increase) || 0) - (Number(act.decrease) || 0);
            continue;
        }
        if (toStr && ymd && ymd > toStr) {
            continue;
        }
        inPeriod.push(act);
    }

    if (fromStr && openingBalance !== 0) {
        const openingRow = {
            id: `opening_${fromStr}`,
            code: 'ĐẦU KỲ',
            date: `${fromStr}T00:00:00+07:00`,
            description: 'Số dư công nợ đầu kỳ',
            increase: openingBalance > 0 ? openingBalance : 0,
            decrease: openingBalance < 0 ? Math.abs(openingBalance) : 0,
            type: 'OPENING_BALANCE',
            notes: `Lũy kế trước ngày ${fromStr.split('-').reverse().join('/')}`,
            isOpening: true,
        } as unknown as T;
        return {
            openingBalance,
            activities: [openingRow, ...inPeriod],
        };
    }

    return {
        openingBalance,
        activities: inPeriod,
    };
};
