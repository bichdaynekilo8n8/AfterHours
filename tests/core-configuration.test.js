const test = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const fs = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {ApplicationFlags, ApplicationFlagsBitField, ChannelType, Collection, Events, GatewayCloseCodes, GatewayIntentBits, IntentsBitField, PermissionFlagsBits: P, PermissionsBitField, RESTJSONErrorCodes} = require('discord.js');

const GUILD = '111111111111111111';
const ACTOR = '222222222222222222';
const BOT = '333333333333333333';
const ROLE = '444444444444444444';
const TEXT = '555555555555555555';
const CATEGORY = '666666666666666666';
const MISSING = '777777777777777777';
const MEMBER = '888888888888888888';
process.env.GUILD_ID = GUILD;
process.env.TRANSCRIPT_DIR = fs.mkdtempSync(join(tmpdir(), 'after-hours-core-transcript-'));
const {readConfig} = require('../src/config');
const {redact, sanitize} = require('../src/logger');
const {openDatabase, setSetting, setting, audit} = require('../src/db');
const {loginGateway} = require('../index');
const {applySettings, handle} = require('../src/features/settings');
const {events} = require('../src/features/members');
const {handleButton, requestClose} = require('../src/features/tickets');

const token = ['sample', 'gateway', 'credential'].join('.');
const idOf = (id, position, permissions = []) => ({
  id, position, permissions: new PermissionsBitField(permissions),
  comparePositionTo(role) { return this.position - role.position; }
});
function setup(t) {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const actor = {id: ACTOR, permissions: new PermissionsBitField([P.ManageGuild, P.ManageRoles]), roles: {highest: idOf(ACTOR, 5)}};
  const bot = {
    id: BOT, permissions: new PermissionsBitField([P.ManageRoles, P.ManageChannels, P.MoveMembers]),
    roles: {highest: idOf(BOT, 8)}
  };
  const sent = [];
  const channels = new Map();
  const roles = new Map();
  const guild = {
    id: GUILD, ownerId: MISSING, memberCount: 5,
    members: {
      me: bot,
      async fetch(options) { assert.deepEqual(options, {user: ACTOR, force: true}); return actor; },
      async fetchMe() { return bot; }
    },
    channels: {async fetch(id, options) { assert.equal(options.force, true); return channels.get(id); }},
    roles: {async fetch(id, options) { assert.equal(options.force, true); return roles.get(id); }}
  };
  const channel = {
    id: TEXT, guildId: GUILD, type: ChannelType.GuildText,
    permissionsFor: () => new PermissionsBitField([P.ViewChannel, P.SendMessages, P.EmbedLinks]),
    async send(payload) { sent.push(payload); }
  };
  const role = {...idOf(ROLE, 2), guild};
  roles.set(ROLE, role);
  channels.set(TEXT, channel);
  channels.set(CATEGORY, {
    id: CATEGORY, guildId: GUILD, type: ChannelType.GuildCategory,
    permissionsFor: () => new PermissionsBitField([P.ViewChannel, P.ManageChannels])
  });
  return {db, guild, actor, bot, channel, role, sent, channels, roles};
}

function muteFileLogs(t) {
  t.mock.method(fs, 'appendFileSync', () => {});
  t.mock.method(console, 'warn', () => {});
}

test('Startup phân biệt cấu hình bắt buộc và tùy chọn, không in giá trị secret', () => {
  const unconfigured = readConfig({DISCORD_TOKEN: 'invalid', GUILD_ID: '123'});
  assert.deepEqual(unconfigured.errors.map(message => message.split(' ')[0]), ['DISCORD_TOKEN', 'GUILD_ID']);

  const aiKey = 'ai-example-private';
  const clientSecret = 'oauth-example-private';
  const parsed = readConfig({
    DISCORD_TOKEN: token, GUILD_ID: GUILD, ENABLE_MEMBERS_INTENT: 'TRUE',
    DASHBOARD_ENABLED: 'true', DASHBOARD_PORT: '70000', DISCORD_CLIENT_ID: GUILD,
    DISCORD_CLIENT_SECRET: clientSecret, OAUTH_REDIRECT_URI: 'https://example.invalid/other',
    AI_ENABLED: 'true', AI_API_KEY: aiKey, AI_MODEL: 'example',
    AI_API_URL: 'http://example.invalid/responses', GOODBYE_CHANNEL_ID: 'invalid-id'
  });
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.membersIntent, true);
  assert.equal(parsed.dashboardEnabled, false);
  assert.equal(parsed.aiEnabled, false);
  assert.equal(parsed.defaults.goodbye_channel, '');
  assert.match(parsed.warnings.join(' '), /DASHBOARD_PORT.*OAUTH_REDIRECT_URI/);
  assert.match(parsed.warnings.join(' '), /AI_API_URL/);
  for (const secret of [token, aiKey, clientSecret]) assert.ok(!JSON.stringify(parsed).includes(secret));
});

