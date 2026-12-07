import { supabase } from '../supabaseClient';
import { FinancialTransaction, TransactionType } from '../../types';
import { debtService } from './debtService';
import { accountService } from './accountService';
import {
    fetchAllRows,
    fetchInChunks,
    toNullableUuid,
    toNullableBigIntId,
    toBigIntIdArray,
    extractAssigneeIds,
    assertNoDbError
} from '../utils/supabasePagination';
import { computeTransactionUpdateDeltas } from '../utils/transactionBalanceCore';
import { normalizeDbStartDate, normalizeDbEndDate } from '../utils/dateUtils';
import { matchesAssignedEmployee, isVirtualDebtTransaction } from '../utils/dataVisibilityCore';

export const transactionService = {
    async revertDebtTransactions(partnerId: string, type: 'INCOME' | 'EXPENSE', amount: number) {
        if (amount <= 0) return;
        const debtType = type === 'INCOME' ? 'RECEIVABLE' : 'PAYABLE';
        let remainingRevert = amount;

        // Fetch debts that might have been paid (PAID or PARTIALLY_PAID)
        const { data: debts, error: debtsError } = await supabase
            .from('vgvina_debt_transactions')
            .select('*')
            .eq('partner_id', partnerId)
            .eq('type', debtType)
            .in('status', ['PAID', 'PARTIALLY_PAID'])
            .order('created_at', { ascending: false }); // LIFO

        if (debtsError) {
            console.error("Error fetching debts for revert:", debtsError);
            return;
        }

        if (debts && debts.length > 0) {
            for (const debt of debts) {
                if (remainingRevert <= 0) break;

                let originalDebt = 999999999999;
                if (debt.related_order_id && debt.related_order_type) {
                    const orderTable = debt.related_order_type === 'SALES' ? 'vgvina_sales_orders' : 'vgvina_purchase_orders';
                    const { data: orderData } = await supabase
                        .from(orderTable)
                        .select('total_amount, amount_paid')
                        .eq('id', debt.related_order_id)
                        .single();
                    
                    if (orderData) {
                        originalDebt = Number(orderData.total_amount) - Number(orderData.amount_paid);
                    }
                }

                const currentAmount = Number(debt.amount) || 0;
                const maxRecoverable = originalDebt - currentAmount;

                if (maxRecoverable <= 0) continue;

                const toRecover = Math.min(remainingRevert, maxRecoverable);
                const newAmount = currentAmount + toRecover;
                
                // Determine new status
                const newStatus = newAmount >= originalDebt ? 'UNPAID' : 'PARTIALLY_PAID';

                const { error: updateError } = await supabase
                    .from('vgvina_debt_transactions')
                    .update({
                        amount: newAmount,
                        status: newStatus
                    })
                    .eq('id', debt.id);

                if (updateError) {
                    console.error(`Error reverting debt transaction ${debt.id}:`, updateError);
                }

                remainingRevert -= toRecover;
            }
        }
    },

    async settleDebtTransactions(partnerId: string, type: 'INCOME' | 'EXPENSE', amount: number) {
        if (amount <= 0) return;
        const debtType = type === 'INCOME' ? 'RECEIVABLE' : 'PAYABLE';
        let remainingPayment = amount;

        // Fetch outstanding debts
        const { data: debts, error: debtsError } = await supabase
            .from('vgvina_debt_transactions')
            .select('*')
            .eq('partner_id', partnerId)
            .eq('type', debtType)
            .in('status', ['UNPAID', 'PARTIALLY_PAID'])
            .order('created_at', { ascending: true }); // FIFO

        if (debtsError) {
            console.error("Error fetching debts for settlement:", debtsError);
            return;
        }

        if (debts && debts.length > 0) {
            for (const debt of debts) {
                if (remainingPayment <= 0) break;

                const debtAmount = Number(debt.amount) || 0;
                let updateData: any = {};

                if (remainingPayment >= debtAmount) {
                    updateData = {
                        amount: 0,
                        status: 'PAID'
                    };
                    remainingPayment -= debtAmount;
                } else {
                    updateData = {
                        amount: debtAmount - remainingPayment,
                        status: 'PARTIALLY_PAID'
                    };
                    remainingPayment = 0;
                }

                const { error: updateError } = await supabase
                    .from('vgvina_debt_transactions')
                    .update(updateData)
                    .eq('id', debt.id);

                if (updateError) {
                    console.error(`Error updating debt ${debt.id}:`, updateError);
                }
            }
        }
    },

    async getTransactions(
        type?: TransactionType | string, 
        accountId?: string, 
        facilityId?: string, 
        employeeId?: number, 
        partnerId?: string,
        startDate?: string,
        endDate?: string,
        partnerType?: 'CUSTOMER' | 'SUPPLIER',
        options?: { includeNullFacility?: boolean }
    ): Promise<FinancialTransaction[]> {
        const dbStart = normalizeDbStartDate(startDate);
        const dbEnd = normalizeDbEndDate(endDate);

        const data = await fetchAllRows<any>((from, to) => {
            let query = supabase.from('vgvina_financial_transactions')
                .select(`
                    *,
                    partner:partner_id ( id, name, type ),
                    facility:facility_id ( name ),
                    category:category_id ( name ),
                    account:account_id ( name ),
                    assignees:vgvina_transaction_assignees (
                        employee_id,
                        employee:employee_id ( id, full_name )
                    )
                `)
                .order('transaction_date', { ascending: false })
                .order('id', { ascending: false })
                .range(from, to);

            if (type && type !== 'All') {
                query = query.eq('type', type);
            }

            if (accountId) {
                query = query.eq('account_id', accountId);
            }

            if (facilityId) {
                if (options?.includeNullFacility) {
                    query = query.or(`facility_id.eq.${facilityId},facility_id.is.null`);
                } else {
                    query = query.eq('facility_id', facilityId);
                }
            }

            if (partnerId) {
                query = query.eq('partner_id', partnerId);
            }

            if (dbStart) {
                query = query.gte('transaction_date', dbStart);
            }

            if (dbEnd) {
                query = query.lte('transaction_date', dbEnd);
            }

            return query;
        });

        let filteredData = data || [];
        if (employeeId) {
            filteredData = filteredData.filter((item: any) => matchesAssignedEmployee(item, employeeId));
        }
        if (partnerType) {
            filteredData = filteredData.filter((item: any) => item.partner && item.partner.type === partnerType);
        }

        return filteredData.map((item: any) => {
            const assignees = item.assignees || [];
            const employee_names = assignees.map((a: any) => a.employee?.full_name).filter(Boolean);
            const employee_ids = extractAssigneeIds(assignees, item.employee_id);

            return {
                id: item.id,
                code: item.code,
                type: item.type as TransactionType,
                transaction_date: item.transaction_date,
                amount: item.amount,
                category: item.category?.name || '',
                categoryId: item.category_id,
                description: item.description,
                partner_name: item.partner?.name,
                partnerId: item.partner_id,
                employee_ids: employee_ids,
                employee_names: employee_names,
                accountId: item.account_id,
                account_name: item.account?.name || 'N/A',
                facility_id: item.facility_id || undefined,
                facility_name: item.facility?.name || '',
            };
        });
    },

    async getTransactionById(id: string): Promise<FinancialTransaction | null> {
        const query = supabase.from('vgvina_financial_transactions')
            .select(`
                *,
                partner:partner_id ( name ),
                facility:facility_id ( name ),
                category:category_id ( name ),
                account:account_id ( name ),
                assignees:vgvina_transaction_assignees (
                    employee_id,
                    employee:employee_id ( id, full_name )
                )
            `)
            .eq('id', id)
            .single();

        const { data, error } = await query;
        if (error || !data) return null;

        const assignees = data.assignees || [];
        const employee_names = assignees.map((a: any) => a.employee?.full_name).filter(Boolean);
        const employee_ids = extractAssigneeIds(assignees, data.employee_id);

        return {
            id: data.id,
            code: data.code,
            type: data.type as TransactionType,
            transaction_date: data.transaction_date,
            amount: data.amount,
            category: data.category?.name || '',
            categoryId: data.category_id,
            description: data.description,
            partner_name: data.partner?.name,
            partnerId: data.partner_id,
            employee_ids: employee_ids,
            employee_names: employee_names,
            accountId: data.account_id,
            account_name: data.account?.name || 'N/A',
            facility_id: data.facility_id || undefined,
            facility_name: data.facility?.name || '',
        };
    },

    async createFinancialTransaction(
        payload: {
            code?: string;
            type: TransactionType;
            amount: number;
            categoryId: string;
            description: string;
            partnerId?: string;
            accountId: string;
            assignedUserIds: string[];
            transactionDate: string;
            facilityId: string;
            operatorName?: string;
        },
        options?: { skipReconcile?: boolean }
    ) {
        const validEmpIds = toBigIntIdArray(payload.assignedUserIds);
        const cleanPartnerId = toNullableUuid(payload.partnerId);
        const cleanFacilityId = toNullableUuid(payload.facilityId);
        const cleanAccountId = toNullableUuid(payload.accountId);
        const cleanCategoryId = toNullableUuid(payload.categoryId);
        const prefix = payload.type === TransactionType.INCOME ? 'PT' : 'PC';
        const suffix = `${Date.now()}-${Math.floor(100 + Math.random() * 900)}`;
        const code = (payload.code || '').trim() || `${prefix}-${suffix}`;

        const { data: transaction, error: transactionError } = await supabase
            .from('vgvina_financial_transactions')
            .insert({
                code,
                type: payload.type,
                transaction_date: payload.transactionDate,
                amount: payload.amount,
                category_id: cleanCategoryId,
                description: payload.description,
                partner_id: cleanPartnerId,
                facility_id: cleanFacilityId,
                account_id: cleanAccountId,
                employee_id: validEmpIds.length > 0 ? validEmpIds[0] : null
            })
            .select()
            .single();

        if (transactionError) throw transactionError;

        if (validEmpIds.length > 0) {
            const assignees = validEmpIds.map(empId => ({
                transaction_id: transaction.id,
                employee_id: empId
            }));
            const assRes = await supabase.from('vgvina_transaction_assignees').insert(assignees);
            assertNoDbError(assRes, 'createFinancialTransaction.assignees');
        }

        const amt = Number(payload.amount) || 0;
        if (cleanAccountId && amt !== 0) {
            const delta = payload.type === TransactionType.INCOME ? amt : -amt;
            await accountService.adjustAccountBalance(cleanAccountId, delta);
        }

        if (cleanPartnerId && !options?.skipReconcile) {
            await debtService.reconcilePartnerDebts(cleanPartnerId, payload.operatorName || 'Hệ thống');
        }

        return transaction;
    },

    async deleteTransaction(id: string) {
        const { data: transaction, error: fetchError } = await supabase
            .from('vgvina_financial_transactions')
            .select('amount, type, account_id, partner_id, facility_id, employee_id, related_order_id, related_order_type')
            .eq('id', id)
            .single();

        if (fetchError) {
            console.error("Error fetching transaction before deletion:", fetchError);
            throw fetchError;
        }

        const delAssRes = await supabase.from('vgvina_transaction_assignees').delete().eq('transaction_id', id);
        assertNoDbError(delAssRes, 'deleteTransaction.assignees');
        const { error } = await supabase
            .from('vgvina_financial_transactions')
            .delete()
            .eq('id', id);
        if (error) throw error;

        if (transaction && transaction.account_id) {
            const transactionAmount = Number(transaction.amount) || 0;
            const reverseDelta = transaction.type === TransactionType.INCOME
                ? -transactionAmount
                : transactionAmount;
            await accountService.adjustAccountBalance(transaction.account_id, reverseDelta);
        }

        // If this deleted payment was linked to a 100%-upfront order that had no debt record yet, create the debt row so reconcile can track it
        if (
            transaction?.partner_id &&
            transaction?.related_order_id &&
            (transaction.related_order_type === 'SALES' || transaction.related_order_type === 'PURCHASE')
        ) {
            const { data: existingDebt } = await supabase
                .from('vgvina_debt_transactions')
                .select('id')
                .eq('related_order_id', transaction.related_order_id)
                .eq('related_order_type', transaction.related_order_type)
                .limit(1);

            if (!existingDebt || existingDebt.length === 0) {
                const isSales = transaction.related_order_type === 'SALES';
                const orderTable = isSales ? 'vgvina_sales_orders' : 'vgvina_purchase_orders';
                const { data: ord } = await supabase
                    .from(orderTable)
                    .select('id, code, total_amount, status, facility_id, assigned_user_id')
                    .eq('id', transaction.related_order_id)
                    .maybeSingle();

                if (ord && (ord.status === 'COMPLETED' || ord.status === 'DELIVERED') && Number(ord.total_amount) > 0) {
                    const { data: createdDebt } = await supabase
                        .from('vgvina_debt_transactions')
                        .insert({
                            partner_id: transaction.partner_id,
                            amount: Number(ord.total_amount) || 0,
                            type: isSales ? 'RECEIVABLE' : 'PAYABLE',
                            due_date: null,
                            status: 'UNPAID',
                            facility_id: ord.facility_id || transaction.facility_id || null,
                            assigned_user_id: toNullableBigIntId(ord.assigned_user_id ?? transaction.employee_id),
                            notes: `Công nợ khôi phục từ đơn ${ord.code}`,
                            related_order_id: ord.id,
                            related_order_type: transaction.related_order_type
                        })
                        .select('id')
                        .maybeSingle();

                    const empId = toNullableBigIntId(ord.assigned_user_id ?? transaction.employee_id);
                    if (createdDebt?.id && empId) {
                        await supabase.from('vgvina_debt_assignees').insert({
                            debt_id: createdDebt.id,
                            employee_id: empId
                        });
                    }
                }
            }
        }

        if (transaction && transaction.partner_id) {
            await debtService.reconcilePartnerDebts(transaction.partner_id, 'Hệ thống');
        }
    },

    async updateTransaction(id: string, updates: Partial<FinancialTransaction>) {
        const { data: oldTxn, error: fetchError } = await supabase
            .from('vgvina_financial_transactions')
            .select('amount, type, account_id, partner_id, facility_id, employee_id, code')
            .eq('id', id)
            .single();

        if (fetchError) {
            console.error("Error fetching transaction before update:", fetchError);
            throw fetchError;
        }

        const validEmpIds = Array.isArray(updates.employee_ids) ? toBigIntIdArray(updates.employee_ids) : undefined;
        const updatePayload: Record<string, any> = {
            amount: updates.amount,
            description: updates.description,
            transaction_date: updates.transaction_date,
            category_id: updates.categoryId !== undefined ? toNullableUuid(updates.categoryId) : undefined,
            account_id: updates.accountId !== undefined ? toNullableUuid(updates.accountId) : undefined,
            partner_id: updates.partnerId !== undefined ? toNullableUuid(updates.partnerId) : undefined
        };
        if (updates.type !== undefined) {
            updatePayload.type = updates.type;
        }
        if (validEmpIds !== undefined) {
            updatePayload.employee_id = validEmpIds.length > 0 ? validEmpIds[0] : null;
        }

        const { data: updatedTxn, error } = await supabase
            .from('vgvina_financial_transactions')
            .update(updatePayload)
            .eq('id', id)
            .select('amount, type, account_id, partner_id, facility_id, employee_id, code, transaction_date')
            .single();

        if (error) throw error;

        if (validEmpIds !== undefined) {
            const delAssRes = await supabase.from('vgvina_transaction_assignees').delete().eq('transaction_id', id);
            assertNoDbError(delAssRes, 'updateTransaction.deleteAssignees');
            if (validEmpIds.length > 0) {
                const assigneeRows = validEmpIds.map(empId => ({
                    transaction_id: id,
                    employee_id: empId
                }));
                const insAssRes = await supabase.from('vgvina_transaction_assignees').insert(assigneeRows);
                assertNoDbError(insAssRes, 'updateTransaction.insertAssignees');
            }
        }

        if (oldTxn && updatedTxn) {
            const deltas = computeTransactionUpdateDeltas(oldTxn, updatedTxn);
            for (const { accountId, delta } of deltas) {
                await accountService.adjustAccountBalance(accountId, delta);
            }

            const amountOrTypeChanged =
                Number(oldTxn.amount) !== Number(updatedTxn.amount) ||
                oldTxn.type !== updatedTxn.type;

            if (oldTxn.partner_id !== updatedTxn.partner_id) {
                if (oldTxn.partner_id) {
                    await debtService.reconcilePartnerDebts(oldTxn.partner_id, 'Hệ thống');
                }
                if (updatedTxn.partner_id) {
                    await debtService.reconcilePartnerDebts(updatedTxn.partner_id, 'Hệ thống');
                }
            } else if (oldTxn.partner_id && amountOrTypeChanged) {
                await debtService.reconcilePartnerDebts(oldTxn.partner_id, 'Hệ thống');
            }
        }
    },

    async getCategories(type: TransactionType | string) {
        const { data, error } = await supabase
            .from('vgvina_transaction_categories')
            .select('id, name')
            .eq('type', type);

        if (error) throw error;
        return data || [];
    },

    async getFacilities() {
        const { data, error } = await supabase.from('vgvina_facilities').select('id, name');
        if (error) throw error;
        return data || [];
    },

    async getTransactionStats(filters: {
        partnerId?: string;
        facilityId?: string;
        fromDate?: string;
        toDate?: string;
    }) {
        const dbFrom = normalizeDbStartDate(filters.fromDate);
        const dbTo = normalizeDbEndDate(filters.toDate);

        const data = await fetchAllRows<any>((from, to) => {
            let query = supabase
                .from('vgvina_financial_transactions')
                .select('code, amount, type, partner_id, account:account_id(name)')
                .order('id', { ascending: true })
                .range(from, to);

            if (filters.partnerId) query = query.eq('partner_id', filters.partnerId);
            if (filters.facilityId && filters.facilityId !== 'all') query = query.eq('facility_id', filters.facilityId);
            if (dbFrom) query = query.gte('transaction_date', dbFrom);
            if (dbTo) query = query.lte('transaction_date', dbTo);
            return query;
        });

        const realTxns = data.filter((t: any) => !isVirtualDebtTransaction(t));

        const income = realTxns
            .filter(t => t.type === TransactionType.INCOME)
            .reduce((sum, t) => sum + Number(t.amount), 0);

        const expense = realTxns
            .filter(t => t.type === TransactionType.EXPENSE)
            .reduce((sum, t) => sum + Number(t.amount), 0);

        return { income, expense };
    },

    async getAccountLedgerTransactions(accountName: 'TK KN' | 'TK Nợ NCC'): Promise<FinancialTransaction[]> {
        const isKn = accountName === 'TK KN';

        // 1. Fetch REAL financial transactions for CUSTOMER or SUPPLIER (exclude virtual PT(N)- / PC(N)- / TK KN / TK Nợ NCC to prevent double-counting!)
        const targetPartnerType = isKn ? 'CUSTOMER' : 'SUPPLIER';
        const rawFinTxns = await this.getTransactions('All', undefined, undefined, undefined, undefined, undefined, undefined, targetPartnerType);
        const finTxns = rawFinTxns.filter(t => !isVirtualDebtTransaction(t));

        // 2. Fetch completed/delivered orders (Sales Orders for TK KN, Purchase Orders for TK Nợ NCC)
        let orderActivities: FinancialTransaction[] = [];

        if (isKn) {
            const salesData = await fetchAllRows<any>((from, to) =>
                supabase
                    .from('vgvina_sales_orders')
                    .select(`
                        id, code, total_amount, order_date, notes, customer_id,
                        customer:customer_id ( name ),
                        facility:facility_id ( name )
                    `)
                    .in('status', ['COMPLETED', 'DELIVERED'])
                    .order('order_date', { ascending: false })
                    .range(from, to)
            );

            salesData.forEach((s: any) => {
                const amt = Number(s.total_amount) || 0;
                if (amt <= 0) return;
                orderActivities.push({
                    id: `sales_${s.id}`,
                    code: s.code,
                    type: TransactionType.EXPENSE, // For TK KN: EXPENSE represents increase in customer debt (+)
                    transaction_date: s.order_date,
                    amount: amt,
                    category: 'Bán hàng',
                    categoryId: '',
                    description: `Hóa đơn bán hàng: ${s.code}`,
                    facility_name: s.facility?.name || '',
                    partner_name: s.customer?.name || 'Khách hàng',
                    partnerId: s.customer_id,
                    account_name: 'TK KN',
                    accountId: '',
                    employee_ids: [],
                    employee_names: []
                });
            });
        } else {
            const purchaseData = await fetchAllRows<any>((from, to) =>
                supabase
                    .from('vgvina_purchase_orders')
                    .select(`
                        id, code, total_amount, order_date, notes, supplier_id,
                        supplier:supplier_id ( name ),
                        facility:facility_id ( name )
                    `)
                    .in('status', ['COMPLETED', 'DELIVERED'])
                    .order('order_date', { ascending: false })
                    .range(from, to)
            );

            purchaseData.forEach((p: any) => {
                const amt = Number(p.total_amount) || 0;
                if (amt <= 0) return;
                orderActivities.push({
                    id: `purchase_${p.id}`,
                    code: p.code,
                    type: TransactionType.INCOME, // For TK Nợ NCC: INCOME represents increase in supplier debt liability (-)
                    transaction_date: p.order_date,
                    amount: amt,
                    category: 'Mua hàng',
                    categoryId: '',
                    description: `Hóa đơn mua hàng: ${p.code}`,
                    facility_name: p.facility?.name || '',
                    partner_name: p.supplier?.name || 'Nhà cung cấp',
                    partnerId: p.supplier_id,
                    account_name: 'TK Nợ NCC',
                    accountId: '',
                    employee_ids: [],
                    employee_names: []
                });
            });
        }

        // 3. Fetch Return Vouchers via pagination & chunked order lookup
        let returnActivities: FinancialTransaction[] = [];
        const returnData = await fetchAllRows<any>((from, to) =>
            supabase
                .from('vgvina_return_vouchers')
                .select(`
                    id, code, return_date, created_at, return_fee, discount, status, related_order_id,
                    items:vgvina_return_voucher_items ( quantity, price )
                `)
                .in('status', ['COMPLETED', 'APPROVED'])
                .order('id', { ascending: true })
                .range(from, to)
        );

        if (returnData && returnData.length > 0) {
            const orderIds = Array.from(new Set(returnData.map((r: any) => r.related_order_id).filter(Boolean))) as string[];
            const salesMap = new Map<string, any>();
            const purchaseMap = new Map<string, any>();

            if (orderIds.length > 0) {
                const [sales, purchases] = await Promise.all([
                    fetchInChunks<any>(orderIds, async (chunk) => {
                        const { data, error } = await supabase
                            .from('vgvina_sales_orders')
                            .select('id, code, customer_id, customer:customer_id(name)')
                            .in('id', chunk);
                        if (error) throw error;
                        return data || [];
                    }),
                    fetchInChunks<any>(orderIds, async (chunk) => {
                        const { data, error } = await supabase
                            .from('vgvina_purchase_orders')
                            .select('id, code, supplier_id, supplier:supplier_id(name)')
                            .in('id', chunk);
                        if (error) throw error;
                        return data || [];
                    })
                ]);
                sales.forEach(s => salesMap.set(s.id, s));
                purchases.forEach(p => purchaseMap.set(p.id, p));
            }

            (returnData || []).forEach((r: any) => {
                if (r.status !== 'COMPLETED' && r.status !== 'APPROVED') return;
                const itemsTotal = (r.items || []).reduce((sum: number, item: any) =>
                    sum + Math.round(Number(item.quantity || 0) * Number(item.price || 0)), 0);
                const netTotal = itemsTotal - Number(r.return_fee || 0) - Number(r.discount || 0);
                if (netTotal <= 0) return;

                const salesMatch = salesMap.get(r.related_order_id);
                const purchaseMatch = purchaseMap.get(r.related_order_id);
                const effectiveReturnDate = r.return_date || r.created_at;

                if (isKn && salesMatch) {
                    returnActivities.push({
                        id: `return_${r.id}`,
                        code: r.code,
                        type: TransactionType.INCOME,
                        transaction_date: effectiveReturnDate,
                        amount: netTotal,
                        category: 'Trả hàng',
                        categoryId: '',
                        description: `Khách trả hàng: ${r.code}`,
                        facility_name: '',
                        partner_name: salesMatch.customer?.name || 'Khách hàng',
                        partnerId: salesMatch.customer_id,
                        account_name: 'TK KN',
                        accountId: '',
                        employee_ids: [],
                        employee_names: []
                    });
                } else if (!isKn && purchaseMatch) {
                    returnActivities.push({
                        id: `return_${r.id}`,
                        code: r.code,
                        type: TransactionType.EXPENSE,
                        transaction_date: effectiveReturnDate,
                        amount: netTotal,
                        category: 'Trả hàng',
                        categoryId: '',
                        description: `Trả hàng nhà cung cấp: ${r.code}`,
                        facility_name: '',
                        partner_name: purchaseMatch.supplier?.name || 'Nhà cung cấp',
                        partnerId: purchaseMatch.supplier_id,
                        account_name: 'TK Nợ NCC',
                        accountId: '',
                        employee_ids: [],
                        employee_names: []
                    });
                }
            });
        }

        // Combine and sort by date descending
        const allLedger = [...finTxns, ...orderActivities, ...returnActivities];
        allLedger.sort((a, b) => new Date(b.transaction_date).getTime() - new Date(a.transaction_date).getTime());
        return allLedger;
    }
};
