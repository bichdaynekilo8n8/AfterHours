const config=require('./config');
const {ephemeral,replyError}=require('./utils');const {log}=require('./logger');
const general=require('./features/general'),settings=require('./features/settings'),tickets=require('./features/tickets'),voice=require('./features/voice'),ai=require('./features/ai'),moderation=require('./features/moderation');
const music=require('./features/music');
const botChat=require('./features/botchat');
const {enabledGuild}=require('./features/message-service');
const cooldown=new Map();
async function dispatch(i,db){
 try{
  if(!i.inGuild())return i.reply(ephemeral('Vui lòng sử dụng bot trong server.'));
  if(i.guildId!==config.guildId&&!(i.isChatInputCommand()&&i.commandName==='botchat'&&enabledGuild(i.guildId)))return i.reply(ephemeral('After Hours chỉ phục vụ server được cấu hình.'));
  const key=`${i.user.id}:${i.isChatInputCommand()?i.commandName:i.customId}`;
  const now=Date.now();const limit=i.isChatInputCommand()?800:500;
  if(now-(cooldown.get(key)||0)<limit)return i.reply(ephemeral('⏳ Thao tác quá nhanh, hãy thử lại.'));cooldown.set(key,now);
  if(cooldown.size>3000){for(const [k,t] of cooldown)if(now-t>120000)cooldown.delete(k);}
  if(i.isChatInputCommand()){
   const c=i.commandName;
   if(['ping','help','serverinfo','avatar'].includes(c))return await general.handle(i);
   if(['ban','unban','kick','mute','unmute','warn','warnings','unwarn','clear','slowmode','lock','unlock','nick','modlog'].includes(c))return await moderation.handle(i,db);
   if(c==='config')return await settings.handle(i,db);
   if(['ticket','ticketpanel','close'].includes(c))return await tickets.handleCommand(i,db);
   if(c==='voice')return await voice.handle(i,db);
   if(c==='ask')return await ai.handle(i);
   if(c==='botchat')return await botChat.handle(i,db);
   if(music.MUSIC_COMMANDS.has(c))return await music.handleCommand(i,db);
   return i.reply(ephemeral('Lệnh không được hỗ trợ.'));
  }
  if(i.isButton()){
   if(await music.handleButton(i,db))return;
   if(await tickets.handleButton(i,db))return;
   return i.reply(ephemeral('Nút không hợp lệ hoặc đã hết hạn.'));
  }
  if(i.isStringSelectMenu()){if(await general.handleSelect(i))return;return i.reply(ephemeral('Menu không được hỗ trợ.'));}
 }catch(e){
  log('ERROR',`Interaction: ${i.commandName||i.customId}`,e);const reply=ephemeral(replyError(e));
  try{if(i.replied||i.deferred){if(i.deferred&&!i.replied)await i.editReply(reply);else await i.followUp(reply);}else await i.reply(reply);}catch(error){log('WARN','Interaction response failed',error.message);}
 }
}
module.exports={dispatch};
