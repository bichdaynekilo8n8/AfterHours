const test=require('node:test');
const assert=require('node:assert/strict');
const Module=require('node:module');
const {EventEmitter}=require('node:events');
const {PassThrough}=require('node:stream');
const {Events}=require('discord.js');
const {probeExecutable,openYouTubeAudio,errorKind}=require('../src/features/music-runtime');
process.env.MUSIC_ENABLED='true';
process.env.ENABLE_YOUTUBE_EXTRACTOR='true';
const {commands}=require('../src/command-definitions');
const {openDatabase,setting}=require('../src/db');
const music=require('../src/features/music');

function db(){return openDatabase(':memory:')}
function fakeQueue(){const state={paused:false,volume:50,skips:0,deleted:0,mode:0,shuffled:0};const q={
 currentTrack:{title:'Sample',url:'https://soundcloud.com/artist/song'},repeatMode:0,
 tracks:{toArray:()=>[{title:'Bài A'},{title:'Bài B'}],shuffle:()=>state.shuffled++},
 node:{isPaused:()=>state.paused,setPaused:v=>{state.paused=v;return true;},skip:()=>state.skips++,setVolume:v=>state.volume=v},
 setRepeatMode:v=>{state.mode=v;q.repeatMode=v;},delete:()=>state.deleted++,
 };return {q,state};}

