import React, { Suspense, useEffect, useRef, useState } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { supabase } from './src/supabaseClient';
import Layout from './components/layout/Layout';
import Login from './pages/Login';
import Register from './pages/Register';
import { BranchProvider, useBranch } from './contexts/BranchContext';
import UserStatusGuard from './components/auth/UserStatusGuard';
import { NotificationProvider } from './contexts/NotificationContext';
import Notification from './components/ui/Notification';
import ErrorBoundary from './components/ui/ErrorBoundary';
import { isHkdSite } from './src/utils/tenant';
import { isAdminUser, hasAnyCreateVoucherPermission, hasAnyReportPermission } from './src/utils/rbac';

const Dashboard = React.lazy(() => import('./pages/Dashboard'));

const IncomeExpense = React.lazy(() => import('./pages/IncomeExpense'));
const Warehouse = React.lazy(() => import('./pages/Warehouse'));
const SalesOrders = React.lazy(() => import('./pages/SalesOrders'));
const Debt = React.lazy(() => import('./pages/Debt'));
const Partners = React.lazy(() => import('./pages/Partners'));
const Users = React.lazy(() => import('./pages/Users'));
const UserProfile = React.lazy(() => import('./pages/UserProfile'));
const Admin = React.lazy(() => import('./pages/Admin'));
const ReportsLanding = React.lazy(() => import('./pages/ReportsLanding'));
const ReportIncomeExpenseCategory = React.lazy(() => import('./pages/ReportIncomeExpenseCategory'));
const ReportIncomeExpensePartner = React.lazy(() => import('./pages/ReportIncomeExpensePartner'));
const ReportDuplicates = React.lazy(() => import('./pages/ReportDuplicates'));
const AdminAccounts = React.lazy(() => import('./pages/AdminAccounts'));
const AdminCategories = React.lazy(() => import('./pages/AdminCategories'));
const AdminProductCategories = React.lazy(() => import('./pages/AdminProductCategories'));
const AdminPartners = React.lazy(() => import('./pages/AdminPartners'));
const AdminAccountDetail = React.lazy(() =>
  import('./pages/AdminAccountDetail').then((m) => ({ default: m.AdminAccountDetail }))
);
const CreateVoucherLanding = React.lazy(() => import('./pages/CreateVoucherLanding'));
const Returns = React.lazy(() => import('./pages/Returns'));
const ReportScrapping = React.lazy(() => import('./pages/ReportScrapping'));
const AdminHistory = React.lazy(() => import('./pages/AdminHistory'));
const AdminRoles = React.lazy(() => import('./pages/AdminRoles'));
const AdminFacilities = React.lazy(() => import('./pages/AdminFacilities'));
const DebtAgingReport = React.lazy(() => import('./pages/DebtAgingReport'));
const DebtWarning = React.lazy(() => import('./pages/DebtWarning'));
const More = React.lazy(() => import('./pages/More'));
const ReportInternalTransfer = React.lazy(() => import('./pages/ReportInternalTransfer'));
const ReportProductSales = React.lazy(() => import('./pages/ReportProductSales'));
const ReportInventorySummary = React.lazy(() => import('./pages/ReportInventorySummary'));
const PartnerStatement = React.lazy(() => import('./pages/PartnerStatement'));

const PageLoader = () => (
  <div className="min-h-[60vh] flex items-center justify-center">
    <div className="text-center">
      <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-[#0066cc] mx-auto mb-3"></div>
      <p className="text-sm text-gray-500">Đang tải trang...</p>
    </div>
  </div>
);

const RequireAdmin = ({ children }: { children: React.ReactElement }) => {
  const { currentUser, loading } = useBranch();

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mx-auto mb-4"></div>
          <p className="text-gray-600">Đang kiểm tra quyền truy cập...</p>
        </div>
      </div>
    );
  }

  if (!currentUser) {
    return <Navigate to="/login" replace />;
  }

  const isAdmin = isAdminUser(currentUser);

  if (!isAdmin) {
    console.warn('[RequireAdmin] Access denied - redirecting to dashboard');
    return <Navigate to="/dashboard" replace />;
  }

  return children;
};

