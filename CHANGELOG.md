# Changelog

## v4.1 — GĐ05

- Thêm trang **Bot Chat** vào Dashboard với phân trang lịch sử, cập nhật SSE, soạn tin, reply, sửa/xóa tin của bot, tệp đính kèm và xem trước Embed.
- Thêm nhóm `/botchat` gồm `say`, `reply`, `embed`, `edit`, `delete` và `dm`. Dashboard và slash command dùng chung Message Service, kiểm tra quyền theo server và kênh.
- SQLite schema 5 thêm mã yêu cầu chống gửi trùng. Nhật ký Bot Chat ghi ID, thao tác, thời gian và kết quả.

## v4.1 — GĐ04

- Bỏ Study/Pomodoro, Todo, Reminder, Random Game, Random Team, Poll, RPS, Guess và Quiz. Registry còn 36 slash command. Những mục tương ứng đã được gỡ khỏi Help, Dashboard và scheduler.
- Migration SQLite 4 bỏ 9 bảng và 3 index riêng của các tính năng đã ngừng sử dụng. Bot sao lưu database đang dùng vào `.after-hours-pre-v4-*/backup.sqlite` cạnh `DB_PATH` trước khi bỏ bảng và dừng startup nếu sao lưu thất bại.
- Khởi động lại bot để áp dụng migration và thay registry tại server cấu hình. Ticket và Voice vẫn được scheduler kiểm tra mỗi phút.