test('Music commands tồn tại, JSON hợp lệ và không trùng tên',()=>{
 const all=commands.map(c=>c.toJSON()),names=all.map(x=>x.name);
 assert.equal(new Set(names).size,names.length);assert.equal(all.length,37);
 for(const n of music.MUSIC_COMMANDS)assert.ok(names.includes(n),n);
 const play=all.find(c=>c.name==='play');assert.equal(play.options[0].name,'query');assert.equal(play.options[0].required,true);
});
test('Nhận YouTube video, Shorts, Spotify, SoundCloud, Apple Music, Vimeo và tên bài',()=>{
 for(const [url,expected] of [
  ['https://youtube.com/watch?v=abc','youtube.com'],['https://youtu.be/abc','youtu.be'],
  ['https://www.youtube.com/shorts/abcdef','youtube.com'],
  ['https://open.spotify.com/track/abc','open.spotify.com'],
  ['https://soundcloud.com/artist/track','soundcloud.com'],
  ['https://on.soundcloud.com/xyz','on.soundcloud.com'],
  ['https://music.apple.com/vn/album/id123','music.apple.com'],
  ['https://vimeo.com/123','vimeo.com']]) assert.equal(music.classifyQuery(url).provider,expected);
 assert.equal(music.classifyQuery('Lofi học bài').provider,'search');
});
test('Từ chối file nội bộ, giao thức lạ, localhost, URL không được duyệt',()=>{
 for(const q of ['http://example.com/track.mp3','https://127.0.0.1/file.mp3','https://localhost/a.mp3',
  'https://192.168.1.1/song.mp3','https://youtube.com.evil.test/song','file:///etc/passwd',
  'https://example.com/track.mp3','https://user:pass@soundcloud.com/test','https://soundcloud.com:8080/track',
  'https://evil.local/track.mp3'])assert.throws(()=>music.classifyQuery(q),q);
});
test('Direct audio chỉ từ domain trong allowlist, không dựa trên domain giả',()=>{
 assert.equal(music.classifyQuery('https://media.example.org/a.mp3',['media.example.org']).provider,'direct');
 assert.throws(()=>music.classifyQuery('https://media.example.org.evil.tld/a.mp3',['media.example.org']));
 assert.throws(()=>music.classifyQuery('https://192.168.1.10/a.mp3',['192.168.1.10']));
});
test('Giới hạn chiều dài và cấm ký tự điều khiển',()=>{
 assert.throws(()=>music.classifyQuery('a'.repeat(501)));
 assert.throws(()=>music.classifyQuery('bad\nquery'));
});
test('Chỉ điều khiển cùng phòng Voice',async()=>{
 const i={guild:{members:{}},member:{voice:{channel:{id:'a'}}}};
 await assert.rejects(music.guardVoice(i,{channel:{id:'b'}}),/phòng Voice khác/);
 assert.equal((await music.guardVoice(i,{channel:{id:'a'}})).id,'a');
});
test('Bot thiếu quyền kết nối và nói trong Voice bị từ chối',async()=>{
 const i={guild:{members:{me:{voice:{},id:'b'}}},member:{voice:{channel:{id:'a',permissionsFor:()=>({has:()=>false})}}}};
 await assert.rejects(music.guardVoice(i,null,{joining:true}),/thiếu quyền/);
});
test('Pause, resume và toggle hoạt động đúng, chặn trạng thái không hợp lệ',()=>{
 const {q,state}=fakeQueue();
 assert.match(music.applyControl('pause',q),/tạm dừng/);assert.equal(state.paused,true);
 assert.throws(()=>music.applyControl('pause',q));
 music.applyControl('toggle',q);assert.equal(state.paused,false);
 assert.throws(()=>music.applyControl('resume',q));
 music.applyControl('pause',q);music.applyControl('resume',q);assert.equal(state.paused,false);
});
test('Skip, shuffle, stop và leave thao tác đúng queue',()=>{
 const {q,state}=fakeQueue();music.applyControl('skip',q);music.applyControl('shuffle',q);music.applyControl('stop',q);music.applyControl('leave',q);
 assert.deepEqual([state.skips,state.shuffled,state.deleted],[1,1,2]);
});
test('Loop off/track/queue và button loop lần lượt thay đổi',()=>{
 const {q,state}=fakeQueue();music.applyControl('loop',q,{getString:()=> 'track'});
 assert.equal(state.mode,1);music.applyControl('loop',q,null);assert.equal(state.mode,2);
 music.applyControl('loop',q,null);assert.equal(state.mode,0);
});
test('Volume có giới hạn, lưu qua SQLite',()=>{
 const conn=db();const {q,state}=fakeQueue();
 music.applyControl('volume',q,{getInteger:()=>125},conn,'guild');
 assert.equal(state.volume,125);assert.equal(setting(conn,'guild','music_volume'),'125');
 assert.throws(()=>music.applyControl('volume',q,{getInteger:()=>200},conn,'guild'));
 conn.close();
});
test('Queue preview không chứa markdown thô ngoài dự kiến và giới hạn bài',()=>{
 const {q}=fakeQueue();q.tracks.toArray=()=>Array.from({length:16},(_,i)=>({title:`Bài ${i+1}`}));
 const result=music.queuePreview(q);const embedData=result.toJSON();
 assert.ok(embedData.description.includes('… và 6 bài khác'));
});
test('Music System có trạng thái chẩn đoán dễ đọc',()=>{
 assert.ok(typeof music.statusText()==='string');
 assert.ok(typeof music.ffmpegAvailable()==='boolean');
});

function waitFor(predicate) {
 return new Promise((resolve, reject) => {
  let attempts = 0;
  function poll() {
   if (predicate()) resolve();
   else if (++attempts === 100) reject(Error('Không nhận được trạng thái mô phỏng'));
   else setImmediate(poll);
  }
  poll();
 });
}

function track(title='Sample') {
 return {title,url:'https://soundcloud.com/artist/song',requestedBy:{id:'u'}};
}

