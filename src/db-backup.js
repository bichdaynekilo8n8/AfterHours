const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {DatabaseSync} = require('node:sqlite');

const SNAPSHOT = /^after-hours-\d{8}T\d{9}Z-[a-f0-9-]{36}\.sqlite$/;

function checkDatabase(db, full = false) {
  const result = db.prepare(full ? 'PRAGMA integrity_check' : 'PRAGMA quick_check').all();
  if (result.length !== 1 || Object.values(result[0])[0] !== 'ok') throw Error('Kiểm tra toàn vẹn SQLite thất bại.');
}

function copyDatabase(sourcePath, destination) {
  const sourceFile = path.resolve(sourcePath);
  const target = path.resolve(destination);
  if (!fs.statSync(sourceFile).isFile()) throw Error('Nguồn sao lưu phải là file SQLite.');
  fs.mkdirSync(path.dirname(target), {recursive: true, mode: 0o700});
  for (const file of [target, `${target}-wal`, `${target}-shm`, `${target}-journal`]) {
    if (fs.existsSync(file)) throw Error('Đích hoặc file phụ SQLite đã tồn tại. Hãy chọn đường dẫn mới.');
  }
  const directory = fs.mkdtempSync(path.join(path.dirname(target), '.after-hours-snapshot-'));
  const temporary = path.join(directory, 'backup.sqlite');
  try {
    const source = new DatabaseSync(sourceFile, {readOnly: true});
    try {
      source.exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;');
      source.prepare('VACUUM INTO ?').run(temporary);
    } finally { source.close(); }
    const snapshot = new DatabaseSync(temporary, {readOnly: true});
    try { checkDatabase(snapshot, true); } finally { snapshot.close(); }
    fs.chmodSync(temporary, 0o600);
    // Publish atomically without ever replacing a target created by another process.
    fs.linkSync(temporary, target);
    return target;
  } finally {
    try { fs.unlinkSync(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    fs.rmdirSync(directory);
  }
}

function retainBackups(directory, keep) {
  if (!Number.isInteger(keep) || keep < 1 || keep > 90) throw Error('BACKUP_KEEP phải từ 1 đến 90.');
  const files = fs.readdirSync(directory,{withFileTypes:true}).filter(file=>file.isFile() && SNAPSHOT.test(file.name));
  files.sort((a,b)=>b.name.localeCompare(a.name));
  for (const file of files.slice(keep)) {
    try { fs.unlinkSync(path.join(directory,file.name)); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

function backupDatabase(source, directory, keep = 7) {
  if (keep !== null && (!Number.isInteger(keep) || keep < 1 || keep > 90)) throw Error('BACKUP_KEEP phải từ 1 đến 90.');
  const timestamp = new Date().toISOString().replace(/[-:.]/g, '');
  const destination = copyDatabase(source, path.join(directory, `after-hours-${timestamp}-${randomUUID()}.sqlite`));
  if (keep !== null) retainBackups(directory, keep);
  return destination;
}

module.exports = {checkDatabase, copyDatabase, backupDatabase};
