const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {ChannelType, REST, RESTJSONErrorCodes: E, PermissionsBitField, PermissionFlagsBits: P} = require('discord.js');
const {openDatabase, setSetting} = require('../src/db');
const voice = require('../src/features/voice');
const tickets = require('../src/features/tickets');

const G = '111111111111111111', OWNER = '222222222222222222', USER = '333333333333333333';
const BOT = '444444444444444444', GUILD_OWNER = '555555555555555555', OTHER = '666666666666666666';
const LOBBY = '777777777777777777', ROOM = '888888888888888888', NEW = '999999999999999999';
const EXTRA = '101010101010101010';
const OWNER_ACCESS = [P.ViewChannel, P.Connect, P.Speak, P.Stream];

function apiError(code, status) {
  return Object.assign(Error('simulated Discord failure'), {code, status});
}

function fixture(t) {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  setSetting(db, G, 'voice_lobby', LOBBY);
  const state = {
    channels: new Map(), voices: new Map(), members: new Map(),
    moves: 0, posts: 0, deletes: [], edits: []
  };
  const guild = {
    id: G, ownerId: GUILD_OWNER, available: true, client: {token: 'test-only'},
    voiceStates: {cache: state.voices},
    members: {
      async fetch({user, force}) {
        assert.equal(force, true);
        if (!state.members.has(user)) throw apiError(E.UnknownMember, 404);
        return state.members.get(user);
      },
      async fetchMe() {
        if (state.onFetchMe) await state.onFetchMe();
        return state.members.get(BOT);
      }
    },
    channels: {
      async fetch(id, options) {
        if (!id) return state.channels;
        assert.equal(options.force, true);
        if (state.fetchError?.id === id) throw state.fetchError.error;
        if (!state.channels.has(id)) throw apiError(E.UnknownChannel, 404);
        return state.channels.get(id);
      }
    }
  };
  const botPermissions = new PermissionsBitField([...OWNER_ACCESS, P.ManageChannels, P.ManageRoles, P.MoveMembers]);
  const personPermissions = new PermissionsBitField(OWNER_ACCESS);
  for (const id of [OWNER, USER, BOT, GUILD_OWNER, OTHER]) {
    state.members.set(id, {
      id, user: {id, bot: id === BOT}, displayName: `Member-${id.slice(0, 2)}`,
      permissions: id === BOT || id === GUILD_OWNER ? botPermissions : personPermissions,
      voice: {
        async setChannel(channel) {
          state.moves++;
          if (state.onMove) await state.onMove(id, channel);
          to(id, channel.id);
        },
        async disconnect() { to(id, null); }
      }
    });
  }
  const client = {guilds: {cache: new Map([[G, guild]])}};
  function to(memberId, channelId) {
    state.voices.set(memberId, {channelId});
  }
  function makeChannel(id, name = '🌙 Phòng thử', type = ChannelType.GuildVoice) {
    const overwrites = new Map();
    const result = {
      id, guildId: G, name, type, userLimit: 0, parentId: null,
      get members() {
        return new Map([...state.voices].filter(([, info]) => info.channelId === id)
          .filter(([memberId]) => state.members.has(memberId))
          .map(([memberId]) => [memberId, state.members.get(memberId)]));
      },
      permissionsFor(member) { return member.id === BOT && state.botChannelPermissions ? state.botChannelPermissions : member.permissions; },
      permissionOverwrites: {
        cache: overwrites,
        async edit(target, payload, info) {
          if (state.onEdit) await state.onEdit(target, payload, info);
          state.edits.push({target, payload});
          const old = overwrites.get(target) || {allow: new PermissionsBitField(), deny: new PermissionsBitField()};
          for (const [key, value] of Object.entries(payload)) {
            old.allow.remove(P[key]); old.deny.remove(P[key]);
            if (value === true) old.allow.add(P[key]);
            if (value === false) old.deny.add(P[key]);
          }
          overwrites.set(target, old);
        }
      },
      async delete() {
        state.deletes.push(id);
        if (state.onDelete) await state.onDelete(id);
        state.channels.delete(id);
      },
      async setName(next) { this.name = next; },
      async setUserLimit(next) { this.userLimit = next; }
    };
    state.channels.set(id, result);
    return result;
  }
  const lobby = makeChannel(LOBBY, 'Lobby');
  function setOverwrite(channel, id, allow = [], deny = []) {
    channel.permissionOverwrites.cache.set(id, {allow: new PermissionsBitField(allow), deny: new PermissionsBitField(deny)});
  }
  function addRoom(id = ROOM, owner = OWNER) {
    const channel = makeChannel(id);
    db.prepare('INSERT INTO voice_rooms(channel_id,guild_id,owner_id,created_at) VALUES(?,?,?,?)')
      .run(id, G, owner, Date.now() - 60000);
    setOverwrite(channel, owner, OWNER_ACCESS);
    return channel;
  }
  function rows() { return db.prepare('SELECT * FROM voice_rooms ORDER BY channel_id').all(); }
  function pending() { return db.prepare('SELECT * FROM voice_room_requests').all(); }
  function moveEvent(memberId, previous, next, {cache = true} = {}) {
    if (cache) to(memberId, next);
    return voice.onVoiceUpdate({channelId: previous}, {
      id: memberId, channelId: next, guild, member: state.members.get(memberId)
    }, db);
  }
  function interaction(memberId, sub, target) {
    return {
      user: {id: memberId}, guild, guildId: G, options: {
        getSubcommand: () => sub,
        getUser: () => ({id: target}),
        getInteger: () => 4,
        getString: () => 'A room'
      },
      async deferReply() {},
      async editReply(result) { this.result = result; return result; },
      async reply(result) { this.result = result; return result; }
    };
  }
  async function command(...args) {
    const i = interaction(...args);
    await voice.handle(i, db);
    return i.result?.content ?? i.result;
  }
  t.mock.method(REST.prototype, 'post', async function(route, {body}) {
    assert.equal(route, `/guilds/${G}/channels`);
    assert.equal(this.options.retries, 0);
    state.posts++;
    if (state.onCreate) await state.onCreate(body);
    const id = state.channels.has(NEW) ? EXTRA : NEW;
    const channel = makeChannel(id, body.name, body.type);
    for (const item of body.permission_overwrites) {
      setOverwrite(channel, item.id, BigInt(item.allow || 0), BigInt(item.deny || 0));
    }
    return {id};
  });
  return {db, state, guild, client, lobby, to, makeChannel, setOverwrite, addRoom, rows, pending, moveEvent, command};
}