async function setupPlayer(t,{failYouTube=false,metadataError}={}) {
 const state={events:new EventEmitter(),client:new EventEmitter(),queues:new Map(),messages:[],edits:[],deletions:0,searches:0,skips:0,
  search:async()=>({tracks:[track()]}),start:async(queue,song)=>{
   queue.currentTrack=song;
   state.events.emit('playerStart',queue,song);
  }};
 state.client.user={id:'bot'};
 const {events,client,queues}=state;
 const connections=new Map();
 function makeQueue(guild,opts) {
  const waiting=[];
  let paused=false;
  let volume=opts.volume;
  const queue={
   guild,currentTrack:null,channel:null,connection:null,repeatMode:0,
   tracks:{toArray:()=>[...waiting],shuffle:()=>waiting.reverse()},
   addTrack(tracks) {
    assert.ok(waiting.length+tracks.length<=opts.maxSize);
    waiting.push(...tracks);
   },
   async connect(channel,options) {
    this.channel=channel;
    this.connection={
     joinConfig:{channelId:channel.id},
     state:{status:'ready'},
     destroy(){this.state.status='destroyed';}
    };
    connections.set(options.group,this.connection);
    await state.join?.(this);
   },
   setRepeatMode(mode){this.repeatMode=mode;},
   delete(){
    queues.delete(guild.id);
    this.connection?.destroy();
    waiting.length=0;
    this.currentTrack=null;
    state.deletions++;
    state.events.emit('queueDelete',this);
   },
   node:{
    getVolume:()=>volume,setVolume:next=>{volume=next;},isPaused:()=>paused,
    setPaused(next){
     paused=next;
     events.emit(next?'playerPause':'playerResume',queue);
     return true;
    },
    async play(song){
     const next=song||waiting.shift();
     return state.start(queue,next,opts);
    },
    skip(){
     state.skips++;
     const previous=queue.currentTrack;
     if(!previous)return false;
     events.emit('playerFinish',queue,previous);
     queue.currentTrack=null;
     if(waiting.length)void this.play();
     else events.emit('emptyQueue',queue);
     events.emit('playerSkip',queue,previous,'MANUAL');
     return true;
    }
   }
  };
  return queue;
 }

 class PlayerMock extends EventEmitter {
  constructor(){
   super();
   this.events=events;
   this.nodes={
    cache:queues,get:id=>queues.get(id),
    create:(guild,options)=>{
     const queue=makeQueue(guild,options);
     queues.set(guild.id,queue);
     return queue;
    }
   };
   this.voiceUtils={getConnection:(_guild,id)=>connections.get(id)};
   const store=new Map();
   this.extractors=new EventEmitter();
   this.extractors.store=store;
   this.extractors.register=async(Extractor,options)=>{
    const id=Extractor.identifier;
    if(id==='youtube'){
     state.youtubeOptions=options;
     if(failYouTube)return null;
    }
    const instance=new Extractor();
    store.set(id,instance);
    return instance;
   };
   this.extractors.loadMulti=async items=>{for(const item of items)await this.extractors.register(item);};
  }
  async search(query,options){
   state.searches++;
   return state.search(query,this.extractors.store,options);
  }
  async destroy(){this.events.removeAllListeners();state.destroyed=true;}
 }

 class MockExtractor {
  static identifier='soundcloud';
  async handle(){
   if(metadataError)throw metadataError;
   return {tracks:[track()]};
  }
 }
 class MockYouTubeExtractor extends MockExtractor {static identifier='youtube';}
 const original=Module._load;
 t.mock.method(Module,'_load',function(id,...args){
  if(id==='discord-player')return {Player:PlayerMock};
  if(id==='@discord-player/extractor')return {DefaultExtractors:[MockExtractor]};
  if(id==='discord-player-youtubedlp')return {
   YouTubeDlpExtractor:MockYouTubeExtractor,setYtDlpPath:()=>{},setFFmpegPath:()=>{}
  };
  return original.call(this,id,...args);
 });
 t.mock.method(console,'info',()=>{});
 const connection=db();
 t.after(async()=>{await music.shutdown();connection.close();});
 const versions={
  ffmpeg:{command:'ffmpeg',version:'6.1.1'},ytDlp:{command:'yt-dlp',version:'2026.10.26'},
  opus:{version:'7.2.0',engine:'mediaplex',engineVersion:'1.0.0'},
  discordPlayer:'7.2.0',youtubeExtractor:'1.2.4'
 };
 assert.equal(await music.initialize(client,{probe:()=>versions}),true);
 const vc={id:'room',permissionsFor:()=>({has:()=>true})};
 const guild={id:'g',members:{me:{id:'bot',voice:{channelId:null}}}};
 const text={
  async send(payload){
   state.messages.push(payload);
   return {async edit(next){state.edits.push(next);}};
  }
 };
 function interaction(commandName,query='https://soundcloud.com/artist/song') {
  const replies=[];
  return {
   commandName,replies,guild,guildId:guild.id,user:{id:'u'},member:{voice:{channel:vc}},channel:text,
   options:{getString:()=>query,getInteger:()=>90},
   async deferReply(){this.deferred=true;replies.push('deferred');},
   async editReply(value){replies.push(value);},
   async reply(value){replies.push(value);}
  };
 }
 const command=async(name,query)=>{
  const i=interaction(name,query);
  await music.handleCommand(i,connection);
  return i;
 };
 const button=(id,member)=>{
  const i=interaction();
  i.customId=id;
  if(member)i.member=member;
  return music.handleButton(i,connection).then(()=>i);
 };
 return {state,connection,command,button,interaction,connectionFor:g=>queues.get(g||guild.id)?.connection};
}

