const fs = require('node:fs');
const path = require('node:path');

const FILE_LIMIT = 2 * 1024 * 1024;
const ROTATIONS = 3;
const logPath = () => path.resolve(process.env.LOG_DIR || 'logs', 'after-hours.log');

function redact(value) {
  let message = String(value);
  const secrets = [process.env.DISCORD_TOKEN, process.env.DISCORD_CLIENT_SECRET, process.env.AI_API_KEY]
    .map(value => value?.trim()).filter(Boolean);
  const token = process.env.DISCORD_TOKEN?.trim().replace(/^(?:Bot|Bearer)\s+/i, '');
  if (token) secrets.push(token);
  const variants = new Set(secrets.flatMap(secret => [
    secret,
    encodeURIComponent(secret.toWellFormed()),
    new URLSearchParams({secret}).toString().slice('secret='.length),
    JSON.stringify(secret).slice(1, -1)
  ]));
  for (const secret of [...variants].sort((a, b) => b.length - a.length)) {
    message = message.split(secret).join('[REDACTED]');
  }
  return message
    .replace(/\b(Bot|Bearer)\s+[\w.+/=-]{12,}/gi, '$1 [REDACTED]')
    .replace(/\b(?:access_token|refresh_token|client_secret|discord_token|discord_client_secret|ai_api_key|ah_session|ah_oauth)\b["']?\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s&,;]+)/gi, '[REDACTED]')
    .replace(/\b[\w-]{20,30}\.[\w-]{5,8}\.[\w-]{20,}\b/g, '[REDACTED]');
}

function sanitize(value) {
  return redact(value instanceof Error ? (value.stack || value.message) : value)
    .replace(/\r\n|\r|\n/g,'\\n').replace(/[\x00-\x1f\x7f]/g,' ').slice(0, 4000);
}

function log(level, event, details = '') {
  if (!['INFO','WARN','ERROR','FATAL'].includes(level)) level = 'ERROR';
  const line = `${new Date().toISOString()} ${level.padEnd(5)} ${sanitize(event)} ${sanitize(details)}\n`;
  try {
    appendLog(logPath(), line);
  } catch {}
  if (level === 'ERROR' || level === 'FATAL') console.error(line.trim());
  else if (level === 'WARN') console.warn(line.trim());
  else console.log(line.trim());
}

function appendLog(file, line, limit = FILE_LIMIT) {
  fs.mkdirSync(path.dirname(file), {recursive: true, mode: 0o700});
  if ((fs.statSync(file,{throwIfNoEntry:false})?.size || 0) + Buffer.byteLength(line) > limit) {
    fs.rmSync(`${file}.${ROTATIONS}`, {force:true});
    for (let index = ROTATIONS - 1; index >= 0; index--) {
      const source = index ? `${file}.${index}` : file;
      try { fs.renameSync(source, `${file}.${index+1}`); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }
  fs.appendFileSync(file, line, {mode:0o600});
}

function recentLogs(level = 'ALL', file = logPath()) {
  let fd;
  try {
    fd = fs.openSync(file,'r');
    const size = fs.fstatSync(fd).size;
    const tail = Buffer.alloc(Math.min(size, 256 * 1024));
    const length = fs.readSync(fd, tail, 0, tail.length, size - tail.length);
    const lines = tail.toString('utf8',0,length).split('\n');
    if (tail.length !== size) lines.shift();
    return lines.reverse().filter(line => line && (level === 'ALL' || line.slice(25,30).trim() === level)).slice(0,150).map(redact);
  } catch { return []; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}

module.exports = {log, sanitize, redact, appendLog, recentLogs};
