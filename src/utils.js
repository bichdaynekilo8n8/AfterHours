const {MessageFlags,PermissionFlagsBits,EmbedBuilder} = require('discord.js');
const COLOR = 0x8b5cf6;
const ephemeral = (message) => ({content:String(message),flags:MessageFlags.Ephemeral,allowedMentions:{parse:[]}});
function embed(title,description) {return new EmbedBuilder().setColor(COLOR).setTitle(title).setDescription(description||null).setTimestamp();}
function hasManage(interaction) {return Boolean(interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild));}
function requireManage(interaction) {if(!interaction.guild||!hasManage(interaction)) return interaction.reply(ephemeral('⛔ Bạn cần quyền Quản lý server (Manage Server).'));return null;}
const mention = id => `<@${id}>`;
function clean(s,max=180){return String(s||'').replace(/[@\u0000-\u001F\u007F]/g,' ').trim().slice(0,max);}
function safeName(s) {return clean(s,64).replace(/[\\/#:@]/g,'-')||'phong-rieng';}
function formatDuration(sec){let s=Math.max(0,Math.floor(sec));return `${Math.floor(s/3600)} giờ ${Math.floor(s%3600/60)} phút`}
function vnDate(ms) {return new Intl.DateTimeFormat('vi-VN',{timeZone:'Asia/Ho_Chi_Minh',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'}).format(ms)}
function canAccessRoom(interaction,room){return Boolean(room&&(room.owner_id===interaction.user.id||interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels)));}
function isSnowflake(s){return /^\d{17,22}$/.test(String(s));}
function escapeHtml(s){return String(s).replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function replyError(e){const code=e?.code||e?.status; return code===50013?'Bot chưa có quyền cần thiết.':code===10003?'Kênh không còn tồn tại.':'Có lỗi xảy ra. Hãy thử lại hoặc liên hệ quản trị.';}
module.exports={COLOR,ephemeral,embed,hasManage,requireManage,mention,clean,safeName,formatDuration,vnDate,canAccessRoom,isSnowflake,escapeHtml,replyError};