function response(i) {return i.replies.at(-1);}
function buttonId(payload, index=0) {return payload.components[0].components[index].data.custom_id;}
function queuedResult(length) {
 const tracks=Array.from({length},(_,n)=>track(`Bài ${n+1}`));
 return {playlist:{tracks},tracks};
}

test('Doctor kiểm tra exit code và nội dung version của binary thực tế',()=>{
 const commands=[];
 const actual=probeExecutable(['broken','working'],['-version'],/^ffmpeg version (\S+)/,
  (command,args,options)=>{
   commands.push(command);
   assert.deepEqual(args,['-version']);
   assert.ok(options.timeout);
   return {status:command==='broken'?1:0,stdout:'ffmpeg version 6.1.1'};
  });
 assert.deepEqual(commands,['broken','working']);
 assert.deepEqual(actual,{command:'working',version:'6.1.1'});
 assert.equal(probeExecutable(['missing'],['--version'],/^(\d+)$/,()=>({status:null})),null);
});

test('yt-dlp bỏ qua config và cookie; lỗi nội dung được phân loại, dừng stream dọn child',async()=>{
 let args, kills=0;
 const child=new EventEmitter();
 Object.assign(child,{
  stdout:new PassThrough(),stderr:new PassThrough(),exitCode:null,signalCode:null,
  kill(){kills++;this.signalCode='SIGTERM';}
 });
 const stream=openYouTubeAudio('yt-dlp','https://youtu.be/track',(_binary,actual,options)=>{
  args=actual;
  assert.equal(Object.hasOwn(options.env,'DISCORD_TOKEN'),false);
  return child;
 });
 assert.ok(args.includes('--ignore-config'));
 assert.ok(!args.some(arg=>arg.includes('cookies')));
 const failed=new Promise(resolve=>stream.once('error',resolve));
 const closed=new Promise(resolve=>stream.once('close',resolve));
 child.stderr.write('Sign in to confirm this video is allowed');
 child.exitCode=1;
 child.emit('close',1);
 assert.equal(errorKind(await failed),'restricted');
 await closed;
 assert.equal(kills,0);
});

test('Extractor YouTube dùng đúng option và lỗi đăng ký vẫn giữ nguồn khác',async t=>{
 const {state,command,connectionFor}=await setupPlayer(t,{failYouTube:true});
 assert.deepEqual(state.youtubeOptions.agent,{autoCookiesFromBrowser:false});
 assert.match(response(await command('play','https://youtu.be/example')).content,/YouTube chưa sẵn sàng/);
 assert.equal(connectionFor(),undefined);
 assert.match(response(await command('play')).embeds[0].data.title,/Đã nhận yêu cầu/);
});