const RequireAnyCreatePermission = ({ children }: { children: React.ReactElement }) => {
  const { currentUser, loading } = useBranch();

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mx-auto mb-4"></div>
          <p className="text-gray-600">Đang kiểm tra quyền truy cập...</p>
        </div>
      </div>
    );
  }

  if (!currentUser) return <Navigate to="/login" replace />;

  if (!hasAnyCreateVoucherPermission(currentUser)) {
    console.warn('[RequireAnyCreatePermission] Access denied - redirecting to dashboard');
    return <Navigate to="/dashboard" replace />;
  }

  return children;
};

// Helper component to protect routes by permission
const RequirePermission = ({ module, action = 'view', children }: { module: string; action?: string; children: React.ReactElement }) => {
  const { currentUser, can, loading } = useBranch();

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mx-auto mb-4"></div>
          <p className="text-gray-600">Đang kiểm tra quyền truy cập...</p>
        </div>
      </div>
    );
  }

  if (!currentUser) return <Navigate to="/login" replace />;

  if (!can(module, action)) {
    console.warn(`[RequirePermission] Access denied for ${module}:${action} - redirecting to dashboard`);
    return <Navigate to="/dashboard" replace />;
  }

  return children;
};

const RequireAnyPermission = ({ modules, action = 'view', children }: { modules: string[]; action?: string; children: React.ReactElement }) => {
  const { currentUser, can, loading } = useBranch();

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mx-auto mb-4"></div>
          <p className="text-gray-600">Đang kiểm tra quyền truy cập...</p>
        </div>
      </div>
    );
  }

  if (!currentUser) return <Navigate to="/login" replace />;

  if (!modules.some((m) => can(m, action))) {
    console.warn(`[RequireAnyPermission] Access denied for [${modules.join(', ')}]:${action} - redirecting to dashboard`);
    return <Navigate to="/dashboard" replace />;
  }

  return children;
};

const RequireAnyReportPermission = ({ children }: { children: React.ReactElement }) => {
  const { currentUser, loading } = useBranch();

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mx-auto mb-4"></div>
          <p className="text-gray-600">Đang kiểm tra quyền truy cập...</p>
        </div>
      </div>
    );
  }

  if (!currentUser) return <Navigate to="/login" replace />;

  if (!hasAnyReportPermission(currentUser)) {
    console.warn('[RequireAnyReportPermission] Access denied - redirecting to dashboard');
    return <Navigate to="/dashboard" replace />;
  }

  return children;
};

const ADMIN_DELEGABLE_MODULES = ['accounts', 'categories', 'partners', 'users', 'facilities', 'audit_logs'];

const RequireAdminOrPermission = ({ module, action = 'view', anyAdminSection = false, children }: { module?: string; action?: string; anyAdminSection?: boolean; children: React.ReactElement }) => {
  const { currentUser, can, loading } = useBranch();

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mx-auto mb-4"></div>
          <p className="text-gray-600">Đang kiểm tra quyền truy cập...</p>
        </div>
      </div>
    );
  }

  if (!currentUser) return <Navigate to="/login" replace />;

  if (isAdminUser(currentUser)) return children;
  if (module && can(module, action)) return children;
  if (anyAdminSection && ADMIN_DELEGABLE_MODULES.some((m) => can(m, m === 'partners' ? 'edit' : 'view'))) {
    return children;
  }

  console.warn('[RequireAdminOrPermission] Access denied - redirecting to dashboard');
  return <Navigate to="/dashboard" replace />;
};

