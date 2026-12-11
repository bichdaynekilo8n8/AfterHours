const {Events} = require('discord.js');
const config = require('../config');
const service = require('../features/message-service');
const {ChatError, MAX_FILE_BYTES, MAX_FILES, browserFile} = require('../features/botchat-content');

const MAX_STREAMS = 24;
const MAX_CHANGES = 64;
const BODY_LIMIT = MAX_FILES * 4 * Math.ceil(MAX_FILE_BYTES / 3) + 64 * 1024;
const mutations = {
  send: service.sendMessage, reply: service.replyMessage, edit: service.editMessage,
  delete: service.deleteMessage, embed: service.sendEmbed
};

async function readBody(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
    req.resume();
    throw new ChatError(415, 'Bot Chat nhận dữ liệu JSON.');
  }
  if (Number(req.headers['content-length']) > BODY_LIMIT) {
    req.resume();
    throw new ChatError(413, 'Yêu cầu Bot Chat quá lớn.');
  }
  let length = 0;
  const chunks = [];
  const timeout = setTimeout(() => req.destroy(), 10000);
  timeout.unref();
  try {
    for await (const chunk of req.iterator({destroyOnReturn: false})) {
      length += chunk.length;
      if (length > BODY_LIMIT) {
        req.resume();
        throw new ChatError(413, 'Yêu cầu Bot Chat quá lớn.');
      }
      chunks.push(chunk);
    }
    const value = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(Buffer.concat(chunks, length)));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid object');
    return value;
  } catch (error) {
    if (error instanceof ChatError) throw error;
    throw new ChatError(400, 'JSON của Bot Chat không hợp lệ.');
  } finally { clearTimeout(timeout); }
}