test('Lỗi metadata gốc được phân loại dù Discord Player trả kết quả rỗng',async t=>{
 const metadataError=Object.assign(Error('private video; Authorization: Bearer fakeUnsharedTestSecret'),{code:403});
 const {state,command}=await setupPlayer(t,{metadataError});
 state.search=async(_query,store)=>{
  await store.get('soundcloud').handle().catch(()=>{});
  return {tracks:[]};
 };
 const rejected=response(await command('play'));
 assert.match(rejected.content,/giới hạn/);
 assert.doesNotMatch(rejected.content,/fakeUnsharedTestSecret/);
 assert.equal(state.queues.size,0);
});

test('Play đang nạp chỉ nhận yêu cầu; sự kiện playerStart mới báo đang phát',async t=>{
 const {state,command}=await setupPlayer(t);
 let notify;
 state.start=async(queue,song)=>{queue.currentTrack=song;notify=()=>state.events.emit('playerStart',queue,song);};
 const played=response(await command('play'));
 assert.match(played.embeds[0].data.title,/Đã nhận/);
 assert.equal(state.messages.length,0);
 assert.match(response(await command('musicstatus')).content,/Đang nạp audio/);
 notify();
 await waitFor(()=>state.messages.length===1);
 assert.match(state.messages[0].embeds[0].data.title,/Đang phát/);
 assert.match(response(await command('musicstatus')).content,/Đang phát/);
 assert.match(response(await command('pause')).content,/tạm dừng/);
 assert.match(response(await command('musicstatus')).content,/Tạm dừng/);
 assert.match(response(await command('resume')).content,/tiếp tục/);
 assert.match(response(await command('volume')).content,/90%/);
});

test('Luồng lỗi trước audio không gửi thông báo đã phát và giải phóng queue',async t=>{
 const {state,command}=await setupPlayer(t);
 state.start=async()=>{throw Error('ffmpeg decoder failed');};
 assert.match(response(await command('play')).content,/FFmpeg/);
 assert.equal(state.messages.some(message=>message.embeds?.[0].data.title.includes('Đang phát')),false);
 assert.equal(state.queues.size,0);
 await waitFor(()=>state.messages.some(message=>message.content?.includes('FFmpeg')));
});

test('Lỗi khi deferReply giải phóng pending để yêu cầu sau có thể phát',async t=>{
 const {state,interaction,connection,command}=await setupPlayer(t);
 const i=interaction('play');
 i.deferReply=async()=>{throw Error('Discord network error');};
 await music.handleCommand(i,connection);
 assert.equal(state.searches,0);
 assert.equal(state.queues.size,0);
 assert.ok(response(await command('play')).embeds);
});

test('DeferReply không hoàn tất cũng hết hạn và không giữ pending',async t=>{
 const {state,interaction,connection,command}=await setupPlayer(t);
 t.mock.timers.enable({apis:['setTimeout']});
 let started=false;
 const i=interaction('play');
 i.deferReply=()=>{started=true;return new Promise(()=>{});};
 const pending=music.handleCommand(i,connection);
 await waitFor(()=>started);
 t.mock.timers.tick(5000);
 await pending;
 assert.match(response(i).content,/Không xác nhận được lệnh với Discord/);
 assert.equal(state.searches,0);
 assert.ok(response(await command('play')).embeds);
});

test('Metadata quá hạn không giữ pending và kết quả muộn không đổi phiên mới',async t=>{
 const {state,interaction,connection,command}=await setupPlayer(t);
 t.mock.timers.enable({apis:['setTimeout']});
 let complete;
 state.search=()=>new Promise(resolve=>{complete=resolve;});
 const i=interaction('play');
 const operation=music.handleCommand(i,connection);
 await waitFor(()=>Boolean(complete));
 t.mock.timers.tick(28000);
 await operation;
 assert.match(response(i).content,/quá thời gian/);
 state.search=async()=>({tracks:[track('Phiên mới')]});
 await command('play');
 complete({tracks:[track('Phiên đã hết hạn')]});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(state.queues.get('g').currentTrack.title,'Phiên mới');
 assert.equal(state.queues.get('g').tracks.toArray().length,0);
});

