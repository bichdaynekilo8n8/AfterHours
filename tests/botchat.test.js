const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {once, EventEmitter} = require('node:events');
const test = require('node:test');
const {ApplicationFlags, ChannelType, Events, MessageFlags, PermissionFlagsBits: P, PermissionsBitField, REST} = require('discord.js');

const id = number => String(710000000000000000n + BigInt(number));
const guildId = id(1), otherGuild = id(2), forbiddenGuild = id(3), roomId = id(4), otherRoom = id(5);
const actorId = id(10), adminId = id(11), botId = id(12), roleId = id(13), targetId = id(14);
const normalMessage = id(15), botMessage = id(16), lastMessage = id(17), dmRoom = id(18);
process.env.BOT_CHAT_ENABLED = 'true';
process.env.BOT_CHAT_GUILD_IDS = otherGuild;
process.env.GUILD_ID = guildId;
process.env.DASHBOARD_ENABLED = 'true';
process.env.DASHBOARD_PORT = process.env.PORT = '0';
process.env.DISCORD_CLIENT_ID = id(90);
process.env.DISCORD_CLIENT_SECRET = 'fake-dashboard-secret-for-regression';
process.env.OAUTH_REDIRECT_URI = 'http://localhost:3000/oauth/callback';
process.env.NODE_ENV = 'development';

const {openDatabase, setSetting} = require('../src/db');
const service = require('../src/features/message-service');
const {browserFile, discordFile, serializeMessage} = require('../src/features/botchat-content');
const {dispatch} = require('../src/dispatcher');
const {start} = require('../src/dashboard/server');
const requestKey = () => `${Date.now()}:${randomUUID()}`;
const permissions = (...flags) => new PermissionsBitField(flags);
const discordFailure = (code, status) => Object.assign(Error('Sensitive upstream payload'), {code, status});

function fixture(t) {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const calls = [];
  const baseRights = [P.ViewChannel, P.ReadMessageHistory, P.SendMessages, P.AttachFiles, P.EmbedLinks];
  const actorRights = permissions(...baseRights, P.ManageMessages);
  const botRights = permissions(...baseRights, P.MentionEveryone);
  const client = new EventEmitter();
  client.ready = true;
  client.isReady = () => client.ready;
  client.application = {flags: {any: flags => flags.includes(ApplicationFlags.GatewayMessageContent)}};
  client.rest = Object.fromEntries(['post', 'patch', 'delete'].map(method => [method, async (path, options) => {
    calls.push({method, path, options});
    assert.ok(options.signal instanceof AbortSignal);
    return {id: path === '/users/@me/channels' ? dmRoom : lastMessage};
  }]));
  const member = (memberId, role = false, admin = false) => ({id: memberId, user: {id: memberId, bot: memberId === botId},
    permissions: permissions(...(admin ? [P.Administrator] : [])), roles: {cache: new Map(role ? [[roleId, {}]] : []), highest: {comparePositionTo: () => 1}}});
  const actor = member(actorId, true), administrator = member(adminId, false, true), bot = member(botId), recipient = member(targetId);
  const people = new Map([actor, administrator, bot, recipient].map(value => [value.id, value]));
  const categoryId = id(20);
  const makeMessage = (messageId, isBot = false, channelId = roomId) => ({id: messageId, channelId, guildId,
    createdTimestamp: 1770000000000, author: {id: isBot ? botId : actorId, username: isBot ? 'After Hours' : 'Operator', bot: isBot},
    content: '<img src=x onerror=alert(1)> **hi**', attachments: new Map(), embeds: []});
  const messages = new Map([[normalMessage, makeMessage(normalMessage)], [botMessage, makeMessage(botMessage, true)]]);
  const getMessages = async options => {
    if (options.message) {
      if (!messages.has(options.message)) throw discordFailure(10008, 404);
      return messages.get(options.message);
    }
    return new Map([...messages].reverse().filter(([key]) => !options.before || BigInt(key) < BigInt(options.before)).slice(0, options.limit));
  };
  const mainRoom = {id: roomId, guildId, type: ChannelType.GuildText, name: 'lounge', parentId: categoryId, position: 0,
    permissionsFor: member => member.id === bot.id ? botRights : member.id === administrator.id ? permissions(P.Administrator) : actorRights,
    messages: {fetch: getMessages}};
  const privateRoom = {id: id(21), guildId, name: 'private', type: ChannelType.GuildText, permissionsFor: () => permissions()};
  const category = {id: categoryId, guildId, name: 'Lounge', type: ChannelType.GuildCategory, permissionsFor: mainRoom.permissionsFor};
  const foreignRoom = {...mainRoom, id: otherRoom, guildId: otherGuild};
  const rooms = new Map([mainRoom, privateRoom, category].map(channel => [channel.id, channel]));
  const delegated = {id: roleId, name: 'Operator', managed: false};
  const makeGuild = (guild, name, channels, members) => ({id: guild, name, ownerId: adminId,
    roles: {cache: new Map([[roleId, delegated]]), async fetch(role) { return role === roleId ? delegated : role ? null : this.cache; }},
    channels: {async fetch(channel) {
      if (!channel) return channels;
      if (channel === otherRoom) return foreignRoom;
      if (!channels.has(channel)) throw discordFailure(10003, 404);
      return channels.get(channel);
    }}, members: {async fetch({user, force}) {
      if (Array.isArray(user)) return new Map(user.filter(id => members.has(id)).map(id => [id, members.get(id)]));
      assert.equal(force, true);
      if (!members.has(user)) throw discordFailure(10007, 404);
      return members.get(user);
    }, async fetchMe({force}) { assert.equal(force, true); return bot; }}});
  const guild = makeGuild(guildId, 'Lounge', rooms, people);
  delegated.guild = guild;
  const extra = makeGuild(otherGuild, 'Annex', new Map([[otherRoom, foreignRoom]]), new Map([[adminId, administrator]]));
  client.guilds = {cache: new Map([[guildId, guild], [otherGuild, extra]])};
  setSetting(db, guildId, 'botchat_role', roleId);
  const input = (extra = {}) => ({actorId, guildId, channelId: roomId, content: 'Tin nhắn', requestId: requestKey(), ...extra});
  return {db, client, guild, calls, actor, actorRights, botRights, rooms, messages, input, makeMessage};
}

