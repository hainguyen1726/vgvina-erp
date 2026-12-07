# 📘 LỊCH SỬ SỬA LỖI & BÀI HỌC KỸ THUẬT BẤT BIẾN — VGVINA-ERP & HKD TUỔI NGỌC

> [!IMPORTANT]
> **QUY TẮC BẮT BUỘC ĐỐI VỚI MỌI AI AGENT (ANTIGRAVITY LOCAL & HERMES VPS) VÀ LẬP TRÌNH VIÊN:**
> Trước khi thực hiện **BẤT KỲ** chỉnh sửa code, giao diện, báo cáo, phân quyền hay migration cơ sở dữ liệu nào trên dự án này, bạn **BẮT BUỘC PHẢI ĐỌC FILE NÀY** và đối chiếu đầy đủ **Checklist Trước Khi Sửa Đổi** ở Mục 1. Sau khi hoàn thành một đợt nâng cấp hoặc sửa lỗi quan trọng mới, phải cập nhật bổ sung vào Mục 3 của tài liệu này.

---

## 1. 🔴 CHECKLIST BẮT BUỘC TRƯỚC MỌI THAY ĐỔI (PRE-CHANGE GATE)

Trước khi viết hoặc sửa bất kỳ dòng code/SQL nào, hãy tự kiểm tra đủ 8 câu hỏi sau:

1. **Kiểu dữ liệu ID (`BIGINT` vs `UUID`):** Cột đang truy vấn/ghi là ID người dùng (`vgvina_users.id`, `assigned_user_id`, `employee_id`, `user_id` → **`BIGINT`**, dùng `toNullableBigIntId` / `extractAssigneeIds`) hay ID thực thể khác (`facility_id`, `partner_id`, `account_id`, `product_id`, `order_id`, `role_id` → **`UUID`**, dùng `toNullableUuid`)?
2. **Đa Tenant (`public` vs `hkd`):** Thay đổi này có chạy đúng trên cả **`baocao.vgvina.com`** (`public` schema, Supabase GoTrue JWT) lẫn **`hkd.vgvina.com`** ("Tuổi Ngọc", `hkd` schema, `hkd_session_token` + header `x-hkd-token` + `isHkdSite()`) không?
3. **Phân trang & Chunking PostgREST:** Truy vấn bảng lớn có dùng `fetchAllRows` (vượt trần `1.000` dòng của PostgREST) chưa? Truy vấn `.in(col, ids)` có dùng `fetchInChunks` (`150` IDs/chunk) để chống tràn URL `HTTP 400/414` chưa? Đã kiểm tra `{ error }` bằng `assertNoDbError` chưa?
4. **Bất biến Kế toán & Công nợ:** Có tách biệt tuyệt đối **Tài khoản nợ ảo (`TK KN`, `TK Nợ NCC`)** khỏi **Quỹ tiền thực** không? Có bảo toàn `initial_balance` của tài khoản, `discount` (chiết khấu đơn hàng), và quy tắc phiếu trả hàng `'Trừ công nợ'` / `PENDING` không?
5. **Cô lập Chi nhánh & RBAC 4 Tầng:** Khi `selectedFacilityId` trống, đã gọi `resolveScopedFacilityId(selectedFacilityId, currentUser)` để chặn nhân viên thường xem xuyên chi nhánh chưa? Quyền `can(module, action)` đã đồng bộ đủ ở `App.tsx`, `Sidebar.tsx`/`Header.tsx`/`More.tsx`, Service và nút bấm UI chưa?
6. **Hiệu năng Bundle:** Có vô tình `import` tĩnh thư viện nặng như `xlsx-js-style` (~870 KB) thay vì gọi dynamic `import('xlsx-js-style')` qua `src/utils/excelUtils.ts` không?
7. **Giao diện PC (`1366x768`), Mobile (`375x812`) & In A4 Đa Trang:** Trên màn hình `375px` có bị tràn ngang (thiếu `flex-wrap`, `min-w-0`, `overflow-x-auto`) hoặc nút ẩn che vùng bấm (thiếu `pointer-events-none`) không? Mẫu in A4 dài 2+ trang có bị cắt trang do CSS `@media print` không?
8. **An toàn DB & Deploy:** Nếu có SQL migration, đã tạo bản backup `pg_dump -Fc`, viết script `supabase/rollbacks/`, áp dụng cho **cả 2 schema `public` và `hkd`**, và đối soát `0.00` độ lệch số dư thực tế trước & sau chưa? Đã pass `npm test`, `npm run typecheck`, `npm run build` trước khi commit tường minh từng file (cấm `git add .`) chưa?

---

## 2. 🏗️ KIẾN TRÚC HỆ THỐNG ĐA TENANT & HẠ TẦNG PRODUCTION

