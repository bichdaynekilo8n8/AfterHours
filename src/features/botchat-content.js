const {redact} = require('../logger');

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_FILES = 2;
const CDN = new Set(['cdn.discordapp.com', 'media.discordapp.net', 'images-ext-1.discordapp.net', 'images-ext-2.discordapp.net']);

class ChatError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function safeUrl(value, cdn = false) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port && (!cdn || CDN.has(url.hostname)) && redact(url.href) === url.href) {
      return url.href;
    }
  } catch {}
  return null;
}

function text(value, max, label, required = false) {
  if (value == null && !required) return undefined;
  if (typeof value !== 'string' || !value.isWellFormed() || value.length > max ||
      /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value) || (required && !value.trim())) {
    throw new ChatError(400, `${label} không hợp lệ (tối đa ${max} ký tự).`);
  }
  const safe = redact(value);
  if (safe !== value) throw new ChatError(400, 'Nội dung chứa thông tin xác thực. Hãy bỏ thông tin đó trước khi gửi.');
  return value;
}

function embedData(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(key => !['title', 'description', 'color', 'footer', 'url', 'fields'].includes(key))) {
    throw new ChatError(400, 'Embed không hợp lệ.');
  }
  const title = text(input.title, 256, 'Tiêu đề');
  const description = text(input.description, 4096, 'Mô tả');
  const footer = text(input.footer, 2048, 'Chân trang');
  const url = input.url ? safeUrl(text(input.url, 2048, 'URL')) : undefined;
  if (input.url && !url) throw new ChatError(400, 'URL của Embed phải dùng HTTPS.');
  if (input.color != null && (typeof input.color !== 'string' || !/^#[\da-f]{6}$/i.test(input.color))) {
    throw new ChatError(400, 'Màu Embed phải có dạng #RRGGBB.');
  }
  const fields = input.fields ?? [];
  if (!Array.isArray(fields) || fields.length > 25) throw new ChatError(400, 'Embed chỉ hỗ trợ tối đa 25 trường.');
  const safeFields = fields.map(field => {
    if (!field || typeof field !== 'object' || (field.inline != null && typeof field.inline !== 'boolean')) {
      throw new ChatError(400, 'Trường Embed không hợp lệ.');
    }
    return {name: text(field.name, 256, 'Tên trường', true), value: text(field.value, 1024, 'Giá trị trường', true), inline: field.inline === true};
  });
  const length = (title?.length || 0) + (description?.length || 0) + (footer?.length || 0) +
    safeFields.reduce((count, f) => count + f.name.length + f.value.length, 0);
  if (!length || length > 6000) throw new ChatError(400, 'Embed cần có nội dung và tối đa 6.000 ký tự.');
  const result = {title: title || undefined, description: description || undefined, url, fields: safeFields};
  if (footer) result.footer = {text: footer};
  if (input.color) result.color = Number.parseInt(input.color.slice(1), 16);
  return result;
}

const FILE_SIGNATURES = {
  png: data => data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')),
  jpg: data => data.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')),
  gif: data => ['GIF87a', 'GIF89a'].includes(data.toString('ascii', 0, 6)),
  webp: data => data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP',
  txt: data => {
    const value = data.toString('utf8');
    return Buffer.from(value).equals(data) && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value) && redact(value) === value;
  }
};

function checkedFile(name, data) {
  if (typeof name !== 'string' || name.length > 100 || !Buffer.isBuffer(data) || !data.length || data.length > MAX_FILE_BYTES) {
    throw new ChatError(400, 'Mỗi tệp đính kèm phải nhỏ hơn hoặc bằng 2 MiB.');
  }
  const match = /^(.*)\.(png|jpe?g|gif|webp|txt)$/i.exec(name);
  const ext = match?.[2].toLowerCase().replace('jpeg', 'jpg');
  if (!ext || redact(name) !== name || !FILE_SIGNATURES[ext](data)) {
    throw new ChatError(400, 'Chỉ nhận ảnh PNG, JPEG, GIF, WebP hoặc tệp TXT hợp lệ.');
  }
  const base = match[1].replace(/[^a-z0-9_-]+/gi, '_').slice(0, 70).replace(/^_+|_+$/g, '') || 'attachment';
  return {attachment: data, name: `${base}.${ext}`};
}

