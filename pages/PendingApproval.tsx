import React from 'react';
import { useBranch } from '../contexts/BranchContext';
import { supabase } from '../src/supabaseClient';
import { useNavigate } from 'react-router-dom';
import { isHkdSite } from '../src/utils/tenant';
import { isDeactivatedUser } from '../src/utils/rbac';

const PendingApproval: React.FC = () => {
    const { currentUser } = useBranch();
    const navigate = useNavigate();

    const handleLogout = async () => {
        if (isHkdSite()) {
            const token = localStorage.getItem('hkd_session_token');
            if (token) {
                try {
                    await supabase.rpc('logout_hkd_session', { p_token: token });
                } catch {}
            }
            localStorage.removeItem('hkd_session_token');
            localStorage.removeItem('hkd_user');
        } else {
            await supabase.auth.signOut();
        }
        navigate('/login');
    };

    const isInactive = isDeactivatedUser(currentUser);
    const identityLabel = currentUser?.email || currentUser?.username || '';

    return (
        <div className="min-h-screen bg-gray-50 flex flex-col justify-center py-12 sm:px-6 lg:px-8">
            <div className="sm:mx-auto sm:w-full sm:max-w-md">
                <div className="bg-white py-8 px-4 shadow sm:rounded-lg sm:px-10 text-center">
                    <div className={`mx-auto flex items-center justify-center h-16 w-16 rounded-full mb-6 ${isInactive ? 'bg-red-100' : 'bg-yellow-100'}`}>
                        <svg className={`h-8 w-8 ${isInactive ? 'text-red-600' : 'text-yellow-600'}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                        </svg>
                    </div>

                    <h2 className="text-2xl font-bold text-gray-900 mb-2">
                        {isInactive ? 'Tài khoản đã bị khóa!' : 'Đang chờ phê duyệt'}
                    </h2>
                    <p className="text-gray-600 mb-6">
                        {isInactive
                            ? <>Tài khoản <span className="font-semibold">{currentUser?.name}</span>{identityLabel ? ` (${identityLabel})` : ''} hiện đã ngừng hoạt động hoặc bị khóa quyền truy cập.</>
                            : <>Tài khoản <span className="font-semibold">{currentUser?.name}</span>{identityLabel ? ` (${identityLabel})` : ''} của bạn đang chờ Quản trị viên phê duyệt.</>
                        }
                    </p>

                    <div className={`p-4 rounded-md mb-6 ${isInactive ? 'bg-red-50' : 'bg-blue-50'}`}>
                        <p className={`text-sm ${isInactive ? 'text-red-700' : 'text-blue-700'}`}>
                            {isInactive
                                ? 'Vui lòng liên hệ Quản trị viên nếu bạn cho rằng đây là nhầm lẫn.'
                                : 'Vui lòng liên hệ Admin để được kích hoạt tài khoản nhanh chóng.'
                            }
                        </p>
                    </div>

                    <button
                        onClick={handleLogout}
                        className="w-full flex justify-center py-2 px-4 border border-transparent rounded-md shadow-sm text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500"
                    >
                        Đăng xuất
                    </button>
                </div>
            </div>
        </div>
    );
};

export default PendingApproval;