| Hạng mục | Tenant 1: VGVINA (`baocao.vgvina.com`) | Tenant 2: HKD Tuổi Ngọc (`hkd.vgvina.com`) |
| :--- | :--- | :--- |
| **PostgreSQL Schema** | `public` | `hkd` |
| **Cơ chế Xác thực** | Supabase Auth (GoTrue JWT `authenticated` + `auth.uid()`) | Custom Session Token (`localStorage.hkd_session_token` gửi qua HTTP header `x-hkd-token` → xác thực bởi `hkd.current_hkd_user_id()` trong bảng `hkd.hkd_sessions`) |
| **Nhận diện ở Frontend** | `!isHkdSite()` (`src/utils/tenant.ts`) | `isHkdSite() === true` (`hostname` bắt đầu bằng `hkd.`) |
| **Thông tin Pháp nhân / In ấn** | `getCompanyInfo()` → Công ty VGVINA (`MST: 4201907902`), favicon `/favicon_vg.jpg` | `getCompanyInfo()` → Hộ Kinh Doanh Tuổi Ngọc, ẩn nút Telegram nội bộ VGVINA, không tự nối đuôi `@vgvina.com` |
| **Web Root trên VPS (`116.118.45.67`)** | `/home/admin/domains/baocao.vgvina.com/public_html` | `/home/admin/domains/hkd.vgvina.com/public_html` |

- **Hạ tầng VPS (`116.118.45.67`):**
  - **Web Server:** OpenLiteSpeed + DirectAdmin chạy trực tiếp trên host (phục vụ bundle tĩnh Vite `dist/` từ GitHub Actions `.github/workflows/deploy.yml`, không cần restart LiteSpeed khi cập nhật file tĩnh).
  - **Database Stack:** Self-hosted Supabase chạy trên Docker (`supabase-db` PostgreSQL 15, PostgREST `supabase-rest`, Kong `supabase-kong`, GoTrue `supabase-auth`, Analytics/Logflare `supabase-analytics`). Superuser kết nối DB nội bộ: `docker exec supabase-db psql -U supabase_admin -d postgres`.
  - **Sao lưu Tự động & Bảo vệ Ổ đĩa:** Cron `/etc/cron.d/vgvina_postgres_backup` chạy `/usr/local/bin/backup_vgvina_postgres.sh` lúc `02:00` sáng hàng ngày, lưu bản nén `pg_dump -Fc` tại `/root/backups/postgres/` (giữ 14 ngày gần nhất) và tự động dọn bảng log container nội bộ `_analytics.log_events_*` quá 7 ngày.

---

## 3. 📜 LỊCH SỬ TOÀN BỘ CÁC ĐỢT AUDIT & SỬA LỖI (ROUND 1 → ROUND 6)

### 🔹 Giai đoạn Nền tảng & Round 1 — Chuẩn hóa Múi giờ, Tài khoản Nợ Ảo, Trigger Tồn kho & Build (`20261206_01`, `20261206_02`, `20261207_02b`)
- **Sự cố:**
  - Bộ lọc ngày (`FilterBar` & báo cáo) bị lệch múi giờ UTC khiến mất hoặc nhảy ngày các chứng từ đầu/cuối ngày; màn hình trắng khi drill-down báo cáo thu chi theo hạng mục/đối tác và báo cáo bán hàng theo hàng hóa.
  - Sổ quỹ tiền thực bị lẫn các bút toán công nợ ảo (`TK KN`, `TK Nợ NCC`); số dư đối tác giữa danh sách Đối tác và Sổ chi tiết công nợ không khớp nhau.
  - Cập nhật số dư tài khoản theo kiểu `read -> cộng/trừ ở JS -> update` dễ bị race condition; trigger tồn kho khi sửa/xóa chi tiết đơn hàng hoặc chuyển kho có nguy cơ lệch tồn.
  - Build CSS dùng CDN Tailwind chậm và nặng bundle đầu trang.
- **Nguyên nhân gốc rễ:** Xử lý `Date` bằng `toISOString()` (UTC) thay vì giờ Việt Nam (`UTC+7`); thiếu lớp phân tách giao dịch nợ ảo (`isVirtualDebtAccount` / `isVirtualDebtTransaction`); thiếu hàm cộng/trừ số dư nguyên tử trong DB.
- **Giải pháp đã áp dụng:**
  - Chuẩn hóa toàn bộ tiện ích thời gian VN tại `src/utils/dateUtils.ts`.
  - Thống nhất công thức tính công nợ đối tác FIFO và tách rạch ròi `TK KN` / `TK Nợ NCC` khỏi quỹ tiền mặt/ngân hàng.
  - Áp dụng `20261206_01_indexes_and_atomic_balance.sql` (B-Tree indexes + RPC `adjust_account_balance` nguyên tử) và `20261206_02_fix_inventory_triggers_v3.sql` + `20261207_02b_hkd_inventory_triggers_v3.sql` (trigger tồn kho chuẩn hóa cho cả `public` và `hkd`, kèm script rollback 1-click).
  - Chuyển sang Tailwind CSS v3 build cục bộ, code-splitting các trang bằng `React.lazy` và chống cache `index.html`.

