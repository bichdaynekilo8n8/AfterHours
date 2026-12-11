// After Hours — khởi động ứng dụng và các bộ xử lý sự kiện.
const {Client,Events,GatewayIntentBits,GatewayCloseCodes,Partials,ActivityType,Options} = require('discord.js');
const {createHash}=require('node:crypto');
const config=require('./src/config');
const {openDatabase,setting,setSetting}=require('./src/db');
const {commands,botChatDefinition}=require('./src/command-definitions');
const {CONTENT_REQUIRED}=require('./src/features/message-service');
const {dispatch}=require('./src/dispatcher');
const members=require('./src/features/members');
const voice=require('./src/features/voice');
const tickets=require('./src/features/tickets');
const scheduler=require('./src/scheduler');
const dashboard=require('./src/dashboard/server');
const {log}=require('./src/logger');
const music=require('./src/features/music');
const {retry,healthState}=require('./src/runtime');

async function loginGateway(createClient, token, membersIntent, warn = message => log('WARN',message), shutdown) {
 shutdown?.throwIfAborted();
 const client=createClient(membersIntent);
 const deadline=AbortSignal.timeout(25000);
 const signal=shutdown?AbortSignal.any([deadline,shutdown]):deadline;
 let onDisconnect,onAbort;
 try{
  const disconnected=new Promise((_,reject)=>{
   onDisconnect=({code})=>reject(Object.assign(Error('Discord Gateway disconnected during login'),{code}));
   client.once(Events.ShardDisconnect,onDisconnect);
  });
  const cancelled=new Promise((_,reject)=>{
   onAbort=()=>reject(shutdown?.aborted?shutdown.reason:Object.assign(Error('Discord Gateway login timeout'),{code:'GATEWAY_TIMEOUT'}));
   signal.addEventListener('abort',onAbort,{once:true});
  });
  await Promise.race([client.login(token),disconnected,cancelled]);
 }catch(error){
  let timeout;
  try{
   await Promise.race([client.destroy(),new Promise((_,reject)=>{
    timeout=setTimeout(()=>reject(Error('Discord client cleanup timeout')),5000);
   })]);
  }finally{clearTimeout(timeout);}
  if(!membersIntent||(error.code!==GatewayCloseCodes.DisallowedIntents&&error.message!=='Used disallowed intents'))throw error;
  warn('Discord từ chối Server Members Intent (4014). Bot thử đăng nhập lại. Bật intent trong Developer Portal rồi khởi động lại để dùng Welcome/Goodbye/Auto Role.');
  return loginGateway(createClient,token,false,warn,shutdown);
 }finally{
  client.off(Events.ShardDisconnect,onDisconnect);
  signal.removeEventListener('abort',onAbort);
 }
}

