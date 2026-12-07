import { describe, it, expect } from 'vitest';
import { shouldBlockUserAccess, isAdminUser, isManagerUser, hasAnyCreateVoucherPermission } from '../src/utils/rbac';

describe('rbac helpers & UserStatusGuard safety (TC-07)', () => {
    it('does NOT lock active users whose legacy role column was Guest but RBAC role_id is assigned', () => {
        // public.phuong & hkd.hoan / hkd.trang real DB state
        const phuongPublic = {
            id: 43,
            status: 'Active',
            role: 'Guest',
            role_id: 'uuid-nhanvien',
            is_admin: false,
        };
        const hoanHkd = {
            id: 6,
            status: 'Active',
            role: 'Guest',
            role_id: 'uuid-admin',
            is_admin: true,
        };
        expect(shouldBlockUserAccess(phuongPublic)).toBe(false);
        expect(shouldBlockUserAccess(hoanHkd)).toBe(false);
        expect(isAdminUser(hoanHkd)).toBe(true);
    });

    it('BLOCKS Inactive users including Inactive Admin Test_HN and Pending users', () => {
        const testHnInactiveAdmin = {
            id: 23,
            status: 'Inactive',
            role: 'Quản trị viên',
            role_id: 'uuid-admin',
            is_admin: true,
        };
        const pendingUser = {
            id: 99,
            status: 'Pending',
            role: 'Guest',
            role_id: null,
            is_admin: false,
        };
        const legacyGuestWithoutRole = {
            id: 100,
            status: 'Active',
            role: 'Guest',
            role_id: null,
            is_admin: false,
        };

        expect(shouldBlockUserAccess(testHnInactiveAdmin)).toBe(true);
        expect(shouldBlockUserAccess(pendingUser)).toBe(true);
        expect(shouldBlockUserAccess(legacyGuestWithoutRole)).toBe(true);
    });

    it('identifies manager roles and create voucher capability', () => {
        expect(isManagerUser({ role: 'Kế toán HO', is_admin: false })).toBe(true);
        expect(isManagerUser({ role: 'Nhân viên', is_admin: false })).toBe(false);
        expect(
            hasAnyCreateVoucherPermission({
                is_admin: false,
                permissions: [{ module: 'reports', action: 'view' }],
            })
        ).toBe(false);
        expect(
            hasAnyCreateVoucherPermission({
                is_admin: false,
                permissions: [{ module: 'financial_transactions', action: 'create' }],
            })
        ).toBe(true);
    });
});
