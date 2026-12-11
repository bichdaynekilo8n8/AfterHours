# After Hours Bot 4.0 — Báo cáo kiểm thử

**Ngày:** 21/11/2026  
**Nguồn nâng cấp:** `after-hours-bot-v3(1).zip` do người dùng gửi, giữ lại code và tính năng cũ.  
**Môi trường thử nghiệm:** Linux, Node.js 22.16.0, discord.js 14.28.1 (đã cài từ dự án cũ).  
**Mã nguồn mới:** 12 Slash Commands âm nhạc, module `src/features/music.js`, Music Doctor, cập nhật help, sửa lỗi tự bật `GuildMembers` ở v3.

## Đã kiểm thử thành công

- `npm run check`: toàn bộ file JavaScript qua `node --check`.
- `npm test`: **46/46 bài thử đạt**, không có bài thất bại (ở lượt cuối cùng).
- Bao gồm 32 bài kiểm thử hiện có từ bản 3.0 và 14 bài mới cho lệnh music: JSON lệnh, nhận diện nguồn, URL an toàn, quyền cùng Voice, kiểm tra Connect/Speak, pause/resume/toggle, skip/stop/shuffle, lặp, lưu âm lượng SQLite và preview hàng chờ, tích hợp giả lập player, lệnh `/play` và nút điều khiển.
- Database migration của bản trước vẫn hoạt động. Không thay đổi schema hoặc xóa dữ liệu người dùng.

## Những phần chưa thể xác minh trong môi trường này

- Registry npm không truy cập được từ sandbox thử nghiệm (`EAI_AGAIN`), nên chưa cài được `discord-player@7.2.0`, `@discord-player/extractor@7.2.0`, `discord-player-youtubedlp@1.2.4`, `@discordjs/voice` và `ffmpeg-static` ở đây. Vì thế **chưa xác nhận tích hợp runtime của các thư viện mới với Discord**. Bản phát hành cung cấp `package.json`, người dùng cần `npm install` trên máy có Internet; file `package-lock.json` cũ đã được bỏ do không còn khớp dependency.
- Chưa có token Discord, quyền Voice trong server hoặc truy cập nguồn nhạc thực, vì vậy **chưa kiểm thử nghe thấy âm thanh, stream yt-dlp hay bridge Spotify/Apple Music trong Voice thật**. Không thể cam kết mọi URL có thể phát; nguồn phát tùy API, vùng, bản quyền và định dạng audio.
- Chưa thực hiện chạy thật trên Windows / Railway / VPS hoặc đo thời gian phát liên tục. Không nên coi các phần này là đã được kiểm thử thành công.

## Cách kiểm tra sau khi cài

1. `Copy-Item .env.example .env` (hoặc giữ file `.env` hiện có), điền token và guild ID riêng.
2. `npm install` → `npm run music:doctor` → `npm run verify` → `npm start`.
3. Vào voice, chạy `/musicstatus`, `/play query:<URL SoundCloud có quyền nghe>`, thử pause/resume/skip/volume và các nút điều khiển.
4. Thử YouTube nếu người dùng có quyền phát nội dung và yt-dlp hoạt động; Spotify/Apple Music chỉ là metadata + nối sang nguồn khác, không stream nhạc gốc.
5. Kiểm tra `/ban`, `/mute`, `/ticket` và Dashboard web trước khi đưa vào server lớn.

**Trạng thái:** Mã nguồn, route và unit tests hoàn tất; xác minh phát nhạc end-to-end đang phụ thuộc thư viện/npm và Discord thật. Không có bảo đảm "100% không lỗi" với nguồn dịch vụ ngoài.
