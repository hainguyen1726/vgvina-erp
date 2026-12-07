import { describe, it, expect } from 'vitest';
import {
    isVirtualDebtAccountName,
    isVirtualDebtTransaction,
    matchesAssignedEmployee,
    matchesPartnerFacilityFilter,
    splitStatementOpeningBalance,
} from '../src/utils/dataVisibilityCore';
import { normalizeDbStartDate, normalizeDbEndDate } from '../src/utils/dateUtils';
import {
    isAdminUser,
    isManagerUser,
    isWarehouseUser,
    getScopedEmployeeFilter,
} from '../src/utils/rbac';

describe('Round 5: Date DB Normalization (TIMESTAMPTZ safety)', () => {
    it('expands plain YYYY-MM-DD bounds to VN +07:00 start/end of day so non-midnight rows are never dropped', () => {
        expect(normalizeDbStartDate('2026-07-09')).toBe('2026-07-09T00:00:00+07:00');
        expect(normalizeDbEndDate('2026-07-09')).toBe('2026-07-09T23:59:59.999+07:00');

        // Verify 2026-07-09 11:00:00+00 (70 real PC-* rows) and 2026-07-09 00:00:00+00 both fall inside [start .. end]
        const startMs = new Date(normalizeDbStartDate('2026-07-09')!).getTime();
        const endMs = new Date(normalizeDbEndDate('2026-07-09')!).getTime();

        const utcMidnightSameDay = new Date('2026-07-09T00:00:00Z').getTime();
        const elevenUtcSameDay = new Date('2026-07-09T11:00:00Z').getTime();
        const utcMidnightPrevDay = new Date('2026-07-08T00:00:00Z').getTime();
        const utcMidnightNextDay = new Date('2026-07-10T00:00:00Z').getTime();

        expect(utcMidnightSameDay).toBeGreaterThanOrEqual(startMs);
        expect(utcMidnightSameDay).toBeLessThanOrEqual(endMs);
        expect(elevenUtcSameDay).toBeGreaterThanOrEqual(startMs);
        expect(elevenUtcSameDay).toBeLessThanOrEqual(endMs);
        expect(utcMidnightPrevDay).toBeLessThan(startMs);
        expect(utcMidnightNextDay).toBeGreaterThan(endMs);
    });

    it('passes through full ISO timestamps and empty strings safely', () => {
        expect(normalizeDbStartDate('2026-07-09T00:00:00+07:00')).toBe('2026-07-09T00:00:00+07:00');
        expect(normalizeDbEndDate('2026-07-09T23:59:59.999+07:00')).toBe('2026-07-09T23:59:59.999+07:00');
        expect(normalizeDbStartDate('')).toBeUndefined();
        expect(normalizeDbEndDate(undefined)).toBeUndefined();
    });
});

describe('Round 5: Virtual Debt Filtering & Partner Facility Visibility', () => {
    it('identifies virtual debt accounts and PT(N)-/PC(N)- entries on both VGVINA and HKD', () => {
        expect(isVirtualDebtAccountName('TK KN')).toBe(true);
        expect(isVirtualDebtAccountName('TK Nợ NCC')).toBe(true);
        expect(isVirtualDebtAccountName('Tiền Mặt')).toBe(false);
        expect(isVirtualDebtTransaction({ account_name: 'TK KN', code: 'PT-123' })).toBe(true);
        expect(isVirtualDebtTransaction({ account_name: 'Tiền Mặt', code: 'PT(N)-1796403732391' })).toBe(true);
        expect(isVirtualDebtTransaction({ account_name: 'Tiền Mặt', code: 'PC-1796403731627' })).toBe(false);
    });

    it('keeps shared company-wide partners (zero facility links) visible when filtering by branch', () => {
        expect(matchesPartnerFacilityFilter([], 'fac-hn')).toBe(true);
        expect(matchesPartnerFacilityFilter(null, 'fac-hn')).toBe(true);
        expect(matchesPartnerFacilityFilter([{ facility_id: 'fac-hn' }], 'fac-hn')).toBe(true);
        expect(matchesPartnerFacilityFilter([{ facility_id: 'fac-hcm' }], 'fac-hn')).toBe(false);
        expect(matchesPartnerFacilityFilter([{ facility_id: 'fac-hcm' }], null)).toBe(true);
    });
});

