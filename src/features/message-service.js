const {createHash} = require('node:crypto');
const {ChannelType, PermissionFlagsBits: P, RESTJSONErrorCodes: E, Routes} = require('discord.js');
const config = require('../config');
const {audit, setting, setSetting} = require('../db');
const {fetchGuildChannel} = require('../managed-channels');
const {isSnowflake} = require('../utils');
const {ChatError, MAX_FILES, embedData, text, serializeMessage} = require('./botchat-content');
const {log, redact} = require('../logger');

const CHAT_TYPES = new Set([ChannelType.GuildText, ChannelType.GuildAnnouncement]);
const HISTORY = [P.ViewChannel, P.ReadMessageHistory];
const REQUEST_AGE = 24 * 60 * 60 * 1000;
const CONTENT_REQUIRED = 'Bật Message Content Intent trong Discord Developer Portal → Bot rồi khởi động lại.';
const actions = new Set(['send', 'reply', 'embed', 'edit', 'delete', 'dm']);
const rates = new Map();
let activeWrites = 0;
let activeMemberBatches = 0;

function enabledGuild(id) {
  return config.botChatEnabled && isSnowflake(id) && config.botChatGuildIds.includes(id);
}

function requireId(id) {
  if (typeof id !== 'string' || !isSnowflake(id) || !/^[1-9]/.test(id) || BigInt(id) > 2n ** 64n - 1n) {
    throw new ChatError(400, 'Discord ID không hợp lệ.');
  }
  return id;
}

function admin(guild, member) {
  return guild.ownerId === member.id || member.permissions.has(P.Administrator);
}

function discordError(error) {
  if (error instanceof ChatError) return error;
  if ([E.UnknownChannel, E.UnknownMessage, E.UnknownMember, E.UnknownUser, 'GuildChannelUnowned'].includes(error?.code)) {
    return new ChatError(404, 'Kênh, tin nhắn hoặc thành viên không còn khả dụng.');
  }
  if ([E.MissingAccess, E.MissingPermissions, 50007].includes(error?.code) || error?.status === 403) {
    return new ChatError(403, 'Discord từ chối quyền thao tác hoặc người nhận tắt DM.');
  }
  if (error?.status === 429) return new ChatError(429, 'Discord đang giới hạn tốc độ. Hãy đợi rồi thử lại.');
  if (error?.status === 400) return new ChatError(400, 'Discord từ chối dữ liệu đã gửi.');
  return new ChatError(502, 'Discord chưa phản hồi. Kiểm tra kết nối trước khi thử lại.');
}

async function operator(client, db, guildId, userId) {
  requireId(guildId);
  requireId(userId);
  if (!enabledGuild(guildId)) throw new ChatError(403, 'Server chưa được cấp quyền Bot Chat.');
  if (!client.isReady()) throw new ChatError(503, 'Bot đang mất kết nối Discord.');
  const guild = client.guilds.cache.get(guildId);
  if (!guild || guild.available === false) throw new ChatError(403, 'Server không khả dụng cho Bot Chat.');
  const member = await guild.members.fetch({user: userId, force: true});
  if (member?.id !== userId || member.user?.bot) throw new ChatError(403, 'Tài khoản không có quyền Bot Chat.');
  const roleId = setting(db, guildId, 'botchat_role');
  const role = roleId !== guildId && guild.roles.cache.get(roleId);
  const administrator = admin(guild, member);
  if (!administrator && (!role || role.managed || !member.roles.cache.has(roleId))) {
    throw new ChatError(403, 'Tài khoản không có quyền Bot Chat.');
  }
  return {guild, member, administrator, roleId};
}

async function listGuilds(client, db, userId) {
  if (!config.botChatEnabled) return [];
  if (!client.isReady()) throw new ChatError(503, 'Bot đang mất kết nối Discord.');
  const results = await Promise.allSettled(config.botChatGuildIds.map(async id => {
    try {
      const context = await operator(client, db, id, userId);
      return {id, name: redact(context.guild.name), configure: context.administrator};
    } catch (error) {
      if (error instanceof ChatError && error.status === 403) return null;
      if (error?.code === E.UnknownMember || error?.code === E.MissingAccess) return null;
      throw error;
    }
  }));
  const visible = results.flatMap(result => result.status === 'fulfilled' && result.value ? [result.value] : []);
  const unavailable = results.find(result => result.status === 'rejected');
  if (!visible.length && unavailable) throw unavailable.reason;
  return visible;
}

