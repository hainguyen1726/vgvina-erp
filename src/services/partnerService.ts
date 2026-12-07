import { supabase } from '../supabaseClient';
import { Partner, PartnerType } from '../../types';
import {
    fetchAllRows,
    fetchInChunks,
    toNullableUuid,
    toNullableBigIntId,
    toBigIntIdArray,
    assertNoDbError
} from '../utils/supabasePagination';
import { normalizeDbEndDate } from '../utils/dateUtils';
import {
    matchesPartnerFacilityFilter,
    isVirtualDebtTransaction,
    splitStatementOpeningBalance
} from '../utils/dataVisibilityCore';

export const partnerService = {
    async getPartners(
        type?: PartnerType,
        facilityId?: string,
        options?: { includeBalances?: boolean }
    ): Promise<Partner[]> {
        const rawData = await fetchAllRows<any>((from, to) => {
            let query = supabase
                .from('vgvina_partners')
                .select(`
                    *,
                    facilities:vgvina_partner_facilities(facility_id),
                    users:vgvina_partner_users(user_id)
                `)
                .order('id', { ascending: true })
                .range(from, to);

            if (type) {
                query = query.eq('type', type);
            }
            return query;
        });

        // Keep branch-assigned partners AND company-wide partners (zero rows in vgvina_partner_facilities)
        const data = facilityId
            ? (rawData || []).filter((item: any) => matchesPartnerFacilityFilter(item.facilities, facilityId))
            : (rawData || []);

        if (options?.includeBalances === false) {
            return data.map((item: any) => ({
                id: item.id,
                name: item.name,
                type: item.type as PartnerType,
                tax_code: item.tax_code,
                address: item.address,
                phone: item.phone,
                email: item.email,
                assigned_user_ids: item.users?.map((u: any) => String(u.user_id)) || [],
                assigned_user_id: item.assigned_user_id ? String(item.assigned_user_id) : undefined,
                facility_ids: item.facilities?.map((f: any) => f.facility_id) || [],
                balance: 0,
                totalBalance: 0,
                payment_term: item.payment_term,
                payment_due_days: item.payment_due_days
            }));
        }

        // Calculate partner balances matching getPartnerStatement 100% (paginated + COMPLETED/DELIVERED only)
        const [salesRows, purchaseRows, txnsRows, returnsRows] = await Promise.all([
            fetchAllRows<any>((from, to) =>
                supabase
                    .from('vgvina_sales_orders')
                    .select('id, customer_id, total_amount, facility_id')
                    .in('status', ['COMPLETED', 'DELIVERED'])
                    .order('id', { ascending: true })
                    .range(from, to)
            ),
            fetchAllRows<any>((from, to) =>
                supabase
                    .from('vgvina_purchase_orders')
                    .select('id, supplier_id, total_amount, facility_id')
                    .in('status', ['COMPLETED', 'DELIVERED'])
                    .order('id', { ascending: true })
                    .range(from, to)
            ),
            fetchAllRows<any>((from, to) =>
                supabase
                    .from('vgvina_financial_transactions')
                    .select('id, partner_id, amount, type, account:account_id(name), facility_id')
                    .order('id', { ascending: true })
                    .range(from, to)
            ),
            fetchAllRows<any>((from, to) =>
                supabase
                    .from('vgvina_return_vouchers')
                    .select('id, return_fee, discount, status, related_order_id, items:vgvina_return_voucher_items(quantity, price)')
                    .in('status', ['COMPLETED', 'APPROVED'])
                    .order('id', { ascending: true })
                    .range(from, to)
            )
        ]);

        const totalsByPartner: Record<string, number> = {};
        const totalsByPartnerFacility: Record<string, number> = {};
        const totalsByPartnerNullFacility: Record<string, number> = {};

        function addPartnerAmount(pId: string, fId: string | null, amt: number, includeInBranchIfNullFacility: boolean = false) {
            if (!pId) return;
            totalsByPartner[pId] = (totalsByPartner[pId] || 0) + amt;
            if (fId) {
                const key = `${pId}_${fId}`;
                totalsByPartnerFacility[key] = (totalsByPartnerFacility[key] || 0) + amt;
            } else if (includeInBranchIfNullFacility) {
                totalsByPartnerNullFacility[pId] = (totalsByPartnerNullFacility[pId] || 0) + amt;
            }
        }

        const partnerMap = new Map((data || []).map((p: any) => [p.id, p]));

        // A. Sales Orders (increases CUSTOMER debt)
        salesRows.forEach((s: any) => {
            addPartnerAmount(s.customer_id, s.facility_id, Number(s.total_amount) || 0);
        });

        // B. Purchase Orders (increases SUPPLIER debt)
        purchaseRows.forEach((p: any) => {
            addPartnerAmount(p.supplier_id, p.facility_id, Number(p.total_amount) || 0);
        });

        // C. Financial Transactions
        txnsRows.forEach((t: any) => {
            if (!t.partner_id) return;
            const p = partnerMap.get(t.partner_id);
            if (!p) return;
            if (isVirtualDebtTransaction(t)) return;

            const amt = Number(t.amount) || 0;
            if (p.type === 'CUSTOMER') {
                if (t.type === 'INCOME') {
                    addPartnerAmount(t.partner_id, t.facility_id, -amt, true);
                } else if (t.type === 'EXPENSE') {
                    addPartnerAmount(t.partner_id, t.facility_id, amt, true);
                }
            } else { // SUPPLIER
                if (t.type === 'EXPENSE') {
                    addPartnerAmount(t.partner_id, t.facility_id, -amt, true);
                } else if (t.type === 'INCOME') {
                    addPartnerAmount(t.partner_id, t.facility_id, amt, true);
                }
            }
        });

        // D. Return Vouchers
        const salesOrderMap = new Map(salesRows.map((s: any) => [s.id, s]));
        const purchaseOrderMap = new Map(purchaseRows.map((p: any) => [p.id, p]));

        returnsRows.forEach((r: any) => {
            if (r.status !== 'COMPLETED' && r.status !== 'APPROVED') return;
            const itemsTotal = (r.items || []).reduce((sum: number, item: any) => 
                sum + Math.round(Number(item.quantity || 0) * Number(item.price || 0)), 0);
            const netTotal = itemsTotal - Number(r.return_fee || 0) - Number(r.discount || 0);
            if (netTotal <= 0) return;

            if (salesOrderMap.has(r.related_order_id)) {
                const s = salesOrderMap.get(r.related_order_id);
                addPartnerAmount(s.customer_id, s.facility_id, -netTotal);
            } else if (purchaseOrderMap.has(r.related_order_id)) {
                const p = purchaseOrderMap.get(r.related_order_id);
                addPartnerAmount(p.supplier_id, p.facility_id, -netTotal);
            }
        });

        return data.map((item: any) => {
            const pId = item.id;
            const totalBalance = totalsByPartner[pId] || 0;
            const balance = facilityId
                ? ((totalsByPartnerFacility[`${pId}_${facilityId}`] || 0) + (totalsByPartnerNullFacility[pId] || 0))
                : totalBalance;

            return {
                id: item.id,
                name: item.name,
                type: item.type as PartnerType,
                tax_code: item.tax_code,
                address: item.address,
                phone: item.phone,
                email: item.email,
                assigned_user_ids: item.users?.map((u: any) => String(u.user_id)) || [],
                assigned_user_id: item.assigned_user_id ? String(item.assigned_user_id) : undefined,
                facility_ids: item.facilities?.map((f: any) => f.facility_id) || [],
                balance: balance,
                totalBalance: totalBalance,
                payment_term: item.payment_term,
                payment_due_days: item.payment_due_days
            };
        });
    },

    async createPartner(partner: Omit<Partner, 'id'>) {
        const primaryUserId = toNullableBigIntId(partner.assigned_user_id ?? partner.assigned_user_ids?.[0]);
        const { data: newPartner, error: partnerError } = await supabase
            .from('vgvina_partners')
            .insert([{
                name: partner.name,
                type: partner.type,
                tax_code: partner.tax_code,
                address: partner.address,
                phone: partner.phone,
                email: partner.email,
                assigned_user_id: primaryUserId,
                payment_term: partner.payment_term || null,
                payment_due_days: partner.payment_due_days || 0
            }])
            .select()
            .single();

        if (partnerError) throw partnerError;

        const validFacilities = (partner.facility_ids || []).map(toNullableUuid).filter(Boolean) as string[];
        if (validFacilities.length > 0) {
            const res = await supabase.from('vgvina_partner_facilities').insert(
                validFacilities.map(fId => ({ partner_id: newPartner.id, facility_id: fId }))
            );
            assertNoDbError(res, 'createPartner.facilities');
        }

        const userIds = primaryUserId
            ? [primaryUserId]
            : toBigIntIdArray(partner.assigned_user_ids);
        if (userIds.length > 0) {
            const res = await supabase.from('vgvina_partner_users').insert(
                userIds.map(uId => ({ partner_id: newPartner.id, user_id: uId }))
            );
            assertNoDbError(res, 'createPartner.users');
        }

        return newPartner;
    },

    async createPartners(partners: Omit<Partner, 'id'>[]) {
        const { data, error } = await supabase
            .from('vgvina_partners')
            .insert(partners.map(p => ({
                name: p.name,
                type: p.type,
                tax_code: p.tax_code,
                address: p.address,
                phone: p.phone,
                email: p.email,
                assigned_user_id: toNullableBigIntId(p.assigned_user_id),
                payment_term: p.payment_term || null,
                payment_due_days: p.payment_due_days || 0
            })))
            .select();

        if (error) throw error;

        // Sync facility junction rows if provided on imported partners
        const facilityRows: Array<{ partner_id: string; facility_id: string }> = [];
        (data || []).forEach((created: any, idx: number) => {
            const src = partners[idx];
            const fIds = (src?.facility_ids || []).map(toNullableUuid).filter(Boolean) as string[];
            fIds.forEach(fId => facilityRows.push({ partner_id: created.id, facility_id: fId }));
        });
        if (facilityRows.length > 0) {
            const res = await supabase.from('vgvina_partner_facilities').insert(facilityRows);
            assertNoDbError(res, 'createPartners.facilities');
        }

        return data;
    },

    async updatePartner(id: string, partner: Partial<Partner>) {
        const nextAssignedId =
            partner.assigned_user_id !== undefined || partner.assigned_user_ids !== undefined
                ? toNullableBigIntId(partner.assigned_user_id || partner.assigned_user_ids?.[0])
                : undefined;

        const updatePayload: Record<string, any> = {
            name: partner.name,
            type: partner.type,
            tax_code: partner.tax_code,
            address: partner.address,
            phone: partner.phone,
            email: partner.email,
            payment_term: partner.payment_term || null,
            payment_due_days: partner.payment_due_days || 0
        };
        if (nextAssignedId !== undefined) {
            updatePayload.assigned_user_id = nextAssignedId;
        }

        const { data: updatedPartner, error: partnerError } = await supabase
            .from('vgvina_partners')
            .update(updatePayload)
            .eq('id', id)
            .select()
            .single();

        if (partnerError) throw partnerError;

        if (partner.facility_ids !== undefined) {
            const delRes = await supabase.from('vgvina_partner_facilities').delete().eq('partner_id', id);
            assertNoDbError(delRes, 'updatePartner.deleteFacilities');
            const validFacilities = (partner.facility_ids || []).map(toNullableUuid).filter(Boolean) as string[];
            if (validFacilities.length > 0) {
                const insRes = await supabase.from('vgvina_partner_facilities').insert(
                    validFacilities.map(fId => ({ partner_id: id, facility_id: fId }))
                );
                assertNoDbError(insRes, 'updatePartner.insertFacilities');
            }
        }

        if (nextAssignedId !== undefined) {
            const delRes = await supabase.from('vgvina_partner_users').delete().eq('partner_id', id);
            assertNoDbError(delRes, 'updatePartner.deleteUsers');
            if (nextAssignedId !== null) {
                const insRes = await supabase.from('vgvina_partner_users').insert([{ partner_id: id, user_id: nextAssignedId }]);
                assertNoDbError(insRes, 'updatePartner.insertUsers');
            }
        }

        return updatedPartner;
    },

    async deletePartner(id: string) {
        const [soCheck, poCheck, txnCheck, debtCheck] = await Promise.all([
            supabase.from('vgvina_sales_orders').select('id').eq('customer_id', id).limit(1),
            supabase.from('vgvina_purchase_orders').select('id').eq('supplier_id', id).limit(1),
            supabase.from('vgvina_financial_transactions').select('id').eq('partner_id', id).limit(1),
            supabase.from('vgvina_debt_transactions').select('id').eq('partner_id', id).limit(1),
        ]);

        if (
            (soCheck.data && soCheck.data.length > 0) ||
            (poCheck.data && poCheck.data.length > 0) ||
            (txnCheck.data && txnCheck.data.length > 0) ||
            (debtCheck.data && debtCheck.data.length > 0)
        ) {
            throw new Error('Không thể xóa đối tác này vì đã có đơn hàng, công nợ hoặc giao dịch thu/chi phát sinh.');
        }

        await Promise.all([
            supabase.from('vgvina_partner_facilities').delete().eq('partner_id', id),
            supabase.from('vgvina_partner_users').delete().eq('partner_id', id),
            supabase.from('vgvina_partner_transfers').delete().eq('partner_id', id),
        ]);

        const { error } = await supabase
            .from('vgvina_partners')
            .delete()
            .eq('id', id);

        if (error) throw error;
    },

    async getPartnerStatement(partnerId: string, fromDate?: string, toDate?: string, facilityId?: string) {
        // Fetch partner details first to know partner type
        const { data: partnerData, error: partnerError } = await supabase
            .from('vgvina_partners')
            .select('type')
            .eq('id', partnerId)
            .single();

        if (partnerError) throw partnerError;
        const partnerType = partnerData?.type;

        const dbToDate = normalizeDbEndDate(toDate);

        const [salesRows, purchaseRows, txnsRows, allSalesIdsRows, allPurchaseIdsRows] = await Promise.all([
            fetchAllRows<any>((from, to) => {
                let q = supabase
                    .from('vgvina_sales_orders')
                    .select('id, code, order_date, total_amount, notes')
                    .eq('customer_id', partnerId)
                    .in('status', ['COMPLETED', 'DELIVERED'])
                    .order('id', { ascending: true })
                    .range(from, to);
                if (facilityId) q = q.eq('facility_id', facilityId);
                if (dbToDate) q = q.lte('order_date', dbToDate);
                return q;
            }),
            fetchAllRows<any>((from, to) => {
                let q = supabase
                    .from('vgvina_purchase_orders')
                    .select('id, code, order_date, total_amount, notes')
                    .eq('supplier_id', partnerId)
                    .in('status', ['COMPLETED', 'DELIVERED'])
                    .order('id', { ascending: true })
                    .range(from, to);
                if (facilityId) q = q.eq('facility_id', facilityId);
                if (dbToDate) q = q.lte('order_date', dbToDate);
                return q;
            }),
            fetchAllRows<any>((from, to) => {
                let q = supabase
                    .from('vgvina_financial_transactions')
                    .select('id, code, transaction_date, amount, type, description, account:account_id ( name )')
                    .eq('partner_id', partnerId)
                    .order('id', { ascending: true })
                    .range(from, to);
                if (facilityId) q = q.or(`facility_id.eq.${facilityId},facility_id.is.null`);
                if (dbToDate) q = q.lte('transaction_date', dbToDate);
                return q;
            }),
            fetchAllRows<any>((from, to) => {
                let q = supabase
                    .from('vgvina_sales_orders')
                    .select('id')
                    .eq('customer_id', partnerId)
                    .in('status', ['COMPLETED', 'DELIVERED'])
                    .order('id', { ascending: true })
                    .range(from, to);
                if (facilityId) q = q.eq('facility_id', facilityId);
                return q;
            }),
            fetchAllRows<any>((from, to) => {
                let q = supabase
                    .from('vgvina_purchase_orders')
                    .select('id')
                    .eq('supplier_id', partnerId)
                    .in('status', ['COMPLETED', 'DELIVERED'])
                    .order('id', { ascending: true })
                    .range(from, to);
                if (facilityId) q = q.eq('facility_id', facilityId);
                return q;
            })
        ]);

        const salesOrderIds = new Set((allSalesIdsRows || []).map(s => s.id));
        const purchaseOrderIds = new Set((allPurchaseIdsRows || []).map(p => p.id));
        const allPartnerOrderIds = [...salesOrderIds, ...purchaseOrderIds];

        const partnerReturns = await fetchInChunks<any>(allPartnerOrderIds, async (chunk) => {
            let q = supabase
                .from('vgvina_return_vouchers')
                .select(`
                    id, code, return_date, return_fee, discount, status, notes, handling_method, related_order_id,
                    items:vgvina_return_voucher_items ( quantity, price )
                `)
                .in('related_order_id', chunk)
                .in('status', ['COMPLETED', 'APPROVED']);
            if (dbToDate) q = q.lte('return_date', dbToDate);
            const { data, error } = await q;
            if (error) throw error;
            return data || [];
        });

        const sales = { data: salesRows };
        const purchases = { data: purchaseRows };
        const txns = { data: txnsRows };

        const returnsActivities = partnerReturns
            .filter(r => r.status === 'COMPLETED' || r.status === 'APPROVED')
            .map(r => {
                const itemsTotal = (r.items || []).reduce((sum: number, item: any) => 
                    sum + Math.round(Number(item.quantity || 0) * Number(item.price || 0)), 0);
                const netTotal = itemsTotal - Number(r.return_fee || 0) - Number(r.discount || 0);

                const isCustomerReturn = salesOrderIds.has(r.related_order_id);

                return {
                    id: r.id,
                    code: r.code,
                    date: r.return_date,
                    description: isCustomerReturn 
                        ? `Khách trả lại hàng: ${r.code}` 
                        : `Trả hàng cho nhà cung cấp: ${r.code}`,
                    increase: 0,
                    decrease: netTotal,
                    type: 'RETURN_VOUCHER',
                    notes: r.notes || ''
                };
            });

        // Combine and normalize data
        const activities = [
            ...(sales.data || []).map(s => ({
                id: s.id,
                code: s.code,
                date: s.order_date,
                description: `Hóa đơn bán hàng: ${s.code}`,
                increase: s.total_amount, // For customer, this increases receivable
                decrease: 0,
                type: 'SALES_ORDER',
                notes: s.notes
            })),
            ...(purchases.data || []).map(p => ({
                id: p.id,
                code: p.code,
                date: p.order_date,
                description: `Hóa đơn mua hàng: ${p.code}`,
                increase: p.total_amount, // For supplier, this increases payable
                decrease: 0,
                type: 'PURCHASE_ORDER',
                notes: p.notes
            })),
            ...(txns.data || [])
                .filter(t => !isVirtualDebtTransaction(t))
                .map(t => {
                    let increase = 0;
                    let decrease = 0;
                    if (partnerType === 'CUSTOMER') {
                        if (t.type === 'INCOME') {
                            decrease = t.amount;
                        } else {
                            increase = t.amount;
                        }
                    } else {
                        // SUPPLIER
                        if (t.type === 'EXPENSE') {
                            decrease = t.amount;
                        } else {
                            increase = t.amount;
                        }
                    }
                    return {
                        id: t.id,
                        code: t.code,
                        date: t.transaction_date,
                        description: t.description || (t.type === 'INCOME' ? 'Phiếu thu tiền' : 'Phiếu chi tiền'),
                        increase,
                        decrease,
                        type: t.type === 'INCOME' ? 'PAYMENT_RECEIVED' : 'PAYMENT_MADE',
                        notes: ''
                    };
                }),
            ...returnsActivities
        ];

        // Sort chronologically and split pre-period movements into Opening Balance when fromDate is active
        activities.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

        const { activities: periodWithOpening } = splitStatementOpeningBalance(activities, fromDate, toDate);
        return periodWithOpening;
    },

    async transferPartner(partnerId: string, toUserId: string, reason: string, currentUserId: string): Promise<void> {
        const cleanToUserId = toNullableBigIntId(toUserId);
        if (!cleanToUserId) {
            throw new Error("Nhân viên nhận bàn giao không hợp lệ.");
        }
        const cleanCreatorId = toNullableBigIntId(currentUserId);

        const { data: partnerData, error: fetchError } = await supabase
            .from('vgvina_partners')
            .select('assigned_user_id')
            .eq('id', partnerId)
            .single();
        if (fetchError) throw fetchError;
        const fromUserId = toNullableBigIntId(partnerData?.assigned_user_id);

        if (fromUserId !== null && fromUserId === cleanToUserId) {
            throw new Error("Không thể chuyển giao cho cùng một nhân viên Sale phụ trách hiện tại.");
        }

        const { error: updateError } = await supabase
            .from('vgvina_partners')
            .update({ assigned_user_id: cleanToUserId })
            .eq('id', partnerId);
        if (updateError) throw updateError;

        const delRes = await supabase.from('vgvina_partner_users').delete().eq('partner_id', partnerId);
        assertNoDbError(delRes, 'transferPartner.deleteUsers');
        const insRes = await supabase.from('vgvina_partner_users').insert([{ partner_id: partnerId, user_id: cleanToUserId }]);
        assertNoDbError(insRes, 'transferPartner.insertUsers');

        const { error: logError } = await supabase
            .from('vgvina_partner_transfers')
            .insert([{
                partner_id: partnerId,
                from_user_id: fromUserId,
                to_user_id: cleanToUserId,
                reason: reason,
                created_by: cleanCreatorId
            }]);
        if (logError) throw logError;
    },

    async getPartnerTransferHistory(partnerId: string): Promise<any[]> {
        const { data, error } = await supabase
            .from('vgvina_partner_transfers')
            .select(`
                id,
                partner_id,
                from_user_id,
                to_user_id,
                reason,
                created_at,
                from_user:from_user_id ( full_name ),
                to_user:to_user_id ( full_name ),
                creator:created_by ( full_name )
            `)
            .eq('partner_id', partnerId)
            .order('created_at', { ascending: false });

        if (error) {
            console.error('Error fetching partner transfer history:', error);
            throw error;
        }

        return (data || []).map((t: any) => ({
            id: String(t.id),
            partner_id: t.partner_id,
            from_user_id: t.from_user_id ? String(t.from_user_id) : undefined,
            from_user_name: t.from_user?.full_name || 'Không có',
            to_user_id: String(t.to_user_id),
            to_user_name: t.to_user?.full_name || 'Không rõ',
            reason: t.reason || '',
            created_by_name: t.creator?.full_name || 'Hệ thống',
            created_at: t.created_at
        }));
    },

    async updatePaymentDueDays(partnerId: string, dueDays: number) {
        const { data, error } = await supabase
            .from('vgvina_partners')
            .update({ payment_due_days: dueDays })
            .eq('id', partnerId)
            .select()
            .single();

        if (error) {
            console.error('Error updating payment due days:', error);
            throw error;
        }
        return data;
    }
};