// Protected routes wrapper
const ProtectedRoutes = ({ children }: { children: React.ReactElement }) => {
  const [session, setSession] = useState<any>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (isHkdSite()) {
      const token = localStorage.getItem('hkd_session_token');
      if (token) {
        setSession({ token });
      } else {
        setSession(null);
      }
      setLoading(false);
      return;
    }

    // Check active session
    supabase.auth.getSession().then(({ data: { session } }) => {
      setSession(session);
      setLoading(false);
    });

    // Listen for auth changes
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      setSession(session);
    });

    return () => subscription.unsubscribe();
  }, []);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mx-auto mb-4"></div>
          <p className="text-gray-600">Đang tải...</p>
        </div>
      </div>
    );
  }

  if (!session) {
    return <Navigate to="/login" replace />;
  }

  return children;
};

const VersionWatcher: React.FC = () => {
  const location = useLocation();
  const isCheckingRef = useRef(false);
  const lastCheckAtRef = useRef(0);

  const checkAppVersion = async (force: boolean = false) => {
    const now = Date.now();
    if (isCheckingRef.current) return;
    if (!force && now - lastCheckAtRef.current < 60_000) return;

    isCheckingRef.current = true;
    lastCheckAtRef.current = now;
    try {
      const res = await fetch(`/index.html?t=${now}`, { cache: 'no-store' });
      if (!res.ok) return;
      const html = await res.text();
      const match = html.match(/\/assets\/index-[^"']+\.js/);
      if (!match) return;
      const serverScript = match[0];
      const currentScript = document.querySelector('script[src*="/assets/index-"]')?.getAttribute('src');
      if (currentScript && serverScript && currentScript !== serverScript) {
        console.info('Phát hiện phiên bản mới, tự động tải lại trang...');
        window.location.reload();
      }
    } catch {
      // Bỏ qua lỗi mạng
    } finally {
      isCheckingRef.current = false;
    }
  };

  useEffect(() => {
    const onFocus = () => checkAppVersion(true);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        checkAppVersion(true);
      }
    };

    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    const interval = setInterval(() => checkAppVersion(true), 15 * 60 * 1000);

    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
      clearInterval(interval);
    };
  }, []);

  useEffect(() => {
    checkAppVersion(false);
  }, [location.pathname]);

  return null;
};

