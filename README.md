# 🌙 After Hours Bot 4.0 — Music Edition

Bot Discord tiếng Việt cho cộng đồng nhỏ, hỗ trợ kiểm duyệt, ticket, phòng Voice tạm và phát nhạc nhiều nguồn. Bot vẫn hỗ trợ `/ticketpanel` và `/close`.

## 1. Yêu cầu

- **Node.js 22.13+** (khuyến nghị Node.js 22 mới nhất hoặc Node.js 24 LTS). SQLite dùng `node:sqlite` có sẵn; Node 22 có thể hiển thị `ExperimentalWarning`, không phải lỗi.
- Discord Application đã mời bot vào đúng server với scopes **bot** và **applications.commands**.
- Bot cần các quyền đúng chức năng: View Channels, Send Messages, Embed Links, Read Message History, Manage Channels (ticket, voice), Move Members (voice), Manage Roles (Auto Role). **Không cần Administrator**. Để phát nhạc cần thêm **Connect** và **Speak** trong kênh voice, không cần Message Content Intent.
- Để dùng Welcome, Goodbye hoặc Auto Role, bật **Server Members Intent** trong Discord Developer Portal → **Bot**, đặt `ENABLE_MEMBERS_INTENT=true` rồi khởi động lại. Nếu Discord trả `4014` lúc đăng nhập, bot thử lại một lần với intent cơ bản và ghi cảnh báo.
- **Message Content Intent** chỉ cần bật trong Portal nếu lưu nội dung và tệp đính kèm của ticket. Transcript đọc qua REST. Bot luôn yêu cầu `Guilds` và `GuildVoiceStates`, sau đó thêm `GuildMembers` khi được cấu hình. [Tài liệu Gateway của Discord](https://docs.discord.com/developers/events/gateway#http-restrictions)

## 2. Chạy lần đầu (Windows)

1. Giải nén thư mục dự án.
2. Mở terminal trong thư mục `after-hours-bot`.
3. Tạo file `.env` từ `.env.example`:

   ```powershell
   Copy-Item .env.example .env
   ```

4. Điền tối thiểu hai biến vào **`.env` riêng trên máy bạn**:

   ```env
   DISCORD_TOKEN=TOKEN_CUA_BAN
   GUILD_ID=ID_SERVER_CUA_BAN
   ENABLE_MEMBERS_INTENT=false
   ```

   Lưu token, API key và OAuth secret trong `.env` cục bộ hoặc biến môi trường của hosting. `DISCORD_TOKEN` và `GUILD_ID` là bắt buộc. Dashboard và AI tạm tắt nếu cấu hình tùy chọn của chúng thiếu hoặc không hợp lệ. Log startup chỉ báo tên biến cần sửa.

5. Cài dependency và chạy:

   ```powershell
   npm install
   npm run verify
   npm start
   ```

   Hoặc nhấp đúp `START_BOT.bat` sau khi tạo `.env`.

6. Trong terminal, xem các dòng `Bot online` và `Đã đồng bộ 37 Slash Commands` hoặc `Slash Commands đã đúng (37)`. Discord → server → gõ `/help`, `/ping` hoặc `/musicstatus`.

**Cách lấy Guild ID:** Discord → Settings → Advanced → Developer Mode → nhấp chuột phải tên server → Copy Server ID.

**Các lỗi thường gặp:**

- `Missing Access`: bot chưa vào server đúng hoặc thiếu scope `applications.commands`.
- `Missing Permissions`: kiểm tra các quyền của bot và thứ tự role.
- `4014 / disallowed intents`: bật Server Members Intent trong Discord Developer Portal hoặc tắt `ENABLE_MEMBERS_INTENT` nếu không dùng sự kiện thành viên.
- `Cannot find module`: chạy `npm install` lại khi có kết nối Internet; kiểm tra bằng `npm run music:doctor`.
- `ExperimentalWarning: SQLite`: cảnh báo Node 22, không phải lỗi.

### Đóng gói source và xử lý secret bị lộ

- Chạy `npm pack --dry-run --ignore-scripts` để kiểm tra danh sách file, rồi chạy `npm pack --ignore-scripts` để tạo gói `.tgz`. Gói chứa `.env.example` và loại `.env` thật, database, transcript, log và dependencies cục bộ. npm bỏ `package-lock.json` khỏi gói, vì vậy dùng `npm install` sau khi giải nén. [Quy tắc đóng gói của npm](https://docs.npmjs.com/cli/v11/configuring-npm/package-json#files)
- Nếu bot token từng được chia sẻ, vào Discord Developer Portal → ứng dụng → **Bot** → **Reset Token**. Cập nhật `DISCORD_TOKEN` trong `.env` và biến môi trường của mọi bản triển khai rồi khởi động lại. Gỡ bản sao token đã chia sẻ nếu có thể. Với OAuth secret hoặc API key bị lộ, thu hồi và tạo lại ở nơi cấp tương ứng. [Hướng dẫn reset token của Discord](https://support-dev.discord.com/hc/en-us/articles/6470840524311-Why-can-t-I-copy-my-bot-s-token)

## 3. Danh sách lệnh

| Nhóm | Lệnh | Công dụng |
|---|---|---|
| Chung | `/ping`, `/help`, `/serverinfo`, `/avatar` | Kiểm tra bot và thông tin server |
| Admin | `/config welcome`, `/config goodbye`, `/config autorole`, `/config ticket`, `/config voice` | Cấu hình bằng slash command |
| Ticket | `/ticket setup`, `/ticket close`, `/ticket add`, `/ticket remove` | Mở và quản lý ticket riêng tư |
| Tương thích | `/ticketpanel`, `/close` | Lệnh cũ vẫn hoạt động |
| Voice | `/voice lock`, `/voice unlock`, `/voice limit`, `/voice rename`, `/voice kick`, `/voice info`, `/voice claim`, `/voice transfer` | Điều khiển và chuyển quyền chủ phòng tạm |
| AI | `/ask` | Hỏi AI nếu đã bật và cấu hình API |
| Nhạc | `/play`, `/pause`, `/resume`, `/skip`, `/stop`, `/queue`, `/nowplaying`, `/loop`, `/shuffle`, `/volume`, `/leave`, `/musicstatus` | Phát nhạc, điều khiển bằng lệnh và buttons |

Các lệnh `config` chỉ dành cho người có quyền Manage Server. Những thay đổi quan trọng khác cũng được kiểm tra quyền ở thời điểm xử lý.

Kênh Welcome và Goodbye cần **View Channel**, **Send Messages** và **Embed Links** cho bot. Khi bật Auto Role, người thiết lập và bot đều cần **Manage Roles**. Chọn role thông thường, thấp hơn role cao nhất của bot và của người thiết lập. Chủ server được miễn kiểm tra thứ tự role của người thiết lập. Nếu kênh hoặc role đã bị xóa, chọn lại mục đó qua `/config` hoặc Dashboard.

### 🛡️ Kiểm duyệt server — 14 lệnh (từ v3.0)

Tất cả thao tác quản trị được xử lý **chỉ trong server cấu hình**, kiểm tra quyền trực tiếp tại Discord và phân cấp role của người dùng/bot. Kết quả của lệnh quản trị chỉ hiện cho người thực hiện (ephemeral). Những thao tác thành công được lưu vào nhật ký `audit` trong SQLite; có thể gửi thông báo vào kênh log riêng.

| Slash Command | Công dụng | Quyền Discord cần có |
| --- | --- | --- |
| `/ban user:@user reason:Vi phạm` | Cấm tài khoản, xóa lịch sử tin nhắn 0–7 ngày nếu chọn `delete_days` | Ban Members |
| `/unban id:123... reason:Xem xét lại` | Gỡ ban bằng Discord User ID | Ban Members |
| `/kick user:@user reason:Vi phạm` | Đưa thành viên ra server (có thể vào lại) | Kick Members |
| `/mute user:@user minutes:60 reason:Spam` | Timeout 1–40320 phút (28 ngày) | Moderate Members |
| `/unmute user:@user` | Bỏ timeout | Moderate Members |
| `/warn user:@user reason:Spam` | Lưu cảnh cáo vào SQLite và trả về mã | Moderate Members |
| `/warnings` hoặc `/warnings user:@user` | Xem tối đa 10 cảnh cáo đang hiệu lực; chỉ mod được xem người khác | Tự xem: mọi người; xem người khác: Moderate Members |
| `/unwarn id:1` | Gỡ một cảnh cáo theo mã (lưu lịch sử gỡ) | Moderate Members |
| `/clear amount:20` | Xóa tối đa 20 tin gần nhất, **bỏ qua tin ghim và tin cũ >14 ngày** | Manage Messages |
| `/slowmode seconds:15` | Bật thời gian chờ tin nhắn; nhập `0` để tắt | Manage Channels |
| `/lock` | Tạm khóa gửi tin nhắn cho `@everyone` trong kênh | Manage Channels **và** Manage Roles |
| `/unlock` | Khôi phục quyền gửi của `@everyone` đã lưu trước khi khóa bằng bot | Manage Channels **và** Manage Roles |
| `/nick user:@user nickname:Tên mới` | Đổi hoặc đặt lại nickname (bỏ `nickname` để đặt lại) | Manage Nicknames |
| `/modlog count:10` | Xem nhật ký hành động quản trị trong SQLite | Moderate Members |

**Kênh log riêng:** tạo kênh text chỉ dành cho staff, sau đó dùng `/config modlog enabled:True channel:#mod-logs`. Để tắt gửi log Discord nhưng vẫn lưu SQLite, dùng `/config modlog enabled:False`. Có thể cấu hình kênh trong Dashboard > Settings.

**Lưu ý giới hạn Discord:** `mute` dùng Timeout (không phải role `Muted`), tối đa 28 ngày. `clear` không xóa hàng loạt tin cũ hơn hai tuần. `lock` chỉ thay đổi overwrite `SendMessages` của `@everyone`; thành viên có role được cho phép riêng vẫn có thể nhắn, và sau khi bot unlock sẽ phục hồi **trạng thái overwrite trước khi lock**, không gỡ các khóa do admin khác đặt. Bot không thể ban/kick/mute chủ server hoặc tài khoản có role cao hơn bằng phân cấp Discord. Chức năng này không yêu cầu `MESSAGE_CONTENT` Intent.

**Giới hạn sau restart:** SQLite tự chạy migration từ v2 → v3, giữ nguyên cảnh cáo và trạng thái khóa kênh. Không tự thay đổi overwrite đã khóa của những kênh bị admin xóa/thay đổi bên ngoài trong khi bot offline; có thể cần staff kiểm tra và chỉnh trực tiếp trên Discord.

### Cấu hình nhanh

1. `/config welcome enabled:True channel:#welcome` và tương tự Goodbye.
2. `/config autorole enabled:True role:@Member`. Role phải thấp hơn role của bot, và không có quyền quản trị nhạy cảm.
3. `/config ticket category:<ticket category> staff:@Staff` → vào kênh `#ticket` → `/ticket setup`.
4. Tạo một **voice channel thường** tên `➕ Tạo Phòng Riêng` → `/config voice lobby:<voice đó>`. Khi người dùng tham gia kênh này, bot tạo phòng voice tạm và chuyển họ vào. Bot chỉ dọn phòng đã lưu trong SQLite, không xóa các phòng thường.

### Ticket transcript

Bật **Message Content Intent** trong Discord Developer Portal → **Bot**, khởi động lại rồi vào Dashboard → Cấu hình server → bật **Lưu transcript ticket**. Cấp bot **View Channel** và **Read Message History** ở kênh ticket. Bot lưu tối đa 500 tin nhắn gần nhất theo thứ tự từ cũ đến mới và xác minh file trước khi xóa kênh. Nếu thiếu quyền hoặc đọc hay ghi lỗi, ticket vẫn mở để thử lại. Quản trị viên có **Manage Server** có thể xem transcript của ticket đã đóng trong Dashboard, kể cả bản phục hồi từ phiên bản cũ. [Quyền đọc tin nhắn của Discord](https://docs.discord.com/developers/resources/message#get-channel-messages)

Chủ ticket, Staff đã cấu hình và quản trị viên có quyền tại kênh có thể quản lý ticket. Cấp bot **Manage Channels** để tạo hoặc đóng kênh và **Manage Roles** để chạy `/ticket add` và `/ticket remove`. Khi Discord chưa cho biết kết quả của yêu cầu tạo kênh, bot giữ bản ghi `pending` để tìm lại kênh. Nếu trạng thái này kéo dài, quản trị viên cần đối chiếu Audit Log và danh sách kênh trong Discord trước khi xử lý bản ghi.

### Phòng Voice tạm

Chọn Lobby với `/config voice`. Bot cần **Manage Channels** và **Move Members** để tạo phòng và chuyển người dùng, cùng **View Channel**, **Connect**, **Speak** và **Video** để thiết lập quyền Voice. Cấp thêm **Manage Roles** cho thao tác khóa và chuyển chủ phòng. [Quyền sửa overwrite của Discord](https://docs.discord.com/developers/resources/channel#edit-channel-permissions)

Khi chủ phòng rời đi, bot chuyển quyền cho thành viên phù hợp còn trong phòng. Dùng `/voice claim` khi chủ cũ vắng mặt hoặc `/voice transfer user:<thành viên>` để chuyển chủ cho người đang cùng phòng. Bot kiểm tra phòng trống định kỳ mỗi phút. `/voice unlock` khôi phục quyền **Connect** đã lưu của `@everyone`. Với phòng bị khóa từ phiên bản cũ chưa có bản ghi quyền gốc, quản trị viên cần khôi phục quyền theo cấu hình trước đó trong Discord.


## 4. 🎶 Music System 4.0 — nghe nhạc chung trong Voice

**Các lệnh (12):**

| Lệnh | Ý nghĩa |
|---|---|
| `/play query:<URL hoặc tên bài>` | Phát bài vào Voice hiện tại hoặc thêm hàng chờ |
| `/pause` / `/resume` | Tạm dừng / tiếp tục |
| `/skip` | Bỏ qua bài |
| `/stop` | Dừng nhạc và xóa hàng chờ |
| `/queue` | Xem 10 bài kế tiếp và tổng số bài |
| `/nowplaying` | Xem bài đang phát cùng bảng nút điều khiển |
| `/loop mode:off / track / queue` | Tắt lặp / lặp một bài / lặp hàng chờ |
| `/shuffle` | Trộn hàng chờ |
| `/volume percent:65` | Âm lượng 1–150%, lưu vào SQLite |
| `/leave` | Cho Music Bot rời Voice |
| `/musicstatus` | Xem extractor, FFmpeg, yt-dlp, Opus, kết nối Voice và trạng thái hàng chờ |

**Cách dùng:** Vào phòng Voice, chạy `/play query:https://soundcloud.com/...` hoặc `/play query:tên bài hát`. Bot xác nhận đã nhận yêu cầu trước, rồi đăng bảng điều khiển khi audio bắt đầu. Dùng `/nowplaying` để mở lại bảng của bài hiện tại. Các nút và lệnh thay đổi nhạc yêu cầu cùng phòng Voice với bot. Bảng cũ hết hạn khi bài hoặc phiên kết thúc. Bot tự rời khi hàng chờ đã hết hoặc phòng Voice không còn người nghe.

Hàng chờ tối đa **50 bài tính cả bài hiện tại**. Nếu playlist vượt số chỗ trống, bot từ chối cả playlist và báo số chỗ còn lại. Mỗi server xử lý một yêu cầu thêm bài tại một thời điểm.

### Nền tảng & giới hạn thực tế

| Nguồn | Link nhận diện | Tình trạng phát |
|---|---|---|
| SoundCloud | Track / playlist | Extractor chính thức hỗ trợ **track có quyền stream**, không bảo đảm mọi bài |
| YouTube / YouTube Music URL | Video / Shorts / playlist | Extractor **cộng đồng** `discord-player-youtubedlp` sử dụng yt-dlp + FFmpeg, có thể bị thay đổi API, chặn vùng hoặc điều khoản; bạn chịu trách nhiệm sử dụng nội dung được phép |
| Spotify | Link track / album / playlist | Extractor cung cấp metadata, **không stream audio Spotify**. Player thử đối chiếu bài ở nguồn khác (bridging); không bảo đảm đúng bản hoặc có nguồn |
| Apple Music | Link track / album / playlist | Tương tự Spotify: metadata và tìm nguồn khác, không stream audio Apple Music |
| Vimeo / ReverbNation | Link công khai | Có thể phát khi nguồn cho phép và extractor còn tương thích |
| Audio trực tiếp | `https://domain/song.mp3` | **Chỉ** domain đáng tin cậy do bạn cho phép trong `MUSIC_DIRECT_HOSTS` |

Cần **Node 22.13+**. Chạy `npm run music:doctor` trên máy chạy bot để kiểm tra phiên bản thư viện, chạy thử FFmpeg và yt-dlp, và mã hóa một mẫu bằng Opus. Nếu binary đi kèm không chạy được, đặt `FFMPEG_PATH` hoặc `YTDLP_PATH` tới file thực thi tương ứng rồi khởi động lại bot. Bật `ENABLE_YOUTUBE_EXTRACTOR=true` để dùng YouTube. Bot chỉ dùng nguồn công khai phát được mà không cần cookie trình duyệt. [Cấu hình YouTubeDlpExtractor](https://github.com/dfxphoenix/discord-player-youtubedlp#full-example)

```powershell
npm install
npm run music:doctor
npm run verify
npm start
```

**Đã sửa lỗi trước đây `Used disallowed intents`:** Bot 4.0 không tự yêu cầu `GuildMembers` chỉ vì có `WELCOME_CHANNEL_ID` / `GOODBYE_CHANNEL_ID` / `AUTO_ROLE_ID`. Hãy đặt `ENABLE_MEMBERS_INTENT=false` để chạy các lệnh Music/Moderation; nếu cần Welcome/Goodbye/Auto Role, bật **Intent thành viên máy chủ** trong Developer Portal trước rồi mới chuyển biến thành `true`.

Cấu hình tùy chọn trong `.env`:

```env
MUSIC_ENABLED=true
ENABLE_YOUTUBE_EXTRACTOR=true
MUSIC_DIRECT_HOSTS=cdn.discordapp.com,media.discordapp.net
ENABLE_MEMBERS_INTENT=false
```

Bot lưu âm lượng trong SQLite. Khi khởi động lại, hãy tạo hàng chờ mới bằng `/play`. Dùng `/musicstatus` để xem trạng thái hiện tại và kết quả kiểm tra executable lúc startup.

## 5. Dashboard web (tùy chọn)

Dashboard có Tổng quan, Cấu hình server, Voice, Tickets và Nhật ký với đăng nhập Discord OAuth2. **Tắt mặc định**, chỉ chạy khi cấu hình đủ:

1. Discord Developer Portal → chọn ứng dụng bot → **OAuth2** → thêm Redirect URL **`http://localhost:3000/oauth/callback`** để phát triển nội bộ.
2. Lấy Application ID và Client Secret trên Discord Developer Portal. **Giữ Client Secret riêng tư**.
3. Cập nhật `.env`:

   ```env
   DASHBOARD_ENABLED=true
   DASHBOARD_PORT=3000
   DISCORD_CLIENT_ID=ID_UNG_DUNG
   DISCORD_CLIENT_SECRET=SECRET_RIENG_CUA_BAN
   OAUTH_REDIRECT_URI=http://localhost:3000/oauth/callback
   ```

4. Chạy `npm start`; mở `http://localhost:3000` và đăng nhập bằng Discord. Tài khoản phải đang ở server và có quyền **Manage Server** (hoặc là server owner).

Dashboard dùng OAuth state, cookie phiên HttpOnly SameSite, CSRF token, kiểm tra quyền phía server và giới hạn request. Khi triển khai public, dùng **HTTPS**, đặt `NODE_ENV=production`, và đặt cùng Redirect URL `https://TEN-MIEN/oauth/callback` trong Portal và `.env`. Các trang quản lý server chỉ áp dụng cho `GUILD_ID`. Bot Chat hỗ trợ danh sách server riêng bên dưới.

### Bot Chat

1. Đặt `BOT_CHAT_ENABLED=true`. Để dùng trang **Bot Chat**, bật `DASHBOARD_ENABLED=true` và dùng cấu hình OAuth2 ở trên. Nếu có thêm server đã mời bot, điền các ID vào `BOT_CHAT_GUILD_IDS`, cách nhau bằng dấu phẩy. Giới hạn 10 server tính cả `GUILD_ID`.
2. Trong Discord Developer Portal → **Bot**, bật **Message Content Intent** cho lịch sử và cập nhật tin nhắn. Khởi động lại bot để đăng ký `/botchat`. [Discord Gateway và Message Content Intent](https://docs.discord.com/developers/events/gateway#message-content-intent)
3. Đăng nhập Dashboard bằng tài khoản chủ server hoặc có **Administrator**. Vào **Bot Chat → Phân quyền** để chọn một role điều khiển của server. Role phải thuộc server, không do tích hợp quản lý và thấp hơn role cao nhất của quản trị viên thiết lập. Role được cấp chỉ mở trang Bot Chat nếu người dùng chưa có quyền Dashboard.
4. Cấp **View Channel** và **Read Message History** cho người điều khiển và bot trong từng kênh cần đọc. Cấp **Send Messages**, **Attach Files** hoặc **Embed Links** theo thao tác cần dùng. Người điều khiển cần **Manage Messages** để sửa và xóa tin do bot gửi. Bật tùy chọn ping trong giao diện hoặc đặt `mentions:True` nếu cần ping role, `@here` hoặc `@everyone`. Cả người điều khiển và bot cần **Mention Everyone**.

Bot Chat hỗ trợ kênh văn bản và kênh thông báo, lịch sử theo trang, cập nhật thêm/sửa/xóa qua SSE, reply, chỉnh sửa/xóa tin của bot và xem trước Embed. Nhấn **Enter** để gửi, **Shift + Enter** để xuống dòng. Dashboard nhận tối đa 2 ảnh PNG/JPEG/GIF/WebP hoặc tệp TXT cho mỗi tin, tối đa 2 MiB mỗi tệp. Nếu dùng reverse proxy, cho phép streaming SSE và tắt buffering cho `/api/botchat/events`.

`/botchat say`, `reply`, `embed`, `edit`, `delete` và `dm` dùng chung kiểm tra quyền với Dashboard và xác nhận riêng tư. Các lệnh trong kênh dùng kênh hiện tại hoặc tùy chọn `channel`. `dm` gửi cho một thành viên là người trong server. Slash command nhận tối đa một tệp theo cùng giới hạn. Khi Discord chưa xác nhận kết quả, kiểm tra kênh trước khi gửi lại. SQLite ghi mã yêu cầu và kết quả thao tác, nhật ký ghi ID liên quan và thời gian. Lịch sử tin nhắn được đọc trực tiếp từ Discord.

## 6. AI tùy chọn

Để bật `/ask`, cấu hình `AI_ENABLED=true`, `AI_API_KEY`, `AI_MODEL` và `AI_API_URL` trỏ tới endpoint tương thích **Responses API** qua HTTPS. HTTP được hỗ trợ cho endpoint loopback cục bộ. Giới hạn mỗi thành viên là một lượt mỗi 45 giây với timeout 20 giây.

## 7. Lưu dữ liệu và backup

SQLite được tạo tự động tại `DB_PATH` (mặc định `data/after-hours.sqlite`) và dùng WAL để lưu cấu hình, tickets, phòng Voice tạm, dữ liệu kiểm duyệt và nhật ký.

Khi nâng cấp database hiện có lên schema 4, bot tạo bản sao SQLite tại `.after-hours-pre-v4-*/backup.sqlite` cạnh `DB_PATH` trước khi bỏ các bảng đã ngừng sử dụng. Bản sao gồm dữ liệu đã commit trong WAL. Nếu sao lưu thất bại, startup dừng trước khi bỏ bảng. Giữ bản sao ở nơi riêng tư.

`npm run db:backup` tạo snapshot trực tuyến gồm dữ liệu WAL đã commit, chạy `integrity_check` và giữ 7 bản mới nhất theo mặc định. Có thể đặt `BACKUP_DIR` và `BACKUP_KEEP` cho CLI. `npm run db:check -- <file>` xác minh bản sao. `npm run db:restore -- <bản-sao> <file-mới>` tạo file đã xác minh toàn vẹn và từ chối ghi đè. SQLite snapshot chứa metadata của transcript. Sao lưu riêng thư mục transcript và cấu hình bằng quyền truy cập hạn chế.

Khi dùng hosting, lưu `DB_PATH` và thư mục transcript trên persistent volume. Mặc định, bot dùng thư mục `transcripts` cạnh database. Đặt `TRANSCRIPT_DIR` nếu đang dùng thư mục khác. Khi đổi hosting, chuyển cả database và các file `ticket-*.html` sang thư mục lưu mới.

## 8. Triển khai 24/7 bằng Railway hoặc VPS

Khi khởi động, bot đồng bộ registry gồm 37 lệnh tại `GUILD_ID`. Discord gỡ các lệnh đã nghỉ khỏi server này sau khi đồng bộ thành công. [Tài liệu đồng bộ lệnh guild của Discord](https://docs.discord.com/developers/interactions/application-commands#bulk-overwrite-guild-application-commands)

### Railway

1. Tạo repository GitHub rồi upload mã nguồn **không bao gồm `.env`, `node_modules/`, `data/` hay `logs/`**.
2. Railway → New Project → Deploy from GitHub Repo → chọn repo.
3. Chọn Node.js 24 LTS. Dùng `npm ci --omit=dev` để cài dependencies và `npm start` để chạy bot.
4. Trong **Variables**, thêm `DISCORD_TOKEN`, `GUILD_ID`, `ENABLE_MEMBERS_INTENT=false`, `DB_PATH` và các biến tùy chọn. Không thêm token vào source.
5. Gắn **Volume** đến một đường dẫn có thể ghi, ví dụ `/app/data`, rồi đặt `DB_PATH=/app/data/after-hours.sqlite`. Bot lưu transcript mặc định tại `/app/data/transcripts`.
6. Chỉ cần public domain/port nếu `DASHBOARD_ENABLED=true`. Với Dashboard, Railway cấp biến `PORT` và cần set `OAUTH_REDIRECT_URI` HTTPS trùng với Portal.
7. Kiểm tra logs và `/ping` sau deploy. Cấu hình restart-on-failure của hosting, theo dõi giới hạn gói tài nguyên.

**Lưu ý:** Không thể bảo đảm uptime 24/7 nếu gói hosting tự ngủ, hết quota hoặc bị mất kết nối Discord. Bot không cần mở máy tính cá nhân nếu đã chạy trên máy chủ luôn bật.

### Ubuntu hoặc Debian VPS

Dùng Node.js **24 LTS** cho Linux tại `/usr/local/bin/node` và `/usr/local/bin/npm`. Cài từ bản phân phối chính thức và kiểm tra checksum của bản tải xuống. Với kho riêng, dùng tài khoản quản trị thường đã có quyền đọc GitHub. [Node.js Releases](https://nodejs.org/en/about/previous-releases) · [Bản tải Node.js](https://nodejs.org/en/download)

Khi chuyển một bot đang chạy sang VPS, tạo snapshot đã kiểm tra theo mục 7. Sau khi tạo `/var/lib/after-hours`, nhập snapshot vào `after-hours.sqlite` và chuyển thư mục transcript sang `transcripts` trước khi khởi động dịch vụ. Gán quyền đọc/ghi dữ liệu cho tài khoản `after-hours`.

Từ thư mục checkout, chạy lần đầu:

```bash
sudo apt-get update
sudo apt-get install -y git ffmpeg curl ca-certificates util-linux
/usr/local/bin/node --version
/usr/local/bin/npm --version
id after-hours >/dev/null 2>&1 || sudo adduser --system --group --no-create-home after-hours
sudo install -d -o root -g after-hours -m 0750 /etc/after-hours
sudo install -d -o after-hours -g after-hours -m 0700 /var/lib/after-hours
sudo test -e /etc/after-hours/bot.env || sudo install -o root -g after-hours -m 0640 .env.example /etc/after-hours/bot.env
sudoedit /etc/after-hours/bot.env
sudo install -m 0644 deploy/after-hours.service deploy/after-hours-backup.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload
git fetch --prune origin
sudo bash deploy/update.sh "$PWD" origin/main
sudo systemctl enable after-hours.service
sudo systemctl enable --now after-hours-backup.timer
sudo systemd-analyze verify /etc/systemd/system/after-hours.service /etc/systemd/system/after-hours-backup.{service,timer}
curl -fsS http://127.0.0.1:3000/readyz
```

Trong `bot.env`, điền `DISCORD_TOKEN` và `GUILD_ID`. Khi bật Dashboard hoặc Bot Chat, điền OAuth2 và các biến ở mục 5. Unit giữ HTTP tại `127.0.0.1:3000`, database tại `/var/lib/after-hours/after-hours.sqlite` và transcript tại `/var/lib/after-hours/transcripts`. Dùng tài khoản `after-hours` cho dịch vụ và `systemctl reset-failed after-hours` sau khi sửa nguyên nhân khiến systemd chạm giới hạn restart. [Cấu hình systemd.service](https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html)

Trên VPS, chạy Music Doctor với cùng cấu hình của bot. Unit dùng FFmpeg của distro tại `/usr/bin/ffmpeg`. Cập nhật binary này bằng bản vá hệ điều hành. Nếu bản yt-dlp của distro không đáp ứng nguồn hiện tại, đặt `YTDLP_PATH` thành executable yt-dlp Linux đã kiểm tra. Dependency của release được cài trực tiếp trên VPS theo lockfile.

```bash
cd /opt/after-hours/current
sudo -u after-hours env DOTENV_CONFIG_PATH=/etc/after-hours/bot.env FFMPEG_PATH=/usr/bin/ffmpeg /usr/local/bin/node scripts/music-doctor.js
sudo journalctl -u after-hours -n 100
```

`/healthz` kiểm tra tiến trình HTTP. `/readyz` trả 200 khi Gateway, registry chính và SQLite sẵn sàng, hoặc 503 khi đang khởi động, mất Gateway hay đang dừng. `/api/health` yêu cầu quyền quản lý Dashboard và cung cấp uptime, RSS/heap, CPU tích lũy, độ trễ Discord, SQLite và trạng thái module. Log file giữ tối đa 4 file, khoảng 2 MiB mỗi file. `journalctl` dùng giới hạn lưu trữ của journald trên VPS.

**HTTPS cho Dashboard.** Trong virtual host HTTPS đã có chứng chỉ, thêm cấu hình Nginx sau. Đặt `OAUTH_REDIRECT_URI=https://TEN-MIEN/oauth/callback` trong Portal và `bot.env`. Khi proxy ở cùng máy, có thể bật `HTTP_TRUST_LOCAL_PROXY=true` để áp dụng rate limit theo IP do proxy ghi đè. [Nginx proxy module](https://nginx.org/en/docs/http/ngx_http_proxy_module.html)

```nginx
proxy_set_header Host $host;
proxy_set_header X-Real-IP $remote_addr;
proxy_set_header X-Forwarded-Proto $scheme;
location = /oauth/callback {
    access_log off;
    error_log /var/log/nginx/after-hours-oauth.log crit;
    proxy_pass http://127.0.0.1:3000;
}
location /api/botchat/events {
    proxy_http_version 1.1;
    proxy_buffering off;
    proxy_read_timeout 60s;
    proxy_pass http://127.0.0.1:3000;
}
location / {
    proxy_pass http://127.0.0.1:3000;
}
```

**Cập nhật và rollback.** Chạy `git fetch --prune origin` rồi `sudo bash deploy/update.sh "$PWD" origin/main` từ checkout. Có thể truyền commit hoặc tag đã kiểm chứng. Script cài `npm ci --omit=dev` bằng tài khoản gọi `sudo`, tạo snapshot trước khi đổi symlink `current`, rồi chờ `/readyz`. Nếu release mới thất bại, script chọn lại release trước và khởi động lại systemd. Các snapshot trước cập nhật nằm ở `/var/lib/after-hours/predeploy`, giữ 5 bản. Một lần rollback mã dùng lại cùng dữ liệu. Để chọn lại một commit cũ tương thích schema hiện hành, chạy script với commit đó. Kiểm tra `journalctl` và `/readyz` sau lần chuyển.

**Kiểm tra và phục hồi.** Timer lưu 7 snapshot ngày tại `/var/lib/after-hours/backups`. Chạy theo nhu cầu bằng `sudo systemctl start after-hours-backup.service`. Dùng CLI `check` và `restore` để xác minh bản phục hồi ở đường dẫn mới. Nếu cần đưa vào vận hành, dừng bot và timer, lưu riêng database đang dùng cùng các file phụ SQLite, rồi chuyển bản đã xác minh vào đường dẫn dịch vụ. Giữ bản gốc để rollback dữ liệu. Đồng bộ transcript đi kèm trước khi bật lại.

```bash
sudo systemctl list-timers after-hours-backup.timer
cd /opt/after-hours/current
sudo -u after-hours /usr/local/bin/node scripts/database.js check /var/lib/after-hours/after-hours.sqlite
sudo -u after-hours /usr/local/bin/node scripts/database.js restore \
  /var/lib/after-hours/backups/TEN-BAN-SAO.sqlite /var/lib/after-hours/restore-test.sqlite
```

## 9. Kiểm thử và giới hạn xác minh

```powershell
npm run check
npm test
npm run verify
```

Bộ kiểm thử cục bộ bao gồm startup và shutdown, đồng bộ lệnh, sao lưu và migration SQLite, kiểm duyệt, Ticket, Voice, Dashboard HTTP, Bot Chat với OAuth2 và Discord giả lập, cùng vòng đời phát nhạc giả lập. Music Doctor kiểm tra executable tại chỗ. Kiểm thử Bot Chat qua Discord/OAuth2 thật và phát nhạc trong Voice cần môi trường Discord được phép sử dụng.

Trước khi đánh dấu **Production Ready**, chạy smoke test trên một VPS Linux và server Discord được cấp quyền. Kiểm tra `/ping`, OAuth2, vai trò Bot Chat, một thao tác gửi/sửa/xóa tin, ticket và temporary Voice. Phát thử nguồn đang dùng, ngắt Voice rồi kiểm tra queue và subprocess đã dọn. Xác minh SIGTERM, restart sau crash thử nghiệm, mất mạng và reboot VPS. Kiểm tra `/readyz` từ 503 về 200 và xác minh snapshot bằng restore vào file thử.

Soak test 24–72 giờ trên VPS tương đương production. Ghi `/readyz`, RAM/CPU, số lần restart, dung lượng log/backup và lỗi `ERROR`/`FATAL`. Chạy lặp nguồn Music và thao tác Dashboard trong phạm vi được cho phép. So sánh RSS ở các thời điểm nhàn rỗi sau mỗi đợt tải. Điều kiện đạt gồm không có xu hướng tăng RAM sau tải, không mất dữ liệu, backup ngày khôi phục được và không có lỗi nghiêm trọng chưa giải trình. Ghi kết quả thật và cửa sổ theo dõi vào tracker.

Trong mỗi đợt phát hành, chạy `npm audit --omit=dev` và xử lý hoặc giải trình Critical/High. Nếu phát hiện credential đã lộ, quản trị viên rotate ở Discord Developer Portal hoặc nhà cung cấp API, cập nhật file cấu hình và khởi động lại. Với OAuth secret bị lộ, restart để kết thúc các phiên cũ.

## 10. Cấu trúc thư mục

```text
after-hours-bot/
├── index.js                # Chạy bot và đăng ký lệnh
├── src/
│   ├── command-definitions.js
│   ├── dispatcher.js
│   ├── config.js, db.js, logger.js, scheduler.js, utils.js
│   ├── features/
│   │   ├── general.js, settings.js, members.js, moderation.js
│   │   ├── tickets.js, ticket-transcript.js, voice.js
│   │   └── ai.js, music.js, music-runtime.js
│   └── dashboard/
│       ├── server.js, access.js, botchat.js
│       └── public/ (Dashboard và Bot Chat)
├── tests/                  # Tests Node.js
├── scripts/                # Cú pháp, Music Doctor, backup và restore
├── deploy/                 # Unit systemd và script cập nhật VPS
├── data/                   # SQLite tự tạo (không commit)
├── logs/                   # Log tự tạo (không commit)
├── .env.example
├── .gitignore
├── START_BOT.bat
├── package.json, package-lock.json
└── README.md
```

**Hỗ trợ nâng cấp:** Các chức năng cũ đã được chuyển thành module thay vì đặt tất cả code trong `index.js`. Lệnh cũ vẫn giữ alias cho người đã dùng bot phiên bản ban đầu.
