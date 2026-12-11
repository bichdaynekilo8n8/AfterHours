const test=require('node:test');
const assert=require('node:assert/strict');
const {PermissionFlagsBits:P,PermissionsBitField,ChannelType,RESTJSONErrorCodes}=require('discord.js');
const {openDatabase}=require('../src/db');
const {commands}=require('../src/command-definitions');
const {handle,targetRestriction,previousSend,listWarnings,MAX_TIMEOUT_MINUTES}=require('../src/features/moderation');
const {resolveSetting}=require('../src/features/settings');

const OWNER='111111111111111111',ACTOR='222222222222222222',BOT='333333333333333333',TARGET='444444444444444444',OTHER='555555555555555555',GUILD='666666666666666666',CHANNEL='777777777777777777';
const all=[P.BanMembers,P.KickMembers,P.ModerateMembers,P.ManageMessages,P.ManageChannels,P.ManageRoles,P.ManageNicknames,P.ReadMessageHistory,P.SendMessages,P.ViewChannel];
function member(id,level,perms=all){return {id,roles:{highest:{position:level,comparePositionTo(role){return this.position-role.position;}}},permissions:new PermissionsBitField(perms),bannable:true,kickable:true,moderatable:true,manageable:true,timeout:async()=>{},kick:async()=>{},setNickname:async()=>{}};}
function setup({actorPermissions=all,actorRole=3,botRole=5,targetRole=1,channelOverride=-1}={}){
 const db=openDatabase(':memory:');const actor=member(ACTOR,actorRole,actorPermissions),bot=member(BOT,botRole),target=member(TARGET,targetRole),outsider={id:OTHER,username:'outsider'};
 let overwriteValue=channelOverride,banInfo=null,unbanId=null,deleted=0,editCalls=[];
 const everyone={id:GUILD};
 const channel={id:CHANNEL,type:ChannelType.GuildText,
  permissionsFor(m){return m.permissions;},
  permissionOverwrites:{cache:new Map(),edit:async(_everyone,options)=>{editCalls.push(options.SendMessages);overwriteValue=options.SendMessages===null?-1:Number(options.SendMessages);}},
  messages:{fetch:async()=>new Map()},bulkDelete:async arr=>{deleted=arr.length;return {size:deleted}},
  setRateLimitPerUser:async()=>{},send:async()=>{}
 };
 function updateOverwrite(){channel.permissionOverwrites.cache.clear();if(overwriteValue!==-1)channel.permissionOverwrites.cache.set(GUILD,{allow:new PermissionsBitField(overwriteValue===1?[P.SendMessages]:[]),deny:new PermissionsBitField(overwriteValue===0?[P.SendMessages]:[])});}
 updateOverwrite();
 const guild={id:GUILD,ownerId:OWNER,roles:{everyone},channels:{fetch:async()=>null},members:{fetch:async ({user})=>{
  const result={[ACTOR]:actor,[TARGET]:target,[BOT]:bot}[user];
  if(!result)throw Object.assign(Error('Unknown Member'),{code:RESTJSONErrorCodes.UnknownMember});
  return result;
 },fetchMe:async()=>bot,ban:async(id,info)=>{banInfo={id,...info}}},bans:{fetch:async ({user:id})=>id===OTHER?{user:{id}}:null,remove:async id=>{unbanId=id}}};
 const options=(raw)=>({getUser:(key)=>raw[key]||null,getString:(key)=>raw[key]||null,getInteger:(key)=>raw[key]??null});
 function interaction(name,opts={}){const i={commandName:name,guildId:GUILD,guild,channel,user:{id:ACTOR},options:options(opts),lastReply:null,deferred:false,async deferReply(){this.deferred=true},async editReply(result){this.lastReply=result.content;return result;}};return i;}
 return {db,actor,bot,target,guild,channel,outsider,interaction,get banInfo(){return banInfo},get unbanId(){return unbanId},get editCalls(){return editCalls},get overwriteValue(){return overwriteValue},updateOverwrite};
}
test('14 lệnh kiểm duyệt khai báo đúng quyền, không trùng tên',()=>{
 const names=['ban','unban','kick','mute','unmute','warn','warnings','unwarn','clear','slowmode','lock','unlock','nick','modlog'];
 const definitions=commands.map(x=>x.toJSON());assert.equal(definitions.length,37);assert.equal(new Set(definitions.map(x=>x.name)).size,37);
 for(const name of names){let cmd=definitions.find(x=>x.name===name);assert.ok(cmd,name);if(name!=='warnings')assert.notEqual(cmd.default_member_permissions,null,name);}
 const commandsWithOptions=definitions.find(c=>c.name==='mute').options;assert.equal(commandsWithOptions.find(o=>o.name==='minutes').max_value,MAX_TIMEOUT_MINUTES);
});
test('Bảo vệ chủ server, moderator bằng hoặc hơn role và chính bot',()=>{
 const s=setup();assert.match(targetRestriction(s.guild,s.actor,s.bot,{...s.target,id:OWNER},'ban'),/chủ sở hữu/);
 assert.match(targetRestriction(s.guild,s.actor,s.bot,{...s.target,id:ACTOR},'ban'),/tự/);
 assert.match(targetRestriction(s.guild,s.actor,s.bot,{...s.target,id:BOT},'ban'),/chính bot/);
 const higher=member(TARGET,4);assert.match(targetRestriction(s.guild,s.actor,s.bot,higher,'kick'),/Role của bạn/);
 const unmanageable=member(TARGET,1);unmanageable.kickable=false;assert.match(targetRestriction(s.guild,s.actor,s.bot,unmanageable,'kick'),/Discord không cho phép/);
 s.db.close();
});
test('Bot từ chối ban khi moderator không có quyền và không đụng API',async()=>{
 const s=setup({actorPermissions:[]});const i=s.interaction('ban',{user:{id:TARGET,username:'target'}});
 await handle(i,s.db);assert.match(i.lastReply,/không có quyền/);assert.equal(s.banInfo,null);s.db.close();
});
test('Ban không coi lỗi quyền, lỗi mạng hay phản hồi rỗng là Unknown Member',async t=>{
 const s=setup();t.after(()=>s.db.close());
 const fetchMember=s.guild.members.fetch;
 const user={id:TARGET,username:'target'};
 for(const [error,expected] of [
  [Object.assign(Error('Missing Permissions'),{code:RESTJSONErrorCodes.MissingPermissions}),/Bot thiếu quyền/],
  [Object.assign(Error('timeout'),{code:'ETIMEDOUT'}),/Không xác minh được thành viên/],
  [Object.assign(Error('Upstream unavailable'),{status:503}),/Không xác minh được thành viên/],
  [null,/Không xác minh được thành viên/]
 ]){
  s.guild.members.fetch=async opts=>{
   if(opts.user!==TARGET)return fetchMember(opts);
   assert.equal(opts.force,true);
   if(error)throw error;
   return null;
  };
  const i=s.interaction('ban',{user});await handle(i,s.db);
  assert.match(i.lastReply,expected);assert.equal(s.banInfo,null);
 }
 assert.equal(s.db.prepare('SELECT COUNT(*) n FROM audit').get().n,0);
});
test('Ban từ chối role ngang và bot thiếu quyền trước khi gọi API ban',async t=>{
 const s=setup({targetRole:3});t.after(()=>s.db.close());
 const user={id:TARGET,username:'target'};
 const i=s.interaction('ban',{user});await handle(i,s.db);
 assert.match(i.lastReply,/Role của bạn/);assert.equal(s.banInfo,null);
 s.bot.permissions=new PermissionsBitField([]);
 const j=s.interaction('ban',{user:s.outsider});await handle(j,s.db);
 assert.match(j.lastReply,/Bot chưa có quyền/);assert.equal(s.banInfo,null);
});
test('Ban theo User ID và unban đều có lịch sử SQLite',async()=>{
 const s=setup();let i=s.interaction('ban',{user:s.outsider,reason:'Spam'});
 await handle(i,s.db);assert.equal(s.banInfo.id,OTHER);assert.equal(s.banInfo.deleteMessageSeconds,0);assert.match(i.lastReply,/Đã ban/);
 i=s.interaction('unban',{id:OTHER,reason:'Gỡ nhầm'});await handle(i,s.db);
 assert.equal(s.unbanId,OTHER);assert.match(i.lastReply,/gỡ ban/);
 assert.deepEqual(s.db.prepare("SELECT action FROM audit WHERE guild_id=? ORDER BY id").all(GUILD).map(x=>x.action),['mod.ban','mod.unban']);s.db.close();
});
test('Mute có giới hạn và unmute gọi Discord timeout(null)',async()=>{
 const s=setup();const timeouts=[];s.target.timeout=async(ms)=>timeouts.push(ms);
 let i=s.interaction('mute',{user:{id:TARGET,username:'target'},minutes:25,reason:'Spam'});await handle(i,s.db);
 assert.equal(timeouts[0],25*60000);assert.match(i.lastReply,/25 phút/);
 i=s.interaction('unmute',{user:{id:TARGET,username:'target'}});await handle(i,s.db);assert.equal(timeouts[1],null);
 s.target.permissions=new PermissionsBitField([P.Administrator]);
 i=s.interaction('mute',{user:{id:TARGET,username:'target'},minutes:30});await handle(i,s.db);assert.match(i.lastReply,/Administrator/);assert.equal(timeouts.length,2);
 s.db.close();
});
test('Cảnh cáo lưu lịch sử, chỉ người có quyền xem cảnh cáo người khác, gỡ là soft delete',async()=>{
 const s=setup();let i=s.interaction('warn',{user:{id:TARGET,username:'target'},reason:'Không tuân thủ nội quy'});
 await handle(i,s.db);assert.match(i.lastReply,/cảnh cáo/);assert.equal(listWarnings(s.db,GUILD,TARGET).length,1);
 i=s.interaction('warnings',{user:{id:TARGET}});await handle(i,s.db);assert.match(i.lastReply,/Không tuân thủ/);
 s.actor.permissions=new PermissionsBitField([]);i=s.interaction('warnings',{user:{id:TARGET}});await handle(i,s.db);assert.match(i.lastReply,/chỉ có thể xem/);
 i=s.interaction('warnings');await handle(i,s.db);assert.match(i.lastReply,/không có cảnh cáo/);
 s.actor.permissions=new PermissionsBitField(all);
 i=s.interaction('unwarn',{id:1});await handle(i,s.db);assert.match(i.lastReply,/Đã gỡ/);
 assert.equal(listWarnings(s.db,GUILD,TARGET).length,0);
 assert.notEqual(s.db.prepare('SELECT removed_at FROM moderation_warnings WHERE id=1').get().removed_at,null);s.db.close();
});
test('Unwarn xác minh lại hierarchy của thành viên theo cảnh cáo',async t=>{
 const s=setup();t.after(()=>s.db.close());
 const warn=s.interaction('warn',{user:{id:TARGET},reason:'Spam'});await handle(warn,s.db);
 s.target.roles.highest.position=s.actor.roles.highest.position+1;
 const i=s.interaction('unwarn',{id:1});await handle(i,s.db);
 assert.match(i.lastReply,/Role của bạn/);
 assert.equal(listWarnings(s.db,GUILD,TARGET).length,1);
});
test('Lệnh lock/unlock không chỉnh kênh chưa được bot khóa và có khôi phục quyền cũ',async()=>{
 for(const prev of [-1,0,1]){
  const s=setup({channelOverride:prev});let i=s.interaction('unlock');await handle(i,s.db);assert.match(i.lastReply,/chưa khóa/);assert.equal(s.editCalls.length,0);
  i=s.interaction('lock');await handle(i,s.db);assert.match(i.lastReply,/Đã khóa/);assert.equal(s.overwriteValue,0);
  assert.equal(s.db.prepare('SELECT previous_send FROM channel_locks').get().previous_send,prev);
  i=s.interaction('lock');await handle(i,s.db);assert.equal(s.editCalls.length,1);
  i=s.interaction('unlock');await handle(i,s.db);assert.equal(s.overwriteValue,prev);
  assert.equal(s.db.prepare('SELECT COUNT(*) n FROM channel_locks').get().n,0);s.db.close();
 }
});
test('Khóa kênh yêu cầu Manage Roles cho cả moderator và bot',async()=>{
 const s=setup({actorPermissions:[P.ManageChannels]});const i=s.interaction('lock');await handle(i,s.db);
 assert.match(i.lastReply,/Manage Roles/);assert.equal(s.editCalls.length,0);s.db.close();
});
test('Clear bỏ qua tin ghim và tin cũ và không xóa vượt số yêu cầu',async()=>{
 const s=setup();const now=Date.now();let deleted=[];
 s.channel.messages.fetch=async()=>new Map([['a',{id:'a',pinned:false,createdTimestamp:now}],['b',{id:'b',pinned:true,createdTimestamp:now}],['c',{id:'c',pinned:false,createdTimestamp:now-15*86400000}],['d',{id:'d',pinned:false,createdTimestamp:now}]]);
 s.channel.bulkDelete=async list=>{deleted=list.map(x=>x.id);return {size:list.length}};
 const i=s.interaction('clear',{amount:10});await handle(i,s.db);
 assert.deepEqual(deleted,['a','d']);assert.match(i.lastReply,/2/);s.db.close();
});
test('PreviousSend nhận đủ ba trạng thái và cấu hình chỉ nhận kênh modlog hợp lệ',async()=>{
 assert.equal(previousSend(undefined),-1);
 assert.equal(previousSend({allow:new PermissionsBitField([P.SendMessages]),deny:new PermissionsBitField()}),1);
 assert.equal(previousSend({allow:new PermissionsBitField(),deny:new PermissionsBitField([P.SendMessages])}),0);
 const channel={id:CHANNEL,guildId:GUILD,type:ChannelType.GuildText,permissionsFor:()=>new PermissionsBitField(all)};
 const guild={id:GUILD,channels:{fetch:async id=>id===CHANNEL?channel:null}};
 assert.equal(await resolveSetting(guild,'modlog_channel',CHANNEL,member(BOT,5)),channel);
 await assert.rejects(resolveSetting(guild,'modlog_channel',OTHER,member(BOT,5)),/Kênh đã bị xóa/);
});
test('Hai lệnh lock đồng thời chỉ ghi đè quyền kênh một lần',async t=>{
 const s=setup();t.after(()=>s.db.close());
 let unblock,started;
 const waiting=new Promise(resolve=>{unblock=resolve;});
 const entered=new Promise(resolve=>{started=resolve;});
 const edit=s.channel.permissionOverwrites.edit;
 s.channel.permissionOverwrites.edit=async(...args)=>{started();await waiting;return edit(...args);};
 const first=s.interaction('lock');
 const operation=handle(first,s.db);
 await entered;
 try{
  const second=s.interaction('lock');await handle(second,s.db);
  assert.match(second.lastReply,/đang được cập nhật/);
 }finally{
  unblock();await operation;
 }
 assert.deepEqual(s.editCalls,[false]);
 assert.equal(s.db.prepare('SELECT COUNT(*) n FROM channel_locks').get().n,1);
});
test('SQLite migration giữ cảnh cáo sau khi đóng và mở lại',()=>{
 const fs=require('node:fs');const path=require('node:path');const os=require('node:os');const folder=fs.mkdtempSync(path.join(os.tmpdir(),'ah-v3-mod-'));const filename=path.join(folder,'data.sqlite');
 let db=openDatabase(filename);db.prepare('INSERT INTO moderation_warnings(guild_id,user_id,moderator_id,reason,created_at) VALUES(?,?,?,?,?)').run(GUILD,TARGET,ACTOR,'Persist',Date.now());db.close();
 db=openDatabase(filename);assert.equal(listWarnings(db,GUILD,TARGET)[0].reason,'Persist');db.close();fs.rmSync(folder,{recursive:true,force:true});
});
