import { supabase } from '../supabaseClient';
import { Debt } from '../../types';
import { accountService } from './accountService';
import { computeFifoDebtReconciliation, OrderSnapshot, PaymentCredit } from '../utils/debtReconcileCore';

export const debtService = {
    async getDebts(facilityId?: string, employeeId?: number, options?: { unpaidOnly?: boolean }): Promise<Debt[]> {
        let query = supabase
            .from('vgvina_debt_transactions')
            .select(
                employeeId
                    ? `
                        *,
                        partner:partner_id ( name ),
                        facility:facility_id ( name ),
                        assignees:vgvina_debt_assignees!inner (
                            employee:employee_id ( id, full_name )
                        )
                    `
                    : `
                        *,
                        partner:partner_id ( name ),
                        facility:facility_id ( name ),
                        assignees:vgvina_debt_assignees (
                            employee:employee_id ( id, full_name )
                        )
                    `
            )
            .order('due_date', { ascending: true });

        if (facilityId) {
            query = query.eq('facility_id', facilityId);
        }

        if (employeeId) {
            query = query.eq('vgvina_debt_assignees.employee_id', employeeId);
        }

        if (options?.unpaidOnly) {
            query = query.neq('status', 'PAID');
        }

        const { data, error } = await query;

        if (error) {
            console.error("Error fetching debts:", error);
            throw error;
        }

        return data.map((d: any) => ({
            id: d.id,
            partner_id: d.partner_id,
            partner_name: d.partner?.name,
            amount: d.amount,
            due_date: d.due_date || d.created_at,
            status: d.status,
            assigned_user_ids: (d.assignees || []).map((a: any) => String(a.employee?.id)),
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
        const { data, error } = await supabase
            .from('vgvina_debt_transactions')
            .insert(debts.map(d => ({
                partner_id: d.partner_id || d.partner_name,
                amount: d.amount,
                due_date: d.due_date,
                status: d.status,
                type: d.type
            })))
            .select();

        if (error) throw error;
        return data;
    },

    async deleteDebt(id: string) {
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
        if (!partnerId) return;

        // 1. Fetch all debts of partner
        const { data: debts, error: debtsError } = await supabase
            .from('vgvina_debt_transactions')
            .select('*')
            .eq('partner_id', partnerId)
            .order('created_at', { ascending: true });

        if (debtsError) {
            console.error('[reconcilePartnerDebts] Error fetching debts:', debtsError);
            throw debtsError;
        }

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

        // 2. Fetch sales/purchase orders of this partner (using actual columns in DB)
        const [salesRes, purchasesRes, accountsRes] = await Promise.all([
            supabase
                .from('vgvina_sales_orders')
                .select('id, total_amount, amount_paid, status')
                .eq('customer_id', partnerId),
            supabase
                .from('vgvina_purchase_orders')
                .select('id, total_amount, amount_paid, status')
                .eq('supplier_id', partnerId),
            supabase
                .from('vgvina_accounts')
                .select('id, name')
        ]);

        if (salesRes.error) throw salesRes.error;
        if (purchasesRes.error) throw purchasesRes.error;
        if (accountsRes.error) throw accountsRes.error;

        const salesOrders = salesRes.data || [];
        const purchaseOrders = purchasesRes.data || [];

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

        const debtAccountIds = new Set(
            (accountsRes.data || [])
                .filter(a => a.name === 'TK KN' || a.name === 'TK Nợ NCC')
                .map(a => a.id)
        );

        // 3. Fetch real financial transactions for this partner
        const { data: txns, error: txnsError } = await supabase
            .from('vgvina_financial_transactions')
            .select('id, code, type, amount, account_id, related_order_id, related_order_type, transaction_date')
            .eq('partner_id', partnerId)
            .order('transaction_date', { ascending: true });

        if (txnsError) {
            console.error('[reconcilePartnerDebts] Error fetching payment transactions:', txnsError);
            throw txnsError;
        }

        const realTxns = (txns || []).filter(t => !t.account_id || !debtAccountIds.has(t.account_id));

        // Build initial paid amounts directly linked to orders (never rely on overwritten amount_paid)
        const linkedPaidByOrderId = new Map<string, number>();
        for (const t of realTxns) {
            if (t.related_order_id && (t.related_order_type === 'SALES' || t.related_order_type === 'PURCHASE')) {
                linkedPaidByOrderId.set(
                    t.related_order_id,
                    (linkedPaidByOrderId.get(t.related_order_id) || 0) + (Number(t.amount) || 0)
                );
            }
        }

        // Standalone payments (regardless of code prefix PT-/PC-/etc.)
        const credits: PaymentCredit[] = realTxns
            .filter(t => !t.related_order_id && (t.type === 'INCOME' || t.type === 'EXPENSE'))
            .map(t => ({
                amount: Number(t.amount) || 0,
                debtType: (t.type === 'INCOME' ? 'RECEIVABLE' : 'PAYABLE') as 'RECEIVABLE' | 'PAYABLE'
            }));

        // 4. Include approved/completed return vouchers with handling_method = 'Trừ công nợ'
        const allPartnerOrderIds = [...partnerSalesIds, ...partnerPurchaseIds];
        if (allPartnerOrderIds.length > 0) {
            const { data: returnVouchers, error: returnError } = await supabase
                .from('vgvina_return_vouchers')
                .select(`
                    id, related_order_id, status, handling_method, return_fee, discount,
                    items:vgvina_return_voucher_items(quantity, price)
                `)
                .in('related_order_id', allPartnerOrderIds)
                .in('status', ['COMPLETED', 'APPROVED'])
                .eq('handling_method', 'Trừ công nợ');

            if (returnError) {
                console.error('[reconcilePartnerDebts] Error fetching return vouchers:', returnError);
            } else {
                for (const rv of returnVouchers || []) {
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
        const { data: partners, error } = await supabase.from('vgvina_partners').select('id');
        if (error) {
            console.error('[reconcileAllPartnersDebts] Error fetching partners:', error);
            throw error;
        }
        if (!partners || partners.length === 0) return;

        for (const p of partners) {
            try {
                await this.reconcilePartnerDebts(p.id, operatorName, { skipAccountSync: true });
            } catch (e) {
                console.error(`[reconcileAllPartnersDebts] Failed for partner ${p.id}:`, e);
            }
        }

        // Sync TK KN & TK Nợ NCC once after all partners are reconciled
        try {
            await accountService.syncDebtAccountsBalance();
        } catch (syncErr) {
            console.error('[reconcileAllPartnersDebts] Failed to sync debt accounts balance:', syncErr);
        }
    }
};
