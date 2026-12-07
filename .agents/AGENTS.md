# Antigravity Safety Rules

## 📘 QUY TẮC BẮT BUỘC ĐỌC TRƯỚC MỌI THAY ĐỔI (MANDATORY ENGINEERING MEMORY)

- **BẮT BUỘC 100%:** Trước khi thực hiện bất kỳ thay đổi mã nguồn, giao diện, phân quyền, báo cáo hay migration cơ sở dữ liệu nào trong dự án `vgvina-erp`, AI Agent (cả Antigravity ở Local và Hermes trên VPS) **PHẢI ĐỌC FILE [`ENGINEERING_LESSONS_AND_HISTORY.md`](../ENGINEERING_LESSONS_AND_HISTORY.md)** tại thư mục gốc dự án và tuân thủ nghiêm ngặt **Checklist Trước Khi Sửa Đổi** cùng **14 Bất biến Kỹ thuật** trong tài liệu đó.
- Khi hoàn tất một đợt sửa lỗi hoặc nâng cấp kiến trúc quan trọng, bắt buộc ghi chép bổ sung nguyên nhân gốc rễ và bài học mới vào `ENGINEERING_LESSONS_AND_HISTORY.md` để không bao giờ tái phạm lỗi cũ.

## 🛑 NGUYÊN TẮC AN TOÀN TUYỆT ĐỐI (CRITICAL SAFETY PROTOCOLS)

1. **Cấm tuyệt đối lệnh xóa hàng loạt không xác định:** Không bao giờ chạy các lệnh xóa dạng `rm -rf /*`, `rm -rf $VAR/*`, hoặc bất kỳ biến chưa xác định nào trên môi trường VPS hay Local.
2. **Nguyên tắc biên dịch chuỗi:** 
   - Khi chạy lệnh SSH/Bash qua PowerShell, **không bao giờ** viết biến chưa được gán giá trị rõ ràng trong chuỗi nháy kép.
   - Khi cần dùng biến môi trường ở Remote, hãy viết script `.sh` độc lập rồi upload lên chạy, thay vì viết inline commands.
3. **Double Check trước khi chạy lệnh phá hủy:** Mọi lệnh có từ khóa `rm`, `delete`, `drop`, `truncate` phải được in ra màn hình để tự kiểm tra (Self-audit) trước khi thực thi thực tế.
