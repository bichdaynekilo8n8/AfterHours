# Triển khai After Hours trên Botkeep Free

Hướng dẫn cho branch main. Không cần PM2, systemd hoặc Docker trên Botkeep; panel quản lý tiến trình. Không chạy đồng thời bản local và bản cloud bằng cùng token trong quá trình chuyển đổi.

## 1. Import
- Botkeep > Import from GitHub > bichdaynekilo8n8/AfterHours > main.
- Project root: thư mục gốc (chứa package.json).
- Runtime: Node.js >=22.13.0 (22.x đủ phiên bản hoặc 24 LTS).
- Start: `npm start`. Nếu có mục install command: `npm ci --omit=dev`.
- Free: 512 MB RAM, 50% CPU, 1024 MB storage theo allocation của tài khoản.
- Không upload node_modules, .env, token, log hoặc database thật lên GitHub.

## 2. Environment
Nhập trong panel, không commit. GUILD_ID là Server ID Discord, không phải Application ID.

| Key | Giá trị ban đầu |
|---|---|
| DISCORD_TOKEN | Token bot mới (secret) |
| GUILD_ID | Server ID Discord |
| NODE_ENV | production |
| TZ | Asia/Ho_Chi_Minh |
| DB_PATH | ./data/after-hours.sqlite |
| LOG_DIR | ./logs |
| ENABLE_MEMBERS_INTENT | true nếu đã bật Server Members Intent trong Portal; nếu chưa, false |
| MUSIC_ENABLED | true |
| ENABLE_YOUTUBE_EXTRACTOR | true |
| DASHBOARD_ENABLED | false |
| BOT_CHAT_ENABLED | false |
| AI_ENABLED | false |

Xác minh thư mục data nằm trên storage được giữ qua restart/redeploy; sao lưu độc lập trước cập nhật. Nếu chuyển từ máy cũ, dùng snapshot SQLite đã kiểm tra và copy transcript vào storage trước khi start, không commit dữ liệu. Xem README mục backup/restore.

## 3. Start và kiểm tra
- Dừng bản local, start trên panel; kiểm tra Console có "Bot online:" và đăng ký lệnh thành công.
- Kiểm tra /ping, /musicstatus; nếu console cho phép chạy shell, chạy npm run music:doctor riêng.
- Kiểm tra restart, RAM/CPU/disk, giữ database, Voice UDP và audio thật. Không giả định ffmpeg/yt-dlp bundled chạy được trên Linux trước khi test. Nếu thiếu binary, xem runtime hỗ trợ hoặc đặt FFMPEG_PATH/YTDLP_PATH đúng executable Linux.
- Chỉ bật auto-restart nếu panel cung cấp; không dùng fake traffic. Không cam kết uptime tuyệt đối.
- Bật Server Members Intent và Message Content Intent trong Discord Developer Portal nếu dùng các tính năng cần chúng.

## 4. Dashboard & Bot Chat (sau khi bot online)
- Trong Network/Domains lấy cổng HTTP được cấp và HTTPS domain.
- HTTP_HOST=0.0.0.0; đặt PORT bằng số cổng được cấp (hoặc DASHBOARD_PORT nếu PORT không tồn tại). Bot hiện không đọc SERVER_PORT trực tiếp; không mặc định cổng 3000 nếu host cấp cổng khác.
- DASHBOARD_ENABLED=true, BOT_CHAT_ENABLED=true, DISCORD_CLIENT_ID=Application ID, DISCORD_CLIENT_SECRET=OAuth2 secret, OAUTH_REDIRECT_URI=https://<domain>/oauth/callback.
- Đăng ký chính xác Redirect URI trong Discord Developer Portal > OAuth2. Dùng HTTPS với NODE_ENV=production. Không bật HTTP_TRUST_LOCAL_PROXY nếu chưa xác minh proxy local đáng tin cậy.
- Restart, kiểm tra OAuth2 và quyền kênh. Không chia sẻ token/secret trong ảnh Console.

## 5. Cập nhật
Dùng GitHub tab của Botkeep để preview/apply revision. Backup data trước khi cập nhật, xác minh không ghi đè DB/transcript và restart một lần. Không chạy song song hai bản bot. Kiểm tra log, /ping và dữ liệu sau mỗi lần deploy.

Tài liệu nhà cung cấp: https://botkeep.cloud/docs/github và https://botkeep.cloud/docs/nodejs.

Trạng thái: hướng dẫn dựa trên source hiện tại và tài liệu Botkeep; chưa thực hiện deploy, Linux audio, OAuth2 hoặc soak test trên Botkeep. Không thay đổi trạng thái BLOCKED_LIVE_TEST trong tracker.
