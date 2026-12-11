// Moderation: all privileged actions verify live Discord permissions and role hierarchy.
const {PermissionFlagsBits: P,MessageFlags,ChannelType,RESTJSONErrorCodes} = require('discord.js');
const {audit,setting}=require('../db');
const {clean,isSnowflake,vnDate}=require('../utils');
const {log,redact}=require('../logger');

const DAY_MS=24*60*60*1000;
const MAX_TIMEOUT_MINUTES=28*24*60;
const pendingChannelLocks=new Set();
const PERMISSIONS={
 ban:P.BanMembers,unban:P.BanMembers,kick:P.KickMembers,
 mute:P.ModerateMembers,unmute:P.ModerateMembers,
 warn:P.ModerateMembers,unwarn:P.ModerateMembers,modlog:P.ModerateMembers,
 clear:P.ManageMessages,slowmode:P.ManageChannels,
 lock:P.ManageChannels,unlock:P.ManageChannels,nick:P.ManageNicknames
};
function hasPermission(member,flag){return Boolean(member?.permissions?.has(flag));}
function targetRestriction(guild,actor,bot,target,action){
 if(!target)return 'Không tìm thấy thành viên trong server.';
 if(target.id===guild.ownerId)return 'Không thể quản lý chủ sở hữu server.';
 if(target.id===actor.id)return 'Không thể tự thực hiện hành động này.';
 if(target.id===bot.id)return 'Không thể thực hiện lệnh lên chính bot.';
 if(actor.id!==guild.ownerId && actor.roles.highest.comparePositionTo(target.roles.highest)<=0)return 'Role của bạn phải cao hơn role người được chọn.';
 if(bot.roles.highest.comparePositionTo(target.roles.highest)<=0)return 'Role của bot phải cao hơn role người được chọn.';
 const property={ban:'bannable',kick:'kickable',mute:'moderatable',unmute:'moderatable',nick:'manageable'}[action];
 if(property && target[property]===false)return 'Discord không cho phép bot thực hiện hành động với thành viên này.';
 return null;
}
function humanReason(i){return clean(redact(i.options.getString('reason')||'Không cung cấp lý do'),400);}
function auditReason(reason,moderatorId){return clean(`[After Hours] ${clean(reason,100)} | moderator:${moderatorId}`,180);}
function reply(i,content){return i.editReply({content:redact(content).slice(0,1950),allowedMentions:{parse:[]}});}
async function logAction(i,db,action,details){
 audit(db,i.guildId,i.user.id,`mod.${action}`,JSON.stringify(details));
 const channelId=setting(db,i.guildId,'modlog_channel');
 if(!channelId)return;
 try{
  const channel=await i.guild.channels.fetch(channelId).catch(()=>null);
  if(!channel||channel.type!==ChannelType.GuildText)return;
  await channel.send({content:`🛡️ **${action.toUpperCase()}** | Mod: <@${i.user.id}> | ${clean(details.target||details.channel||'—',70)}\n${clean(details.reason||details.note||'',320)}`,allowedMentions:{parse:[]}});
 }catch(error){log('WARN','Moderation log channel unavailable',error.message);}
}
async function actorAndBot(i,permission,needBot=true){
 const guild=i.guild;
 const [actor,bot]=await Promise.all([
  guild.members.fetch({user:i.user.id,force:true}).catch(()=>null),
  guild.members.fetchMe({force:true}).catch(()=>null)
 ]);
 if(!actor||!bot)return {error:'Không xác minh được thành viên hoặc quyền của bot.'};
 if(!hasPermission(actor,permission))return {error:'Bạn không có quyền Discord cần thiết cho lệnh này.'};
 if(needBot&&!hasPermission(bot,permission))return {error:'Bot chưa có quyền Discord cần thiết. Hãy kiểm tra role bot.'};
 return {actor,bot};
}
function effectiveChannelPermission(channel,member,flag){return Boolean(channel.permissionsFor(member)?.has(flag));}
function channelRestriction(i,actor,bot,flag){
 if(!effectiveChannelPermission(i.channel,actor,flag))return 'Bạn không có quyền tương ứng tại kênh này.';
 if(!effectiveChannelPermission(i.channel,bot,flag))return 'Bot không có quyền tương ứng tại kênh này.';
 return null;
}
async function fetchTarget(guild,userId){
 try{
  const member=await guild.members.fetch({user:userId,force:true});
  if(member?.id!==userId)throw Error('Discord không trả về thành viên cần xác minh.');
  return member;
 }catch(error){
  if(error.code===RESTJSONErrorCodes.UnknownMember)return null;
  throw error;
 }
}
async function verifyTarget(guild,actor,bot,userId,action,allowAbsent=false){
 if(userId===actor.id||userId===guild.ownerId||userId===bot.id){
  return {error:'⛔ Không thể thực hiện lệnh lên bản thân, chủ server hoặc bot.'};
 }
 try{
  const member=await fetchTarget(guild,userId);
  if(!member)return allowAbsent?{}:{error:'⚠️ Thành viên không còn trong server.'};
  const restriction=targetRestriction(guild,actor,bot,member,action);
  return restriction?{error:`⛔ ${restriction}`}:{member};
 }catch(error){
  log('WARN','Không xác minh được thành viên mục tiêu',error);
  const permissionError=[RESTJSONErrorCodes.MissingPermissions,RESTJSONErrorCodes.MissingAccess].includes(error.code);
  return {error:permissionError?'⛔ Bot thiếu quyền hoặc không truy cập được thành viên.':'⚠️ Không xác minh được thành viên qua Discord. Hãy thử lại.'};
 }
}
function listWarnings(db,guildId,userId){return db.prepare('SELECT id,reason,moderator_id,created_at FROM moderation_warnings WHERE guild_id=? AND user_id=? AND removed_at IS NULL ORDER BY id DESC LIMIT 10').all(guildId,userId);}
function previousSend(overwrite){if(!overwrite)return -1;if(overwrite.allow.has(P.SendMessages))return 1;if(overwrite.deny.has(P.SendMessages))return 0;return -1;}