const App: React.FC = () => {
  useEffect(() => {
    if (isHkdSite()) {
      document.title = 'Tuổi Ngọc';
      let link = document.querySelector("link[rel~='icon']") as HTMLLinkElement;
      if (!link) {
        link = document.createElement('link');
        link.rel = 'icon';
        document.getElementsByTagName('head')[0].appendChild(link);
      }
      link.href = 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><text y="90" font-size="90">💚</text></svg>';
    } else {
      document.title = 'VGVINA';
      let link = document.querySelector("link[rel~='icon']") as HTMLLinkElement;
      if (link) {
        link.href = '/favicon_vg.jpg';
      }
    }
  }, []);

  return (
    <NotificationProvider>
      <Notification />
      <BrowserRouter>
        <VersionWatcher />
        <ErrorBoundary>
          <Routes>
            {/* Public routes */}
            <Route path="/login" element={<Login />} />
            <Route path="/register" element={<Register />} />

            {/* Protected routes */}
            <Route
              path="/*"
              element={
                <ProtectedRoutes>
                  <BranchProvider>
                    <UserStatusGuard>
                      <Layout>
                        <Suspense fallback={<PageLoader />}>
                          <Routes>
                            <Route path="/" element={<Navigate to="/dashboard" replace />} />
                            <Route path="/dashboard" element={<Dashboard />} />
                            <Route path="/thu-chi" element={<RequirePermission module="financial_transactions"><IncomeExpense /></RequirePermission>} />
                            <Route path="/tao-phieu" element={<RequireAnyCreatePermission><CreateVoucherLanding /></RequireAnyCreatePermission>} />
                            <Route path="/cong-no" element={<RequirePermission module="debt"><Debt /></RequirePermission>} />
                            <Route path="/canh-bao-no" element={<RequirePermission module="debt"><DebtWarning /></RequirePermission>} />
                            <Route path="/doi-tac" element={<RequirePermission module="partners"><Partners /></RequirePermission>} />

                            <Route path="/bao-cao" element={<RequireAnyReportPermission><ReportsLanding /></RequireAnyReportPermission>} />
                            <Route path="/bao-cao/xuat-nhap" element={<RequireAnyPermission modules={['sales_orders', 'purchase_orders', 'reports']}><SalesOrders /></RequireAnyPermission>} />
                            <Route path="/bao-cao/ton-kho" element={<RequirePermission module="inventory"><Warehouse /></RequirePermission>} />
                            <Route path="/bao-cao/ban-hang-hang-hoa" element={<RequireAnyPermission modules={['sales_orders', 'reports']}><ReportProductSales /></RequireAnyPermission>} />
                            <Route path="/bao-cao/xuat-nhap-ton" element={<RequirePermission module="inventory"><ReportInventorySummary /></RequirePermission>} />
                            <Route path="/bao-cao/chuyen-kho" element={<RequirePermission module="inventory"><ReportInternalTransfer /></RequirePermission>} />
                            <Route path="/bao-cao/thu-chi-hang-muc" element={<RequirePermission module="financial_transactions"><ReportIncomeExpenseCategory /></RequirePermission>} />
                            <Route path="/bao-cao/thu-chi-doi-tuong" element={<RequirePermission module="financial_transactions"><ReportIncomeExpensePartner /></RequirePermission>} />
                            <Route path="/bao-cao/trung-lap" element={<RequirePermission module="financial_transactions"><ReportDuplicates /></RequirePermission>} />
                            <Route path="/bao-cao/tra-hang" element={<RequireAnyPermission modules={['sales_orders', 'purchase_orders', 'reports']}><Returns /></RequireAnyPermission>} />
                            <Route path="/bao-cao/so-chi-tiet-cong-no" element={<RequirePermission module="debt"><PartnerStatement /></RequirePermission>} />
                            <Route path="/bao-cao/huy-hang" element={<RequirePermission module="inventory"><ReportScrapping /></RequirePermission>} />
                            <Route path="/bao-cao-cong-no" element={<RequirePermission module="debt"><DebtAgingReport /></RequirePermission>} />

                            <Route path="/profile" element={<UserProfile />} />
                            <Route path="/more" element={<More />} />

                            {/* Application of Admin & Delegated RBAC Protection */}
                            <Route path="/admin" element={<RequireAdminOrPermission anyAdminSection><Admin /></RequireAdminOrPermission>} />
                            <Route path="/admin/tai-khoan" element={<RequireAdminOrPermission module="accounts"><AdminAccounts /></RequireAdminOrPermission>} />
                            <Route path="/admin/tai-khoan/:accountId" element={<RequireAdminOrPermission module="accounts"><AdminAccountDetail /></RequireAdminOrPermission>} />
                            <Route path="/admin/hang-muc" element={<RequireAdminOrPermission module="categories"><AdminCategories /></RequireAdminOrPermission>} />
                            <Route path="/admin/danh-muc-san-pham" element={<RequireAdminOrPermission module="categories"><AdminProductCategories /></RequireAdminOrPermission>} />
                            <Route path="/admin/doi-tuong" element={<RequireAdminOrPermission module="partners" action="edit"><AdminPartners /></RequireAdminOrPermission>} />
                            <Route path="/admin/thanh-vien" element={<RequireAdminOrPermission module="users"><Users /></RequireAdminOrPermission>} />
                            <Route path="/admin/history" element={<RequireAdminOrPermission module="audit_logs"><AdminHistory /></RequireAdminOrPermission>} />
                            <Route path="/admin/roles" element={<RequireAdmin><AdminRoles /></RequireAdmin>} />
                            <Route path="/admin/chi-nhanh" element={<RequireAdminOrPermission module="facilities"><AdminFacilities /></RequireAdminOrPermission>} />

                            <Route path="*" element={<Navigate to="/dashboard" replace />} />
                          </Routes>
                        </Suspense>
                      </Layout>
                    </UserStatusGuard>
                  </BranchProvider>
                </ProtectedRoutes>
              }
            />
          </Routes>
        </ErrorBoundary>
      </BrowserRouter>
    </NotificationProvider>
  );
};

export default App;