### 🔹 Round 2 — Vá lỗi Trang Dashboard Trắng Dữ Liệu, UserStatusGuard, Bảo mật Auth HKD & RLS (`20261207_03`, `20261207_04`)
- **Sự cố:** Người dùng phản ánh `https://baocao.vgvina.com/dashboard` không hiển thị dữ liệu gì hoặc bị chặn sai ở màn hình chờ phê duyệt; mật khẩu HKD lưu/so sánh chưa băm an toàn và RLS trên `public` còn quá mở.
- **Nguyên nhân gốc rễ:**
  - Một số user hoạt động bình thường đã được gán `role_id` RBAC hợp lệ nhưng cột legacy `role` trong `vgvina_users` vẫn giữ giá trị mặc định `'Guest'` hoặc rỗng, khiến `UserStatusGuard` chặn nhầm; hoặc race condition khi tải `BranchContext` trước khi danh sách chi nhánh kịp nạp.
  - Hệ thống `hkd` chưa có cơ chế băm mật khẩu `bcrypt` (`pgcrypto`) và bảng phiên `hkd_sessions` phía server.
- **Giải pháp đã áp dụng:**
  - Chuẩn hóa `shouldBlockUserAccess` trong `src/utils/rbac.ts`: chỉ chặn khi `status` thuộc nhóm bị khóa (`Pending`, `Chờ phê duyệt`, `Inactive`, `Đã nghỉ việc`) hoặc user thực sự không có `role_id` lẫn `is_admin`.
  - Áp dụng `20261207_03_security_audit_and_hkd_auth.sql` (mã hóa `bcrypt` mật khẩu HKD, tạo bảng `hkd_sessions` + RPC `login_hkd_user`, `verify_hkd_session`, `logout_hkd_session`) và `20261207_04_rls_hardening_public.sql` (siết RLS trên `public` yêu cầu JWT `authenticated` hợp lệ, chặn truy cập `anon` trái phép).

### 🔹 Round 3 — Xử lý Lỗi Duplicate Foreign Key `PGRST201`, Cột Không Tồn Tại & CRUD Admin (`20261207_05`)
- **Sự cố:** Một số trang danh sách đơn hàng/phiếu trả hàng/giao dịch trả về rỗng do lỗi PostgREST `PGRST201 (Could not embed because more than one relationship was found)`; thao tác thêm/sửa/xóa trong trang Quản trị báo lỗi schema hoặc thiếu RPC.
- **Nguyên nhân gốc rễ:** Trong DB tồn tại các ràng buộc khóa ngoại trùng lặp (2 FK cùng trỏ từ một cột sang `vgvina_partners` / `vgvina_facilities` / `vgvina_accounts`), làm PostgREST không biết chọn FK nào khi `.select('*, partner:vgvina_partners(*)')`; đồng thời một số payload mutation gửi kèm trường ảo của UI không có thật trong bảng DB.
- **Giải pháp đã áp dụng:**
  - Áp dụng `20261207_05_fix_duplicate_fk_and_admin_rpcs.sql` dọn sạch toàn bộ FK trùng lặp trên cả `public` và `hkd`, bổ sung các RPC quản trị user an toàn (`admin_delete_user`, `admin_change_hkd_password`).
  - Lọc sạch payload trước khi `insert`/`update` ở tầng Service và đồng bộ quyền hiển thị menu Quản trị.

### 🔹 Round 4 — Xác thực RLS Đa Tenant cho HKD bằng Header `x-hkd-token` (`20261207_06`)
- **Sự cố:** Tenant `hkd.vgvina.com` không dùng GoTrue JWT của Supabase (dùng `anon` API key kèm custom login), nên nếu siết RLS thông thường sẽ chặn cả user HKD hợp lệ, còn nếu mở `anon` thì lộ dữ liệu qua PostgREST.
- **Nguyên nhân gốc rễ:** PostgREST cần đọc được danh tính phiên HKD trực tiếp trong từng HTTP request SQL transaction thông qua `current_setting('request.headers', true)`.
- **Giải pháp đã áp dụng:**
  - Cập nhật `src/supabaseClient.ts` tự động đính kèm header `x-hkd-token` từ `localStorage.getItem('hkd_session_token')` vào mọi request PostgREST trên site HKD, đồng thời cấu hình Kong/PostgREST cho phép CORS header `x-hkd-token`.
  - Áp dụng `20261207_06_rls_hardening_hkd.sql`: xây dựng hàm `hkd.current_hkd_user_id()` đối chiếu token trong `hkd.hkd_sessions` (còn hạn và user `Active`), bật RLS toàn diện cho toàn bộ bảng nghiệp vụ trong schema `hkd`.
  - Lưu ý UX rút ra: Khi nâng cấp sang `hkd_sessions`, những trình duyệt HKD đang giữ `hkd_user` cũ trong `localStorage` nhưng chưa có `hkd_session_token` cần tự động chuyển về `/login` một lần duy nhất để cấp token bảo mật mới.

