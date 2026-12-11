const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {tmpdir} = require('node:os');
const {once, EventEmitter} = require('node:events');
const {spawnSync} = require('node:child_process');
const {DatabaseSync} = require('node:sqlite');

process.env.DASHBOARD_ENABLED = 'false';
process.env.HEALTH_ENABLED = 'true';
process.env.HTTP_HOST = '127.0.0.1';
process.env.PORT = '0';
process.env.NODE_ENV = 'development';

const {openDatabase, setting, setSetting} = require('../src/db');
const {backupDatabase, copyDatabase, checkDatabase} = require('../src/db-backup');
const {accessState, remoteAddress, sameOrigin, SESSION_TTL, OAUTH_TTL} = require('../src/dashboard/access');
const {start} = require('../src/dashboard/server');
const {loginGateway} = require('../index');
const {healthState, retry} = require('../src/runtime');
const {appendLog, recentLogs} = require('../src/logger');
const {probeFFmpegAudio, openYouTubeAudio} = require('../src/features/music-runtime');

function workspace(t) {
  const directory = fs.mkdtempSync(path.join(tmpdir(),'after-hours-prod-test-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  return directory;
}

test('OAuth state, phiên và bucket có TTL và giới hạn, phiên hết hạn đóng SSE đúng một lần', () => {
  let now=0;
  const expired=[];
  const access=accessState({now:()=>now,sessionLimit:2,oauthLimit:2,ipLimit:2,closeSession:id=>expired.push(id)});
  try {
    assert.equal(access.sessions.add('s1',{user:'a'}),true);
    assert.equal(access.sessions.add('s2',{user:'b'}),true);
    assert.equal(access.sessions.add('s3',{}),false);
    assert.equal(access.oauth.add('state',true),true);
    access.oauth.drop('state');
    assert.equal(access.oauth.get('state'),undefined);
    assert.equal(access.oauth.add('another',true),true);
    for(let i=0;i<1000;i++)assert.equal(access.allow('ip',4),i<4);
    assert.equal(access.allow('ip2',4),true);
    assert.equal(access.allow('ip3',4),false);
    now=OAUTH_TTL;
    assert.equal(access.oauth.get('another'),undefined);
    assert.equal(access.allow('ip3',4),true);
    assert.equal(access.sessions.get('s1').user,'a');
    now=SESSION_TTL;
    assert.equal(access.sessions.get('s1'),undefined);
    assert.equal(access.sessions.add('s3',{}),true);
    assert.deepEqual(expired,['s1']);
  } finally {access.close();}
  assert.deepEqual(expired,['s1','s2','s3']);
});

test('Origin sai bị từ chối và X-Real-IP chỉ được tin từ reverse proxy loopback đã bật', () => {
  const req={socket:{remoteAddress:'192.0.2.3'},headers:{'x-real-ip':'192.0.2.4',origin:'https://evil.invalid'}};
  assert.equal(remoteAddress(req,true),'192.0.2.3');
  req.socket.remoteAddress='127.0.0.1';
  assert.equal(remoteAddress(req,false),'127.0.0.1');
  assert.equal(remoteAddress(req,true),'192.0.2.4');
  assert.equal(sameOrigin(req,'https://dashboard.invalid'),false);
  req.headers.origin='https://dashboard.invalid';
  assert.equal(sameOrigin(req,'https://dashboard.invalid'),true);
  req.headers['sec-fetch-site']='cross-site';
  assert.equal(sameOrigin(req,'https://dashboard.invalid'),false);
});

test('Snapshot WAL giữ dữ liệu commit, restore kiểm tra integrity và từ chối ghi đè', t => {
  const directory=workspace(t);
  const source=path.join(directory,'source.sqlite');
  const copies=path.join(directory,'backups');
  const recovered=path.join(directory,'restored.sqlite');
  const db=openDatabase(source);
  try {
    assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode,'wal');
    setSetting(db,'g','example','committed');
    db.exec('BEGIN IMMEDIATE');
    setSetting(db,'g','example','uncommitted');
    const snapshot=backupDatabase(source,copies,2);
    db.exec('ROLLBACK');
    copyDatabase(snapshot,recovered);
    const restored=openDatabase(recovered);
    try {
      checkDatabase(restored,true);
      assert.equal(setting(restored,'g','example'),'committed');
      assert.equal(restored.prepare('SELECT MAX(version) version FROM schema_migrations').get().version,5);
    } finally {restored.close();}
    assert.throws(()=>copyDatabase(snapshot,recovered),/đã tồn tại/);
    const stale=path.join(directory,'stale.sqlite');
    fs.writeFileSync(`${stale}-wal`,'');
    assert.throws(()=>copyDatabase(snapshot,stale),/đã tồn tại/);
    const broken=path.join(directory,'broken.sqlite');fs.writeFileSync(broken,Buffer.alloc(256,0xff));
    assert.throws(()=>copyDatabase(broken,path.join(directory,'invalid-output.sqlite')));
    fs.writeFileSync(path.join(copies,'operator.sqlite'),'operator file');
    backupDatabase(source,copies,2);backupDatabase(source,copies,2);
    assert.equal(fs.readdirSync(copies).length,3);
    assert.equal(fs.readFileSync(path.join(copies,'operator.sqlite'),'utf8'),'operator file');
  } finally {db.close();}
});

test('Health công khai chỉ có trạng thái, readiness phản ánh Gateway, SQLite và shutdown', async t => {
  const db=openDatabase(':memory:');
  const client={isReady:()=>client.connected,connected:false,ws:{ping:12}};
  const health=healthState(db,()=>client);
  const server=start(client,db,{health});
  await once(server,'listening');
  t.after(async()=>{await server.shutdown();db.close();});
  const base=`http://127.0.0.1:${server.address().port}`;
  assert.deepEqual(await (await fetch(base+'/healthz')).json(),{status:'alive'});
  assert.equal((await fetch(base+'/readyz')).status,503);
  health.modules.discordCommands='ok';
  health.online();client.connected=true;
  const check=await fetch(base+'/readyz');
  assert.equal(check.status,200);
  assert.deepEqual(await check.json(),{status:'ready'});
  assert.equal(health.snapshot().discord.latencyMs,12);
  assert.ok(health.snapshot().memory.rssBytes>0);
  assert.equal((await fetch(base+'/api/health')).status,404);
  client.connected=false;
  assert.equal((await fetch(base+'/readyz')).status,503);
  client.connected=true;
  for(let round=0;round<8;round++){
    await Promise.all(Array.from({length:16},async()=>{
      const probe=await fetch(base+'/readyz');assert.equal(probe.status,200);await probe.json();
    }));
  }
  health.shutdown();
  assert.equal((await fetch(base+'/readyz')).status,503);
});

test('Retry hữu hạn cho lỗi mạng và hủy đăng nhập Gateway dọn client và listener', async () => {
  let attempts=0;
  const value=await retry(async()=>{if(++attempts<3)throw Object.assign(Error('temporary'),{code:'ECONNRESET'});return 'ready';},{baseDelay:1});
  assert.equal(attempts,3);
  assert.equal(value,'ready');
  attempts=0;
  await assert.rejects(retry(async()=>{attempts++;throw Object.assign(Error('invalid token'),{status:401});},{baseDelay:1}),/invalid token/);
  assert.equal(attempts,1);
  const client=new EventEmitter();
  client.login=()=>new Promise(()=>{});client.destroy=async()=>{client.destroyed=true;};
  const controller=new AbortController();
  const pending=loginGateway(()=>client,'dummy',false,()=>{},controller.signal);
  controller.abort(Error('stop'));
  await assert.rejects(pending,/stop/);
  assert.equal(client.destroyed,true);
  assert.equal(client.eventNames().length,0);
});

test('Unhandled rejection dừng tiến trình với lỗi và đóng SQLite cùng Discord', t => {
  const directory=workspace(t), root=path.resolve(__dirname,'..');
  const program=`
   const root=process.argv[1];
   const {Client}=require('node:module').createRequire(root+'/index.js')('discord.js');
   const {DatabaseSync}=require('node:sqlite');
   const close=DatabaseSync.prototype.close;
   DatabaseSync.prototype.close=function(){close.call(this);console.log('SQLite closed');};
   Client.prototype.login=async function(){setImmediate(()=>Promise.reject(Error('offline crash test')));};
   Client.prototype.destroy=async function(){console.log('Discord closed');};
   void require(root+'/index').main();`;
  const result=spawnSync(process.execPath,['-e',program,root],{cwd:directory,encoding:'utf8',timeout:12000,
    env:{...process.env,DISCORD_TOKEN:'test.offline.token',GUILD_ID:'111111111111111111',DB_PATH:path.join(directory,'bot.sqlite'),
      LOG_DIR:path.join(directory,'logs'),DASHBOARD_ENABLED:'false',HEALTH_ENABLED:'false',MUSIC_ENABLED:'false',ENABLE_MEMBERS_INTENT:'false'}});
  assert.ifError(result.error);
  assert.equal(result.status,1,result.stdout+result.stderr);
  assert.match(result.stderr,/FATAL.*Unhandled rejection/);
  assert.match(result.stdout,/Discord closed/);
  assert.match(result.stdout,/SQLite closed/);
});

test('Log rotation giới hạn file, đọc tail và che credential cũ theo mẫu', t => {
  const directory=workspace(t), filename=path.join(directory,'after-hours.log');
  const record=level=>`2026-12-11T00:00:00.000Z ${level.padEnd(5)} access_token=sample-value\n`;
  for(let i=0;i<12;i++)appendLog(filename,record('INFO'),80);
  appendLog(filename,record('FATAL'),80);
  assert.equal(fs.readdirSync(directory).length,4);
  const [fatal]=recentLogs('FATAL',filename);
  assert.match(fatal,/FATAL.*\[REDACTED\]/);
  assert.doesNotMatch(fatal,/sample-value/);
});

test('Music doctor xác nhận PCM đúng kích thước, yt-dlp bị treo sau SIGTERM được dừng', async t => {
  assert.equal(probeFFmpegAudio('ffmpeg',(_bin,args)=>({status:0,stdout:Buffer.alloc(args.includes('pipe:1')?3840:0)})),true);
  assert.equal(probeFFmpegAudio('ffmpeg',()=>({status:0,stdout:Buffer.alloc(10)})),false);
  const {PassThrough}=require('node:stream');
  const child=new EventEmitter();
  Object.assign(child,{stdout:new PassThrough(),stderr:new PassThrough(),exitCode:null,signalCode:null});
  const signals=[];
  child.kill=(signal='SIGTERM')=>{signals.push(signal);if(signal==='SIGKILL')child.emit('close',1);};
  t.mock.timers.enable({apis:['setTimeout']});
  const stream=openYouTubeAudio('fake-yt-dlp','https://example.invalid/media',()=>child);
  stream.destroy();
  await once(stream,'close');
  t.mock.timers.tick(1500);
  assert.deepEqual(signals,['SIGTERM','SIGKILL']);
});

test('Cấu hình VPS dùng tài khoản riêng, tự restart có giới hạn và backup hàng ngày', () => {
  const read=name=>fs.readFileSync(path.join(__dirname,'..','deploy',name),'utf8');
  const unit=read('after-hours.service'), script=read('update.sh');
  assert.match(unit,/^User=after-hours$/m);
  assert.match(unit,/^Restart=on-failure$/m);
  assert.match(unit,/^StartLimitBurst=5$/m);
  assert.match(unit,/^Environment=DB_PATH=\/var\/lib\/after-hours\//m);
  assert.match(unit,/^Environment=HTTP_HOST=127\.0\.0\.1$/m);
  assert.match(read('after-hours-backup.timer'),/^Persistent=true$/m);
  assert.match(script,/ci --omit=dev/);
  assert.ok(script.indexOf('backup "$data/predeploy"')<script.indexOf('activate "$release"'));
  assert.match(script,/activate "\$previous"/);
});