function channelRights(channel, context, bot) {
  return [channel.permissionsFor(context.member), channel.permissionsFor(bot)];
}

function requireBoth(rights, permissions) {
  if (!rights.every(value => value?.has(permissions))) {
    throw new ChatError(403, 'Người điều khiển hoặc bot thiếu quyền trong kênh.');
  }
}

async function channelAccess(client, db, input, {history = false, send = false, manage = false} = {}) {
  const context = await operator(client, db, input.guildId, input.actorId);
  const channel = await fetchGuildChannel(context.guild, requireId(input.channelId));
  if (!channel || channel.id !== input.channelId) throw new ChatError(404, 'Kênh Discord không còn tồn tại.');
  if (!CHAT_TYPES.has(channel.type)) throw new ChatError(403, 'Bot Chat chỉ dùng trong kênh văn bản của server.');
  const bot = await context.guild.members.fetchMe({force: true});
  const rights = channelRights(channel, context, bot);
  requireBoth(rights, history ? HISTORY : [P.ViewChannel]);
  if (send) requireBoth(rights, [P.SendMessages]);
  if (manage && !rights[0].has(P.ManageMessages)) throw new ChatError(403, 'Bạn cần Manage Messages để sửa hoặc xóa tin bot.');
  return {channel, bot, rights, ...context};
}

async function listChannels(client, db, input) {
  const context = await operator(client, db, input.guildId, input.actorId);
  const bot = await context.guild.members.fetchMe({force: true});
  const channels = await context.guild.channels.fetch();
  const visible = [...channels.values()].filter(channel => channel?.guildId === context.guild.id &&
    CHAT_TYPES.has(channel.type) && channelRights(channel, context, bot).every(value => value?.has(P.ViewChannel)));
  const groupIds = new Set(visible.map(channel => channel.parentId).filter(Boolean));
  const categories = [...channels.values()].filter(channel => channel?.guildId === context.guild.id && channel.type === ChannelType.GuildCategory && groupIds.has(channel.id) &&
    channelRights(channel, context, bot).every(value => value?.has(P.ViewChannel)));
  const categoryIds = new Set(categories.map(channel => channel.id));
  return {
    categories: categories.sort((a, b) => a.position - b.position).map(channel => ({id: channel.id, name: redact(channel.name)})),
    channels: visible.sort((a, b) => a.position - b.position).map(channel => {
      const [actor, botRights] = channelRights(channel, context, bot);
      const both = permission => actor.has(permission) && botRights.has(permission);
      return {id: channel.id, name: redact(channel.name), parentId: categoryIds.has(channel.parentId) ? channel.parentId : null,
        read: both(P.ReadMessageHistory), send: both(P.SendMessages), edit: actor.has(P.ManageMessages), attach: both(P.AttachFiles), embed: both(P.EmbedLinks),
        mentions: both(P.MentionEveryone)};
    }),
    contentAvailable: config.hasMessageContent(client)
  };
}

