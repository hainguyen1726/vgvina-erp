import { describe, it, expect } from 'vitest';
import {
    computeInventorySummary,
    computeProductSalesReport,
    computeWeightedAverageCosts
} from '../src/utils/inventoryReportCore';
import { Product } from '../types';

const sampleProducts: Product[] = [
    {
        id: 'p1',
        sku: 'SP001',
        name: 'Sản phẩm 1',
        unit: 'kg',
        category: 'Cat A',
        quantity: 0,
        warehouse: 'Kho NT',
        price: 150000 // selling price
    }
];

describe('inventoryReportCore (T08, T09, Profit Cost)', () => {
    it('computes weighted average cost ignoring PENDING/CANCELLED purchase orders and deducts returned cost in profit', () => {
        const avgCosts = computeWeightedAverageCosts([
            { product_id: 'p1', quantity: 10, price: 80000, order: { status: 'COMPLETED' } },
            { product_id: 'p1', quantity: 10, price: 100000, order: { status: 'DELIVERED' } },
            { product_id: 'p1', quantity: 100, price: 10000, order: { status: 'PENDING' } } // ignored
        ]);

        expect(avgCosts.get('p1')).toBe(90000);

        const report = computeProductSalesReport({
            salesItems: [
                { product: sampleProducts[0], quantity: 5, price: 150000 }
            ],
            returnItems: [
                { product: sampleProducts[0], quantity: 2, price: 150000, voucher: { related_order_id: 'so-1' } }
            ],
            avgCostMap: avgCosts,
            orderFacilityMap: new Map([['so-1', { facility_id: 'f1', isPurchase: false }]])
        });

        expect(report[0].totalQty).toBe(5);
        expect(report[0].returnQty).toBe(2);
        expect(report[0].netRevenue).toBe(450000); // 3 * 150,000
        expect(report[0].totalCost).toBe(270000);  // 3 * 90,000 (weighted avg cost)
        expect(report[0].profit).toBe(180000);
    });

    it('T09: computes 2-step internal transfer and PO vs SO return direction accurately', () => {
        const returnOrderMap = new Map([
            ['so-1', { facilityId: 'f-nt', isPurchase: false }],
            ['po-1', { facilityId: 'f-nt', isPurchase: true }]
        ]);

        // Source facility f-nt:
        // Before period: +20 purchase
        // In period: -5 transfer out (PENDING), +2 customer return, -3 supplier return => ending = 20 - 5 + 2 - 3 = 14
        const ntSummary = computeInventorySummary({
            products: sampleProducts,
            salesItems: [],
            purchaseItems: [
                { product_id: 'p1', quantity: 20, order: { facility_id: 'f-nt', order_date: '2026-11-20T10:00:00+07:00' } }
            ],
            transferItems: [
                { product_id: 'p1', quantity: 5, transfer: { from_facility_id: 'f-nt', to_facility_id: 'f-hn', status: 'PENDING', transfer_date: '2026-12-02T10:00:00+07:00' } }
            ],
            scrappingItems: [],
            returnItems: [
                { product_id: 'p1', quantity: 2, voucher: { related_order_id: 'so-1', return_date: '2026-12-03T10:00:00+07:00' } },
                { product_id: 'p1', quantity: 3, voucher: { related_order_id: 'po-1', return_date: '2026-12-04T10:00:00+07:00' } }
            ],
            returnOrderMap,
            startDate: '2026-12-01',
            endDate: '2026-12-31',
            facilityId: 'f-nt'
        });

        expect(ntSummary[0].beginning).toBe(20);
        expect(ntSummary[0].qtyIn).toBe(2);
        expect(ntSummary[0].qtyOut).toBe(8);
        expect(ntSummary[0].ending).toBe(14);

        // Destination facility f-hn must NOT receive PENDING transfer
        const hnSummary = computeInventorySummary({
            products: sampleProducts,
            salesItems: [],
            purchaseItems: [],
            transferItems: [
                { product_id: 'p1', quantity: 5, transfer: { from_facility_id: 'f-nt', to_facility_id: 'f-hn', status: 'PENDING', transfer_date: '2026-12-02T10:00:00+07:00' } }
            ],
            scrappingItems: [],
            returnItems: [],
            returnOrderMap,
            startDate: '2026-12-01',
            endDate: '2026-12-31',
            facilityId: 'f-hn'
        });

        expect(hnSummary[0].qtyIn).toBe(0);
        expect(hnSummary[0].ending).toBe(0);
    });
});
