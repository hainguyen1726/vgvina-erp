import { Product } from '../../types';
import { toVnEndOfDay, toVnStartOfDay } from './dateUtils';

const round4 = (n: number) => Math.round(n * 10000) / 10000;

export const isEffectiveStatus = (status?: string | null) =>
    status === 'COMPLETED' || status === 'DELIVERED';

/**
 * Computes weighted average purchase unit cost per product_id from COMPLETED/DELIVERED PO items.
 */
export function computeWeightedAverageCosts(purchaseItems: any[]): Map<string, number> {
    const acc = new Map<string, { qty: number; value: number }>();
    for (const it of purchaseItems || []) {
        if (!isEffectiveStatus(it.order?.status)) continue;
        const qty = Number(it.quantity) || 0;
        const price = Number(it.price) || 0;
        if (qty <= 0) continue;
        const cur = acc.get(it.product_id) || { qty: 0, value: 0 };
        cur.qty += qty;
        cur.value += qty * price;
        acc.set(it.product_id, cur);
    }

    const avgCostMap = new Map<string, number>();
    for (const [pid, v] of acc.entries()) {
        if (v.qty > 0) {
            avgCostMap.set(pid, v.value / v.qty);
        }
    }
    return avgCostMap;
}

/**
 * Computes product sales & net profit (using weighted average cost and net sold qty = totalQty - returnQty).
 */
export function computeProductSalesReport(params: {
    salesItems: any[];
    returnItems: any[];
    avgCostMap: Map<string, number>;
    facilityId?: string;
    orderFacilityMap?: Map<string, { facility_id?: string; isPurchase?: boolean }>;
}) {
    const { salesItems, returnItems, avgCostMap, facilityId, orderFacilityMap } = params;
    const reportMap: Record<string, any> = {};

    const ensureItem = (p: any) => {
        if (!reportMap[p.id]) {
            reportMap[p.id] = {
                productId: p.id,
                sku: p.sku,
                name: p.name,
                category: p.category?.name || 'Chưa phân loại',
                unit: p.unit,
                totalQty: 0,
                totalRevenue: 0,
                totalCost: 0,
                returnQty: 0,
                returnVal: 0,
                fallbackPrice: Number(p.price) || 0
            };
        }
    };

    for (const item of salesItems || []) {
        const p = item.product;
        if (!p) continue;
        ensureItem(p);
        const qty = Number(item.quantity) || 0;
        const price = Number(item.price) || 0;
        reportMap[p.id].totalQty += qty;
        reportMap[p.id].totalRevenue += Math.round(qty * price);
    }

    for (const item of returnItems || []) {
        const p = item.product;
        if (!p) continue;
        const rel = orderFacilityMap?.get(item.voucher?.related_order_id);
        if (rel?.isPurchase) continue; // Supplier returns are not customer sales returns
        if (facilityId && rel?.facility_id !== facilityId) continue;

        ensureItem(p);
        const qty = Number(item.quantity) || 0;
        const price = Number(item.price) || 0;
        reportMap[p.id].returnQty += qty;
        reportMap[p.id].returnVal += Math.round(qty * price);
    }

    return Object.values(reportMap).map((item: any) => {
        const unitCost = avgCostMap.has(item.productId)
            ? avgCostMap.get(item.productId)!
            : item.fallbackPrice;
        const netQty = round4(item.totalQty - item.returnQty);
        const totalCost = Math.round(netQty * unitCost);
        const netRevenue = item.totalRevenue - item.returnVal;
        return {
            productId: item.productId,
            sku: item.sku,
            name: item.name,
            category: item.category,
            unit: item.unit,
            totalQty: round4(item.totalQty),
            totalRevenue: item.totalRevenue,
            totalCost,
            returnQty: round4(item.returnQty),
            returnVal: item.returnVal,
            netRevenue,
            profit: netRevenue - totalCost
        };
    });
}

/**
 * Computes beginning, in, out, and ending inventory in O(N + M) using indexed Maps.
 */
