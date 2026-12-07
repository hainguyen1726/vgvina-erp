import { supabase } from '../supabaseClient';
import { partnerService } from './partnerService';
import { AdminAccount } from '../../types';
import { fetchAllRows } from '../utils/supabasePagination';

export const accountService = {
    async adjustAccountBalance(accountId: string, delta: number): Promise<void> {
        if (!accountId || !delta) return;

        const { error: rpcError } = await supabase.rpc('adjust_account_balance', {
            p_account_id: accountId,
            p_delta: delta
        });

        if (!rpcError) return;

        const isMissingRpc =
            rpcError.code === 'PGRST202' ||
            rpcError.code === '42883' ||
            rpcError.message?.includes('Could not find the function') ||
            rpcError.message?.includes('does not exist');

        if (!isMissingRpc) {
            throw rpcError;
        }

        // Safe fallback before DB migration is applied
        const { data: account, error: fetchError } = await supabase
            .from('vgvina_accounts')
            .select('balance')
            .eq('id', accountId)
            .single();

        if (fetchError || !account) return;

        const currentBalance = Number(account.balance) || 0;
        const { error: updateError } = await supabase
            .from('vgvina_accounts')
            .update({ balance: currentBalance + delta })
            .eq('id', accountId);

        if (updateError) throw updateError;
    },

    async getAccounts(options?: { includeFlowTotals?: boolean }): Promise<AdminAccount[]> {
        const { data: accountsData, error } = await supabase
            .from('vgvina_accounts')
            .select('*');

        if (error) {
            console.error('Error fetching accounts:', error);
            throw error;
        }

        if (!options?.includeFlowTotals) {
            return (accountsData || []).map((item: any) => {
                const bal = Number(item.balance || 0);
                return {
                    id: item.id,
                    name: item.name,
                    balance: bal,
                    initial_balance: item.initial_balance !== undefined && item.initial_balance !== null
                        ? Number(item.initial_balance)
                        : bal,
                    type: item.type === 'CASH' ? 'Tiền mặt' : (item.type === 'CREDIT' ? 'Thẻ tín dụng' : 'Ngân hàng'),
                    notes: item.details,
                    bank_name: item.bank_name,
                    account_number: item.account_number,
                    account_holder: item.account_holder
                };
            });
        }

        // Fetch all transaction totals via pagination only when explicit flow totals are needed
        const txns = await fetchAllRows<any>((from, to) =>
            supabase
                .from('vgvina_financial_transactions')
                .select('account_id, amount, type')
                .order('id', { ascending: true })
                .range(from, to)
        );

        const totalsByAccount: Record<string, { totalIn: number; totalOut: number }> = {};
        (txns || []).forEach((t: any) => {
            if (!t.account_id) return;
            if (!totalsByAccount[t.account_id]) {
                totalsByAccount[t.account_id] = { totalIn: 0, totalOut: 0 };
            }
            const amt = Number(t.amount) || 0;
            if (t.type === 'INCOME') totalsByAccount[t.account_id].totalIn += amt;
            else if (t.type === 'EXPENSE') totalsByAccount[t.account_id].totalOut += amt;
        });

        return accountsData.map((item: any) => {
            if (item.name === 'TK KN' || item.name === 'TK Nợ NCC') {
                const bal = Number(item.balance || 0);
                return {
                    id: item.id,
                    name: item.name,
                    balance: bal,
                    initial_balance: bal,
                    type: item.type === 'CASH' ? 'Tiền mặt' : (item.type === 'CREDIT' ? 'Thẻ tín dụng' : 'Ngân hàng'),
                    notes: item.details,
                    bank_name: item.bank_name,
                    account_number: item.account_number,
                    account_holder: item.account_holder
                };
            }

            const totals = totalsByAccount[item.id] || { totalIn: 0, totalOut: 0 };
            const netChange = totals.totalIn - totals.totalOut;
            const initBal = item.initial_balance !== undefined && item.initial_balance !== null
                ? Number(item.initial_balance)
                : (Number(item.balance || 0) - netChange);
            
            const computedBalance = initBal + netChange;

            return {
                id: item.id,
                name: item.name,
                balance: computedBalance,
                initial_balance: initBal,
                type: item.type === 'CASH' ? 'Tiền mặt' : (item.type === 'CREDIT' ? 'Thẻ tín dụng' : 'Ngân hàng'),
                notes: item.details,
                bank_name: item.bank_name,
                account_number: item.account_number,
                account_holder: item.account_holder
            };
        });
    },

    async createAccount(account: Omit<AdminAccount, 'id'>) {
        const openingBalance = Number(account.balance) || 0;
        const payload: any = {
            name: account.name,
            type: account.type === 'Tiền mặt' ? 'CASH' : (account.type === 'Thẻ tín dụng' ? 'CREDIT' : 'BANK'),
            balance: openingBalance,
            initial_balance: (account.name === 'TK KN' || account.name === 'TK Nợ NCC') ? 0 : openingBalance,
            details: account.notes,
            bank_name: account.bank_name,
            account_number: account.account_number,
            account_holder: account.account_holder
        };

        const { data, error } = await supabase
            .from('vgvina_accounts')
            .insert(payload)
            .select()
            .single();

        if (error) throw error;
        return data;
    },

    async updateAccount(id: string, updates: Partial<AdminAccount>) {
        const payload: any = {
            name: updates.name,
            type: updates.type ? (updates.type === 'Tiền mặt' ? 'CASH' : (updates.type === 'Thẻ tín dụng' ? 'CREDIT' : 'BANK')) : undefined,
            balance: updates.balance,
            details: updates.notes,
            bank_name: updates.bank_name,
            account_number: updates.account_number,
            account_holder: updates.account_holder
        };

        if (updates.balance !== undefined) {
            const { data: existing, error: fetchErr } = await supabase
                .from('vgvina_accounts')
                .select('name, balance, initial_balance')
                .eq('id', id)
                .maybeSingle();
            if (fetchErr) throw fetchErr;
            if (existing && existing.name !== 'TK KN' && existing.name !== 'TK Nợ NCC') {
                const delta = Number(updates.balance) - Number(existing.balance || 0);
                payload.initial_balance = Number(existing.initial_balance || 0) + delta;
            }
        }

        const { data, error } = await supabase
            .from('vgvina_accounts')
            .update(payload)
            .eq('id', id)
            .select()
            .single();

        if (error) throw error;
        return data;
    },

    async deleteAccount(id: string) {
        const { data: existingTxns, error: checkError } = await supabase
            .from('vgvina_financial_transactions')
            .select('id')
            .eq('account_id', id)
            .limit(1);

        if (checkError) throw checkError;
        if (existingTxns && existingTxns.length > 0) {
            throw new Error('Không thể xóa tài khoản này vì đã có giao dịch thu/chi phát sinh.');
        }

        const { error } = await supabase
            .from('vgvina_accounts')
            .delete()
            .eq('id', id);

        if (error) throw error;
    },

    async recalculateAccountBalance(accountId: string): Promise<number> {
        const { data: accountData, error: accError } = await supabase
            .from('vgvina_accounts')
            .select('id, name, balance, initial_balance')
            .eq('id', accountId)
            .single();

        if (accError) {
            throw accError;
        }

        if (accountData?.name === 'TK KN') {
            const partners = await partnerService.getPartners();
            const total = partners
                .filter(p => p.type === 'CUSTOMER')
                .reduce((s, p) => s + (Number(p.totalBalance) || 0), 0);
            const { error } = await supabase.from('vgvina_accounts').update({ balance: total }).eq('id', accountId);
            if (error) throw error;
            return total;
        }

        if (accountData?.name === 'TK Nợ NCC') {
            const partners = await partnerService.getPartners();
            const total = partners
                .filter(p => p.type === 'SUPPLIER')
                .reduce((s, p) => s + (Number(p.totalBalance) || 0), 0);
            const bal = -total;
            const { error } = await supabase.from('vgvina_accounts').update({ balance: bal }).eq('id', accountId);
            if (error) throw error;
            return bal;
        }

        const txns = await fetchAllRows<any>((from, to) =>
            supabase
                .from('vgvina_financial_transactions')
                .select('id, amount, type')
                .eq('account_id', accountId)
                .order('id', { ascending: true })
                .range(from, to)
        );

        const totalIn = (txns || []).reduce((sum: number, t: any) => t.type === 'INCOME' ? sum + Number(t.amount) : sum, 0);
        const totalOut = (txns || []).reduce((sum: number, t: any) => t.type === 'EXPENSE' ? sum + Number(t.amount) : sum, 0);

        const netChange = totalIn - totalOut;
        const anchoredInitial =
            accountData?.initial_balance !== undefined && accountData?.initial_balance !== null
                ? Number(accountData.initial_balance)
                : (Number(accountData?.balance || 0) - netChange);
        const computedBalance = anchoredInitial + netChange;

        const { error: updError } = await supabase
            .from('vgvina_accounts')
            .update({ balance: computedBalance })
            .eq('id', accountId);
        if (updError) throw updError;

        return computedBalance;
    },

    async syncDebtAccountsBalance(): Promise<{ recBalance: number; nccBalance: number }> {
        const { data: accounts, error: accErr } = await supabase
            .from('vgvina_accounts')
            .select('id, name')
            .in('name', ['TK KN', 'TK Nợ NCC']);
        if (accErr) throw accErr;

        const tkKn = accounts?.find(a => a.name === 'TK KN');
        const tkNcc = accounts?.find(a => a.name === 'TK Nợ NCC');
        if (!tkKn && !tkNcc) {
            return { recBalance: 0, nccBalance: 0 };
        }

        // Single-pass partner balance fetch instead of fetching ~11,000 rows twice
        const partners = await partnerService.getPartners();
        const recBalance = partners
            .filter(p => p.type === 'CUSTOMER')
            .reduce((s, p) => s + (Number(p.totalBalance) || 0), 0);
        const nccBalance = -partners
            .filter(p => p.type === 'SUPPLIER')
            .reduce((s, p) => s + (Number(p.totalBalance) || 0), 0);

        const updates: PromiseLike<any>[] = [];
        if (tkKn) {
            updates.push(
                supabase.from('vgvina_accounts').update({ balance: recBalance }).eq('id', tkKn.id).then(res => {
                    if (res.error) throw res.error;
                })
            );
        }
        if (tkNcc) {
            updates.push(
                supabase.from('vgvina_accounts').update({ balance: nccBalance }).eq('id', tkNcc.id).then(res => {
                    if (res.error) throw res.error;
                })
            );
        }
        await Promise.all(updates);

        return { recBalance, nccBalance };
    },

    async recalculateAllAccountBalances(): Promise<void> {
        const { data: accounts, error } = await supabase
            .from('vgvina_accounts')
            .select('id');

        if (error) {
            console.error('Error fetching accounts for recalculation:', error);
            return;
        }

        for (const acc of accounts || []) {
            await this.recalculateAccountBalance(acc.id);
        }
    }
};