async function main(){
 for(const warning of config.warnings)log('WARN',warning);
 if(config.errors.length){
  for(const error of config.errors)log('FATAL',error);
  process.exitCode=1;return;
 }
 let db;
 try{db=openDatabase(config.dbPath);}catch(error){
  log('FATAL','Không thể mở database. Kiểm tra DB_PATH và quyền truy cập.',error);
  process.exitCode=1;return;
 }
 if(!config.membersIntent)log('WARN','Welcome/Goodbye/Auto Role đang tắt. Bật ENABLE_MEMBERS_INTENT=true và Server Members Intent trong Developer Portal.');
 let client;
 const shutdown=new AbortController(),running=new Set(),health=healthState(db,()=>client);
 const memberHandlers=members.events(db);
 let shutdownScheduler,webServer,startup,stopping,reconnectTimer,exiting=false;

 function stop(reason='stop'){
  if(stopping)return stopping;
  exiting=true;health.shutdown();shutdown.abort();clearTimeout(reconnectTimer);
  log('INFO','Đang dừng bot',reason);
  const watchdog=setTimeout(()=>{log('FATAL','Dừng bot quá hạn. Tiến trình sẽ thoát để supervisor phục hồi.');process.exit(1);},30000);
  async function finish(name,work){
   try{await work();}catch(error){process.exitCode=1;log('FATAL',`Lỗi khi dừng ${name}`,error);}
  }
  stopping=(async()=>{
   const httpStop=finish('HTTP',()=>webServer?.shutdown());
   const schedulerStop=finish('scheduler',()=>shutdownScheduler?.());
   await finish('startup',()=>startup);
   await finish('Music',()=>music.shutdown());
   await Promise.all([httpStop,schedulerStop,Promise.allSettled(running)]);
   await finish('Voice',()=>voice.drain());
   await finish('Discord',()=>client?.destroy());
   await finish('SQLite',()=>db.close());
  })().finally(()=>{
   clearTimeout(watchdog);
   process.off('SIGTERM',onTerm);process.off('SIGINT',onInt);
   process.off('unhandledRejection',onRejection);process.off('uncaughtException',onException);
  });
  return stopping;
 }
 function fatal(reason,error){process.exitCode=1;log('FATAL',reason,error);return stop(reason);}
 const onTerm=()=>{void stop('SIGTERM');},onInt=()=>{void stop('SIGINT');};
 const onRejection=error=>{void fatal('Unhandled rejection',error);};
 const onException=error=>{void fatal('Uncaught exception',error);};

 function run(label,work){
  if(exiting)return;
  const pending=Promise.resolve().then(work).catch(error=>log('ERROR',label,error));
  running.add(pending);void pending.then(()=>running.delete(pending));
 }

 function offline(active){
  if(exiting||active!==client||!startup||reconnectTimer)return;
  log('WARN','Discord Gateway mất kết nối. Đang chờ client kết nối lại.');
  reconnectTimer=setTimeout(()=>{
   reconnectTimer=null;
   if(!exiting&&active===client&&!active.isReady())void fatal('Discord Gateway chưa phục hồi sau 90 giây.');
  },90000);
  reconnectTimer.unref();
 }

 function createClient(membersIntent){
  if(exiting)throw Error('Bot đang dừng.');
  const intents=[GatewayIntentBits.Guilds,GatewayIntentBits.GuildVoiceStates];
  const partials=[];
  if(membersIntent){intents.push(GatewayIntentBits.GuildMembers);partials.push(Partials.GuildMember);}
  const chatEvents=config.botChatEnabled&&config.dashboardEnabled;
  if(chatEvents){intents.push(GatewayIntentBits.GuildMessages);partials.push(Partials.Message);}
  const active=new Client({intents,partials,...(chatEvents?{makeCache:Options.cacheWithLimits({...Options.DefaultMakeCacheSettings,MessageManager:0})}:{})});
  client=active;
  active.once(Events.ClientReady,readyClient=>{
   if(exiting||active!==client)return;
   startup=initialize(readyClient,membersIntent,chatEvents);
   void startup.catch(error=>{if(!exiting)void fatal('Lỗi khởi động bắt buộc',error);});
  });
  const online=()=>{if(reconnectTimer&&active===client&&active.isReady()){clearTimeout(reconnectTimer);reconnectTimer=null;log('INFO','Discord Gateway đã kết nối lại.');}};
  active.on(Events.ShardDisconnect,()=>offline(active));
  active.on(Events.ShardReconnecting,()=>offline(active));
  active.on(Events.ShardResume,online);
  active.on(Events.ShardReady,online);
  active.on(Events.InteractionCreate,i=>run('Interaction',()=>dispatch(i,db)));
  if(membersIntent){
   active.on(Events.GuildMemberAdd,member=>{if(member.guild.id===config.guildId)run('Member join',()=>memberHandlers.join(member));});
   active.on(Events.GuildMemberRemove,member=>{if(member.guild.id===config.guildId)run('Member leave',()=>memberHandlers.leave(member));});
  }
  active.on(Events.VoiceStateUpdate,(oldState,newState)=>{
   if(newState.guild.id===config.guildId)run('Voice update',()=>voice.onVoiceUpdate(oldState,newState,db));
  });
  active.on(Events.Error,error=>log('ERROR','Discord client error',error));
  active.on(Events.Warn,warning=>log('WARN','Discord client warning',warning));
  return active;
 }

 async function initialize(readyClient,membersIntent,chatEvents){
   log('INFO',`Gateway Intents: Guilds, GuildVoiceStates${membersIntent?', GuildMembers':''}${chatEvents?', GuildMessages':''}`);
   log('INFO',`Bot online: ${readyClient.user.tag}`);
   if(setting(db,config.guildId,'ticket_transcript')==='true'&&!config.hasMessageContent(readyClient)){
    log('WARN',config.TICKET_CONTENT_REQUIRED);
   }
   if(chatEvents&&!config.hasMessageContent(readyClient))log('WARN',`Bot Chat: ${CONTENT_REQUIRED}`);
   health.modules.members=membersIntent?'ok':'disabled';
   health.modules.ai=config.aiEnabled?'configured':'disabled';
   health.modules.botChat=config.botChatEnabled?(chatEvents&&!config.hasMessageContent(readyClient)?'degraded':'ok'):'disabled';
   try{if(config.musicEnabled)await music.initialize(readyClient);health.modules.music=music.runtimeStatus();}
   catch(error){health.modules.music='degraded';log('WARN','Không thể khởi động tính năng âm nhạc',error);}
   if(exiting)return;
   try{readyClient.user.setActivity('🌙 /help • After Hours',{type:ActivityType.Playing});}catch(error){log('WARN','Không đặt được trạng thái Discord',error);}
   try{
    const guild=await retry(()=>readyClient.guilds.fetch(config.guildId),{signal:shutdown.signal});
    const payload=commands.map(c=>c.toJSON());
    const digest=createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    const remote=await retry(()=>guild.commands.fetch(),{signal:shutdown.signal});
    if(exiting)return;
    const cached=setting(db,guild.id,'commands_sha');
    const names=new Set(payload.map(c=>c.name));
    const mismatch=remote.size!==names.size||[...remote.values()].some(c=>!names.has(c.name)||payload.find(x=>x.name===c.name)?.description!==c.description);
    if(cached!==digest||mismatch){
     await retry(()=>guild.commands.set(payload),{signal:shutdown.signal});
     setSetting(db,guild.id,'commands_sha',digest);
     log('INFO',`Đã đồng bộ ${payload.length} Slash Commands`);
    }else log('INFO',`Slash Commands đã đúng (${payload.length})`);
    health.modules.discordCommands='ok';
   }catch(error){health.modules.discordCommands='degraded';if(!exiting)log('ERROR','Không đồng bộ được Slash Commands',error);}
   if(config.botChatEnabled)for(const guildId of config.botChatGuildIds.filter(id=>id!==config.guildId)){
    if(exiting)return;
    try{const guild=await readyClient.guilds.fetch(guildId);await guild.commands.create(botChatDefinition.toJSON());}
    catch{log('WARN',`Không đồng bộ được /botchat ở server ${guildId}.`);}
   }
   if(exiting)return;
   try{await tickets.reconcile(readyClient,db);health.modules.ticket='ok';}catch(error){health.modules.ticket='degraded';log('ERROR','Lỗi phục hồi ticket',error);}
   if(exiting)return;
   try{await voice.reconcile(readyClient,db);health.modules.voice='ok';}catch(error){health.modules.voice='degraded';log('ERROR','Lỗi phục hồi Voice',error);}
   if(exiting)return;
   shutdownScheduler=scheduler.start(readyClient,db);
   health.online();
 }
 process.once('SIGTERM',onTerm);process.once('SIGINT',onInt);
 process.on('unhandledRejection',onRejection);process.on('uncaughtException',onException);
 try{
  webServer=dashboard.start(null,db,{health});
  if(webServer)webServer.once('error',error=>{if(!exiting)void fatal('Không thể mở cổng HTTP',error);});
  health.modules.dashboard=config.dashboardEnabled?'starting':'disabled';
  await retry(()=>loginGateway(createClient,config.token,config.membersIntent,undefined,shutdown.signal),{
   signal:shutdown.signal,onRetry:attempt=>log('WARN',`Đăng nhập Discord lỗi tạm thời. Đang thử lại (${attempt}/2).`)
  });
  if(!exiting&&config.dashboardEnabled){webServer.attachClient(client);health.modules.dashboard='ok';}
 }catch(e){
  if(exiting)return;
  await fatal('Không thể khởi động bot. Kiểm tra cấu hình và kết nối.',e);
 }
}
if(require.main===module)void main();
module.exports={main,loginGateway};