test('Bot Chat kiểm tra quyền mới nhất, server, kênh và quyền đọc của cả hai bên', async t => {
  const {client, db, actor, actorRights, botRights, input} = fixture(t);
  assert.deepEqual((await service.listGuilds(client, db, actorId)).map(guild => guild.id), [guildId]);
  assert.deepEqual((await service.listGuilds(client, db, adminId)).map(guild => guild.id), [guildId, otherGuild]);
  const list = await service.listChannels(client, db, input());
  assert.deepEqual(list.categories.map(category => category.name), ['Lounge']);
  assert.deepEqual(list.channels.map(channel => channel.id), [roomId]);
  await assert.rejects(service.fetchMessages(client, db, input({guildId: forbiddenGuild})), {status: 403});
  await assert.rejects(service.fetchMessages(client, db, input({guildId: otherGuild, channelId: otherRoom})), {code: 10007});
  await assert.rejects(service.fetchMessages(client, db, input({channelId: otherRoom})), /không xác minh/);
  await assert.rejects(service.fetchMessages(client, db, input({channelId: id(21)})), {status: 403});
  botRights.remove(P.ReadMessageHistory);
  assert.equal((await service.listChannels(client, db, input())).channels[0].read, false);
  await assert.rejects(service.fetchMessages(client, db, input()), {status: 403});
  botRights.add(P.ReadMessageHistory);
  actorRights.remove(P.SendMessages);
  await assert.rejects(service.sendMessage(client, db, input()), {status: 403});
  actorRights.add(P.SendMessages);
  assert.equal((await service.fetchMessages(client, db, input())).messages.length, 2);
  actor.roles.cache.clear();
  await assert.rejects(service.fetchMessages(client, db, input()), {status: 403});
});

