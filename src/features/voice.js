const {randomUUID} = require('node:crypto');
const {ChannelType, MessageFlags, OverwriteType, PermissionFlagsBits: P, RESTJSONErrorCodes} = require('discord.js');
const {ephemeral, embed, safeName, canAccessRoom} = require('../utils');
const {get} = require('./settings');
const {audit} = require('../db');
const {log} = require('../logger');
const {createGuildChannelOnce, definitiveCreateFailure, fetchGuildChannel, unknownChannel, overwriteValue} = require('../managed-channels');

const operations = new Map();
const OWNER_FLAGS = ['ViewChannel', 'Connect', 'Speak', 'Stream'];
const OWNER_ACCESS = OWNER_FLAGS.map(flag => P[flag]);
const EMPTY_GRACE = 30000;

class VoiceError extends Error {}

async function serialize(guildId, action) {
  const previous = operations.get(guildId);
  const current = (previous?.catch(() => {}) || Promise.resolve()).then(action);
  operations.set(guildId, current);
  try { return await current; }
  finally { if (operations.get(guildId) === current) operations.delete(guildId); }
}

function roomFor(db, guildId, channelId) {
  return db.prepare('SELECT * FROM voice_rooms WHERE channel_id=? AND guild_id=?').get(channelId, guildId);
}

function requests(db, guildId, memberId) {
  return db.prepare('SELECT * FROM voice_room_requests WHERE guild_id=? AND owner_id=?').get(guildId, memberId);
}

function ownedElsewhere(db, guildId, memberId, channelId) {
  return db.prepare(`SELECT 1 FROM voice_rooms WHERE guild_id=? AND channel_id<>?
    AND (owner_id=? OR json_extract(owner_change,'$.to')=?)`).get(guildId, channelId, memberId, memberId) ||
    requests(db, guildId, memberId);
}

function matchesRoom(channel, room, lobby) {
  return channel?.guildId === room.guild_id && channel.type === ChannelType.GuildVoice && channel.id !== lobby;
}

function requirePermissions(channel, member, permissions, message) {
  if (!channel.permissionsFor(member)?.has(permissions)) throw new VoiceError(message);
}

function requireOverwritePermissions(channel, bot, bits) {
  const message = 'Bot cần View Channel, Manage Roles và quyền tương ứng trong server hoặc danh mục để sửa overwrite.';
  requirePermissions(channel, bot, [P.ViewChannel, P.ManageRoles], message);
  const parent = channel.parent?.permissionsFor(bot);
  const botOverride = channel.permissionOverwrites.cache.get(bot.id);
  if (!botOverride?.allow.has(P.ManageRoles, false) && bits.some(flag => !bot.permissions.has(flag) && !parent?.has(flag))) {
    throw new VoiceError(message);
  }
}

function channelOf(guild, id) {
  return guild.voiceStates?.cache.get(id)?.channelId;
}

function occupantIds(guild, channelId) {
  return [...guild.voiceStates.cache].filter(([, state]) => state.channelId === channelId).map(([id]) => id);
}

function deleteRoomRecord(db, room) {
  db.prepare('DELETE FROM voice_rooms WHERE channel_id=? AND guild_id=?').run(room.channel_id, room.guild_id);
}

async function deleteEmptyRoom(db, guild, room, channel, {immediate = false} = {}) {
  if (!matchesRoom(channel, room, get(db, guild.id, 'voice_lobby')) || occupantIds(guild, channel.id).length ||
      (!immediate && Date.now() - room.created_at < EMPTY_GRACE) || guild.available === false) return false;
  const bot = await guild.members.fetchMe();
  requirePermissions(channel, bot, [P.ViewChannel, P.ManageChannels], 'Bot cần View Channel và Manage Channels để dọn phòng.');
  if (!roomFor(db, guild.id, channel.id) || occupantIds(guild, channel.id).length ||
      !matchesRoom(channel, room, get(db, guild.id, 'voice_lobby')) || guild.available === false) return false;
  try {
    await channel.delete('After Hours — phòng tạm đã trống');
  } catch (error) {
    if (!unknownChannel(error)) throw error;
  }
  deleteRoomRecord(db, room);
  audit(db, guild.id, room.owner_id, 'voice.delete', channel.id);
  return true;
}

