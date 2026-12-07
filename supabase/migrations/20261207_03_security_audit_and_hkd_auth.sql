-- =============================================================================
-- MIGRATION 03: Audit Sanitization, Admin RPC Hardening, Public Login/Register RPCs
--               & HKD Bcrypt Credentials + Server-Side Session Tokens
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Sanitize audit_log_changes() in public & hkd (strip password_hash)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.audit_log_changes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth', 'extensions'
AS $function$
DECLARE
    v_user_id BIGINT;
    v_user_email TEXT;
    v_old_json JSONB;
    v_new_json JSONB;
BEGIN
    IF auth.uid() IS NOT NULL THEN
        SELECT email INTO v_user_email FROM auth.users WHERE id = auth.uid();
        IF v_user_email IS NOT NULL THEN
            SELECT id INTO v_user_id FROM public.vgvina_users WHERE lower(email) = lower(v_user_email) LIMIT 1;
        END IF;
    END IF;

    IF TG_OP IN ('DELETE', 'UPDATE') THEN
        v_old_json := to_jsonb(OLD) - 'password_hash';
    END IF;
    IF TG_OP IN ('INSERT', 'UPDATE') THEN
        v_new_json := to_jsonb(NEW) - 'password_hash';
    END IF;

    IF (TG_OP = 'DELETE') THEN
        INSERT INTO public.vgvina_audit_logs (
            table_name, record_id, action, old_values, new_values, user_id
        ) VALUES (
            TG_TABLE_NAME, OLD.id::TEXT, 'DELETE', v_old_json, NULL, v_user_id
        );
        RETURN OLD;
    ELSIF (TG_OP = 'UPDATE') THEN
        INSERT INTO public.vgvina_audit_logs (
            table_name, record_id, action, old_values, new_values, user_id
        ) VALUES (
            TG_TABLE_NAME, NEW.id::TEXT, 'UPDATE', v_old_json, v_new_json, v_user_id
        );
        RETURN NEW;
    ELSIF (TG_OP = 'INSERT') THEN
        INSERT INTO public.vgvina_audit_logs (
            table_name, record_id, action, old_values, new_values, user_id
        ) VALUES (
            TG_TABLE_NAME, NEW.id::TEXT, 'CREATE', NULL, v_new_json, v_user_id
        );
        RETURN NEW;
    END IF;
    RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION hkd.audit_log_changes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'hkd', 'public', 'auth', 'extensions'
AS $function$
DECLARE
    v_user_id BIGINT;
    v_user_email TEXT;
    v_old_json JSONB;
    v_new_json JSONB;
BEGIN
    IF auth.uid() IS NOT NULL THEN
        SELECT email INTO v_user_email FROM auth.users WHERE id = auth.uid();
        IF v_user_email IS NOT NULL THEN
            SELECT id INTO v_user_id FROM hkd.vgvina_users WHERE lower(email) = lower(v_user_email) LIMIT 1;
        END IF;
    END IF;

    IF TG_OP IN ('DELETE', 'UPDATE') THEN
        v_old_json := to_jsonb(OLD) - 'password_hash';
    END IF;
    IF TG_OP IN ('INSERT', 'UPDATE') THEN
        v_new_json := to_jsonb(NEW) - 'password_hash';
    END IF;

    IF (TG_OP = 'DELETE') THEN
        INSERT INTO hkd.vgvina_audit_logs (
            table_name, record_id, action, old_values, new_values, user_id
        ) VALUES (
            TG_TABLE_NAME, OLD.id::TEXT, 'DELETE', v_old_json, NULL, v_user_id
        );
        RETURN OLD;
    ELSIF (TG_OP = 'UPDATE') THEN
        INSERT INTO hkd.vgvina_audit_logs (
            table_name, record_id, action, old_values, new_values, user_id
        ) VALUES (
            TG_TABLE_NAME, NEW.id::TEXT, 'UPDATE', v_old_json, v_new_json, v_user_id
        );
        RETURN NEW;
    ELSIF (TG_OP = 'INSERT') THEN
        INSERT INTO hkd.vgvina_audit_logs (
            table_name, record_id, action, old_values, new_values, user_id
        ) VALUES (
            TG_TABLE_NAME, NEW.id::TEXT, 'CREATE', NULL, v_new_json, v_user_id
        );
        RETURN NEW;
    END IF;
    RETURN NULL;
