const {SlashCommandBuilder, PermissionFlagsBits,ChannelType} = require('discord.js');
const admin=PermissionFlagsBits.ManageGuild;
const chatChannel=o=>o.setName('channel').setDescription('Kênh văn bản, mặc định là kênh hiện tại').addChannelTypes(ChannelType.GuildText,ChannelType.GuildAnnouncement);
const chatContent=o=>o.setName('content').setDescription('Nội dung tin nhắn').setMaxLength(2000);
const chatFile=o=>o.setName('file').setDescription('Ảnh hoặc tệp TXT, tối đa 2 MiB');
const chatMentions=o=>o.setName('mentions').setDescription('Xác nhận cho phép ping @everyone, @here và role nếu đủ quyền');
const chatMessage=o=>o.setName('message').setDescription('ID tin nhắn trong kênh đã chọn').setRequired(true);
const botChatDefinition=new SlashCommandBuilder().setName('botchat').setDescription('Gửi và quản lý tin nhắn bằng After Hours Bot')
 .addSubcommand(s=>s.setName('say').setDescription('Gửi tin nhắn').addStringOption(chatContent).addAttachmentOption(chatFile).addChannelOption(chatChannel).addBooleanOption(chatMentions))
 .addSubcommand(s=>s.setName('reply').setDescription('Trả lời tin nhắn trong kênh').addStringOption(chatMessage).addStringOption(chatContent).addAttachmentOption(chatFile).addChannelOption(chatChannel).addBooleanOption(chatMentions))
 .addSubcommand(s=>s.setName('embed').setDescription('Gửi Embed').addStringOption(o=>o.setName('title').setDescription('Tiêu đề').setMaxLength(256))
  .addStringOption(o=>o.setName('description').setDescription('Mô tả').setMaxLength(4096)).addStringOption(o=>o.setName('color').setDescription('Màu HEX, ví dụ #9B87F5').setMaxLength(7))
  .addStringOption(o=>o.setName('footer').setDescription('Chân trang').setMaxLength(2048)).addStringOption(o=>o.setName('url').setDescription('Liên kết tiêu đề HTTPS').setMaxLength(2048)).addStringOption(chatContent)
  .addAttachmentOption(chatFile).addChannelOption(chatChannel).addBooleanOption(chatMentions))
 .addSubcommand(s=>s.setName('edit').setDescription('Sửa tin nhắn do bot gửi').addStringOption(chatMessage).addStringOption(o=>chatContent(o).setRequired(true)).addChannelOption(chatChannel).addBooleanOption(chatMentions))
 .addSubcommand(s=>s.setName('delete').setDescription('Xóa tin nhắn do bot gửi').addStringOption(chatMessage).addChannelOption(chatChannel))
 .addSubcommand(s=>s.setName('dm').setDescription('Gửi DM cho một thành viên trong server').addUserOption(o=>o.setName('user').setDescription('Thành viên nhận tin').setRequired(true)).addStringOption(chatContent).addAttachmentOption(chatFile));