function snapshot(channel, id) {
  const overwrite = channel.permissionOverwrites.cache.get(id);
  return Object.fromEntries(OWNER_FLAGS.map(flag => [flag, overwriteValue(overwrite, P[flag])]));
}

function unfixedOwnerBaseline(current) {
  return Object.fromEntries(OWNER_FLAGS.map(flag => [flag, current[flag] === 1 ? -1 : current[flag]]));
}

async function writeOwnerBits(channel, memberId, values) {
  const current = snapshot(channel, memberId);
  const entries = OWNER_FLAGS.filter(flag => values[flag] !== current[flag]);
  if (!entries.length) return;
  await channel.permissionOverwrites.edit(memberId, Object.fromEntries(entries.map(flag => [
    flag, values[flag] === -1 ? null : Boolean(values[flag])
  ])), {type: OverwriteType.Member, reason: 'After Hours — cập nhật quyền chủ phòng'});
}

function eligible(db, guild, channel, member) {
  return member?.user && !member.user.bot && channelOf(guild, member.id) === channel.id &&
    !ownedElsewhere(db, channel.guildId, member.id, channel.id);
}

async function finishOwnerChange(db, guild, channel, room) {
  const change = JSON.parse(room.owner_change);
  const ownerRow = () => roomFor(db, guild.id, channel.id);
  let target;
  try { target = await guild.members.fetch({user: change.to, force: true}); }
  catch (error) {
    if (error?.code !== RESTJSONErrorCodes.UnknownMember) throw error;
  }
  const targetIsEligible = () => eligible(db, guild, channel, target);
  const ownerHasReturned = () => change.requireAbsent && channelOf(guild, room.owner_id) === channel.id;
  const bot = await guild.members.fetchMe();
  requireOverwritePermissions(channel, bot, OWNER_ACCESS);
  if (!matchesRoom(channel, room, get(db, guild.id, 'voice_lobby'))) throw new VoiceError('Đây không còn là phòng tạm hợp lệ.');

  async function rollback() {
    change.rollback = true;
    db.prepare('UPDATE voice_rooms SET owner_change=? WHERE channel_id=? AND guild_id=?')
      .run(JSON.stringify(change), channel.id, guild.id);
    await writeOwnerBits(channel, room.owner_id, change.fromBefore);
    await writeOwnerBits(channel, change.to, change.toBefore);
    db.prepare('UPDATE voice_rooms SET owner_change=NULL WHERE channel_id=? AND guild_id=?').run(channel.id, guild.id);
    return false;
  }

  if (change.rollback || !targetIsEligible() || ownerHasReturned()) return rollback();

  const granted = Object.fromEntries(OWNER_FLAGS.map(flag => [flag, 1]));
  await writeOwnerBits(channel, change.to, granted);
  // A Channel Update can replace the cached overwrite data while the first PUT is in flight.
  const updated = await fetchGuildChannel(guild, channel.id);
  if (!matchesRoom(updated, room, get(db, guild.id, 'voice_lobby'))) throw new VoiceError('Kênh Voice đã thay đổi.');
  channel = updated;
  if (!targetIsEligible() || ownerHasReturned()) return rollback();
  await writeOwnerBits(channel, room.owner_id, change.fromRestore);
  const finalChannel = await fetchGuildChannel(guild, channel.id);
  if (!matchesRoom(finalChannel, room, get(db, guild.id, 'voice_lobby'))) throw new VoiceError('Kênh Voice đã thay đổi.');
  channel = finalChannel;
  if (!targetIsEligible() || ownerHasReturned()) return rollback();
  const appliedTarget = snapshot(channel, change.to);
  const appliedPrevious = snapshot(channel, room.owner_id);
  if (OWNER_FLAGS.some(flag => appliedTarget[flag] !== granted[flag] || appliedPrevious[flag] !== change.fromRestore[flag])) {
    throw new VoiceError('Discord chưa xác nhận đủ quyền của chủ phòng mới. Bot sẽ kiểm tra lại.');
  }
  if (ownerRow()?.owner_id !== room.owner_id) throw new VoiceError('Chủ phòng đã thay đổi.');
  const result = db.prepare(`UPDATE voice_rooms SET owner_id=?,owner_baseline=?,owner_change=NULL
    WHERE channel_id=? AND guild_id=? AND owner_id=?`)
    .run(change.to, JSON.stringify(change.toBefore), channel.id, guild.id, room.owner_id);
  if (result.changes) audit(db, guild.id, change.actor || change.to, 'voice.owner', `${channel.id}:${change.to}`);
  return Boolean(result.changes);
}

