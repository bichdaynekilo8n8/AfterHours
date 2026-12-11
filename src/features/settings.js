const {ChannelType, MessageFlags, PermissionFlagsBits: P, RESTJSONErrorCodes} = require('discord.js');
const {setting, setSetting, audit} = require('../db');
const {ephemeral, hasManage, isSnowflake} = require('../utils');
const config = require('../config');
const {log} = require('../logger');

const CHANNELS = {
  welcome_channel: {type: ChannelType.GuildText, permissions: [P.ViewChannel, P.SendMessages, P.EmbedLinks], description: 'View Channel, Send Messages và Embed Links'},
  goodbye_channel: {type: ChannelType.GuildText, permissions: [P.ViewChannel, P.SendMessages, P.EmbedLinks], description: 'View Channel, Send Messages và Embed Links'},
  modlog_channel: {type: ChannelType.GuildText, permissions: [P.ViewChannel, P.SendMessages], description: 'View Channel và Send Messages'},
  ticket_category: {type: ChannelType.GuildCategory, permissions: [P.ViewChannel, P.ManageChannels], description: 'View Channel và Manage Channels', guildPermission: P.ManageChannels},
  voice_lobby: {type: ChannelType.GuildVoice, permissions: [P.ViewChannel, P.MoveMembers], description: 'View Channel và Move Members', guildPermission: [P.ManageChannels, P.MoveMembers]}
};
const MEMBER_SETTINGS = ['welcome_channel', 'goodbye_channel', 'auto_role'];
const ROLE_SETTINGS = ['auto_role', 'ticket_staff_role'];
const KEYS = [...Object.keys(CHANNELS), ...ROLE_SETTINGS, 'ticket_transcript'];
const UNSAFE_AUTO_ROLE = [
  P.Administrator, P.ManageGuild, P.ManageRoles, P.ManageChannels, P.ManageWebhooks,
  P.BanMembers, P.KickMembers, P.ModerateMembers, P.ManageMessages, P.ManageNicknames,
  P.ManageThreads, P.MoveMembers, P.MuteMembers, P.DeafenMembers, P.ViewAuditLog,
  P.ManageEvents, P.ManageGuildExpressions
];
const MEMBERS_INTENT_REQUIRED = 'Bật ENABLE_MEMBERS_INTENT=true và Server Members Intent trong Discord Developer Portal rồi khởi động lại để dùng Welcome/Goodbye/Auto Role.';

class SettingError extends Error {}

function get(db, guildId, key) {
  if (!KEYS.includes(key)) throw Error('Invalid configuration key');
  return setting(db, guildId, key, config.defaults[key] || '');
}

function canManageGuild(guild, member) {
  return Boolean(member && (guild.ownerId === member.id || member.permissions.has(P.ManageGuild)));
}

function safeRole(guild, role, bot = guild.members.me) {
  return Boolean(role && role.id !== guild.id && !role.managed &&
    !UNSAFE_AUTO_ROLE.some(permission => role.permissions.has(permission)) &&
    bot?.roles.highest.comparePositionTo(role) > 0);
}

async function resolveSetting(guild, key, value, bot, actor) {
  if (ROLE_SETTINGS.includes(key)) {
    const role = await guild.roles.fetch(value, {force: true}).catch(error => {
      if (error.code === RESTJSONErrorCodes.UnknownRole) return null;
      throw error;
    });
    if (!role || role.guild.id !== guild.id || role.id === guild.id || role.managed) {
      throw new SettingError('Role đã bị xóa hoặc không hợp lệ trong server này.');
    }
    if (actor && actor.id !== guild.ownerId && actor.roles.highest.comparePositionTo(role) <= 0) {
      throw new SettingError('Role được chọn phải thấp hơn role cao nhất của bạn.');
    }
    if (key === 'auto_role') {
      if (actor && actor.id !== guild.ownerId && !actor.permissions.has(P.ManageRoles)) {
        throw new SettingError('Bạn cần quyền Manage Roles để bật Auto Role.');
      }
      if (!bot.permissions.has(P.ManageRoles)) throw new SettingError('Bot thiếu quyền Manage Roles.');
      if (!safeRole(guild, role, bot)) throw new SettingError('Chọn role thường, không có quyền quản trị và thấp hơn role của bot.');
    }
    return role;
  }

  const rule = CHANNELS[key];
  const channel = await guild.channels.fetch(value, {force: true}).catch(error => {
    if (error.code === RESTJSONErrorCodes.UnknownChannel) return null;
    throw error;
  });
  if (!channel || channel.guildId !== guild.id) throw new SettingError('Kênh đã bị xóa hoặc không thuộc server này.');
  const savedMemberChannel = !actor && MEMBER_SETTINGS.includes(key) && channel.isTextBased?.() && typeof channel.send === 'function';
  if (channel.type !== rule.type && !savedMemberChannel) throw new SettingError('Loại kênh không phù hợp với cấu hình này.');
  const permissions = savedMemberChannel && channel.isThread?.() ? [P.ViewChannel, P.SendMessagesInThreads, P.EmbedLinks] : rule.permissions;
  if (!channel.permissionsFor(bot)?.has(permissions) ||
      (rule.guildPermission && !bot.permissions.has(rule.guildPermission))) {
    throw new SettingError(`Bot cần quyền ${rule.description}${key === 'voice_lobby' ? ' tại kênh và Manage Channels trong server' : ' tại kênh'}.`);
  }
  return channel;
}

