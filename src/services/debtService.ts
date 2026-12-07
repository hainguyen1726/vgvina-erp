import { supabase } from '../supabaseClient';
import { Debt } from '../../types';
import { accountService } from './accountService';
import { computeFifoDebtReconciliation, OrderSnapshot, PaymentCredit } from '../utils/debtReconcileCore';
import { matchesAssignedEmployee, isVirtualDebtTransaction } from '../utils/dataVisibilityCore';
import {
    fetchAllRows,
    fetchInChunks,
    toNullableUuid,
    toNullableBigIntId,
    extractAssigneeIds
} from '../utils/supabasePagination';

export const debtService = {
    async getDebts(facilityId?: string, employeeId?: number, options?: { unpaidOnly?: boolean }): Promise<Debt[]> {
        const data = await fetchAllRows<any>((from, to) => {
            let query = supabase
                .from('vgvina_debt_transactions')
                .select(`
                    *,
                    partner:partner_id ( name ),
                    facility:facility_id ( name ),
                    assignees:vgvina_debt_assignees (
                        employee_id,
                        employee:employee_id ( id, full_name )
                    )
                `)
                .order('due_date', { ascending: true })
                .order('id', { ascending: true })
                .range(from, to);

            if (facilityId) {
                query = query.eq('facility_id', facilityId);
            }

            if (options?.unpaidOnly) {
                query = query.neq('status', 'PAID');
            }

            return query;
        });

        const filtered = employeeId
            ? (data || []).filter((d: any) => matchesAssignedEmployee(d, employeeId))
            : (data || []);

        return filtered.map((d: any) => ({
            id: d.id,
            partner_id: d.partner_id,
            partner_name: d.partner?.name,
            amount: d.amount,
            due_date: d.due_date || d.created_at,
            created_at: d.created_at,
            status: d.status,
            assigned_user_ids: extractAssigneeIds(d.assignees, d.assigned_user_id),
            assigned_user_names: (d.assignees || []).map((a: any) => a.employee?.full_name).filter(Boolean),
            type: d.type,
            facility_name: d.facility?.name || d.facility_id
        }));
    },

    async updateDebt(debt: Partial<Debt>) {
        if (!debt.id) return;
        const { error } = await supabase
            .from('vgvina_debt_transactions')
            .update({
                status: debt.status,
                amount: debt.amount,
                due_date: debt.due_date
            })
            .eq('id', debt.id);

        if (error) throw error;
    },

    async createDebts(debts: Partial<Debt>[]) {
        const rows = debts.map((d) => {
            const partnerUuid = toNullableUuid(d.partner_id);
            if (!partnerUuid) {
                throw new Error(`Thiếu mã đối tác hợp lệ cho khoản công nợ "${d.partner_name || ''}".`);
            }
            return {
                partner_id: partnerUuid,
                amount: Number(d.amount) || 0,
                due_date: d.due_date || null,
                status: d.status || 'UNPAID',
                type: d.type,
                facility_id: toNullableUuid((d as any).facility_id),
                assigned_user_id: toNullableBigIntId(d.assigned_user_ids?.[0] ?? (d as any).assigned_user_id)
            };
        });

        const { data, error } = await supabase
            .from('vgvina_debt_transactions')
            .insert(rows)
            .select();

        if (error) throw error;
        return data;
    },

    async deleteDebt(id: string) {
        await supabase.from('vgvina_debt_assignees').delete().eq('debt_id', id);
        const { error } = await supabase
            .from('vgvina_debt_transactions')
            .delete()
            .eq('id', id);

        if (error) throw error;
    },

    async reconcilePartnerDebts(
        partnerId: string,
        operatorName: string,
        options?: { skipAccountSync?: boolean }
    ): Promise<void> {
        const cleanPartnerId = toNullableUuid(partnerId);
        if (!cleanPartnerId) return;

        // 1. Fetch all debts of partner via pagination
        const debts = await fetchAllRows<any>((from, to) =>
            supabase
                .from('vgvina_debt_transactions')
                .select('*')
                .eq('partner_id', cleanPartnerId)
                .order('created_at', { ascending: true })
                .order('id', { ascending: true })
                .range(from, to)
        );

        if (!debts || debts.length === 0) {
            if (!options?.skipAccountSync) {
                try {
                    await accountService.syncDebtAccountsBalance();
                } catch (syncErr) {
                    console.error('[reconcilePartnerDebts] Failed to sync debt accounts balance:', syncErr);
                }
            }
            return;
        }

        // 2. Fetch partner type + paginated sales/purchase orders + transactions
        const [partnerRes, salesOrders, purchaseOrders, txns] = await Promise.all([
            supabase.from('vgvina_partners').select('type').eq('id', cleanPartnerId).maybeSingle(),
            fetchAllRows<any>((from, to) =>
                supabase
                    .from('vgvina_sales_orders')
                    .select('id, total_amount, amount_paid, status')
                    .eq('customer_id', cleanPartnerId)
                    .order('id', { ascending: true })
                    .range(from, to)
            ),
            fetchAllRows<any>((from, to) =>
                supabase
                    .from('vgvina_purchase_orders')
                    .select('id, total_amount, amount_paid, status')
                    .eq('supplier_id', cleanPartnerId)
                    .order('id', { ascending: true })
                    .range(from, to)
            ),
            fetchAllRows<any>((from, to) =>
                supabase
                    .from('vgvina_financial_transactions')
                    .select('id, code, type, amount, account_id, account:account_id(name), related_order_id, related_order_type, transaction_date')
                    .eq('partner_id', cleanPartnerId)
                    .order('transaction_date', { ascending: true })
                    .order('id', { ascending: true })
                    .range(from, to)
            )
        ]);

        if (partnerRes.error) throw partnerRes.error;
        const partnerType = partnerRes.data?.type;

        const ordersById = new Map<string, OrderSnapshot>();
        const partnerSalesIds = new Set<string>();
        const partnerPurchaseIds = new Set<string>();

        for (const o of salesOrders) {
            ordersById.set(o.id, o);
            partnerSalesIds.add(o.id);
        }
        for (const o of purchaseOrders) {
            ordersById.set(o.id, o);
            partnerPurchaseIds.add(o.id);
        }

        const realTxns = (txns || []).filter((t: any) => !isVirtualDebtTransaction(t));

        // Build initial paid amounts directly linked to orders
        const linkedPaidByOrderId = new Map<string, number>();
        for (const t of realTxns) {
            if (t.related_order_id && (t.related_order_type === 'SALES' || t.related_order_type === 'PURCHASE')) {
                linkedPaidByOrderId.set(
                    t.related_order_id,
                    (linkedPaidByOrderId.get(t.related_order_id) || 0) + (Number(t.amount) || 0)
                );
            }
        }

        // Standalone payments (exclude RETURN cash refund transactions which do not settle unpaid order debt)
        const standaloneTxns = realTxns.filter(
            (t: any) => !t.related_order_id && t.related_order_type !== 'RETURN' && (t.type === 'INCOME' || t.type === 'EXPENSE')
        );

        const credits: PaymentCredit[] = [];
        if (partnerType === 'CUSTOMER') {
            let netCustomerCredit = 0;
            for (const t of standaloneTxns) {
                const amt = Number(t.amount) || 0;
                netCustomerCredit += t.type === 'INCOME' ? amt : -amt;
            }
            if (netCustomerCredit > 0) {
                credits.push({ amount: netCustomerCredit, debtType: 'RECEIVABLE' });
            }
        } else if (partnerType === 'SUPPLIER') {
            let netSupplierCredit = 0;
            for (const t of standaloneTxns) {
                const amt = Number(t.amount) || 0;
                netSupplierCredit += t.type === 'EXPENSE' ? amt : -amt;
            }
            if (netSupplierCredit > 0) {
                credits.push({ amount: netSupplierCredit, debtType: 'PAYABLE' });
            }
        } else {
            for (const t of standaloneTxns) {
                credits.push({
                    amount: Number(t.amount) || 0,
                    debtType: (t.type === 'INCOME' ? 'RECEIVABLE' : 'PAYABLE') as 'RECEIVABLE' | 'PAYABLE'
                });
            }
        }

        // 4. Include approved/completed return vouchers with handling_method = 'Trừ công nợ' (chunked .in)
        const allPartnerOrderIds = [...partnerSalesIds, ...partnerPurchaseIds];
        if (allPartnerOrderIds.length > 0) {
            const returnVouchers = await fetchInChunks<any>(allPartnerOrderIds, async (chunk) => {
                const { data, error } = await supabase
                    .from('vgvina_return_vouchers')
                    .select(`
                        id, related_order_id, status, handling_method, return_fee, discount,
                        items:vgvina_return_voucher_items(quantity, price)
                    `)
                    .in('related_order_id', chunk)
                    .in('status', ['COMPLETED', 'APPROVED'])
                    .eq('handling_method', 'Trừ công nợ');
                if (error) throw error;
                return data || [];
            });

            for (const rv of returnVouchers) {
                const itemsTotal = (rv.items || []).reduce(
                    (sum: number, it: any) => sum + Math.round((Number(it.quantity) || 0) * (Number(it.price) || 0)),
                    0
                );
                const netTotal = itemsTotal - (Number(rv.return_fee) || 0) - (Number(rv.discount) || 0);
                if (netTotal <= 0) continue;

                credits.push({
                    amount: netTotal,
                    debtType: partnerSalesIds.has(rv.related_order_id) ? 'RECEIVABLE' : 'PAYABLE'
                });
            }
        }

        // 5. Compute pure FIFO reconciliation without mutating orders.amount_paid
        const results = computeFifoDebtReconciliation({
            debts,
            ordersById,
            linkedPaidByOrderId,
            credits
        });

        // 6. Persist only changed debt records
        const currentDateStr = new Date().toLocaleDateString('vi-VN');
        for (const res of results) {
            if (!res.changed) continue;
            const originalDbRecord = debts.find(d => d.id === res.id);
            if (!originalDbRecord) continue;

            let baseNotes = originalDbRecord.notes || '';
            const syncNoteIdx = baseNotes.indexOf(' [Đồng bộ');
            if (syncNoteIdx !== -1) {
                baseNotes = baseNotes.substring(0, syncNoteIdx);
            }
            const newNotes = baseNotes + ` [Đồng bộ ${currentDateStr} bởi ${operatorName}]`;

            const { error: updateError } = await supabase
                .from('vgvina_debt_transactions')
                .update({
                    amount: res.currentAmount,
                    status: res.currentStatus,
                    notes: newNotes
                })
                .eq('id', res.id);

            if (updateError) {
                console.error(`[reconcilePartnerDebts] Error updating debt ID ${res.id}:`, updateError);
            }
        }

        // 7. Synchronize TK KN & TK Nợ NCC balances (unless batched)
        if (!options?.skipAccountSync) {
            try {
                await accountService.syncDebtAccountsBalance();
            } catch (syncErr) {
                console.error('[reconcilePartnerDebts] Failed to sync debt accounts balance:', syncErr);
            }
        }
    },

    async reconcileAllPartnersDebts(operatorName: string): Promise<void> {
        const partners = await fetchAllRows<any>((from, to) =>
            supabase
                .from('vgvina_partners')
                .select('id')
                .order('id', { ascending: true })
                .range(from, to)
        );
        if (!partners || partners.length === 0) return;

        for (const p of partners) {
            try {
                await this.reconcilePartnerDebts(p.id, operatorName, { skipAccountSync: true });
            } catch (e) {
                console.error(`[reconcileAllPartnersDebts] Failed for partner ${p.id}:`, e);
            }
        }

        try {
            await accountService.syncDebtAccountsBalance();
        } catch (syncErr) {
            console.error('[reconcileAllPartnersDebts] Failed to sync debt accounts balance:', syncErr);
        }
    }
};