test('Bot Chat phân trang, thiếu intent và lọc dữ liệu nhạy cảm trong DTO', async t => {
  const {client, db, input, makeMessage} = fixture(t);
  const page = await service.fetchMessages(client, db, input({limit: 1}));
  assert.equal(page.messages[0].id, botMessage);
  assert.equal(page.nextBefore, botMessage);
  const older = await service.fetchMessages(client, db, input({before: page.nextBefore}));
  assert.equal(older.messages[0].id, normalMessage);
  assert.equal(older.nextBefore, null);
  const batch = await service.fetchMessages(client, db, input({messageIds: [normalMessage, lastMessage]}));
  assert.deepEqual(batch.messages.map(message => message.id), [normalMessage]);
  assert.deepEqual(batch.missing, [lastMessage]);
  await assert.rejects(service.fetchMessages(client, db, input({limit: 51})), {status: 400});
  client.application.flags.any = () => false;
  await assert.rejects(service.fetchMessages(client, db, input()), {status: 409, message: /Developer Portal/});
  const dto = serializeMessage({...makeMessage(normalMessage), content: process.env.DISCORD_CLIENT_SECRET,
    embeds: [{title: 'Link', url: 'javascript:alert(1)', image: {url: 'https://example.invalid/tracker.png'}},
      {url: `https://example.invalid/?client_secret=${process.env.DISCORD_CLIENT_SECRET}`} ]}, botId);
  assert.equal(dto.content, '[REDACTED]');
  assert.ok(dto.embeds.every(embed => !embed.url && !embed.image));
});

test('Gửi/reply/embed/edit/delete/DM dùng REST của client và giới hạn quyền mention, sở hữu và recipient', async t => {
  const {client, db, input, actorRights, messages, makeMessage, calls} = fixture(t);
  const sent = await service.sendMessage(client, db, input({content: 'xin chào @everyone'}));
  assert.equal(sent.id, lastMessage);
  assert.deepEqual(calls.at(-1).options.body.allowed_mentions, {parse: ['users'], replied_user: false});
  assert.equal(calls.at(-1).options.body.enforce_nonce, true);
  await assert.rejects(service.sendMessage(client, db, input({allowMentions: true})), {status: 403});
  actorRights.add(P.MentionEveryone);
  await service.replyMessage(client, db, input({messageId: normalMessage, allowMentions: true}));
  assert.deepEqual(calls.at(-1).options.body.allowed_mentions.parse, ['users', 'roles', 'everyone']);
  assert.deepEqual(calls.at(-1).options.body.message_reference, {message_id: normalMessage, channel_id: roomId, guild_id: guildId, fail_if_not_exists: true});
  await service.sendEmbed(client, db, input({embed: {title: 'Thông báo', color: '#102030'}, files: [{name: 'note.txt', data: Buffer.from('hi').toString('base64')}]}), browserFile);
  assert.equal(calls.at(-1).options.body.embeds[0].color, 0x102030);
  assert.deepEqual(calls.at(-1).options.body.attachments, [{id: 0, filename: 'note.txt'}]);
  assert.equal(calls.at(-1).options.files[0].data.toString(), 'hi');
  await assert.rejects(service.editMessage(client, db, input({messageId: normalMessage})), {status: 403});
  messages.set(botMessage, {...makeMessage(botMessage, true), webhookId: id(98)});
  await assert.rejects(service.deleteMessage(client, db, input({messageId: botMessage})), {status: 403});
  messages.set(botMessage, makeMessage(botMessage, true));
  actorRights.remove(P.ManageMessages);
  await assert.rejects(service.deleteMessage(client, db, input({messageId: botMessage})), {status: 403});
  actorRights.add(P.ManageMessages);
  await service.editMessage(client, db, input({messageId: botMessage}));
  assert.equal(calls.at(-1).method, 'patch');
  await service.deleteMessage(client, db, input({messageId: botMessage}));
  assert.equal(calls.at(-1).path, `/channels/${roomId}/messages/${botMessage}`);
  await assert.rejects(service.sendDirectMessage(client, db, input({userId: id(99)})), {status: 404});
  await service.sendDirectMessage(client, db, input({userId: targetId}));
  assert.equal(calls.at(-2).path, '/users/@me/channels');
  assert.equal(calls.at(-1).path, `/channels/${dmRoom}/messages`);
  const rows = db.prepare("SELECT actor_id,guild_id,details FROM audit WHERE action LIKE 'botchat.%'").all();
  assert.ok(rows.some(row => row.actor_id === actorId && row.guild_id === guildId && row.details.includes(lastMessage)));
  assert.doesNotMatch(JSON.stringify(rows), /xin chào|Sensitive upstream|Thông báo/);
});

