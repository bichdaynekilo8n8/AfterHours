const {randomUUID} = require('node:crypto');
const {createRequire} = require('node:module');
const {AsyncLocalStorage} = require('node:async_hooks');
const {PermissionFlagsBits, ActionRowBuilder, ButtonBuilder, ButtonStyle, Events, escapeMarkdown, MessageFlags} = require('discord.js');
const {embed, ephemeral} = require('../utils');
const {setting, setSetting, audit} = require('../db');
const config = require('../config');
const {log, redact} = require('../logger');
const {inspectAudio, openYouTubeAudio, ERRORS, errorKind} = require('./music-runtime');
const {isIP} = require('node:net');
const {URL} = require('node:url');

const MUSIC_COMMANDS = new Set(['play','pause','resume','skip','stop','queue','nowplaying','loop','shuffle','volume','leave','musicstatus']);
const PROVIDERS = new Set(['youtube.com','youtube-nocookie.com','youtu.be','open.spotify.com','spotify.link','music.apple.com','soundcloud.com','on.soundcloud.com','vimeo.com','reverbnation.com']);
const DIRECT_AUDIO = /\.(?:mp3|ogg|opus|m4a|aac|flac|wav)(?:$|[?#])/i;
const YOUTUBE = new Set(['youtube.com', 'youtube-nocookie.com', 'youtu.be']);
const CONTROL_BUTTONS = [
  ['pause', ButtonStyle.Secondary, '⏯️'], ['skip', ButtonStyle.Primary, '⏭️'],
  ['shuffle', ButtonStyle.Secondary, '🔀'], ['loop', ButtonStyle.Secondary, '🔁'], ['stop', ButtonStyle.Danger, '⏹️']
];
const STATES = {
  resolving: 'Đang tìm nguồn', connecting: 'Đang kết nối Voice', buffering: 'Đang nạp audio',
  playing: 'Đang phát', paused: 'Tạm dừng', idle: 'Rảnh', failed: 'Phát thất bại'
};
const MAX_TRACKS = 50;
const DEFAULT_VOLUME = 65;
const ACK_TIMEOUT = 5000;
const EXTRACTOR_TIMEOUT = 8000;
const SEARCH_TIMEOUT = 28000;
const VOICE_TIMEOUT = 15000;
const BUFFER_TIMEOUT = 22000;
const IDLE_TIMEOUT = 60000;
const CANCELLED = 'Yêu cầu phát đã bị hủy vì phiên nhạc kết thúc.';
const NO_SESSION = 'Chưa có hàng chờ nhạc. Dùng /play để bắt đầu.';
const STALE_BUTTON = 'Bảng điều khiển đã hết hạn. Dùng /nowplaying để mở bảng mới.';

let player = null;
let starting = null;
let releaseObservers;
let generation = 0;
let runtime = null;
let youtubeLoaded = false;
let extractorCount = 0;
let startupError = 'Chưa khởi tạo hệ thống nhạc.';
const sessions = new Map();
const searchErrors = new AsyncLocalStorage();

class MusicError extends Error {
  constructor(message, kind) {
    super(message);
    this.kind = kind;
  }
}

function normalizeHost(host){return host.toLowerCase().replace(/^www\./,'').replace(/\.$/,'');}
function classifyQuery(raw,directHosts=config.musicDirectHosts||[]){
 const value=String(raw||'').trim();
 if(!value||value.length>500||/[\x00-\x1F\x7F]/.test(value))throw new MusicError('Link hoặc từ khóa không hợp lệ (tối đa 500 ký tự).');
 if(!/^https?:\/\//i.test(value)){
  if(/:\/\/|^\w+:|\b(?:localhost|127\.0\.0\.1)\b/i.test(value))throw new MusicError('Chỉ chấp nhận từ khóa hoặc URL HTTPS hợp lệ.');
  return {query:value,provider:'search'};
 }
 let url;try{url=new URL(value);}catch{throw new MusicError('URL không hợp lệ.');}
 if(url.protocol!=='https:'||url.username||url.password||url.port)throw new MusicError('Chỉ sử dụng URL HTTPS, không có cổng hoặc thông tin đăng nhập.');
 const host=normalizeHost(url.hostname);
 if(isIP(host)||host==='localhost'||host.endsWith('.localhost')||host.endsWith('.local'))throw new MusicError('Địa chỉ IP hoặc mạng nội bộ không được hỗ trợ.');
 const known=[...PROVIDERS].sort((a,b)=>b.length-a.length).find(p=>host===p||host.endsWith('.'+p)&&!['youtu.be','open.spotify.com','spotify.link','music.apple.com','on.soundcloud.com'].includes(p));
 if(known)return {query:url.toString(),provider:known};
 const allow=(Array.isArray(directHosts)?directHosts:String(directHosts).split(',')).map(x=>normalizeHost(x.trim())).filter(Boolean);
 if(DIRECT_AUDIO.test(url.pathname)&&allow.includes(host))return {query:url.toString(),provider:'direct'};
 throw new MusicError('Nguồn chưa hỗ trợ. Link âm thanh trực tiếp phải thuộc domain trong MUSIC_DIRECT_HOSTS.');
}

function safeTitle(track) {
  return escapeMarkdown(redact(track?.title || 'Không rõ tên').slice(0, 120));
}

function formatTrack(track) {
  try {
    const {provider, query} = classifyQuery(track?.url);
    if (provider === 'direct' || provider === 'search') return safeTitle(track);
    const url = new URL(query);
    for (const key of [...url.searchParams.keys()]) {
      if (!(YOUTUBE.has(provider) && ['v', 'list'].includes(key)) && !(provider === 'music.apple.com' && key === 'i')) {
        url.searchParams.delete(key);
      }
    }
    url.hash = '';
    return `${safeTitle(track)} • [Xem nguồn](<${url.toString().replace(/[<>]/g, '')}>)`;
  } catch {
    return safeTitle(track);
  }
}

function currentQueue(guildId) {
  return player?.nodes.get(guildId) || null;
}

function queueVoiceId(queue, guild) {
  return queue?.channel?.id || queue?.connection?.joinConfig?.channelId || guild?.members?.me?.voice?.channelId || null;
}

function queueItems(queue) {
  return queue?.tracks?.toArray() || [];
}

function trackCount(session) {
  const waiting = queueItems(session?.queue);
  return waiting.length + Number(Boolean(session?.track));
}

function isActive(session) {
  return sessions.get(session.guildId) === session;
}

function connectionState(session) {
  return session?.queue?.connection?.state?.status || session?.voice?.state?.status || 'disconnected';
}

function playbackState(session) {
  if (!session) return 'idle';
  if (session.request && ['idle', 'failed'].includes(session.state)) return 'resolving';
  if (['playing', 'paused'].includes(session.state) && connectionState(session) !== 'ready') return 'connecting';
  if (session.state === 'playing' && (session.queue?.node.isPaused() ||
      session.queue?.dispatcher?.audioPlayer?.state?.status === 'autopaused')) return 'paused';
  return session.state;
}

function statusText() {
  if (!config.musicEnabled) return 'Chức năng nhạc đã tắt trong .env (MUSIC_ENABLED=false).';
  return player ? 'Music Player sẵn sàng.' : `Chưa sẵn sàng: ${startupError}`;
}

function ffmpegAvailable() {
  return Boolean(runtime?.ffmpeg);
}

function runtimeStatus() {
  if(!config.musicEnabled)return 'disabled';
  if(!player||!runtime?.ffmpeg||!runtime.opus||!extractorCount||(config.youtubeExtractor&&!youtubeLoaded))return 'degraded';
  return 'ok';
}

function musicStatus(session) {
  const version = binary => binary?.version || 'không chạy được / chưa kiểm tra';
  const opus = runtime?.opus;
  return [
    `🎵 ${statusText()}`,
    `Discord Player: ${runtime?.discordPlayer || 'chưa kiểm tra'} • Extractors: ${extractorCount} • YouTube ${runtime?.youtubeExtractor || ''}: ${youtubeLoaded ? 'đã tải' : config.youtubeExtractor ? 'chưa tải' : 'đã tắt'}`,
    `Kiểm tra lúc khởi động — FFmpeg: ${version(runtime?.ffmpeg)} • yt-dlp: ${version(runtime?.ytDlp)}`,
    `Opus: ${opus ? `${opus.engine} ${opus.engineVersion || ''}`.trim() : 'chưa sẵn sàng'} • Voice: ${connectionState(session)}`,
    `Trạng thái: ${STATES[playbackState(session)]} • Hàng chờ: ${trackCount(session)}/${MAX_TRACKS} bài (gồm bài hiện tại)`
  ].join('\n');
}

async function guardVoice(i, queue, {joining = false, voiceId} = {}) {
  const member = i.member?.voice ? i.member : await i.guild.members.fetch(i.user.id);
  const channel = member?.voice?.channel;
  if (!channel) throw new MusicError('Bạn cần vào một phòng Voice trước khi sử dụng lệnh nhạc.');
  const activeId = voiceId || queueVoiceId(queue, i.guild);
  if (activeId && activeId !== channel.id) {
    throw new MusicError('Bot đang ở một phòng Voice khác. Hãy vào cùng phòng để điều khiển.');
  }
  if (joining) {
    const bot = i.guild.members.me || await i.guild.members.fetchMe();
    const permissions = channel.permissionsFor(bot);
    if (!permissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.Speak])) {
      throw new MusicError('Bot thiếu quyền View Channel / Connect / Speak ở phòng Voice.');
    }
    if (bot.voice?.channelId && bot.voice.channelId !== channel.id) throw new MusicError('Bot đang ở một phòng Voice khác.');
  }
  return channel;
}

