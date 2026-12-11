// Kiểm tra phiên bản và binary cục bộ. Không đăng nhập Discord hoặc mở nguồn nhạc.
const {inspectAudio,probeFFmpegAudio} = require('../src/features/music-runtime');
const {config} = require('dotenv');
config({quiet: true,path:process.env.DOTENV_CONFIG_PATH||'.env'});

const audio = inspectAudio();
const pcm=probeFFmpegAudio(audio.ffmpeg?.command);
console.log('After Hours Music • Kiểm tra môi trường');
console.log('Node.js:', process.version, process.platform, process.arch);
console.log('Discord Player:', audio.discordPlayer || 'thiếu');
console.log('Default Extractors:', audio.defaultExtractor || 'thiếu');
console.log('YouTubeDlpExtractor:', audio.youtubeExtractor || 'thiếu');
console.log('Voice (discord-voip / @discordjs/voice):', audio.voice || 'thiếu', '/', audio.discordJsVoice || 'thiếu');
const ffmpegSource = process.env.FFMPEG_PATH ? 'FFMPEG_PATH' : audio.ffmpeg?.command === 'ffmpeg' ? 'PATH' : 'ffmpeg-static';
const ytDlpSource = process.env.YTDLP_PATH ? 'YTDLP_PATH' : audio.ytDlp?.command === 'yt-dlp' ? 'PATH' : 'ytdlp-nodejs';
console.log('FFmpeg:', audio.ffmpeg ? `${audio.ffmpeg.version} (${ffmpegSource})` : 'không chạy được. Kiểm tra FFMPEG_PATH, PATH hoặc ffmpeg-static.');
console.log('FFmpeg PCM 48 kHz stereo:',pcm?'đạt':'không tạo được mẫu audio');
console.log('yt-dlp:', audio.ytDlp ? `${audio.ytDlp.version} (${ytDlpSource})` : 'không chạy được. Kiểm tra YTDLP_PATH hoặc PATH.');
console.log('Opus:', audio.opus ? `${audio.opus.version} • ${audio.opus.engine} ${audio.opus.engineVersion || ''} • encode mẫu đạt` : 'không mã hóa được mẫu PCM.');
const youtubeEnabled = process.env.ENABLE_YOUTUBE_EXTRACTOR?.trim().toLowerCase() !== 'false';
if (!audio.discordPlayer || !audio.defaultExtractor || !audio.voice || !audio.discordJsVoice || !pcm || !audio.opus ||
    (youtubeEnabled && (!audio.youtubeExtractor || !audio.ytDlp))) process.exitCode = 1;
console.log('Kiểm tra này chạy cục bộ. Để xác minh nguồn và Voice, cần phòng Discord được cấp phép.');
