const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { log, redact } = require('./logger');

const MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS settings(guild_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(guild_id, key));
   CREATE TABLE IF NOT EXISTS tickets(id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, owner_id TEXT NOT NULL, channel_id TEXT UNIQUE, status TEXT NOT NULL DEFAULT 'pending', created_at INTEGER NOT NULL, closed_at INTEGER, closed_by TEXT, transcript_path TEXT);
   CREATE UNIQUE INDEX IF NOT EXISTS idx_one_active_ticket ON tickets(guild_id, owner_id) WHERE status IN ('open','pending','closing');
   CREATE INDEX IF NOT EXISTS idx_ticket_channel ON tickets(channel_id);
   CREATE TABLE IF NOT EXISTS study_sessions(guild_id TEXT NOT NULL, user_id TEXT NOT NULL, phase TEXT NOT NULL, status TEXT NOT NULL, duration_ms INTEGER NOT NULL, remaining_ms INTEGER NOT NULL, ends_at INTEGER, elapsed_ms INTEGER NOT NULL DEFAULT 0, cycle INTEGER NOT NULL DEFAULT 0, channel_id TEXT, updated_at INTEGER NOT NULL, PRIMARY KEY(guild_id,user_id));
   CREATE TABLE IF NOT EXISTS study_stats(guild_id TEXT NOT NULL, user_id TEXT NOT NULL, total_seconds INTEGER NOT NULL DEFAULT 0, completed INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(guild_id,user_id));
   CREATE TABLE IF NOT EXISTS study_daily(guild_id TEXT NOT NULL, user_id TEXT NOT NULL, date TEXT NOT NULL, seconds INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(guild_id,user_id,date));
   CREATE TABLE IF NOT EXISTS todos(id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, user_id TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', due_at INTEGER, done_at INTEGER, created_at INTEGER NOT NULL);
   CREATE INDEX IF NOT EXISTS idx_todo_owner ON todos(guild_id,user_id,due_at);
   CREATE TABLE IF NOT EXISTS reminders(id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, user_id TEXT NOT NULL, channel_id TEXT, content TEXT NOT NULL, due_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at INTEGER NOT NULL, sent_at INTEGER);
   CREATE INDEX IF NOT EXISTS idx_reminder_due ON reminders(status,due_at);
   CREATE TABLE IF NOT EXISTS voice_rooms(channel_id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, owner_id TEXT NOT NULL, created_at INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS games(id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, name TEXT NOT NULL, added_by TEXT, UNIQUE(guild_id,name COLLATE NOCASE));
   CREATE TABLE IF NOT EXISTS polls(id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, channel_id TEXT NOT NULL, message_id TEXT, owner_id TEXT NOT NULL, question TEXT NOT NULL, options_json TEXT NOT NULL, ends_at INTEGER, closed_at INTEGER, allow_change INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS poll_votes(poll_id INTEGER NOT NULL, user_id TEXT NOT NULL, choice INTEGER NOT NULL, voted_at INTEGER NOT NULL, PRIMARY KEY(poll_id,user_id), FOREIGN KEY(poll_id) REFERENCES polls(id) ON DELETE CASCADE);
   CREATE TABLE IF NOT EXISTS mini_sessions(id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, owner_id TEXT NOT NULL, opponent_id TEXT, type TEXT NOT NULL, state_json TEXT NOT NULL, expires_at INTEGER NOT NULL);
   CREATE INDEX IF NOT EXISTS idx_minigame_expiration ON mini_sessions(expires_at);
   CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT, actor_id TEXT, action TEXT NOT NULL, details TEXT, created_at INTEGER NOT NULL);
   CREATE INDEX IF NOT EXISTS idx_audit_time ON audit(created_at DESC);`,
  `CREATE TABLE IF NOT EXISTS moderation_warnings(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    moderator_id TEXT NOT NULL,
    reason TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    removed_at INTEGER,
    removed_by TEXT
   );
   CREATE INDEX IF NOT EXISTS idx_warn_target ON moderation_warnings(guild_id,user_id,removed_at,id);
   CREATE TABLE IF NOT EXISTS channel_locks(
    guild_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    previous_send INTEGER NOT NULL CHECK(previous_send IN (-1,0,1)),
    locked_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY(guild_id,channel_id)
   );`,
  `ALTER TABLE tickets ADD COLUMN transcript_required INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE tickets ADD COLUMN transcript_status TEXT;
   ALTER TABLE tickets ADD COLUMN transcript_count INTEGER;
   ALTER TABLE voice_rooms ADD COLUMN lock_previous INTEGER;
   ALTER TABLE voice_rooms ADD COLUMN lock_pending TEXT;
   ALTER TABLE voice_rooms ADD COLUMN owner_baseline TEXT;
   ALTER TABLE voice_rooms ADD COLUMN owner_change TEXT;
   CREATE INDEX IF NOT EXISTS idx_voice_room_owner ON voice_rooms(guild_id,owner_id);
   CREATE TABLE IF NOT EXISTS voice_room_requests(
     guild_id TEXT NOT NULL, owner_id TEXT NOT NULL, marker TEXT NOT NULL UNIQUE,
     display_name TEXT NOT NULL, created_at INTEGER NOT NULL,
     PRIMARY KEY(guild_id,owner_id)
   );`,
  `DROP TABLE IF EXISTS study_sessions;
   DROP TABLE IF EXISTS study_stats;
   DROP TABLE IF EXISTS study_daily;
   DROP TABLE IF EXISTS todos;
   DROP TABLE IF EXISTS reminders;
   DROP TABLE IF EXISTS games;
   DROP TABLE IF EXISTS poll_votes;
   DROP TABLE IF EXISTS polls;
   DROP TABLE IF EXISTS mini_sessions;`,
  `CREATE TABLE botchat_requests(
     guild_id TEXT NOT NULL, actor_id TEXT NOT NULL, request_id TEXT NOT NULL,
     fingerprint TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending','done','failed','uncertain')),
     message_id TEXT, conversation_id TEXT, expires_at INTEGER NOT NULL,
     PRIMARY KEY(guild_id,actor_id,request_id)
   );
   CREATE INDEX idx_botchat_requests_expiry ON botchat_requests(expires_at);`
];

const BACKUP_BEFORE_VERSION = 4;

function backupForMigration(filename) {
  const directory = fs.mkdtempSync(path.join(path.dirname(path.resolve(filename)), '.after-hours-pre-v4-'));
  const destination = path.join(directory, 'backup.sqlite');
  try {
    // The migration connection holds the writer lock. Read from a separate connection so the snapshot includes committed WAL pages.
    const source = new DatabaseSync(filename, {readOnly: true});
    try {
      source.exec('PRAGMA synchronous=FULL');
      source.prepare('VACUUM INTO ?').run(destination);
    } finally {
      source.close();
    }
    log('INFO', 'Đã sao lưu SQLite trước migration', destination);
  } catch (error) {
    try { fs.unlinkSync(destination); } catch {}
    try { fs.rmdirSync(directory); } catch {}
    throw error;
  }
}

function openDatabase(filename) {
  const persistent = filename !== ':memory:';
  const existing = persistent && fs.existsSync(filename);
  if (persistent) fs.mkdirSync(path.dirname(filename), { recursive: true });
  const db = new DatabaseSync(filename);
  try {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
    if (persistent) db.exec('PRAGMA journal_mode=WAL;');
    db.exec('CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)');
    for (const [index, migration] of MIGRATIONS.entries()) {
      const version = index + 1;
      const applied = db.prepare('SELECT version FROM schema_migrations WHERE version=?');
      if (applied.get(version)) continue;
      db.exec('BEGIN IMMEDIATE');
      try {
        if (!applied.get(version)) {
          if (existing && version === BACKUP_BEFORE_VERSION) backupForMigration(filename);
          db.exec(migration);
          db.prepare('INSERT INTO schema_migrations VALUES(?,?)').run(version, Date.now());
        }
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
function setting(db,guildId,key,fallback='') {
  const record=db.prepare('SELECT value FROM settings WHERE guild_id=? AND key=?').get(guildId,key);
  return record ? record.value : fallback;
}
function setSetting(db,guildId,key,value) {
  db.prepare('INSERT INTO settings(guild_id,key,value) VALUES(?,?,?) ON CONFLICT(guild_id,key) DO UPDATE SET value=excluded.value').run(guildId,key,String(value));
}
function audit(db,guildId,actorId,action,details='') {
  db.prepare('INSERT INTO audit(guild_id,actor_id,action,details,created_at) VALUES(?,?,?,?,?)').run(guildId||null,actorId||null,action,redact(details).slice(0,500),Date.now());
}
module.exports={openDatabase,setting,setSetting,audit};