### 🔹 Round 5 & Hotfix `/doi-tac` — Tốc độ Tải Trang, Trần 1.000 Dòng PostgREST, Bẫy HTTP Disk Cache & Bẫy `UUID` vs `BIGINT` (`20261207_07`)
- **Sự cố:**
  1. Dữ liệu lớn hơn `1.000` dòng bị cắt cụt âm thầm khiến tổng doanh thu/tồn kho/công nợ thiếu hụt.
  2. Khi chuyển đổi chi nhánh hoặc vừa đăng nhập lại, có trang hiển thị trống dữ liệu dù DB có đủ bản ghi.
  3. Trang `https://baocao.vgvina.com/doi-tac` báo trống không có dữ liệu đối tác!
- **Nguyên nhân gốc rễ:**
  1. PostgREST giới hạn mặc định `1.000` dòng/request nếu không phân trang `.range(from, to)`.
  2. Trình duyệt lưu HTTP Disk Cache cho các request `GET /rest/v1/...` (do URL giống hệt nhau khi đổi token/session).
  3. **Bài học đắt giá tại `/doi-tac`:** Hàm `getPartners` trước đó vô tình áp bộ lọc `toUuidArray` lên mảng `user_id` của bảng `vgvina_partner_users` hoặc lọc sai kiểu ID, trong khi `vgvina_users.id` và `vgvina_partner_users.user_id` là **`BIGINT`** (ví dụ `1, 2, 15`), dẫn tới mảng rỗng hoặc lỗi ép kiểu làm danh sách đối tác trả về `[]`!
- **Giải pháp đã áp dụng:**
  - Xây dựng `fetchAllRows` trong `src/utils/supabasePagination.ts`, tối ưu truy vấn song song và thêm index `20261207_07_assignee_employee_indexes.sql`.
  - Bật `cache: 'no-store'` cho toàn bộ request `GET /rest/v1/` trong `src/supabaseClient.ts`.
  - Sửa triệt để phân tách kiểu ID giữa `BIGINT` (user/employee) và `UUID` (partner/facility/account/product/order).

