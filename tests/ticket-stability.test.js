const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {REST, RESTJSONErrorCodes: E, ApplicationFlags, ApplicationFlagsBitField,
  ChannelType, Collection, PermissionsBitField, PermissionFlagsBits: P} = require('discord.js');
process.env.TRANSCRIPT_DIR = fs.mkdtempSync(join(tmpdir(), 'after-hours-ticket-tests-'));
const {openDatabase, setSetting} = require('../src/db');
const tickets = require('../src/features/tickets');
const {readTranscript} = require('../src/features/ticket-transcript');

const G = '111111111111111111', OWNER = '222222222222222222', STAFF = '333333333333333333';
const BOT = '444444444444444444', GUILD_OWNER = '555555555555555555', ADDED = '666666666666666666';
const ROLE = '777777777777777777', CHANNEL = '888888888888888888', NEW_CHANNEL = '999999999999999999';
const directory = process.env.TRANSCRIPT_DIR;

test.after(() => {
  for (const filename of ['ticket-1.html', 'ticket-2.html']) {
    const file = join(directory, filename);
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }
  fs.rmdirSync(directory);
});

function apiError(code, status) {
  return Object.assign(Error('simulated Discord API failure'), {code, status});
}

function fixture(t) {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const state = {posts: 0, deletes: 0, overwrites: [], channels: new Map(), members: new Map()};
  const role = {id: ROLE, managed: false};
  const permissions = new PermissionsBitField([P.ViewChannel, P.ManageChannels, P.ManageRoles, P.SendMessages, P.ReadMessageHistory, P.AttachFiles]);
  for (const id of [OWNER, ADDED, STAFF, BOT, GUILD_OWNER]) {
    state.members.set(id, {
      id, user: {id, bot: id === BOT},
      roles: {cache: new Map(id === STAFF ? [[ROLE, role]] : [])},
      permissions: id === BOT || id === GUILD_OWNER ? permissions : new PermissionsBitField()
    });
  }
  const guild = {
    id: G, ownerId: GUILD_OWNER, available: true, client: {token: 'test-only'},
    roles: {cache: new Map([[ROLE, role]])},
    members: {
      async fetch({user, force}) {
        assert.equal(force, true);
        const member = state.members.get(user);
        if (!member) throw apiError(E.UnknownMember, 404);
        return member;
      },
      async fetchMe() { return state.members.get(BOT); }
    },
    channels: {
      async fetch(id, options) {
        if (!id) {
          if (state.listError) throw state.listError;
          return state.channels;
        }
        assert.equal(options.force, true);
        if (state.fetchError) throw state.fetchError;
        if (!state.channels.has(id)) throw apiError(E.UnknownChannel, 404);
        return state.channels.get(id);
      }
    }
  };
  const client = {
    user: {id: BOT}, guilds: {cache: new Map([[G, guild]])},
    application: {flags: new ApplicationFlagsBitField(ApplicationFlags.GatewayMessageContent)}
  };
  setSetting(db, G, 'ticket_staff_role', ROLE);
  function channel(id, topic = `after-hours-ticket:${OWNER}`) {
    const result = {
      id, topic, guildId: G, type: ChannelType.GuildText,
      permissionsFor(member) {
        return member.id === BOT ? (state.channelBotPermissions || permissions) : new PermissionsBitField([P.ViewChannel]);
      },
      permissionOverwrites: {async edit(...args) { state.overwrites.push(args); }},
      messages: {fetch: async args => state.page ? state.page(args) : new Collection()},
      async send() {},
      async delete() {
        state.deletes++;
        if (state.onDelete) await state.onDelete();
        state.channels.delete(id);
      }
    };
    state.channels.set(id, result);
    return result;
  }
  function insert(status = 'open', channelId = CHANNEL, owner = OWNER) {
    return Number(db.prepare('INSERT INTO tickets(guild_id,owner_id,channel_id,status,created_at) VALUES(?,?,?,?,?)')
      .run(G, owner, channelId, status, Date.now()).lastInsertRowid);
  }
  function interaction(id = OWNER) {
    const i = {
      user: {id}, guild, guildId: G, channelId: CHANNEL, client,
      async deferReply() { this.deferred = true; },
      async editReply(result) { this.result = result; return result; },
      async reply(result) { this.result = result; return result; },
      async update(result) { this.result = result; return result; }
    };
    return i;
  }
  async function confirm(id = OWNER, action = 0) {
    const i = interaction(id);
    await tickets.requestClose(i, db);
    return i.result.components[0].components[action].data.custom_id;
  }
  async function click(customId, id = OWNER) {
    const i = interaction(id);
    i.customId = customId;
    await tickets.handleButton(i, db);
    return i.result?.content ?? i.result;
  }
  t.mock.method(REST.prototype, 'post', async function(route, {body, signal}) {
    assert.equal(route, `/guilds/${G}/channels`);
    assert.equal(this.options.retries, 0);
    assert.ok(signal instanceof AbortSignal);
    state.posts++;
    if (state.post) return state.post(body);
    channel(NEW_CHANNEL, body.topic);
    return {id: NEW_CHANNEL};
  });
  function row(id = 1) {
    return db.prepare('SELECT * FROM tickets WHERE id=?').get(id);
  }
  return {db, state, guild, client, channel, insert, interaction, confirm, click, row};
}

