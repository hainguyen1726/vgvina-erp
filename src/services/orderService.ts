import { supabase } from '../supabaseClient';
import { SalesOrder, PurchaseOrder, OrderItem, OrderStatus, TransactionType } from '../../types';
import { debtService } from './debtService';
import { accountService } from './accountService';
import { isEffectiveOrderStatus, planOrderUpdateFlow } from '../utils/orderAndAuthCore';
import { normalizeDbStartDate, normalizeDbEndDate } from '../utils/dateUtils';
import { matchesAssignedEmployee } from '../utils/dataVisibilityCore';
import {
    fetchAllRows,
    fetchInChunks,
    toNullableUuid,
    toNullableBigIntId,
    toBigIntIdArray,
    extractAssigneeIds,
    assertNoDbError
} from '../utils/supabasePagination';

export { toNullableUuid };

export function computeNetOrderAmounts(
    items?: Array<{ quantity: number; price: number }> | null,
    rawTotalAmount?: number | null,
    rawDiscount?: number | null
): { subtotal: number; discount: number; netTotal: number } {
    const discount = Math.max(0, Number(rawDiscount) || 0);
    const itemsSubtotal = Array.isArray(items) && items.length > 0
        ? items.reduce((sum, it) => sum + Math.round((Number(it.quantity) || 0) * (Number(it.price) || 0)), 0)
        : 0;
    if (itemsSubtotal > 0) {
        return {
            subtotal: itemsSubtotal,
            discount,
            netTotal: Math.max(0, itemsSubtotal - discount)
        };
    }
    const fallbackTotal = Math.max(0, Number(rawTotalAmount) || 0);
    return {
        subtotal: fallbackTotal + discount,
        discount,
        netTotal: fallbackTotal
    };
}
export interface CreateOrderPayload {
    code: string;
    partnerId: string; // Customer or Supplier ID
    facilityId: string;
    assignedUserIds: string[];
    orderDate: string;
    status: OrderStatus;
    items: {
        productId: string;
        quantity: number;
        price: number;
        notes?: string;
    }[];
    totalAmount: number;
    amountPaid: number;
    discount?: number;
    notes?: string;
    accountId?: string; // Required if amountPaid > 0
    operatorName?: string;
}

