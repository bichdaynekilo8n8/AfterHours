const http=require('node:http');const fs=require('node:fs');const path=require('node:path');
const {ChannelType}=require('discord.js');
const config=require('../config');
const {createBotChat}=require('./botchat');
const messageService=require('../features/message-service');
const {readTranscript,TranscriptError}=require('../features/ticket-transcript');
const {get,safeRole,canManageGuild,applySettings,validateSettings,SettingError}=require('../features/settings');
const {log,redact,recentLogs}=require('../logger');
const {accessState,remoteAddress,sameOrigin,random,SESSION_TTL,OAUTH_TTL}=require('./access');
const publicDir=path.join(__dirname,'public');
const json=(res,status,data)=>respond(res,status,JSON.stringify(data),'application/json; charset=utf-8');
function respond(res,status,data,type,headers={}){res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY','Content-Security-Policy':"default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; img-src 'self' https://cdn.discordapp.com https://media.discordapp.net https://*.discordapp.net data:; style-src 'self'; script-src 'self'",...headers});res.end(data);}
function cookie(req,name){const value=(req.headers.cookie||'').split(';').map(x=>x.trim()).find(c=>c.startsWith(name+'='));return value?value.slice(name.length+1):'';}
function setCookie(res,name,value,maxAge){const flags=`HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${config.secureCookies?'; Secure':''}`;res.setHeader('Set-Cookie',`${name}=${value}; ${flags}`);}
function redirect(res,where){res.writeHead(302,{Location:where,'Cache-Control':'no-store'});res.end();}
function file(res,name,type){const file=path.join(publicDir,name);return respond(res,200,fs.readFileSync(file),type);}
async function managedGuild(client,actorId){const guild=client.guilds.cache.get(config.guildId);if(!guild)return null;
 try{
  const member=await guild.members.fetch({user:actorId,force:true});
  return canManageGuild(guild,member)?guild:null;
 }catch{return null;}
}
async function authorize(req,client,sessions){
 const id=cookie(req,'ah_session'),session=sessions.get(id);if(!session)return null;
 const guild=await managedGuild(client,session.user.id);
 return guild&&sessions.get(id)===session?{session,guild}:null;
}
async function oauthUser(code){const data=new URLSearchParams({client_id:config.clientId,client_secret:config.clientSecret,grant_type:'authorization_code',code,redirect_uri:config.redirectUri});
 const response=await fetch('https://discord.com/api/v10/oauth2/token',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:data,redirect:'error',signal:AbortSignal.timeout(12000)});
 if(!response.ok)throw Error('OAuth token exchange failed');const token=await response.json();
 const userResponse=await fetch('https://discord.com/api/v10/users/@me',{headers:{Authorization:`Bearer ${token.access_token}`},redirect:'error',signal:AbortSignal.timeout(12000)});
 if(!userResponse.ok)throw Error('OAuth profile fetch failed');const user=await userResponse.json();
 if(typeof user.id!=='string'||!/^\d{17,22}$/.test(user.id)||typeof user.username!=='string'||user.username.length>80)throw Error('Invalid OAuth profile');
 return {id:user.id,username:redact(user.username)};
}
async function body(req){
 if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||'')){req.resume();throw new SettingError('Cấu hình yêu cầu JSON.');}
 const chunks=[];let length=0;
 for await(const chunk of req.iterator({destroyOnReturn:false})){
  length+=chunk.length;
  if(length>16384){req.resume();throw new SettingError('Cấu hình vượt quá kích thước cho phép.');}
  chunks.push(chunk);
 }
 try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,length)));}
 catch{throw new SettingError('JSON không hợp lệ.');}
}
async function api(req,res,url,client,db,sessions,health){const allowed=await authorize(req,client,sessions);if(!allowed)return json(res,401,{error:'Bạn chưa đăng nhập hoặc không đủ quyền quản lý server.'});const {guild,session}=allowed;
 if(req.method==='POST'){
  if(req.headers['x-csrf-token']!==session.csrf)return json(res,403,{error:'CSRF token không hợp lệ.'});
  const origin=req.headers.origin;const expectedOrigin=config.redirectUri?new URL(config.redirectUri).origin:null;
  if(origin&&expectedOrigin&&origin!==expectedOrigin)return json(res,403,{error:'Origin không hợp lệ.'});
 }
 if(url.pathname==='/api/health'&&req.method==='GET'&&health)return json(res,200,health.snapshot());
 if(url.pathname==='/api/overview'){
  return json(res,200,{status:client.isReady()?'Online':'Offline',uptime:Math.floor(process.uptime()),serverCount:client.guilds.cache.size,memberCount:guild.memberCount,openTickets:db.prepare("SELECT COUNT(*) n FROM tickets WHERE guild_id=? AND status='open'").get(guild.id).n});
 }
 if(url.pathname==='/api/channels')return json(res,200,[...guild.channels.cache.values()].filter(x=>[ChannelType.GuildText,ChannelType.GuildVoice,ChannelType.GuildCategory].includes(x.type)).map(x=>({id:x.id,name:x.name,type:x.type})).sort((a,b)=>a.type-b.type));
 if(url.pathname==='/api/roles')return json(res,200,[...guild.roles.cache.values()].filter(r=>r.id!==guild.id).map(r=>({id:r.id,name:r.name,autoAllowed:safeRole(guild,r)})));
 if(url.pathname==='/api/settings'){
  if(req.method==='GET')return json(res,200,Object.fromEntries(['welcome_channel','goodbye_channel','auto_role','ticket_category','ticket_staff_role','voice_lobby','modlog_channel','ticket_transcript'].map(k=>[k,get(db,guild.id,k)])));
  if(req.method==='POST'){
   try{
    const data=await body(req);
    if(data?.ticket_transcript==='true'&&!config.hasMessageContent(client))throw new SettingError(config.TICKET_CONTENT_REQUIRED);
    await applySettings(db,guild,session.user.id,data,client.options?.intents.has('GuildMembers'),'dashboard.setting',{},()=>sessions.get(cookie(req,'ah_session'))===session);
    return json(res,200,{ok:true});
   }catch(error){
    if(error instanceof SettingError)return json(res,400,{error:error.message});
    log('WARN','Không xác minh hoặc lưu được cấu hình Dashboard',error);
    return json(res,500,{error:'Không xác minh hoặc lưu được cấu hình. Hãy thử lại.'});
   }
  }
 }
 if(url.pathname==='/api/tickets')return json(res,200,db.prepare(`SELECT id,owner_id,channel_id,status,created_at,closed_at,transcript_status,transcript_count,
  (status='closed' AND transcript_path IS NOT NULL AND (transcript_status IS NULL OR transcript_status IN ('complete','limited','recovered'))) has_transcript
  FROM tickets WHERE guild_id=? ORDER BY id DESC LIMIT 100`).all(guild.id));
 if(url.pathname==='/api/voice')return json(res,200,db.prepare('SELECT channel_id,owner_id,created_at FROM voice_rooms WHERE guild_id=? ORDER BY created_at DESC').all(guild.id).map(r=>({...r,memberCount:guild.channels.cache.get(r.channel_id)?.members.size||0})));
 if(url.pathname==='/api/logs')return json(res,200,db.prepare('SELECT id,actor_id,action,details,created_at FROM audit WHERE guild_id=? ORDER BY created_at DESC LIMIT 150').all(guild.id).map(row=>({...row,details:redact(row.details??'')})));
 if(url.pathname==='/api/system-logs'){
  const level=url.searchParams.get('level')||'ALL';if(!['ALL','INFO','WARN','ERROR','FATAL'].includes(level))return json(res,400,{error:'Invalid level'});
  return json(res,200,recentLogs(level));
 }
 if(url.pathname==='/api/transcript'){
  const rawId=url.searchParams.get('id');
  const id=Number(rawId);if(!/^[1-9]\d*$/.test(rawId||'')||!Number.isSafeInteger(id))return json(res,400,{error:'ID ticket không hợp lệ.'});
  const t=db.prepare(`SELECT transcript_path, transcript_status FROM tickets WHERE id=? AND guild_id=? AND status='closed'`).get(id,guild.id);
  if(!t?.transcript_path || (t.transcript_status && !['complete','limited','recovered'].includes(t.transcript_status)))return json(res,404,{error:'Không có transcript.'});
  try{
   const html=readTranscript(id,t.transcript_path);
   if(html===null)return json(res,404,{error:'Transcript không còn tồn tại.'});
   return respond(res,200,html,'text/html; charset=utf-8',{'Content-Security-Policy':"default-src 'none'; sandbox; frame-ancestors 'none'"});
  }catch(error){
   if(error instanceof TranscriptError)return json(res,403,{error:error.message});
   log('WARN','Không đọc được transcript',error);
   return json(res,500,{error:'Không đọc được transcript.'});
  }
 }
 return json(res,404,{error:'Not found'});
}
function start(client,db,{health}={}){if(!config.dashboardEnabled&&!config.healthEnabled)return null;
 let chat=config.dashboardEnabled&&config.botChatEnabled&&client?createBotChat(client,db):null;
 const expectedOrigin=config.dashboardEnabled?new URL(config.redirectUri).origin:null;
 const state=accessState({closeSession:id=>chat?.closeSession(id)});
 const {sessions,oauth}=state;
 let oauthRequests=0, closing=false;
 const requests=new Set();
 const handler=async(req,res)=>{
  try{
   const url=new URL(req.url||'/','http://localhost');
   if(health&&req.method==='GET'&&url.pathname==='/healthz')return json(res,closing?503:200,{status:closing?'stopping':'alive'});
   if(health&&req.method==='GET'&&url.pathname==='/readyz'){
    const ready=!closing&&health.ready();return json(res,ready?200:503,{status:ready?'ready':'unavailable'});
   }
   if(closing)return json(res,503,{error:'Dashboard đang dừng.'});
   if(!config.dashboardEnabled)return json(res,404,{error:'Not found'});
   if(!client)return json(res,503,{error:'Dashboard đang chờ Discord Gateway.'});
   const remote=remoteAddress(req,config.trustLocalProxy);
   if(!state.allow(`http:${remote}`,180))return json(res,429,{error:'Quá nhiều yêu cầu.'});
   if(req.method==='POST'&&!sameOrigin(req,expectedOrigin))return json(res,403,{error:'Origin không hợp lệ.'});
   if(url.pathname==='/app.css'&&req.method==='GET')return file(res,'app.css','text/css; charset=utf-8');
   if(url.pathname==='/app.js'&&req.method==='GET')return file(res,'app.js','application/javascript; charset=utf-8');
   if(url.pathname==='/botchat.js'&&req.method==='GET')return file(res,'botchat.js','application/javascript; charset=utf-8');
   if(url.pathname==='/botchat.css'&&req.method==='GET')return file(res,'botchat.css','text/css; charset=utf-8');
   if(url.pathname==='/login'&&req.method==='GET'){
    const token=random();if(!state.allow(`oauth:${remote}`,12)||!oauth.add(token,true))return json(res,429,{error:'Quá nhiều yêu cầu đăng nhập.'});
    setCookie(res,'ah_oauth',token,OAUTH_TTL/1000);const q=new URLSearchParams({client_id:config.clientId,redirect_uri:config.redirectUri,response_type:'code',scope:'identify',state:token});return redirect(res,`https://discord.com/oauth2/authorize?${q}`);
   }
   if(url.pathname==='/oauth/callback'&&req.method==='GET'){
    const token=url.searchParams.get('state');if(!token||cookie(req,'ah_oauth')!==token||!oauth.get(token))return json(res,403,{error:'Trạng thái OAuth không hợp lệ.'});oauth.drop(token);
    const code=url.searchParams.get('code');if(!code||code.length>512)return json(res,400,{error:'Mã đăng nhập không hợp lệ.'});
    if(oauthRequests>=8)return json(res,429,{error:'Dashboard đang xử lý nhiều yêu cầu đăng nhập.'});
    oauthRequests++;
    try{
     const user=await oauthUser(code);const id=random();
     const managed=await managedGuild(client,user.id);
     const canChat=!managed&&chat&&(await messageService.listGuilds(client,db,user.id)).length>0;
     if(!managed&&!canChat)return json(res,403,{error:'Tài khoản không có quyền Dashboard hoặc Bot Chat.'});
     if(res.destroyed)return;
     if(closing)return json(res,503,{error:'Dashboard đang dừng.'});
     sessions.drop(cookie(req,'ah_session'));
     if(!sessions.add(id,{user,csrf:random()}))return json(res,429,{error:'Dashboard đã đạt giới hạn phiên.'});
     setCookie(res,'ah_session',id,SESSION_TTL/1000);return redirect(res,'/');
    }catch{log('WARN','Dashboard OAuth không thể xác thực với Discord.');return json(res,401,{error:'Không thể xác thực với Discord.'});}
    finally{oauthRequests--;}
   }
   if(url.pathname==='/api/logout'&&req.method==='POST'){
    const id=cookie(req,'ah_session'),session=sessions.get(id);if(!session||req.headers['x-csrf-token']!==session.csrf)return json(res,403,{error:'CSRF invalid'});sessions.drop(id);setCookie(res,'ah_session','',0);return json(res,200,{ok:true});
   }
   if(url.pathname==='/api/me'&&req.method==='GET'){
    const id=cookie(req,'ah_session'),session=sessions.get(id);
    if(!session)return json(res,401,{error:'Bạn chưa đăng nhập.'});
    const allowed=await authorize(req,client,sessions);
    let botChat=false;
    if(chat){
     try{botChat=(await messageService.listGuilds(client,db,session.user.id)).length>0;}
     catch(error){if(!allowed){const problem=messageService.discordError(error);return json(res,problem.status,{error:problem.message});}}
    }
    if(sessions.get(id)!==session||(!allowed&&!botChat))return json(res,403,{error:'Tài khoản không có quyền Dashboard hoặc Bot Chat.'});
    return json(res,200,{username:session.user.username,id:session.user.id,csrf:session.csrf,guild:allowed?.guild.name,dashboard:!!allowed,botChat});
   }
   if(url.pathname.startsWith('/api/botchat/')){
    if(!chat)return json(res,404,{error:'Bot Chat chưa được bật.'});
    const id=cookie(req,'ah_session'),session=sessions.get(id);
    if(!session)return json(res,401,{error:'Bạn chưa đăng nhập.'});
    if(!sameOrigin(req,expectedOrigin))return json(res,403,{error:'Origin không hợp lệ.'});
    if(req.method==='POST'&&req.headers['x-csrf-token']!==session.csrf)return json(res,403,{error:'CSRF token không hợp lệ.'});
    return await chat.route(req,res,url,session,id,()=>sessions.get(id)===session,json);
   }
   if(url.pathname.startsWith('/api/'))return await api(req,res,url,client,db,sessions,health);
   if(url.pathname==='/'&&req.method==='GET')return file(res,'index.html','text/html; charset=utf-8');
   return json(res,404,{error:'Not found'});
  }catch(e){log('ERROR','Dashboard HTTP error',e);if(!res.headersSent)return json(res,500,{error:'Lỗi máy chủ.'});}
 };
 const server=http.createServer({headersTimeout:10000,requestTimeout:30000,keepAliveTimeout:5000,maxHeaderSize:8192},(req,res)=>{
  const pending=handler(req,res);requests.add(pending);void pending.finally(()=>requests.delete(pending));
 });
 server.maxConnections=128;
 server.attachClient=active=>{
  if(closing||client===active)return;
  chat?.close();client=active;
  if(config.dashboardEnabled&&config.botChatEnabled)chat=createBotChat(client,db);
 };
 server.shutdown=async()=>{
  closing=true;state.close();chat?.close();
  await new Promise(resolve=>server.close(resolve));
  await Promise.allSettled(requests);
  await chat?.drain();
 };
 server.stopBotChat=()=>chat?.close();
 server.once('close',()=>{closing=true;state.close();chat?.close();});
 server.on('error',e=>log('ERROR','Không thể mở Dashboard',e));
 server.listen(config.dashboardPort,config.httpHost,()=>log('INFO',`HTTP trên cổng ${server.address().port}`));return server;
}
module.exports={start,validateSettings};