test('Tạo ticket song song chỉ gửi một POST trong lúc DB đang pending', async t => {
  const s = fixture(t);
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  let started;
  const entered = new Promise(resolve => { started = resolve; });
  s.state.post = async body => {
    started();
    await blocked;
    s.channel(NEW_CHANNEL, body.topic);
    return {id: NEW_CHANNEL};
  };
  const first = tickets.create(s.interaction(), s.db);
  await entered;
  assert.equal(s.row().status, 'pending');
  const second = s.interaction();
  await tickets.create(second, s.db);
  assert.match(second.result, /đang được xử lý/);
  release();
  await first;
  assert.equal(s.state.posts, 1);
  assert.equal(s.row().channel_id, NEW_CHANNEL);
  assert.equal(s.row().status, 'open');
});

test('Lỗi fetch ticket không tạo kênh hoặc đổi trạng thái, Unknown Channel mới cho phép mở lại', async t => {
  const s = fixture(t);
  s.channel(CHANNEL);
  s.insert();
  for (const failure of [apiError(E.MissingAccess, 403), apiError(0, 503), Error('timeout')]) {
    s.state.fetchError = failure;
    await tickets.create(s.interaction(), s.db);
    await tickets.reconcile(s.client, s.db);
    assert.equal(s.state.posts, 0);
    assert.equal(s.row().status, 'open');
  }
  s.state.fetchError = null;
  s.state.channels.delete(CHANNEL);
  await tickets.create(s.interaction(), s.db);
  assert.equal(s.row().status, 'stale');
  assert.equal(s.row(2).status, 'open');
  assert.equal(s.state.posts, 1);
});

test('POST không rõ kết quả giữ hàng pending, khi thấy topic marker thì phục hồi kênh', async t => {
  const s = fixture(t);
  let body;
  s.state.post = async value => { body = value; throw Error('connection reset'); };
  await tickets.create(s.interaction(), s.db);
  assert.equal(s.row().status, 'pending');
  await tickets.reconcile(s.client, s.db);
  await tickets.create(s.interaction(), s.db);
  assert.equal(s.state.posts, 1);
  assert.equal(s.row().status, 'pending');
  s.channel(NEW_CHANNEL, body.topic);
  await tickets.reconcile(s.client, s.db);
  assert.equal(s.row().channel_id, NEW_CHANNEL);
  assert.equal(s.row().status, 'open');
});

test('Owner và Staff quản lý ticket, người được thêm không có quyền; giữ overwrite hệ thống', async t => {
  const s = fixture(t);
  s.channel(CHANNEL); s.insert();
  async function adjust(actor, target, subcommand) {
    const i = s.interaction(actor);
    i.commandName = 'ticket';
    i.options = {getSubcommand: () => subcommand, getUser: () => ({id: target, bot: target === BOT})};
    await tickets.handleCommand(i, s.db);
    return i.result;
  }

  assert.match(await adjust(ADDED, OWNER, 'remove'), /Chỉ chủ ticket/);
  s.state.members.get(ADDED).permissions.add(P.ManageChannels);
  assert.match(await adjust(ADDED, OWNER, 'remove'), /Chỉ chủ ticket/);
  s.state.members.get(ADDED).permissions.remove(P.ManageChannels);
  for (const target of [OWNER, GUILD_OWNER, STAFF, BOT]) {
    assert.match(await adjust(OWNER, target, 'remove'), /được bảo vệ/);
  }
  assert.equal(s.state.overwrites.length, 0);
  assert.match(await adjust(STAFF, ADDED, 'add'), /Đã thêm/);
  assert.deepEqual(s.state.overwrites[0][1], {ViewChannel: true, SendMessages: true, ReadMessageHistory: true});
  assert.match(await adjust(OWNER, ADDED, 'remove'), /Đã gỡ/);
  s.state.channelBotPermissions = new PermissionsBitField([P.ViewChannel]);
  assert.match(await adjust(OWNER, ADDED, 'add'), /Manage Roles/);
  assert.equal(s.state.overwrites.length, 2);
});

test('Double-click, sai người và nonce cũ không đóng được ticket sau rollback', async t => {
  const s = fixture(t);
  s.channel(CHANNEL); s.insert();
  const previous = await s.confirm();
  const id = await s.confirm();
  assert.match(await s.click(previous), /hết hạn/);
  assert.match(await s.click(id, STAFF), /hết hạn/);
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  let started;
  const entered = new Promise(resolve => { started = resolve; });
  s.state.onDelete = async () => { started(); await blocked; throw apiError(E.MissingPermissions, 403); };
  const close = s.click(id);
  await entered;
  assert.equal(s.row().status, 'closing');
  assert.match(await s.click(id), /hết hạn/);
  release();
  assert.match(await close, /đã mở lại/);
  assert.equal(s.state.deletes, 1);
  assert.equal(s.row().status, 'open');
  assert.match(await s.click(id), /hết hạn/);
  s.state.onDelete = null;
  await s.click(await s.confirm());
  assert.equal(s.row().status, 'closed');
});