function connectState(channel) {
  const overwrite = channel.permissionOverwrites.cache.get(G);
  if (overwrite?.allow.has(P.Connect, false)) return 1;
  if (overwrite?.deny.has(P.Connect, false)) return 0;
  return -1;
}

test('Voice Lobby bỏ qua bot và chỉ tạo một phòng khi có event trùng đồng thời', async t => {
  const s = fixture(t);
  await s.moveEvent(BOT, null, LOBBY);
  assert.equal(s.state.posts, 0);
  let release, entered;
  const waiting = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  s.state.onCreate = async () => { entered(); await waiting; };
  const first = s.moveEvent(OWNER, null, LOBBY);
  await started;
  assert.equal(s.pending().length, 1);
  const second = s.moveEvent(OWNER, null, LOBBY, {cache: false});
  release();
  await Promise.all([first, second]);
  assert.equal(s.state.posts, 1);
  assert.equal(s.state.moves, 1);
  assert.equal(s.pending().length, 0);
  assert.equal(s.rows()[0].channel_id, NEW);
});

test('Chuyển sang Lobby vẫn dọn phòng trước đó dù chuyển sang phòng đã có', async t => {
  const s = fixture(t);
  s.addRoom(ROOM, OWNER);
  s.addRoom(NEW, OTHER);
  s.to(OWNER, ROOM);
  s.to(USER, NEW);
  await s.moveEvent(OTHER, NEW, LOBBY);
  assert.equal(s.state.voices.get(OTHER).channelId, NEW);
  assert.deepEqual(s.state.deletes, []);

  s.to(USER, ROOM);
  s.to(OWNER, null);
  await s.moveEvent(USER, ROOM, LOBBY);
  assert.ok(s.state.deletes.includes(ROOM));
  assert.equal(s.state.channels.has(NEW), true);
  assert.equal(s.state.voices.get(USER).channelId, EXTRA);
});