### 🔹 Round 6 — Nâng cấp Toàn Diện 7 Trụ Cột: Bảo mật `SECURITY DEFINER`, Kế toán Chiết khấu/Trả hàng/Số dư đầu kỳ, Chunking `.in()`, Lazy Excel, RBAC 4 Tầng, In Đa Trang & Giải Phóng 11.7 GB Ổ Đĩa VPS (`20261207_08`)
- **Sự cố & Hạng mục phát hiện qua Audit toàn diện lần 6:**
  1. **Ổ đĩa VPS đầy `89%` (`44G / 50G`):** Container stdout logs (`*-json.log` chiếm `4.1 GB` do Docker chưa cấu hình `max-size`) + bảng log nội bộ `_analytics.log_events_*` của container `supabase-analytics` (Logflare tự ghi log stdout vào DB `_supabase` chiếm `6.0 GB`) + cache `yum`/`journalctl`/thư mục mẫu `/root/supabase/{apps,examples}` (`1.3 GB`). Chưa có cron backup PostgreSQL hàng ngày.
  2. **Lỗ hổng `SECURITY DEFINER` trong PostgreSQL (`S1`):** RPC `adjust_account_balance` kiểm tra `IF current_user IN ('postgres', 'supabase_admin')` — nhưng trong hàm `SECURITY DEFINER`, `current_user` **luôn là owner (`supabase_admin`)**, khiến `anon` vẫn gọi được RPC nếu không kiểm tra `session_user` + JWT role / `hkd.current_hkd_user_id()` và `REVOKE EXECUTE FROM PUBLIC, anon`!
  3. **Tràn URL `.in()` & Nuốt lỗi DB (`T1–T6`):** Các truy vấn `.in('order_id', ids)` / `.in('code', codes)` khi truyền >300 UUID làm URL vượt 8KB gây lỗi PostgREST `400 Bad Request`; một số hàm service không ném lỗi khi `{ error }` khác null hoặc chưa chuẩn hóa `toNullableBigIntId` / `toNullableUuid`.
  4. **Sai lệch Kế toán Chiết khấu, Số dư đầu kỳ, Trả hàng & Tuổi nợ (`A1–A8`):**
     - `vgvina_sales_orders` và `vgvina_purchase_orders` chưa lưu cột `discount` riêng, dễ lệch giữa tiền hàng gộp và tổng thực thu sau chiết khấu.
     - `vgvina_accounts` chưa tách riêng cột `initial_balance`, khiến công cụ `recalculateAccountBalances` có nguy cơ ghi đè mất số dư đầu kỳ của các quỹ tiền thực.
     - Phiếu trả hàng `PENDING` chưa có nút `"✓ Duyệt phiếu"` trên trang `Returns.tsx`, cộng lẫn vào tổng tiền đã duyệt; tạo phiếu trả hàng ở `VoucherModal` chưa khóa `returnQty <= maxReturnable` và chưa hỗ trợ đầy đủ trả hàng Nhà cung cấp.
     - Trang `DebtAgingReport.tsx` dùng `.not('account_id', 'in', virtualIds)` làm SQL loại bỏ luôn các dòng `account_id IS NULL`, đồng thời mặc định lọc 1 tháng thay vì `All time` và lệch key dữ liệu khi xuất Excel tuổi nợ.
     - `ProductMovementModal.tsx` cắt mảng theo `localDateFrom` trước khi tính tồn lũy kế làm mất tồn đầu kỳ thẻ kho; `exportPartnerStatementStyled` cộng nhầm dòng `ĐẦU KỲ` vào `Cộng phát sinh` và lấy dòng cuối mảng đảo ngược (chính là số dư đầu kỳ!) làm `Số dư cuối kỳ`.
  5. **Hiệu năng & Xuất Excel (`P1–P4`, `U3`):** `src/utils/excelUtils.ts` còn `import * as XLSX from 'xlsx-js-style'` tĩnh kéo chunk `870 KB` vào luồng tải chính; 4 trang báo cáo (`AdminHistory`, `ReportInternalTransfer`, `ReportIncomeExpenseCategory`, `ReportIncomeExpensePartner`) có nút Xuất Excel dạng placeholder chưa gắn logic xuất file thực; thiếu 24 index trên các cột FK.
  6. **Phân quyền RBAC, Cô lập Chi nhánh & Đa Tenant (`R1–R4`, `S2`, `S5`):** Khi `selectedFacilityId` là `undefined`, nhân viên thường có thể lọt qua bộ lọc chi nhánh; phiên HKD bị khóa/đổi mật khẩu trên server chưa tự đăng xuất ngay trên tab trình duyệt đang mở; một số màn hình con còn thiếu guard route hoặc hiển thị nhầm đuôi `@vgvina.com` / nút Telegram trên site HKD.
  7. **In ấn Đa trang & Mobile `375px` (`U1–U4`, `I3`):** `index.css` đặt `max-height: 100% !important; overflow: hidden !important;` và `.print-container { break-inside: avoid !important; }` làm cắt cụt mọi phiếu in dài quá 1 trang A4; `ScrollToTopButton` khi `opacity-0` vẫn nhận click; Toast `Notification` đặt `min-w-[300px] right-6` dễ tràn màn hình `375px`.
- **Giải pháp đã áp dụng:**
  - **Hạ tầng VPS (`I1, I2`):** Thu hồi an toàn **`11.7 GB`** ổ đĩa (`89% → 66%`, trống `17 GB`, `0` giây downtime), cấu hình `/etc/docker/daemon.json` (`max-size: 50m, max-file: 3`), cài đặt `/usr/local/bin/backup_vgvina_postgres.sh` + `/etc/cron.d/vgvina_postgres_backup` (`02:00` sáng hàng ngày, lưu 14 ngày).
  - **Database (`20261207_08_round6_hardening_and_accounting.sql` + rollback):** Khóa chặt `adjust_account_balance` và các helper/admin RPC bằng `session_user` + JWT/`hkd.current_hkd_user_id()` + `REVOKE FROM PUBLIC, anon`; tự động thu hồi `hkd_sessions` khi đổi mật khẩu hoặc khóa user; sửa `hkd.audit_log_changes` và `hkd.admin_delete_user`; thêm cột `discount` cho đơn hàng, thêm & backfill chính xác `initial_balance` cho tài khoản (`0.00` độ lệch số dư); tạo 24 B-Tree FK indexes trên `public` và `hkd`.
  - **Service & Kế toán (`T1–T6`, `A1–A8`):** Bổ sung `fetchInChunks`, `maxRows` cho `fetchAllRows`, `toNullableUuid`, `toNullableBigIntId`, `toBigIntIdArray`, `extractAssigneeIds`, `assertNoDbError`, `computeNetOrderAmounts`; hoàn thiện luồng duyệt phiếu trả hàng, kiểm tra tồn kho thực trước khi chuyển/hủy/trả hàng, sửa báo cáo tuổi nợ, cảnh báo nợ, thẻ kho và sổ chi tiết công nợ.
  - **Hiệu năng, RBAC & UI/In ấn (`P1–P3`, `R1–R4`, `U1–U4`, `I3`):** Chuyển `100%` `xlsx-js-style` sang dynamic import; hoàn thiện toàn bộ nút Xuất Excel; áp dụng `resolveScopedFacilityId` + heartbeat `verify_hkd_session` 2 phút/lần; mở khóa in ấn đa trang A4 trong `index.css` & chuẩn hóa `PrintVoucherTemplate.tsx`; tối ưu Mobile `375px` và bổ sung Security Headers trong `public/.htaccess`.