async function configureRole(client, db, input, roleId) {
  const {guild, member, administrator} = await operator(client, db, input.guildId, input.actorId);
  if (!administrator) throw new ChatError(403, 'Cần quyền Administrator để cấp vai trò Bot Chat.');
  if (roleId === undefined) {
    const roles = await guild.roles.fetch();
    return {roleId: setting(db, guild.id, 'botchat_role'), roles: [...roles.values()]
      .filter(role => role.id !== guild.id && !role.managed && (member.id === guild.ownerId || member.roles.highest.comparePositionTo(role) > 0))
      .map(role => ({id: role.id, name: redact(role.name)}))};
  }
  if (roleId !== '') {
    const role = await guild.roles.fetch(requireId(roleId), {force: true});
    if (!role || role.guild.id !== guild.id || role.id === guild.id || role.managed ||
        (member.id !== guild.ownerId && member.roles.highest.comparePositionTo(role) <= 0)) {
      throw new ChatError(403, 'Vai trò cấp Bot Chat không hợp lệ hoặc cao hơn quyền của bạn.');
    }
  }
  if (input.isValid && !input.isValid()) throw new ChatError(401, 'Phiên Bot Chat đã hết hạn.');
  db.exec('BEGIN IMMEDIATE');
  try {
    setSetting(db, guild.id, 'botchat_role', roleId);
    audit(db, guild.id, input.actorId, 'botchat.configure_role', JSON.stringify({roleId, result: 'success'}));
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  return {roleId};
}

async function oneMessage(channel, id) {
  const result = await channel.messages.fetch({message: requireId(id), force: true, cache: false});
  if (!result || result.channelId !== channel.id) throw new ChatError(404, 'Tin nhắn không thuộc kênh này.');
  return result;
}

async function messageViews(guild, messages, botId) {
  const ids = [...new Set(messages.filter(message => !message.member && !message.webhookId && message.author?.id)
    .map(message => message.author.id))];
  let members;
  if (ids.length && activeMemberBatches < 3) {
    activeMemberBatches++;
    try { members = await guild.members.fetch({user: ids, cache: false, time: 1800}); }
    catch { /* History is still available when an author has left or Gateway data is unavailable. */ }
    finally { activeMemberBatches--; }
  }
  return messages.map(message => serializeMessage(message, botId, message.member || members?.get(message.author?.id)));
}

async function fetchMessages(client, db, input) {
  const {guild, channel, bot} = await channelAccess(client, db, input, {history: true});
  if (!config.hasMessageContent(client)) throw new ChatError(409, CONTENT_REQUIRED);
  if (input.messageId) {
    const [message] = await messageViews(guild, [await oneMessage(channel, input.messageId)], bot.id);
    return {message};
  }
  if (input.messageIds) {
    if (!Array.isArray(input.messageIds) || !input.messageIds.length || input.messageIds.length > 6) {
      throw new ChatError(400, 'Mỗi cập nhật nhận tối đa 6 mã tin nhắn.');
    }
    const missing = [];
    const ids = [...new Set(input.messageIds.map(requireId))];
    const messages = await Promise.all(ids.map(async id => {
      try { return await oneMessage(channel, id); }
      catch (error) {
        if (error?.code !== E.UnknownMessage) throw error;
        missing.push(id);
        return null;
      }
    }));
    return {messages: await messageViews(guild, messages.filter(Boolean), bot.id), missing};
  }
  const limit = input.limit ?? 30;
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new ChatError(400, 'Mỗi trang chỉ chứa từ 1 tới 50 tin nhắn.');
  const before = input.before ? requireId(input.before) : undefined;
  const messages = [...(await channel.messages.fetch({limit, before, cache: false})).values()]
    .filter(message => message.channelId === channel.id)
    .sort((a, b) => BigInt(a.id) < BigInt(b.id) ? -1 : 1);
  return {messages: await messageViews(guild, messages, bot.id),
    nextBefore: messages.length === limit ? messages[0].id : null};
}

function consumeRate(key, capacity) {
  const now = Date.now();
  if (rates.size >= 2048) for (const [id, bucket] of rates) if (bucket.until <= now) rates.delete(id);
  const existing = rates.get(key);
  if (existing && existing.until > now) {
    if (existing.count >= capacity) throw new ChatError(429, 'Bạn đang thao tác quá nhanh. Hãy thử lại sau.');
    existing.count++;
  } else {
    if (rates.size >= 2048 && !rates.has(key)) throw new ChatError(429, 'Bot Chat đang bận. Hãy thử lại sau.');
    rates.set(key, {count: 1, until: now + 60000});
  }
}

function requestTime(requestId) {
  const match = typeof requestId === 'string' && /^(\d{13}):(?:[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}|\d{17,22})$/i.exec(requestId);
  const created = match && Number(match[1]);
  const now = Date.now();
  if (!created || created < now - REQUEST_AGE || created > now + 60000) throw new ChatError(400, 'Mã yêu cầu đã hết hạn hoặc không hợp lệ.');
  return created;
}

function requestPayload(action, input) {
  if (input.allowMentions !== undefined && typeof input.allowMentions !== 'boolean') {
    throw new ChatError(400, 'Xác nhận mention không hợp lệ.');
  }
  const content = action === 'delete' ? undefined : text(input.content, 2000, 'Tin nhắn', action === 'edit');
  const embed = action === 'embed' ? embedData(input.embed) : undefined;
  const files = input.files ?? [];
  if (!Array.isArray(files) || files.length > MAX_FILES || (files.length && ['edit', 'delete'].includes(action))) {
    throw new ChatError(400, 'Thao tác này không hỗ trợ tệp hoặc vượt quá 2 tệp.');
  }
  if (action !== 'delete' && !content?.trim() && !embed && !files.length) throw new ChatError(400, 'Hãy nhập nội dung hoặc chọn tệp.');
  return {content, embed, files, allowMentions: input.allowMentions === true};
}

function ensureSession(input) {
  if (input.isValid && !input.isValid()) throw new ChatError(401, 'Phiên Bot Chat đã hết hạn.');
}

function auditMutation(db, input, action, details) {
  try { audit(db, input.guildId, input.actorId, `botchat.${action}`, JSON.stringify(details)); }
  catch { log('WARN', `Không ghi được audit Bot Chat cho thao tác ${action}.`); }
}

async function beforeDeadline(signal, work) {
  signal.throwIfAborted();
  let onAbort;
  const deadline = new Promise((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, {once: true});
  });
  try { return await Promise.race([deadline, work()]); }
  finally { signal.removeEventListener('abort', onAbort); }
}

