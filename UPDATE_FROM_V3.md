# Hướng dẫn nâng cấp từ After Hours Bot 3.0/3.1 lên 4.x

## Bảo toàn dữ liệu

1. **Dừng bot cũ** bằng `Ctrl+C`, tránh 2 process chạy cùng token.
2. **Sao lưu file `.env` và toàn bộ thư mục `data/`** của bản đang sử dụng. Nếu bot cũ có `logs/` cần giữ, sao lưu riêng.
3. Giải nén ZIP bản 4.0 thành một thư mục mới, ví dụ `Desktop/after-hours-bot-v4/`.
4. Copy `.env` và `data/` từ bản cũ sang thư mục mới. **Không tải các file này lên GitHub hoặc chat.**
5. Mở `.env`, đặt cấu hình dưới đây nếu chưa có:

   ```env
   ENABLE_MEMBERS_INTENT=false
   MUSIC_ENABLED=true
   ENABLE_YOUTUBE_EXTRACTOR=true
   MUSIC_DIRECT_HOSTS=cdn.discordapp.com,media.discordapp.net
   ```

   Nếu muốn bật Welcome/Goodbye/Auto Role, hãy bật **Server Members Intent** trong Discord Developer Portal trước rồi chuyển `ENABLE_MEMBERS_INTENT=true`.
6. Mở PowerShell tại thư mục mới rồi chạy:

   ```powershell
   npm install
   npm run music:doctor
   npm run verify
   npm start
   ```

7. Trong Discord, dùng `/musicstatus`, `/play query:<link>` và `/help` để kiểm tra. Bản GĐ04 đồng bộ **36 slash command** vào server đã cấu hình. Xem vị trí bản sao SQLite trước migration trong [README](README.md#7-lưu-dữ-liệu-và-backup).

**Quan trọng:** Không chạy `npm ci` trong bản ZIP này, vì package-lock của v3 không còn phù hợp và đã được bỏ. `npm install` tạo lockfile mới tương ứng dependency. Nếu bạn sao chép `package-lock.json` từ v3 sang v4, phải xóa bản cũ trước khi `npm install`.

## Khi có lỗi

- `Used disallowed intents`: đặt `ENABLE_MEMBERS_INTENT=false`, đóng mọi bot process cũ, chạy lại `npm start`. Nếu bật `true`, phải bật Server Members Intent trên Portal.
- `Cannot find module 'discord-player'`: chạy `npm install` với kết nối Internet.
- `YouTube extractor: Chưa tải`: kiểm tra package `discord-player-youtubedlp`, yt-dlp, FFmpeg và log khởi động.
- `Cannot play source`: thử một nguồn SoundCloud có quyền phát / MP3 trong domain được cấp phép; một số bài Spotify/Apple Music không có nguồn audio để bridge.
- Bot không vào Voice: cấp View Channel / Connect / Speak cho role bot, bảo đảm người chạy lệnh ở cùng Voice và bot không đang ở Voice khác.
- `ffmpeg not found`: `npm run music:doctor`; cài FFmpeg vào PATH hoặc dùng `ffmpeg-static` theo `npm install`.
