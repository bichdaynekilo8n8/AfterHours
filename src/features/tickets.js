const {randomUUID} = require('node:crypto');
const {ChannelType, PermissionFlagsBits: P, MessageFlags, ButtonBuilder, ActionRowBuilder,
  ButtonStyle, OverwriteType, RESTJSONErrorCodes} = require('discord.js');
const {embed, ephemeral, hasManage} = require('../utils');
const {get} = require('./settings');
const {audit} = require('../db');
const {log} = require('../logger');
const {createGuildChannelOnce, definitiveCreateFailure, fetchGuildChannel, unknownChannel} = require('../managed-channels');
const {saveTranscript, readTranscript, TranscriptError} = require('./ticket-transcript');

const TICKET_PREFIX = 'after-hours-ticket:';
const MEMBER_ACCESS = [P.ViewChannel, P.SendMessages, P.ReadMessageHistory];
const activeCreates = new Set();
const busyTickets = new Set();
const confirmations = new Map();

class TicketError extends Error {}

function isTicketChannel(channel) {
  return Boolean(channel?.topic?.startsWith(TICKET_PREFIX));
}

function topicFor(ticket) {
  return `${TICKET_PREFIX}${ticket.owner_id}:${ticket.id}`;
}

function matchesTicket(channel, ticket) {
  return channel?.type === ChannelType.GuildText && channel.guildId === ticket.guild_id &&
    [topicFor(ticket), `${TICKET_PREFIX}${ticket.owner_id}`].includes(channel.topic);
}

function linkedTicketChannel(channel, ticket) {
  return channel?.type === ChannelType.GuildText && channel.guildId === ticket.guild_id && channel.id === ticket.channel_id;
}

function ticketForChannel(db, channelId, guildId) {
  return db.prepare("SELECT * FROM tickets WHERE channel_id=? AND guild_id=? AND status IN ('open','closing')").get(channelId, guildId);
}

function staffRoleId(db, guild) {
  const id = get(db, guild.id, 'ticket_staff_role');
  return id && id !== guild.id ? id : '';
}

function isStaff(member, guild, staff) {
  const role = guild.roles.cache.get(staff);
  return Boolean(role && !role.managed && member.roles.cache.has(staff));
}

function isManager(permissions) {
  return Boolean(permissions && (permissions.has(P.ManageGuild) || permissions.has(P.ManageChannels)));
}

async function ticketAccess(i, db, ticket) {
  const channel = await fetchGuildChannel(i.guild, ticket.channel_id);
  if (!linkedTicketChannel(channel, ticket)) throw new TicketError('Kênh ticket đã mất hoặc không khớp cấu hình. Hãy báo quản trị.');
  const actor = await i.guild.members.fetch({user: i.user.id, force: true});
  const staff = staffRoleId(db, i.guild);
  const permissions = channel.permissionsFor(actor);
  if (!permissions?.has(P.ViewChannel) ||
      (actor.id !== ticket.owner_id && !isManager(permissions) && !isStaff(actor, i.guild, staff))) {
    throw new TicketError('Chỉ chủ ticket, Staff hoặc quản trị viên có quyền mới thao tác được.');
  }
  return {channel, actor, staff};
}

function button(id, label, style) {
  return new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
}

async function setup(i) {
  if (!i.guild || !hasManage(i)) return i.reply(ephemeral('Bạn cần quyền Manage Server.'));
  const bot = await i.guild.members.fetchMe();
  if (!i.channel?.permissionsFor(bot)?.has([P.ViewChannel, P.SendMessages, P.EmbedLinks])) {
    return i.reply(ephemeral('Bot cần View Channel, Send Messages và Embed Links tại kênh đặt bảng.'));
  }
  await i.channel.send({
    embeds: [embed('🎫 After Hours — Trung tâm hỗ trợ', 'Nhấn **Tạo ticket** để mở kênh riêng tư với bộ phận hỗ trợ.')],
    components: [new ActionRowBuilder().addComponents(button('afterhours_ticket_open', 'Tạo ticket', ButtonStyle.Primary))]
  });
  return i.reply(ephemeral('✅ Đã tạo bảng hỗ trợ.'));
}