async function changeOwner(db, guild, channel, room, member, actor, requireAbsent) {
  if (!eligible(db, guild, channel, member) || member.id === room.owner_id) throw new VoiceError('Người nhận phải ở trong phòng và chưa có phòng tạm khác.');
  if (requireAbsent && channelOf(guild, room.owner_id) === channel.id) throw new VoiceError('Chủ phòng vẫn đang ở trong phòng.');
  const bot = await guild.members.fetchMe();
  requireOverwritePermissions(channel, bot, OWNER_ACCESS);
  const fromBefore = snapshot(channel, room.owner_id);
  const change = {
    actor, to: member.id, requireAbsent, fromBefore, toBefore: snapshot(channel, member.id),
    fromRestore: room.owner_baseline ? JSON.parse(room.owner_baseline) : unfixedOwnerBaseline(fromBefore)
  };
  const result = db.prepare(`UPDATE voice_rooms SET owner_change=?
    WHERE channel_id=? AND guild_id=? AND owner_id=? AND owner_change IS NULL
    AND NOT EXISTS (SELECT 1 FROM voice_rooms WHERE guild_id=? AND channel_id<>?
      AND (owner_id=? OR json_extract(owner_change,'$.to')=?))
    AND NOT EXISTS (SELECT 1 FROM voice_room_requests WHERE guild_id=? AND owner_id=?)`)
    .run(JSON.stringify(change), channel.id, guild.id, room.owner_id, guild.id, channel.id, member.id, member.id, guild.id, member.id);
  if (!result.changes) throw new VoiceError('Quyền sở hữu phòng đang được cập nhật.');
  return finishOwnerChange(db, guild, channel, roomFor(db, guild.id, channel.id));
}

async function finishLock(db, guild, channel, room) {
  const bot = await guild.members.fetchMe();
  requireOverwritePermissions(channel, bot, [P.Connect]);
  if (!matchesRoom(channel, room, get(db, guild.id, 'voice_lobby'))) throw new VoiceError('Đây không còn là phòng tạm hợp lệ.');
  const locking = room.lock_pending === 'lock';
  const restore = room.lock_previous;
  await channel.permissionOverwrites.edit(guild.id, {
    Connect: locking ? false : (restore === -1 ? null : Boolean(restore))
  }, {type: OverwriteType.Role, reason: 'After Hours — cập nhật khóa Voice'});
  db.prepare('UPDATE voice_rooms SET lock_previous=?, lock_pending=NULL WHERE channel_id=? AND guild_id=?')
    .run(locking ? restore : null, channel.id, guild.id);
}

