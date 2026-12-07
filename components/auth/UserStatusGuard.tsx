import React, { useMemo } from 'react';
import { Navigate } from 'react-router-dom';
import { useBranch } from '../../contexts/BranchContext';
import PendingApproval from '../../pages/PendingApproval';
import { shouldBlockUserAccess } from '../../src/utils/rbac';

interface UserStatusGuardProps {
    children: React.ReactNode;
}

const UserStatusGuard: React.FC<UserStatusGuardProps> = ({ children }) => {
    const { currentUser, loading } = useBranch();

    const isBlocked = useMemo(() => {
        if (loading || !currentUser) return false;
        return shouldBlockUserAccess(currentUser);
    }, [currentUser, loading]);

    if (loading) {
        return (
            <div className="min-h-screen flex items-center justify-center">
                <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600"></div>
            </div>
        );
    }

    if (!currentUser) {
        return <Navigate to="/login" replace />;
    }

    if (isBlocked) {
        return <PendingApproval />;
    }

    return <>{children}</>;
};

export default UserStatusGuard;