test('Playlist và request đồng thời giữ giới hạn 50 tính cả bài đang phát',async t=>{
 const {state,connection,interaction,command}=await setupPlayer(t);
 let complete;
 state.search=()=>new Promise(resolve=>{complete=resolve;});
 const first=interaction('play');
 const playing=music.handleCommand(first,connection);
 await waitFor(()=>Boolean(complete));
 assert.match(response(await command('play')).content,/Đang xử lý/);
 complete(queuedResult(51));
 await playing;
 assert.match(response(first).content,/giới hạn 50/);
 assert.equal(state.queues.size,0);

 const duplicate=track('Cùng bản nhạc');
 const tracks=Array(49).fill(duplicate);
 state.search=async()=>({playlist:{tracks},tracks});
 assert.ok(response(await command('play')).embeds);
 assert.equal(state.queues.get('g').tracks.toArray().length,48);
 state.search=async()=>queuedResult(2);
 assert.match(response(await command('play')).content,/còn 1 chỗ/);
 state.search=async()=>({tracks:[track('Bài thứ 50')]});
 assert.ok(response(await command('play')).embeds);
 assert.equal(state.queues.get('g').tracks.toArray().length,49);
 assert.match(response(await command('play')).content,/đạt giới hạn 50/);
 assert.match(response(await command('musicstatus')).content,/50\/50/);
});

test('Stop hủy tìm nguồn; hàng chờ mới không nhận kết quả trễ',async t=>{
 const {state,connection,interaction,command}=await setupPlayer(t);
 let complete;
 state.search=()=>new Promise(resolve=>{complete=resolve;});
 const first=interaction('play');
 const operation=music.handleCommand(first,connection);
 await waitFor(()=>Boolean(complete));
 assert.match(response(await command('stop')).content,/Đã dừng/);
 await operation;
 assert.match(response(first).content,/đã bị hủy/);
 state.search=async()=>({tracks:[track('New')]});
 await command('play');
 complete(queuedResult(30));
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(state.queues.get('g').tracks.toArray().length,0);
 assert.equal(state.queues.get('g').currentTrack.title,'New');
});

test('Kết nối Voice quá hạn được dọn ngay và hoàn tất muộn không xóa phiên mới',async t=>{
 const {state,connection,interaction,command}=await setupPlayer(t);
 t.mock.timers.enable({apis:['setTimeout']});
 let complete;
 state.join=()=>new Promise(resolve=>{complete=resolve;});
 const i=interaction('play');
 const operation=music.handleCommand(i,connection);
 await waitFor(()=>Boolean(complete));
 const old=state.queues.get('g').connection;
 assert.match(response(await command('musicstatus')).content,/Đang kết nối Voice/);
 t.mock.timers.tick(15000);
 await operation;
 assert.match(response(i).content,/không kết nối được/);
 assert.equal(old.state.status,'destroyed');
 assert.equal(state.queues.size,0);
 state.join=null;
 await command('play');
 complete();
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(state.queues.get('g').connection.state.status,'ready');
});

test('Audio nạp quá hạn giải phóng stream, phiên và pending',async t=>{
 const {state,connection,interaction,command}=await setupPlayer(t);
 t.mock.timers.enable({apis:['setTimeout']});
 const stream=new PassThrough();
 let awaitingAudio=false;
 state.start=async(_queue,song,opts)=>{
  await opts.onStreamExtracted(stream,song);
  awaitingAudio=true;
  return new Promise(()=>{});
 };
 const i=interaction('play');
 const operation=music.handleCommand(i,connection);
 await waitFor(()=>awaitingAudio);
 t.mock.timers.tick(22000);
 await operation;
 assert.match(response(i).content,/quá thời gian/);
 assert.equal(stream.destroyed,true);
 assert.equal(state.queues.size,0);
 state.start=async(queue,song)=>{queue.currentTrack=song;state.events.emit('playerStart',queue,song);};
 assert.ok(response(await command('play')).embeds);
});