function activeTicket(db, guildId, ownerId) {
  return db.prepare("SELECT * FROM tickets WHERE guild_id=? AND owner_id=? AND status IN ('open','pending','closing')").get(guildId, ownerId);
}

function linkTicket(db, ticket, channelId) {
  db.prepare("UPDATE tickets SET channel_id=?, status='open' WHERE id=? AND status='pending' AND channel_id IS NULL")
    .run(channelId, ticket.id);
  const linked = db.prepare("SELECT channel_id FROM tickets WHERE id=? AND status='open'").get(ticket.id);
  return linked?.channel_id === channelId;
}

function recoverTicket(db, ticket, channels) {
  const possible = [...channels.values()].filter(channel => matchesTicket(channel, ticket) &&
    !db.prepare('SELECT 1 FROM tickets WHERE channel_id=? AND id<>?').get(channel.id, ticket.id));
  const exact = possible.filter(channel => channel.topic === topicFor(ticket));
  const candidates = exact.length ? exact : possible;
  if (candidates.length !== 1) return null;
  return linkTicket(db, ticket, candidates[0].id) ? candidates[0] : null;
}

function closeRecord(db, ticket) {
  let status = ticket.transcript_status;
  let stored = ticket.transcript_path;
  if (status === null) {
    const previousPath = stored || `ticket-${ticket.id}.html`;
    try {
      if (readTranscript(ticket.id, previousPath)) {
        status = 'recovered';
        stored = previousPath;
      } else if (stored || get(db, ticket.guild_id, 'ticket_transcript') === 'true') status = 'missing';
    } catch { status = 'missing'; }
  }
  if (ticket.transcript_required) {
    try {
      if (!['complete', 'limited', 'recovered'].includes(status) || !readTranscript(ticket.id, stored)) status = 'missing';
    } catch { status = 'missing'; }
  }
  db.prepare(`UPDATE tickets SET status='closed', closed_at=COALESCE(closed_at,?),
    transcript_path=?, transcript_status=? WHERE id=? AND status='closing'`)
    .run(Date.now(), stored, status, ticket.id);
}

function ticketRow(db, id) {
  return db.prepare('SELECT * FROM tickets WHERE id=?').get(id);
}

