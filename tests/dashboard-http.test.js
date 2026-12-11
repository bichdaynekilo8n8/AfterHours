const test=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {ChannelType,IntentsBitField,PermissionsBitField,PermissionFlagsBits:P}=require('discord.js');
// Separate test process: configure a dummy dashboard, never use real OAuth credentials.
process.env.DASHBOARD_ENABLED='true';process.env.DASHBOARD_PORT='0';process.env.DISCORD_CLIENT_ID='123456789012345678';process.env.DISCORD_CLIENT_SECRET='test-placeholder';process.env.OAUTH_REDIRECT_URI='http://localhost:3000/oauth/callback';process.env.NODE_ENV='development';
process.env.GUILD_ID='111111111111111111';
process.env.BOT_CHAT_ENABLED='false';
process.env.PORT='0';
process.env.TRANSCRIPT_DIR=fs.mkdtempSync(join(tmpdir(),'after-hours-dashboard-transcripts-'));
test.after(()=>{
 const file=join(process.env.TRANSCRIPT_DIR,'ticket-1.html');
 if(fs.existsSync(file))fs.unlinkSync(file);
 fs.rmdirSync(process.env.TRANSCRIPT_DIR);
});
const {start}=require('../src/dashboard/server');const {openDatabase,setting,setSetting}=require('../src/db');
test('Dashboard serves assets, requires authentication, rejects invalid OAuth state',async()=>{
 const db=openDatabase(':memory:');const client={guilds:{cache:new Map()}};const server=start(client,db);
 await new Promise((resolve,reject)=>server.listening?resolve():server.once('listening',resolve).once('error',reject));
 const base=`http://127.0.0.1:${server.address().port}`;
 try{
  const home=await fetch(base+'/');assert.equal(home.status,200);const html=await home.text();assert.match(html,/AFTER HOURS/);assert.doesNotMatch(html,/data-view="study"/);
  const script=await fetch(base+'/app.js');assert.equal(script.status,200);assert.match(script.headers.get('content-type'),/javascript/);assert.doesNotMatch(await script.text(),/\/api\/study|studySessions/);
  const api=await fetch(base+'/api/overview');assert.equal(api.status,401);
  const transcript=await fetch(base+'/api/transcript?id=1');assert.equal(transcript.status,401);
  const mutation=await fetch(base+'/api/settings',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});assert.equal(mutation.status,401);
  const spoof=await fetch(base+'/oauth/callback?state=forged&code=forged');assert.equal(spoof.status,403);
  const login=await fetch(base+'/login',{redirect:'manual'});assert.equal(login.status,302);assert.match(login.headers.get('location'),/discord.com\/oauth2\/authorize/);assert.match(login.headers.get('set-cookie'),/HttpOnly/);
 }finally{await new Promise(resolve=>server.close(resolve));db.close();}
});
test('Dashboard kiểm tra quyền mới nhất và chia sẻ validation cấu hình với slash command',async t=>{
 const nativeFetch=globalThis.fetch;
 const actor={id:'222222222222222222',permissions:new PermissionsBitField([P.ManageGuild])};
 const channelId='333333333333333333';
 const staleId='444444444444444444';
 const guildId=process.env.GUILD_ID;
 const bot={permissions:new PermissionsBitField()};
 const channel={id:channelId,guildId,type:ChannelType.GuildText,permissionsFor:()=>new PermissionsBitField([P.ViewChannel,P.SendMessages])};
 const guild={id:guildId,members:{async fetch(){return actor;},async fetchMe(){return bot;}},channels:{async fetch(){return channel;}}};
 const db=openDatabase(':memory:');
 const client={guilds:{cache:new Map([[guildId,guild]])},options:{intents:new IntentsBitField()},isReady:()=>true};
 const server=start(client,db);
 t.after(async()=>{await new Promise(resolve=>server.close(resolve));db.close();});
 await new Promise((resolve,reject)=>server.listening?resolve():server.once('listening',resolve).once('error',reject));
 const base=`http://127.0.0.1:${server.address().port}`;
 t.mock.method(globalThis,'fetch',async(input,options)=>{
  if(input==='https://discord.com/api/v10/oauth2/token')return Response.json({access_token:'test-oauth-access-token'});
  if(input==='https://discord.com/api/v10/users/@me')return Response.json({id:actor.id,username:'Tester'});
  assert.ok(input.startsWith(base+'/'),'chỉ cho phép HTTP loopback trong test');
  return nativeFetch(input,options);
 });
 const login=await fetch(base+'/login',{redirect:'manual'});
 const state=new URL(login.headers.get('location')).searchParams.get('state');
 const callback=await fetch(`${base}/oauth/callback?state=${state}&code=test`,{
  redirect:'manual',headers:{cookie:login.headers.get('set-cookie').split(';')[0]}
 });
 assert.equal(callback.status,302);
 const cookie=callback.headers.get('set-cookie').split(';')[0];
 const me=await fetch(base+'/api/me',{headers:{cookie}});
 const {csrf}=await me.json();
 assert.equal((await fetch(base+'/api/study',{headers:{cookie}})).status,404);
 const overview=await fetch(base+'/api/overview',{headers:{cookie}});
 assert.equal(overview.status,200);
 const stats=await overview.json();
 assert.equal(stats.openTickets,0);
 assert.equal(stats.serverCount,1);
 assert.ok(!Object.hasOwn(stats,'studySessions'));
 const post=data=>fetch(base+'/api/settings',{
  method:'POST',headers:{cookie,'x-csrf-token':csrf,'content-type':'application/json'},body:JSON.stringify(data)
 });
 setSetting(db,guildId,'goodbye_channel',staleId);

 const memberFeature=await post({welcome_channel:channelId});
 assert.equal(memberFeature.status,400);
 assert.match((await memberFeature.json()).error,/Server Members Intent/);
 const transcript=await post({ticket_transcript:'true'});
 assert.equal(transcript.status,400);
 assert.match((await transcript.json()).error,/Message Content Intent/);
 const valid=await post({modlog_channel:channelId});
 assert.equal(valid.status,200);
 assert.equal(setting(db,guildId,'modlog_channel'),channelId);
 assert.equal(setting(db,guildId,'goodbye_channel'),staleId);

 fs.writeFileSync(join(process.env.TRANSCRIPT_DIR,'ticket-1.html'),'<p>Sample transcript</p>');
 const insert=db.prepare(`INSERT INTO tickets(id,guild_id,owner_id,status,created_at,transcript_path,transcript_status)
  VALUES(?,?,?,?,? ,?,?)`);
 insert.run(1,guildId,actor.id,'closed',Date.now(),'C:\\old\\data\\transcripts\\ticket-1.html','complete');
 insert.run(2,staleId,actor.id,'closed',Date.now(),'ticket-2.html','complete');
 insert.run(3,guildId,actor.id,'open',Date.now(),'ticket-3.html','complete');
 insert.run(4,guildId,actor.id,'closed',Date.now(),'../ticket-4.html','complete');
 const openTranscript=id=>fetch(`${base}/api/transcript?id=${id}`,{headers:{cookie}});
 const closed=await openTranscript(1);
 assert.equal(closed.status,200);
 assert.match(closed.headers.get('content-security-policy'),/sandbox/);
 assert.match(await closed.text(),/Sample transcript/);
 assert.equal((await openTranscript(2)).status,404);
 assert.equal((await openTranscript(3)).status,404);
 assert.equal((await openTranscript(4)).status,403);

 actor.permissions.remove(P.ManageGuild);
 assert.equal((await openTranscript(1)).status,401);
 const revoked=await post({modlog_channel:''});
 assert.equal(revoked.status,401);
 assert.equal(setting(db,guildId,'modlog_channel'),channelId);
 const attempt=await fetch(base+'/login',{redirect:'manual'});
 const otherState=new URL(attempt.headers.get('location')).searchParams.get('state');
 const denied=await fetch(`${base}/oauth/callback?state=${otherState}&code=test`,{
  redirect:'manual',headers:{cookie:attempt.headers.get('set-cookie').split(';')[0]}
 });
 assert.equal(denied.status,403);
 assert.equal(denied.headers.get('set-cookie'),null);
});