test('Validation chặn payload, attachment nguy hiểm, role không hợp lệ và phiên đã bị thu hồi', async t => {
  const {client, db, guild, input, actorRights, calls} = fixture(t);
  await assert.rejects(service.sendMessage(client, db, input({content: 'x'.repeat(2001)})), {status: 400});
  await assert.rejects(service.sendMessage(client, db, input({content: process.env.DISCORD_CLIENT_SECRET})), {status: 400});
  await assert.rejects(service.sendEmbed(client, db, input({embed: {title: 'test', url: 'javascript:alert(1)'}})), {status: 400});
  assert.throws(() => browserFile({name: 'm.png', data: Buffer.from('<html>').toString('base64')}), {status: 400});
  assert.throws(() => browserFile({name: 'm.svg', data: Buffer.from('<svg>').toString('base64')}), {status: 400});
  assert.throws(() => browserFile({name: 'm.txt', data: Buffer.alloc(2 * 1024 * 1024 + 1, 65).toString('base64')}), {status: 400});
  await assert.rejects(discordFile({url: 'https://example.invalid/attachments/1/2/test.txt', size: 1}, () => assert.fail()), {status: 400});
  const attachment = await discordFile({url: 'https://cdn.discordapp.com/attachments/1/2/test.txt', name: 'test.txt', size: 2}, (_url, options) => {
    assert.equal(options.redirect, 'error');
    return Promise.resolve(new Response('hi'));
  });
  assert.equal(attachment.name, 'test.txt');
  await assert.rejects(service.configureRole(client, db, input(), ''), {status: 403});
  await assert.rejects(service.configureRole(client, db, input({actorId: adminId}), guildId), {status: 403});
  assert.equal((await service.configureRole(client, db, input({actorId: adminId}), roleId)).roleId, roleId);
  let valid = true;
  await assert.rejects(service.sendMessage(client, db, input({files: [{}], isValid: () => valid}), async () => {
    valid = false; return attachment;
  }), {status: 401});
  await assert.rejects(service.sendMessage(client, db, input({files: [{}]}), async () => {
    actorRights.remove(P.AttachFiles); return attachment;
  }), {status: 403});
  assert.equal(calls.length, 0);
});

test('Discord REST đóng gói tệp và nonce đúng cấu trúc multipart', async t => {
  const {client, db, input} = fixture(t);
  let confirmed = false;
  client.rest = new REST({retries: 0, async makeRequest(url, options) {
    assert.match(url, new RegExp(`/channels/${roomId}/messages$`));
    assert.equal(options.method, 'POST');
    const form = options.body;
    const data = JSON.parse(form.get('payload_json'));
    assert.equal(data.enforce_nonce, true);
    assert.match(data.nonce, /^[a-f0-9]{24}$/);
    assert.deepEqual(data.attachments, [{id: 0, filename: 'upload.txt'}]);
    const upload = form.get('files[0]');
    assert.equal(upload.name, 'upload.txt');
    assert.equal(await upload.text(), 'tệp thử');
    confirmed = true;
    return Response.json({id: lastMessage});
  }}).setToken('mock.local.only');
  const result = await service.sendMessage(client, db, input({actorId: adminId, files: [
    {name: 'upload.txt', data: Buffer.from('tệp thử').toString('base64')}
  ]}), browserFile);
  assert.equal(confirmed, true);
  assert.equal(result.id, lastMessage);
});