async function create(i, db) {
  if (!i.guild) return i.reply(ephemeral('Ticket chỉ dùng trong server.'));
  await i.deferReply({flags: MessageFlags.Ephemeral});
  const guild = i.guild;
  const key = `${guild.id}:${i.user.id}`;
  if (activeCreates.has(key)) return i.editReply('⏳ Yêu cầu đang được xử lý.');
  activeCreates.add(key);
  try {
    const old = activeTicket(db, guild.id, i.user.id);
    if (old && busyTickets.has(old.id)) return i.editReply('⏳ Ticket đang được xử lý.');
    if (old?.channel_id) {
      const existing = await fetchGuildChannel(guild, old.channel_id);
      if (existing) {
        if (!linkedTicketChannel(existing, old)) throw new TicketError('Ticket đã lưu không khớp kênh. Hãy báo quản trị kiểm tra.');
        return i.editReply(old.status === 'closing' ? '⏳ Ticket cũ đang chờ xác minh đóng.' : `📌 Bạn đã có ticket: <#${existing.id}>`);
      }
      if (old.status === 'closing') closeRecord(db, old);
      else db.prepare("UPDATE tickets SET status='stale' WHERE id=? AND status=?").run(old.id, old.status);
    } else if (old) {
      const recovered = await recoverTicket(db, old, await guild.channels.fetch());
      return i.editReply(recovered ? `📌 Bạn đã có ticket: <#${recovered.id}>` :
        '⏳ Discord chưa xác nhận yêu cầu tạo ticket trước. Bot sẽ kiểm tra lại. Hãy báo quản trị nếu trạng thái kéo dài.');
    }

    const bot = await guild.members.fetchMe();
    const botAccess = [...MEMBER_ACCESS, P.ManageChannels];
    if (!bot.permissions.has(botAccess)) {
      throw new TicketError('Bot cần Manage Channels, View Channel, Send Messages và Read Message History để tạo ticket.');
    }
    const categoryId = get(db, guild.id, 'ticket_category');
    const category = categoryId ? await fetchGuildChannel(guild, categoryId) : null;
    if (category && (category.type !== ChannelType.GuildCategory || !category.permissionsFor(bot)?.has([P.ViewChannel, P.ManageChannels]))) {
      throw new TicketError('Danh mục ticket sai loại hoặc bot thiếu quyền. Hãy kiểm tra /config ticket.');
    }
    const memberAccess = bot.permissions.has(P.AttachFiles) ? [...MEMBER_ACCESS, P.AttachFiles] : MEMBER_ACCESS;
    const overwrites = [
      {id: guild.id, type: OverwriteType.Role, deny: [P.ViewChannel]},
      {id: i.user.id, type: OverwriteType.Member, allow: memberAccess},
      {id: bot.id, type: OverwriteType.Member, allow: botAccess}
    ];
    const staff = staffRoleId(db, guild);
    const role = guild.roles.cache.get(staff);
    if (role && !role.managed) overwrites.push({id: staff, type: OverwriteType.Role, allow: MEMBER_ACCESS});

    const reserved = db.prepare(`INSERT INTO tickets(guild_id,owner_id,status,created_at) VALUES(?,?,'pending',?)
      ON CONFLICT(guild_id,owner_id) WHERE status IN ('open','pending','closing') DO NOTHING`)
      .run(guild.id, i.user.id, Date.now());
    if (!reserved.changes) return i.editReply('⏳ Yêu cầu đang được xử lý. Hãy thử lại sau.');
    const ticket = ticketRow(db, Number(reserved.lastInsertRowid));
    let created;
    try {
      created = await createGuildChannelOnce(guild, {
        name: `ticket-${i.user.id.slice(-8)}`, type: ChannelType.GuildText, topic: topicFor(ticket),
        parent: category?.id, permissionOverwrites: overwrites, reason: 'After Hours — tạo ticket'
      });
    } catch (error) {
      if (definitiveCreateFailure(error)) {
        db.prepare("UPDATE tickets SET status='failed' WHERE id=? AND status='pending'").run(ticket.id);
        throw error;
      }
      log('WARN', 'Chưa xác minh tạo ticket', error);
      return i.editReply('⚠️ Discord chưa xác nhận tạo ticket. Bot giữ yêu cầu để kiểm tra lại.');
    }
    if (!created?.id || !linkTicket(db, ticket, created.id)) {
      throw new TicketError('Chưa lưu được liên kết ticket. Bot sẽ kiểm tra lại kênh đã tạo.');
    }

    audit(db, guild.id, i.user.id, 'ticket.open', created.id);
    try {
      const channel = await fetchGuildChannel(guild, created.id);
      await channel?.send({
        content: `<@${i.user.id}> Vui lòng mô tả vấn đề cần hỗ trợ. Khi xong, chọn **Đóng ticket** hoặc dùng /ticket close.`,
        allowedMentions: {users: [i.user.id]},
        components: [new ActionRowBuilder().addComponents(button('afterhours_ticket_close', 'Đóng ticket', ButtonStyle.Danger))]
      });
    } catch (error) {
      log('WARN', 'Đã tạo ticket nhưng chưa gửi được lời mở', error);
    }
    return i.editReply(`✅ Đã tạo ticket: <#${created.id}>`);
  } catch (error) {
    if (!(error instanceof TicketError)) log('WARN', 'Không thể xác minh hoặc tạo ticket', error);
    return i.editReply(error instanceof TicketError ? error.message : '⚠️ Không thể xác minh hoặc tạo ticket. Hãy kiểm tra quyền bot và thử lại.');
  } finally {
    activeCreates.delete(key);
  }
}

