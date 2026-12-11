const {spawnSync, spawn} = require('node:child_process');
const {readFileSync} = require('node:fs');
const {createRequire} = require('node:module');
const path = require('node:path');
const {PassThrough} = require('node:stream');

function audioEnvironment() {
  const env = {...process.env};
  for(const name of ['DISCORD_TOKEN','DISCORD_CLIENT_SECRET','AI_API_KEY','DOTENV_CONFIG_PATH'])delete env[name];
  return env;
}

function packageVersion(resolve, name) {
  try {
    let directory = path.dirname(resolve(name));
    while (directory !== path.dirname(directory)) {
      try {
        const manifest = JSON.parse(readFileSync(path.join(directory, 'package.json'), 'utf8'));
        if (manifest.name === name) return manifest.version;
      } catch {}
      directory = path.dirname(directory);
    }
  } catch {}
  return null;
}

function probeExecutable(commands, args, pattern, run = spawnSync) {
  for (const command of commands.filter(Boolean)) {
    try {
      const result = run(command, args, {encoding: 'utf8', timeout: 3500, windowsHide: true,env:audioEnvironment()});
      const version = result.stdout?.match(pattern)?.[1];
      if (result.status === 0 && version) return {command, version};
    } catch {}
  }
  return null;
}

function probeFFmpegAudio(binary, run = spawnSync) {
  if(!binary)return false;
  try{
    const result=run(binary,['-nostdin','-v','error','-f','lavfi','-i','anullsrc=r=48000:cl=stereo','-t','0.02','-f','s16le','pipe:1'],
      {timeout:5000,windowsHide:true,env:audioEnvironment()});
    return result.status===0&&result.stdout?.length===3840;
  }catch{return false;}
}

function inspectAudio(env = process.env) {
  let bundledFFmpeg, bundledYtDlp, resolvePlayerDep, opus = null;
  const youtubeExtractor = packageVersion(require.resolve, 'discord-player-youtubedlp');
  try { bundledFFmpeg = require('ffmpeg-static'); } catch {}
  if (youtubeExtractor) {
    try {
      const fromExtractor = createRequire(require.resolve('discord-player-youtubedlp'));
      const {BIN_DIR} = fromExtractor('ytdlp-nodejs');
      bundledYtDlp = path.join(BIN_DIR, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
    } catch {}
  }
  try {
    const fromPlayer = createRequire(require.resolve('discord-player'));
    resolvePlayerDep = fromPlayer.resolve;
    const fromVoice = createRequire(fromPlayer.resolve('discord-voip'));
    const {OpusEncoder, version} = fromVoice('@discord-player/opus');
    const encoder = new OpusEncoder({channels: 2, rate: 48000, frameSize: 960});
    try {
      if (encoder.encoder.encode(Buffer.alloc(3840)).length) {
        opus = {version, engine: OpusEncoder.type, engineVersion: packageVersion(fromVoice.resolve, OpusEncoder.type)};
      }
    } finally {
      encoder.destroy();
    }
  } catch {}
  const ffmpeg = probeExecutable(env.FFMPEG_PATH ? [env.FFMPEG_PATH] : ['ffmpeg', bundledFFmpeg], ['-version'], /^ffmpeg version (\S+)/im);
  const ytDlp = probeExecutable(env.YTDLP_PATH ? [env.YTDLP_PATH] : ['yt-dlp', bundledYtDlp], ['--ignore-config', '--version'], /^([\d.]+[\w.-]*)\s*$/m);
  return {
    ffmpeg, ytDlp, opus, youtubeExtractor,
    discordPlayer: packageVersion(require.resolve, 'discord-player'),
    defaultExtractor: packageVersion(require.resolve, '@discord-player/extractor'),
    voice: resolvePlayerDep ? packageVersion(resolvePlayerDep, 'discord-voip') : null,
    discordJsVoice: packageVersion(require.resolve, '@discordjs/voice')
  };
}

const ERRORS = {
  extractor: 'Bộ đọc nguồn nhạc gặp lỗi. Hãy thử nguồn khác hoặc xem /musicstatus.',
  source: 'Nguồn không trả về audio phát được. Hãy thử bài hoặc nguồn khác.',
  network: 'Kết nối đến nguồn nhạc bị lỗi hoặc quá thời gian. Hãy thử lại.',
  voice: 'Bot mất kết nối Voice hoặc không kết nối được. Hãy kiểm tra quyền Connect / Speak rồi thử lại.',
  ffmpeg: 'FFmpeg không chạy được hoặc không giải mã được audio. Hãy xem /musicstatus.',
  restricted: 'Nguồn yêu cầu đăng nhập hoặc bị giới hạn. Hãy chọn nội dung công khai khác.'
};

function errorKind(error, fallback = 'source') {
  if (typeof error?.kind === 'string' && Object.hasOwn(ERRORS, error.kind)) return error.kind;
  const detail = `${error?.code || ''} ${error?.message || error || ''}`;
  if (/dpapi|age.?restrict|private video|sign.?in|captcha|not a bot|copyright|not available in your country|region.lock|login required|\b(?:401|403|451)\b/i.test(detail)) return 'restricted';
  if (/enotfound|eai_again|econn|etimedout|fetch failed|timeout|timed out|network|\b(?:429|5[0-9]{2})\b/i.test(detail)) return 'network';
  if (/ffmpeg|decoder|invalid data found|libopus/i.test(detail)) return 'ffmpeg';
  if (/voice connection|not connected|voice.*disconnect/i.test(detail)) return 'voice';
  if (/extractor|yt-dlp|ytdlp/i.test(detail)) return 'extractor';
  return fallback;
}

function openYouTubeAudio(binary, url, run = spawn) {
  // The extractor's v1.2.4 streaming subprocess does not ignore local yt-dlp configs.
  const args = [
    '--ignore-config', '--no-playlist', '--no-progress', '--no-cache-dir',
    '--socket-timeout', '12', '--retries', '2', '--fragment-retries', '2',
    '--js-runtimes', 'node', '-f', 'bestaudio[acodec!=none]/bestaudio/best', '-o', '-', '--', url
  ];
  const child = run(binary, args, {env:audioEnvironment(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true});
  const audio = new PassThrough();
  let stderr = '';
  let receivedAudio = false;
  let forceStop;
  let closed = false;
  // The player's stream hook may attach after an immediate child failure.
  audio.on('error', () => {});
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4096); });
  child.stdout.once('data', () => { receivedAudio = true; });
  child.stdout.pipe(audio, {end: false});
  child.stdout.on('error', error => audio.destroy(error));
  child.once('error', error => audio.destroy(Object.assign(Error(ERRORS.extractor), {kind: errorKind(error, 'extractor')})));
  child.once('close', code => {
    closed=true;clearTimeout(forceStop);
    if (audio.destroyed) return;
    if (code === 0 && receivedAudio) audio.end();
    else audio.destroy(Object.assign(Error('yt-dlp exited without completing audio'), {kind: errorKind(stderr)}));
  });
  audio.once('close', () => {
    if(closed||child.exitCode!==null||child.signalCode!==null)return;
    child.kill();
    if(!closed){
      forceStop=setTimeout(()=>{if(!closed&&child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');},1500);
      forceStop.unref();
    }
  });
  return audio;
}

module.exports = {inspectAudio, probeExecutable, probeFFmpegAudio, openYouTubeAudio, ERRORS, errorKind};