test('Log, exception và audit che secret gốc, URL-encoded và OAuth bearer', t => {
  const secret = ' oauth+/ key= ';
  const original = process.env.DISCORD_CLIENT_SECRET;
  t.after(() => {
    if (original === undefined) delete process.env.DISCORD_CLIENT_SECRET;
    else process.env.DISCORD_CLIENT_SECRET = original;
  });
  process.env.DISCORD_CLIENT_SECRET = secret;
  const raw = secret.trim(), encoded = encodeURIComponent(raw);
  const form = new URLSearchParams({client_secret: raw}).toString();
  const opaque = 'unknownBearer123456789';
  const text = sanitize(new Error(`${raw} | ${encoded} | ${form} | Bearer ${opaque}`));
  for (const value of [raw, encoded, opaque]) assert.ok(!text.includes(value));
  assert.equal(redact('ah_session=unknown-session-cookie other=visible'), '[REDACTED] other=visible');
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  audit(db, GUILD, ACTOR, 'test.action', raw);
  assert.equal(db.prepare('SELECT details FROM audit').get().details, '[REDACTED]');
});

test('Gateway thử lại một lần với intent cơ bản nếu Discord đóng 4014', async () => {
  const attempts = [];
  const warnings = [];
  await loginGateway(enabled => {
    const client = new EventEmitter();
    attempts.push({enabled, destroyed: false});
    const attempt = attempts.at(-1);
    client.login = async () => {
      if (!enabled) return;
      client.emit(Events.ShardDisconnect, {code: GatewayCloseCodes.DisallowedIntents});
      return new Promise(() => {});
    };
    client.destroy = async () => { attempt.destroyed = true; };
    return client;
  }, token, true, message => warnings.push(message));
  assert.deepEqual(attempts, [{enabled: true, destroyed: true}, {enabled: false, destroyed: false}]);
  assert.match(warnings[0], /4014.*Developer Portal/);
});

test('Gateway giữ GuildMembers khi đăng nhập thành công và không thử lại với lỗi khác', async () => {
  const attempts = [];
  const create = enabled => {
    attempts.push(enabled);
    const client = new EventEmitter();
    client.login = async () => {};
    client.destroy = async () => {};
    return client;
  };
  await loginGateway(create, token, true);
  assert.deepEqual(attempts, [true]);

  await assert.rejects(loginGateway(enabled => {
    const client = create(enabled);
    client.login = async () => { throw Error('Invalid token'); };
    return client;
  }, token, true), /Invalid token/);
  assert.deepEqual(attempts, [true, true]);
});

