const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {tmpdir} = require('node:os');
const {join, resolve} = require('node:path');
const {spawnSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const {DatabaseSync} = require('node:sqlite');
const databaseModule = require.resolve('../src/db');
const {openDatabase} = require(databaseModule);
const {commands} = require('../src/command-definitions');

const guildId = '111111111111111111';
const retiredCommands = ['study', 'todo', 'remind', 'game', 'team', 'poll', 'rps', 'guess', 'quiz'];
const retiredTables = ['study_sessions', 'study_stats', 'study_daily', 'todos', 'reminders', 'games', 'polls', 'poll_votes', 'mini_sessions'];
const retainedTables = ['settings', 'tickets', 'voice_rooms', 'voice_room_requests', 'moderation_warnings', 'channel_locks', 'audit'];
const obsoleteIndexes = ['idx_todo_owner', 'idx_reminder_due', 'idx_minigame_expiration'];

function workspace(t) {
  const directory = fs.mkdtempSync(join(tmpdir(), 'after-hours-removal-'));
  const file = join(directory, 'database.sqlite');
  t.after(() => {
    for (const suffix of ['', '-wal', '-shm']) {
      if (fs.existsSync(file + suffix)) fs.unlinkSync(file + suffix);
    }
    for (const name of fs.readdirSync(directory).filter(name => name.startsWith('.after-hours-pre-v4-'))) {
      const backup = join(directory, name);
      fs.unlinkSync(join(backup, 'backup.sqlite'));
      fs.rmdirSync(backup);
    }
    const logfile = join(directory, 'logs', 'after-hours.log');
    if (fs.existsSync(logfile)) {
      fs.unlinkSync(logfile);
      fs.rmdirSync(join(directory, 'logs'));
    }
    fs.rmdirSync(directory);
  });
  return {directory, file};
}

function versionThree(filename) {
  // Use the committed schema history without running the application upgrade.
  const history = fs.readFileSync(databaseModule, 'utf8').match(/const MIGRATIONS = \[([\s\S]*?)\n\];/)[1];
  const migrations = [...history.matchAll(/`([^`]+)`/g)].slice(0, 3);
  assert.equal(migrations.length, 3);
  const db = new DatabaseSync(filename);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; PRAGMA foreign_keys=ON;');
  for (const [index, [, sql]] of migrations.entries()) {
    db.exec(sql);
    db.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(index + 1, index + 1);
  }
  db.exec(`
    INSERT INTO settings VALUES ('guild','music_volume','72'), ('guild','voice_lobby','lobby'), ('guild','welcome_channel','welcome');
    INSERT INTO tickets(id,guild_id,owner_id,channel_id,status,created_at,transcript_path)
      VALUES (10,'guild','user','ticket','closed',1,'ticket-10.html');
    INSERT INTO voice_rooms(channel_id,guild_id,owner_id,created_at,lock_previous)
      VALUES ('room','guild','user',1,1);
    INSERT INTO voice_room_requests VALUES ('guild','another','marker','Voice',1);
    INSERT INTO moderation_warnings(guild_id,user_id,moderator_id,reason,created_at) VALUES ('guild','user','staff','example',1);
    INSERT INTO channel_locks VALUES ('guild','channel',-1,'staff',1);
    INSERT INTO audit(guild_id,actor_id,action,details,created_at) VALUES ('guild','staff','ticket.close','10',1);
    INSERT INTO study_sessions(guild_id,user_id,phase,status,duration_ms,remaining_ms,updated_at) VALUES ('guild','user','work','paused',60,45,1);
    INSERT INTO study_stats VALUES ('guild','user',120,2);
    INSERT INTO study_daily VALUES ('guild','user','2026-12-11',120);
    INSERT INTO todos(guild_id,user_id,title,created_at) VALUES ('guild','user','obsolete task',1);
    INSERT INTO reminders(guild_id,user_id,content,due_at,created_at) VALUES ('guild','user','obsolete reminder',10,1);
    INSERT INTO games(guild_id,name,added_by) VALUES ('guild','example game','user');
    INSERT INTO polls(id,guild_id,channel_id,owner_id,question,options_json,created_at) VALUES (1,'guild','channel','user','example poll','[]',1);
    INSERT INTO poll_votes VALUES (1,'user',0,1);
    INSERT INTO mini_sessions VALUES ('session','guild','channel','quiz','user','{}',10);
  `);
  return db;
}

function appliedVersions(db) {
  return db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map(row => row.version);
}

function tableRows(db, tables) {
  return Object.fromEntries(tables.map(table => [table, db.prepare(`SELECT * FROM ${table} ORDER BY 1, 2`).all()]));
}

function backupDirectories(directory) {
  return fs.readdirSync(directory).filter(name => name.startsWith('.after-hours-pre-v4-'));
}

test('Migration 4 sao lưu cả dữ liệu đã commit trong WAL và chỉ bỏ bảng cùng index đã nghỉ', t => {
  const {directory, file} = workspace(t);
  const previous = versionThree(file);
  try {
    assert.ok(fs.statSync(file + '-wal').size > 0);
    const retained = tableRows(previous, retainedTables);
    const retired = tableRows(previous, retiredTables);
    const db = openDatabase(file);

    try {
      assert.deepEqual(appliedVersions(db), [1, 2, 3, 4, 5]);
      const objects = db.prepare('SELECT name FROM sqlite_schema').all().map(row => row.name);
      for (const name of [...retiredTables, ...obsoleteIndexes]) assert.ok(!objects.includes(name), name);
      assert.deepEqual(tableRows(db, retainedTables), retained);
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    } finally { db.close(); }

    const names = backupDirectories(directory);
    assert.equal(names.length, 1);
    const snapshot = new DatabaseSync(join(directory, names[0], 'backup.sqlite'), {readOnly: true});
    try {
      assert.equal(snapshot.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
      assert.deepEqual(appliedVersions(snapshot), [1, 2, 3]);
      assert.deepEqual(tableRows(snapshot, retainedTables), retained);
      assert.deepEqual(tableRows(snapshot, retiredTables), retired);
    } finally { snapshot.close(); }
  } finally { previous.close(); }

  openDatabase(file).close();
  assert.equal(backupDirectories(directory).length, 1);
});

test('Migration 4 không đụng dữ liệu nếu không tạo được bản sao', t => {
  const {directory, file} = workspace(t);
  const previous = versionThree(file);
  try {
    const before = tableRows(previous, [...retainedTables, ...retiredTables]);
    const existingOpen = DatabaseSync.prototype.prepare;
    t.mock.method(DatabaseSync.prototype, 'prepare', function (statement) {
      if (statement === 'VACUUM INTO ?') throw Error('backup storage unavailable');
      return existingOpen.call(this, statement);
    });
    assert.throws(() => openDatabase(file), /backup storage unavailable/);
    assert.deepEqual(appliedVersions(previous), [1, 2, 3]);
    assert.deepEqual(tableRows(previous, [...retainedTables, ...retiredTables]), before);
    assert.deepEqual(backupDirectories(directory), []);
  } finally { previous.close(); }
});

test('Startup thay registry guild cũ bằng 37 lệnh và shutdown đóng SQLite', t => {
  const {directory, file} = workspace(t);
  const root = resolve(__dirname, '..');
  const expected = commands.map(command => command.toJSON());
  const program = `
    const assert = require('node:assert/strict');
    const {DatabaseSync} = require('node:sqlite');
    const root = process.argv[1];
    const {Client, Events} = require('node:module').createRequire(root + '/index.js')('discord.js');
    const {commands} = require(root + '/src/command-definitions');
    const scheduler = require(root + '/src/scheduler');
    const guildId = process.env.GUILD_ID;
    const retired = ${JSON.stringify(retiredCommands)};
    const originalClose = DatabaseSync.prototype.close;
    DatabaseSync.prototype.close = function() {
      originalClose.call(this);
      console.log('SQLite closed');
    };
    const expected = commands.map(command => command.toJSON());
    const remote = new Map([...expected.filter(command => command.name !== 'botchat'), ...retired.map(name => ({name, description:'old'}))]
      .map(command => [command.name, command]));
    let synced = false;
    Client.prototype.login = async function() {
      this.user = {tag:'OfflineTest', setActivity(){}};
      this.guilds.fetch = async id => {
        assert.equal(id, guildId);
        return {id, commands: {
          fetch: async () => remote,
          set: async payload => {
            assert.deepEqual(payload, expected);
            assert.equal(payload.length, 37);
            remote.clear();
            payload.forEach(command => remote.set(command.name, command));
            synced = true;
          }
        }};
      };
      this.emit(Events.ClientReady, this);
    };
    const start = scheduler.start;
    scheduler.start = (...args) => {
      assert.ok(synced);
      assert.ok(retired.every(name => !remote.has(name)));
      const stop = start(...args);
      setImmediate(() => process.emit('SIGTERM'));
      return async () => { await stop(); console.log('Scheduler stopped'); };
    };
    void require(root + '/index').main();
  `;
  const result = spawnSync(process.execPath, ['-e', program, root], {
    cwd: directory, encoding: 'utf8', timeout: 10000,
    env: {...process.env, DB_PATH: file, GUILD_ID: guildId, DISCORD_TOKEN: 'test.offline.token',
      DISCORD_CLIENT_SECRET: '', AI_API_KEY: '', ENABLE_MEMBERS_INTENT: 'false',
      MUSIC_ENABLED: 'false', DASHBOARD_ENABLED: 'false', BOT_CHAT_ENABLED: 'false'}
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Scheduler stopped/);
  assert.match(result.stdout, /SQLite closed/);
  const db = new DatabaseSync(file, {readOnly: true});
  try {
    const stored = db.prepare("SELECT value FROM settings WHERE guild_id=? AND key='commands_sha'").get(guildId);
    assert.equal(stored.value, createHash('sha256').update(JSON.stringify(expected)).digest('hex'));
    assert.deepEqual(appliedVersions(db), [1, 2, 3, 4, 5]);
    assert.deepEqual(backupDirectories(directory), []);
  } finally { db.close(); }
});

test('Help cũ và tương tác của tính năng đã bỏ dùng phản hồi mặc định', async () => {
  process.env.GUILD_ID = guildId;
  const {dispatch} = require('../src/dispatcher');
  const db = openDatabase(':memory:');
  const result = [];
  const interaction = {
    inGuild: () => true, isChatInputCommand: () => false, isButton: () => false, isStringSelectMenu: () => true,
    guildId, user: {id: 'user'}, customId: 'help:select', values: ['games'],
    async reply(payload) { result.push(payload); },
    async update(payload) { result.push(payload); }
  };
  try {
    await dispatch(interaction, db);
    assert.match(result[0].embeds[0].data.title, /Tổng quan/);
    assert.deepEqual(result[0].components[0].components[0].options.map(option => option.data.value),
      ['general','management','moderation','voice','music','ai']);
    for (const name of retiredCommands) {
      await dispatch({...interaction, isChatInputCommand: () => true, commandName: name}, db);
      assert.match(result.at(-1).content, /không được hỗ trợ/);
    }
    await dispatch({...interaction, isButton: () => true, customId: 'poll:vote:1:0'}, db);
    assert.match(result.at(-1).content, /không hợp lệ hoặc đã hết hạn/);
  } finally { db.close(); }
});