test('Lỗi stream giữa bài gửi cảnh báo rồi tiếp tục với bài kế tiếp',async t=>{
 const {state,command}=await setupPlayer(t);
 const streams=[];
 state.start=async(queue,song,opts)=>{
  const stream=new PassThrough();
  streams.push(stream);
  await opts.onStreamExtracted(stream,song);
  queue.currentTrack=song;
  state.events.emit('playerStart',queue,song);
 };
 state.search=async()=>queuedResult(2);
 await command('play');
 await waitFor(()=>state.messages.length===1);
 streams[0].destroy(Object.assign(Error('network disconnected'),{code:'ECONNRESET'}));
 await waitFor(()=>state.queues.get('g').currentTrack?.title==='Bài 2');
 assert.equal(state.skips,1);
 assert.equal(streams[0].destroyed,true);
 await waitFor(()=>state.messages.some(message=>message.content?.includes('Kết nối đến nguồn nhạc')));
});

test('Button cũ và button của người khác phòng không điều khiển phiên mới',async t=>{
 const {state,command,button}=await setupPlayer(t);
 await command('play');
 await waitFor(()=>state.messages.length===1);
 const old=buttonId(state.messages[0],4);
 const outsider=await button(old,{voice:{channel:{id:'other-room'}}});
 assert.match(response(outsider).content,/phòng Voice khác/);
 assert.equal(state.deletions,0);
 assert.match(response(await command('leave')).content,/rời Voice/);
 await waitFor(()=>state.edits.length>0);
 assert.ok(state.edits[0].components[0].components.every(component=>component.data.disabled));
 await command('play');
 const legacy=await button('music:stop');
 assert.match(response(legacy).content,/hết hạn/);
 assert.match(response(await button(old)).content,/hết hạn/);
 assert.equal(state.queues.size,1);
});

test('Disconnect Voice, mất Gateway và xóa kênh dọn tài nguyên, listener và panel',async t=>{
 const {state,command,button}=await setupPlayer(t);
 await command('play');
 await waitFor(()=>state.messages.length===1);
 const id=buttonId(state.messages[0],4);
 const previous=state.queues.get('g');
 state.client.emit(Events.VoiceStateUpdate,{channelId:'room'},{id:'bot',channelId:null,guild:{id:'g'}});
 assert.equal(previous.connection.state.status,'destroyed');
 assert.equal(state.queues.size,0);
 assert.match(response(await button(id)).content,/hết hạn/);
 await command('play');
 state.events.emit('disconnect',previous);
 state.events.emit('emptyChannel',previous);
 assert.equal(state.queues.size,1);
 state.client.emit(Events.ChannelDelete,{guildId:'g',id:'room'});
 assert.equal(state.queues.size,0);
 await command('play');
 state.client.guilds={cache:new Map([['g',{shardId:0}]])};
 state.client.emit(Events.ShardDisconnect,{code:1006},1);
 assert.equal(state.queues.size,1);
 state.client.emit(Events.ShardDisconnect,{code:1006},0);
 assert.equal(state.queues.size,0);
 await music.shutdown();
 assert.equal(state.client.listenerCount(Events.VoiceStateUpdate),0);
 assert.equal(state.client.listenerCount(Events.ChannelDelete),0);
 assert.equal(state.client.listenerCount(Events.ShardDisconnect),0);
 assert.equal(state.events.listenerCount('playerStart'),0);
});

test('Bài mới trong thời gian rảnh không bị timer của hàng chờ cũ ngắt',async t=>{
 const {state,command}=await setupPlayer(t);
 t.mock.timers.enable({apis:['setTimeout']});
 await command('play');
 await command('skip');
 assert.match(response(await command('musicstatus')).content,/Trạng thái: Rảnh/);
 await command('play');
 t.mock.timers.tick(60000);
 assert.equal(state.queues.size,1);

 await command('skip');
 t.mock.timers.tick(60000);
 assert.equal(state.queues.size,0);
});