function validateSettings(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new SettingError('Cấu hình phải là một đối tượng.');
  const entries = Object.entries(data);
  for (const [key, value] of entries) {
    if (!KEYS.includes(key) || typeof value !== 'string') throw new SettingError('Mục cấu hình không hợp lệ.');
    if (key === 'ticket_transcript') {
      if (value !== 'true' && value !== 'false') throw new SettingError('Lưu transcript phải là true hoặc false.');
    } else if (value && !isSnowflake(value)) {
      throw new SettingError('ID kênh hoặc role không hợp lệ.');
    }
  }
  return entries;
}

async function applySettings(db, guild, actorId, data, membersIntent, action, expected = {}, isActive = () => true) {
  const entries = validateSettings(data);
  const before = Object.fromEntries(entries.map(([key]) => [key, expected[key] ?? get(db, guild.id, key)]));
  const actor = await guild.members.fetch({user: actorId, force: true});
  if (!canManageGuild(guild, actor)) throw new SettingError('Bạn cần quyền Quản lý server (Manage Server).');

  const resources = entries.filter(([key, value]) => value && key !== 'ticket_transcript');
  if (!membersIntent && resources.some(([key]) => MEMBER_SETTINGS.includes(key))) {
    throw new SettingError(MEMBERS_INTENT_REQUIRED);
  }
  if (resources.length) {
    const bot = await guild.members.fetchMe({force: true});
    for (const [key, value] of resources) await resolveSetting(guild, key, value, bot, actor);
  }

  if (!isActive()) throw new SettingError('Phiên Dashboard đã hết hạn. Hãy đăng nhập lại.');
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const [key, value] of entries) {
      if (get(db, guild.id, key) !== before[key]) throw new SettingError('Cấu hình vừa thay đổi. Hãy tải lại và thử lại.');
      setSetting(db, guild.id, key, value);
      audit(db, guild.id, actorId, action, key);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

const SLASH_SETTINGS = {
  welcome: ['welcome_channel', 'channel'],
  goodbye: ['goodbye_channel', 'channel'],
  autorole: ['auto_role', 'role'],
  modlog: ['modlog_channel', 'channel']
};

async function handle(interaction, db) {
  const {guild, options, user} = interaction;
  if (!guild || guild.id !== config.guildId) return interaction.reply(ephemeral('Cấu hình chỉ dùng trong server đã thiết lập.'));
  if (!hasManage(interaction)) return interaction.reply(ephemeral('Bạn cần quyền Quản lý server (Manage Server).'));
  await interaction.deferReply({flags: MessageFlags.Ephemeral});
  const reply = content => interaction.editReply({content, allowedMentions: {parse: []}});
  const sub = options.getSubcommand();
  const data = {};
  const expected = {};
  let message;
  if (Object.hasOwn(SLASH_SETTINGS, sub)) {
    const [key, option] = SLASH_SETTINGS[sub];
    const enabled = options.getBoolean('enabled', true);
    const selected = sub === 'autorole' ? options.getRole(option) : options.getChannel(option);
    expected[key] = get(db, guild.id, key);
    const value = enabled ? (selected?.id || expected[key]) : '';
    if (enabled && !value) return reply('Hãy chọn kênh hoặc role trước khi bật.');
    data[key] = value;
    const label = {welcome: 'Welcome', goodbye: 'Goodbye', autorole: 'Auto Role', modlog: 'Kênh nhật ký quản trị'}[sub];
    message = enabled ? `✅ ${label}: ${sub === 'autorole' ? `<@&${value}>` : `<#${value}>`}` : `✅ Đã tắt ${label}.`;
  } else if (sub === 'ticket') {
    const category = options.getChannel('category');
    const staff = options.getRole('staff');
    if (!category && !staff) return reply('Chọn category hoặc staff role cần cấu hình.');
    if (category) data.ticket_category = category.id;
    if (staff) data.ticket_staff_role = staff.id;
    message = '✅ Đã lưu cấu hình ticket.';
  } else if (sub === 'voice') {
    data.voice_lobby = options.getChannel('lobby', true).id;
    message = `✅ Khi tham gia <#${data.voice_lobby}>, bot sẽ tạo phòng riêng.`;
  } else {
    return reply('Mục cấu hình không được hỗ trợ.');
  }

  try {
    const membersIntent = interaction.client.options.intents.has('GuildMembers');
    await applySettings(db, guild, user.id, data, membersIntent, `config.${sub}`, expected);
  } catch (error) {
    if (error instanceof SettingError) return reply(error.message);
    log('WARN', 'Không xác minh hoặc lưu được cấu hình', error);
    return reply('Không xác minh hoặc lưu được cấu hình. Hãy kiểm tra kết nối, quyền bot và thử lại.');
  }
  return reply(message);
}

module.exports = {handle, get, safeRole, canManageGuild, resolveSetting, validateSettings, applySettings, SettingError};
