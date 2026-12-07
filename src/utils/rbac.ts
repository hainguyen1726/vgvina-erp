export interface RbacUserLike {
    id?: number | string;
    role?: string;
    legacy_role?: string;
    status?: string;
    role_id?: string | null;
    is_admin?: boolean;
    permissions?: Array<{ module: string; action: string }>;
}

const ADMIN_ROLE_NAMES = new Set(['admin', 'Admin', 'Quản trị viên']);

const MANAGER_ROLE_NAMES = new Set([
    'admin',
    'Admin',
    'Quản trị viên',
    'Quản lý Chi nhánh',
    'Kế toán HO',
    'Kế toán',
    'Ban Lãnh đạo',
    'Giám đốc',
]);

const BLOCKED_STATUSES = new Set([
    'Pending',
    'Chờ phê duyệt',
    'Inactive',
    'Đã nghỉ việc',
]);

export const isAdminUser = (user: RbacUserLike | null | undefined): boolean => {
    if (!user) return false;
    return user.is_admin === true || ADMIN_ROLE_NAMES.has(user.role || '');
};

export const isManagerUser = (user: RbacUserLike | null | undefined): boolean => {
    if (!user) return false;
    return user.is_admin === true || MANAGER_ROLE_NAMES.has(user.role || '');
};

/**
 * Safely determines if an authenticated user should be blocked by UserStatusGuard.
 * Only blocks when:
 * 1) status is Pending / Inactive / Chờ phê duyệt / Đã nghỉ việc
 * 2) OR user has NO RBAC role_id assigned and no admin flag while having Guest/empty role.
 * Active users with a valid role_id (even if legacy column says 'Guest') are NEVER blocked.
 */
export const shouldBlockUserAccess = (user: RbacUserLike | null | undefined): boolean => {
    if (!user) return false;
    const status = (user.status || '').trim();
    if (BLOCKED_STATUSES.has(status)) {
        return true;
    }
    const role = (user.role || '').trim();
    const hasAssignedRoleId = !!user.role_id;
    if (!hasAssignedRoleId && !user.is_admin && (role === 'Guest' || role === '')) {
        return true;
    }
    return false;
};

export const hasPermission = (
    user: RbacUserLike | null | undefined,
    module: string,
    action: string
): boolean => {
    if (!user) return false;
    if (user.is_admin) return true;
    if (!user.permissions) return false;
    return user.permissions.some(
        (p) => (p.module === module || p.module === '*') && (p.action === action || p.action === '*')
    );
};

export const hasAnyCreateVoucherPermission = (user: RbacUserLike | null | undefined): boolean => {
    if (!user) return false;
    if (user.is_admin) return true;
    return [
        'financial_transactions',
        'sales_orders',
        'purchase_orders',
        'inventory',
        'debt',
    ].some((mod) => hasPermission(user, mod, 'create'));
};
