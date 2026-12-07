import { describe, it, expect } from 'vitest';
import { computeTransactionUpdateDeltas } from '../src/utils/transactionBalanceCore';
import { TransactionType } from '../types';

describe('computeTransactionUpdateDeltas', () => {
    it('computes net diff when same account and same type change amount', () => {
        expect(
            computeTransactionUpdateDeltas(
                { account_id: 'acc-1', amount: 500000, type: TransactionType.INCOME },
                { account_id: 'acc-1', amount: 700000, type: TransactionType.INCOME }
            )
        ).toEqual([{ accountId: 'acc-1', delta: 200000 }]);

        expect(
            computeTransactionUpdateDeltas(
                { account_id: 'acc-1', amount: 500000, type: TransactionType.EXPENSE },
                { account_id: 'acc-1', amount: 300000, type: TransactionType.EXPENSE }
            )
        ).toEqual([{ accountId: 'acc-1', delta: 200000 }]);
    });

    it('computes -800k when changing INCOME 500k to EXPENSE 300k on same account (TC-02)', () => {
        expect(
            computeTransactionUpdateDeltas(
                { account_id: 'acc-1', amount: 500000, type: TransactionType.INCOME },
                { account_id: 'acc-1', amount: 300000, type: TransactionType.EXPENSE }
            )
        ).toEqual([{ accountId: 'acc-1', delta: -800000 }]);
    });

    it('computes +1,000k when changing EXPENSE 500k to INCOME 500k on same account', () => {
        expect(
            computeTransactionUpdateDeltas(
                { account_id: 'acc-1', amount: 500000, type: TransactionType.EXPENSE },
                { account_id: 'acc-1', amount: 500000, type: TransactionType.INCOME }
            )
        ).toEqual([{ accountId: 'acc-1', delta: 1000000 }]);
    });

    it('reverses old account and applies new account when switching accounts AND types', () => {
        expect(
            computeTransactionUpdateDeltas(
                { account_id: 'acc-1', amount: 500000, type: TransactionType.INCOME },
                { account_id: 'acc-2', amount: 300000, type: TransactionType.EXPENSE }
            )
        ).toEqual([
            { accountId: 'acc-1', delta: -500000 },
            { accountId: 'acc-2', delta: -300000 },
        ]);

        expect(
            computeTransactionUpdateDeltas(
                { account_id: 'acc-1', amount: 400000, type: TransactionType.EXPENSE },
                { account_id: 'acc-2', amount: 600000, type: TransactionType.INCOME }
            )
        ).toEqual([
            { accountId: 'acc-1', delta: 400000 },
            { accountId: 'acc-2', delta: 600000 },
        ]);
    });

    it('returns empty list when unchanged', () => {
        expect(
            computeTransactionUpdateDeltas(
                { account_id: 'acc-1', amount: 500000, type: TransactionType.INCOME },
                { account_id: 'acc-1', amount: 500000, type: TransactionType.INCOME }
            )
        ).toEqual([]);
    });
});