function confirmationKey(i, ticketId) {
  return `${i.guildId}:${i.channelId}:${ticketId}:${i.user.id}`;
}

async function requestClose(i, db) {
  const ticket = ticketForChannel(db, i.channelId, i.guildId);
  if (ticket?.status !== 'open' || busyTickets.has(ticket.id)) return i.reply(ephemeral('Ticket chưa mở hoặc đang được xử lý.'));
  await i.deferReply({flags: MessageFlags.Ephemeral});
  try {
    await ticketAccess(i, db, ticket);
    if (ticketRow(db, ticket.id)?.status !== 'open') return i.editReply('Ticket đã chuyển trạng thái.');
    const now = Date.now();
    for (const [key, entry] of confirmations) if (entry.expires < now) confirmations.delete(key);
    if (confirmations.size >= 1024) confirmations.delete(confirmations.keys().next().value);
    const nonce = randomUUID();
    confirmations.set(confirmationKey(i, ticket.id), {nonce, expires: now + 180000});
    const controls = new ActionRowBuilder().addComponents(
      button(`ticket:confirm:${ticket.id}:${nonce}`, 'Xác nhận đóng', ButtonStyle.Danger),
      button(`ticket:cancel:${ticket.id}:${nonce}`, 'Hủy', ButtonStyle.Secondary));
    return i.editReply({content: 'Bạn có chắc muốn đóng ticket?', components: [controls]});
  } catch (error) {
    return i.editReply(error instanceof TicketError ? error.message : 'Không xác minh được quyền đóng ticket. Hãy thử lại.');
  }
}

function rollbackClose(db, ticketId, status) {
  db.prepare(`UPDATE tickets SET status='open', closed_by=NULL,
    transcript_status=COALESCE(?,transcript_status) WHERE id=? AND status='closing'`).run(status, ticketId);
}

