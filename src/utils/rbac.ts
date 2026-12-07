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
    'Admin Eco',
    'Nhân viên Admin Eco',
    'Quản lý Chi nhánh',
    'Kế toán HO',
    'Kế toán',
    'Ban Lãnh đạo',
    'Giám đốc',
]);

const WAREHOUSE_ROLE_NAMES = new Set([
    'Nhân viên kho',
    'nhanvien_kho',
    'Thủ kho',
    'Quản lý kho',
]);

const BLOCKED_STATUSES = new Set([
    'Pending',
    'Chờ phê duyệt',
    'Inactive',
    'Đã nghỉ việc',
]);

export const isAdminUser = (user: RbacUserLike | null | undefined): boolean => {
    if (!user) return false;
    return (
        user.is_admin === true ||
        ADMIN_ROLE_NAMES.has((user.role || '').trim()) ||
        ADMIN_ROLE_NAMES.has((user.legacy_role || '').trim())
    );
};

export const isManagerUser = (user: RbacUserLike | null | undefined): boolean => {
    if (!user) return false;
    return (
        isAdminUser(user) ||
        MANAGER_ROLE_NAMES.has((user.role || '').trim()) ||
        MANAGER_ROLE_NAMES.has((user.legacy_role || '').trim())
    );
};

export const isWarehouseUser = (user: RbacUserLike | null | undefined): boolean => {
    if (!user) return false;
    return (
        WAREHOUSE_ROLE_NAMES.has((user.role || '').trim()) ||
        WAREHOUSE_ROLE_NAMES.has((user.legacy_role || '').trim())
    );
};

export type EmployeeFilterScope = 'sales' | 'purchase' | 'warehouse' | 'finance' | 'debt';

/**
 * Determines whether a query should be restricted to a single employee's assigned records.
 * - Managers (`Admin`, `Admin Eco`, `Giám đốc`, `Kế toán`, `Quản lý Chi nhánh`, etc.) see all records.
 * - Warehouse vouchers (`warehouse` = transfers, scrapping, returns) and `purchase` orders for
 *   Warehouse Staff (`Nhân viên kho`) are scoped by branch (`selectedFacilityId`), not `employeeId`,
 *   so warehouse keepers never miss incoming receipts or inter-branch transfers.
 * - Regular sales/staff (`Nhân viên`) continue seeing their assigned records.
 */
export const getScopedEmployeeFilter = (
    user: RbacUserLike | null | undefined,
    scope: EmployeeFilterScope
): number | undefined => {
    if (!user || user.id === undefined || user.id === null) return undefined;
    if (isManagerUser(user)) return undefined;
    if (scope === 'warehouse') return undefined;
    if (scope === 'purchase' && isWarehouseUser(user)) return undefined;
    const numId = Number(user.id);
    return Number.isFinite(numId) ? numId : undefined;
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

export const hasAnyReportPermission = (user: RbacUserLike | null | undefined): boolean => {
    if (!user) return false;
    if (isAdminUser(user)) return true;
    return [
        'reports',
        'inventory',
        'financial_transactions',
        'debt',
        'sales_orders',
        'purchase_orders',
    ].some((mod) => hasPermission(user, mod, 'view'));
};

export const NO_ACCESS_FACILITY_UUID = '00000000-0000-0000-0000-000000000000';

export const resolveScopedFacilityId = (
    selectedFacilityId: string | null | undefined,
    user: RbacUserLike | null | undefined
): string | undefined => {
    if (selectedFacilityId && selectedFacilityId.trim() !== '') {
        return selectedFacilityId;
    }
    return isManagerUser(user) ? undefined : NO_ACCESS_FACILITY_UUID;
};

export const isDeactivatedUser = (user: RbacUserLike | null | undefined): boolean => {
    if (!user) return false;
    const st = (user.status || '').trim();
    return st === 'Inactive' || st === 'Đã nghỉ việc' || st === 'Ngừng hoạt động' || st === 'Banned';
};
