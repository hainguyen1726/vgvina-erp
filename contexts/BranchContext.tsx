import React, { createContext, useState, useContext, useMemo, ReactNode, useEffect } from 'react';
import { facilityService, Facility } from '../src/services/facilityService';
import { supabase } from '../src/supabaseClient';
import { userService } from '../src/services/userService';
import { User } from '../types';
import { isHkdSite } from '../src/utils/tenant';
import { hasPermission, isAdminUser, isManagerUser } from '../src/utils/rbac';
import { selectBestMatchedUser } from '../src/utils/orderAndAuthCore';

interface CurrentUser {
  id: number;
  username?: string;
  name: string;
  role: string;
  legacy_role?: string;
  status?: string;
  role_id?: string | null;
  branch: string;
  facility_id?: string; // New: Current user's primary facility ID
  assigned_facilities?: Array<{ id: string; name: string; is_primary: boolean }>; // All assigned facilities
  avatar: string;
  email?: string;
  phone?: string;
  is_admin?: boolean;
  permissions?: Array<{ module: string; action: string }>;
}

interface BranchContextType {
  selectedBranch: string;
  selectedFacilityId: string | null; // New: Facility ID for filtering
  setSelectedBranch: (branch: string) => void;
  availableBranches: string[];
  facilities: Facility[];
  currentUser: CurrentUser | null;
  loading: boolean;
  can: (module: string, action: string) => boolean;
}

const BranchContext = createContext<BranchContextType | undefined>(undefined);

