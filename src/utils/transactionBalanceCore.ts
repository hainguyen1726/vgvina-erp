import { TransactionType } from '../../types';

export interface AccountBalanceDelta {
    accountId: string;
    delta: number;
}

export interface TransactionSnapshot {
    account_id?: string | null;
    amount: number | string;
    type: TransactionType | string;
}

/**
 * Computes exact per-account balance deltas when updating an existing financial transaction
 * across any combination of account change, amount change, and type change (INCOME <-> EXPENSE).
 */
export function computeTransactionUpdateDeltas(
    oldTxn: TransactionSnapshot,
    newTxn: TransactionSnapshot
): AccountBalanceDelta[] {
    const oldAmt = Number(oldTxn.amount) || 0;
    const newAmt = Number(newTxn.amount) || 0;
    const oldSign = oldTxn.type === TransactionType.INCOME || oldTxn.type === 'INCOME' ? 1 : -1;
    const newSign = newTxn.type === TransactionType.INCOME || newTxn.type === 'INCOME' ? 1 : -1;

    const oldSigned = oldSign * oldAmt;
    const newSigned = newSign * newAmt;

    const oldAcc = oldTxn.account_id || null;
    const newAcc = newTxn.account_id || null;

    if (oldAcc === newAcc) {
        if (!oldAcc) return [];
        const netDelta = newSigned - oldSigned;
        return netDelta !== 0 ? [{ accountId: oldAcc, delta: netDelta }] : [];
    }

    const deltas: AccountBalanceDelta[] = [];
    if (oldAcc && oldSigned !== 0) {
        deltas.push({ accountId: oldAcc, delta: -oldSigned });
    }
    if (newAcc && newSigned !== 0) {
        deltas.push({ accountId: newAcc, delta: newSigned });
    }
    return deltas;
}