async function reconcileRoom(db, guild, channelId) {
  let room = roomFor(db, guild.id, channelId);
  if (!room || guild.available === false || channelId === get(db, guild.id, 'voice_lobby')) return;
  const channel = await fetchGuildChannel(guild, channelId);
  if (!channel) {
    deleteRoomRecord(db, room);
    return;
  }
  if (!matchesRoom(channel, room, get(db, guild.id, 'voice_lobby'))) return;
  if (!occupantIds(guild, channel.id).length) {
    await deleteEmptyRoom(db, guild, room, channel);
    return;
  }

  if (room.lock_pending) await finishLock(db, guild, channel, room);
  if (room.owner_change) {
    await finishOwnerChange(db, guild, channel, room);
    room = roomFor(db, guild.id, channelId);
  }
  if (channelOf(guild, room.owner_id) !== channel.id) {
    for (const id of occupantIds(guild, channel.id)) {
      let member;
      try {
        member = channel.members.get(id) || await guild.members.fetch({user: id, force: true});
      } catch (error) {
        if (error?.code === RESTJSONErrorCodes.UnknownMember) continue;
        throw error;
      }
      if (eligible(db, guild, channel, member)) {
        await changeOwner(db, guild, channel, room, member, null, true);
        break;
      }
    }
  }
}