export const BranchProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [facilities, setFacilities] = useState<Facility[]>([]);
  const [currentUser, setCurrentUser] = useState<CurrentUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedBranch, setSelectedBranch] = useState<string>('Tất cả chi nhánh');
  const [selectedFacilityId, setSelectedFacilityId] = useState<string | null>(null);

  // Add 'Quản trị viên' and other localized roles
  const allAccessRoles = ['Admin', 'admin', 'Quản trị viên', 'Kế toán HO', 'Ban Lãnh đạo'];

  useEffect(() => {
    fetchData();

    if (isHkdSite()) {
      let lastVerifiedAt = Date.now();
      let verifying = false;

      const checkHkdSessionHeartbeat = async () => {
        if (verifying) return;
        const now = Date.now();
        if (now - lastVerifiedAt < 30_000) return;
        const token = localStorage.getItem('hkd_session_token');
        if (!token) {
          setCurrentUser(null);
          return;
        }
        verifying = true;
        lastVerifiedAt = now;
        try {
          const { data: sessionUser, error: sessionError } = await supabase
            .rpc('verify_hkd_session', { p_token: token });
          if (sessionError || !sessionUser || (sessionUser as any).error) {
            localStorage.removeItem('hkd_session_token');
            localStorage.removeItem('hkd_user');
            setCurrentUser(null);
            if (window.location.pathname !== '/login') {
              window.location.href = '/login';
            }
          }
        } catch {
          // Ignore transient network errors so offline hiccups do not force logout
        } finally {
          verifying = false;
        }
      };

      const onFocus = () => checkHkdSessionHeartbeat();
      const onVisibility = () => {
        if (document.visibilityState === 'visible') {
          checkHkdSessionHeartbeat();
        }
      };
      window.addEventListener('focus', onFocus);
      document.addEventListener('visibilitychange', onVisibility);
      const interval = setInterval(checkHkdSessionHeartbeat, 2 * 60 * 1000);

      return () => {
        window.removeEventListener('focus', onFocus);
        document.removeEventListener('visibilitychange', onVisibility);
        clearInterval(interval);
      };
    }

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT') {
        setCurrentUser(null);
      } else if (event === 'SIGNED_IN' || event === 'USER_UPDATED') {
        fetchData();
      }
    });

    return () => subscription.unsubscribe();
  }, []);

  const fetchData = async () => {
    try {
      console.log('[BranchContext] Starting fetchData...');
      const facilitiesData = await facilityService.getFacilities();
      console.log('[BranchContext] Facilities fetched:', facilitiesData?.length || 0);
      setFacilities(facilitiesData);

      const isHkd = isHkdSite();

      // Explicit safe column list — NEVER select password_hash
      const baseQuery = supabase
        .from('vgvina_users')
        .select(`
          id,
          username,
          full_name,
          email,
          phone_number,
          role,
          role_id,
          status,
          role_details:vgvina_users_role_id_fkey (
              id,
              name,
              display_name,
              is_admin,
              permissions:vgvina_role_permissions (
                  permission:vgvina_permissions (
                      module,
                      action
                  )
              )
          ),
          facilities:vgvina_user_facilities (
              is_primary,
              facility_id,
              facility:vgvina_facilities (
                  name
              )
          )
        `);

      let matchedUser: any = null;
      let userError: any = null;

      if (isHkd) {
        const token = localStorage.getItem('hkd_session_token');
        if (!token) {
          setCurrentUser(null);
          setLoading(false);
          return;
        }

        const { data: sessionUser, error: sessionError } = await supabase
          .rpc('verify_hkd_session', { p_token: token });

        if (sessionError || !sessionUser || (sessionUser as any).error) {
          localStorage.removeItem('hkd_session_token');
          localStorage.removeItem('hkd_user');
          setCurrentUser(null);
          setLoading(false);
          return;
        }

        const verifiedId = (sessionUser as any).id;
        const { data, error } = await baseQuery
          .eq('id', verifiedId)
          .maybeSingle();

        matchedUser = data;
        userError = error;
      } else {
        const { data: { user: authUser } } = await supabase.auth.getUser();

        if (authUser) {
          const filterParts = [];
          if (authUser.email) {
            const escapedEmail = authUser.email.trim().replace(/[%_]/g, '\\$&');
            filterParts.push(`email.ilike.${escapedEmail}`);
          }
          if (authUser.phone) {
            filterParts.push(`phone_number.eq.${authUser.phone.trim()}`);
          }

          if (filterParts.length === 0) {
            setCurrentUser(null);
            setLoading(false);
            return;
          }

          const { data, error } = await baseQuery
            .or(filterParts.join(','))
            .limit(10);

          matchedUser = selectBestMatchedUser(data as any[], authUser.email, authUser.phone);
          userError = error;
        }
      }

      if (userError) {
        console.error('[BranchContext] Error fetching user profile:', userError);
      }

      if (matchedUser) {
        const roleName = matchedUser.role_details?.display_name ||
          matchedUser.role_details?.name ||
          matchedUser.role ||
          'User';

        const isAdmin = isAdminUser({
          is_admin: matchedUser.role_details?.is_admin === true,
          role: roleName,
          legacy_role: matchedUser.role,
        });

        const canSeeAllBranches = isManagerUser({
          is_admin: isAdmin,
          role: roleName,
          legacy_role: matchedUser.role,
        });

        const rawFacilities = (matchedUser.facilities as any[]) || [];
        const assignedFacilities = rawFacilities
          .filter(f => f.facility_id && f.facility?.name)
          .map(f => ({
            id: f.facility_id as string,
            name: f.facility.name as string,
            is_primary: !!f.is_primary,
          }))
          .sort((a, b) => Number(b.is_primary) - Number(a.is_primary));

        const primaryFacility = assignedFacilities.find(f => f.is_primary) || assignedFacilities[0];
        const facilityName = primaryFacility?.name || (canSeeAllBranches ? 'Tất cả chi nhánh' : 'Chưa gán');
        const facilityId = primaryFacility?.id;

        setCurrentUser({
          id: Number(matchedUser.id),
          username: matchedUser.username,
          name: matchedUser.full_name,
          role: roleName,
          legacy_role: matchedUser.role,
          status: matchedUser.status,
          role_id: matchedUser.role_id,
          branch: facilityName,
          facility_id: facilityId,
          assigned_facilities: assignedFacilities,
          avatar: 'https://ui-avatars.com/api/?name=' + encodeURIComponent(matchedUser.full_name || 'User'),
          email: matchedUser.email,
          phone: matchedUser.phone_number,
          is_admin: isAdmin,
          permissions: (matchedUser.role_details as any)?.permissions?.map((p: any) => ({
            module: p.permission?.module,
            action: p.permission?.action
          })).filter((p: any) => p.module && p.action) || []
        });

        if (!canSeeAllBranches && facilityId) {
          setSelectedBranch(facilityName);
          setSelectedFacilityId(facilityId);
        }
      } else {
        // Fail-closed: NEVER elevate an unmatched user to Admin
        console.warn('[BranchContext] Matched user is null — failing closed');
        setCurrentUser(null);
      }
    } catch (error) {
      console.error('[BranchContext] Error fetching data:', error);
    } finally {
      console.log('[BranchContext] Setting loading to false');
      setLoading(false);
    }
  };

  const availableBranches = useMemo(() => {
    if (!currentUser || loading) return ['Tất cả chi nhánh'];

    // Check manager/admin multi-branch access
    const canSeeAll = isManagerUser(currentUser) || allAccessRoles.includes(currentUser.role);
    const branchNames = facilities.map(f => f.name);

    if (canSeeAll) {
      return ['Tất cả chi nhánh', ...branchNames];
    }

    // Non-admin: show all facilities the user has been assigned to (one-by-one switch).
    // We intentionally don't offer "Tất cả chi nhánh" here because most pages filter
    // by a single facility_id; aggregating across multiple assignments would require
    // wider plumbing and isn't needed for current use cases.
    const assigned = currentUser.assigned_facilities || [];
    if (assigned.length === 0) return [currentUser.branch];
    return assigned.map(f => f.name);
  }, [currentUser, facilities, loading]);

  // Update selectedBranch when availableBranches changes
  useEffect(() => {
    if (availableBranches.length > 0) {
      const isCurrentSelectedValid = availableBranches.includes(selectedBranch);
      if (!isCurrentSelectedValid) {
        setSelectedBranch(availableBranches[0]);
      }
    }
  }, [availableBranches]);

  // Sync selectedFacilityId with selectedBranch
  useEffect(() => {
    const canSeeAll = isManagerUser(currentUser);
    if (selectedBranch === 'Tất cả chi nhánh') {
      if (currentUser?.facility_id && !canSeeAll) {
        setSelectedFacilityId(currentUser.facility_id);
      } else {
        setSelectedFacilityId(null);
      }
    } else {
      const facility = facilities.find(f => f.name === selectedBranch);
      if (facility) {
        setSelectedFacilityId(facility.id || null);
      } else if (currentUser?.facility_id && !canSeeAll) {
        // If the name lookup fails, keep the authenticated user's primary facility.
        setSelectedFacilityId(currentUser.facility_id);
      }
    }
  }, [selectedBranch, facilities, currentUser]);

  const can = (module: string, action: string): boolean => {
    return hasPermission(currentUser, module, action);
  };

  const value = {
    selectedBranch,
    selectedFacilityId,
    setSelectedBranch,
    availableBranches,
    facilities,
    currentUser,
    loading,
    can
  };

  return (
    <BranchContext.Provider value={value}>
      {children}
    </BranchContext.Provider>
  );
};

export const useBranch = (): BranchContextType => {
  const context = useContext(BranchContext);
  if (context === undefined) {
    throw new Error('useBranch must be used within a BranchProvider');
  }
  return context;
};