async function doClose(i, db, ticket) {
  if (ticket?.status !== 'open' || busyTickets.has(ticket.id)) return i.reply(ephemeral('Ticket đã được xử lý hoặc đang đóng.'));
  busyTickets.add(ticket.id);
  let closing = false;
  let deleteAttempted = false;
  let channelDeleted = false;
  try {
    await i.deferReply({flags: MessageFlags.Ephemeral});
    const {channel, actor} = await ticketAccess(i, db, ticket);
    const bot = await i.guild.members.fetchMe();
    if (!channel.permissionsFor(bot)?.has([P.ViewChannel, P.ManageChannels])) {
      throw new TicketError('Bot cần View Channel và Manage Channels để đóng ticket.');
    }
    const required = get(db, i.guildId, 'ticket_transcript') === 'true';
    closing = Boolean(db.prepare(`UPDATE tickets SET status='closing', closed_by=?, transcript_required=?,
      transcript_status=?, transcript_count=NULL, transcript_path=NULL WHERE id=? AND status='open'`)
      .run(actor.id, Number(required), required ? 'pending' : 'disabled', ticket.id).changes);
    if (!closing) return i.editReply('Ticket đã chuyển trạng thái.');
    if (required) {
      const saved = await saveTranscript(i.client, channel, bot, ticket.id);
      const result = db.prepare("UPDATE tickets SET transcript_path=?, transcript_status=?, transcript_count=? WHERE id=? AND status='closing'")
        .run(saved.name, saved.status, saved.count, ticket.id);
      if (!result.changes) throw new TicketError('Ticket đã đổi trạng thái trong khi lưu transcript.');
    }

    const {channel: latest} = await ticketAccess(i, db, ticket);
    if (!latest.permissionsFor(bot)?.has([P.ViewChannel, P.ManageChannels])) {
      throw new TicketError('Bot đã mất View Channel hoặc Manage Channels. Ticket vẫn mở.');
    }
    const current = ticketRow(db, ticket.id);
    if (current?.status !== 'closing' || current.closed_by !== actor.id) throw new TicketError('Ticket đã đổi trạng thái.');
    if (required && (!['complete', 'limited'].includes(current.transcript_status) || !readTranscript(ticket.id, current.transcript_path))) {
      throw new TranscriptError('Không xác minh được transcript đã lưu. Ticket vẫn mở.', 'missing');
    }
    deleteAttempted = true;
    try {
      await latest.delete(`After Hours — ticket đóng bởi ${actor.id}`);
      channelDeleted = true;
    } catch (error) {
      if (!unknownChannel(error)) throw error;
      channelDeleted = true;
    }
    closeRecord(db, ticketRow(db, ticket.id));
    audit(db, i.guildId, actor.id, 'ticket.close', String(ticket.id));
    return i.editReply('✅ Đã đóng ticket.').catch(() => {});
  } catch (error) {
    let message = error instanceof TicketError || error instanceof TranscriptError ?
      error.message : 'Không thể đóng ticket. Hãy kiểm tra quyền bot rồi thử lại.';
    if (closing && !deleteAttempted) {
      let status = null;
      if (error instanceof TranscriptError) status = error.status;
      else if (ticketRow(db, ticket.id).transcript_status === 'pending') status = 'failed';
      rollbackClose(db, ticket.id, status);
    } else if (closing && !channelDeleted) {
      try {
        if (await fetchGuildChannel(i.guild, ticket.channel_id)) {
          rollbackClose(db, ticket.id, null);
          message = 'Discord chưa xóa được kênh. Ticket đã mở lại. Hãy kiểm tra quyền bot rồi thử lại.';
        } else {
          channelDeleted = true;
          closeRecord(db, ticketRow(db, ticket.id));
          message = '✅ Đã xác minh kênh ticket đã đóng.';
        }
      } catch {
        message = 'Discord chưa xác nhận kết quả xóa kênh. Bot giữ ticket ở trạng thái đang đóng để kiểm tra lại.';
      }
    } else if (channelDeleted) {
      message = 'Kênh đã được xóa. Bot sẽ kiểm tra lại trạng thái ticket.';
    }
    if (!(error instanceof TicketError) && !(error instanceof TranscriptError)) log('WARN', 'Đóng ticket chưa hoàn tất', error);
    return i.editReply(message).catch(() => {});
  } finally {
    busyTickets.delete(ticket.id);
  }
}

async function modifyMember(i, db, add) {
  const ticket = ticketForChannel(db, i.channelId, i.guildId);
  if (ticket?.status !== 'open' || busyTickets.has(ticket.id)) return i.reply(ephemeral('Ticket chưa mở hoặc đang được xử lý.'));
  busyTickets.add(ticket.id);
  try {
    await i.deferReply({flags: MessageFlags.Ephemeral});
    const {channel, staff} = await ticketAccess(i, db, ticket);
    const user = i.options.getUser('user', true);
    if (user.bot || [ticket.owner_id, i.guild.ownerId, i.client.user.id].includes(user.id)) {
      throw new TicketError('Quyền của chủ ticket, chủ server và bot được bảo vệ.');
    }
    const target = await i.guild.members.fetch({user: user.id, force: true});
    if (isStaff(target, i.guild, staff) || isManager(target.permissions) || isManager(channel.permissionsFor(target))) {
      throw new TicketError('Quyền của Staff và quản trị viên được bảo vệ.');
    }
    const bot = await i.guild.members.fetchMe();
    if (!channel.permissionsFor(bot)?.has([...MEMBER_ACCESS, P.ManageRoles])) {
      throw new TicketError('Bot cần Manage Roles, View Channel, Send Messages và Read Message History để chỉnh quyền ticket.');
    }
    await channel.permissionOverwrites.edit(target.id, {ViewChannel: add, SendMessages: add, ReadMessageHistory: add},
      {type: OverwriteType.Member});
    audit(db, i.guildId, i.user.id, add ? 'ticket.add' : 'ticket.remove', target.id);
    return i.editReply(add ? '✅ Đã thêm người vào ticket.' : '✅ Đã gỡ người khỏi ticket.');
  } catch (error) {
    if (error?.code === RESTJSONErrorCodes.UnknownMember) return i.editReply('Thành viên không còn trong server.');
    if (!(error instanceof TicketError)) log('WARN', 'Không thể xác minh hoặc chỉnh quyền ticket', error);
    return i.editReply(error instanceof TicketError ? error.message : 'Không xác minh hoặc chỉnh được quyền ticket. Hãy thử lại.');
  } finally {
    busyTickets.delete(ticket.id);
  }
}