test('Lỗi fetch phòng cũ giữ DB và chặn yêu cầu tạo phòng mới', async t => {
  const s = fixture(t);
  s.addRoom();
  s.state.fetchError = {id: ROOM, error: apiError(E.MissingAccess, 403)};
  await s.moveEvent(OWNER, null, LOBBY);
  await voice.reconcile(s.client, s.db);
  assert.equal(s.state.posts, 0);
  assert.equal(s.rows().length, 1);
  s.state.fetchError = null;
  s.state.channels.delete(ROOM);
  await s.moveEvent(OWNER, null, LOBBY);
  assert.equal(s.state.posts, 1);
  assert.equal(s.rows()[0].channel_id, NEW);
});

test('Phòng Voice pending sau lỗi POST được ghép lại theo marker, không tạo trùng', async t => {
  const s = fixture(t);
  let remote;
  s.state.onCreate = async body => { remote = body; throw Error('timeout sau POST'); };
  await s.moveEvent(OWNER, null, LOBBY);
  assert.equal(s.rows().length, 0);
  assert.equal(s.pending().length, 1);
  await s.moveEvent(OWNER, null, LOBBY);
  assert.equal(s.state.posts, 1);
  s.makeChannel(NEW, remote.name);
  await voice.reconcile(s.client, s.db);
  assert.equal(s.pending().length, 0);
  assert.equal(s.rows()[0].channel_id, NEW);
  assert.equal(s.state.voices.get(OWNER).channelId, NEW);
});

test('Move thất bại giữ liên kết nếu API xóa lỗi, sweep có thể dọn sau', async t => {
  const s = fixture(t);
  s.state.onMove = async () => { throw apiError(E.MissingPermissions, 403); };
  s.state.onDelete = async () => { throw apiError(0, 503); };
  await s.moveEvent(OWNER, null, LOBBY);
  assert.deepEqual(s.state.deletes, [NEW]);
  assert.equal(s.rows()[0].channel_id, NEW);
  s.state.onDelete = null;
  s.db.prepare('UPDATE voice_rooms SET created_at=? WHERE channel_id=?').run(Date.now() - 60000, NEW);
  await voice.reconcile(s.client, s.db);
  assert.equal(s.rows().length, 0);
  assert.equal(s.state.channels.has(NEW), false);
});

test('Sweep kiểm tra lại thành viên ngay trước delete và bảo vệ Lobby cùng phòng thường', async t => {
  const s = fixture(t);
  s.addRoom();
  const ordinary = s.makeChannel(NEW, 'Phòng bình thường');
  s.db.prepare('INSERT INTO voice_rooms(channel_id,guild_id,owner_id,created_at) VALUES(?,?,?,?)')
    .run(LOBBY, G, OWNER, Date.now() - 60000);
  s.state.onFetchMe = async () => { s.to(USER, ROOM); };
  await voice.reconcile(s.client, s.db);
  assert.deepEqual(s.state.deletes, []);
  s.state.onFetchMe = null;
  s.to(USER, null);
  await voice.reconcile(s.client, s.db);
  assert.deepEqual(s.state.deletes, [ROOM]);
  assert.equal(s.state.channels.get(NEW), ordinary);
  assert.equal(s.state.channels.get(LOBBY), s.lobby);
});

test('Lock Unlock khôi phục đúng cả ba trạng thái gốc và giữ overwrite khác', async t => {
  const s = fixture(t);
  const room = s.addRoom();
  s.to(OWNER, ROOM);
  for (const previous of [-1, 0, 1]) {
    s.setOverwrite(room, G,
      previous === 1 ? [P.ViewChannel, P.Connect] : [P.ViewChannel], previous === 0 ? [P.Connect] : []);
    assert.match(await s.command(OWNER, 'lock'), /Đã cập nhật/);
    assert.equal(s.rows()[0].lock_previous, previous);
    assert.equal(connectState(room), 0);
    assert.match(await s.command(OWNER, 'unlock'), /Đã cập nhật/);
    assert.equal(connectState(room), previous);
    assert.equal(s.rows()[0].lock_previous, null);
    assert.equal(room.permissionOverwrites.cache.get(G).allow.has(P.ViewChannel, false), true);
  }
});

test('Sweep giữ phòng có voice state của người chưa có trong member cache', async t => {
  const s = fixture(t);
  const room = s.addRoom();
  s.state.members.delete(USER);
  s.to(USER, ROOM);
  assert.equal(room.members.size, 0);
  await voice.reconcile(s.client, s.db);
  assert.deepEqual(s.state.deletes, []);
  assert.equal(s.rows()[0].channel_id, ROOM);
});

