export interface RawDebtRecord {
    id: string;
    partner_id: string;
    amount: number | string;
    type: 'RECEIVABLE' | 'PAYABLE';
    status: string;
    related_order_id?: string | null;
    notes?: string | null;
    created_at?: string;
}

export interface OrderSnapshot {
    id: string;
    total_amount: number | string;
    amount_paid?: number | string | null;
    status: string;
}

export interface PaymentCredit {
    amount: number;
    debtType: 'RECEIVABLE' | 'PAYABLE';
}

export interface ReconciledDebtResult {
    id: string;
    originalAmount: number;
    currentAmount: number;
    currentStatus: 'PAID' | 'PARTIALLY_PAID' | 'UNPAID';
    changed: boolean;
}

const isEffectiveOrder = (status?: string) => status === 'COMPLETED' || status === 'DELIVERED';

/**
 * Computes FIFO debt settlement without double-deducting prior payments.
 * Original order debt is derived from (total_amount - linked_initial_payment),
 * never from a mutated amount_paid column.
 */
export function computeFifoDebtReconciliation(params: {
    debts: RawDebtRecord[];
    ordersById: Map<string, OrderSnapshot>;
    linkedPaidByOrderId: Map<string, number>;
    credits: PaymentCredit[];
}): ReconciledDebtResult[] {
    const { debts, ordersById, linkedPaidByOrderId, credits } = params;

    const processed = debts.map(d => {
        let originalAmount = Math.max(0, Number(d.amount) || 0);

        if (d.related_order_id && ordersById.has(d.related_order_id)) {
            const order = ordersById.get(d.related_order_id)!;
            if (!isEffectiveOrder(order.status)) {
                originalAmount = 0;
            } else {
                const linkedPaid = linkedPaidByOrderId.has(order.id)
                    ? linkedPaidByOrderId.get(order.id)!
                    : (Number(order.amount_paid) || 0);
                originalAmount = Math.max(0, (Number(order.total_amount) || 0) - linkedPaid);
            }
        }

        return {
            raw: d,
            originalAmount,
            currentAmount: originalAmount,
            currentStatus: (originalAmount === 0 ? 'PAID' : 'UNPAID') as 'PAID' | 'PARTIALLY_PAID' | 'UNPAID'
        };
    });

    for (const credit of credits) {
        let remaining = Number(credit.amount) || 0;
        if (remaining <= 0) continue;

        for (const entry of processed) {
            if (remaining <= 0) break;
            if (entry.raw.type !== credit.debtType || entry.currentStatus === 'PAID') continue;

            if (remaining >= entry.currentAmount) {
                remaining -= entry.currentAmount;
                entry.currentAmount = 0;
                entry.currentStatus = 'PAID';
            } else {
                entry.currentAmount = Math.round((entry.currentAmount - remaining) * 100) / 100;
                entry.currentStatus = 'PARTIALLY_PAID';
                remaining = 0;
            }
        }
    }

    return processed.map(entry => {
        const oldAmount = Math.round((Number(entry.raw.amount) || 0) * 100) / 100;
        const newAmount = Math.round(entry.currentAmount * 100) / 100;
        const changed = Math.abs(oldAmount - newAmount) > 0.01 || entry.raw.status !== entry.currentStatus;

        return {
            id: entry.raw.id,
            originalAmount: entry.originalAmount,
            currentAmount: newAmount,
            currentStatus: entry.currentStatus,
            changed
        };
    });
}