async function handleCommand(i, db) {
  if (i.commandName === 'ticketpanel') return setup(i);
  if (i.commandName === 'close') return requestClose(i, db);
  const sub = i.options.getSubcommand();
  if (sub === 'setup') return setup(i);
  if (sub === 'close') return requestClose(i, db);
  if (sub === 'add' || sub === 'remove') return modifyMember(i, db, sub === 'add');
}

async function handleButton(i, db) {
  const id = i.customId;
  if (id === 'afterhours_ticket_open') {
    await create(i, db);
  } else if (id === 'afterhours_ticket_close') {
    await requestClose(i, db);
  } else if (id.startsWith('ticket:confirm:') || id.startsWith('ticket:cancel:')) {
    const [, action, ticketId, nonce] = id.split(':');
    const key = confirmationKey(i, ticketId);
    const entry = confirmations.get(key);
    if (!entry || entry.nonce !== nonce || entry.expires < Date.now()) {
      await i.reply(ephemeral('Xác nhận đã hết hạn. Hãy mở lại bằng /ticket close.'));
      return true;
    }
    confirmations.delete(key);
    if (action === 'cancel') await i.update({content: 'Đã hủy thao tác.', components: [], embeds: []});
    else {
      const ticket = ticketForChannel(db, i.channelId, i.guildId);
      await doClose(i, db, ticket?.id === Number(ticketId) ? ticket : null);
    }
  } else return false;
  return true;
}

async function reconcile(client, db, {includeOpen = true} = {}) {
  const rows = db.prepare(`SELECT * FROM tickets WHERE status IN (${includeOpen ? "'open','pending','closing'" : "'pending','closing'"})`).all();
  const channelLists = new Map();
  for (let ticket of rows) {
    const guild = client.guilds.cache.get(ticket.guild_id);
    const key = `${ticket.guild_id}:${ticket.owner_id}`;
    if (!guild?.available || busyTickets.has(ticket.id) || activeCreates.has(key)) continue;
    const ticketId = ticket.id;
    busyTickets.add(ticketId);
    try {
      ticket = ticketRow(db, ticketId);
      if (!ticket || !['pending', 'closing', ...(includeOpen ? ['open'] : [])].includes(ticket.status)) continue;
      if (!ticket.channel_id && ticket.status === 'pending') {
        if (!channelLists.has(guild.id)) channelLists.set(guild.id, guild.channels.fetch());
        recoverTicket(db, ticket, await channelLists.get(guild.id));
      } else if (ticket.channel_id) {
        const channel = await fetchGuildChannel(guild, ticket.channel_id);
        if (!channel) {
          if (ticket.status === 'closing') closeRecord(db, ticket);
          else db.prepare("UPDATE tickets SET status='stale' WHERE id=? AND status=?").run(ticket.id, ticket.status);
        } else if (ticket.status === 'closing' && linkedTicketChannel(channel, ticket)) {
          rollbackClose(db, ticket.id, ticket.transcript_status === 'pending' ? 'failed' : null);
        }
      }
    } catch (error) {
      log('WARN', 'Chưa xác minh ticket khi phục hồi', error);
    } finally {
      busyTickets.delete(ticketId);
    }
  }
}

module.exports = {handleCommand, handleButton, reconcile, isTicketChannel, create, requestClose, ticketForChannel};