test('Unlock vẫn hoạt động khi khóa @everyone làm bot mất Connect tại chính phòng', async t => {
  const s = fixture(t);
  const room = s.addRoom();
  s.to(OWNER, ROOM);
  s.setOverwrite(room, G, [P.Connect]);
  await s.command(OWNER, 'lock');
  s.state.botChannelPermissions = new PermissionsBitField([P.ViewChannel, P.ManageRoles]);
  assert.match(await s.command(OWNER, 'unlock'), /Đã cập nhật/);
  assert.equal(connectState(room), 1);
});

test('Lỗi cập nhật Connect giữ snapshot và reconcile hoàn tất lock dở', async t => {
  const s = fixture(t);
  const room = s.addRoom();
  s.to(OWNER, ROOM);
  s.setOverwrite(room, G, [P.Connect]);
  s.state.onEdit = async () => { throw apiError(0, 503); };
  assert.match(await s.command(OWNER, 'lock'), /Chưa cập nhật/);
  assert.equal(s.rows()[0].lock_pending, 'lock');
  assert.equal(s.rows()[0].lock_previous, 1);
  assert.equal(connectState(room), 1);
  s.state.onEdit = null;
  await voice.reconcile(s.client, s.db);
  assert.equal(connectState(room), 0);
  assert.equal(s.rows()[0].lock_pending, null);
  await s.command(OWNER, 'unlock');
  assert.equal(connectState(room), 1);
});

test('Claim không lấy phòng từ owner hiện diện, transfer chỉ chọn người đủ điều kiện cùng phòng', async t => {
  const s = fixture(t);
  const room = s.addRoom();
  s.to(OWNER, ROOM);
  s.to(USER, ROOM);
  assert.match(await s.command(USER, 'claim'), /vẫn đang ở/);
  assert.match(await s.command(USER, 'transfer', OTHER), /Chỉ chủ phòng/);
  assert.match(await s.command(OWNER, 'transfer', OTHER), /Người nhận phải ở/);
  assert.equal(s.state.edits.length, 0);

  s.setOverwrite(room, USER, [P.PrioritySpeaker], [P.Stream]);
  assert.match(await s.command(OWNER, 'transfer', USER), /Chủ phòng mới/);
  assert.equal(s.rows()[0].owner_id, USER);
  assert.equal(room.permissionOverwrites.cache.get(USER).allow.has(P.PrioritySpeaker), true);
  assert.equal(room.permissionOverwrites.cache.get(OWNER).allow.has(P.Connect, false), false);
  assert.match(await s.command(OWNER, 'lock'), /Chỉ chủ phòng/);
  assert.match(await s.command(USER, 'lock'), /Đã cập nhật/);
});

test('Owner rời phòng thì auto chuyển; claim phục hồi phòng khi owner vắng mặt', async t => {
  const s = fixture(t);
  const room = s.addRoom();
  s.to(OWNER, ROOM);
  s.to(USER, ROOM);
  await s.moveEvent(OWNER, ROOM, null);
  assert.equal(s.rows()[0].owner_id, USER);
  assert.equal(room.permissionOverwrites.cache.get(USER).allow.has(P.Connect), true);
  s.to(USER, null);
  s.to(OTHER, ROOM);
  assert.match(await s.command(OTHER, 'claim'), /Chủ phòng mới/);
  assert.equal(s.rows()[0].owner_id, OTHER);
});

test('Đổi owner lỗi giữa chừng giữ journal, sau reconcile hoàn tất quyền và owner_id', async t => {
  const s = fixture(t);
  const room = s.addRoom();
  s.to(OWNER, ROOM);
  s.to(USER, ROOM);
  s.state.onEdit = async id => { if (id === OWNER) throw apiError(0, 503); };
  assert.match(await s.command(OWNER, 'transfer', USER), /Chưa cập nhật/);
  assert.equal(s.rows()[0].owner_id, OWNER);
  assert.equal(JSON.parse(s.rows()[0].owner_change).to, USER);
  assert.equal(room.permissionOverwrites.cache.get(USER).allow.has(P.Connect), true);
  s.state.onEdit = null;
  await voice.reconcile(s.client, s.db);
  assert.equal(s.rows()[0].owner_id, USER);
  assert.equal(s.rows()[0].owner_change, null);
  assert.equal(room.permissionOverwrites.cache.get(OWNER).allow.has(P.Connect), false);
});

