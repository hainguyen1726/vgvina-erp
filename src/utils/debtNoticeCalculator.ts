import { FinancialTransaction, OrderItem, Partner, PartnerType, TransactionType } from '../../types';

export interface DebtRow {
    id: string;
    isHeader?: boolean;
    date: string;
    code: string;
    description: string;
    unit: string;
    quantity: number | string;
    price: number | string;
    amount: number | string;
    debit: number | string;
    credit: number | string;
}

export interface DebtNoticeInput {
    partner: Partner;
    partnerType: PartnerType;
    dateRange: { from: string; to: string };
    orders: any[];
    transactions: FinancialTransaction[];
    returnVouchers: any[];
    bankInfo?: {
        bankName: string;
        accountNumber: string;
        accountHolder: string;
    };
}

export interface DebtNoticeResult {
    partner: Partner;
    partnerType: PartnerType;
    dateRange: { from: string; to: string };
    rows: DebtRow[];
    summary: {
        openingRemaining: number;
        totalIn: number;
        totalOut: number;
        closingRemaining: number;
    };
    bankInfo?: {
        bankName: string;
        accountNumber: string;
        accountHolder: string;
    };
}

const isEffectiveStatus = (status?: string) => status === 'COMPLETED' || status === 'DELIVERED';

export const getReturnNetTotal = (r: any): number => {
    const itemsTotal = (r.items || []).reduce(
        (sum: number, item: any) => sum + Math.round(Number(item.quantity || 0) * Number(item.price || 0)),
        0
    );
    return itemsTotal - Number(r.return_fee || 0) - Number(r.discount || 0);
};