test('Gửi đồng thời và retry chỉ gửi một lần, phân biệt lỗi API xác định và chưa xác nhận', async t => {
  const {client, db, input} = fixture(t);
  let release, notify;
  const started = new Promise(resolve => { notify = resolve; });
  let count = 0;
  client.rest.post = () => { count++; notify(); return new Promise(resolve => { release = resolve; }); };
  const draft = input({actorId: adminId});
  const first = service.sendMessage(client, db, draft);
  await started;
  await assert.rejects(service.sendMessage(client, db, draft), {status: 409, code: 'uncertain'});
  release({id: lastMessage});
  assert.equal((await first).id, lastMessage);
  assert.equal((await service.sendMessage(client, db, draft)).replay, true);
  await assert.rejects(service.sendMessage(client, db, {...draft, content: 'khác'}), {status: 409});
  assert.equal(count, 1);
  const failed = input({actorId: adminId});
  client.rest.post = async () => { throw discordFailure(50013, 403); };
  await assert.rejects(service.sendMessage(client, db, failed), {status: 403, message: /Discord từ chối/});
  client.rest.post = async () => ({id: lastMessage});
  assert.equal((await service.sendMessage(client, db, failed)).id, lastMessage);
  const uncertain = input({actorId: adminId});
  client.rest.post = async () => { count++; throw Object.assign(Error('timeout'), {name: 'TimeoutError'}); };
  await assert.rejects(service.sendMessage(client, db, uncertain), {status: 502, code: 'uncertain'});
  await assert.rejects(service.sendMessage(client, db, uncertain), {status: 409, code: 'uncertain'});
  assert.equal(count, 2);
  assert.equal(db.prepare('SELECT state FROM botchat_requests WHERE request_id=?').get(uncertain.requestId).state, 'uncertain');
});

test('Deadline giải phóng yêu cầu bị treo và giữ kết quả chưa xác nhận trong SQLite', async t => {
  const {client, db, input} = fixture(t);
  const nativeTimeout = AbortSignal.timeout;
  const accelerated = t.mock.method(AbortSignal, 'timeout', () => nativeTimeout(20));
  const timer = setTimeout(() => {}, 500);
  try {
    client.rest.post = async () => new Promise(() => {});
    const request = input({actorId: adminId});
    await assert.rejects(service.sendMessage(client, db, request), {status: 502, code: 'uncertain'});
    assert.equal(db.prepare('SELECT state FROM botchat_requests WHERE request_id=?').get(request.requestId).state, 'uncertain');
    accelerated.mock.restore();
    client.rest.post = async () => ({id: lastMessage});
    assert.equal((await service.sendMessage(client, db, input({actorId: adminId}))).id, lastMessage);
  } finally { clearTimeout(timer); }
});

test('Slash command dùng Message Service và xác nhận ephemeral', async t => {
  const {client, calls, db} = fixture(t);
  const replies = [];
  const command = {client, inGuild: () => true, isChatInputCommand: () => true, commandName: 'botchat',
    guildId: otherGuild, channelId: otherRoom, createdTimestamp: Date.now(), id: id(75), user: {id: adminId},
    options: {getSubcommand: () => 'say', getChannel: () => null, getString: name => name === 'content' ? 'Xin chào' : null,
      getUser: () => null, getBoolean: () => null, getAttachment: () => null},
    async deferReply(message) { replies.push(message); }, async editReply(message) { replies.push(message); }};
  await dispatch(command, db);
  assert.equal(replies[0].flags, MessageFlags.Ephemeral);
  assert.match(replies[1].content, /Discord đã xác nhận/);
  assert.equal(calls[0].path, `/channels/${otherRoom}/messages`);
});

