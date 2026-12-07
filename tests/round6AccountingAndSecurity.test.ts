import { describe, it, expect } from 'vitest';
import {
    fetchAllRows,
    fetchInChunks,
    toNullableUuid,
    toNullableBigIntId,
    toBigIntIdArray,
    extractAssigneeIds,
    assertNoDbError,
} from '../src/utils/supabasePagination';
import { computeNetOrderAmounts } from '../src/services/orderService';
import {
    hasAnyReportPermission,
    resolveScopedFacilityId,
    NO_ACCESS_FACILITY_UUID,
    isDeactivatedUser,
} from '../src/utils/rbac';
import {
    computeWeightedAverageCosts,
    computeInventorySummary,
} from '../src/utils/inventoryReportCore';
import { normalizePartnerStatementExportData } from '../src/utils/excelUtils';

describe('Round 6: ID Sanitizers (UUID vs BIGINT) & DB Error Guard', () => {
    it('strictly distinguishes UUID entities from BIGINT user/employee IDs without cross-corruption', () => {
        const validUuid = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
        expect(toNullableUuid(`  ${validUuid}  `)).toBe(validUuid);
        expect(toNullableUuid('')).toBeNull();
        expect(toNullableUuid('43')).toBeNull();
        expect(toNullableUuid(43 as any)).toBeNull();

        expect(toNullableBigIntId(43)).toBe(43);
        expect(toNullableBigIntId('  105  ')).toBe(105);
        expect(toNullableBigIntId(0)).toBeNull();
        expect(toNullableBigIntId(-5)).toBeNull();
        expect(toNullableBigIntId('')).toBeNull();
        expect(toNullableBigIntId(validUuid)).toBeNull();

        expect(toBigIntIdArray(['12', 43, '12', '', null, validUuid, 0])).toEqual([12, 43]);
    });

    it('extracts deduplicated employee assignee IDs from nested objects or fallback column', () => {
        expect(
            extractAssigneeIds(
                [{ employee: { id: 12 } }, { employee_id: '43' }, { employee_id: 12 }],
                99
            )
        ).toEqual(['12', '43']);

        expect(extractAssigneeIds([], 43)).toEqual(['43']);
        expect(extractAssigneeIds(null, '')).toEqual([]);
    });

    it('throws immediately on PostgREST error objects via assertNoDbError', () => {
        expect(() => assertNoDbError({ error: null }, 'ok')).not.toThrow();
        expect(() => assertNoDbError(undefined, 'empty')).not.toThrow();
        const pgErr = { code: '22P02', message: 'invalid input syntax for type uuid' };
        expect(() => assertNoDbError({ error: pgErr }, 'testQuery')).toThrow();
    });
});

describe('Round 6: Pagination (fetchAllRows maxRows) & URL-safe Chunking (fetchInChunks)', () => {
    it('paginates across PostgREST 1000-row batches and respects maxRows ceiling', async () => {
        const dataset = Array.from({ length: 25 }, (_, idx) => ({ id: idx + 1 }));
        const calls: Array<[number, number]> = [];

        const full = await fetchAllRows(async (from, to) => {
            calls.push([from, to]);
            return { data: dataset.slice(from, to + 1), error: null };
        }, 10);

        expect(full).toHaveLength(25);
        expect(calls).toEqual([
            [0, 9],
            [10, 19],
            [20, 29],
        ]);

        const cappedCalls: Array<[number, number]> = [];
        const capped = await fetchAllRows(
            async (from, to) => {
                cappedCalls.push([from, to]);
                return { data: dataset.slice(from, to + 1), error: null };
            },
            10,
            15
        );
        expect(capped).toHaveLength(15);
        expect(cappedCalls).toEqual([
            [0, 9],
            [10, 14],
        ]);
    });

    it('deduplicates values, drops blank/null entries, and splits large .in() arrays into safe chunks', async () => {
        const rawIds = [
            ...Array.from({ length: 320 }, (_, i) => `id-${i}`),
            'id-5',
            '',
            '   ',
            null as any,
            undefined as any,
        ];
        const chunkSizes: number[] = [];

        const rows = await fetchInChunks(
            rawIds,
            async (chunk) => {
                chunkSizes.push(chunk.length);
                return chunk.map((id) => ({ id }));
            },
            150
        );

        expect(chunkSizes).toEqual([150, 150, 20]);
        expect(rows).toHaveLength(320);
    });
});

