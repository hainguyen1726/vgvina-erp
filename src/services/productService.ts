import { supabase } from '../supabaseClient';
import { Product } from '../../types';
import { fetchAllRows, fetchInChunks, toNullableUuid } from '../utils/supabasePagination';
import { normalizeDbStartDate, normalizeDbEndDate } from '../utils/dateUtils';
import {
    computeInventorySummary,
    computeProductSalesReport,
    computeWeightedAverageCosts
} from '../utils/inventoryReportCore';

// After 2026-05-05 migration:
//   vgvina_products = master (no facility_id, no quantity)
//   vgvina_inventory(product_id, facility_id, quantity) = tồn kho per facility
// `Product.quantity` and `Product.warehouse` are now COMPUTED at fetch time.

type InventoryRow = { facility_id: string; quantity: number; facility?: { name?: string } };

const round4 = (n: number) => Math.round(n * 10000) / 10000;

export const productService = {
    async getProducts(facilityId?: string): Promise<Product[]> {
        const data = await fetchAllRows<any>((from, to) =>
            supabase
                .from('vgvina_products')
                .select(`
                    *,
                    category:vgvina_product_categories(name),
                    inventory:vgvina_inventory(facility_id, quantity, facility:vgvina_facilities(name))
                `)
                .order('id', { ascending: true })
                .range(from, to)
        );

        return (data || []).map((item: any) => {
            const invs: InventoryRow[] = item.inventory || [];

            let quantity = 0;
            let warehouse = '';
            if (facilityId) {
                const inv = invs.find(i => i.facility_id === facilityId);
                quantity = inv ? Number(inv.quantity) || 0 : 0;
                warehouse = inv?.facility?.name || '';
            } else {
                quantity = round4(invs.reduce((s, i) => s + (Number(i.quantity) || 0), 0));
                warehouse = invs.length > 1 ? 'Tất cả chi nhánh' : (invs[0]?.facility?.name || '');
            }

            return {
                id: item.id,
                sku: item.sku,
                name: item.name,
                unit: item.unit,
                category: item.category?.name || '',
                category_id: item.category_id,
                quantity,
                warehouse,
                facility_id: facilityId,
                price: item.price,
                // Extra (not in Product type but available for UI casts):
                inventoryByFacility: invs.map(i => ({
                    facility_id: i.facility_id,
                    facility_name: i.facility?.name || '',
                    quantity: Number(i.quantity) || 0,
                })),
            } as Product & { inventoryByFacility: { facility_id: string; facility_name: string; quantity: number }[] };
        });
    },

    // Live stock per product. If facilityId provided, returns qty at that facility;
    // otherwise returns SUM across all facilities.
    async getLiveStock(productIds: string[], facilityId?: string): Promise<{ id: string; name: string; quantity: number }[]> {
        if (!productIds || productIds.length === 0) return [];

        const [productsRows, invRows] = await Promise.all([
            fetchInChunks<any>(productIds, async (chunk) => {
                const { data, error } = await supabase
                    .from('vgvina_products')
                    .select('id, name')
                    .in('id', chunk);
                if (error) throw error;
                return data || [];
            }),
            fetchInChunks<any>(productIds, async (chunk) => {
                let q = supabase
                    .from('vgvina_inventory')
                    .select('product_id, facility_id, quantity')
                    .in('product_id', chunk);
                if (facilityId) q = q.eq('facility_id', facilityId);
                const { data, error } = await q;
                if (error) throw error;
                return data || [];
            })
        ]);

        const nameMap = new Map<string, string>();
        for (const p of productsRows) nameMap.set(p.id, p.name);

        const qtyMap = new Map<string, number>();
        for (const row of invRows) {
            qtyMap.set(row.product_id, (qtyMap.get(row.product_id) || 0) + (Number(row.quantity) || 0));
        }

        return productIds.map(pid => ({
            id: pid,
            name: nameMap.get(pid) || '',
            quantity: round4(qtyMap.get(pid) || 0),
        }));
    },

    // Returns inventory rows grouped by facility for a single product.
    async getProductInventoryByFacility(productId: string): Promise<{ facility_id: string; facility_name: string; quantity: number }[]> {
        const { data, error } = await supabase
            .from('vgvina_inventory')
            .select('facility_id, quantity, facility:vgvina_facilities(name)')
            .eq('product_id', productId);
        if (error) throw error;
        return (data || []).map((r: any) => ({
            facility_id: r.facility_id,
            facility_name: r.facility?.name || '',
            quantity: Number(r.quantity) || 0,
        }));
    },

    // Reject if SKU or name (case-insensitive, trimmed) collides with another product.
    async _assertSkuAndNameAvailable(sku: string, name: string, excludeId?: string) {
        const skuNorm = (sku || '').trim();
        const nameNorm = (name || '').trim();
        if (!skuNorm) throw new Error('SKU không được để trống');
        if (!nameNorm) throw new Error('Tên sản phẩm không được để trống');

        let query = supabase
            .from('vgvina_products')
            .select('id, sku, name')
            .or(`sku.ilike.${skuNorm},name.ilike.${nameNorm}`);
        if (excludeId) query = query.neq('id', excludeId);
        const { data, error } = await query;
        if (error) throw error;
        if (!data || data.length === 0) return;

        for (const row of data) {
            if ((row.sku || '').trim().toLowerCase() === skuNorm.toLowerCase()) {
                throw new Error(`SKU "${skuNorm}" đã tồn tại (sản phẩm: "${row.name}"). Vui lòng dùng mã khác.`);
            }
        }
        for (const row of data) {
            if ((row.name || '').trim().toLowerCase() === nameNorm.toLowerCase()) {
                throw new Error(`Tên sản phẩm "${nameNorm}" đã tồn tại (mã: "${row.sku}"). Vui lòng đặt tên khác.`);
            }
        }
    },

    async updateProduct(product: Product) {
        await this._assertSkuAndNameAvailable(product.sku, product.name, product.id);

        const { error } = await supabase
            .from('vgvina_products')
            .update({
                sku: (product.sku || '').trim(),
                name: (product.name || '').trim(),
                unit: product.unit,
                price: product.price,
                category_id: product.category_id,
            })
            .eq('id', product.id);

        if (error) {
            console.error('Error updating product:', error);
            throw error;
        }
    },

    async createProduct(product: Omit<Product, 'id'>) {
        await this._assertSkuAndNameAvailable(product.sku, product.name);

        const { data, error } = await supabase
            .from('vgvina_products')
            .insert({
                sku: (product.sku || '').trim(),
                name: (product.name || '').trim(),
                unit: product.unit,
                price: product.price,
                category_id: product.category_id,
            })
            .select()
            .single();

        if (error) {
            console.error('Error creating product:', error);
            throw error;
        }
        return data;
    },

    async bulkUpsertProducts(products: Partial<Product>[]) {
        if (!products || products.length === 0) return;

        const payload = products.map(p => ({
            ...(p.id ? { id: p.id } : {}),
            sku: (p.sku || '').trim(),
            name: (p.name || '').trim(),
            unit: p.unit,
            price: p.price || 0,
            category_id: toNullableUuid(p.category_id),
        }));

        const { data: upsertedProducts, error } = await supabase
            .from('vgvina_products')
            .upsert(payload, { onConflict: 'sku' })
            .select('id, sku');

        if (error) {
            console.error('Error bulk upserting products:', error);
            throw error;
        }

        // Sync facility inventory quantities when provided during Excel import
        const skuToId = new Map<string, string>();
        for (const row of upsertedProducts || []) {
            if (row.sku) skuToId.set(String(row.sku).trim().toLowerCase(), row.id);
        }

        const inventoryUpserts: Array<{ product_id: string; facility_id: string; quantity: number }> = [];
        for (const p of products) {
            const facId = toNullableUuid(p.facility_id);
            if (!facId || p.quantity === undefined || p.quantity === null) continue;
            const prodId = p.id || skuToId.get(String(p.sku || '').trim().toLowerCase());
            if (!prodId) continue;
            inventoryUpserts.push({
                product_id: prodId,
                facility_id: facId,
                quantity: Number(p.quantity) || 0
            });
        }

        if (inventoryUpserts.length > 0) {
            const { error: invErr } = await supabase
                .from('vgvina_inventory')
                .upsert(inventoryUpserts, { onConflict: 'product_id,facility_id' });
            if (invErr) {
                console.error('Error upserting imported inventory quantities:', invErr);
                throw invErr;
            }
        }
    },

    // Movement history for a single product. Optionally scoped to one facility.
    async getInventoryMovementHistory(productId: string, facilityId?: string) {
        const { data: product, error: prodErr } = await supabase.from('vgvina_products').select('sku').eq('id', productId).single();
        if (prodErr || !product) throw new Error("Sản phẩm không tồn tại");

        const [salesRows, purchaseRows, transferItemsForFacility, scrappingRows, returnRows] = await Promise.all([
            fetchAllRows<any>((from, to) =>
                supabase
                    .from('vgvina_sales_order_items')
                    .select(`
                        id, quantity, price, notes,
                        order:order_id ( id, code, order_date, facility_id, status, notes, partner:customer_id ( name ) )
                    `)
                    .eq('product_id', productId)
                    .order('id', { ascending: true })
                    .range(from, to)
            ),
            fetchAllRows<any>((from, to) =>
                supabase
                    .from('vgvina_purchase_order_items')
                    .select(`
                        id, quantity, price, notes,
                        order:order_id ( id, code, order_date, facility_id, status, notes, partner:supplier_id ( name ) )
                    `)
                    .eq('product_id', productId)
                    .order('id', { ascending: true })
                    .range(from, to)
            ),
            fetchAllRows<any>((from, to) =>
                supabase
                    .from('vgvina_internal_transfer_items')
                    .select(`
                        id, quantity, notes,
                        transfer:transfer_id ( id, code, transfer_date, status, notes, from_facility_id, to_facility_id, from_facility:from_facility_id ( name ), to_facility:to_facility_id ( name ) )
                    `)
                    .eq('product_id', productId)
                    .order('id', { ascending: true })
                    .range(from, to)
            ),
            fetchAllRows<any>((from, to) =>
                supabase
                    .from('vgvina_scrapping_voucher_items')
                    .select(`
                        id, quantity, notes,
                        voucher:scrapping_id ( id, code, scrapping_date, status, notes, facility_id )
                    `)
                    .eq('product_id', productId)
                    .order('id', { ascending: true })
                    .range(from, to)
            ),
            fetchAllRows<any>((from, to) =>
                supabase
                    .from('vgvina_return_voucher_items')
                    .select(`
                        id, quantity, price, notes,
                        voucher:return_id ( id, code, return_date, status, notes, related_order_id )
                    `)
                    .eq('product_id', productId)
                    .order('id', { ascending: true })
                    .range(from, to)
            )
        ]);

        const sales = { data: salesRows };
        const purchases = { data: purchaseRows };
        const scrapping = { data: scrappingRows };

        // Helper gộp ghi chú của mặt hàng và ghi chú chung của phiếu
        const resolveNote = (itemNotes?: string, orderNotes?: string) => {
            const iNote = (itemNotes || '').trim();
            const oNote = (orderNotes || '').trim();
            if (iNote && oNote) {
                if (iNote === oNote) return iNote;
                return `${iNote} (${oNote})`;
            }
            return iNote || oNote || '';
        };

        const movements: any[] = [];

        // Sales — outgoing at order.facility_id (Only COMPLETED/DELIVERED)
        sales.data?.forEach((s: any) => {
            const status = s.order?.status;
            if (status !== 'COMPLETED' && status !== 'DELIVERED') return;
            
            const fid = s.order?.facility_id;
            if (facilityId && fid !== facilityId) return;
            movements.push({
                voucherId: s.order?.id,
                date: s.order?.order_date,
                code: s.order?.code,
                type: 'Xuất lẻ (Bán)',
                partner: s.order?.partner?.name || 'Vãng lai',
                facility_id: fid,
                note: resolveNote(s.notes, s.order?.notes),
                qty_in: 0,
                qty_out: s.quantity,
                price: s.price
            });
        });

        // Purchases — incoming at order.facility_id (Only COMPLETED/DELIVERED)
        purchases.data?.forEach((p: any) => {
            const status = p.order?.status;
            if (status !== 'COMPLETED' && status !== 'DELIVERED') return;

            const fid = p.order?.facility_id;
            if (facilityId && fid !== facilityId) return;
            movements.push({
                voucherId: p.order?.id,
                date: p.order?.order_date,
                code: p.order?.code,
                type: 'Nhập kho (Mua)',
                partner: p.order?.partner?.name || 'NCC',
                facility_id: fid,
                note: resolveNote(p.notes, p.order?.notes),
                qty_in: p.quantity,
                qty_out: 0,
                price: p.price
            });
        });

        // Transfers — emit OUT row at from_facility and IN row at to_facility (Chuyển kho 2 bước)
        transferItemsForFacility.forEach((t: any) => {
            const fromId = t.transfer?.from_facility_id;
            const toId = t.transfer?.to_facility_id;
            const status = t.transfer?.status;

            // Xuất điều chuyển (from_facility): ghi nhận khi phiếu ở trạng thái PENDING hoặc COMPLETED
            if (status === 'PENDING' || status === 'COMPLETED') {
                if (!facilityId || fromId === facilityId) {
                    movements.push({
                        voucherId: t.transfer?.id,
                        date: t.transfer?.transfer_date,
                        code: t.transfer?.code,
                        type: 'Xuất điều chuyển',
                        partner: `Tới: ${t.transfer?.to_facility?.name || ''}`,
                        facility_id: fromId,
                        note: resolveNote(t.notes, t.transfer?.notes),
                        qty_in: 0,
                        qty_out: t.quantity,
                        price: 0
                    });
                }
            }
            
            // Nhập điều chuyển (to_facility): CHỈ ghi nhận khi phiếu đã COMPLETED (Hà Nội nhận hàng)
            if (status === 'COMPLETED') {
                if (!facilityId || toId === facilityId) {
                    movements.push({
                        voucherId: t.transfer?.id,
                        date: t.transfer?.transfer_date,
                        code: t.transfer?.code,
                        type: 'Nhập điều chuyển',
                        partner: `Từ: ${t.transfer?.from_facility?.name || ''}`,
                        facility_id: toId,
                        note: resolveNote(t.notes, t.transfer?.notes),
                        qty_in: t.quantity,
                        qty_out: 0,
                        price: 0
                    });
                }
            }
        });

        // Scrapping — outgoing at facility_id (Only COMPLETED/APPROVED)
        scrapping.data?.forEach((sc: any) => {
            const status = sc.voucher?.status;
            if (status !== 'COMPLETED' && status !== 'APPROVED') return;

            const fid = sc.voucher?.facility_id;
            if (facilityId && fid !== facilityId) return;
            movements.push({
                voucherId: sc.voucher?.id,
                date: sc.voucher?.scrapping_date,
                code: sc.voucher?.code,
                type: 'Hủy hàng',
                partner: 'Nội bộ',
                facility_id: fid,
                note: resolveNote(sc.notes, sc.voucher?.notes),
                qty_in: 0,
                qty_out: sc.quantity,
                price: 0
            });
        });

        // Returns — facility and direction (Customer IN vs Supplier OUT) come from related order
        const returnOrderMetaMap = new Map<string, { facilityId: string; isPurchase: boolean; partnerName: string }>();
        const validReturnRows = (returnRows || []).filter((r: any) => r.voucher?.status === 'COMPLETED' || r.voucher?.status === 'APPROVED');

        if (validReturnRows.length > 0) {
            const orderIds = Array.from(new Set(validReturnRows.map((r: any) => r.voucher?.related_order_id).filter(Boolean))) as string[];
            if (orderIds.length > 0) {
                const [soList, poList] = await Promise.all([
                    fetchInChunks<any>(orderIds, async (chunk) => {
                        const { data, error } = await supabase
                            .from('vgvina_sales_orders')
                            .select('id, facility_id, partner:customer_id(name)')
                            .in('id', chunk);
                        if (error) throw error;
                        return data || [];
                    }),
                    fetchInChunks<any>(orderIds, async (chunk) => {
                        const { data, error } = await supabase
                            .from('vgvina_purchase_orders')
                            .select('id, facility_id, partner:supplier_id(name)')
                            .in('id', chunk);
                        if (error) throw error;
                        return data || [];
                    })
                ]);
                soList.forEach((o: any) =>
                    returnOrderMetaMap.set(o.id, {
                        facilityId: o.facility_id,
                        isPurchase: false,
                        partnerName: o.partner?.name || 'Khách hàng'
                    })
                );
                poList.forEach((o: any) => {
                    if (!returnOrderMetaMap.has(o.id)) {
                        returnOrderMetaMap.set(o.id, {
                            facilityId: o.facility_id,
                            isPurchase: true,
                            partnerName: o.partner?.name || 'Nhà cung cấp'
                        });
                    }
                });
            }
        }

        validReturnRows.forEach((r: any) => {
            const meta = returnOrderMetaMap.get(r.voucher?.related_order_id);
            const fid = meta?.facilityId;
            if (facilityId && fid !== facilityId) return;
            const isSupplierReturn = Boolean(meta?.isPurchase);
            movements.push({
                voucherId: r.voucher?.id,
                date: r.voucher?.return_date,
                code: r.voucher?.code,
                type: isSupplierReturn ? 'Trả hàng NCC' : 'Trả hàng',
                partner: meta?.partnerName || (isSupplierReturn ? 'Nhà cung cấp' : 'Khách hàng'),
                facility_id: fid,
                note: resolveNote(r.notes, r.voucher?.notes),
                qty_in: isSupplierReturn ? 0 : r.quantity,
                qty_out: isSupplierReturn ? r.quantity : 0,
                price: r.price
            });
        });

        movements.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

        let currentBalance = 0;
        return movements.map(m => {
            currentBalance = round4(currentBalance + Number(m.qty_in) - Number(m.qty_out));
            return { ...m, balance: currentBalance };
        });
    },

    async getProductSalesReport(startDate?: string, endDate?: string, facilityId?: string) {
        const dbStart = normalizeDbStartDate(startDate);
        const dbEnd = normalizeDbEndDate(endDate);

        const [salesItems, retItems, purchaseItems] = await Promise.all([
            fetchAllRows<any>((from, to) => {
                let query = supabase
                    .from('vgvina_sales_order_items')
                    .select(`
                        quantity,
                        price,
                        product:product_id ( id, sku, name, unit, price, category:vgvina_product_categories(name) ),
                        order:order_id!inner ( order_date, facility_id, status )
                    `)
                    .in('order.status', ['COMPLETED', 'DELIVERED'])
                    .order('id', { ascending: true })
                    .range(from, to);

                if (dbStart) query = query.gte('order.order_date', dbStart);
                if (dbEnd) query = query.lte('order.order_date', dbEnd);
                if (facilityId) query = query.eq('order.facility_id', facilityId);
                return query;
            }),
            fetchAllRows<any>((from, to) => {
                let retQuery = supabase
                    .from('vgvina_return_voucher_items')
                    .select(`
                        quantity,
                        price,
                        product:product_id ( id, sku, name, unit, price, category:vgvina_product_categories(name) ),
                        voucher:return_id!inner ( return_date, related_order_id, status )
                    `)
                    .in('voucher.status', ['COMPLETED', 'APPROVED'])
                    .order('id', { ascending: true })
                    .range(from, to);

                if (dbStart) retQuery = retQuery.gte('voucher.return_date', dbStart);
                if (dbEnd) retQuery = retQuery.lte('voucher.return_date', dbEnd);
                return retQuery;
            }),
            fetchAllRows<any>((from, to) =>
                supabase
                    .from('vgvina_purchase_order_items')
                    .select('product_id, quantity, price, order:order_id ( status )')
                    .order('id', { ascending: true })
                    .range(from, to)
            )
        ]);

        const avgCostMap = computeWeightedAverageCosts(purchaseItems);

        const orderFacilityMap = new Map<string, { facility_id?: string; isPurchase?: boolean }>();
        if (retItems.length > 0) {
            const orderIds = Array.from(new Set(retItems.map((r: any) => r.voucher?.related_order_id).filter(Boolean))) as string[];
            if (orderIds.length > 0) {
                const [salesOrders, purchaseOrders] = await Promise.all([
                    fetchInChunks<any>(orderIds, async (chunk) => {
                        const { data, error } = await supabase.from('vgvina_sales_orders').select('id, facility_id').in('id', chunk);
                        if (error) throw error;
                        return data || [];
                    }),
                    fetchInChunks<any>(orderIds, async (chunk) => {
                        const { data, error } = await supabase.from('vgvina_purchase_orders').select('id, facility_id').in('id', chunk);
                        if (error) throw error;
                        return data || [];
                    })
                ]);
                salesOrders.forEach(so => orderFacilityMap.set(so.id, { facility_id: so.facility_id, isPurchase: false }));
                purchaseOrders.forEach(po => {
                    if (!orderFacilityMap.has(po.id)) {
                        orderFacilityMap.set(po.id, { facility_id: po.facility_id, isPurchase: true });
                    }
                });
            }
        }

        return computeProductSalesReport({
            salesItems,
            returnItems: retItems,
            avgCostMap,
            facilityId,
            orderFacilityMap
        });
    },

    async getInventorySummaryReport(startDate?: string, endDate?: string, facilityId?: string) {
        const products = await this.getProducts(facilityId);

        const [salesItems, purchaseItems, transferItems, scrappingItems, returnItems] = await Promise.all([
            fetchAllRows<any>((from, to) =>
                supabase
                    .from('vgvina_sales_order_items')
                    .select('product_id, quantity, order:order_id!inner(order_date, facility_id, status)')
                    .in('order.status', ['COMPLETED', 'DELIVERED'])
                    .order('id', { ascending: true })
                    .range(from, to)
            ),
            fetchAllRows<any>((from, to) =>
                supabase
                    .from('vgvina_purchase_order_items')
                    .select('product_id, quantity, price, order:order_id!inner(order_date, facility_id, status)')
                    .in('order.status', ['COMPLETED', 'DELIVERED'])
                    .order('id', { ascending: true })
                    .range(from, to)
            ),
            fetchAllRows<any>((from, to) =>
                supabase
                    .from('vgvina_internal_transfer_items')
                    .select('product_id, quantity, transfer:transfer_id!inner(transfer_date, from_facility_id, to_facility_id, status)')
                    .in('transfer.status', ['PENDING', 'COMPLETED'])
                    .order('id', { ascending: true })
                    .range(from, to)
            ),
            fetchAllRows<any>((from, to) =>
                supabase
                    .from('vgvina_scrapping_voucher_items')
                    .select('product_id, quantity, voucher:scrapping_id!inner(scrapping_date, facility_id, status)')
                    .in('voucher.status', ['COMPLETED', 'APPROVED'])
                    .order('id', { ascending: true })
                    .range(from, to)
            ),
            fetchAllRows<any>((from, to) =>
                supabase
                    .from('vgvina_return_voucher_items')
                    .select('product_id, quantity, voucher:return_id!inner(return_date, related_order_id, status)')
                    .in('voucher.status', ['COMPLETED', 'APPROVED'])
                    .order('id', { ascending: true })
                    .range(from, to)
            )
        ]);

        const avgCostMap = computeWeightedAverageCosts(purchaseItems);

        const returnOrderMap = new Map<string, { facilityId: string; isPurchase: boolean }>();
        if (returnItems.length > 0) {
            const orderIds = Array.from(new Set(returnItems.map((r: any) => r.voucher?.related_order_id).filter(Boolean))) as string[];
            if (orderIds.length > 0) {
                const [soList, poList] = await Promise.all([
                    fetchInChunks<any>(orderIds, async (chunk) => {
                        const { data, error } = await supabase.from('vgvina_sales_orders').select('id, facility_id').in('id', chunk);
                        if (error) throw error;
                        return data || [];
                    }),
                    fetchInChunks<any>(orderIds, async (chunk) => {
                        const { data, error } = await supabase.from('vgvina_purchase_orders').select('id, facility_id').in('id', chunk);
                        if (error) throw error;
                        return data || [];
                    })
                ]);
                soList.forEach((o: any) => returnOrderMap.set(o.id, { facilityId: String(o.facility_id), isPurchase: false }));
                poList.forEach((o: any) => {
                    if (!returnOrderMap.has(o.id)) {
                        returnOrderMap.set(o.id, { facilityId: String(o.facility_id), isPurchase: true });
                    }
                });
            }
        }

        return computeInventorySummary({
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
        });
    },

    async getVoucherMovementDetails(voucherId: string, type: string) {
        if (!voucherId) return null;
        let query: any = null;

        if (type === 'Xuất lẻ (Bán)') {
            query = supabase.from('vgvina_sales_orders').select(`
                *,
                partner:customer_id(name),
                facility:facility_id(name),
                items:vgvina_sales_order_items(quantity, price, notes, product:product_id(sku, name, unit))
            `).eq('id', voucherId).single();
        } else if (type === 'Nhập kho (Mua)') {
            query = supabase.from('vgvina_purchase_orders').select(`
                *,
                partner:supplier_id(name),
                facility:facility_id(name),
                items:vgvina_purchase_order_items(quantity, price, notes, product:product_id(sku, name, unit))
            `).eq('id', voucherId).single();
        } else if (type === 'Xuất điều chuyển' || type === 'Nhập điều chuyển') {
            query = supabase.from('vgvina_internal_transfers').select(`
                *,
                from_facility:from_facility_id(name),
                to_facility:to_facility_id(name),
                items:vgvina_internal_transfer_items(quantity, notes, product:product_id(sku, name, unit))
            `).eq('id', voucherId).single();
        } else if (type === 'Hủy hàng') {
            query = supabase.from('vgvina_scrapping_vouchers').select(`
                *,
                facility:facility_id(name),
                items:vgvina_scrapping_voucher_items(quantity, notes, product:product_id(sku, name, unit))
            `).eq('id', voucherId).single();
        } else if (type === 'Trả hàng') {
            query = supabase.from('vgvina_return_vouchers').select(`
                *,
                items:vgvina_return_voucher_items(quantity, price, notes, product:product_id(sku, name, unit))
            `).eq('id', voucherId).single();
        }

        if (!query) return null;
        const { data, error } = await query;
        if (error) {
            console.error('Failed fetching full voucher details:', error);
            return null;
        }
        return data;
    },

    // Tổng giá trị tồn kho theo GIÁ VỐN (weighted average cost từ purchase orders).
    // Nếu sản phẩm chưa từng được mua → fallback về giá bán (p.price) để không bỏ sót.
    async getInventoryValueAtCost(facilityId?: string, preloadedProducts?: Product[]): Promise<{
        totalValue: number;
        totalQuantity: number;
        skuCount: number;
        productsWithoutCost: number;
    }> {
        const products = preloadedProducts || await this.getProducts(facilityId);

        // Lấy toàn bộ purchase order items (COMPLETED/DELIVERED) để xây bản đồ giá vốn trung bình theo product_id.
        const purchaseItems = await fetchAllRows<any>((from, to) =>
            supabase
                .from('vgvina_purchase_order_items')
                .select('product_id, quantity, price, order:order_id ( status )')
                .order('id', { ascending: true })
                .range(from, to)
        );

        const costAcc = new Map<string, { qty: number; value: number }>();
        for (const it of purchaseItems) {
            if (it.order?.status !== 'COMPLETED' && it.order?.status !== 'DELIVERED') continue;
            const qty = Number(it.quantity) || 0;
            const price = Number(it.price) || 0;
            if (qty <= 0) continue;
            const cur = costAcc.get(it.product_id) || { qty: 0, value: 0 };
            cur.qty += qty;
            cur.value += qty * price;
            costAcc.set(it.product_id, cur);
        }

        let totalValue = 0;
        let totalQuantity = 0;
        let skuCount = 0;
        let productsWithoutCost = 0;

        for (const p of products) {
            const qty = Number(p.quantity) || 0;
            if (qty <= 0) continue;
            skuCount++;
            totalQuantity += qty;
            const c = costAcc.get(p.id);
            if (c && c.qty > 0) {
                totalValue += qty * (c.value / c.qty);
            } else if (p.price) {
                totalValue += qty * p.price;
                productsWithoutCost++;
            } else {
                productsWithoutCost++;
            }
        }

        return { totalValue, totalQuantity, skuCount, productsWithoutCost };
    },

    async syncInventory(productId?: string): Promise<{ product_id: string; facility_id: string; sku: string; name: string; old_quantity: number; new_quantity: number }[]> {
        const { data, error } = await supabase.rpc('sync_inventory_quantity', {
            p_product_id: productId || null
        });
        if (error) {
            console.error('Error syncing inventory:', error);
            throw error;
        }
        return data || [];
    },

    async deleteProduct(id: string) {
        // 1. Kiểm tra xem sản phẩm có phát sinh giao dịch nào không
        const [sales, purchases, transfers, scrapping, returns] = await Promise.all([
            supabase.from('vgvina_sales_order_items').select('id').eq('product_id', id).limit(1),
            supabase.from('vgvina_purchase_order_items').select('id').eq('product_id', id).limit(1),
            supabase.from('vgvina_internal_transfer_items').select('id').eq('product_id', id).limit(1),
            supabase.from('vgvina_scrapping_voucher_items').select('id').eq('product_id', id).limit(1),
            supabase.from('vgvina_return_voucher_items').select('id').eq('product_id', id).limit(1)
        ]);

        const hasTransactions = 
            (sales.data && sales.data.length > 0) ||
            (purchases.data && purchases.data.length > 0) ||
            (transfers.data && transfers.data.length > 0) ||
            (scrapping.data && scrapping.data.length > 0) ||
            (returns.data && returns.data.length > 0);

        if (hasTransactions) {
            throw new Error("Không thể xóa sản phẩm này vì đã có lịch sử nhập/xuất kho hoặc phát sinh giao dịch.");
        }

        // 2. Xóa tồn kho trong vgvina_inventory trước
        const { error: inventoryError } = await supabase
            .from('vgvina_inventory')
            .delete()
            .eq('product_id', id);

        if (inventoryError) {
            console.error("Lỗi khi xóa tồn kho chi nhánh của sản phẩm:", inventoryError);
            throw inventoryError;
        }

        // 3. Xóa sản phẩm chính
        const { error } = await supabase
            .from('vgvina_products')
            .delete()
            .eq('id', id);
            
        if (error) throw error;
    }
};
