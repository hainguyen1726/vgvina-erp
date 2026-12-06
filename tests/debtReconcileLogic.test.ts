import { describe, it, expect } from 'vitest';
import { computeFifoDebtReconciliation, OrderSnapshot, RawDebtRecord } from '../src/utils/debtReconcileCore';

describe('computeFifoDebtReconciliation (L1 double-deduction prevention)', () => {
    it('T05: does not double-deduct across sequential partial payments even if orders.amount_paid was mutated', () => {
        const order: OrderSnapshot = {
            id: 'so-1',
            total_amount: 10000000,
            // Simulate legacy bug where amount_paid on order header was previously overwritten to 4,000,000
            amount_paid: 4000000,
            status: 'COMPLETED'
        };
        const ordersById = new Map([['so-1', order]]);

        // Initial payment actually linked to order at creation was 0
        const linkedPaidByOrderId = new Map<string, number>([['so-1', 0]]);

        const debts: RawDebtRecord[] = [
            {
                id: 'debt-1',
                partner_id: 'cust-1',
                amount: 6000000,
                type: 'RECEIVABLE',
                status: 'PARTIALLY_PAID',
                related_order_id: 'so-1'
            }
        ];

        // Now customer has 2 standalone payments: 4,000,000 + 2,000,000 = 6,000,000
        const run1 = computeFifoDebtReconciliation({
            debts,
            ordersById,
            linkedPaidByOrderId,
            credits: [
                { amount: 4000000, debtType: 'RECEIVABLE' },
                { amount: 2000000, debtType: 'RECEIVABLE' }
            ]
        });

        expect(run1[0].originalAmount).toBe(10000000);
        expect(run1[0].currentAmount).toBe(4000000);
        expect(run1[0].currentStatus).toBe('PARTIALLY_PAID');
        expect(run1[0].changed).toBe(true);

        // Idempotency check: running reconcile again with the updated debt record yields changed=false and 4,000,000
        const run2 = computeFifoDebtReconciliation({
            debts: [{ ...debts[0], amount: run1[0].currentAmount, status: run1[0].currentStatus }],
            ordersById,
            linkedPaidByOrderId,
            credits: [
                { amount: 4000000, debtType: 'RECEIVABLE' },
                { amount: 2000000, debtType: 'RECEIVABLE' }
            ]
        });

        expect(run2[0].currentAmount).toBe(4000000);
        expect(run2[0].currentStatus).toBe('PARTIALLY_PAID');
        expect(run2[0].changed).toBe(false);
    });

    it('T06: handles initial order payment + return voucher deduction + standalone payment in FIFO', () => {
        const ordersById = new Map<string, OrderSnapshot>([
            ['so-1', { id: 'so-1', total_amount: 10000000, amount_paid: 3000000, status: 'COMPLETED' }]
        ]);
        const linkedPaidByOrderId = new Map<string, number>([['so-1', 3000000]]);

        const debts: RawDebtRecord[] = [
            { id: 'd-1', partner_id: 'cust-1', amount: 7000000, type: 'RECEIVABLE', status: 'UNPAID', related_order_id: 'so-1' }
        ];

        const res = computeFifoDebtReconciliation({
            debts,
            ordersById,
            linkedPaidByOrderId,
            credits: [
                { amount: 1000000, debtType: 'RECEIVABLE' }, // standalone payment (any code prefix)
                { amount: 2000000, debtType: 'RECEIVABLE' }  // return voucher 'Trừ công nợ'
            ]
        });

        expect(res[0].originalAmount).toBe(7000000);
        expect(res[0].currentAmount).toBe(4000000);
        expect(res[0].currentStatus).toBe('PARTIALLY_PAID');
    });
});
