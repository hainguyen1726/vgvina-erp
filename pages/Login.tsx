import React, { useState } from 'react';
import { supabase } from '../src/supabaseClient';
import { Link, useNavigate } from 'react-router-dom';
import { isHkdSite } from '../src/utils/tenant';

export default function Login() {
    const [identifier, setIdentifier] = useState(''); // username or email
    const [password, setPassword] = useState('');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const navigate = useNavigate();

    const isHkd = isHkdSite();

    const handleLogin = async (e: React.FormEvent) => {
        e.preventDefault();
        setLoading(true);
        setError('');

        const trimmedIdentifier = identifier.trim();

        if (isHkd) {
            // HKD secure server-side bcrypt verification + session token RPC
            const { data: loginRes, error: rpcError } = await supabase
                .rpc('verify_hkd_login', {
                    p_username: trimmedIdentifier,
                    p_password: password
                });

            if (rpcError || !loginRes || (loginRes as any).error) {
                setError((loginRes as any)?.error || 'Sai tên đăng nhập hoặc mật khẩu');
                setLoading(false);
                return;
            }

            const token = (loginRes as any).token;
            if (!token) {
                setError('Không thể tạo phiên đăng nhập');
                setLoading(false);
                return;
            }

            localStorage.setItem('hkd_session_token', token);
            localStorage.removeItem('hkd_user');
            setLoading(false);
            navigate('/dashboard');
            return;
        }

        let email = trimmedIdentifier;

        // If identifier doesn't contain @, resolve email via SECURITY DEFINER RPC (safe with strict RLS)
        if (!trimmedIdentifier.includes('@')) {
            const { data: resolvedEmail, error: lookupError } = await supabase
                .rpc('resolve_login_email', { p_username: trimmedIdentifier });

            if (lookupError || !resolvedEmail) {
                setError('Tên đăng nhập không tồn tại');
                setLoading(false);
                return;
            }

            email = resolvedEmail;
        }

        // Login with email
        const { error: authError } = await supabase.auth.signInWithPassword({
            email,
            password,
        });

        if (authError) {
            setError('Sai email/tên đăng nhập hoặc mật khẩu');
            setLoading(false);
        } else {
            navigate('/dashboard');
        }
    };

    return (
        <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-blue-50 to-indigo-100">
            <div className="bg-white p-8 rounded-2xl shadow-xl w-full max-w-md">
                <div className="text-center mb-8">
                    <h1 className="text-3xl font-bold text-gray-800 mb-2">
                        Đăng nhập
                    </h1>
                    <p className="text-gray-600">{isHkd ? 'Tuổi Ngọc ERP System' : 'VGVINA ERP System'}</p>
                </div>

                <form onSubmit={handleLogin} className="space-y-6">
                    <div>
                        <label className="block text-sm font-medium text-gray-700 mb-2">
                            Tên đăng nhập hoặc Email
                        </label>
                        <input
                            type="text"
                            value={identifier}
                            onChange={(e) => setIdentifier(e.target.value)}
                            className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition-all"
                            placeholder="username hoặc email@example.com"
                            required
                        />
                    </div>

                    <div>
                        <label className="block text-sm font-medium text-gray-700 mb-2">
                            Mật khẩu
                        </label>
                        <input
                            type="password"
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition-all"
                            placeholder="••••••••"
                            required
                        />
                    </div>

                    {error && (
                        <div className="bg-red-50 text-red-600 px-4 py-3 rounded-lg text-sm border border-red-200">
                            {error}
                        </div>
                    )}

                    <button
                        type="submit"
                        disabled={loading}
                        className="w-full bg-blue-600 text-white py-3 rounded-lg font-semibold hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors shadow-lg hover:shadow-xl"
                    >
                        {loading ? 'Đang đăng nhập...' : 'Đăng nhập'}
                    </button>
                </form>

                <p className="text-center mt-6 text-gray-600">
                    Chưa có tài khoản?{' '}
                    <Link to="/register" className="text-blue-600 hover:underline font-semibold">
                        Đăng ký ngay
                    </Link>
                </p>
            </div>
        </div>
    );
}
