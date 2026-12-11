const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const config = require('../src/config');
const {backupDatabase, copyDatabase, checkDatabase} = require('../src/db-backup');
const {redact} = require('../src/logger');

const [action, source, target] = process.argv.slice(2);
try {
  if (action === 'backup' || action === 'snapshot') {
    const directory = source || process.env.BACKUP_DIR || path.join(path.dirname(config.dbPath),'backups');
    console.log(backupDatabase(config.dbPath,directory,action === 'backup' ? Number(process.env.BACKUP_KEEP || 7) : null));
  } else if (action === 'restore' && source && target) {
    console.log(copyDatabase(source,target));
  } else if (action === 'check') {
    const db = new DatabaseSync(source || config.dbPath,{readOnly:true});
    try { checkDatabase(db,true); console.log('SQLite integrity: ok'); } finally { db.close(); }
  } else {
    throw Error('Dùng backup [thư mục], snapshot [thư mục], check [file] hoặc restore <bản sao> <file mới>.');
  }
} catch (error) { console.error(redact(error.message)); process.exitCode=1; }