function createBotChat(client, db) {
  const slots = new Map();
  const channels = new Map();
  const inFlight = new Set();
  let activeBodies = 0;
  let activeHistory = 0;
  let stopping = false;

  function channelKey(input) { return `${input.guildId}:${input.channelId}`; }

  function close(slot) {
    if (slot.closed) return;
    slot.closed = true;
    clearTimeout(slot.timer);
    slot.changes.clear();
    if (slots.get(slot.sessionId) === slot) slots.delete(slot.sessionId);
    const listeners = channels.get(slot.key);
    listeners?.delete(slot);
    if (!listeners?.size) channels.delete(slot.key);
    if (!slot.res.writableEnded && !slot.res.destroyed) slot.res.end();
  }

  function emit(slot, event, data) {
    if (slot.closed) return;
    const chunk = event ? `event: ${event}\ndata: ${JSON.stringify(data)}\n\n` : ': heartbeat\n\n';
    if (!slot.res.write(chunk)) close(slot);
  }

  async function verify(slot) {
    if (!slot.valid()) throw new ChatError(401, 'Phiên Bot Chat đã hết hạn.');
    await service.channelAccess(client, db, slot.input, {history: true});
    if (!config.hasMessageContent(client)) throw new ChatError(409, service.CONTENT_REQUIRED);
    if (!slot.valid()) throw new ChatError(401, 'Phiên Bot Chat đã hết hạn.');
  }

  function schedule(slot) {
    if (slot.closed || slot.timer || slot.flushing) return;
    slot.timer = setTimeout(async () => {
      slot.timer = null;
      slot.flushing = true;
      try {
        await verify(slot);
        if (slot.reset) emit(slot, 'reset', {});
        else emit(slot, 'changes', [...slot.changes].map(([id, action]) => ({id, action})));
        slot.changes.clear();
        slot.reset = false;
      } catch {
        close(slot);
      } finally {
        slot.flushing = false;
        if (slot.changes.size || slot.reset) schedule(slot);
      }
    }, 500);
    slot.timer.unref();
  }

  function changed(message, action) {
    if (!message?.guildId) return;
    for (const slot of channels.get(channelKey({guildId: message.guildId, channelId: message.channelId})) || []) {
      if (!slot.valid()) { close(slot); continue; }
      if (slot.changes.size >= MAX_CHANGES) { slot.reset = true; slot.changes.clear(); }
      if (!slot.reset) slot.changes.set(message.id, action);
      schedule(slot);
    }
  }

  function disconnected() {
    for (const slot of slots.values()) close(slot);
  }

  function removeChannel(channel) {
    for (const slot of channels.get(channelKey({guildId: channel.guildId, channelId: channel.id})) || []) close(slot);
  }

  const handlers = new Map([
    [Events.MessageCreate, message => changed(message, 'upsert')],
    [Events.MessageUpdate, (_previous, message) => changed(message, 'upsert')],
    [Events.MessageDelete, message => changed(message, 'delete')],
    [Events.MessageBulkDelete, messages => { for (const message of messages.values()) changed(message, 'delete'); }],
    [Events.ChannelDelete, removeChannel],
    [Events.ShardDisconnect, disconnected]
  ]);
  for (const [event, handler] of handlers) client.on(event, handler);
  const heartbeat = setInterval(() => {
    for (const slot of slots.values()) {
      if (!slot.valid() || !client.isReady()) close(slot);
      else emit(slot);
    }
  }, 20000);
  heartbeat.unref();

  async function subscribe(input, res, sessionId, valid) {
    if (!slots.has(sessionId) && slots.size >= MAX_STREAMS) throw new ChatError(429, 'Bot Chat đã đầy kết nối.');
    await verify({input, valid});
    if (res.destroyed || res.writableEnded) return;
    if (!slots.has(sessionId) && slots.size >= MAX_STREAMS) throw new ChatError(429, 'Bot Chat đã đầy kết nối.');
    const prior = slots.get(sessionId);
    if (prior) { emit(prior, 'superseded', {}); close(prior); }
    const slot = {input, res, sessionId, valid, key: channelKey(input), closed: false, changes: new Map()};
    res.writeHead(200, {'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no', 'X-Content-Type-Options': 'nosniff'});
    slots.set(sessionId, slot);
    if (!channels.has(slot.key)) channels.set(slot.key, new Set());
    channels.get(slot.key).add(slot);
    res.once('close', () => close(slot));
    res.write('retry: 3000\n');
    emit(slot, 'ready', {});
  }

  async function route(req, res, url, session, sessionId, valid, json) {
    const endpoint = url.pathname.slice('/api/botchat/'.length);
    const input = {
      actorId: session.user.id,
      guildId: url.searchParams.get('guildId'),
      channelId: url.searchParams.get('channelId')
    };
    const authorized = () => !stopping && valid();
    function checkSession() {
      if (!authorized()) throw new ChatError(401, 'Phiên Bot Chat đã hết hạn.');
    }
    async function read(result) {
      const data = await result;
      checkSession();
      return json(res, 200, data);
    }
    try {
      checkSession();
      if (req.method === 'GET') {
        if (endpoint === 'guilds') return await read(service.listGuilds(client, db, input.actorId).then(guilds => ({guilds})));
        if (endpoint === 'channels') return await read(service.listChannels(client, db, input));
        if (endpoint === 'role') return await read(service.configureRole(client, db, input));
        if (endpoint === 'events') return await subscribe(input, res, sessionId, authorized);
        if (endpoint === 'messages') {
          const query = url.searchParams;
          if (activeHistory >= 6) throw new ChatError(429, 'Đang có nhiều yêu cầu đọc lịch sử. Hãy thử lại.');
          if (query.has('limit')) input.limit = Number(query.get('limit'));
          input.before = query.get('before');
          input.messageId = query.get('messageId');
          if (query.has('messageIds')) input.messageIds = query.get('messageIds').split(',', 7);
          activeHistory++;
          try { return await read(service.fetchMessages(client, db, input)); }
          finally { activeHistory--; }
        }
      }
      if (req.method === 'POST' && (endpoint === 'role' || Object.hasOwn(mutations, endpoint))) {
        if (activeBodies >= 2) { req.resume(); throw new ChatError(429, 'Bot Chat đang xử lý yêu cầu khác. Hãy thử lại.'); }
        activeBodies++;
        try {
          const data = await readBody(req);
          checkSession();
          if (endpoint === 'role') {
            if (typeof data.roleId !== 'string') throw new ChatError(400, 'Cần chọn vai trò.');
            const result = await service.configureRole(client, db, {...input, isValid: authorized}, data.roleId);
            for (const slot of slots.values()) if (slot.input.guildId === input.guildId) close(slot);
            return json(res, 200, result);
          }
          return await read(mutations[endpoint](client, db, {...data, ...input, isValid: authorized, requestId: req.headers['x-idempotency-key']}, browserFile));
        } finally { activeBodies--; }
      }
      return json(res, 404, {error: 'Không tìm thấy chức năng Bot Chat.'});
    } catch (error) {
      const problem = service.discordError(error);
      if (!res.destroyed && !res.headersSent) return json(res, problem.status, {error: problem.message, code: problem.code});
      if (!res.destroyed) res.end();
    }
  }

  return {
    async route(...args) {
      const pending = route(...args);
      inFlight.add(pending);
      try { return await pending; } finally { inFlight.delete(pending); }
    },
    async drain() { await Promise.allSettled(inFlight); },
    closeSession(id) { if (slots.has(id)) close(slots.get(id)); },
    close() {
      stopping = true;
      clearInterval(heartbeat);
      for (const [event, handler] of handlers) client.off(event, handler);
      disconnected();
    }
  };
}

module.exports = {createBotChat};
