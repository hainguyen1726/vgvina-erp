import { describe, it, expect } from 'vitest';
import { planOrderUpdateFlow, selectBestMatchedUser } from '../src/utils/orderAndAuthCore';

describe('planOrderUpdateFlow', () => {
    it('bounces to PENDING before header update when changing facility on a COMPLETED order', () => {
        const plan = planOrderUpdateFlow({
            oldStatus: 'COMPLETED',
            newStatus: 'COMPLETED',
            oldFacilityId: 'fac-nha-trang',
            newFacilityId: 'fac-hcm',
            oldPartnerId: 'cust-1',
            newPartnerId: 'cust-1',
        });

        expect(plan.mustBounceToPendingBeforeHeaderUpdate).toBe(true);
        expect(plan.intermediateStatus).toBe('PENDING');
        expect(plan.partnersToReconcileAfterCleanup).toEqual([]);
    });

    it('reconciles old partner when changing customer on an effective order', () => {
        const plan = planOrderUpdateFlow({
            oldStatus: 'DELIVERED',
            newStatus: 'DELIVERED',
            oldFacilityId: 'fac-1',
            newFacilityId: 'fac-1',
            oldPartnerId: 'cust-old',
            newPartnerId: 'cust-new',
        });

        expect(plan.mustBounceToPendingBeforeHeaderUpdate).toBe(false);
        expect(plan.intermediateStatus).toBe('DELIVERED');
        expect(plan.partnersToReconcileAfterCleanup).toEqual(['cust-old']);
    });

    it('reconciles partners when cancelling a previously COMPLETED order', () => {
        const plan = planOrderUpdateFlow({
            oldStatus: 'COMPLETED',
            newStatus: 'CANCELLED',
            oldFacilityId: 'fac-1',
            newFacilityId: 'fac-1',
            oldPartnerId: 'cust-1',
            newPartnerId: 'cust-1',
        });

        expect(plan.wasEffective).toBe(true);
        expect(plan.willBeEffective).toBe(false);
        expect(plan.partnersToReconcileAfterCleanup).toEqual(['cust-1']);
    });
});

describe('selectBestMatchedUser', () => {
    it('matches email case-insensitively and prefers Active row over Inactive duplicates', () => {
        const rows = [
            { id: 13, email: 'test_hn@vgvina.com', status: 'Inactive' },
            { id: 23, email: 'Test_HN@vgvina.com', status: 'Active' },
        ];

        const picked = selectBestMatchedUser(rows, 'test_hn@vgvina.com', null);
        expect(picked?.id).toBe(23);
    });

    it('picks highest id when multiple rows share the same status', () => {
        const rows = [
            { id: 13, email: 'test_hn@vgvina.com', status: 'Inactive' },
            { id: 23, email: 'Test_HN@vgvina.com', status: 'Inactive' },
        ];

        const picked = selectBestMatchedUser(rows, 'TEST_HN@VGVINA.COM', null);
        expect(picked?.id).toBe(23);
    });
});