export function buildDebtNoticePreview(input: DebtNoticeInput): DebtNoticeResult {
    const { partner, partnerType, dateRange, orders, transactions, returnVouchers, bankInfo } = input;

    const fromDateObj = new Date(dateRange.from);
    fromDateObj.setHours(0, 0, 0, 0);
    const toDateObj = new Date(dateRange.to);
    toDateObj.setHours(23, 59, 59, 999);

    const isCustomer = partnerType === PartnerType.CUSTOMER;

    // 1. Match orders by partner ID first (fallback to name only if order lacks ID) and filter effective statuses
    const partnerOrders = (orders || []).filter(o => {
        if (!isEffectiveStatus(o.status)) return false;
        const orderPartnerId = isCustomer ? o.customer_id : o.supplier_id;
        if (orderPartnerId) {
            return orderPartnerId === partner.id;
        }
        const orderPartnerName = isCustomer ? o.customer_name : o.supplier_name;
        return orderPartnerName === partner.name;
    });

    const partnerOrderIds = new Set(partnerOrders.map(o => o.id));

    // 2. Filter out virtual accounting entries (TK KN / TK Nợ NCC)
    const realTransactions = (transactions || []).filter(
        t => t.account_name !== 'TK KN' && t.account_name !== 'TK Nợ NCC'
    );

    // 3. Approved/completed return vouchers linked to this partner's orders
    const partnerReturns = (returnVouchers || []).filter(
        r => (r.status === 'COMPLETED' || r.status === 'APPROVED') && partnerOrderIds.has(r.related_order_id)
    );

    // 4. Opening balance before period
    const ordersBefore = partnerOrders.filter(o => new Date(o.order_date) < fromDateObj);
    const orderedBefore = ordersBefore.reduce((sum, o) => sum + (Number(o.total_amount) || 0), 0);

    const txnsBefore = realTransactions.filter(t => new Date(t.transaction_date) < fromDateObj);
    let txnDeltaBefore = 0;
    for (const t of txnsBefore) {
        const amt = Number(t.amount) || 0;
        if (isCustomer) {
            // For customer: INCOME reduces debt, EXPENSE (e.g. cash refund) increases receivable balance
            txnDeltaBefore += t.type === TransactionType.INCOME ? -amt : (t.type === TransactionType.EXPENSE ? amt : 0);
        } else {
            // For supplier: EXPENSE reduces payable, INCOME increases payable
            txnDeltaBefore += t.type === TransactionType.EXPENSE ? -amt : (t.type === TransactionType.INCOME ? amt : 0);
        }
    }

    const returnedBefore = partnerReturns
        .filter(r => new Date(r.return_date) < fromDateObj)
        .reduce((sum, r) => sum + Math.max(0, getReturnNetTotal(r)), 0);

    const openingRemaining = orderedBefore + txnDeltaBefore - returnedBefore;

    // 5. In-period events
    const inPeriodOrders = partnerOrders.filter(o => {
        const d = new Date(o.order_date);
        return d >= fromDateObj && d <= toDateObj;
    });
    const inPeriodTxns = realTransactions.filter(t => {
        const d = new Date(t.transaction_date);
        return d >= fromDateObj && d <= toDateObj &&
            (t.type === TransactionType.INCOME || t.type === TransactionType.EXPENSE);
    });
    const inPeriodReturns = partnerReturns.filter(r => {
        const d = new Date(r.return_date);
        return d >= fromDateObj && d <= toDateObj;
    });

    const rowEvents: { type: 'order' | 'payment' | 'return'; date: number; data: any }[] = [];
    inPeriodOrders.forEach(o => rowEvents.push({ type: 'order', date: new Date(o.order_date).getTime(), data: o }));
    inPeriodTxns.forEach(t => rowEvents.push({ type: 'payment', date: new Date(t.transaction_date).getTime(), data: t }));
    inPeriodReturns.forEach(r => rowEvents.push({ type: 'return', date: new Date(r.return_date).getTime(), data: r }));
    rowEvents.sort((a, b) => a.date - b.date);

    let totalIn = 0;
    let totalOut = 0;
    const generatedRows: DebtRow[] = [];

    const formatEventDate = (iso: string) =>
        new Date(iso).toLocaleString('vi-VN', {
            hour: '2-digit',
            minute: '2-digit',
            day: '2-digit',
            month: '2-digit',
            year: 'numeric'
        });

    rowEvents.forEach(ev => {
        if (ev.type === 'order') {
            const o = ev.data;
            const amt = Number(o.total_amount) || 0;
            totalIn += amt;
            generatedRows.push({
                id: o.id,
                isHeader: true,
                date: formatEventDate(o.order_date),
                code: o.code,
                description: isCustomer ? 'Bán hàng' : 'Nhập hàng',
                unit: '',
                quantity: '',
                price: '',
                amount: '',
                debit: isCustomer ? amt : '',
                credit: !isCustomer ? amt : ''
            });
            if (o.items && o.items.length > 0) {
                o.items.forEach((item: OrderItem) => {
                    const isShip = item.product?.name?.toLowerCase().includes('vận chuyển');
                    generatedRows.push({
                        id: item.id + '_it',
                        isHeader: false,
                        date: '',
                        code: item.product?.sku || '',
                        description: item.product?.name || (item as any).product_name || '',
                        unit: item.product?.unit || (isShip ? 'lần' : ''),
                        quantity: item.quantity,
                        price: item.price,
                        amount: Math.round(Number(item.quantity) * Number(item.price)),
                        debit: '',
                        credit: ''
                    });
                });
            }
        } else if (ev.type === 'payment') {
            const t = ev.data;
            const amt = Number(t.amount) || 0;
            // Determine whether this txn reduces debt (normal payment) or increases debt (refund/adjustment)
            const isDebtDecrease = isCustomer
                ? t.type === TransactionType.INCOME
                : t.type === TransactionType.EXPENSE;

            if (isDebtDecrease) {
                totalOut += amt;
            } else {
                totalIn += amt;
            }

            // Debit increases customer debt / decreases supplier debt; Credit decreases customer debt / increases supplier debt
            const isDebitCol = isCustomer ? !isDebtDecrease : isDebtDecrease;

            generatedRows.push({
                id: t.id,
                isHeader: true,
                date: formatEventDate(t.transaction_date),
                code: t.code,
                description: isDebtDecrease ? 'Thanh toán' : 'Hoàn tiền / Điều chỉnh nợ',
                unit: '',
                quantity: '',
                price: '',
                amount: '',
                debit: isDebitCol ? amt : '',
                credit: !isDebitCol ? amt : ''
            });
            if (t.description) {
                generatedRows.push({
                    id: t.id + '_desc',
                    isHeader: false,
                    date: '',
                    code: '',
                    description: t.description,
                    unit: '',
                    quantity: '',
                    price: '',
                    amount: '',
                    debit: '',
                    credit: ''
                });
            }
        } else if (ev.type === 'return') {
            const r = ev.data;
            const netTotal = getReturnNetTotal(r);
            if (netTotal <= 0) return;
            totalOut += netTotal;

            generatedRows.push({
                id: r.id,
                isHeader: true,
                date: formatEventDate(r.return_date),
                code: r.code,
                description: isCustomer ? 'Khách trả hàng' : 'Trả hàng cho NCC',
                unit: '',
                quantity: '',
                price: '',
                amount: '',
                debit: !isCustomer ? netTotal : '',
                credit: isCustomer ? netTotal : ''
            });

            if (r.items && r.items.length > 0) {
                r.items.forEach((item: any) => {
                    generatedRows.push({
                        id: item.id + '_ret_it',
                        isHeader: false,
                        date: '',
                        code: item.product?.sku || '',
                        description: item.product?.name || item.product_name || '',
                        unit: item.product?.unit || '',
                        quantity: item.quantity,
                        price: item.price,
                        amount: Math.round(Number(item.quantity) * Number(item.price)),
                        debit: '',
                        credit: ''
                    });
                });
            }

            if (Number(r.return_fee) > 0 || Number(r.discount) > 0) {
                const feeDesc: string[] = [];
                if (Number(r.return_fee) > 0) feeDesc.push(`Phí trả hàng: ${Number(r.return_fee).toLocaleString('vi-VN')}đ`);
                if (Number(r.discount) > 0) feeDesc.push(`Giảm giá: ${Number(r.discount).toLocaleString('vi-VN')}đ`);
                generatedRows.push({
                    id: r.id + '_fee_desc',
                    isHeader: false,
                    date: '',
                    code: '',
                    description: `(${feeDesc.join(', ')})`,
                    unit: '',
                    quantity: '',
                    price: '',
                    amount: '',
                    debit: '',
                    credit: ''
                });
            }
        }
    });

    return {
        partner,
        partnerType,
        dateRange,
        rows: generatedRows,
        summary: {
            openingRemaining,
            totalIn,
            totalOut,
            closingRemaining: openingRemaining + totalIn - totalOut
        },
        bankInfo
    };
}
