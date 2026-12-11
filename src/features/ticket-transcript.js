const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {PermissionFlagsBits: P} = require('discord.js');
const {transcriptDir, hasMessageContent, TICKET_CONTENT_REQUIRED} = require('../config');
const {escapeHtml} = require('../utils');
const {redact} = require('../logger');

const LIMIT = 500;

class TranscriptError extends Error {
  constructor(message, status = 'failed') {
    super(message);
    this.status = status;
  }
}

function requireHistory(channel, bot) {
  if (!channel.permissionsFor(bot)?.has([P.ViewChannel, P.ReadMessageHistory])) {
    throw new TranscriptError('Bot cần quyền View Channel và Read Message History để lưu transcript.');
  }
}

function filename(id) {
  if (!Number.isSafeInteger(id) || id < 1) throw new TranscriptError('ID transcript không hợp lệ.');
  return `ticket-${id}.html`;
}

async function collect(channel, bot) {
  const messages = new Map();
  let before;
  try {
    while (messages.size < LIMIT) {
      requireHistory(channel, bot);
      const limit = Math.min(100, LIMIT - messages.size);
      const page = [...(await channel.messages.fetch({limit, before, cache: false})).values()];
      if (page.length > limit) throw Error('Discord returned an oversized message page');
      for (const message of page) {
        if (!/^\d+$/.test(message.id) || (before && BigInt(message.id) >= BigInt(before)) || messages.has(message.id)) {
          throw Error('Discord returned inconsistent pagination');
        }
        messages.set(message.id, message);
      }
      if (page.length < limit) break;
      before = page.reduce((oldest, message) => BigInt(message.id) < BigInt(oldest) ? message.id : oldest, page[0].id);
    }
    requireHistory(channel, bot);
  } catch (error) {
    if (messages.size) throw new TranscriptError('Transcript bị thiếu do không đọc được toàn bộ các trang. Hãy thử đóng lại.', 'missing');
    if (error instanceof TranscriptError) throw error;
    throw new TranscriptError('Không đọc được tin nhắn từ Discord. Hãy thử đóng lại.');
  }
  return [...messages.values()].sort((a, b) => a.createdTimestamp - b.createdTimestamp ||
    (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
}

function render(id, messages, status) {
  const safe = value => escapeHtml(redact(value ?? ''));
  const summary = status === 'limited' ? `Đạt giới hạn ${LIMIT} tin nhắn gần nhất.` : `Đã lưu đủ ${messages.length} tin nhắn trong phạm vi đọc được.`;
  const entries = messages.map(message => {
    const author = safe(message.author?.username || 'Unknown');
    const at = safe(new Date(message.createdTimestamp).toISOString());
    const attachments = [...message.attachments.values()].map(item => `<li>${safe(item.name)}</li>`);
    return `<article><b>${author}</b> <time>${at}</time><pre>${safe(message.content)}</pre>${attachments.length ? `<ul>${attachments.join('')}</ul>` : ''}</article>`;
  });
  return `<!doctype html><html lang="vi"><meta charset="utf-8"><title>Ticket #${id}</title><h1>Ticket #${id}</h1><p>${summary}</p>${entries.join('')}</html>`;
}

function persist(name, html) {
  fs.mkdirSync(transcriptDir, {recursive: true});
  const destination = path.join(transcriptDir, name);
  const staging = path.join(transcriptDir, `.${name}.${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(staging, html, {flag: 'wx', mode: 0o600, flush: true});
    fs.renameSync(staging, destination);
  } finally {
    if (fs.existsSync(staging)) fs.unlinkSync(staging);
  }
}

async function saveTranscript(client, channel, bot, id) {
  if (client.application?.fetch) {
    try { await client.application.fetch(); }
    catch { throw new TranscriptError('Không xác minh được Message Content Intent. Hãy thử đóng lại.'); }
  }
  if (!hasMessageContent(client)) throw new TranscriptError(TICKET_CONTENT_REQUIRED);
  requireHistory(channel, bot);
  const messages = await collect(channel, bot);
  const status = messages.length === LIMIT ? 'limited' : 'complete';
  const name = filename(id);
  try {
    persist(name, render(id, messages, status));
  } catch {
    throw new TranscriptError('Không ghi được transcript. Kiểm tra thư mục lưu và thử đóng lại.');
  }
  return {name, status, count: messages.length};
}

function readTranscript(id, stored) {
  const name = filename(id);
  if (!stored) return null;
  // Legacy records held an absolute path. Resolve the canonical filename against current storage.
  const input = String(stored).replace(/\\/g, '/');
  const legacySuffix = `data/transcripts/${name}`;
  const legacy = input === legacySuffix || (/^(?:[a-z]:\/|\/)/i.test(input) &&
    input.endsWith(`/${legacySuffix}`) && !/(?:^|\/)\.\.?\//.test(input));
  if (input !== name && !legacy) {
    throw new TranscriptError('Đường dẫn transcript không hợp lệ.');
  }
  try {
    const root = fs.realpathSync(transcriptDir);
    const file = path.join(root, name);
    const info = fs.lstatSync(file);
    if (!info.isFile() || info.isSymbolicLink() || path.dirname(fs.realpathSync(file)) !== root) {
      throw new TranscriptError('Đường dẫn transcript không hợp lệ.');
    }
    if (info.size === 0) return null;
    return fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

module.exports = {saveTranscript, readTranscript, requireHistory, TranscriptError};