describe('Round 5: Employee Matching & Scoped RBAC Visibility', () => {
    it('matches assigned employee via header column OR assignees list without dropping co-assignees', () => {
        const legacyHeaderOnly = { assigned_user_id: 43, assignees: [] };
        const multiAssigneeOrder = {
            assigned_user_id: 12,
            assignees: [{ employee_id: 12, employee: { id: 12 } }, { employee: { id: 43 } }],
        };
        expect(matchesAssignedEmployee(legacyHeaderOnly, 43)).toBe(true);
        expect(matchesAssignedEmployee(legacyHeaderOnly, 22)).toBe(false);
        expect(matchesAssignedEmployee(multiAssigneeOrder, 43)).toBe(true);
        expect(matchesAssignedEmployee(multiAssigneeOrder, undefined)).toBe(true);
    });

    it('grants Admin Eco manager visibility, Warehouse keeper warehouse/purchase visibility, and scopes regular staff', () => {
        const adminEco = { id: 41, role: 'Admin Eco', legacy_role: 'Nhân viên Admin Eco', is_admin: false };
        expect(isAdminUser(adminEco)).toBe(false);
        expect(isManagerUser(adminEco)).toBe(true);
        expect(getScopedEmployeeFilter(adminEco, 'sales')).toBeUndefined();
        expect(getScopedEmployeeFilter(adminEco, 'debt')).toBeUndefined();

        const warehouseStaff = { id: 22, role: 'Nhân viên kho', legacy_role: 'nhanvien_kho', is_admin: false };
        expect(isWarehouseUser(warehouseStaff)).toBe(true);
        expect(getScopedEmployeeFilter(warehouseStaff, 'purchase')).toBeUndefined();
        expect(getScopedEmployeeFilter(warehouseStaff, 'warehouse')).toBeUndefined();

        const regularStaff = { id: 43, role: 'Nhân viên', legacy_role: 'Guest', is_admin: false };
        expect(getScopedEmployeeFilter(regularStaff, 'sales')).toBe(43);
        expect(getScopedEmployeeFilter(regularStaff, 'finance')).toBe(43);
        expect(getScopedEmployeeFilter(regularStaff, 'debt')).toBe(43);
        expect(getScopedEmployeeFilter(regularStaff, 'warehouse')).toBeUndefined();
    });
});

describe('Round 5: Partner Statement Opening Balance Calculation', () => {
    it('accumulates pre-period activities into an OPENING_BALANCE row and preserves accurate closing balance', () => {
        const all = [
            { id: '1', code: 'SO-1', date: '2026-11-10T00:00:00Z', description: 'Đơn T11', increase: 50_000_000, decrease: 0, type: 'SALES_ORDER' },
            { id: '2', code: 'PT-1', date: '2026-11-20T00:00:00Z', description: 'Thu T11', increase: 0, decrease: 10_000_000, type: 'PAYMENT_RECEIVED' },
            { id: '3', code: 'PT-2', date: '2026-12-03T00:00:00Z', description: 'Thu T12', increase: 0, decrease: 15_000_000, type: 'PAYMENT_RECEIVED' },
        ];

        const res = splitStatementOpeningBalance(all, '2026-12-01', '2026-12-31');
        expect(res.openingBalance).toBe(40_000_000);
        expect(res.activities).toHaveLength(2);
        expect(res.activities[0].type).toBe('OPENING_BALANCE');
        expect(res.activities[0].isOpening).toBe(true);
        expect(res.activities[0].increase).toBe(40_000_000);
        expect(res.activities[1].code).toBe('PT-2');

        const closing = res.activities.reduce((b, a) => b + a.increase - a.decrease, 0);
        expect(closing).toBe(25_000_000);
    });
});