async function bounded(task, milliseconds, error, signal) {
  signal?.throwIfAborted();
  let timer;
  let abort;
  const interrupt = new Promise((_, reject) => {
    timer = setTimeout(() => reject(error), milliseconds);
    abort = () => reject(signal.reason);
    signal?.addEventListener('abort', abort, {once: true});
  });
  try {
    return await Promise.race([Promise.resolve().then(() => {
      signal?.throwIfAborted();
      return task();
    }), interrupt]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

function controls({sessionId, id}, disabled = false) {
  return [new ActionRowBuilder().addComponents(CONTROL_BUTTONS.map(([action, style, emoji]) =>
    new ButtonBuilder().setCustomId(`music:${sessionId}:${id}:${action}`).setStyle(style).setEmoji(emoji).setDisabled(disabled)
  ))];
}

function disablePanel(panel) {
  if (panel?.edit) void Promise.resolve().then(() => panel.edit({components: controls(panel, true)})).catch(() => {});
}

function clearPanel(session) {
  const panel = session.panel;
  session.panel = null;
  disablePanel(panel);
}

function openPanel(session) {
  clearPanel(session);
  const panel = {id: randomUUID(), sessionId: session.id, edit: null};
  session.panel = panel;
  return panel;
}

function panelSent(session, panel, edit) {
  panel.edit = edit;
  if (!isActive(session) || session.panel !== panel) disablePanel(panel);
}

function publishStart(session, track) {
  const channel = session.trackChannels.get(track) || session.textChannel;
  if (!channel?.send) return;
  const panel = openPanel(session);
  const info = `${formatTrack(track)}\nYêu cầu: ${track.requestedBy ? `<@${track.requestedBy.id}>` : 'Thành viên'}`;
  void Promise.resolve().then(() => {
    if (!isActive(session) || session.panel !== panel) return null;
    return channel.send({
      embeds: [embed('🎶 After Hours • Đang phát', info)],
      components: controls(panel),
      allowedMentions: {parse: []}
    });
  }).then(message => {
    if (message?.edit) panelSent(session, panel, payload => message.edit(payload));
  }).catch(() => {});
}

function closeVoice(connection) {
  if (connection && connection.state.status !== 'destroyed') connection.destroy();
}

function closeSession(session, reason = new MusicError(CANCELLED)) {
  if (!isActive(session)) return;
  sessions.delete(session.guildId);
  clearTimeout(session.bufferTimer);
  clearTimeout(session.idleTimer);
  clearPanel(session);
  session.request?.abort(reason);
  releaseStreams(session);
  try {
    if (session.queue && currentQueue(session.guildId) === session.queue) session.queue.delete();
  } catch {
    log('WARN', 'Music: lỗi giải phóng kết nối Voice', `guild=${session.guildId}`);
  } finally {
    try { closeVoice(session.voice); } catch {}
  }
}

function releaseStreams(session, track) {
  for (const [stream, owner] of session.streams) {
    if (!track || owner === track) {
      session.streams.delete(stream);
      stream.destroy();
    }
  }
}

function armIdle(session) {
  clearTimeout(session.idleTimer);
  session.idleTimer = setTimeout(() => {
    if (!session.request && ['idle', 'failed'].includes(session.state) && !queueItems(session.queue).length) {
      closeSession(session);
    }
  }, IDLE_TIMEOUT);
  session.idleTimer.unref?.();
}

function reportFailure(session, kind, track, notify = true) {
  if (!isActive(session)) return;
  if (track && session.failedTracks.has(track)) return;
  if (track) {
    session.failedTracks.add(track);
    releaseStreams(session, track);
  }
  const now = Date.now();
  if (now - session.lastWarning > 5000) {
    session.lastWarning = now;
    log('WARN', 'Music: phát không thành công', `guild=${session.guildId} phase=${session.state} category=${kind}`);
  }
  if (notify) {
    session.lastFailure = kind;
    if (track && session.state === 'idle') session.state = 'failed';
    if (track && track === session.track && ['playing', 'paused'].includes(session.state)) {
      const attempt = session.attempt;
      queueMicrotask(() => {
        if (isActive(session) && session.attempt === attempt && session.track === track && session.queue.currentTrack === track) {
          session.queue.setRepeatMode(0);
          session.queue.node.skip();
        }
      });
    }
  }
  if (!notify || now - session.lastNotice < 1500) return;
  const channel = (track && session.trackChannels.get(track)) || session.textChannel;
  if (!channel?.send) return;
  session.lastNotice = now;
  void Promise.resolve().then(() => channel.send({
    content: `⚠️ ${track ? `${safeTitle(track)}: ` : ''}${ERRORS[kind]}`,
    allowedMentions: {parse: []}
  })).catch(() => {});
}

function beginBuffering(session, track) {
  session.attempt++;
  session.track = track;
  if (track) session.failedTracks.delete(track);
  session.state = 'buffering';
  session.lastFailure = null;
  clearTimeout(session.bufferTimer);
  session.bufferTimer = setTimeout(() => {
    reportFailure(session, 'network', track);
    closeSession(session, new MusicError(ERRORS.network, 'network'));
  }, BUFFER_TIMEOUT);
  session.bufferTimer.unref?.();
}

function observeStream(session, result, track) {
  const stream = result?.stream || result;
  if (typeof stream?.destroy !== 'function') return result;
  if (!isActive(session)) {
    stream.destroy();
    throw new MusicError(CANCELLED);
  }
  if (stream.errored) throw stream.errored;
  session.streams.set(stream, track);
  stream.once('close', () => session.streams.delete(stream));
  stream.once('error', error => reportFailure(session, errorKind(error), track));
  return result;
}

function registerEvents(instance, client) {
  const fromQueue = queue => {
    const session = sessions.get(queue?.guild?.id);
    return session?.queue === queue ? session : null;
  };
  const onQueue = (event, handle) => instance.events.on(event, (queue, ...args) => {
    const session = fromQueue(queue);
    if (session) handle(session, ...args);
  });
  onQueue('playerStart', (session, track) => {
    clearTimeout(session.bufferTimer);
    session.track = track;
    session.state = 'playing';
    publishStart(session, track);
  });
  onQueue('playerPause', session => {
    if (session.state === 'playing') session.state = 'paused';
  });
  onQueue('playerResume', session => {
    if (session.state === 'paused') session.state = 'playing';
  });
  onQueue('playerFinish', (session, track) => {
    releaseStreams(session, track);
    if (session.track !== track) return;
    clearTimeout(session.bufferTimer);
    clearPanel(session);
    session.track = null;
    session.state = 'buffering';
  });
  onQueue('playerError', (session, error, track) => reportFailure(session, errorKind(error), track || session.track));
  onQueue('error', (session, error) => reportFailure(session, errorKind(error), session.track));
  onQueue('playerSkip', (session, track, reason, description) => {
    if (reason !== 'MANUAL') queueMicrotask(() => reportFailure(session, errorKind(description), track));
  });
  onQueue('emptyQueue', session => {
    clearTimeout(session.bufferTimer);
    clearPanel(session);
    session.track = null;
    session.state = session.lastFailure ? 'failed' : 'idle';
    armIdle(session);
  });

  function disconnected(session) {
    if (session.state !== 'idle') reportFailure(session, 'voice', session.track);
    closeSession(session, new MusicError(ERRORS.voice, 'voice'));
  }
  onQueue('disconnect', disconnected);
  onQueue('connectionDestroyed', disconnected);
  onQueue('queueDelete', disconnected);
  onQueue('emptyChannel', session => {
    if (currentQueue(session.guildId) === session.queue) closeSession(session);
  });

  const voiceUpdate = (before, after) => {
    const session = sessions.get(after.guild.id);
    if (session && after.id === client.user?.id && before.channelId === session.voiceId && after.channelId !== session.voiceId) {
      disconnected(session);
    }
  };
  const channelDelete = channel => {
    const session = sessions.get(channel.guildId);
    if (session?.voiceId === channel.id) disconnected(session);
  };
  const shardDisconnect = (_event, shardId) => {
    for (const session of sessions.values()) {
      const guild = client.guilds?.cache?.get(session.guildId);
      if (shardId == null || guild?.shardId === shardId) disconnected(session);
    }
  };
  client.on(Events.VoiceStateUpdate, voiceUpdate);
  client.on(Events.ChannelDelete, channelDelete);
  client.on(Events.ShardDisconnect, shardDisconnect);
  return () => {
    client.off(Events.VoiceStateUpdate, voiceUpdate);
    client.off(Events.ChannelDelete, channelDelete);
    client.off(Events.ShardDisconnect, shardDisconnect);
  };
}

function bindQueue(session, guild, volume) {
  const queue = player.nodes.create(guild, {
    volume, maxSize: MAX_TRACKS, maxHistorySize: MAX_TRACKS,
    leaveOnEnd: false, leaveOnStop: false, leaveOnEmpty: false, leaveOnEmptyCooldown: 120000,
    bufferingTimeout: BUFFER_TIMEOUT, connectionTimeout: VOICE_TIMEOUT, selfDeaf: true,
    onStreamExtracted: async (result, track) => observeStream(session, result, track)
  });
  session.queue = queue;
  // Discord Player v7 also calls node.play internally when it advances the queue.
  const startTrack = queue.node.play.bind(queue.node);
  queue.node.play = async (track, options) => {
    if (!isActive(session)) return;
    const candidate = track || queueItems(queue)[0];
    beginBuffering(session, candidate);
    try {
      await startTrack(track, options);
    } catch (error) {
      if (!isActive(session)) return;
      const kind = errorKind(error);
      reportFailure(session, kind, candidate);
      closeSession(session, new MusicError(ERRORS[kind], kind));
    }
  };
  return queue;
}

async function connect(session, channel, signal) {
  const queue = session.queue;
  const instance = player;
  await bounded(async () => {
    const connecting = queue.connect(channel, {group: session.id, timeout: VOICE_TIMEOUT});
    session.voice = instance.voiceUtils.getConnection(session.guildId, session.id);
    await connecting;
    if (!isActive(session)) {
      closeVoice(queue.connection);
      queue.dispatcher?.removeAllListeners();
      return;
    }
    session.voice = queue.connection;
    if (!session.voice) throw new MusicError(ERRORS.voice, 'voice');
    if (session.voice.state.status !== 'ready') {
      const fromPlayer = createRequire(require.resolve('discord-player'));
      const {entersState, VoiceConnectionStatus} = fromPlayer('discord-voip');
      await entersState(session.voice, VoiceConnectionStatus.Ready, signal);
    }
  }, VOICE_TIMEOUT, new MusicError(ERRORS.voice, 'voice'), signal);
}

async function disposePlayer(instance) {
  if (!instance) return;
  clearInterval(instance.queryCache?.timer);
  try {
    await instance.destroy();
  } catch {
    log('WARN', 'Music: không giải phóng được Discord Player');
  }
}

async function startPlayer(client, startedAt, probe) {
  let instance;
  try {
    runtime = probe();
    if (!runtime.ffmpeg || !runtime.opus) {
      startupError = 'Cần FFmpeg chạy được và bộ mã hóa Opus. Chạy npm run music:doctor.';
      return false;
    }
    const {Player} = require('discord-player');
    const {DefaultExtractors} = require('@discord-player/extractor');
    const fromPlayer = createRequire(require.resolve('discord-player'));
    const {FFmpeg} = fromPlayer('@discord-player/ffmpeg');
    // v7 resolves its own executable; FFMPEG_PATH alone is not a resolver entry.
    if (!FFmpeg.sources.some(source => source.name === runtime.ffmpeg.command)) {
      FFmpeg.sources.unshift({name: runtime.ffmpeg.command, module: false});
    } else {
      const index = FFmpeg.sources.findIndex(source => source.name === runtime.ffmpeg.command);
      FFmpeg.sources.unshift(FFmpeg.sources.splice(index, 1)[0]);
    }
    FFmpeg.resolve(true);
    instance = new Player(client, {overrideFallbackContext: false});
    instance.events.on('error', () => {});
    instance.events.on('playerError', () => {});
    instance.on('error', () => log('WARN', 'Music: Discord Player gặp lỗi'));
    instance.extractors.on('error', () => {});
    async function register(Extractor, options) {
      try {
        const loaded = await bounded(() => instance.extractors.register(Extractor, options),
          EXTRACTOR_TIMEOUT, new MusicError(ERRORS.extractor, 'extractor'));
        if (loaded) return true;
      } catch {
        const pending = instance.extractors.store.get(Extractor.identifier);
        instance.extractors.store.delete(Extractor.identifier);
        void Promise.resolve().then(() => pending?.deactivate()).catch(() => {});
      }
      log('WARN', 'Music: extractor không khởi tạo được', Extractor.identifier);
      return false;
    }
    await Promise.all(DefaultExtractors.map(Extractor => register(Extractor)));

    if (config.youtubeExtractor && runtime.ytDlp && runtime.youtubeExtractor) {
      try {
        const {YouTubeDlpExtractor, setYtDlpPath, setFFmpegPath} = require('discord-player-youtubedlp');
        const executable = runtime.ytDlp.command;
        setYtDlpPath(executable);
        setFFmpegPath(runtime.ffmpeg.command);
        class YouTubeExtractor extends YouTubeDlpExtractor {
          async stream(track) {
            const {query, provider} = classifyQuery(track.url || track.raw?.sourceUrl);
            if (!YOUTUBE.has(provider)) throw new MusicError(ERRORS.source, 'source');
            return openYouTubeAudio(executable, query);
          }
        }
        youtubeLoaded = await register(YouTubeExtractor, {
          agent: {autoCookiesFromBrowser: false}, playlistSearchLimit: MAX_TRACKS + 1,
          playlistTimeoutMs: 19000, ytdlpTimeoutMs: 17000
        });
      } catch {
        youtubeLoaded = false;
        log('WARN', 'Music: không tải được extractor YouTube');
      }
    }

    extractorCount = instance.extractors.store.size;
    if (!extractorCount) {
      startupError = 'Không tải được extractor nhạc. Chạy npm run music:doctor.';
      await disposePlayer(instance);
      return false;
    }
    // v7 search converts extractor rejections into empty results.
    for (const extractor of instance.extractors.store.values()) {
      const handle = extractor.handle.bind(extractor);
      extractor.handle = async (...args) => {
        try {
          return await handle(...args);
        } catch (error) {
          const search = searchErrors.getStore();
          if (search) search.kind ??= errorKind(error, 'extractor');
          throw error;
        }
      };
    }
    if (startedAt !== generation) {
      await disposePlayer(instance);
      return false;
    }
    releaseObservers = registerEvents(instance, client);
    player = instance;
    startupError = '';
    log('INFO', `Music: đã tải ${extractorCount} extractor; YouTube ${youtubeLoaded ? 'sẵn sàng' : 'tắt hoặc thiếu yt-dlp'}`);
    return true;
  } catch {
    startupError = 'Không khởi tạo được Music Player. Chạy npm run music:doctor.';
    log('WARN', 'Music: khởi tạo Discord Player thất bại');
    await disposePlayer(instance);
    return false;
  }
}

async function initialize(client, {probe = inspectAudio} = {}) {
  if (!config.musicEnabled) return false;
  if (player) return true;
  starting ??= startPlayer(client, generation, probe);
  const attempt = starting;
  try {
    return await attempt;
  } finally {
    if (starting === attempt) starting = null;
  }
}

function newSession(i, channel) {
  const session = {
    id: randomUUID(), guildId: i.guildId, voiceId: channel.id, textChannel: i.channel,
    state: 'resolving', queue: null, voice: null, track: null, panel: null, request: null,
    streams: new Map(), trackChannels: new WeakMap(), failedTracks: new WeakSet(),
    lastWarning: -Infinity, lastNotice: -Infinity, lastFailure: null, attempt: 0
  };
  sessions.set(i.guildId, session);
  return session;
}

function safeError(error, fallback) {
  return error instanceof MusicError ? error.message : ERRORS[errorKind(error, fallback)];
}

async function playCommand(i, db) {
  let session;
  let request;
  let deferred = false;
  let response;
  try {
    const {query, provider} = classifyQuery(i.options.getString('query', true));
    if (YOUTUBE.has(provider) && !youtubeLoaded) {
      throw new MusicError('YouTube chưa sẵn sàng. Kiểm tra extractor và yt-dlp bằng /musicstatus.');
    }
    const initial = sessions.get(i.guildId);
    const channel = await bounded(() => guardVoice(i, initial?.queue, {joining: true, voiceId: initial?.voiceId}),
      ACK_TIMEOUT, new MusicError(ERRORS.voice, 'voice'));
    const existing = sessions.get(i.guildId);
    if (existing && existing.voiceId !== channel.id) throw new MusicError('Bot đang ở phòng Voice khác.');
    if (existing?.request) throw new MusicError('Đang xử lý yêu cầu phát trước. Hãy thử lại sau.');
    if (trackCount(existing) >= MAX_TRACKS) throw new MusicError(`Hàng chờ đã đạt giới hạn ${MAX_TRACKS} bài.`);

    session = existing || newSession(i, channel);
    request = new AbortController();
    session.request = request;
    clearTimeout(session.idleTimer);
    const {signal} = request;
    try {
      await bounded(() => i.deferReply(), ACK_TIMEOUT, new MusicError('Discord chưa phản hồi yêu cầu. Hãy thử lại.'), signal);
    } catch {
      signal.throwIfAborted();
      throw new MusicError('Không xác nhận được lệnh với Discord. Hãy thử lại.');
    }
    deferred = true;

    const lookup = {};
    const result = await bounded(() => searchErrors.run(lookup, () => player.search(query, {requestedBy: i.user})),
      SEARCH_TIMEOUT, new MusicError(ERRORS.network, 'network'), signal);
    const tracks = result.playlist ? result.playlist.tracks : result.tracks.slice(0, 1);
    if (!tracks.length) {
      const kind = lookup.kind || 'source';
      throw new MusicError(ERRORS[kind], kind);
    }

    await bounded(() => guardVoice(i, session.queue, {joining: true, voiceId: session.voiceId}),
      ACK_TIMEOUT, new MusicError(ERRORS.voice, 'voice'), signal);
    signal.throwIfAborted();

    const available = MAX_TRACKS - trackCount(session);
    if (tracks.length > available) {
      throw new MusicError(`Chỉ còn ${available} chỗ trong giới hạn ${MAX_TRACKS} bài. Hãy chọn bài hoặc playlist ngắn hơn.`);
    }

    let queue = session.queue;
    if (!queue) {
      const volume = Number(setting(db, i.guildId, 'music_volume', DEFAULT_VOLUME));
      queue = bindQueue(session, i.guild, Number.isInteger(volume) && volume >= 1 && volume <= 150 ? volume : DEFAULT_VOLUME);
      session.state = 'connecting';
      await connect(session, channel, signal);
    }
    signal.throwIfAborted();
    if (trackCount(session) + tracks.length > MAX_TRACKS) throw new MusicError('Hàng chờ vừa thay đổi. Hãy thử lại.');

    for (const track of tracks) session.trackChannels.set(track, i.channel);
    queue.addTrack(tracks);
    session.textChannel = i.channel;
    const wasIdle = ['connecting', 'idle', 'failed', 'resolving'].includes(session.state);
    if (wasIdle) {
      try {
        await bounded(() => queue.node.play(), BUFFER_TIMEOUT, new MusicError(ERRORS.network, 'network'), signal);
      } catch (error) {
        if (isActive(session)) {
          reportFailure(session, errorKind(error), session.track, false);
          closeSession(session, error);
        }
        throw error;
      }
      signal.throwIfAborted();
      if (session.state === 'failed' && session.lastFailure) throw new MusicError(ERRORS[session.lastFailure], session.lastFailure);
    }
    audit(db, i.guildId, i.user.id, 'music.play', `${provider}: ${tracks.length}`);
    response = {
      embeds: [embed('🎵 Đã nhận yêu cầu phát', `${formatTrack(tracks[0])}\n**Đã nhận:** ${tracks.length} bài • **Phiên:** ${trackCount(session)}/${MAX_TRACKS} bài`)],
      allowedMentions: {parse: []}
    };
  } catch (error) {
    const kind = error instanceof MusicError ? error.kind : errorKind(error, session?.state === 'connecting' ? 'voice' : 'extractor');
    if (session && request && isActive(session)) {
      if (kind) reportFailure(session, kind, null, false);
      if (!session.queue || session.state === 'connecting') closeSession(session, error);
    }
    response = {content: `⚠️ ${safeError(error, kind || 'extractor')}`, allowedMentions: {parse: []}};
  } finally {
    if (request) {
      request.abort(new MusicError(CANCELLED));
      if (session.request === request) session.request = null;
      if (isActive(session) && ['idle', 'failed'].includes(session.state)) armIdle(session);
    }
  }
  if (deferred || i.deferred) return i.editReply(response);
  return i.reply({...response, flags: MessageFlags.Ephemeral});
}

function queuePreview(queue, session) {
  const pending = queueItems(queue);
  const current = session ? session.track : queue?.currentTrack;
  const status = session ? STATES[playbackState(session)] : STATES.idle;
  const lines = [
    `**${status}:** ${current ? formatTrack(current) : 'Chưa có bài'}`, '',
    ...pending.slice(0, 10).map((track, index) => `${index + 1}. ${safeTitle(track)}`)
  ];
  if (pending.length > 10) lines.push(`… và ${pending.length - 10} bài khác`);
  lines.push(`\n**Đang chờ:** ${pending.length} bài • **Lặp:** ${['Tắt', 'Một bài', 'Cả hàng chờ'][queue?.repeatMode] || 'Tắt'}`);
  return embed('🎼 After Hours • Hàng chờ', lines.join('\n'));
}

function applyControl(cmd, q, options, db, guildId) {
  switch (cmd) {
    case 'pause':
    case 'resume':
    case 'toggle': {
      const paused = q.node.isPaused();
      if (cmd === 'pause' && paused) throw new MusicError('Nhạc đang tạm dừng.');
      if (cmd === 'resume' && !paused) throw new MusicError('Nhạc không ở trạng thái tạm dừng.');
      const next = cmd === 'pause' || (cmd === 'toggle' && !paused);
      if (q.node.setPaused(next) === false) throw new MusicError('Trạng thái nhạc vừa thay đổi. Hãy thử lại.');
      return next ? 'Đã tạm dừng nhạc.' : 'Đã tiếp tục phát.';
    }
    case 'skip': {
      if (!q.currentTrack) throw new MusicError('Không có bài để bỏ qua.');
      const singleTrackLoop = q.repeatMode === 1;
      if (singleTrackLoop) q.setRepeatMode(0);
      try {
        if (q.node.skip() === false) throw new MusicError('Bài nhạc đã thay đổi. Hãy thử lại.');
      } finally {
        if (singleTrackLoop) q.setRepeatMode(1);
      }
      return 'Đã bỏ qua bài.';
    }
    case 'stop':
      q.delete();
      return 'Đã dừng và xóa hàng chờ nhạc.';
    case 'leave':
      q.delete();
      return 'Bot đã rời phòng Voice.';
    case 'shuffle':
      if (queueItems(q).length < 2) throw new MusicError('Cần ít nhất 2 bài đang chờ để trộn.');
      q.tracks.shuffle();
      return 'Đã trộn hàng chờ.';
    case 'loop': {
      const raw = options?.getString?.('mode') || 'next';
      const mode = raw === 'next' ? (q.repeatMode + 1) % 3 : {off: 0, track: 1, queue: 2}[raw];
      if (!Number.isInteger(mode)) throw new MusicError('Kiểu lặp không hợp lệ.');
      q.setRepeatMode(mode);
      return `Chế độ lặp: ${['Tắt', 'Một bài', 'Cả hàng chờ'][mode]}.`;
    }
    case 'volume': {
      const value = options.getInteger('percent', true);
      if (!Number.isInteger(value) || value < 1 || value > 150) throw new MusicError('Âm lượng từ 1 đến 150%.');
      q.node.setVolume(value);
      setSetting(db, guildId, 'music_volume', value);
      return `Đã đặt âm lượng ${value}%.`;
    }
    default:
      throw new MusicError('Lệnh nhạc không hỗ trợ.');
  }
}

async function runControl(i, db, session, cmd, panelId) {
  if (!session) throw new MusicError(panelId ? STALE_BUTTON : NO_SESSION);
  await bounded(() => guardVoice(i, session.queue, {voiceId: session.voiceId}),
    ACK_TIMEOUT, new MusicError(ERRORS.voice, 'voice'));
  if (!isActive(session) || (panelId && session.panel?.id !== panelId)) {
    throw new MusicError(panelId ? STALE_BUTTON : NO_SESSION);
  }
  let outcome;
  if (cmd === 'leave' || cmd === 'stop') {
    closeSession(session);
    outcome = cmd === 'leave' ? 'Đã kết thúc phiên nhạc và rời Voice nếu đã kết nối.' : 'Đã dừng và xóa hàng chờ nhạc.';
  } else {
    if (!session.queue) throw new MusicError('Bot đang chuẩn bị hàng chờ. Hãy thử lại.');
    if (['pause', 'resume', 'toggle', 'skip'].includes(cmd) && !['playing', 'paused'].includes(playbackState(session))) {
      throw new MusicError('Audio chưa bắt đầu phát. Hãy thử lại khi bài nhạc bắt đầu.');
    }
    outcome = applyControl(cmd, session.queue, i.options, db, i.guildId);
  }
  audit(db, i.guildId, i.user.id, `music.${panelId ? 'button.' : ''}${cmd}`, outcome);
  return outcome;
}

async function handleCommand(i, db) {
  const cmd = i.commandName;
  const session = sessions.get(i.guildId);
  if (cmd === 'musicstatus') return i.reply(ephemeral(musicStatus(session)));
  if (!player) return i.reply(ephemeral(`⚠️ ${statusText()}`));
  if (cmd === 'play') return playCommand(i, db);
  if (cmd === 'queue') {
    if (!session) return i.reply(ephemeral(NO_SESSION));
    return i.reply({embeds: [queuePreview(session.queue, session)], flags: MessageFlags.Ephemeral, allowedMentions: {parse: []}});
  }
  if (cmd === 'nowplaying') {
    if (!session) return i.reply(ephemeral(NO_SESSION));
    const state = playbackState(session);
    const memberVoice = i.member?.voice || i.guild.members.cache?.get(i.user.id)?.voice;
    const inRoom = (memberVoice?.channelId || memberVoice?.channel?.id) === session.voiceId;
    const panel = inRoom && ['playing', 'paused'].includes(state) && session.track ? openPanel(session) : null;
    await i.reply({
      embeds: [embed(`🎶 After Hours • ${STATES[state]}`, session.track ? formatTrack(session.track) : 'Chưa có bài đang phát.')],
      components: panel ? controls(panel) : [], flags: MessageFlags.Ephemeral, allowedMentions: {parse: []}
    });
    if (panel) panelSent(session, panel, payload => i.editReply(payload));
    return;
  }
  let reply;
  try {
    reply = `✅ ${await runControl(i, db, session, cmd)}`;
  } catch (error) {
    reply = `⚠️ ${safeError(error, 'voice')}`;
  }
  return i.reply(ephemeral(reply));
}

async function handleButton(i, db) {
  if (!i.customId.startsWith('music:')) return false;
  let reply;
  try {
    const [, sessionId, id, operation, extra] = i.customId.split(':');
    const session = sessions.get(i.guildId);
    if (extra !== undefined || !id || session?.id !== sessionId || session?.panel?.id !== id ||
        !CONTROL_BUTTONS.some(([name]) => name === operation)) throw new MusicError(STALE_BUTTON);
    reply = `✅ ${await runControl(i, db, session, operation === 'pause' ? 'toggle' : operation, id)}`;
  } catch (error) {
    reply = `⚠️ ${safeError(error, 'voice')}`;
  }
  await i.reply(ephemeral(reply));
  return true;
}

async function shutdown() {
  generation++;
  for (const session of sessions.values()) closeSession(session);
  releaseObservers?.();
  releaseObservers = null;
  const instance = player;
  player = null;
  youtubeLoaded = false;
  extractorCount = 0;
  await disposePlayer(instance);
  await starting;
}

module.exports = {
  MUSIC_COMMANDS, classifyQuery, guardVoice, queueVoiceId, queuePreview, applyControl,
  initialize, handleCommand, handleButton, shutdown, statusText, ffmpegAvailable, runtimeStatus
};