test('HTTP dùng OAuth/CSRF, SSE phát đúng kênh, xác minh lại quyền, reconnect và đóng khi logout', {timeout: 15000}, async t => {
  const {client, db, actorRights, calls} = fixture(t);
  const nativeFetch = globalThis.fetch;
  const server = start(client, db);
  const initialListeners = client.listenerCount(Events.MessageCreate);
  t.after(async () => { server.stopBotChat(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  t.mock.method(globalThis, 'fetch', (url, options) => {
    if (url === 'https://discord.com/api/v10/oauth2/token') return Promise.resolve(Response.json({access_token: 'mock-oauth-token'}));
    if (url === 'https://discord.com/api/v10/users/@me') return Promise.resolve(Response.json({id: actorId, username: 'Operator'}));
    assert.ok(url.startsWith(base));
    return nativeFetch(url, options);
  });
  const login = await fetch(`${base}/login`, {redirect: 'manual'});
  const state = new URL(login.headers.get('location')).searchParams.get('state');
  const callback = await fetch(`${base}/oauth/callback?state=${state}&code=mock`, {redirect: 'manual',
    headers: {cookie: login.headers.get('set-cookie').split(';')[0]}});
  assert.equal(callback.status, 302);
  const cookie = callback.headers.get('set-cookie').split(';')[0];
  const auth = {cookie};
  const me = await (await fetch(`${base}/api/me`, {headers: auth})).json();
  assert.equal(me.dashboard, false);
  assert.equal(me.botChat, true);
  assert.doesNotMatch(JSON.stringify(me), /mock-oauth-token|fake-dashboard-secret/);
  assert.equal((await fetch(`${base}/api/overview`, {headers: auth})).status, 401);
  const query = `guildId=${guildId}&channelId=${roomId}`;
  const get = (endpoint, options = {}) => fetch(`${base}/api/botchat/${endpoint}?${query}`, {headers: auth, ...options});
  assert.equal((await get('messages', {headers: {}})).status, 401);
  assert.equal((await get('events', {headers: {...auth, origin: 'https://foreign.invalid'}})).status, 403);
  const msg = await (await get('messages')).json();
  assert.equal(msg.messages.length, 2);
  const post = (key, headers) => get('send', {method: 'POST', headers: {...headers, 'content-type': 'application/json', 'x-idempotency-key': key},
    body: JSON.stringify({content: 'test', actorId: adminId, guildId: otherGuild, channelId: otherRoom})});
  assert.equal((await post(requestKey(), auth)).status, 403);
  const key = requestKey();
  const csrf = {...auth, 'x-csrf-token': me.csrf};
  assert.equal((await post(key, {...csrf, origin: 'https://foreign.invalid'})).status, 403);
  assert.equal((await post(key, csrf)).status, 200);
  assert.equal((await (await post(key, csrf)).json()).replay, true);
  assert.equal(calls.filter(item => item.path === `/channels/${roomId}/messages`).length, 1);

  const subscribe = async () => {
    const response = await get('events', {signal: AbortSignal.timeout(5000)});
    assert.equal(response.status, 200);
    const reader = response.body.getReader();
    assert.match(Buffer.from((await reader.read()).value).toString(), /event: ready/);
    return reader;
  };
  let stream = await subscribe();
  client.emit(Events.MessageCreate, {id: id(64), channelId: otherRoom, guildId: otherGuild});
  client.emit(Events.MessageCreate, {id: lastMessage, channelId: roomId, guildId});
  let change = Buffer.from((await stream.read()).value).toString();
  assert.match(change, /event: changes/);
  assert.match(change, new RegExp(lastMessage));
  assert.doesNotMatch(change, new RegExp(id(64)));
  client.ready = false;
  client.emit(Events.ShardDisconnect);
  assert.equal((await stream.read()).done, true);
  assert.equal((await get('events')).status, 503);
  client.ready = true;
  stream = await subscribe();
  client.emit(Events.MessageDelete, {id: lastMessage, channelId: roomId, guildId});
  change = Buffer.from((await stream.read()).value).toString();
  assert.match(change, /"action":"delete"/);
  actorRights.remove(P.ViewChannel);
  client.emit(Events.MessageUpdate, {}, {id: lastMessage, channelId: roomId, guildId});
  assert.equal((await stream.read()).done, true);
  assert.equal((await get('events')).status, 403);
  actorRights.add(P.ViewChannel);
  stream = await subscribe();
  assert.equal((await fetch(`${base}/api/logout`, {method:'POST',headers:{...csrf,origin:'https://foreign.invalid'}})).status,403);
  assert.equal((await fetch(`${base}/api/logout`, {method: 'POST', headers: csrf})).status, 200);
  assert.equal((await stream.read()).done, true);
  assert.equal((await get('messages')).status, 401);
  server.stopBotChat();
  assert.equal(initialListeners, 1);
  assert.equal(client.listenerCount(Events.MessageCreate), 0);
});