test('/config chặn intent thiếu và từ chối kênh đã xóa hoặc không thuộc guild', async t => {
  const s = setup(t);
  const interaction = {
    guild: s.guild, user: s.actor, memberPermissions: s.actor.permissions,
    client: {options: {intents: new IntentsBitField()}},
    options: {
      getSubcommand: () => 'welcome', getBoolean: () => true, getChannel: () => ({id: TEXT})
    },
    async deferReply() {},
    async editReply(value) { this.result = value.content; }
  };
  setSetting(s.db, GUILD, 'welcome_channel', MISSING);
  await handle(interaction, s.db);
  assert.match(interaction.result, /Server Members Intent/);
  assert.equal(setting(s.db, GUILD, 'welcome_channel'), MISSING);

  interaction.client.options.intents.add(GatewayIntentBits.GuildMembers);
  interaction.options.getChannel = () => null;
  await handle(interaction, s.db);
  assert.match(interaction.result, /đã bị xóa/);
  interaction.options.getChannel = () => ({id: TEXT});
  s.channel.guildId = MISSING;
  await handle(interaction, s.db);
  assert.match(interaction.result, /không thuộc server/);
  s.channel.guildId = GUILD;
  s.channel.type = ChannelType.GuildVoice;
  await handle(interaction, s.db);
  assert.match(interaction.result, /Loại kênh/);
  s.channel.type = ChannelType.GuildText;
  s.channel.permissionsFor = () => new PermissionsBitField([P.ViewChannel, P.SendMessages]);
  await handle(interaction, s.db);
  assert.match(interaction.result, /Embed Links/);
  assert.equal(setting(s.db, GUILD, 'welcome_channel'), MISSING);
});

test('Cấu hình nhiều mục kiểm tra quyền hiện tại, hierarchy và ghi nguyên tử', async t => {
  const s = setup(t);
  const save = (data, intent = true) => applySettings(s.db, s.guild, ACTOR, data, intent, 'test.setting');
  setSetting(s.db, GUILD, 'ticket_category', MISSING);
  await assert.rejects(save({ticket_category: CATEGORY, ticket_staff_role: MISSING}), /Role đã bị xóa/);
  assert.equal(setting(s.db, GUILD, 'ticket_category'), MISSING);
  s.role.position = s.actor.roles.highest.position;
  await assert.rejects(save({auto_role: ROLE}), /thấp hơn role cao nhất của bạn/);
  s.role.position = 1;
  s.actor.permissions.remove(P.ManageRoles);
  await assert.rejects(save({auto_role: ROLE}), /Bạn cần quyền Manage Roles/);
  s.actor.permissions.add(P.ManageRoles);
  s.bot.permissions.remove(P.ManageRoles);
  await assert.rejects(save({auto_role: ROLE}), /Manage Roles/);
  s.bot.permissions.add(P.ManageRoles);
  s.role.permissions.add(P.ManageNicknames);
  await assert.rejects(save({auto_role: ROLE}), /không có quyền quản trị/);
  s.role.permissions.remove(P.ManageNicknames);
  await save({ticket_category: CATEGORY, ticket_staff_role: ROLE, auto_role: ROLE});
  assert.equal(setting(s.db, GUILD, 'ticket_category'), CATEGORY);
  assert.equal(setting(s.db, GUILD, 'auto_role'), ROLE);
  await save({auto_role: ''}, false);
  assert.equal(setting(s.db, GUILD, 'auto_role'), '');
  s.actor.permissions.remove(P.ManageGuild);
  await assert.rejects(save({ticket_category: ''}), /Manage Server/);
});

test('Cấu hình đồng thời giữ lại chỉnh sửa mới nếu yêu cầu trước vẫn đang xác minh', async t => {
  const s = setup(t);
  setSetting(s.db, GUILD, 'welcome_channel', MISSING);
  let complete, started;
  const pending = new Promise(resolve => { complete = resolve; });
  const entered = new Promise(resolve => { started = resolve; });
  s.guild.channels.fetch = async () => { started(); await pending; return s.channel; };
  const save = data => applySettings(s.db, s.guild, ACTOR, data, true, 'test.setting');
  const first = save({ticket_transcript: 'true', welcome_channel: TEXT});
  await entered;
  await save({welcome_channel: ''});
  complete();
  await assert.rejects(first, /vừa thay đổi/);
  assert.equal(setting(s.db, GUILD, 'welcome_channel'), '');
  assert.equal(setting(s.db, GUILD, 'ticket_transcript'), '');
});