export const orderService = {
    // NEW: Fetch recent prices for a specific partner and product
    async getRecentPrices(partnerId: string, productId: string, type: 'SALES' | 'PURCHASE', limit: number = 5) {
        const itemTable = type === 'SALES' ? 'vgvina_sales_order_items' : 'vgvina_purchase_order_items';
        const orderTable = type === 'SALES' ? 'vgvina_sales_orders' : 'vgvina_purchase_orders';
        const partnerColumn = type === 'SALES' ? 'customer_id' : 'supplier_id';

        const { data, error } = await supabase
            .from(itemTable)
            .select(`
                quantity,
                price,
                order:${orderTable}!inner (
                    code,
                    order_date,
                    status,
                    ${partnerColumn}
                )
            `)
            .eq('product_id', productId)
            .eq(`order.${partnerColumn}`, partnerId)
            .eq('order.status', 'COMPLETED')
            .order('order.order_date' as any, { ascending: false }) // Cast to any to bypass type check on joined columns, or use raw string if supported
            .limit(limit);

        if (error) {
            console.error('[orderService] Error fetching recent prices:', error);
            // Fallback: PostgREST sometimes struggles with ordering by an inner joined column directly using JS client depending on version. 
            // If it fails, we fetch without order, then sort in JS (since limit is small, this is safe enough for a fallback).
            const fallbackQuery = await supabase
                .from(itemTable)
                .select(`quantity, price, order:${orderTable}!inner(code, order_date, status, ${partnerColumn})`)
                .eq('product_id', productId)
                .eq(`order.${partnerColumn}`, partnerId)
                .eq('order.status', 'COMPLETED');
            
            if (fallbackQuery.error) throw fallbackQuery.error;
            
            return (fallbackQuery.data || [])
                .sort((a: any, b: any) => new Date(b.order.order_date).getTime() - new Date(a.order.order_date).getTime())
                .slice(0, limit)
                .map((item: any) => ({
                    code: item.order.code,
                    date: item.order.order_date,
                    quantity: item.quantity,
                    price: item.price
                }));
        }

        return (data || []).map((item: any) => ({
            code: item.order.code,
            date: item.order.order_date,
            quantity: item.quantity,
            price: item.price
        }));
    },

    async createSalesOrder(payload: CreateOrderPayload, options?: { skipReconcile?: boolean }) {
        const validEmpIds = toBigIntIdArray(payload.assignedUserIds);
        const { discount, netTotal } = computeNetOrderAmounts(payload.items, payload.totalAmount, payload.discount);

        // 1. Create Order (store net payable in total_amount AND persist discount column)
        const { data: orderData, error: orderError } = await supabase
            .from('vgvina_sales_orders')
            .insert({
                code: payload.code,
                customer_id: toNullableUuid(payload.partnerId),
                facility_id: toNullableUuid(payload.facilityId),
                assigned_user_id: validEmpIds.length > 0 ? validEmpIds[0] : null,
                order_date: payload.orderDate,
                status: payload.status,
                total_amount: netTotal,
                discount,
                amount_paid: payload.amountPaid,
                notes: payload.notes,
                account_id: toNullableUuid(payload.accountId)
            })
            .select()
            .single();

        if (orderError) throw orderError;

        const orderId = orderData.id;

        // 2. Create Order Assignees
        if (validEmpIds.length > 0) {
            const assignees = validEmpIds.map(empId => ({
                order_id: orderId,
                employee_id: empId
            }));
            const assRes = await supabase.from('vgvina_sales_order_assignees').insert(assignees);
            assertNoDbError(assRes, 'createSalesOrder.assignees');
        }

        // 3. Create Order Items
        const validItems = payload.items.filter(item => toNullableUuid(item.productId));
        const orderItems = validItems.map(item => ({
            order_id: orderId,
            product_id: item.productId,
            quantity: item.quantity,
            price: item.price,
            notes: item.notes
        }));

        if (orderItems.length > 0) {
            const { error: itemsError } = await supabase
                .from('vgvina_sales_order_items')
                .insert(orderItems);

            if (itemsError) {
                await supabase.from('vgvina_sales_order_assignees').delete().eq('order_id', orderId);
                await supabase.from('vgvina_sales_orders').delete().eq('id', orderId);
                throw itemsError;
            }
        }

        // 4. Handle Financial & Debt Transactions only for effective statuses (COMPLETED/DELIVERED)
        if (isEffectiveOrderStatus(payload.status)) {
            await this.handleTransactions(orderId, 'SALES', { ...payload, totalAmount: netTotal, discount }, options);
        }

        return orderData;
    },

    async createPurchaseOrder(payload: CreateOrderPayload, options?: { skipReconcile?: boolean }) {
        const validEmpIds = toBigIntIdArray(payload.assignedUserIds);
        const { discount, netTotal } = computeNetOrderAmounts(payload.items, payload.totalAmount, payload.discount);

        // 1. Create Order
        const { data: orderData, error: orderError } = await supabase
            .from('vgvina_purchase_orders')
            .insert({
                code: payload.code,
                supplier_id: toNullableUuid(payload.partnerId),
                facility_id: toNullableUuid(payload.facilityId),
                assigned_user_id: validEmpIds.length > 0 ? validEmpIds[0] : null,
                order_date: payload.orderDate,
                status: payload.status,
                total_amount: netTotal,
                discount,
                amount_paid: payload.amountPaid,
                notes: payload.notes,
                account_id: toNullableUuid(payload.accountId)
            })
            .select()
            .single();

        if (orderError) throw orderError;

        const orderId = orderData.id;

        // 2. Create Order Assignees
        if (validEmpIds.length > 0) {
            const assignees = validEmpIds.map(empId => ({
                order_id: orderId,
                employee_id: empId
            }));
            const assRes = await supabase.from('vgvina_purchase_order_assignees').insert(assignees);
            assertNoDbError(assRes, 'createPurchaseOrder.assignees');
        }

        // 3. Create Order Items
        const validItems = payload.items.filter(item => toNullableUuid(item.productId));
        const orderItems = validItems.map(item => ({
            order_id: orderId,
            product_id: item.productId,
            quantity: item.quantity,
            price: item.price,
            notes: item.notes
        }));

        if (orderItems.length > 0) {
            const { error: itemsError } = await supabase
                .from('vgvina_purchase_order_items')
                .insert(orderItems);

            if (itemsError) {
                await supabase.from('vgvina_purchase_order_assignees').delete().eq('order_id', orderId);
                await supabase.from('vgvina_purchase_orders').delete().eq('id', orderId);
                throw itemsError;
            }
        }

        // 4. Handle Financial & Debt Transactions only for effective statuses (COMPLETED/DELIVERED)
        if (isEffectiveOrderStatus(payload.status)) {
            await this.handleTransactions(orderId, 'PURCHASE', { ...payload, totalAmount: netTotal, discount }, options);
        }

        return orderData;
    },

    async handleTransactions(
        orderId: string,
        type: 'SALES' | 'PURCHASE',
        payload: CreateOrderPayload,
        options?: { skipReconcile?: boolean }
    ) {
        // payload.totalAmount is already normalized to netTotal (subtotal - discount)
        const netTotal = Math.max(0, Number(payload.totalAmount) || 0);
        const paid = Math.max(0, Number(payload.amountPaid) || 0);
        const remaining = Math.max(0, netTotal - paid);
        const isSales = type === 'SALES';
        const validEmpIds = toBigIntIdArray(payload.assignedUserIds);
        const cleanAccountId = toNullableUuid(payload.accountId);
        const cleanPartnerId = toNullableUuid(payload.partnerId);
        const cleanFacilityId = toNullableUuid(payload.facilityId);
        const cleanOrderId = toNullableUuid(orderId);

        // A. Financial Transaction (if paid > 0)
        if (paid > 0 && cleanAccountId) {
            const categoryName = isSales ? 'Doanh thu Bán hàng' : 'Chi phí nguyên vật liệu';
            const { data: catData } = await supabase
                .from('vgvina_transaction_categories')
                .select('id')
                .eq('name', categoryName)
                .maybeSingle();

            const categoryId = catData?.id || null;
            const suffix = `${Date.now()}-${Math.floor(100 + Math.random() * 900)}`;

            const { data: txn, error: txnErr } = await supabase.from('vgvina_financial_transactions').insert({
                code: `${isSales ? 'PT' : 'PC'}-${suffix}`,
                type: isSales ? 'INCOME' : 'EXPENSE',
                transaction_date: payload.orderDate,
                amount: paid,
                category_id: categoryId,
                description: `${isSales ? 'Bán' : 'Mua'} hàng theo đơn ${payload.code}`,
                partner_id: cleanPartnerId,
                facility_id: cleanFacilityId,
                account_id: cleanAccountId,
                employee_id: validEmpIds.length > 0 ? validEmpIds[0] : null,
                related_order_id: cleanOrderId,
                related_order_type: type
            }).select().single();

            if (txnErr) throw txnErr;

            if (txn && validEmpIds.length > 0) {
                const txnAssignees = validEmpIds.map(empId => ({
                    transaction_id: txn.id,
                    employee_id: empId
                }));
                const assRes = await supabase.from('vgvina_transaction_assignees').insert(txnAssignees);
                assertNoDbError(assRes, 'handleTransactions.txnAssignees');
            }

            // Update Account Balance atomically ONLY after financial transaction insert succeeded
            const delta = isSales ? paid : -paid;
            await accountService.adjustAccountBalance(cleanAccountId, delta);
        }

        // B. Debt Transaction (if remaining > 0)
        if (remaining > 0 && cleanPartnerId) {
            const { data: debt, error: debtErr } = await supabase.from('vgvina_debt_transactions').insert({
                partner_id: cleanPartnerId,
                amount: remaining,
                type: isSales ? 'RECEIVABLE' : 'PAYABLE',
                due_date: null,
                status: 'UNPAID',
                facility_id: cleanFacilityId,
                assigned_user_id: validEmpIds.length > 0 ? validEmpIds[0] : null,
                notes: `Công nợ từ đơn ${payload.code}`,
                related_order_id: cleanOrderId,
                related_order_type: type
            }).select().single();

            if (debtErr) throw debtErr;

            if (debt && validEmpIds.length > 0) {
                const debtAssignees = validEmpIds.map(empId => ({
                    debt_id: debt.id,
                    employee_id: empId
                }));
                const assRes = await supabase.from('vgvina_debt_assignees').insert(debtAssignees);
                assertNoDbError(assRes, 'handleTransactions.debtAssignees');
            }
        }

        // Reconcile partner debts (unless deferred by batch import)
        if (cleanPartnerId && !options?.skipReconcile) {
            await debtService.reconcilePartnerDebts(cleanPartnerId, payload.operatorName || 'Hệ thống');
        }
    },

    async getSalesOrderMetrics(
        facilityId?: string,
        startDate?: string,
        endDate?: string,
        employeeId?: number
    ): Promise<Array<{ id: string; order_date: string; status: OrderStatus; total_amount: number }>> {
        const dbStart = normalizeDbStartDate(startDate);
        const dbEnd = normalizeDbEndDate(endDate);

        const data = await fetchAllRows<any>((from, to) => {
            let query = supabase
                .from('vgvina_sales_orders')
                .select(
                    employeeId
                        ? 'id, order_date, status, total_amount, assigned_user_id, assignees:vgvina_sales_order_assignees(employee_id)'
                        : 'id, order_date, status, total_amount'
                )
                .order('order_date', { ascending: false })
                .order('id', { ascending: false })
                .range(from, to);

            if (facilityId) query = query.eq('facility_id', facilityId);
            if (dbStart) query = query.gte('order_date', dbStart);
            if (dbEnd) query = query.lte('order_date', dbEnd);
            return query;
        });

        const filtered = employeeId
            ? (data || []).filter((o: any) => matchesAssignedEmployee(o, employeeId))
            : (data || []);

        return filtered.map((o: any) => ({
            id: o.id,
            order_date: o.order_date,
            status: o.status,
            total_amount: o.total_amount
        }));
    },

    async getSalesOrders(facilityId?: string, employeeId?: number, startDate?: string, endDate?: string): Promise<SalesOrder[]> {
        const dbStart = normalizeDbStartDate(startDate);
        const dbEnd = normalizeDbEndDate(endDate);

        try {
            const data = await fetchAllRows<any>((from, to) => {
                let query = supabase
                    .from('vgvina_sales_orders')
                    .select(`
                        *,
                        partner:customer_id ( name ),
                        items:vgvina_sales_order_items (*, product:product_id ( id, name, sku, unit )),
                        facility:facility_id ( name ),
                        assignees:vgvina_sales_order_assignees (
                            employee_id,
                            employee:employee_id ( id, full_name )
                        )
                    `)
                    .order('order_date', { ascending: false })
                    .order('id', { ascending: false })
                    .range(from, to);

                if (facilityId) query = query.eq('facility_id', facilityId);
                if (dbStart) query = query.gte('order_date', dbStart);
                if (dbEnd) query = query.lte('order_date', dbEnd);
                return query;
            });

            const filtered = employeeId
                ? (data || []).filter((order: any) => matchesAssignedEmployee(order, employeeId))
                : (data || []);

            return filtered.map((order: any) => ({
                ...order,
                customer_name: order.partner?.name || '',
                facility_name: order.facility?.name,
                items: order.items,
                assigned_user_ids: extractAssigneeIds(order.assignees, order.assigned_user_id),
                assigned_user_names: (order.assignees || []).map((a: any) => a.employee?.full_name).filter(Boolean)
            }));
        } catch (err: any) {
            console.warn("[orderService] Sales order JOIN failed, falling back to basic fetch:", err.message);
            const data = await fetchAllRows<any>((from, to) => {
                let query = supabase
                    .from('vgvina_sales_orders')
                    .select(`*, partner:customer_id ( name ), items:vgvina_sales_order_items (*, product:product_id ( id, name, sku, unit )), facility:facility_id ( name )`)
                    .order('order_date', { ascending: false })
                    .order('id', { ascending: false })
                    .range(from, to);

                if (facilityId) query = query.eq('facility_id', facilityId);
                if (dbStart) query = query.gte('order_date', dbStart);
                if (dbEnd) query = query.lte('order_date', dbEnd);
                return query;
            });

            const filtered = employeeId
                ? (data || []).filter((order: any) => matchesAssignedEmployee(order, employeeId))
                : (data || []);

            return filtered.map((order: any) => ({
                ...order,
                customer_name: order.partner?.name || '',
                facility_name: order.facility?.name,
                items: order.items,
                assigned_user_ids: extractAssigneeIds(null, order.assigned_user_id),
                assigned_user_names: []
            }));
        }
    },

    async getSalesOrderById(id: string): Promise<SalesOrder | null> {
        const query = supabase
            .from('vgvina_sales_orders')
            .select(`
                *,
                partner:customer_id ( name ),
                items:vgvina_sales_order_items (*, product:product_id ( id, name, sku, unit )),
                facility:facility_id ( name ),
                assignees:vgvina_sales_order_assignees (
                    employee_id,
                    employee:employee_id ( id, full_name )
                )
            `)
            .eq('id', id)
            .single();

        const { data, error } = await query;
        if (error || !data) return null;

        return {
            ...data,
            customer_name: data.partner?.name,
            items: data.items,
            facility_name: data.facility?.name,
            assigned_user_ids: extractAssigneeIds(data.assignees, data.assigned_user_id),
            assigned_user_names: (data.assignees || []).map((a: any) => a.employee?.full_name).filter(Boolean)
        };
    },

    async getPurchaseOrderById(id: string): Promise<PurchaseOrder | null> {
        const query = supabase
            .from('vgvina_purchase_orders')
            .select(`
                *,
                partner:supplier_id ( name ),
                items:vgvina_purchase_order_items (*, product:product_id ( id, name, sku, unit )),
                facility:facility_id ( name ),
                assignees:vgvina_purchase_order_assignees (
                    employee_id,
                    employee:employee_id ( id, full_name )
                )
            `)
            .eq('id', id)
            .single();

        const { data, error } = await query;
        if (error || !data) return null;

        return {
            ...data,
            supplier_name: data.partner?.name,
            items: data.items,
            facility_name: data.facility?.name,
            assigned_user_ids: extractAssigneeIds(data.assignees, data.assigned_user_id),
            assigned_user_names: (data.assignees || []).map((a: any) => a.employee?.full_name).filter(Boolean)
        };
    },

    async getPurchaseOrders(facilityId?: string, employeeId?: number, startDate?: string, endDate?: string): Promise<PurchaseOrder[]> {
        const dbStart = normalizeDbStartDate(startDate);
        const dbEnd = normalizeDbEndDate(endDate);

        try {
            const data = await fetchAllRows<any>((from, to) => {
                let query = supabase
                    .from('vgvina_purchase_orders')
                    .select(`
                        *,
                        partner:supplier_id ( name ),
                        items:vgvina_purchase_order_items (*, product:product_id ( id, name, sku, unit )),
                        facility:facility_id ( name ),
                        assignees:vgvina_purchase_order_assignees (
                            employee_id,
                            employee:employee_id ( id, full_name )
                        )
                    `)
                    .order('order_date', { ascending: false })
                    .order('id', { ascending: false })
                    .range(from, to);

                if (facilityId) query = query.eq('facility_id', facilityId);
                if (dbStart) query = query.gte('order_date', dbStart);
                if (dbEnd) query = query.lte('order_date', dbEnd);
                return query;
            });

            const filtered = employeeId
                ? (data || []).filter((order: any) => matchesAssignedEmployee(order, employeeId))
                : (data || []);

            return filtered.map((order: any) => ({
                ...order,
                supplier_name: order.partner?.name || '',
                facility_name: order.facility?.name,
                items: order.items,
                assigned_user_ids: extractAssigneeIds(order.assignees, order.assigned_user_id),
                assigned_user_names: (order.assignees || []).map((a: any) => a.employee?.full_name).filter(Boolean)
            }));
        } catch (err: any) {
            console.warn("[orderService] Purchase order JOIN failed, falling back to basic fetch:", err.message);
            const data = await fetchAllRows<any>((from, to) => {
                let query = supabase
                    .from('vgvina_purchase_orders')
                    .select(`*, partner:supplier_id ( name ), items:vgvina_purchase_order_items (*, product:product_id ( id, name, sku, unit )), facility:facility_id ( name )`)
                    .order('order_date', { ascending: false })
                    .order('id', { ascending: false })
                    .range(from, to);

                if (facilityId) query = query.eq('facility_id', facilityId);
                if (dbStart) query = query.gte('order_date', dbStart);
                if (dbEnd) query = query.lte('order_date', dbEnd);
                return query;
            });

            const filtered = employeeId
                ? (data || []).filter((order: any) => matchesAssignedEmployee(order, employeeId))
                : (data || []);

            return filtered.map((order: any) => ({
                ...order,
                supplier_name: order.partner?.name || '',
                facility_name: order.facility?.name,
                items: order.items,
                assigned_user_ids: extractAssigneeIds(null, order.assigned_user_id),
                assigned_user_names: []
            }));
        }
    },

    // ============================================
    // INTERNAL TRANSFER
    // ============================================
    async createInternalTransfer(payload: {
        code: string;
        transferDate: string;
        fromFacilityId: string;
        toFacilityId: string;
        assignedUserIds: string[];
        items: {
            productId: string;
            quantity: number;
            notes?: string;
        }[];
        notes?: string;
        status?: string;
    }) {
        const validEmpIds = toBigIntIdArray(payload.assignedUserIds);
        const { data: transferData, error: transferError } = await supabase
            .from('vgvina_internal_transfers')
            .insert({
                code: payload.code,
                transfer_date: payload.transferDate,
                from_facility_id: toNullableUuid(payload.fromFacilityId),
                to_facility_id: toNullableUuid(payload.toFacilityId),
                assigned_user_id: validEmpIds.length > 0 ? validEmpIds[0] : null,
                status: payload.status || 'PENDING',
                notes: payload.notes
            })
            .select()
            .single();

        if (transferError) throw transferError;

        const transferId = transferData.id;

        if (validEmpIds.length > 0) {
            const assignees = validEmpIds.map(empId => ({
                transfer_id: transferId,
                employee_id: empId
            }));
            const assRes = await supabase.from('vgvina_internal_transfer_assignees').insert(assignees);
            assertNoDbError(assRes, 'createInternalTransfer.assignees');
        }

        const transferItems = payload.items
            .filter(item => toNullableUuid(item.productId))
            .map(item => ({
                transfer_id: transferId,
                product_id: item.productId,
                quantity: item.quantity,
                notes: item.notes
            }));

        const { error: itemsError } = await supabase
            .from('vgvina_internal_transfer_items')
            .insert(transferItems);

        if (itemsError) {
            await supabase.from('vgvina_internal_transfer_assignees').delete().eq('transfer_id', transferId);
            await supabase.from('vgvina_internal_transfers').delete().eq('id', transferId);
            throw itemsError;
        }

        return transferData;
    },

    async updateInternalTransfer(id: string, payload: {
        code: string;
        transferDate: string;
        fromFacilityId: string;
        toFacilityId: string;
        assignedUserIds: string[];
        items: {
            id?: string;
            productId: string;
            quantity: number;
            notes?: string;
        }[];
        notes?: string;
        status?: 'PENDING' | 'COMPLETED' | 'CANCELLED';
    }) {
        const validEmpIds = toBigIntIdArray(payload.assignedUserIds);
        const { error: headerError } = await supabase
            .from('vgvina_internal_transfers')
            .update({
                code: payload.code,
                transfer_date: payload.transferDate,
                from_facility_id: toNullableUuid(payload.fromFacilityId),
                to_facility_id: toNullableUuid(payload.toFacilityId),
                assigned_user_id: validEmpIds.length > 0 ? validEmpIds[0] : null,
                status: payload.status || 'PENDING',
                notes: payload.notes
            })
            .eq('id', id);

        if (headerError) throw headerError;

        const delAssRes = await supabase.from('vgvina_internal_transfer_assignees').delete().eq('transfer_id', id);
        assertNoDbError(delAssRes, 'updateInternalTransfer.deleteAssignees');
        if (validEmpIds.length > 0) {
            const assignees = validEmpIds.map(empId => ({
                transfer_id: id,
                employee_id: empId
            }));
            const insAssRes = await supabase.from('vgvina_internal_transfer_assignees').insert(assignees);
            assertNoDbError(insAssRes, 'updateInternalTransfer.insertAssignees');
        }

        const { data: existingItems, error: existErr } = await supabase
            .from('vgvina_internal_transfer_items')
            .select('id')
            .eq('transfer_id', id);
        if (existErr) throw existErr;

        const existingItemIds = (existingItems || []).map(i => i.id);
        const incomingItemIds = payload.items.map(i => i.id).filter(Boolean);

        const idsToDelete = existingItemIds.filter(itemId => !incomingItemIds.includes(itemId));
        if (idsToDelete.length > 0) {
            const delItemsRes = await supabase.from('vgvina_internal_transfer_items').delete().in('id', idsToDelete);
            assertNoDbError(delItemsRes, 'updateInternalTransfer.deleteItems');
        }

        const itemsToInsert: any[] = [];
        for (const item of payload.items) {
            if (!toNullableUuid(item.productId)) continue;
            if (item.id) {
                const updRes = await supabase
                    .from('vgvina_internal_transfer_items')
                    .update({
                        product_id: item.productId,
                        quantity: item.quantity,
                        notes: item.notes
                    })
                    .eq('id', item.id);
                assertNoDbError(updRes, 'updateInternalTransfer.updateItem');
            } else {
                itemsToInsert.push({
                    transfer_id: id,
                    product_id: item.productId,
                    quantity: item.quantity,
                    notes: item.notes
                });
            }
        }
        if (itemsToInsert.length > 0) {
            const insItemsRes = await supabase.from('vgvina_internal_transfer_items').insert(itemsToInsert);
            assertNoDbError(insItemsRes, 'updateInternalTransfer.insertItems');
        }
    },

    async updateInternalTransferStatus(id: string, status: 'PENDING' | 'COMPLETED' | 'CANCELLED') {
        const { error } = await supabase
            .from('vgvina_internal_transfers')
            .update({ status })
            .eq('id', id);
        if (error) throw error;
    },

    async deleteInternalTransfer(id: string) {
        const delItems = await supabase.from('vgvina_internal_transfer_items').delete().eq('transfer_id', id);
        assertNoDbError(delItems, 'deleteInternalTransfer.items');
        const delAss = await supabase.from('vgvina_internal_transfer_assignees').delete().eq('transfer_id', id);
        assertNoDbError(delAss, 'deleteInternalTransfer.assignees');
        const { error } = await supabase.from('vgvina_internal_transfers').delete().eq('id', id);
        if (error) throw error;
    },

    // ============================================
    // RETURN VOUCHER
    // ============================================
    async createReturnVoucher(payload: {
        code: string;
        returnDate: string;
        relatedOrderId: string;
        assignedUserIds: string[];
        reason: string;
        handlingMethod: string;
        items: {
            productId: string;
            quantity: number;
            price: number;
            notes?: string;
        }[];
        returnFee?: number;
        discount?: number;
        refundAccountId?: string;
        notes?: string;
        status?: string;
        facilityId?: string;
        partnerId?: string;
    }) {
        const validEmpIds = toBigIntIdArray(payload.assignedUserIds);
        const isDebtDeduction = payload.handlingMethod === 'Trừ công nợ';
        const cleanRefundAccountId = isDebtDeduction ? null : toNullableUuid(payload.refundAccountId);
        const cleanRelatedOrderId = toNullableUuid(payload.relatedOrderId);

        const { data: returnData, error: returnError } = await supabase
            .from('vgvina_return_vouchers')
            .insert({
                code: payload.code,
                return_date: payload.returnDate,
                related_order_id: cleanRelatedOrderId,
                reason: payload.reason,
                handling_method: payload.handlingMethod,
                return_fee: payload.returnFee || 0,
                discount: payload.discount || 0,
                refund_account_id: cleanRefundAccountId,
                notes: payload.notes,
                status: payload.status || 'PENDING'
            })
            .select()
            .single();

        if (returnError) throw returnError;

        const returnId = returnData.id;

        if (validEmpIds.length > 0) {
            const assignees = validEmpIds.map(empId => ({
                return_id: returnId,
                employee_id: empId
            }));
            const assRes = await supabase.from('vgvina_return_assignees').insert(assignees);
            assertNoDbError(assRes, 'createReturnVoucher.assignees');
        }

        const returnItems = payload.items
            .filter(item => toNullableUuid(item.productId))
            .map(item => ({
                return_id: returnId,
                product_id: item.productId,
                quantity: item.quantity,
                price: item.price,
                notes: item.notes
            }));

        const { error: itemsError } = await supabase
            .from('vgvina_return_voucher_items')
            .insert(returnItems);

        if (itemsError) {
            await supabase.from('vgvina_return_assignees').delete().eq('return_id', returnId);
            await supabase.from('vgvina_return_vouchers').delete().eq('id', returnId);
            throw itemsError;
        }

        let isSales = true;
        let resolvedPartnerId = toNullableUuid(payload.partnerId);
        let resolvedFacilityId = toNullableUuid(payload.facilityId);
        if (cleanRelatedOrderId) {
            const { data: salesOrder } = await supabase
                .from('vgvina_sales_orders')
                .select('id, customer_id, facility_id')
                .eq('id', cleanRelatedOrderId)
                .maybeSingle();
            if (salesOrder) {
                isSales = true;
                if (!resolvedPartnerId) resolvedPartnerId = salesOrder.customer_id;
                if (!resolvedFacilityId) resolvedFacilityId = salesOrder.facility_id;
            } else {
                const { data: purchaseOrder } = await supabase
                    .from('vgvina_purchase_orders')
                    .select('id, supplier_id, facility_id')
                    .eq('id', cleanRelatedOrderId)
                    .maybeSingle();
                if (purchaseOrder) {
                    isSales = false;
                    if (!resolvedPartnerId) resolvedPartnerId = purchaseOrder.supplier_id;
                    if (!resolvedFacilityId) resolvedFacilityId = purchaseOrder.facility_id;
                }
            }
        }

        const totalRefund = payload.items.reduce((sum, item) => sum + Math.round(item.quantity * item.price), 0)
            - (payload.returnFee || 0)
            - (payload.discount || 0);

        // Only create cash/bank REFUND transaction when NOT 'Trừ công nợ' (prevents double-deduction!)
        if (payload.status !== 'PENDING' && !isDebtDeduction && cleanRefundAccountId && payload.items.length > 0 && totalRefund > 0) {
            const txnType = isSales ? 'EXPENSE' : 'INCOME';
            const { data: txn, error: txnErr } = await supabase.from('vgvina_financial_transactions').insert({
                code: `REFUND-${payload.code}`,
                type: txnType,
                transaction_date: payload.returnDate,
                amount: totalRefund,
                description: `Hoàn tiền cho phiếu trả hàng ${payload.code}`,
                account_id: cleanRefundAccountId,
                employee_id: validEmpIds.length > 0 ? validEmpIds[0] : null,
                facility_id: resolvedFacilityId,
                partner_id: resolvedPartnerId,
                related_order_id: returnId,
                related_order_type: 'RETURN'
            }).select().single();

            if (txnErr) throw txnErr;

            if (txn && validEmpIds.length > 0) {
                const txnAssignees = validEmpIds.map(empId => ({
                    transaction_id: txn.id,
                    employee_id: empId
                }));
                const assRes = await supabase.from('vgvina_transaction_assignees').insert(txnAssignees);
                assertNoDbError(assRes, 'createReturnVoucher.txnAssignees');
            }

            const balanceDelta = txnType === 'INCOME' ? totalRefund : -totalRefund;
            await accountService.adjustAccountBalance(cleanRefundAccountId, balanceDelta);
        }

        if (payload.status !== 'PENDING' && resolvedPartnerId) {
            await debtService.reconcilePartnerDebts(resolvedPartnerId, 'Hệ thống');
        }

        return returnData;
    },

    async updateReturnVoucher(id: string, payload: {
        code?: string;
        returnDate: string;
        relatedOrderId: string;
        assignedUserIds: string[];
        reason: string;
        handlingMethod: string;
        items: {
            productId: string;
            quantity: number;
            price: number;
            notes?: string;
        }[];
        returnFee?: number;
        discount?: number;
        refundAccountId?: string;
        notes?: string;
        status?: string;
        facilityId?: string;
        partnerId?: string;
    }) {
        const validEmpIds = toBigIntIdArray(payload.assignedUserIds);
        const isDebtDeduction = payload.handlingMethod === 'Trừ công nợ';
        const cleanRefundAccountId = isDebtDeduction ? null : toNullableUuid(payload.refundAccountId);
        const cleanRelatedOrderId = toNullableUuid(payload.relatedOrderId);

        const { data: existingRv, error: existErr } = await supabase
            .from('vgvina_return_vouchers')
            .select('id, code, related_order_id')
            .eq('id', id)
            .single();
        if (existErr) throw existErr;

        const effectiveCode = payload.code || existingRv?.code || `RET-${Date.now()}`;

        const { data: oldRefundTxns, error: oldRefErr } = await supabase
            .from('vgvina_financial_transactions')
            .select('id, amount, type, account_id, partner_id')
            .or(`related_order_id.eq.${id},code.eq.REFUND-${effectiveCode}`);
        if (oldRefErr) throw oldRefErr;

        let oldPartnerId: string | null = (oldRefundTxns || []).find(t => t.partner_id)?.partner_id || null;
        if (!oldPartnerId && existingRv?.related_order_id) {
            const { data: oldSo } = await supabase
                .from('vgvina_sales_orders')
                .select('customer_id')
                .eq('id', existingRv.related_order_id)
                .maybeSingle();
            if (oldSo?.customer_id) {
                oldPartnerId = oldSo.customer_id;
            } else {
                const { data: oldPo } = await supabase
                    .from('vgvina_purchase_orders')
                    .select('supplier_id')
                    .eq('id', existingRv.related_order_id)
                    .maybeSingle();
                oldPartnerId = oldPo?.supplier_id || null;
            }
        }

        for (const txn of oldRefundTxns || []) {
            const delAss = await supabase.from('vgvina_transaction_assignees').delete().eq('transaction_id', txn.id);
            assertNoDbError(delAss, 'updateReturnVoucher.deleteTxnAssignees');
            const delTxn = await supabase.from('vgvina_financial_transactions').delete().eq('id', txn.id);
            assertNoDbError(delTxn, 'updateReturnVoucher.deleteTxn');
            if (txn.account_id) {
                const amt = Number(txn.amount) || 0;
                const reverseDelta = txn.type === 'INCOME' ? -amt : amt;
                await accountService.adjustAccountBalance(txn.account_id, reverseDelta);
            }
        }

        const { data: updatedRv, error: updateError } = await supabase
            .from('vgvina_return_vouchers')
            .update({
                return_date: payload.returnDate,
                related_order_id: cleanRelatedOrderId,
                reason: payload.reason,
                handling_method: payload.handlingMethod,
                return_fee: payload.returnFee || 0,
                discount: payload.discount || 0,
                refund_account_id: cleanRefundAccountId,
                notes: payload.notes,
                status: payload.status || 'COMPLETED'
            })
            .eq('id', id)
            .select()
            .single();

        if (updateError) throw updateError;

        const delRvAss = await supabase.from('vgvina_return_assignees').delete().eq('return_id', id);
        assertNoDbError(delRvAss, 'updateReturnVoucher.deleteAssignees');
        if (validEmpIds.length > 0) {
            const insRvAss = await supabase.from('vgvina_return_assignees').insert(
                validEmpIds.map(empId => ({ return_id: id, employee_id: empId }))
            );
            assertNoDbError(insRvAss, 'updateReturnVoucher.insertAssignees');
        }

        const delItems = await supabase.from('vgvina_return_voucher_items').delete().eq('return_id', id);
        assertNoDbError(delItems, 'updateReturnVoucher.deleteItems');
        const returnItems = payload.items
            .filter(item => toNullableUuid(item.productId))
            .map(item => ({
                return_id: id,
                product_id: item.productId,
                quantity: item.quantity,
                price: item.price,
                notes: item.notes
            }));
        if (returnItems.length > 0) {
            const { error: itemsError } = await supabase
                .from('vgvina_return_voucher_items')
                .insert(returnItems);
            if (itemsError) throw itemsError;
        }

        let isSales = true;
        let resolvedPartnerId = toNullableUuid(payload.partnerId);
        let resolvedFacilityId = toNullableUuid(payload.facilityId);
        if (cleanRelatedOrderId) {
            const { data: salesOrder } = await supabase
                .from('vgvina_sales_orders')
                .select('id, customer_id, facility_id')
                .eq('id', cleanRelatedOrderId)
                .maybeSingle();
            if (salesOrder) {
                isSales = true;
                if (!resolvedPartnerId) resolvedPartnerId = salesOrder.customer_id;
                if (!resolvedFacilityId) resolvedFacilityId = salesOrder.facility_id;
            } else {
                const { data: purchaseOrder } = await supabase
                    .from('vgvina_purchase_orders')
                    .select('id, supplier_id, facility_id')
                    .eq('id', cleanRelatedOrderId)
                    .maybeSingle();
                if (purchaseOrder) {
                    isSales = false;
                    if (!resolvedPartnerId) resolvedPartnerId = purchaseOrder.supplier_id;
                    if (!resolvedFacilityId) resolvedFacilityId = purchaseOrder.facility_id;
                }
            }
        }

        const totalRefund = payload.items.reduce((sum, item) => sum + Math.round(item.quantity * item.price), 0)
            - (payload.returnFee || 0)
            - (payload.discount || 0);

        const nextStatus = payload.status || 'COMPLETED';
        if (nextStatus !== 'PENDING' && !isDebtDeduction && cleanRefundAccountId && payload.items.length > 0 && totalRefund > 0) {
            const txnType = isSales ? 'EXPENSE' : 'INCOME';
            const { data: txn, error: txnErr } = await supabase.from('vgvina_financial_transactions').insert({
                code: `REFUND-${effectiveCode}`,
                type: txnType,
                transaction_date: payload.returnDate,
                amount: totalRefund,
                description: `Hoàn tiền cho phiếu trả hàng ${effectiveCode}`,
                account_id: cleanRefundAccountId,
                employee_id: validEmpIds.length > 0 ? validEmpIds[0] : null,
                facility_id: resolvedFacilityId,
                partner_id: resolvedPartnerId,
                related_order_id: id,
                related_order_type: 'RETURN'
            }).select().single();

            if (txnErr) throw txnErr;

            if (txn && validEmpIds.length > 0) {
                const insTxnAss = await supabase.from('vgvina_transaction_assignees').insert(
                    validEmpIds.map(empId => ({ transaction_id: txn.id, employee_id: empId }))
                );
                assertNoDbError(insTxnAss, 'updateReturnVoucher.insertTxnAssignees');
            }

            const balanceDelta = txnType === 'INCOME' ? totalRefund : -totalRefund;
            await accountService.adjustAccountBalance(cleanRefundAccountId, balanceDelta);
        }

        if (oldPartnerId && oldPartnerId !== resolvedPartnerId) {
            await debtService.reconcilePartnerDebts(oldPartnerId, 'Hệ thống');
        }
        if (resolvedPartnerId) {
            await debtService.reconcilePartnerDebts(resolvedPartnerId, 'Hệ thống');
        } else {
            await accountService.syncDebtAccountsBalance();
        }

        return updatedRv;
    },

    async approveReturnVoucher(id: string) {
        const { data: rv, error } = await supabase
            .from('vgvina_return_vouchers')
            .select(`
                *,
                items:vgvina_return_voucher_items(*),
                assignees:vgvina_return_assignees(employee_id)
            `)
            .eq('id', id)
            .single();
        if (error || !rv) throw error || new Error('Không tìm thấy phiếu trả hàng.');
        if (rv.status === 'COMPLETED' || rv.status === 'APPROVED') return rv;

        return this.updateReturnVoucher(id, {
            code: rv.code,
            returnDate: rv.return_date,
            relatedOrderId: rv.related_order_id,
            assignedUserIds: extractAssigneeIds(rv.assignees),
            reason: rv.reason || '',
            handlingMethod: rv.handling_method || 'Trừ công nợ',
            items: (rv.items || []).map((it: any) => ({
                productId: it.product_id,
                quantity: Number(it.quantity) || 0,
                price: Number(it.price) || 0,
                notes: it.notes
            })),
            returnFee: Number(rv.return_fee) || 0,
            discount: Number(rv.discount) || 0,
            refundAccountId: rv.refund_account_id || undefined,
            notes: rv.notes || '',
            status: 'COMPLETED'
        });
    },

    async deleteScrappingVoucher(id: string): Promise<void> {
        const delItems = await supabase.from('vgvina_scrapping_voucher_items').delete().eq('scrapping_id', id);
        assertNoDbError(delItems, 'deleteScrappingVoucher.items');
        const delAss = await supabase.from('vgvina_scrapping_assignees').delete().eq('scrapping_id', id);
        assertNoDbError(delAss, 'deleteScrappingVoucher.assignees');
        const { error } = await supabase
            .from('vgvina_scrapping_vouchers')
            .delete()
            .eq('id', id);
        if (error) throw error;
    },

    // ============================================
    // SCRAPPING VOUCHER
    // ============================================
    async createScrappingVoucher(payload: {
        code: string;
        scrappingDate: string;
        facilityId: string;
        assignedUserIds: string[];
        reason: string;
        items: {
            productId: string;
            quantity: number;
            notes?: string;
        }[];
        notes?: string;
        status?: string;
    }) {
        const validEmpIds = toBigIntIdArray(payload.assignedUserIds);
        const { data: scrappingData, error: scrappingError } = await supabase
            .from('vgvina_scrapping_vouchers')
            .insert({
                code: payload.code,
                scrapping_date: payload.scrappingDate,
                facility_id: toNullableUuid(payload.facilityId),
                assigned_user_id: validEmpIds.length > 0 ? validEmpIds[0] : null,
                reason: payload.reason,
                notes: payload.notes,
                status: payload.status || 'PENDING'
            })
            .select()
            .single();

        if (scrappingError) throw scrappingError;

        const scrappingId = scrappingData.id;

        if (validEmpIds.length > 0) {
            const assignees = validEmpIds.map(empId => ({
                scrapping_id: scrappingId,
                employee_id: empId
            }));
            const assRes = await supabase.from('vgvina_scrapping_assignees').insert(assignees);
            assertNoDbError(assRes, 'createScrappingVoucher.assignees');
        }

        const scrappingItems = payload.items
            .filter(item => toNullableUuid(item.productId))
            .map(item => ({
                scrapping_id: scrappingId,
                product_id: item.productId,
                quantity: item.quantity,
                notes: item.notes
            }));

        const { error: itemsError } = await supabase
            .from('vgvina_scrapping_voucher_items')
            .insert(scrappingItems);

        if (itemsError) {
            await supabase.from('vgvina_scrapping_assignees').delete().eq('scrapping_id', scrappingId);
            await supabase.from('vgvina_scrapping_vouchers').delete().eq('id', scrappingId);
            throw itemsError;
        }

        return scrappingData;
    },

    async deleteReturnVoucher(id: string): Promise<void> {
        const { data: rv, error: rvErr } = await supabase
            .from('vgvina_return_vouchers')
            .select('id, code, related_order_id')
            .eq('id', id)
            .maybeSingle();
        if (rvErr) throw rvErr;

        let refundTxns: any[] = [];
        if (rv) {
            const { data: linked, error: linkErr } = await supabase
                .from('vgvina_financial_transactions')
                .select('id, amount, type, account_id, partner_id')
                .or(`related_order_id.eq.${id},code.eq.REFUND-${rv.code}`);
            if (linkErr) throw linkErr;
            refundTxns = linked || [];
        }

        let resolvedPartnerId: string | null = refundTxns.find(t => t.partner_id)?.partner_id || null;
        if (!resolvedPartnerId && rv?.related_order_id) {
            const { data: so } = await supabase
                .from('vgvina_sales_orders')
                .select('customer_id')
                .eq('id', rv.related_order_id)
                .maybeSingle();
            if (so?.customer_id) {
                resolvedPartnerId = so.customer_id;
            } else {
                const { data: po } = await supabase
                    .from('vgvina_purchase_orders')
                    .select('supplier_id')
                    .eq('id', rv.related_order_id)
                    .maybeSingle();
                resolvedPartnerId = po?.supplier_id || null;
            }
        }

        const delItems = await supabase.from('vgvina_return_voucher_items').delete().eq('return_id', id);
        assertNoDbError(delItems, 'deleteReturnVoucher.items');
        const delAss = await supabase.from('vgvina_return_assignees').delete().eq('return_id', id);
        assertNoDbError(delAss, 'deleteReturnVoucher.assignees');
        const { error } = await supabase.from('vgvina_return_vouchers').delete().eq('id', id);
        if (error) throw error;

        for (const txn of refundTxns) {
            const delTAss = await supabase.from('vgvina_transaction_assignees').delete().eq('transaction_id', txn.id);
            assertNoDbError(delTAss, 'deleteReturnVoucher.txnAssignees');
            const delTxn = await supabase.from('vgvina_financial_transactions').delete().eq('id', txn.id);
            assertNoDbError(delTxn, 'deleteReturnVoucher.txn');
            if (txn.account_id) {
                const amt = Number(txn.amount) || 0;
                const reverseDelta = txn.type === 'INCOME' ? -amt : amt;
                await accountService.adjustAccountBalance(txn.account_id, reverseDelta);
            }
        }

        if (resolvedPartnerId) {
            await debtService.reconcilePartnerDebts(resolvedPartnerId, 'Hệ thống');
        } else {
            await accountService.syncDebtAccountsBalance();
        }
    },

    async getReturnVouchers(facilityId?: string, employeeId?: number): Promise<any[]> {
        try {
            const rawReturnsData = await fetchAllRows<any>((from, to) =>
                supabase
                    .from('vgvina_return_vouchers')
                    .select(`
                        *,
                        items:vgvina_return_voucher_items (
                            *,
                            product:product_id ( id, name, sku, unit )
                        ),
                        assignees:vgvina_return_assignees (
                            employee_id,
                            employee:employee_id ( id, full_name )
                        )
                    `)
                    .order('created_at', { ascending: false })
                    .order('id', { ascending: false })
                    .range(from, to)
            );

            const returnsData = employeeId
                ? (rawReturnsData || []).filter((r: any) => matchesAssignedEmployee(r, employeeId))
                : (rawReturnsData || []);

            if (returnsData.length === 0) return [];

            const relatedOrderIds = Array.from(
                new Set(returnsData.map((r: any) => r.related_order_id).filter(Boolean))
            ) as string[];

            const [salesOrders, purchaseOrders] = await Promise.all([
                fetchInChunks<any>(relatedOrderIds, async (chunk) => {
                    const { data, error } = await supabase
                        .from('vgvina_sales_orders')
                        .select('id, code, facility_id, partner:customer_id ( name )')
                        .in('id', chunk);
                    if (error) throw error;
                    return data || [];
                }),
                fetchInChunks<any>(relatedOrderIds, async (chunk) => {
                    const { data, error } = await supabase
                        .from('vgvina_purchase_orders')
                        .select('id, code, facility_id, partner:supplier_id ( name )')
                        .in('id', chunk);
                    if (error) throw error;
                    return data || [];
                })
            ]);

            const salesMap = new Map(salesOrders.map(o => [o.id, o]));
            const purchaseMap = new Map(purchaseOrders.map(o => [o.id, o]));

            let mappedReturns = returnsData.map((v: any) => {
                const salesOrder = salesMap.get(v.related_order_id);
                const purchaseOrder = purchaseMap.get(v.related_order_id);

                let partnerName = 'N/A';
                let relatedOrderCode = 'N/A';
                let relatedOrderType: 'SALES' | 'PURCHASE' = 'SALES';
                if (salesOrder) {
                    partnerName = (salesOrder.partner as any)?.name || 'N/A';
                    relatedOrderCode = salesOrder.code;
                    relatedOrderType = 'SALES';
                } else if (purchaseOrder) {
                    partnerName = (purchaseOrder.partner as any)?.name || 'N/A';
                    relatedOrderCode = purchaseOrder.code;
                    relatedOrderType = 'PURCHASE';
                }

                return {
                    ...v,
                    customer_name: partnerName,
                    related_order_code: relatedOrderCode,
                    related_order_type: relatedOrderType,
                    assigned_user_ids: extractAssigneeIds(v.assignees),
                    assigned_user_names: (v.assignees || []).map((a: any) => a.employee?.full_name).filter(Boolean),
                    items: (v.items || []).map((i: any) => ({
                        ...i,
                        product: i.product || { name: 'Unknown', sku: 'N/A', unit: '?' }
                    })),
                    total_amount: (v.items || []).reduce((sum: number, item: any) => sum + Math.round(Number(item.quantity) * Number(item.price)), 0) - Number(v.return_fee || 0) - Number(v.discount || 0)
                };
            });

            if (facilityId) {
                mappedReturns = mappedReturns.filter((v: any) => {
                    const salesOrder = salesMap.get(v.related_order_id);
                    const purchaseOrder = purchaseMap.get(v.related_order_id);
                    const orderFacilityId = salesOrder?.facility_id || purchaseOrder?.facility_id;
                    return orderFacilityId === facilityId;
                });
            }

            return mappedReturns;
        } catch (err: any) {
            console.error("[orderService] getReturnVouchers error:", err.message);
            throw err;
        }
    },

    async getInternalTransfers(facilityId?: string, employeeId?: number): Promise<any[]> {
        try {
            const rawData = await fetchAllRows<any>((from, to) => {
                let query = supabase
                    .from('vgvina_internal_transfers')
                    .select(`
                        *,
                        from_facility:from_facility_id ( name ),
                        to_facility:to_facility_id ( name ),
                        items:vgvina_internal_transfer_items (
                            *,
                            product:product_id ( id, name, sku, unit, price )
                        ),
                        assignees:vgvina_internal_transfer_assignees (
                            employee_id,
                            employee:employee_id ( id, full_name )
                        )
                    `)
                    .order('created_at', { ascending: false })
                    .order('id', { ascending: false })
                    .range(from, to);

                if (facilityId) {
                    query = query.or(`from_facility_id.eq.${facilityId},to_facility_id.eq.${facilityId}`);
                }
                return query;
            });

            const data = employeeId
                ? (rawData || []).filter((v: any) => matchesAssignedEmployee(v, employeeId))
                : (rawData || []);

            return data.map((v: any) => {
                const assignedNames = (v.assignees || []).map((a: any) => a.employee?.full_name).filter(Boolean);
                return {
                    ...v,
                    date: v.transfer_date || v.created_at,
                    creator_user: assignedNames.length > 0 ? assignedNames.join(', ') : 'Hệ thống',
                    from_warehouse: v.from_facility?.name || 'N/A',
                    to_warehouse: v.to_facility?.name || 'N/A',
                    from_facility_name: v.from_facility?.name,
                    to_facility_name: v.to_facility?.name,
                    assigned_user_ids: extractAssigneeIds(v.assignees, v.assigned_user_id),
                    assigned_user_names: assignedNames,
                    items: (v.items || []).map((i: any) => ({
                        ...i,
                        product: i.product || { name: 'Unknown', sku: 'N/A', unit: '?', price: 0 }
                    }))
                };
            });
        } catch (err: any) {
            console.warn("[orderService] Internal transfer JOIN failed, falling back:", err.message);
            const data = await fetchAllRows<any>((from, to) => {
                let query = supabase
                    .from('vgvina_internal_transfers')
                    .select(`*, from_facility:from_facility_id ( name ), to_facility:to_facility_id ( name )`)
                    .order('created_at', { ascending: false })
                    .order('id', { ascending: false })
                    .range(from, to);

                if (facilityId) {
                    query = query.or(`from_facility_id.eq.${facilityId},to_facility_id.eq.${facilityId}`);
                }
                return query;
            });

            return (data || []).map((v: any) => ({
                ...v,
                date: v.transfer_date || v.created_at,
                creator_user: 'Hệ thống',
                from_warehouse: v.from_facility?.name || 'N/A',
                to_warehouse: v.to_facility?.name || 'N/A',
                from_facility_name: v.from_facility?.name,
                to_facility_name: v.to_facility?.name,
                assigned_user_ids: extractAssigneeIds(null, v.assigned_user_id),
                assigned_user_names: [],
                items: []
            }));
        }
    },

    async getScrappingVouchers(facilityId?: string, employeeId?: number): Promise<any[]> {
        try {
            const rawData = await fetchAllRows<any>((from, to) => {
                let query = supabase
                    .from('vgvina_scrapping_vouchers')
                    .select(`
                        *,
                        facility:facility_id ( name ),
                        items:vgvina_scrapping_voucher_items (
                            *,
                            product:product_id ( id, name, sku, unit, price )
                        ),
                        assignees:vgvina_scrapping_assignees (
                            employee_id,
                            employee:employee_id ( id, full_name )
                        )
                    `)
                    .order('created_at', { ascending: false })
                    .order('id', { ascending: false })
                    .range(from, to);

                if (facilityId) query = query.eq('facility_id', facilityId);
                return query;
            });

            const data = employeeId
                ? (rawData || []).filter((v: any) => matchesAssignedEmployee(v, employeeId))
                : (rawData || []);

            return data.map((v: any) => {
                const assignedNames = (v.assignees || []).map((a: any) => a.employee?.full_name).filter(Boolean);
                const mappedItems = (v.items || []).map((i: any) => {
                    const prod = i.product || { name: 'Unknown', sku: 'N/A', unit: '?', price: 0 };
                    const qty = Number(i.quantity) || 0;
                    const unitPrice = Number(i.price ?? prod.price ?? 0) || 0;
                    const itemValue = Math.round(qty * unitPrice);
                    return {
                        ...i,
                        product: prod,
                        product_name: prod.name,
                        sku: prod.sku || 'N/A',
                        unit: prod.unit || '',
                        price: unitPrice,
                        value: itemValue
                    };
                });
                const totalValue = mappedItems.reduce((sum: number, it: any) => sum + (Number(it.value) || 0), 0);

                return {
                    ...v,
                    date: v.scrapping_date || v.created_at,
                    facility_name: v.facility?.name || 'N/A',
                    warehouse: v.facility?.name || 'N/A',
                    creator_user: assignedNames.length > 0 ? assignedNames.join(', ') : 'Hệ thống',
                    assigned_user_ids: extractAssigneeIds(v.assignees, v.assigned_user_id),
                    assigned_user_names: assignedNames,
                    items: mappedItems,
                    total_value: totalValue
                };
            });
        } catch (err: any) {
            console.warn("[orderService] Scrapping voucher JOIN failed, falling back:", err.message);
            const data = await fetchAllRows<any>((from, to) => {
                let query = supabase
                    .from('vgvina_scrapping_vouchers')
                    .select(`*, facility:facility_id ( name )`)
                    .order('created_at', { ascending: false })
                    .order('id', { ascending: false })
                    .range(from, to);

                if (facilityId) query = query.eq('facility_id', facilityId);
                return query;
            });

            return (data || []).map((v: any) => ({
                ...v,
                date: v.scrapping_date || v.created_at,
                facility_name: v.facility?.name || 'N/A',
                warehouse: v.facility?.name || 'N/A',
                creator_user: 'Hệ thống',
                assigned_user_ids: extractAssigneeIds(null, v.assigned_user_id),
                assigned_user_names: [],
                items: [],
                total_value: 0
            }));
        }
    },

    async deleteSalesOrder(id: string) {
        const { data: linkedReturns, error: retErr } = await supabase
            .from('vgvina_return_vouchers')
            .select('id, code')
            .eq('related_order_id', id)
            .limit(1);
        if (retErr) throw retErr;

        if (linkedReturns && linkedReturns.length > 0) {
            throw new Error(`Không thể xóa đơn hàng này vì đã có phiếu trả hàng liên kết (${linkedReturns[0].code}). Vui lòng xóa phiếu trả hàng trước.`);
        }

        const { data: order, error: ordErr } = await supabase
            .from('vgvina_sales_orders')
            .select('customer_id')
            .eq('id', id)
            .maybeSingle();
        if (ordErr) throw ordErr;

        await this.cleanupTransactions(id, 'SALES');
        const delItems = await supabase.from('vgvina_sales_order_items').delete().eq('order_id', id);
        assertNoDbError(delItems, 'deleteSalesOrder.items');
        const delAss = await supabase.from('vgvina_sales_order_assignees').delete().eq('order_id', id);
        assertNoDbError(delAss, 'deleteSalesOrder.assignees');
        const { error } = await supabase.from('vgvina_sales_orders').delete().eq('id', id);
        if (error) throw error;

        if (order?.customer_id) {
            await debtService.reconcilePartnerDebts(order.customer_id, 'Hệ thống');
        } else {
            await accountService.syncDebtAccountsBalance();
        }
    },

    async deletePurchaseOrder(id: string) {
        const { data: linkedReturns, error: retErr } = await supabase
            .from('vgvina_return_vouchers')
            .select('id, code')
            .eq('related_order_id', id)
            .limit(1);
        if (retErr) throw retErr;

        if (linkedReturns && linkedReturns.length > 0) {
            throw new Error(`Không thể xóa phiếu nhập này vì đã có phiếu trả hàng liên kết (${linkedReturns[0].code}). Vui lòng xóa phiếu trả hàng trước.`);
        }

        const { data: order, error: ordErr } = await supabase
            .from('vgvina_purchase_orders')
            .select('supplier_id')
            .eq('id', id)
            .maybeSingle();
        if (ordErr) throw ordErr;

        await this.cleanupTransactions(id, 'PURCHASE');
        const delItems = await supabase.from('vgvina_purchase_order_items').delete().eq('order_id', id);
        assertNoDbError(delItems, 'deletePurchaseOrder.items');
        const delAss = await supabase.from('vgvina_purchase_order_assignees').delete().eq('order_id', id);
        assertNoDbError(delAss, 'deletePurchaseOrder.assignees');
        const { error } = await supabase.from('vgvina_purchase_orders').delete().eq('id', id);
        if (error) throw error;

        if (order?.supplier_id) {
            await debtService.reconcilePartnerDebts(order.supplier_id, 'Hệ thống');
        } else {
            await accountService.syncDebtAccountsBalance();
        }
    },

    async cleanupTransactions(orderId: string, type: 'SALES' | 'PURCHASE') {
        const { data: txns, error: txnsErr } = await supabase
            .from('vgvina_financial_transactions')
            .select('id, amount, type, account_id')
            .eq('related_order_id', orderId)
            .eq('related_order_type', type);
        if (txnsErr) throw txnsErr;

        if (txns && txns.length > 0) {
            const txnIds = txns.map(t => t.id);
            const delAss = await supabase.from('vgvina_transaction_assignees').delete().in('transaction_id', txnIds);
            assertNoDbError(delAss, 'cleanupTransactions.txnAssignees');

            // Delete transactions FIRST and verify success before reversing cash account balances
            const delTxns = await supabase
                .from('vgvina_financial_transactions')
                .delete()
                .eq('related_order_id', orderId)
                .eq('related_order_type', type);
            assertNoDbError(delTxns, 'cleanupTransactions.txns');

            for (const txn of txns) {
                if (txn.account_id) {
                    const amt = Number(txn.amount) || 0;
                    if (amt !== 0) {
                        const reverseDelta = txn.type === 'INCOME' ? -amt : amt;
                        await accountService.adjustAccountBalance(txn.account_id, reverseDelta);
                    }
                }
            }
        }

        const { data: debts, error: debtsErr } = await supabase
            .from('vgvina_debt_transactions')
            .select('id')
            .eq('related_order_id', orderId)
            .eq('related_order_type', type);
        if (debtsErr) throw debtsErr;

        if (debts && debts.length > 0) {
            const debtIds = debts.map(d => d.id);
            const delDebtAss = await supabase.from('vgvina_debt_assignees').delete().in('debt_id', debtIds);
            assertNoDbError(delDebtAss, 'cleanupTransactions.debtAssignees');
            const delDebts = await supabase
                .from('vgvina_debt_transactions')
                .delete()
                .eq('related_order_id', orderId)
                .eq('related_order_type', type);
            assertNoDbError(delDebts, 'cleanupTransactions.debts');
        }
    },

    async updateSalesOrder(id: string, payload: Partial<CreateOrderPayload>) {
        const { data: existing, error: existErr } = await supabase
            .from('vgvina_sales_orders')
            .select('*')
            .eq('id', id)
            .single();

        if (existErr || !existing) throw existErr || new Error("Order not found");

        const oldStatus = existing.status;
        const newStatus = payload.status || oldStatus;
        const nextCustomerId = payload.partnerId !== undefined ? toNullableUuid(payload.partnerId) : existing.customer_id;
        const nextFacilityId = payload.facilityId !== undefined ? toNullableUuid(payload.facilityId) : existing.facility_id;
        const nextAccountId = payload.accountId !== undefined ? toNullableUuid(payload.accountId) : existing.account_id;
        const validEmpIds = payload.assignedUserIds !== undefined ? toBigIntIdArray(payload.assignedUserIds) : undefined;
        const nextDiscount = payload.discount !== undefined ? Math.max(0, Number(payload.discount) || 0) : Number(existing.discount || 0);
        const { netTotal } = payload.items
            ? computeNetOrderAmounts(payload.items, payload.totalAmount, nextDiscount)
            : { netTotal: payload.totalAmount !== undefined ? Number(payload.totalAmount) : Number(existing.total_amount) };

        const plan = planOrderUpdateFlow({
            oldStatus,
            newStatus,
            oldFacilityId: existing.facility_id,
            newFacilityId: nextFacilityId,
            oldPartnerId: existing.customer_id,
            newPartnerId: nextCustomerId,
        });

        if (plan.wasEffective) {
            await this.cleanupTransactions(id, 'SALES');
        }

        if (plan.mustBounceToPendingBeforeHeaderUpdate) {
            const { error: bounceError } = await supabase
                .from('vgvina_sales_orders')
                .update({ status: 'PENDING' })
                .eq('id', id);
            if (bounceError) throw bounceError;
        }

        const { error: orderError } = await supabase
            .from('vgvina_sales_orders')
            .update({
                code: payload.code,
                customer_id: nextCustomerId,
                facility_id: nextFacilityId,
                assigned_user_id: validEmpIds !== undefined
                    ? (validEmpIds.length > 0 ? validEmpIds[0] : null)
                    : undefined,
                order_date: payload.orderDate,
                status: plan.intermediateStatus,
                total_amount: netTotal,
                discount: nextDiscount,
                amount_paid: payload.amountPaid,
                notes: payload.notes,
                account_id: nextAccountId
            })
            .eq('id', id);

        if (orderError) throw orderError;

        if (validEmpIds !== undefined) {
            const delAss = await supabase.from('vgvina_sales_order_assignees').delete().eq('order_id', id);
            assertNoDbError(delAss, 'updateSalesOrder.deleteAssignees');
            if (validEmpIds.length > 0) {
                const assignees = validEmpIds.map(empId => ({ order_id: id, employee_id: empId }));
                const insAss = await supabase.from('vgvina_sales_order_assignees').insert(assignees);
                assertNoDbError(insAss, 'updateSalesOrder.insertAssignees');
            }
        }

        if (payload.items) {
            const delItems = await supabase.from('vgvina_sales_order_items').delete().eq('order_id', id);
            assertNoDbError(delItems, 'updateSalesOrder.deleteItems');
            const orderItems = payload.items
                .filter(item => toNullableUuid(item.productId))
                .map(item => ({
                    order_id: id,
                    product_id: item.productId,
                    quantity: item.quantity,
                    price: item.price,
                    notes: item.notes
                }));
            if (orderItems.length > 0) {
                const { error: itemsError } = await supabase.from('vgvina_sales_order_items').insert(orderItems);
                if (itemsError) throw itemsError;
            }
        }

        if (newStatus !== plan.intermediateStatus) {
            const { error: statusError } = await supabase
                .from('vgvina_sales_orders')
                .update({ status: newStatus })
                .eq('id', id);
            if (statusError) throw statusError;
        }

        const operator = payload.operatorName || 'Hệ thống';
        if (plan.willBeEffective) {
            const effectiveEmpIds = validEmpIds !== undefined
                ? validEmpIds.map(String)
                : (existing.assigned_user_id ? [String(existing.assigned_user_id)] : []);

            const fullPayload: CreateOrderPayload = {
                code: payload.code || existing.code,
                partnerId: nextCustomerId || '',
                facilityId: nextFacilityId || '',
                assignedUserIds: effectiveEmpIds,
                orderDate: payload.orderDate || existing.order_date,
                status: newStatus as OrderStatus,
                items: payload.items || [],
                totalAmount: netTotal,
                amountPaid: payload.amountPaid ?? existing.amount_paid,
                discount: nextDiscount,
                notes: payload.notes ?? existing.notes,
                accountId: nextAccountId || undefined,
                operatorName: operator,
            };

            await this.handleTransactions(id, 'SALES', fullPayload);
        }

        if (plan.partnersToReconcileAfterCleanup.length > 0) {
            for (const pid of plan.partnersToReconcileAfterCleanup) {
                await debtService.reconcilePartnerDebts(pid, operator);
            }
        } else if (plan.wasEffective && !plan.willBeEffective) {
            await accountService.syncDebtAccountsBalance();
        }
    },

    async updatePurchaseOrder(id: string, payload: Partial<CreateOrderPayload>) {
        const { data: existing, error: existErr } = await supabase
            .from('vgvina_purchase_orders')
            .select('*')
            .eq('id', id)
            .single();

        if (existErr || !existing) throw existErr || new Error("Order not found");

        const oldStatus = existing.status;
        const newStatus = payload.status || oldStatus;
        const nextSupplierId = payload.partnerId !== undefined ? toNullableUuid(payload.partnerId) : existing.supplier_id;
        const nextFacilityId = payload.facilityId !== undefined ? toNullableUuid(payload.facilityId) : existing.facility_id;
        const nextAccountId = payload.accountId !== undefined ? toNullableUuid(payload.accountId) : existing.account_id;
        const validEmpIds = payload.assignedUserIds !== undefined ? toBigIntIdArray(payload.assignedUserIds) : undefined;
        const nextDiscount = payload.discount !== undefined ? Math.max(0, Number(payload.discount) || 0) : Number(existing.discount || 0);
        const { netTotal } = payload.items
            ? computeNetOrderAmounts(payload.items, payload.totalAmount, nextDiscount)
            : { netTotal: payload.totalAmount !== undefined ? Number(payload.totalAmount) : Number(existing.total_amount) };

        const plan = planOrderUpdateFlow({
            oldStatus,
            newStatus,
            oldFacilityId: existing.facility_id,
            newFacilityId: nextFacilityId,
            oldPartnerId: existing.supplier_id,
            newPartnerId: nextSupplierId,
        });

        if (plan.wasEffective) {
            await this.cleanupTransactions(id, 'PURCHASE');
        }

        if (plan.mustBounceToPendingBeforeHeaderUpdate) {
            const { error: bounceError } = await supabase
                .from('vgvina_purchase_orders')
                .update({ status: 'PENDING' })
                .eq('id', id);
            if (bounceError) throw bounceError;
        }

        const { error: orderError } = await supabase
            .from('vgvina_purchase_orders')
            .update({
                code: payload.code,
                supplier_id: nextSupplierId,
                facility_id: nextFacilityId,
                assigned_user_id: validEmpIds !== undefined
                    ? (validEmpIds.length > 0 ? validEmpIds[0] : null)
                    : undefined,
                order_date: payload.orderDate,
                status: plan.intermediateStatus,
                total_amount: netTotal,
                discount: nextDiscount,
                amount_paid: payload.amountPaid,
                notes: payload.notes,
                account_id: nextAccountId
            })
            .eq('id', id);

        if (orderError) throw orderError;

        if (validEmpIds !== undefined) {
            const delAss = await supabase.from('vgvina_purchase_order_assignees').delete().eq('order_id', id);
            assertNoDbError(delAss, 'updatePurchaseOrder.deleteAssignees');
            if (validEmpIds.length > 0) {
                const assignees = validEmpIds.map(empId => ({ order_id: id, employee_id: empId }));
                const insAss = await supabase.from('vgvina_purchase_order_assignees').insert(assignees);
                assertNoDbError(insAss, 'updatePurchaseOrder.insertAssignees');
            }
        }

        if (payload.items) {
            const delItems = await supabase.from('vgvina_purchase_order_items').delete().eq('order_id', id);
            assertNoDbError(delItems, 'updatePurchaseOrder.deleteItems');
            const orderItems = payload.items
                .filter(item => toNullableUuid(item.productId))
                .map(item => ({
                    order_id: id,
                    product_id: item.productId,
                    quantity: item.quantity,
                    price: item.price,
                    notes: item.notes
                }));
            if (orderItems.length > 0) {
                const { error: itemsError } = await supabase.from('vgvina_purchase_order_items').insert(orderItems);
                if (itemsError) throw itemsError;
            }
        }

        if (newStatus !== plan.intermediateStatus) {
            const { error: statusError } = await supabase
                .from('vgvina_purchase_orders')
                .update({ status: newStatus })
                .eq('id', id);
            if (statusError) throw statusError;
        }

        const operator = payload.operatorName || 'Hệ thống';
        if (plan.willBeEffective) {
            const effectiveEmpIds = validEmpIds !== undefined
                ? validEmpIds.map(String)
                : (existing.assigned_user_id ? [String(existing.assigned_user_id)] : []);

            const fullPayload: CreateOrderPayload = {
                code: payload.code || existing.code,
                partnerId: nextSupplierId || '',
                facilityId: nextFacilityId || '',
                assignedUserIds: effectiveEmpIds,
                orderDate: payload.orderDate || existing.order_date,
                status: newStatus as OrderStatus,
                items: payload.items || [],
                totalAmount: netTotal,
                amountPaid: payload.amountPaid ?? existing.amount_paid,
                discount: nextDiscount,
                notes: payload.notes ?? existing.notes,
                accountId: nextAccountId || undefined,
                operatorName: operator,
            };

            await this.handleTransactions(id, 'PURCHASE', fullPayload);
        }

        if (plan.partnersToReconcileAfterCleanup.length > 0) {
            for (const pid of plan.partnersToReconcileAfterCleanup) {
                await debtService.reconcilePartnerDebts(pid, operator);
            }
        } else if (plan.wasEffective && !plan.willBeEffective) {
            await accountService.syncDebtAccountsBalance();
        }
    }
};
