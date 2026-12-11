# After Hours Bot v4.1 — Quy tắc phát triển

Mục tiêu của v4.1 là ổn định After Hours Bot v4.0.0, sửa lỗi và hoàn thiện chức năng hiện có. Giữ nguyên kiến trúc, slash commands, database, dữ liệu người dùng và khả năng tương thích hiện tại.

## Phạm vi công việc

- Đọc `STABILITY_TRACKER.md` trước khi bắt đầu. Ở các giai đoạn tiếp theo, chỉ xử lý công việc chưa hoàn thành.
- Chỉ đọc các file liên quan đến task. Không quét toàn bộ repository, duyệt `node_modules` hay log cũ, hoặc kiểm kê lại chức năng đã `DONE`.
- Xác minh nguyên nhân trước khi sửa. Tái sử dụng logic, helper và dependency hiện có. Chỉ thêm dependency khi các thành phần hiện có không đáp ứng được yêu cầu.
- Giữ thay đổi trong phạm vi task. Tránh refactor hoặc thay đổi giao diện không cần thiết. Triển khai và xác minh thay đổi trong phạm vi được phép.

## Dữ liệu và kiểm thử

- Lấy token, API key, guild ID, channel ID và role ID từ cấu hình hoặc dữ liệu hiện có. Không hardcode các giá trị này.
- Dùng migration an toàn và giữ nguyên lịch sử migration. Bảo toàn dữ liệu hiện có. Khi người dùng yêu cầu loại bỏ một tính năng và dữ liệu riêng của nó, tạo bản sao trước khi chạy migration loại bỏ.
- Xử lý quyền, xác thực đầu vào, đồng thời, timeout, ngoại lệ và khôi phục sau restart trong các luồng bị ảnh hưởng.
- Thêm regression test cho mỗi lỗi được sửa. Chỉ sửa test để phản ánh hành vi mong đợi hoặc sửa lỗi trong chính test.
- Chỉ thực hiện thao tác trên Discord production khi đã được người dùng cho phép.

## Theo dõi và bàn giao

- Cập nhật `STABILITY_TRACKER.md` với ID task, trạng thái `DONE` / `PARTIAL` / `BLOCKED`, file thay đổi và kết quả kiểm thử. Dùng `CANCELLED/REMOVED` khi người dùng hủy phạm vi cũ hoặc yêu cầu loại bỏ tính năng. Ghi rõ phần còn lại nếu task chưa hoàn thành.
- Báo cáo cuối ngắn gọn về thay đổi, kết quả kiểm thử, phần bị chặn và cấu hình thủ công cần thiết. Không in toàn bộ mã nguồn.