async function discordFile(attachment, download = fetch) {
  const url = safeUrl(attachment?.url, true);
  if (!url || !['cdn.discordapp.com', 'media.discordapp.net'].includes(new URL(url).hostname) ||
      !/^\/attachments\/\d+\/\d+\//.test(new URL(url).pathname) ||
      !Number.isInteger(attachment.size) || attachment.size < 1 || attachment.size > MAX_FILE_BYTES) {
    throw new ChatError(400, 'Tệp đính kèm Discord không hợp lệ hoặc vượt 2 MiB.');
  }
  const response = await download(url, {redirect: 'error', signal: AbortSignal.timeout(8000)});
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new ChatError(502, 'Không tải được tệp đính kèm từ Discord.');
  }
  const reader = response.body.getReader();
  const parts = [];
  let size = 0;
  try {
    while (true) {
      const {value, done} = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_FILE_BYTES) throw new ChatError(413, 'Tệp vượt quá 2 MiB.');
      parts.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally { reader.releaseLock(); }
  if (size !== attachment.size) throw new ChatError(400, 'Kích thước tệp đính kèm đã thay đổi.');
  return checkedFile(attachment.name, Buffer.concat(parts, size));
}

function browserFile(input) {
  if (!input || typeof input.data !== 'string' || input.data.length > 4 * Math.ceil(MAX_FILE_BYTES / 3) ||
      !/^[a-z\d+/]+={0,2}$/i.test(input.data)) {
    throw new ChatError(400, 'Dữ liệu tệp đính kèm không hợp lệ.');
  }
  const decoded = Buffer.from(input.data, 'base64');
  if (decoded.toString('base64') !== input.data) throw new ChatError(400, 'Dữ liệu tệp đính kèm không hợp lệ.');
  return checkedFile(input.name, decoded);
}

function serializeMessage(message, botId, member = message.member) {
  const author = message.author;
  const safe = value => value == null ? null : redact(String(value));
  const roles = [...(member?.roles?.cache?.values() || [])].filter(role => role.id !== message.guildId)
    .sort((a, b) => b.position - a.position).slice(0, 20);
  const reference = message.reference;
  return {
    id: message.id, channelId: message.channelId, createdAt: message.createdTimestamp, editedAt: message.editedTimestamp,
    owned: author?.id === botId && !message.webhookId,
    author: {id: author?.id, name: safe(member?.displayName || author?.displayName || author?.username) || 'Thành viên Discord',
      avatar: safeUrl(member?.displayAvatarURL?.({size: 64}) || author?.displayAvatarURL?.({size: 64}), true),
      bot: Boolean(author?.bot), roles: roles.map(role => ({id: role.id, name: safe(role.name), color: role.hexColor}))},
    content: safe(message.content) || '',
    mentions: {
      users: Object.fromEntries([...(message.mentions?.users || [])].map(([id, user]) => [id, safe(user.displayName || user.username)])),
      roles: Object.fromEntries([...(message.mentions?.roles || [])].map(([id, role]) => [id, safe(role.name)]))
    },
    reply: reference?.messageId && (!reference.channelId || reference.channelId === message.channelId)
      ? {id: reference.messageId} : null,
    attachments: [...(message.attachments?.values() || [])].map(file => ({
      name: safe(file.name), size: file.size, url: safeUrl(file.url, true),
      image: /^image\/(?:png|jpeg|gif|webp)(?:$|;)/i.test(file.contentType || '') && Boolean(file.width)
    })).filter(file => file.url),
    embeds: (message.embeds || []).slice(0, 10).map(embed => ({
      title: safe(embed.title), description: safe(embed.description), url: safeUrl(embed.url),
      color: embed.hexColor, footer: safe(embed.footer?.text), author: safe(embed.author?.name),
      image: safeUrl(embed.image?.proxyURL || embed.image?.url, true),
      thumbnail: safeUrl(embed.thumbnail?.proxyURL || embed.thumbnail?.url, true),
      fields: (embed.fields || []).map(field => ({name: safe(field.name), value: safe(field.value), inline: field.inline}))
    }))
  };
}

module.exports = {ChatError, MAX_FILE_BYTES, MAX_FILES, text, embedData, browserFile, discordFile, serializeMessage};