describe('Round 6: Accounting Invariants (Order Discount, Partner Statement Export & Inventory Valuation)', () => {
    it('computes net order total after discount without ever going negative', () => {
        const res = computeNetOrderAmounts(
            [
                { quantity: 10, price: 150_000 },
                { quantity: 2, price: 250_000 },
            ],
            2_000_000,
            200_000
        );
        expect(res).toEqual({
            subtotal: 2_000_000,
            discount: 200_000,
            netTotal: 1_800_000,
        });

        // Header-only legacy order fallback
        const headerOnly = computeNetOrderAmounts([], 900_000, 100_000);
        expect(headerOnly).toEqual({
            subtotal: 1_000_000,
            discount: 100_000,
            netTotal: 900_000,
        });

        // Guard against discount exceeding subtotal
        const clamped = computeNetOrderAmounts([{ quantity: 1, price: 100_000 }], 100_000, 250_000);
        expect(clamped.netTotal).toBe(0);
    });

    it('normalizes reversed partner statement display rows, excludes ĐẦU KỲ from movement totals, and preserves true closing balance', () => {
        // UI display order: newest row first, ĐẦU KỲ last
        const reversedWithOpening = [
            { Ngày: '15/12/2026', Mã: 'PT-02', 'Mô tả': 'Thu tiền đợt 2', Tăng: 0, Giảm: 15_000_000, Dư: 55_000_000 },
            { Ngày: '05/12/2026', Mã: 'BH-01', 'Mô tả': 'Bán hàng T12', Tăng: 30_000_000, Giảm: 0, Dư: 70_000_000 },
            { Ngày: '01/12/2026', Mã: 'ĐẦU KỲ', 'Mô tả': 'Số dư đầu kỳ (trước 01/12/2026)', Tăng: 40_000_000, Giảm: 0, Dư: 40_000_000, isOpening: true },
        ];

        const norm = normalizePartnerStatementExportData(reversedWithOpening);
        expect(norm.chronologicalData.map((r) => r['Mã'])).toEqual(['ĐẦU KỲ', 'BH-01', 'PT-02']);
        expect(norm.totalIncrease).toBe(30_000_000); // Excludes 40M opening balance!
        expect(norm.totalDecrease).toBe(15_000_000);
        expect(norm.closingBalance).toBe(55_000_000); // True ending balance, NOT 40M opening balance!

        // Reversed All-time statement without ĐẦU KỲ row
        const reversedAllTime = [
            { Ngày: '20/12/2026', Mã: 'PT-10', 'Mô tả': 'Thu hết nợ', Tăng: 0, Giảm: 10_000_000, Dư: 0 },
            { Ngày: '02/11/2026', Mã: 'BH-10', 'Mô tả': 'Đơn đầu tiên', Tăng: 10_000_000, Giảm: 0, Dư: 10_000_000 },
        ];
        const normAllTime = normalizePartnerStatementExportData(reversedAllTime);
        expect(normAllTime.chronologicalData.map((r) => r['Mã'])).toEqual(['BH-10', 'PT-10']);
        expect(normAllTime.closingBalance).toBe(0);
    });

    it('values inventory summary using weighted average purchase cost instead of selling price', () => {
        const purchaseItems = [
            { product_id: 'p1', quantity: 10, price: 100_000, order: { status: 'COMPLETED', facility_id: 'f1', order_date: '2026-11-10T03:00:00Z' } },
            { product_id: 'p1', quantity: 10, price: 140_000, order: { status: 'COMPLETED', facility_id: 'f1', order_date: '2026-12-05T03:00:00Z' } },
        ];
        const avgCostMap = computeWeightedAverageCosts(purchaseItems);
        expect(avgCostMap.get('p1')).toBe(120_000);

        const summary = computeInventorySummary({
            products: [{ id: 'p1', sku: 'SP-01', name: 'Sản phẩm A', unit: 'Cái', price: 250_000, stock: 16 } as any],
            salesItems: [
                { product_id: 'p1', quantity: 4, price: 250_000, order: { status: 'COMPLETED', facility_id: 'f1', order_date: '2026-12-06T04:00:00Z' } },
            ],
            purchaseItems,
            transferItems: [],
            scrappingItems: [],
            returnItems: [],
            returnOrderMap: new Map(),
            avgCostMap,
            startDate: '2026-12-01',
            endDate: '2026-12-31',
            facilityId: 'f1',
        });

        expect(summary).toHaveLength(1);
        expect(summary[0].beginning).toBe(10);
        expect(summary[0].beginningValue).toBe(1_200_000);
        expect(summary[0].qtyIn).toBe(10);
        expect(summary[0].qtyOut).toBe(4);
        expect(summary[0].ending).toBe(16);
        expect(summary[0].endValue).toBe(1_920_000); // 16 * 120,000 cost (not 250,000 selling price)
    });
});

describe('Round 6: Branch Isolation & RBAC Helpers', () => {
    it('prevents non-manager staff without a selected branch from querying company-wide data', () => {
        const regularStaff = { id: 43, role: 'Nhân viên', is_admin: false };
        const manager = { id: 1, role: 'Quản lý Chi nhánh', is_admin: false };

        expect(resolveScopedFacilityId('fac-uuid-1', regularStaff)).toBe('fac-uuid-1');
        expect(resolveScopedFacilityId('', regularStaff)).toBe(NO_ACCESS_FACILITY_UUID);
        expect(resolveScopedFacilityId(undefined, regularStaff)).toBe(NO_ACCESS_FACILITY_UUID);

        expect(resolveScopedFacilityId('', manager)).toBeUndefined();
        expect(resolveScopedFacilityId('fac-uuid-1', manager)).toBe('fac-uuid-1');
    });

    it('evaluates report landing permissions and deactivated user status accurately', () => {
        expect(hasAnyReportPermission({ id: 10, role: 'Nhân viên', permissions: [] })).toBe(false);
        expect(
            hasAnyReportPermission({
                id: 11,
                role: 'Nhân viên kho',
                permissions: [{ module: 'inventory', action: 'view' }],
            })
        ).toBe(true);

        expect(isDeactivatedUser({ status: 'Đã nghỉ việc' })).toBe(true);
        expect(isDeactivatedUser({ status: 'Inactive' })).toBe(true);
        expect(isDeactivatedUser({ status: 'Pending' })).toBe(false);
        expect(isDeactivatedUser({ status: 'Active' })).toBe(false);
    });
});