const commands=[
 new SlashCommandBuilder().setName('ping').setDescription('Kiểm tra bot và độ trễ'),
 new SlashCommandBuilder().setName('help').setDescription('Xem hướng dẫn các nhóm chức năng'),
 new SlashCommandBuilder().setName('serverinfo').setDescription('Thông tin chi tiết về server'),
 new SlashCommandBuilder().setName('avatar').setDescription('Xem ảnh đại diện của một thành viên').addUserOption(o=>o.setName('user').setDescription('Thành viên cần xem')),
 // Quản trị Discord: quyền mặc định chỉ giúp ẩn lệnh; quyền được kiểm tra lại tại runtime.
 new SlashCommandBuilder().setName('ban').setDescription('Cấm người dùng khỏi server').setDefaultMemberPermissions(PermissionFlagsBits.BanMembers)
  .addUserOption(o=>o.setName('user').setDescription('Người cần ban').setRequired(true))
  .addStringOption(o=>o.setName('reason').setDescription('Lý do (tùy chọn)').setMaxLength(400))
  .addIntegerOption(o=>o.setName('delete_days').setDescription('Xóa tin nhắn 0–7 ngày trước khi ban').setMinValue(0).setMaxValue(7)),
 new SlashCommandBuilder().setName('unban').setDescription('Gỡ ban theo User ID').setDefaultMemberPermissions(PermissionFlagsBits.BanMembers)
  .addStringOption(o=>o.setName('id').setDescription('Discord User ID').setRequired(true).setMinLength(17).setMaxLength(22))
  .addStringOption(o=>o.setName('reason').setDescription('Lý do').setMaxLength(400)),
 new SlashCommandBuilder().setName('kick').setDescription('Mời thành viên ra khỏi server').setDefaultMemberPermissions(PermissionFlagsBits.KickMembers)
  .addUserOption(o=>o.setName('user').setDescription('Thành viên cần kick').setRequired(true))
  .addStringOption(o=>o.setName('reason').setDescription('Lý do').setMaxLength(400)),
 new SlashCommandBuilder().setName('mute').setDescription('Timeout thành viên tối đa 28 ngày').setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
  .addUserOption(o=>o.setName('user').setDescription('Thành viên cần mute').setRequired(true))
  .addIntegerOption(o=>o.setName('minutes').setDescription('Thời gian (phút), tối đa 40320').setRequired(true).setMinValue(1).setMaxValue(40320))
  .addStringOption(o=>o.setName('reason').setDescription('Lý do').setMaxLength(400)),
 new SlashCommandBuilder().setName('unmute').setDescription('Gỡ timeout thành viên').setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
  .addUserOption(o=>o.setName('user').setDescription('Thành viên cần gỡ mute').setRequired(true))
  .addStringOption(o=>o.setName('reason').setDescription('Lý do').setMaxLength(400)),
 new SlashCommandBuilder().setName('warn').setDescription('Ghi cảnh cáo cho thành viên').setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
  .addUserOption(o=>o.setName('user').setDescription('Thành viên cần cảnh cáo').setRequired(true))
  .addStringOption(o=>o.setName('reason').setDescription('Lý do').setRequired(true).setMaxLength(400)),
 new SlashCommandBuilder().setName('warnings').setDescription('Xem cảnh cáo của bản thân hoặc thành viên')
  .addUserOption(o=>o.setName('user').setDescription('Quản trị viên mới có thể xem người khác')),
 new SlashCommandBuilder().setName('unwarn').setDescription('Gỡ cảnh cáo theo mã').setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
  .addIntegerOption(o=>o.setName('id').setDescription('Mã cảnh cáo').setRequired(true).setMinValue(1)),
 new SlashCommandBuilder().setName('clear').setDescription('Xóa tin nhắn mới, không xóa tin ghim').setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
  .addIntegerOption(o=>o.setName('amount').setDescription('Số tin gần nhất (1–100)').setRequired(true).setMinValue(1).setMaxValue(100)),
 new SlashCommandBuilder().setName('slowmode').setDescription('Đặt thời gian chờ gửi tin nhắn').setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
  .addIntegerOption(o=>o.setName('seconds').setDescription('0 để tắt, tối đa 21600 giây').setRequired(true).setMinValue(0).setMaxValue(21600)),
 new SlashCommandBuilder().setName('lock').setDescription('Khóa gửi tin nhắn của @everyone tại kênh').setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels),
 new SlashCommandBuilder().setName('unlock').setDescription('Khôi phục quyền @everyone đã khóa bằng bot').setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels),
 new SlashCommandBuilder().setName('nick').setDescription('Đổi biệt danh của thành viên').setDefaultMemberPermissions(PermissionFlagsBits.ManageNicknames)
  .addUserOption(o=>o.setName('user').setDescription('Thành viên cần đổi tên').setRequired(true))
  .addStringOption(o=>o.setName('nickname').setDescription('Tên mới (bỏ trống để đặt lại)').setMaxLength(32))
  .addStringOption(o=>o.setName('reason').setDescription('Lý do').setMaxLength(400)),
 new SlashCommandBuilder().setName('modlog').setDescription('Xem nhật ký quản trị gần đây').setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
  .addIntegerOption(o=>o.setName('count').setDescription('Số dòng 1–20').setMinValue(1).setMaxValue(20)),
 new SlashCommandBuilder().setName('ticketpanel').setDescription('Đăng bảng tạo ticket (lệnh cũ)').setDefaultMemberPermissions(admin),
 new SlashCommandBuilder().setName('close').setDescription('Đóng ticket hiện tại (lệnh cũ)'),
 new SlashCommandBuilder().setName('config').setDescription('Thiết lập hệ thống (Admin)').setDefaultMemberPermissions(admin)
  .addSubcommand(s=>s.setName('welcome').setDescription('Cấu hình kênh chào').addBooleanOption(o=>o.setName('enabled').setDescription('Bật/tắt').setRequired(true)).addChannelOption(o=>o.setName('channel').setDescription('Kênh chào').addChannelTypes(ChannelType.GuildText)))
  .addSubcommand(s=>s.setName('goodbye').setDescription('Cấu hình kênh tạm biệt').addBooleanOption(o=>o.setName('enabled').setDescription('Bật/tắt').setRequired(true)).addChannelOption(o=>o.setName('channel').setDescription('Kênh tạm biệt').addChannelTypes(ChannelType.GuildText)))
  .addSubcommand(s=>s.setName('autorole').setDescription('Cấu hình role tự động').addBooleanOption(o=>o.setName('enabled').setDescription('Bật/tắt').setRequired(true)).addRoleOption(o=>o.setName('role').setDescription('Role cho người mới')))
  .addSubcommand(s=>s.setName('ticket').setDescription('Cấu hình ticket').addChannelOption(o=>o.setName('category').setDescription('Nhóm kênh ticket').addChannelTypes(ChannelType.GuildCategory)).addRoleOption(o=>o.setName('staff').setDescription('Role hỗ trợ')))
  .addSubcommand(s=>s.setName('voice').setDescription('Cấu hình phòng tạo voice').addChannelOption(o=>o.setName('lobby').setDescription('Kênh bấm vào để tạo phòng').addChannelTypes(ChannelType.GuildVoice).setRequired(true)))
  .addSubcommand(s=>s.setName('modlog').setDescription('Cấu hình kênh nhật ký quản trị').addBooleanOption(o=>o.setName('enabled').setDescription('Bật/tắt').setRequired(true)).addChannelOption(o=>o.setName('channel').setDescription('Kênh nhật ký').addChannelTypes(ChannelType.GuildText))),
 new SlashCommandBuilder().setName('ticket').setDescription('Quản lý ticket')
  .addSubcommand(s=>s.setName('setup').setDescription('Đăng ticket panel (Admin)'))
  .addSubcommand(s=>s.setName('close').setDescription('Đóng ticket đang mở'))
  .addSubcommand(s=>s.setName('add').setDescription('Thêm người vào ticket').addUserOption(o=>o.setName('user').setDescription('Người được thêm').setRequired(true)))
  .addSubcommand(s=>s.setName('remove').setDescription('Xóa người khỏi ticket').addUserOption(o=>o.setName('user').setDescription('Người bị xóa').setRequired(true))),
 new SlashCommandBuilder().setName('voice').setDescription('Điều khiển phòng voice riêng')
  .addSubcommand(s=>s.setName('lock').setDescription('Khóa phòng'))
  .addSubcommand(s=>s.setName('unlock').setDescription('Mở khóa phòng'))
  .addSubcommand(s=>s.setName('limit').setDescription('Giới hạn thành viên').addIntegerOption(o=>o.setName('number').setDescription('0–99 (0: không giới hạn)').setMinValue(0).setMaxValue(99).setRequired(true)))
  .addSubcommand(s=>s.setName('rename').setDescription('Đổi tên phòng').addStringOption(o=>o.setName('name').setDescription('Tên mới').setMaxLength(64).setRequired(true)))
  .addSubcommand(s=>s.setName('kick').setDescription('Đưa thành viên ra khỏi phòng').addUserOption(o=>o.setName('user').setDescription('Thành viên').setRequired(true)))
  .addSubcommand(s=>s.setName('claim').setDescription('Nhận quyền chủ phòng khi chủ cũ vắng mặt'))
  .addSubcommand(s=>s.setName('transfer').setDescription('Chuyển quyền chủ phòng cho thành viên cùng phòng').addUserOption(o=>o.setName('user').setDescription('Chủ phòng mới').setRequired(true)))
  .addSubcommand(s=>s.setName('info').setDescription('Xem thông tin phòng')),
 new SlashCommandBuilder().setName('ask').setDescription('Hỏi AI (chỉ khi đã bật)').addStringOption(o=>o.setName('question').setDescription('Câu hỏi').setMaxLength(1200).setRequired(true))