async function handle(i,db){
 const name=i.commandName;
 await i.deferReply({flags:MessageFlags.Ephemeral});
 const needsBot=!['warn','unwarn','modlog'].includes(name);
 const info=await actorAndBot(i,PERMISSIONS[name]||P.ModerateMembers,needsBot && name!=='warnings');
 const {actor,bot}=info;
 const guild=i.guild;
 // Members are permitted to view only their own warning history.
 if(name==='warnings'){
  const selected=i.options.getUser('user');
  if(selected&&selected.id!==i.user.id&&(!actor||!hasPermission(actor,P.ModerateMembers)))return reply(i,'⛔ Bạn chỉ có thể xem cảnh cáo của mình.');
  const id=selected?.id||i.user.id;const warnings=listWarnings(db,i.guildId,id);
  return reply(i,warnings.length?`📋 **Cảnh cáo đang có của <@${id}>** (10 mục mới nhất):\n${warnings.map(w=>`#${w.id} · ${vnDate(w.created_at)} · ${clean(w.reason,160)}`).join('\n')}`:`✅ <@${id}> hiện không có cảnh cáo đang hiệu lực.`);
 }
 if(info.error)return reply(i,`⛔ ${info.error}`);
 if(name==='modlog'){
  const n=i.options.getInteger('count')||10;
  const entries=db.prepare("SELECT action,actor_id,details,created_at FROM audit WHERE guild_id=? AND action LIKE 'mod.%' ORDER BY id DESC LIMIT ?").all(i.guildId,n);
  return reply(i,entries.length?`🛡️ **Nhật ký quản trị gần đây**\n${entries.map(e=>{let d={};try{d=JSON.parse(e.details||'{}')}catch{}return `${vnDate(e.created_at)} · ${e.action.slice(4)} · ${e.actor_id||'—'} · ${clean(d.target||d.channel||d.note||'',95)}`;}).join('\n')}`:'Chưa có nhật ký quản trị.');
 }
 if(name==='unwarn'){
  const id=i.options.getInteger('id',true);
  const row=db.prepare('SELECT * FROM moderation_warnings WHERE id=? AND guild_id=? AND removed_at IS NULL').get(id,i.guildId);
  if(!row)return reply(i,'⚠️ Không tìm thấy cảnh cáo đang hiệu lực trong server này.');
  const target=await verifyTarget(guild,actor,bot,row.user_id,name,true);
  if(target.error)return reply(i,target.error);
  const result=db.prepare('UPDATE moderation_warnings SET removed_at=?,removed_by=? WHERE id=? AND guild_id=? AND removed_at IS NULL').run(Date.now(),i.user.id,id,i.guildId);
  if(!result.changes)return reply(i,'⚠️ Cảnh cáo đã được gỡ trước đó.');
  await logAction(i,db,'unwarn',{target:row.user_id,note:`Gỡ cảnh cáo #${id}`});
  return reply(i,`✅ Đã gỡ cảnh cáo **#${id}** của <@${row.user_id}>.`);
 }
 if(name==='unban'){
  const id=i.options.getString('id',true).trim();
  if(!isSnowflake(id))return reply(i,'⚠️ ID phải là Discord User ID hợp lệ (17–22 chữ số).');
  if([actor.id,guild.ownerId,bot.id].includes(id))return reply(i,'⛔ Không thể thực hiện lệnh lên bản thân, chủ server hoặc bot.');
  const ban=await guild.bans.fetch({user:id,force:true}).catch(e=>{if(e.code===RESTJSONErrorCodes.UnknownBan)return null;throw e;});
  if(!ban)return reply(i,'⚠️ Người dùng này không có trong danh sách bị ban.');
  const reason=humanReason(i);
  await guild.bans.remove(id,auditReason(reason,i.user.id));
  await logAction(i,db,'unban',{target:id,reason});
  return reply(i,`✅ Đã gỡ ban cho **${id}**. Lý do: ${reason}`);
 }
 if(['ban','kick','mute','unmute','warn','nick'].includes(name)){
  const user=i.options.getUser('user',true);
  // Ban accepts a Discord user that is no longer a member, but must check hierarchy for members.
  const {member,error}=await verifyTarget(guild,actor,bot,user.id,name,name==='ban');
  if(error)return reply(i,error);
  const reason=humanReason(i);
  if(name==='ban'){
   const days=i.options.getInteger('delete_days')??0;
   if(!Number.isInteger(days)||days<0||days>7)return reply(i,'⚠️ Chỉ chọn xóa tin nhắn từ 0 đến 7 ngày.');
   await guild.members.ban(user.id,{deleteMessageSeconds:days*86400,reason:auditReason(reason,i.user.id)});
   await logAction(i,db,'ban',{target:user.id,reason,note:`Xóa tin nhắn ${days} ngày`});
   return reply(i,`🔨 Đã ban **${clean(user.username,70)}** (${user.id}). Lý do: ${reason}`);
  }
  if(name==='kick'){
   await member.kick(auditReason(reason,i.user.id));await logAction(i,db,'kick',{target:user.id,reason});
   return reply(i,`👢 Đã kick **${clean(user.username,70)}**. Lý do: ${reason}`);
  }
  if(name==='mute'){
   if(hasPermission(member,P.Administrator))return reply(i,'⛔ Không thể timeout thành viên có quyền Administrator.');
   const minutes=i.options.getInteger('minutes',true);
   if(!Number.isInteger(minutes)||minutes<1||minutes>MAX_TIMEOUT_MINUTES)return reply(i,'⚠️ Chỉ chọn thời gian từ 1 phút đến 28 ngày.');
   await member.timeout(Math.min(minutes*60000,28*DAY_MS-10000),auditReason(reason,i.user.id));
   await logAction(i,db,'mute',{target:user.id,reason,note:`${minutes} phút`});
   return reply(i,`🔇 Đã timeout <@${user.id}> trong **${minutes} phút**. Lý do: ${reason}`);
  }
  if(name==='unmute'){
   await member.timeout(null,auditReason(reason,i.user.id));await logAction(i,db,'unmute',{target:user.id,reason});
   return reply(i,`🔊 Đã gỡ timeout của <@${user.id}>.`);
  }
  if(name==='warn'){
   const now=Date.now();const row=db.prepare('INSERT INTO moderation_warnings(guild_id,user_id,moderator_id,reason,created_at) VALUES(?,?,?,?,?)').run(i.guildId,user.id,i.user.id,reason,now);
   await logAction(i,db,'warn',{target:user.id,reason,note:`#${row.lastInsertRowid}`});
   return reply(i,`⚠️ Đã cảnh cáo <@${user.id}> — mã **#${row.lastInsertRowid}**. Lý do: ${reason}`);
  }
  if(name==='nick'){
   const nickname=clean(i.options.getString('nickname')||'',32);
   await member.setNickname(nickname||null,auditReason(reason,i.user.id));
   await logAction(i,db,'nick',{target:user.id,reason,note:nickname||'Đặt lại tên'});
   return reply(i,`✅ Đã ${nickname?`đổi biệt danh của <@${user.id}> thành **${nickname}**`:`đặt lại biệt danh của <@${user.id}>`}.`);
  }
 }
 if(['clear','slowmode','lock','unlock'].includes(name)){
  const channel=i.channel;
  if(!channel||channel.type!==ChannelType.GuildText)return reply(i,'⚠️ Lệnh này chỉ dùng trong kênh văn bản thường.');
  if(name==='clear'){
   const check=channelRestriction(i,actor,bot,P.ManageMessages);if(check)return reply(i,`⛔ ${check}`);
   if(!effectiveChannelPermission(channel,bot,P.ReadMessageHistory)||!effectiveChannelPermission(channel,bot,P.ViewChannel))return reply(i,'⛔ Bot cần quyền View Channel và Read Message History.');
   const count=i.options.getInteger('amount',true);
   const messages=await channel.messages.fetch({limit:count});
   const recent=[...messages.values()].filter(m=>!m.pinned&&Date.now()-m.createdTimestamp<14*DAY_MS-60000);
   let deleted=0;
   if(recent.length===1){await recent[0].delete();deleted=1;}
   else if(recent.length>1){const result=await channel.bulkDelete(recent,true);deleted=result.size;}
   await logAction(i,db,'clear',{channel:channel.id,note:`Đã xóa ${deleted}/${count}`});
   return reply(i,`🧹 Đã xóa **${deleted}** tin nhắn. Bỏ qua tin ghim và tin cũ hơn 14 ngày.`);
  }
  if(name==='slowmode'){
   const check=channelRestriction(i,actor,bot,P.ManageChannels);if(check)return reply(i,`⛔ ${check}`);
   const seconds=i.options.getInteger('seconds',true);
   await channel.setRateLimitPerUser(seconds,auditReason('Cập nhật slowmode',i.user.id));
   await logAction(i,db,'slowmode',{channel:channel.id,note:`${seconds} giây`});
   return reply(i,seconds?`🐢 Đã bật slowmode **${seconds} giây** tại <#${channel.id}>.`:`✅ Đã tắt slowmode tại <#${channel.id}>.`);
  }
  if(!hasPermission(actor,P.ManageRoles)||!hasPermission(bot,P.ManageRoles))return reply(i,'⛔ Khóa kênh cần thêm quyền Manage Roles cho bạn và bot.');
  const check=channelRestriction(i,actor,bot,P.ManageChannels)||channelRestriction(i,actor,bot,P.ManageRoles);
  if(check)return reply(i,`⛔ ${check}`);
  const lockKey=`${i.guildId}:${channel.id}`;
  if(pendingChannelLocks.has(lockKey))return reply(i,'⚠️ Kênh đang được cập nhật quyền. Hãy thử lại.');
  pendingChannelLocks.add(lockKey);
  try{
  const stored=db.prepare('SELECT * FROM channel_locks WHERE guild_id=? AND channel_id=?').get(i.guildId,channel.id);
  const everyone=guild.roles.everyone;
  if(name==='lock'){
   if(stored)return reply(i,'🔒 Kênh này đã được khóa bằng bot.');
   const old=previousSend(channel.permissionOverwrites.cache.get(everyone.id));
   await channel.permissionOverwrites.edit(everyone,{SendMessages:false},{reason:auditReason('Khóa kênh',i.user.id)});
   try{db.prepare('INSERT INTO channel_locks(guild_id,channel_id,previous_send,locked_by,created_at) VALUES(?,?,?,?,?)').run(i.guildId,channel.id,old,i.user.id,Date.now());}
   catch(e){await channel.permissionOverwrites.edit(everyone,{SendMessages:old===-1?null:Boolean(old)},{reason:'Rollback khóa kênh'}).catch(err=>log('ERROR','Lock rollback failed',err));throw e;}
   await logAction(i,db,'lock',{channel:channel.id,note:'Khóa SendMessages của @everyone'});
   return reply(i,'🔒 Đã khóa quyền gửi tin nhắn của **@everyone**. Role có quyền ghi đè riêng có thể vẫn gửi được.');
  }
  if(!stored)return reply(i,'⚠️ Bot chưa khóa kênh này nên sẽ không tự ý thay đổi cấu hình quyền cũ.');
  await channel.permissionOverwrites.edit(everyone,{SendMessages:stored.previous_send===-1?null:Boolean(stored.previous_send)},{reason:auditReason('Mở khóa kênh',i.user.id)});
  db.prepare('DELETE FROM channel_locks WHERE guild_id=? AND channel_id=?').run(i.guildId,channel.id);
  await logAction(i,db,'unlock',{channel:channel.id,note:'Khôi phục SendMessages trước khi khóa'});
  return reply(i,'🔓 Đã mở khóa và khôi phục quyền **SendMessages** trước khi khóa.');
  }finally{
   pendingChannelLocks.delete(lockKey);
  }
 }
 return reply(i,'Lệnh quản trị chưa được hỗ trợ.');
}
module.exports={handle,targetRestriction,previousSend,listWarnings,MAX_TIMEOUT_MINUTES,channelRestriction};
