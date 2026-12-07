export const isEffectiveOrderStatus = (status?: string | null): boolean =>
    status === 'COMPLETED' || status === 'DELIVERED';

export interface OrderUpdatePlan {
    wasEffective: boolean;
    willBeEffective: boolean;
    facilityChanged: boolean;
    /** If true, order status must be flipped to PENDING BEFORE changing facility_id so DB triggers reverse stock on the OLD facility. */
    mustBounceToPendingBeforeHeaderUpdate: boolean;
    /** Status written during header + item sync phase. */
    intermediateStatus: string;
    /** Partner IDs whose FIFO debts & virtual accounts must be reconciled at the end of update. */
    partnersToReconcileAfterCleanup: string[];
}

export function planOrderUpdateFlow(params: {
    oldStatus: string;
    newStatus: string;
    oldFacilityId?: string | null;
    newFacilityId?: string | null;
    oldPartnerId?: string | null;
    newPartnerId?: string | null;
}): OrderUpdatePlan {
    const {
        oldStatus,
        newStatus,
        oldFacilityId = null,
        newFacilityId = null,
        oldPartnerId = null,
        newPartnerId = null,
    } = params;

    const wasEffective = isEffectiveOrderStatus(oldStatus);
    const willBeEffective = isEffectiveOrderStatus(newStatus);
    const normOldFac = oldFacilityId || null;
    const normNewFac = newFacilityId || null;
    const facilityChanged = normOldFac !== normNewFac;

    const mustBounceToPendingBeforeHeaderUpdate = wasEffective && facilityChanged;
    const intermediateStatus = mustBounceToPendingBeforeHeaderUpdate ? 'PENDING' : oldStatus;

    // Collect extra partners that handleTransactions() would NOT reconcile on its own:
    // - If willBeEffective is true, handleTransactions reconciles newPartnerId, so only oldPartnerId (if changed) needs extra reconciliation.
    // - If willBeEffective is false AND wasEffective is true (e.g. COMPLETED -> CANCELLED/PENDING), handleTransactions does NOT run, so reconcile oldPartnerId and newPartnerId.
    const extraPartners = new Set<string>();
    if (willBeEffective) {
        if (oldPartnerId && oldPartnerId !== newPartnerId) {
            extraPartners.add(oldPartnerId);
        }
    } else if (wasEffective) {
        if (oldPartnerId) extraPartners.add(oldPartnerId);
        if (newPartnerId) extraPartners.add(newPartnerId);
    }

    return {
        wasEffective,
        willBeEffective,
        facilityChanged,
        mustBounceToPendingBeforeHeaderUpdate,
        intermediateStatus,
        partnersToReconcileAfterCleanup: Array.from(extraPartners),
    };
}

/**
 * Picks the most authoritative vgvina_users row when case-insensitive email or phone lookup
 * returns multiple candidates (e.g., legacy duplicate Inactive + Active rows).
 */
export function selectBestMatchedUser<T extends { id?: number | string; email?: string | null; phone_number?: string | null; status?: string | null }>(
    rows: T[] | null | undefined,
    targetEmail?: string | null,
    targetPhone?: string | null
): T | null {
    if (!rows || rows.length === 0) return null;

    const normEmail = (targetEmail || '').trim().toLowerCase();
    const normPhone = (targetPhone || '').trim();

    const matching = rows.filter(r => {
        const rowEmail = (r.email || '').trim().toLowerCase();
        const rowPhone = (r.phone_number || '').trim();
        if (normEmail && rowEmail === normEmail) return true;
        if (normPhone && rowPhone === normPhone) return true;
        return false;
    });

    const pool = matching.length > 0 ? matching : rows;

    const statusRank = (s?: string | null): number => {
        const st = (s || '').trim();
        if (st === 'Active' || st === 'Đang làm việc') return 3;
        if (st === 'Pending' || st === 'Chờ phê duyệt') return 2;
        return 1;
    };

    return [...pool].sort((a, b) => {
        const rankDiff = statusRank(b.status) - statusRank(a.status);
        if (rankDiff !== 0) return rankDiff;
        return Number(b.id || 0) - Number(a.id || 0);
    })[0] || null;
}