---

## 4. 🛡️ 14 BÀI HỌC XƯƠNG MÁU & BẤT BIẾN KỸ THUẬT (CẤM VI PHẠM)

### Bất biến 1: Phân biệt tuyệt đối kiểu khóa `BIGINT` (User/Employee) và `UUID` (Thực thể nghiệp vụ)
- **Quy luật:**
  - `vgvina_users.id` và mọi cột tham chiếu nhân sự (`assigned_user_id`, `employee_id`, `vgvina_user_facilities.user_id`, `vgvina_partner_users.user_id`, mảng `assigned_user_ids`) là **`BIGINT` (`number`)**. Bắt buộc dùng `toNullableBigIntId`, `toBigIntIdArray`, `extractAssigneeIds` trong `src/utils/supabasePagination.ts`.
  - Mọi khóa chính/ngoại của chi nhánh, đối tác, tài khoản, sản phẩm, đơn hàng, vai trò (`facility_id`, `partner_id`, `account_id`, `product_id`, `order_id`, `role_id`) là **`UUID` (`string`)**. Bắt buộc dùng `toNullableUuid`.
- **Cấm kỵ:** Không bao giờ truyền chuỗi rỗng `""` vào cột `UUID` hoặc `BIGINT` (gây lỗi PostgreSQL `22P02 invalid input syntax`), và không bao giờ chạy regex kiểm tra UUID lên ID của nhân viên/user!

### Bất biến 2: Bẫy `current_user` trong hàm PostgreSQL `SECURITY DEFINER`
- **Quy luật:** Trong PostgreSQL, bên trong thân hàm `SECURITY DEFINER`, biến `current_user` **luôn trả về role sở hữu hàm** (ví dụ `supabase_admin`), KHÔNG PHẢI role của người gọi (`anon` hay `authenticated`)!
- **Bắt buộc khi viết hàm `SECURITY DEFINER`:**
  1. Luôn đặt `SET search_path = public` (hoặc `hkd, public`).
  2. Muốn kiểm tra người gọi nội bộ (trigger / SQL admin), phải dùng `session_user IN ('postgres', 'supabase_admin')` kết hợp `COALESCE(current_setting('request.jwt.claims', true), '') = ''`.
  3. Với lời gọi từ PostgREST: trên `public` phải kiểm tra `jwt_role IN ('authenticated', 'service_role')` và `auth.uid() IS NOT NULL`; trên `hkd` phải kiểm tra `hkd.current_hkd_user_id() IS NOT NULL`.
  4. Luôn chạy `REVOKE ALL ON FUNCTION ... FROM PUBLIC, anon;` ngay sau `CREATE OR REPLACE FUNCTION`.

### Bất biến 3: Cấm tạo Duplicate Foreign Key gây lỗi `PGRST201`
- PostgREST tự động suy diễn quan hệ join từ khóa ngoại. Nếu một bảng có 2 FK cùng trỏ tới một bảng đích mà truy vấn `.select('*, partner:vgvina_partners(*)')` không chỉ định rõ tên constraint, PostgREST sẽ ném lỗi `PGRST201` làm sập trang. Trước khi `ADD CONSTRAINT ... FOREIGN KEY`, bắt buộc kiểm tra `pg_constraint` để không bao giờ tạo FK trùng.

### Bất biến 4: Giữ `cache: 'no-store'` cho `GET /rest/v1/` trong `src/supabaseClient.ts`
- Không được xóa custom `fetch` đặt `cache: 'no-store'` cho các request `GET /rest/v1/` trong `src/supabaseClient.ts`. Nếu bỏ, khi người dùng đổi chi nhánh hoặc đăng xuất/đăng nhập tài khoản khác, trình duyệt có thể phục vụ lại kết quả JSON cũ (hoặc mảng rỗng `[]` lúc chưa có token) từ HTTP Disk Cache.