test('Delete và GET tạm lỗi giữ closing, reconcile chỉ chốt khi có kết quả chắc chắn', async t => {
  const s = fixture(t);
  s.channel(CHANNEL); s.insert();
  s.state.onDelete = async () => {
    s.state.fetchError = apiError(0, 503);
    throw Error('timeout');
  };
  assert.match(await s.click(await s.confirm()), /chưa xác nhận/);
  assert.equal(s.row().status, 'closing');
  await tickets.reconcile(s.client, s.db);
  assert.equal(s.row().status, 'closing');
  s.state.fetchError = null;
  s.state.channels.delete(CHANNEL);
  await tickets.reconcile(s.client, s.db);
  assert.equal(s.row().status, 'closed');
  assert.equal(s.row().closed_by, OWNER);
});

function messagesPage(first, count) {
  return new Collection(Array.from({length: count}, (_, offset) => {
    const id = String(first - offset);
    return [id, {
      id, author: {username: '<img src=x onerror=alert(1)>'}, createdTimestamp: Number(id),
      content: `<script>item-${id}</script>`, attachments: new Map([['1', {name: '<video onload=alert(1)>'}]])
    }];
  }));
}

test('Transcript 500 tin đúng thời gian, escape HTML và lưu metadata trước khi xóa', async t => {
  const s = fixture(t);
  s.channel(CHANNEL); s.insert();
  setSetting(s.db, G, 'ticket_transcript', 'true');
  const fetched = [];
  s.state.page = ({before, limit}) => {
    fetched.push(before);
    return messagesPage(before ? Number(before) - 1 : 1000, limit);
  };
  s.state.onDelete = async () => {
    assert.equal(s.row().transcript_status, 'limited');
    assert.equal(s.row().transcript_count, 500);
    assert.equal(s.row().transcript_path, 'ticket-1.html');
    assert.ok(readTranscript(1, s.row().transcript_path));
  };
  await s.click(await s.confirm());
  assert.deepEqual(fetched, [undefined, '901', '801', '701', '601']);
  const html = readTranscript(1, s.row().transcript_path);
  assert.match(html, /giới hạn 500/);
  assert.doesNotMatch(html, /<script>|<img |<video /);
  assert.match(html, /&lt;script&gt;item-501/);
  assert.ok(html.indexOf('item-501') < html.indexOf('item-1000'));
  assert.equal(s.row().status, 'closed');
  assert.equal(readTranscript(1, 'C:\\previous\\data\\transcripts\\ticket-1.html'), html);
  assert.equal(readTranscript(1, 'data/transcripts/ticket-1.html'), html);
  assert.throws(() => readTranscript(1, '../../ticket-1.html'), /không hợp lệ/);
  assert.throws(() => readTranscript(2, 'ticket-1.html'), /không hợp lệ/);
});

test('Thiếu quyền đọc, phân trang lỗi và lỗi ghi đều giữ kênh mở với trạng thái rõ ràng', async t => {
  const s = fixture(t);
  s.channel(CHANNEL); s.insert();
  setSetting(s.db, G, 'ticket_transcript', 'true');
  s.state.channelBotPermissions = new PermissionsBitField([P.ViewChannel, P.ManageChannels]);
  assert.match(await s.click(await s.confirm()), /Read Message History/);
  assert.equal(s.row().transcript_status, 'failed');
  s.state.channelBotPermissions = null;

  s.state.page = ({before}) => {
    if (before) throw apiError(0, 503);
    return messagesPage(200, 100);
  };
  assert.match(await s.click(await s.confirm()), /Transcript bị thiếu/);
  assert.equal(s.row().transcript_status, 'missing');
  s.state.page = () => messagesPage(200, 1);

  t.mock.method(fs, 'renameSync', () => { throw Error('disk write failed'); });
  assert.match(await s.click(await s.confirm()), /Không ghi được transcript/);
  assert.equal(s.row().transcript_status, 'failed');
  assert.equal(s.row().status, 'open');
  assert.equal(s.state.deletes, 0);
});

test('Recovery đánh dấu transcript bị thiếu nếu ticket bắt buộc lưu nhưng kênh đã mất', async t => {
  const s = fixture(t);
  s.insert('closing');
  s.db.prepare("UPDATE tickets SET transcript_required=1,transcript_status='pending' WHERE id=1").run();
  await tickets.reconcile(s.client, s.db);
  assert.equal(s.row().status, 'closed');
  assert.equal(s.row().transcript_status, 'missing');
});

test('Recovery nối lại transcript legacy đã ghi trước khi crash và giữ chất lượng ở mức chưa xác minh', async t => {
  const s = fixture(t);
  const id = s.insert('closing');
  fs.writeFileSync(join(directory, `ticket-${id}.html`), '<p>Recovered transcript</p>');
  await tickets.reconcile(s.client, s.db);
  assert.equal(s.row().status, 'closed');
  assert.equal(s.row().transcript_status, 'recovered');
  assert.match(readTranscript(id, s.row().transcript_path), /Recovered transcript/);
});