async function mutate(client, db, action, input, readFile) {
  if (!actions.has(action)) throw new ChatError(400, 'Thao tác Bot Chat không hợp lệ.');
  const created = requestTime(input.requestId);
  const key = [requireId(input.guildId), requireId(input.actorId), input.requestId];
  const existing = db.prepare('SELECT * FROM botchat_requests WHERE guild_id=? AND actor_id=? AND request_id=?');
  const dirty = db.prepare('UPDATE botchat_requests SET state=?,message_id=?,conversation_id=? WHERE guild_id=? AND actor_id=? AND request_id=?');
  const details = {channel: action !== 'dm' && typeof input.channelId === 'string' && isSnowflake(input.channelId) ? input.channelId : undefined};
  let reserved = false;
  let attempted = false;
  if (activeWrites >= 4) throw new ChatError(429, 'Bot Chat đang xử lý nhiều yêu cầu. Hãy thử lại.');
  activeWrites++;
  const signal = AbortSignal.timeout(20000);
  try {
    ensureSession(input);
    const managing = action === 'edit' || action === 'delete';
    const inChannel = action !== 'dm';
    const channelOptions = {history: managing || action === 'reply', send: action !== 'delete', manage: managing};
    const context = await beforeDeadline(signal, () => inChannel
      ? channelAccess(client, db, input, channelOptions) : operator(client, db, input.guildId, input.actorId));
    const {channel, rights} = context;
    details.channel = channel?.id;
    const payload = requestPayload(action, input);
    if (payload.allowMentions) {
      if (!inChannel) throw new ChatError(400, 'DM không hỗ trợ mention đặc biệt.');
      requireBoth(rights, [P.MentionEveryone]);
    }
    if (payload.files.length && inChannel) requireBoth(rights, [P.AttachFiles]);
    if (payload.embed) requireBoth(rights, [P.EmbedLinks]);
    const targetId = ['edit', 'delete', 'reply'].includes(action) ? requireId(input.messageId) :
      action === 'dm' ? requireId(input.userId) : undefined;
    if (action === 'dm') details.recipient = targetId;
    else if (targetId) details.message = targetId;

    const fingerprint = createHash('sha256').update(JSON.stringify([action, channel?.id, targetId, payload])).digest('hex');
    const row = existing.get(...key);
    if (row && row.fingerprint !== fingerprint) throw new ChatError(409, 'Mã yêu cầu đã được dùng cho nội dung khác.');
    if (row?.state === 'done') return {id: row.message_id, channelId: row.conversation_id, replay: true};
    if (row && row.state !== 'failed') throw new ChatError(409, 'Yêu cầu đang xử lý hoặc Discord chưa xác nhận. Kiểm tra kênh trước khi gửi lại.', 'uncertain');

    consumeRate(`actor:${input.actorId}`, 12);
    consumeRate('global', 60);
    if (action === 'dm') { consumeRate(`dm:${input.actorId}:${targetId}`, 2); consumeRate(`dm-target:${targetId}`, 4); }
    db.prepare('DELETE FROM botchat_requests WHERE expires_at<?').run(Date.now());
    const result = db.prepare(`INSERT INTO botchat_requests(guild_id,actor_id,request_id,fingerprint,state,expires_at)
      VALUES(?,?,?,?,'pending',?) ON CONFLICT(guild_id,actor_id,request_id) DO UPDATE SET state='pending'
      WHERE state='failed' AND fingerprint=excluded.fingerprint`).run(...key, fingerprint, created + REQUEST_AGE);
    if (!result.changes) throw new ChatError(409, 'Yêu cầu Bot Chat đang được xử lý.');
    reserved = true;

    const files = [];
    for (const file of payload.files) files.push(await beforeDeadline(signal, () => readFile(file)));
    let conversationId = channel?.id;
    if (action === 'dm') {
      const recipient = await beforeDeadline(signal, () => context.guild.members.fetch({user: targetId, force: true}));
      if (recipient?.id !== targetId || !recipient.user || recipient.user.bot) throw new ChatError(400, 'Chỉ gửi DM cho thành viên là người trong server.');
      await beforeDeadline(signal, () => operator(client, db, input.guildId, input.actorId));
      ensureSession(input);
      const dm = await beforeDeadline(signal, () => client.rest.post(Routes.userChannels(), {body: {recipient_id: targetId}, signal}));
      conversationId = requireId(dm?.id);
    } else if (targetId) {
      const target = await beforeDeadline(signal, () => oneMessage(channel, targetId));
      if (managing && (target.author?.id !== context.bot.id || target.webhookId)) {
        throw new ChatError(403, 'Chỉ sửa hoặc xóa tin do chính After Hours Bot gửi.');
      }
    }
    if (inChannel && (targetId || files.length)) {
      const fresh = await beforeDeadline(signal, () => channelAccess(client, db, input, channelOptions));
      requireBoth(fresh.rights, [...(files.length ? [P.AttachFiles] : []), ...(payload.allowMentions ? [P.MentionEveryone] : []),
        ...(payload.embed ? [P.EmbedLinks] : [])]);
    }
    ensureSession(input);
    if (!context.administrator && setting(db, input.guildId, 'botchat_role') !== context.roleId) {
      throw new ChatError(403, 'Quyền Bot Chat vừa thay đổi. Hãy chọn lại server.');
    }
    if (!client.isReady()) throw new ChatError(503, 'Bot đang mất kết nối Discord.');
    signal.throwIfAborted();

    const body = {content: payload.content, allowed_mentions: {
      parse: payload.allowMentions ? ['users', 'roles', 'everyone'] : ['users'], replied_user: false
    }};
    if (files.length) body.attachments = files.map((file, id) => ({id, filename: file.name}));
    if (payload.embed) body.embeds = [payload.embed];
    if (!managing) {
      body.nonce = createHash('sha256').update(key.join(':')).digest('hex').slice(0, 24);
      body.enforce_nonce = true;
    }
    if (action === 'reply') body.message_reference = {message_id: targetId, channel_id: channel.id, guild_id: input.guildId, fail_if_not_exists: true};
    attempted = true;
    const rest = client.rest;
    const sent = await beforeDeadline(signal, () => {
      if (action === 'delete') return rest.delete(Routes.channelMessage(conversationId, targetId), {signal});
      if (action === 'edit') return rest.patch(Routes.channelMessage(conversationId, targetId), {body, signal});
      return rest.post(Routes.channelMessages(conversationId), {body, signal, files: files.map(file => ({data: file.attachment, name: file.name}))});
    });
    const id = action === 'delete' ? targetId : sent?.id;
    if (!id) throw new ChatError(502, 'Discord chưa xác nhận thao tác.');
    const channelId = conversationId;
    dirty.run('done', id, channelId ?? null, ...key);
    reserved = false;
    auditMutation(db, input, action, {...details, channel: channelId, message: id, result: 'success'});
    return {id, channelId};
  } catch (error) {
    const mapped = discordError(error);
    const uncertain = attempted && !(error?.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429);
    if (reserved) dirty.run(uncertain ? 'uncertain' : 'failed', null, null, ...key);
    if (enabledGuild(input.guildId)) auditMutation(db, input, action, {...details, result: uncertain ? 'uncertain' : 'failed', status: mapped.status});
    throw uncertain ? new ChatError(502, 'Discord chưa xác nhận kết quả. Kiểm tra kênh trước khi gửi lại.', 'uncertain') : mapped;
  } finally { activeWrites--; }
}

const sendMessage = (client, db, input, files) => mutate(client, db, 'send', input, files);
const replyMessage = (client, db, input, files) => mutate(client, db, 'reply', input, files);
const editMessage = (client, db, input) => mutate(client, db, 'edit', input);
const deleteMessage = (client, db, input) => mutate(client, db, 'delete', input);
const sendEmbed = (client, db, input, files) => mutate(client, db, 'embed', input, files);
const sendDirectMessage = (client, db, input, files) => mutate(client, db, 'dm', input, files);

module.exports = {enabledGuild, listGuilds, listChannels, channelAccess, configureRole, discordError, CONTENT_REQUIRED,
  fetchMessages, sendMessage, replyMessage, editMessage, deleteMessage, sendEmbed, sendDirectMessage};