### Bất biến 5: Mọi bảng lớn phải dùng `fetchAllRows`, mọi `.in()` động phải dùng `fetchInChunks`
- PostgREST cắt kết quả ở `1.000` dòng theo mặc định. Bất kỳ truy vấn tổng hợp/danh sách nào trên `sales_orders`, `purchase_orders`, `order_items`, `financial_transactions`, `debts`, `partners`, `inventory_movements`, `audit_logs` đều phải đi qua `fetchAllRows`.
- Bất kỳ truy vấn `.in(column, dynamicIds)` nào mà mảng `dynamicIds` có thể vượt quá `150` phần tử đều phải đi qua `fetchInChunks` (`chunkSize = 150`) để tránh tràn độ dài URL (`HTTP 400 / 414`).
- Mọi lời gọi Supabase trực tiếp phải kiểm tra `{ error }` qua `assertNoDbError(error, context)` — tuyệt đối không để `data || []` âm thầm che giấu lỗi DB.

### Bất biến 6: Bẫy SQL `NOT IN` trên cột có thể `NULL` (`account_id IS NULL`)
- Trong chuẩn SQL, biểu thức `account_id NOT IN ('uuid-a', 'uuid-b')` sẽ trả về `UNKNOWN` (tức bị loại bỏ!) đối với mọi dòng có `account_id IS NULL`.
- **Cấm kỵ:** Tuyệt đối không dùng `.not('account_id', 'in', ...)` để loại trừ tài khoản nợ ảo `TK KN` / `TK Nợ NCC`. Hãy tải giao dịch về và lọc bằng helper chuẩn `isVirtualDebtTransaction(tx, virtualAccountIds)` ở tầng TypeScript (hoặc viết điều kiện SQL bao gồm `account_id IS NULL`).

### Bất biến 7: Bất biến Kế toán Quỹ tiền thực, Số dư đầu kỳ, Chiết khấu & Trả hàng
1. **Tách quỹ tiền thực & nợ ảo:** Quỹ tiền mặt/ngân hàng (`Dashboard`, `Sổ quỹ`, `Thu chi thực`) tuyệt đối không bao giờ cộng gộp giao dịch trên `TK KN` / `TK Nợ NCC` (`isVirtualDebtAccount`).
2. **Bảo toàn `initial_balance`:** Số dư tài khoản thực luôn bằng `initial_balance + ∑(Thu thực) - ∑(Chi thực)`. Khi sửa tên/thông tin tài khoản hoặc chạy `recalculateAccountBalances`, không bao giờ được làm mất `initial_balance`.
3. **Chiết khấu đơn hàng (`discount`):** `total_amount` lưu trong đơn bán/nhập luôn là **tổng thanh toán ròng sau chiết khấu** (`netTotal = max(0, grossItemsTotal - discount)` qua `computeNetOrderAmounts`). Cả phiếu thu/chi đi kèm và bản ghi công nợ (`vgvina_debts.total_amount`) đều phải dùng `netTotal` này.
4. **Phiếu trả hàng (`vgvina_return_vouchers`):**
   - Nếu `handling_method` là `'Trừ công nợ'` (`DEBT_DEDUCTION`), tuyệt đối **không** được đụng tới số dư tài khoản tiền thực (`refundAccountId = undefined`).
   - Phiếu ở trạng thái `PENDING` chỉ được áp dụng tồn kho & công nợ **đúng một lần duy nhất** khi người có quyền bấm duyệt (`orderService.approveReturnVoucher`), và không được cộng lẫn vào tổng tiền đã hoàn/đã cấn trừ trên báo cáo trước khi duyệt.
   - Khi tạo phiếu trả hàng theo đơn gốc, luôn kiểm tra `returnQty <= orderedQty - alreadyReturnedQty`.

### Bất biến 8: Kỳ thời gian Công nợ Lũy kế vs Báo cáo Sổ chi tiết / Thẻ kho
- Các trang quản lý số dư nợ còn phải thu/phải trả hiện tại (`Debt.tsx`, `DebtWarning.tsx`, `DebtAgingReport.tsx`) phải mặc định chế độ **Toàn thời gian (`All time`)** để không bao giờ che khuất các khoản nợ cũ từ kỳ trước chưa thanh toán.
- Các sổ theo dõi biến động có chọn khoảng ngày (`PartnerStatement.tsx`, `ProductMovementModal.tsx`) bắt buộc phải tính **Số dư/Tồn đầu kỳ (`ĐẦU KỲ`)** từ toàn bộ giao dịch phát sinh trước `dateFrom` trước khi cắt lát dữ liệu trong kỳ, và khi xuất Excel phải sắp xếp **tăng dần theo thời gian** (không cộng dòng `ĐẦU KỲ` vào `Cộng phát sinh` và lấy đúng dòng cuối cùng làm `Số dư cuối kỳ`).