,
 // 🌙 Music: các nút điều khiển cũng áp dụng kiểm tra cùng Voice.
 new SlashCommandBuilder().setName('play').setDescription('Phát nhạc qua URL hoặc tên bài hát')
  .addStringOption(o=>o.setName('query').setDescription('Link YouTube, SoundCloud, Spotify, Apple Music hoặc từ khóa').setRequired(true).setMaxLength(500)),
 new SlashCommandBuilder().setName('pause').setDescription('Tạm dừng phát nhạc'),
 new SlashCommandBuilder().setName('resume').setDescription('Tiếp tục phát nhạc'),
 new SlashCommandBuilder().setName('skip').setDescription('Bỏ qua bài đang phát'),
 new SlashCommandBuilder().setName('stop').setDescription('Dừng nhạc và xóa hàng chờ'),
 new SlashCommandBuilder().setName('queue').setDescription('Xem tối đa 10 bài trong hàng chờ'),
 new SlashCommandBuilder().setName('nowplaying').setDescription('Xem bài hiện tại và nút điều khiển'),
 new SlashCommandBuilder().setName('loop').setDescription('Bật / tắt chế độ lặp')
  .addStringOption(o=>o.setName('mode').setDescription('Chế độ lặp').addChoices({name:'Tắt',value:'off'},{name:'Một bài',value:'track'},{name:'Cả hàng chờ',value:'queue'})),
 new SlashCommandBuilder().setName('shuffle').setDescription('Trộn ngẫu nhiên hàng chờ'),
 new SlashCommandBuilder().setName('volume').setDescription('Chỉnh âm lượng phát nhạc')
  .addIntegerOption(o=>o.setName('percent').setDescription('Mức âm lượng từ 1 đến 150%').setMinValue(1).setMaxValue(150).setRequired(true)),
 new SlashCommandBuilder().setName('leave').setDescription('Cho Music Bot rời phòng Voice'),
 new SlashCommandBuilder().setName('musicstatus').setDescription('Kiểm tra thư viện và môi trường phát nhạc'),
 botChatDefinition
];
module.exports={commands,botChatDefinition};