function linkRoom(db, request, channelId) {
  db.exec('BEGIN IMMEDIATE');
  try {
    if (requests(db, request.guild_id, request.owner_id)?.marker !== request.marker) {
      throw new VoiceError('Yêu cầu tạo phòng đã chuyển trạng thái.');
    }
    db.prepare(`INSERT INTO voice_rooms(channel_id,guild_id,owner_id,created_at,owner_baseline) VALUES(?,?,?,?,?)`)
      .run(channelId, request.guild_id, request.owner_id, Date.now(),
        JSON.stringify(Object.fromEntries(OWNER_FLAGS.map(flag => [flag, -1]))));
    db.prepare('DELETE FROM voice_room_requests WHERE guild_id=? AND owner_id=? AND marker=?')
      .run(request.guild_id, request.owner_id, request.marker);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return roomFor(db, request.guild_id, channelId);
}

async function nameRoom(channel, displayName) {
  try { await channel.setName(displayName); }
  catch (error) { log('WARN', 'Đã lưu phòng tạm nhưng chưa đổi được tên', error); }
}

function findPendingRoom(db, guild, request, channels) {
  const candidates = [...channels.values()].filter(channel =>
    channel.name === request.marker &&
    matchesRoom(channel, {guild_id: guild.id}, get(db, guild.id, 'voice_lobby')) &&
    !roomFor(db, guild.id, channel.id));
  return candidates.length === 1 ? candidates[0] : null;
}

async function moveFromLobby(guild, member, lobbyId, channel) {
  if (channelOf(guild, member.id) !== lobbyId) return false;
  const bot = await guild.members.fetchMe();
  requirePermissions(channel, bot, [P.ViewChannel, P.Connect, P.MoveMembers],
    'Bot cần View Channel, Connect và Move Members để chuyển thành viên.');
  if (channelOf(guild, member.id) !== lobbyId) return false;
  await member.voice.setChannel(channel);
  return true;
}

async function moveOrClean(db, guild, member, lobbyId, room, channel) {
  try {
    const moved = await moveFromLobby(guild, member, lobbyId, channel);
    if (moved) return channel.id;
  } catch (error) {
    if (!(error instanceof VoiceError) && !definitiveCreateFailure(error)) throw error;
    await deleteEmptyRoom(db, guild, room, channel, {immediate: true});
    throw error;
  }
  await deleteEmptyRoom(db, guild, room, channel, {immediate: true});
  return null;
}

async function joinLobby(db, guild, memberId, lobbyId) {
  if (channelOf(guild, memberId) !== lobbyId) return null;
  const member = await guild.members.fetch({user: memberId, force: true});
  if (member.user.bot || channelOf(guild, memberId) !== lobbyId) return null;

  const pending = requests(db, guild.id, memberId);
  if (pending) {
    const recovered = findPendingRoom(db, guild, pending, await guild.channels.fetch());
    if (!recovered) return null;
    const room = linkRoom(db, pending, recovered.id);
    const destination = await moveOrClean(db, guild, member, lobbyId, room, recovered);
    if (destination) await nameRoom(recovered, pending.display_name);
    return destination;
  }

  for (const room of db.prepare('SELECT * FROM voice_rooms WHERE guild_id=? AND owner_id=? ORDER BY created_at').all(guild.id, memberId)) {
    const channel = await fetchGuildChannel(guild, room.channel_id);
    if (!channel) {
      deleteRoomRecord(db, room);
      continue;
    }
    if (!matchesRoom(channel, room, lobbyId) || room.owner_change) return null;
    return (await moveFromLobby(guild, member, lobbyId, channel)) ? channel.id : null;
  }

  const lobby = await fetchGuildChannel(guild, lobbyId);
  if (lobby?.type !== ChannelType.GuildVoice || channelOf(guild, memberId) !== lobbyId) return null;
  const bot = await guild.members.fetchMe();
  if (!bot.permissions.has([P.ManageChannels, P.MoveMembers, ...OWNER_ACCESS])) {
    throw new VoiceError('Bot thiếu Manage Channels, Move Members hoặc quyền Voice để tạo phòng.');
  }
  if (get(db, guild.id, 'voice_lobby') !== lobbyId || channelOf(guild, memberId) !== lobbyId) return null;
  const name = `🌙 ${safeName(member.displayName).slice(0, 60)}`;
  const marker = `ah-voice-${randomUUID()}`;
  const reserved = db.prepare(`INSERT INTO voice_room_requests(guild_id,owner_id,marker,display_name,created_at)
    SELECT ?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM voice_rooms WHERE guild_id=?
      AND (owner_id=? OR json_extract(owner_change,'$.to')=?))
    ON CONFLICT(guild_id,owner_id) DO NOTHING`).run(guild.id, memberId, marker, name, Date.now(), guild.id, memberId, memberId);
  if (!reserved.changes) return null;
  const request = requests(db, guild.id, memberId);
  let created;
  try {
    created = await createGuildChannelOnce(guild, {
      name: marker, type: ChannelType.GuildVoice, parent: lobby.parentId || undefined,
      permissionOverwrites: [
        {id: guild.id, type: OverwriteType.Role, allow: [P.ViewChannel, P.Connect]},
        {id: memberId, type: OverwriteType.Member, allow: OWNER_ACCESS},
        {id: bot.id, type: OverwriteType.Member, allow: [P.ViewChannel, P.Connect]}
      ],
      reason: 'After Hours — tạo phòng Voice tạm'
    });
  } catch (error) {
    if (definitiveCreateFailure(error)) {
      db.prepare('DELETE FROM voice_room_requests WHERE guild_id=? AND owner_id=? AND marker=?').run(guild.id, memberId, marker);
    }
    throw error;
  }
  if (!created?.id) return null;
  const room = linkRoom(db, request, created.id);
  const channel = await fetchGuildChannel(guild, created.id);
  if (!matchesRoom(channel, room, get(db, guild.id, 'voice_lobby'))) return null;
  audit(db, guild.id, memberId, 'voice.create', channel.id);
  const destination = await moveOrClean(db, guild, member, lobbyId, room, channel);
  if (destination) await nameRoom(channel, name);
  return destination;
}

async function onVoiceUpdate(oldState, newState, db) {
  const guild = newState.guild;
  if (newState.channelId === oldState.channelId || guild.available === false) return;
  await serialize(guild.id, async () => {
    const lobby = get(db, guild.id, 'voice_lobby');
    let destination;
    try {
      if (lobby && newState.channelId === lobby && !newState.member?.user?.bot) {
        destination = await joinLobby(db, guild, newState.id, lobby);
      }
    } catch (error) {
      log('WARN', 'Chưa hoàn tất chuyển thành viên từ Lobby', error);
    } finally {
      if (oldState.channelId && oldState.channelId !== destination) await reconcileRoom(db, guild, oldState.channelId);
    }
  });
}

async function roomCommand(i, db, sub, channelId) {
  const guild = i.guild;
  let room = roomFor(db, guild.id, channelId);
  if (guild.available === false || channelOf(guild, i.user.id) !== channelId || !room ||
      channelId === get(db, guild.id, 'voice_lobby')) {
    throw new VoiceError('Bạn cần ở trong phòng tạm do After Hours quản lý.');
  }
  let channel = await fetchGuildChannel(guild, channelId);
  if (!matchesRoom(channel, room, get(db, guild.id, 'voice_lobby'))) throw new VoiceError('Phòng Voice không còn khả dụng.');
  const actor = await guild.members.fetch({user: i.user.id, force: true});
  if (!actor || actor.user.bot) throw new VoiceError('Bạn cần ở trong phòng Voice để thao tác.');
  if (sub === 'info') {
    return {embeds: [embed('🔊 Phòng Voice', `Kênh: <#${channel.id}>\nChủ phòng: <@${room.owner_id}>\nThành viên: ${occupantIds(guild, channel.id).length}\nGiới hạn: ${channel.userLimit || 'Không giới hạn'}\nTạo lúc: <t:${Math.floor(room.created_at / 1000)}:R>`)]};
  }
  if (room.owner_change) {
    await finishOwnerChange(db, guild, channel, room);
    room = roomFor(db, guild.id, channelId);
    channel = await fetchGuildChannel(guild, channelId);
    if (!matchesRoom(channel, room, get(db, guild.id, 'voice_lobby')) || channelOf(guild, actor.id) !== channelId) {
      throw new VoiceError('Phòng hoặc vị trí Voice đã thay đổi.');
    }
  }
  const liveActor = actor;
  if (channelOf(guild, liveActor.id) !== channelId) throw new VoiceError('Bạn đã rời phòng Voice.');
  if (sub !== 'claim' && !canAccessRoom({user: i.user, memberPermissions: channel.permissionsFor(liveActor)}, room)) {
    throw new VoiceError('Chỉ chủ phòng hoặc người có Manage Channels mới chỉnh được.');
  }

  if (sub === 'claim' || sub === 'transfer') {
    const targetId = sub === 'claim' ? liveActor.id : i.options.getUser('user', true).id;
    if (channelOf(guild, targetId) !== channelId) throw new VoiceError('Người nhận phải ở trong phòng và chưa có phòng tạm khác.');
    const target = sub === 'claim' ? liveActor : await guild.members.fetch({user: targetId, force: true});
    if (!await changeOwner(db, guild, channel, room, target, liveActor.id, sub === 'claim')) {
      throw new VoiceError('Điều kiện đổi chủ phòng đã thay đổi. Hãy thử lại.');
    }
    return `✅ Chủ phòng mới: <@${target.id}>.`;
  }

  const bot = await guild.members.fetchMe();
  if (channelOf(guild, actor.id) !== channelId) throw new VoiceError('Bạn đã rời phòng Voice.');
  if (sub === 'lock' || sub === 'unlock') {
    requireOverwritePermissions(channel, bot, [P.Connect]);
    if (room.lock_pending) {
      await finishLock(db, guild, channel, room);
      room = roomFor(db, guild.id, channelId);
      channel = await fetchGuildChannel(guild, channelId);
      if (!matchesRoom(channel, room, get(db, guild.id, 'voice_lobby')) || channelOf(guild, actor.id) !== channelId) {
        throw new VoiceError('Phòng hoặc vị trí Voice đã thay đổi.');
      }
    }
    if (sub === 'lock' && room.lock_previous !== null) return 'Phòng đã khóa.';
    if (sub === 'unlock' && room.lock_previous === null) throw new VoiceError('Chưa có quyền Connect gốc đã lưu. Với khóa từ bản cũ, quản trị viên cần kiểm tra overwrite của @everyone.');
    const baseline = sub === 'lock' ? overwriteValue(channel.permissionOverwrites.cache.get(guild.id), P.Connect) : room.lock_previous;
    db.prepare('UPDATE voice_rooms SET lock_previous=?,lock_pending=? WHERE channel_id=? AND guild_id=?')
      .run(baseline, sub, channel.id, guild.id);
    await finishLock(db, guild, channel, roomFor(db, guild.id, channel.id));
  } else if (sub === 'kick') {
    requirePermissions(channel, bot, [P.ViewChannel, P.MoveMembers], 'Bot cần View Channel và Move Members.');
    const targetId = i.options.getUser('user', true).id;
    if (channelOf(guild, targetId) !== channelId) throw new VoiceError('Thành viên không ở phòng này.');
    const target = await guild.members.fetch({user: targetId, force: true});
    if (channelOf(guild, targetId) !== channelId || channelOf(guild, actor.id) !== channelId) throw new VoiceError('Vị trí Voice đã thay đổi.');
    if (target.user.bot || [room.owner_id, guild.ownerId].includes(target.id) || target.permissions.has(P.Administrator)) {
      throw new VoiceError('Không thể kick chủ phòng, quản trị viên hoặc bot.');
    }
    await target.voice.disconnect('Chủ phòng yêu cầu');
  } else {
    requirePermissions(channel, bot, [P.ViewChannel, P.ManageChannels], 'Bot cần View Channel và Manage Channels.');
    if (sub === 'limit') await channel.setUserLimit(i.options.getInteger('number', true));
    else if (sub === 'rename') await channel.setName(safeName(i.options.getString('name', true)));
    else throw new VoiceError('Lệnh phòng Voice không hợp lệ.');
  }
  audit(db, guild.id, i.user.id, `voice.${sub}`, channel.id);
  return '✅ Đã cập nhật phòng riêng.';
}

async function handle(i, db) {
  const channelId = i.guild && channelOf(i.guild, i.user.id);
  if (!channelId) return i.reply(ephemeral('Bạn cần tham gia phòng Voice riêng.'));
  await i.deferReply({flags: MessageFlags.Ephemeral});
  try {
    const result = await serialize(i.guild.id, () => roomCommand(i, db, i.options.getSubcommand(), channelId));
    return i.editReply(typeof result === 'string' ? {content: result, allowedMentions: {parse: []}} : result);
  } catch (error) {
    if (!(error instanceof VoiceError)) log('WARN', 'Thao tác phòng Voice chưa hoàn tất', error);
    return i.editReply(error instanceof VoiceError ? error.message : 'Chưa cập nhật được phòng. Hãy thử lại. Bot sẽ kiểm tra các thay đổi đang dở.');
  }
}

async function reconcile(client, db) {
  if (client.isReady?.() === false) return;
  const guildIds = db.prepare('SELECT guild_id FROM voice_rooms UNION SELECT guild_id FROM voice_room_requests').all();
  for (const {guild_id: guildId} of guildIds) {
    const guild = client.guilds.cache.get(guildId);
    if (!guild?.available) continue;
    await serialize(guildId, async () => {
      const pending = db.prepare('SELECT * FROM voice_room_requests WHERE guild_id=?').all(guildId);
      if (pending.length) {
        try {
          const channels = await guild.channels.fetch();
          for (const request of pending) {
            const recovered = findPendingRoom(db, guild, request, channels);
            if (!recovered) continue;
            const room = linkRoom(db, request, recovered.id);
            await nameRoom(recovered, request.display_name);
            const lobby = get(db, guild.id, 'voice_lobby');
            if (channelOf(guild, request.owner_id) === lobby) {
              const member = await guild.members.fetch({user: request.owner_id, force: true});
              if (!member.user.bot) await moveOrClean(db, guild, member, lobby, room, recovered);
            }
          }
        } catch (error) { log('WARN', 'Chưa xác minh được phòng Voice đang tạo', error); }
      }
      for (const room of db.prepare('SELECT channel_id FROM voice_rooms WHERE guild_id=?').all(guildId)) {
        try { await reconcileRoom(db, guild, room.channel_id); }
        catch (error) { log('WARN', 'Chưa xác minh được trạng thái phòng Voice', error); }
      }
    });
  }
}

async function drain() {
  await Promise.allSettled(operations.values());
}

module.exports = {onVoiceUpdate, handle, reconcile, drain};