export function computeInventorySummary(params: {
    products: Product[];
    salesItems: any[];
    purchaseItems: any[];
    transferItems: any[];
    scrappingItems: any[];
    returnItems: any[];
    returnOrderMap: Map<string, { facilityId: string; isPurchase: boolean }>;
    avgCostMap?: Map<string, number>;
    startDate?: string;
    endDate?: string;
    facilityId?: string;
}) {
    const {
        products,
        salesItems,
        purchaseItems,
        transferItems,
        scrappingItems,
        returnItems,
        returnOrderMap,
        avgCostMap,
        startDate,
        endDate,
        facilityId
    } = params;

    const startTS = startDate ? new Date(toVnStartOfDay(startDate)).getTime() : 0;
    const endTS = endDate ? new Date(toVnEndOfDay(endDate)).getTime() : Infinity;

    const accMap = new Map<string, { beginning: number; qtyIn: number; qtyOut: number }>();
    const addMovement = (productId: string, ts: number, deltaIn: number, deltaOut: number) => {
        if (!productId || isNaN(ts)) return;
        let rec = accMap.get(productId);
        if (!rec) {
            rec = { beginning: 0, qtyIn: 0, qtyOut: 0 };
            accMap.set(productId, rec);
        }
        if (ts < startTS) {
            rec.beginning += deltaIn - deltaOut;
        } else if (ts <= endTS) {
            rec.qtyIn += deltaIn;
            rec.qtyOut += deltaOut;
        }
    };

    const inFacility = (fid: any) => !facilityId || fid === facilityId;

    for (const s of salesItems || []) {
        const fid = (s.order as any)?.facility_id;
        if (!inFacility(fid)) continue;
        const ts = new Date((s.order as any)?.order_date).getTime();
        addMovement(s.product_id, ts, 0, Number(s.quantity) || 0);
    }

    for (const pu of purchaseItems || []) {
        const fid = (pu.order as any)?.facility_id;
        if (!inFacility(fid)) continue;
        const ts = new Date((pu.order as any)?.order_date).getTime();
        addMovement(pu.product_id, ts, Number(pu.quantity) || 0, 0);
    }

    for (const t of transferItems || []) {
        const tr = t.transfer as any;
        if (!tr) continue;
        const ts = new Date(tr.transfer_date).getTime();
        const qty = Number(t.quantity) || 0;
        if (inFacility(tr.from_facility_id) && (tr.status === 'PENDING' || tr.status === 'COMPLETED')) {
            addMovement(t.product_id, ts, 0, qty);
        }
        if (inFacility(tr.to_facility_id) && tr.status === 'COMPLETED') {
            addMovement(t.product_id, ts, qty, 0);
        }
    }

    for (const sc of scrappingItems || []) {
        const fid = (sc.voucher as any)?.facility_id;
        if (!inFacility(fid)) continue;
        const ts = new Date((sc.voucher as any)?.scrapping_date).getTime();
        addMovement(sc.product_id, ts, 0, Number(sc.quantity) || 0);
    }

    for (const r of returnItems || []) {
        const info = returnOrderMap.get((r.voucher as any)?.related_order_id);
        if (!info || !inFacility(info.facilityId)) continue;
        const ts = new Date((r.voucher as any)?.return_date).getTime();
        const qty = Number(r.quantity) || 0;
        // Customer return adds back to stock; Supplier return reduces stock
        if (info.isPurchase) {
            addMovement(r.product_id, ts, 0, qty);
        } else {
            addMovement(r.product_id, ts, qty, 0);
        }
    }

    return products.map(p => {
        const rec = accMap.get(p.id) || { beginning: 0, qtyIn: 0, qtyOut: 0 };
        const beginning = round4(rec.beginning);
        const qtyIn = round4(rec.qtyIn);
        const qtyOut = round4(rec.qtyOut);
        const ending = round4(beginning + qtyIn - qtyOut);
        const unitCost = avgCostMap?.has(p.id)
            ? avgCostMap.get(p.id)!
            : (Number(p.price) || 0);

        return {
            ...p,
            beginning,
            beginningValue: Math.round(beginning * unitCost),
            qtyIn,
            inValue: Math.round(qtyIn * unitCost),
            qtyOut,
            outValue: Math.round(qtyOut * unitCost),
            ending,
            endValue: Math.round(ending * unitCost)
        };
    });
}