test('Join cấp Auto Role và gửi Welcome, leave gửi Goodbye kể cả thành viên partial', async t => {
  const s = setup(t);
  for (const key of ['welcome_channel', 'goodbye_channel']) setSetting(s.db, GUILD, key, TEXT);
  setSetting(s.db, GUILD, 'auto_role', ROLE);
  const assigned = [];
  const member = {
    id: MEMBER, guild: s.guild, manageable: true,
    user: {username: 'Thanh vien', displayAvatarURL: () => 'https://example.invalid/avatar.png'},
    roles: {async add(role) { assigned.push(role.id); }}
  };
  const handlers = events(s.db);
  await handlers.join(member);
  await handlers.leave({...member, user: undefined, partial: true});
  assert.deepEqual(assigned, [ROLE]);
  assert.match(s.sent[0].embeds[0].toJSON().title, /Chào mừng/);
  assert.match(s.sent[1].embeds[0].toJSON().title, /Tạm biệt/);
  assert.deepEqual(s.sent[0].allowedMentions, {parse: []});
});

test('Role đã xóa không làm mất Welcome hoặc xóa cấu hình đang lưu', async t => {
  muteFileLogs(t);
  const s = setup(t);
  setSetting(s.db, GUILD, 'welcome_channel', TEXT);
  setSetting(s.db, GUILD, 'auto_role', MISSING);
  s.guild.roles.fetch = async () => {
    throw Object.assign(Error('Unknown Role'), {code: RESTJSONErrorCodes.UnknownRole});
  };
  await events(s.db).join({id: MEMBER, guild: s.guild, roles: {async add() { assert.fail('unexpected role'); }}});
  assert.equal(s.sent.length, 1);
  assert.equal(setting(s.db, GUILD, 'auto_role'), MISSING);
});

test('Ticket giữ kênh khi chưa có quyền đọc transcript và đóng bình thường sau khi có quyền', async t => {
  const {db, guild, channel} = setup(t);
  const file = join(process.env.TRANSCRIPT_DIR, 'ticket-1.html');
  t.after(() => { if (fs.existsSync(file)) fs.unlinkSync(file); fs.rmdirSync(process.env.TRANSCRIPT_DIR); });
  db.prepare("INSERT INTO tickets(guild_id,owner_id,channel_id,status,created_at) VALUES(?,?,?,'open',?)")
    .run(GUILD, ACTOR, TEXT, Date.now());
  setSetting(db, GUILD, 'ticket_transcript', 'true');
  let deleted = 0;
  const fetchMessages = t.mock.fn(async () => new Collection([[TEXT, {
    id: TEXT, author: {username: 'Tester'}, createdTimestamp: Date.now(),
    content: 'Bearer sampleTicketSecret12345', attachments: new Collection()
  }]]));
  channel.topic = `after-hours-ticket:${ACTOR}`;
  channel.permissionsFor = () => new PermissionsBitField([P.ViewChannel, P.ManageChannels, P.ReadMessageHistory]);
  channel.messages = {fetch: fetchMessages};
  channel.delete = async () => { deleted++; };
  const client = {
    options: {intents: new IntentsBitField()},
    application: {flags: new ApplicationFlagsBitField()}
  };
  const interaction = {
    guild, guildId: GUILD, channelId: TEXT, user: {id: ACTOR}, client,
    async deferReply() {},
    async reply(payload) { this.result = payload.content; },
    async editReply(payload) { this.result = payload; }
  };
  await requestClose(interaction, db);
  interaction.customId = interaction.result.components[0].components[0].data.custom_id;
  await handleButton(interaction, db);
  assert.match(interaction.result, /Message Content Intent/);
  assert.equal(deleted, 0);
  assert.equal(fetchMessages.mock.callCount(), 0);
  assert.equal(db.prepare('SELECT status FROM tickets').get().status, 'open');

  client.application.flags = new ApplicationFlagsBitField(ApplicationFlags.GatewayMessageContentLimited);
  await requestClose(interaction, db);
  interaction.customId = interaction.result.components[0].components[0].data.custom_id;
  await handleButton(interaction, db);
  assert.equal(deleted, 1);
  assert.equal(fetchMessages.mock.callCount(), 1);
  const html = fs.readFileSync(file, 'utf8');
  assert.match(html, /\[REDACTED\]/);
  assert.doesNotMatch(html, /sampleTicketSecret12345/);
  assert.equal(db.prepare('SELECT status FROM tickets').get().status, 'closed');
});