test('Người nhận rời phòng trong lúc chuyển, recovery khôi phục quyền cũ', async t => {
  const s = fixture(t);
  const room = s.addRoom();
  s.to(OWNER, ROOM);
  s.to(USER, ROOM);
  s.setOverwrite(room, USER, [], [P.Stream]);
  s.state.onEdit = async id => { if (id === OWNER) throw apiError(0, 503); };
  await s.command(OWNER, 'transfer', USER);
  assert.equal(JSON.parse(s.rows()[0].owner_change).to, USER);
  s.to(USER, null);
  s.state.onEdit = null;
  await voice.reconcile(s.client, s.db);
  assert.equal(s.rows()[0].owner_id, OWNER);
  assert.equal(s.rows()[0].owner_change, null);
  assert.equal(room.permissionOverwrites.cache.get(OWNER).allow.has(P.Connect), true);
  assert.equal(room.permissionOverwrites.cache.get(USER).allow.has(P.Connect), false);
  assert.equal(room.permissionOverwrites.cache.get(USER).deny.has(P.Stream), true);
});

test('Migration từ schema 2 giữ ticket, đường dẫn cũ và phòng Voice', t => {
  const temp = fs.mkdtempSync(join(tmpdir(), 'after-hours-schema2-'));
  const file = join(temp, 'database.sqlite');
  t.after(() => {
    for (const suffix of ['', '-wal', '-shm']) if (fs.existsSync(file + suffix)) fs.unlinkSync(file + suffix);
    for (const name of fs.readdirSync(temp).filter(name => name.startsWith('.after-hours-pre-v4-'))) {
      const directory = join(temp, name);
      fs.unlinkSync(join(directory, 'backup.sqlite'));
      fs.rmdirSync(directory);
    }
    fs.rmdirSync(temp);
  });
  const legacy = new DatabaseSync(file);
  legacy.exec(`
    CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
    INSERT INTO schema_migrations VALUES(1,1),(2,2);
    CREATE TABLE tickets(id INTEGER PRIMARY KEY,guild_id TEXT,owner_id TEXT,channel_id TEXT,status TEXT,created_at INTEGER,
      closed_at INTEGER,closed_by TEXT,transcript_path TEXT);
    CREATE TABLE voice_rooms(channel_id TEXT PRIMARY KEY,guild_id TEXT,owner_id TEXT,created_at INTEGER);
    INSERT INTO tickets VALUES(42,'guild','owner','old-ticket','closed',1,2,'owner','data/transcripts/ticket-42.html');
    INSERT INTO voice_rooms VALUES('old-room','guild','owner',1);
  `);
  legacy.close();
  for (let attempt = 0; attempt < 2; attempt++) {
    const db = openDatabase(file);
    try {
      assert.equal(db.prepare('SELECT transcript_path FROM tickets WHERE id=42').get().transcript_path, 'data/transcripts/ticket-42.html');
      const room = db.prepare('SELECT owner_id,lock_previous,owner_change FROM voice_rooms WHERE channel_id=?').get('old-room');
      assert.equal(room.owner_id, 'owner');
      assert.equal(room.lock_previous, null);
      assert.equal(room.owner_change, null);
      assert.equal(db.prepare('SELECT COUNT(*) AS count FROM voice_room_requests').get().count, 0);
    } finally { db.close(); }
  }
});

test('Scheduler chạy sweep định kỳ và dừng khi shutdown', async t => {
  const s = fixture(t);
  const sweepVoice = t.mock.method(voice, 'reconcile', async () => {});
  const sweepTicket = t.mock.method(tickets, 'reconcile', async () => {});
  t.mock.timers.enable({apis: ['setInterval', 'Date'], now: 100000});
  const {start} = require('../src/scheduler');
  const stop = start(s.client, s.db);
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(sweepVoice.mock.callCount(), 0);
    t.mock.timers.tick(60000);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(sweepVoice.mock.callCount(), 1);
    assert.deepEqual(sweepTicket.mock.calls[0].arguments[2], {includeOpen: false});
  } finally {
    await stop();
  }
  t.mock.timers.tick(60000);
  assert.equal(sweepVoice.mock.callCount(), 1);
});