END;
$function$;

-- Scrub historical password_hash keys from audit_logs & public.vgvina_users
UPDATE public.vgvina_audit_logs
SET
    old_values = CASE WHEN old_values IS NOT NULL THEN old_values - 'password_hash' ELSE NULL END,
    new_values = CASE WHEN new_values IS NOT NULL THEN new_values - 'password_hash' ELSE NULL END
WHERE table_name = 'vgvina_users'
  AND (
      (old_values IS NOT NULL AND old_values ? 'password_hash')
      OR (new_values IS NOT NULL AND new_values ? 'password_hash')
  );

UPDATE public.vgvina_users
SET password_hash = NULL
WHERE password_hash IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 2. Harden admin_delete_user() in public & hkd (block NULL executor unless service_role)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_delete_user(target_user_id bigint)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth', 'extensions'
AS $function$
DECLARE
  current_executor_email TEXT;
  target_email TEXT;
  v_is_admin BOOLEAN;
BEGIN
  IF current_setting('role', true) <> 'service_role' THEN
    SELECT u.email INTO current_executor_email
    FROM auth.users u WHERE u.id = auth.uid();

    IF current_executor_email IS NULL THEN
      RAISE EXCEPTION 'Access denied. Unauthenticated caller.';
    END IF;

    SELECT EXISTS (
      SELECT 1
      FROM public.vgvina_users vu
      LEFT JOIN public.vgvina_roles r ON r.id = vu.role_id
      WHERE lower(vu.email) = lower(current_executor_email)
        AND vu.status IN ('Active', 'Đang làm việc')
        AND (
          LOWER(COALESCE(vu.role, '')) IN ('admin', 'quản trị viên')
          OR r.is_admin = TRUE
        )
    ) INTO v_is_admin;

    IF NOT COALESCE(v_is_admin, FALSE) THEN
      RAISE EXCEPTION 'Access denied. Executor % is not an active admin.', current_executor_email;
    END IF;
  END IF;

  SELECT email INTO target_email
  FROM public.vgvina_users
  WHERE id = target_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Thành viên ID % không tồn tại.', target_user_id;
  END IF;

  UPDATE public.vgvina_audit_logs SET user_id = NULL WHERE user_id = target_user_id;
  UPDATE public.vgvina_sales_orders SET assigned_user_id = NULL WHERE assigned_user_id = target_user_id;
  UPDATE public.vgvina_purchase_orders SET assigned_user_id = NULL WHERE assigned_user_id = target_user_id;
  UPDATE public.vgvina_internal_transfers SET assigned_user_id = NULL WHERE assigned_user_id = target_user_id;
  UPDATE public.vgvina_scrapping_vouchers SET assigned_user_id = NULL WHERE assigned_user_id = target_user_id;
  UPDATE public.vgvina_financial_transactions SET employee_id = NULL WHERE employee_id = target_user_id;
  UPDATE public.vgvina_debt_transactions SET assigned_user_id = NULL WHERE assigned_user_id = target_user_id;
  UPDATE public.vgvina_partners SET assigned_user_id = NULL WHERE assigned_user_id = target_user_id;

  UPDATE public.vgvina_partner_transfers SET from_user_id = NULL WHERE from_user_id = target_user_id;
  UPDATE public.vgvina_partner_transfers SET to_user_id = NULL WHERE to_user_id = target_user_id;
  UPDATE public.vgvina_partner_transfers SET created_by = NULL WHERE created_by = target_user_id;

  DELETE FROM public.vgvina_user_facilities WHERE user_id = target_user_id;
  DELETE FROM public.vgvina_partner_users WHERE user_id = target_user_id;
  DELETE FROM public.vgvina_transaction_assignees WHERE employee_id = target_user_id;
  DELETE FROM public.vgvina_sales_order_assignees WHERE employee_id = target_user_id;
  DELETE FROM public.vgvina_purchase_order_assignees WHERE employee_id = target_user_id;
  DELETE FROM public.vgvina_internal_transfer_assignees WHERE employee_id = target_user_id;
  DELETE FROM public.vgvina_scrapping_assignees WHERE employee_id = target_user_id;
  DELETE FROM public.vgvina_return_assignees WHERE employee_id = target_user_id;
  DELETE FROM public.vgvina_debt_assignees WHERE employee_id = target_user_id;

  IF target_email IS NOT NULL AND target_email <> '' THEN
    DELETE FROM auth.users WHERE lower(email) = lower(target_email);
  END IF;

  DELETE FROM public.vgvina_users WHERE id = target_user_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_delete_user(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_delete_user(bigint) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION hkd.admin_delete_user(target_user_id bigint)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'hkd', 'public', 'auth', 'extensions'
AS $function$
DECLARE
  current_executor_email TEXT;
  v_is_admin BOOLEAN;
BEGIN
  IF current_setting('role', true) <> 'service_role' THEN
    SELECT email INTO current_executor_email FROM auth.users WHERE id = auth.uid();
    IF current_executor_email IS NULL THEN
      RAISE EXCEPTION 'Access denied. Unauthenticated caller.';
    END IF;

    SELECT EXISTS (
      SELECT 1
      FROM hkd.vgvina_users vu
      LEFT JOIN hkd.vgvina_roles r ON r.id = vu.role_id
      WHERE lower(vu.email) = lower(current_executor_email)
        AND vu.status IN ('Active', 'Đang làm việc')
        AND (LOWER(COALESCE(vu.role, '')) IN ('admin', 'quản trị viên') OR r.is_admin = TRUE)
    ) INTO v_is_admin;

    IF NOT COALESCE(v_is_admin, FALSE) THEN
      RAISE EXCEPTION 'Access denied.';
    END IF;
  END IF;

  UPDATE hkd.vgvina_audit_logs SET user_id = NULL WHERE user_id = target_user_id;
  UPDATE hkd.vgvina_sales_orders SET assigned_user_id = NULL WHERE assigned_user_id = target_user_id;
  UPDATE hkd.vgvina_purchase_orders SET assigned_user_id = NULL WHERE assigned_user_id = target_user_id;
  UPDATE hkd.vgvina_internal_transfers SET assigned_user_id = NULL WHERE assigned_user_id = target_user_id;
  UPDATE hkd.vgvina_scrapping_vouchers SET assigned_user_id = NULL WHERE assigned_user_id = target_user_id;
  UPDATE hkd.vgvina_financial_transactions SET employee_id = NULL WHERE employee_id = target_user_id;
  UPDATE hkd.vgvina_debt_transactions SET assigned_user_id = NULL WHERE assigned_user_id = target_user_id;
  UPDATE hkd.vgvina_partners SET assigned_user_id = NULL WHERE assigned_user_id = target_user_id;

  DELETE FROM hkd.vgvina_user_facilities WHERE user_id = target_user_id;
  DELETE FROM hkd.vgvina_users WHERE id = target_user_id;
END;
$function$;

REVOKE ALL ON FUNCTION hkd.admin_delete_user(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION hkd.admin_delete_user(bigint) TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. Public login / registration helper RPCs (work safely even with strict RLS)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.resolve_login_email(p_username TEXT)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_email TEXT;
BEGIN
    IF p_username IS NULL OR btrim(p_username) = '' THEN
        RETURN NULL;
    END IF;

    SELECT email INTO v_email
    FROM public.vgvina_users
    WHERE lower(username) = lower(btrim(p_username))
    LIMIT 1;

    RETURN v_email;
END;
$$;
GRANT EXECUTE ON FUNCTION public.resolve_login_email(TEXT) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.check_username_available(p_username TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
    IF p_username IS NULL OR btrim(p_username) = '' THEN
        RETURN FALSE;
    END IF;
    RETURN NOT EXISTS (
        SELECT 1 FROM public.vgvina_users WHERE lower(username) = lower(btrim(p_username))
    );
END;
$$;
GRANT EXECUTE ON FUNCTION public.check_username_available(TEXT) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.register_pending_user(
    p_username TEXT,
    p_email TEXT,
    p_full_name TEXT,
    p_phone TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth'
AS $$
BEGIN
    IF p_email IS NULL OR btrim(p_email) = '' OR p_username IS NULL OR btrim(p_username) = '' THEN
        RAISE EXCEPTION 'Thiếu thông tin đăng ký.';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM auth.users WHERE lower(email) = lower(btrim(p_email))) THEN
        RAISE EXCEPTION 'Email chưa được khởi tạo trong hệ thống xác thực.';
    END IF;

    IF EXISTS (SELECT 1 FROM public.vgvina_users WHERE lower(email) = lower(btrim(p_email)) OR lower(username) = lower(btrim(p_username))) THEN
        RAISE EXCEPTION 'Tên đăng nhập hoặc email đã tồn tại.';
    END IF;

    INSERT INTO public.vgvina_users (username, email, full_name, phone_number, role, role_id, status)
    VALUES (btrim(p_username), btrim(p_email), btrim(p_full_name), btrim(p_phone), 'Guest', NULL, 'Pending');
END;
$$;
GRANT EXECUTE ON FUNCTION public.register_pending_user(TEXT, TEXT, TEXT, TEXT) TO anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 4. HKD Private Credentials (Bcrypt) & Server-Side Session Tokens
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS hkd.vgvina_user_credentials (
    user_id BIGINT PRIMARY KEY REFERENCES hkd.vgvina_users(id) ON DELETE CASCADE,
    password_hash TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
REVOKE ALL ON hkd.vgvina_user_credentials FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS hkd.vgvina_sessions (
    token TEXT PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES hkd.vgvina_users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_hkd_sessions_user_id ON hkd.vgvina_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_hkd_sessions_expires_at ON hkd.vgvina_sessions(expires_at);
REVOKE ALL ON hkd.vgvina_sessions FROM PUBLIC, anon, authenticated;

-- Migrate existing HKD passwords into bcrypt credentials (preserve already-bcrypt hashes if any)
INSERT INTO hkd.vgvina_user_credentials (user_id, password_hash)
SELECT
    id,
    CASE
        WHEN password_hash LIKE '$2a$%' OR password_hash LIKE '$2b$%' OR password_hash LIKE '$2y$%'
        THEN password_hash
        ELSE extensions.crypt(password_hash, extensions.gen_salt('bf', 10))
    END
FROM hkd.vgvina_users
WHERE password_hash IS NOT NULL AND password_hash <> ''
ON CONFLICT (user_id) DO NOTHING;

-- Erase plaintext passwords from readable hkd.vgvina_users
UPDATE hkd.vgvina_users SET password_hash = NULL WHERE password_hash IS NOT NULL;

CREATE OR REPLACE FUNCTION hkd.verify_hkd_login(p_username TEXT, p_password TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'hkd', 'public', 'extensions'
AS $$
DECLARE
    v_user RECORD;
    v_cred RECORD;
    v_token TEXT;
BEGIN
    IF p_username IS NULL OR p_password IS NULL OR btrim(p_username) = '' THEN
        RETURN jsonb_build_object('error', 'Vui lòng nhập đầy đủ tên đăng nhập và mật khẩu');
    END IF;

    SELECT id, username, email, full_name, role, role_id, status
    INTO v_user
    FROM hkd.vgvina_users
    WHERE lower(username) = lower(btrim(p_username))
    LIMIT 1;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('error', 'Tên đăng nhập không tồn tại');
    END IF;

    SELECT password_hash INTO v_cred
    FROM hkd.vgvina_user_credentials
    WHERE user_id = v_user.id;

    IF NOT FOUND OR v_cred.password_hash IS NULL OR extensions.crypt(p_password, v_cred.password_hash) <> v_cred.password_hash THEN
        RETURN jsonb_build_object('error', 'Sai mật khẩu');
    END IF;

    IF COALESCE(v_user.status, '') IN ('Inactive', 'Đã nghỉ việc') THEN
        RETURN jsonb_build_object('error', 'Tài khoản đã bị khóa hoặc ngừng hoạt động');
    END IF;

    -- Prune expired sessions and issue a fresh 32-byte random token (7 days)
    DELETE FROM hkd.vgvina_sessions WHERE expires_at < now();
    v_token := encode(extensions.gen_random_bytes(32), 'hex');

    INSERT INTO hkd.vgvina_sessions (token, user_id, expires_at)
    VALUES (v_token, v_user.id, now() + interval '7 days');

    RETURN jsonb_build_object(
        'token', v_token,
        'user', jsonb_build_object(
            'id', v_user.id,
            'username', v_user.username,
            'email', v_user.email,
            'full_name', v_user.full_name,
            'role', v_user.role,
            'role_id', v_user.role_id,
            'status', v_user.status
        )
    );
END;
$$;
GRANT EXECUTE ON FUNCTION hkd.verify_hkd_login(TEXT, TEXT) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION hkd.verify_hkd_session(p_token TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'hkd', 'public'
AS $$
DECLARE
    v_user RECORD;
BEGIN
    IF p_token IS NULL OR btrim(p_token) = '' THEN
        RETURN jsonb_build_object('error', 'Missing session token');
    END IF;

    SELECT u.id, u.username, u.email, u.full_name, u.phone_number, u.role, u.role_id, u.status
    INTO v_user
    FROM hkd.vgvina_sessions s
    JOIN hkd.vgvina_users u ON u.id = s.user_id
    WHERE s.token = p_token
      AND s.expires_at > now()
    LIMIT 1;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('error', 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn');
    END IF;

    RETURN jsonb_build_object(
        'id', v_user.id,
        'username', v_user.username,
        'email', v_user.email,
        'full_name', v_user.full_name,
        'phone_number', v_user.phone_number,
        'role', v_user.role,
        'role_id', v_user.role_id,
        'status', v_user.status
    );
END;
$$;
GRANT EXECUTE ON FUNCTION hkd.verify_hkd_session(TEXT) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION hkd.logout_hkd_session(p_token TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'hkd'
AS $$
BEGIN
    IF p_token IS NOT NULL AND btrim(p_token) <> '' THEN
        DELETE FROM hkd.vgvina_sessions WHERE token = p_token;
    END IF;
END;
$$;
GRANT EXECUTE ON FUNCTION hkd.logout_hkd_session(TEXT) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION hkd.set_hkd_user_password(
    p_token TEXT,
    p_target_user_id BIGINT,
    p_new_password TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'hkd', 'public', 'extensions'
AS $$
DECLARE
    v_caller RECORD;
    v_is_admin BOOLEAN;
BEGIN
    IF p_new_password IS NULL OR length(p_new_password) < 6 THEN
        RAISE EXCEPTION 'Mật khẩu phải có ít nhất 6 ký tự.';
    END IF;

    IF current_setting('role', true) <> 'service_role' THEN
        SELECT u.id, u.role, u.status, COALESCE(r.is_admin, FALSE) AS role_is_admin
        INTO v_caller
        FROM hkd.vgvina_sessions s
        JOIN hkd.vgvina_users u ON u.id = s.user_id
        LEFT JOIN hkd.vgvina_roles r ON r.id = u.role_id
        WHERE s.token = p_token AND s.expires_at > now()
        LIMIT 1;

        IF NOT FOUND OR v_caller.status NOT IN ('Active', 'Đang làm việc') THEN
            RAISE EXCEPTION 'Phiên đăng nhập không hợp lệ.';
        END IF;

        v_is_admin := v_caller.role_is_admin OR LOWER(COALESCE(v_caller.role, '')) IN ('admin', 'quản trị viên');
        IF NOT v_is_admin AND v_caller.id <> p_target_user_id THEN
            RAISE EXCEPTION 'Bạn không có quyền đổi mật khẩu tài khoản này.';
        END IF;
    END IF;

    INSERT INTO hkd.vgvina_user_credentials (user_id, password_hash, updated_at)
    VALUES (p_target_user_id, extensions.crypt(p_new_password, extensions.gen_salt('bf', 10)), now())
    ON CONFLICT (user_id) DO UPDATE
    SET password_hash = EXCLUDED.password_hash, updated_at = now();
END;
$$;
GRANT EXECUTE ON FUNCTION hkd.set_hkd_user_password(TEXT, BIGINT, TEXT) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION hkd.change_hkd_own_password(
    p_token TEXT,
    p_old_password TEXT,
    p_new_password TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'hkd', 'public', 'extensions'
AS $$
DECLARE
    v_user_id BIGINT;
    v_hash TEXT;
BEGIN
    IF p_new_password IS NULL OR length(p_new_password) < 6 THEN
        RAISE EXCEPTION 'Mật khẩu mới phải có ít nhất 6 ký tự.';
    END IF;

    SELECT s.user_id INTO v_user_id
    FROM hkd.vgvina_sessions s
    JOIN hkd.vgvina_users u ON u.id = s.user_id
    WHERE s.token = p_token AND s.expires_at > now() AND u.status IN ('Active', 'Đang làm việc')
    LIMIT 1;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Phiên đăng nhập không hợp lệ.';
    END IF;

    SELECT password_hash INTO v_hash
    FROM hkd.vgvina_user_credentials
    WHERE user_id = v_user_id;

    IF NOT FOUND OR extensions.crypt(p_old_password, v_hash) <> v_hash THEN
        RAISE EXCEPTION 'Mật khẩu cũ không chính xác.';
    END IF;

    UPDATE hkd.vgvina_user_credentials
    SET password_hash = extensions.crypt(p_new_password, extensions.gen_salt('bf', 10)),
        updated_at = now()
    WHERE user_id = v_user_id;
END;
$$;
GRANT EXECUTE ON FUNCTION hkd.change_hkd_own_password(TEXT, TEXT, TEXT) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION hkd.register_hkd_user(
    p_username TEXT,
    p_email TEXT,
    p_full_name TEXT,
    p_phone TEXT,
    p_password TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'hkd', 'public', 'extensions'
AS $$
DECLARE
    v_new_id BIGINT;
BEGIN
    IF p_username IS NULL OR btrim(p_username) = '' THEN
        RETURN jsonb_build_object('error', 'Vui lòng nhập tên đăng nhập');
    END IF;
    IF p_password IS NULL OR length(p_password) < 6 THEN
        RETURN jsonb_build_object('error', 'Mật khẩu phải có ít nhất 6 ký tự');
    END IF;

    IF EXISTS (SELECT 1 FROM hkd.vgvina_users WHERE lower(username) = lower(btrim(p_username))) THEN
        RETURN jsonb_build_object('error', 'Tên đăng nhập đã tồn tại');
    END IF;

    INSERT INTO hkd.vgvina_users (username, email, full_name, phone_number, role, role_id, status, password_hash)
    VALUES (btrim(p_username), btrim(p_email), btrim(p_full_name), btrim(p_phone), 'Guest', NULL, 'Pending', NULL)
    RETURNING id INTO v_new_id;

    INSERT INTO hkd.vgvina_user_credentials (user_id, password_hash)
    VALUES (v_new_id, extensions.crypt(p_password, extensions.gen_salt('bf', 10)));

    RETURN jsonb_build_object('id', v_new_id, 'status', 'Pending');
END;
$$;
GRANT EXECUTE ON FUNCTION hkd.register_hkd_user(TEXT, TEXT, TEXT, TEXT, TEXT) TO anon, authenticated, service_role;

COMMIT;
NOTIFY pgrst, 'reload schema';