### Bất biến 9: Chuẩn Múi giờ Việt Nam (`UTC+7`)
- Mọi bộ lọc từ ngày (`00:00:00.000+07:00`) đến ngày (`23:59:59.999+07:00`) và so sánh ngày chứng từ (như kiểm tra chứng từ trùng trong `ReportDuplicates.tsx`) phải quy đổi theo múi giờ Việt Nam (`src/utils/dateUtils.ts`), tuyệt đối không cắt chuỗi `toISOString().slice(0, 10)` trực tiếp trên giờ địa phương.

### Bất biến 10: Cô lập Chi nhánh (`resolveScopedFacilityId`) & Phân quyền RBAC 4 Tầng
- Trong các hàm service, tham số `facilityId === undefined` có nghĩa là *"không lọc chi nhánh (xem toàn công ty)"*. Do đó ở tầng Page, **không bao giờ** truyền trực tiếp `selectedFacilityId || undefined` cho user thường! Bắt buộc dùng `resolveScopedFacilityId(selectedFacilityId, currentUser)`: nếu user không phải cấp Quản lý (`isManagerUser`) mà chưa có chi nhánh hợp lệ, hàm sẽ trả về `NO_ACCESS_FACILITY_UUID` (`00000000-0000-0000-0000-000000000000`) để khóa rò rỉ dữ liệu.
- Với phiếu chuyển kho nội bộ (`ReportInternalTransfer.tsx`), chỉ cấp Quản lý hoặc nhân sự được phân công tại **kho nhận đích (`to_warehouse_id`)** có quyền kho mới được bấm `"Xác nhận nhận hàng"`.

### Bất biến 11: Đa Tenant (`isHkdSite()`) & Đồng bộ Thu hồi Phiên HKD
- Mọi tính năng thêm mới phải kiểm tra `isHkdSite()` và `getCompanyInfo()`: không hiển thị thương hiệu/email `@vgvina.com` hay nút Telegram nội bộ VGVINA trên `hkd.vgvina.com`; cho phép đổi mật khẩu user HKD theo `user.id` ngay cả khi user không có email.
- Giữ nguyên cơ chế heartbeat `verify_hkd_session` trong `contexts/BranchContext.tsx` kết hợp thu hồi phiên trong DB để user bị khóa hoặc đổi mật khẩu được đăng xuất tức thì.

### Bất biến 12: Cấm Static Import `xlsx-js-style`
- Mọi tính năng xuất/nhập Excel chỉ được phép gọi `await import('xlsx-js-style')` động (lazy-load) hoặc gọi các hàm async trong `src/utils/excelUtils.ts`. Khi chạy `npm run build`, chunk `vendor-xlsx-*.js` (~870 KB) bắt buộc phải tách rời hoàn toàn khỏi `index-*.js`.

### Bất biến 13: Quy chuẩn In Ấn A4 Đa Trang (`@media print`) & Responsive Mobile (`375px`)
- **In ấn (`index.css`):** Trong `@media print`, `html, body` phải để `max-height: none !important; overflow: visible !important;` và `.print-container` **không được** có `break-inside: avoid` / `page-break-inside: avoid` (để hóa đơn/bảng kê 2–10 trang tự động sang trang mượt mà, lặp lại `thead { display: table-header-group; }`). Chỉ đặt `break-inside: avoid` trên từng dòng `tr` và khối chữ ký cuối phiếu.
- **Mobile (`375px`):** Mọi thanh công cụ / modal footer có từ 3 nút trở lên phải có `flex-wrap`; ô input trong flex/grid phải có `min-w-0`; bảng nhiều cột phải bọc `overflow-x-auto`; nút floating ẩn (`opacity-0`) phải kèm `pointer-events-none`.

### Bất biến 14: An toàn Vận hành VPS, Docker Bind Mount, Backup DB & Git Staging
- **Database Migration:** Luôn áp dụng đồng thời cho cả `public` và `hkd`; luôn chụp `pg_dump -Fc` ra `/root/backups/postgres/` trước khi chạy, kèm file `supabase/rollbacks/*.sql`, và kiểm chứng `0.00` độ lệch số dư tài khoản/đơn hàng/công nợ/tồn kho sau khi chạy.
- **Docker & Ổ đĩa VPS:** Không bao giờ dùng `sed -i` trực tiếp lên file cấu hình bind mount vào Docker container (làm đổi inode gây đứt mount `502/404`); khi dọn file log đang mở phải dùng `truncate -s 0` để giữ nguyên inode. Sau mỗi đợt deploy lớn, dọn cache Docker (`docker image prune -f`, `docker builder prune -f`) và kiểm tra `df -h /`.
- **Git Discipline:** Thư mục gốc local có thể chứa các file nháp untracked — **TUYỆT ĐỐI CẤM `git add .` hoặc `git add -A`**. Luôn kiểm tra `git status --short`, chỉ `git add` đích danh từng file thuộc phạm vi task và kiểm tra lại bằng `git diff --cached --name-status` trước khi commit.
