const test=require('node:test');const assert=require('node:assert/strict');
const {commands}=require('../src/command-definitions');const {isTicketChannel}=require('../src/features/tickets');const {openDatabase,setting,setSetting}=require('../src/db');
const {escapeHtml}=require('../src/utils');
const {validateSettings}=require('../src/dashboard/server');
function makeDb(){return openDatabase(':memory:')}
const sample=(name)=>commands.find(c=>c.name===name).toJSON();
test('37 slash commands đúng JSON, không trùng và giữ hai lệnh cũ',()=>{
 const data=commands.map(c=>c.toJSON());const names=data.map(c=>c.name);assert.equal(data.length,37);assert.equal(new Set(names).size,names.length);assert.ok(names.includes('ticketpanel')&&names.includes('close'));for(const c of data)assert.ok(c.description&&c.name);
 for(const name of ['config','ticket','voice'])assert.ok(sample(name).options.length);
});
test('Từng nhóm có các subcommands cốt lõi',()=>{
 const expected={config:['welcome','goodbye','autorole','ticket','voice','modlog'],ticket:['setup','close','add','remove'],voice:['lock','unlock','limit','rename','kick','claim','transfer','info'],botchat:['say','reply','embed','edit','delete','dm']};
 for(const [name,subs] of Object.entries(expected))assert.deepEqual(sample(name).options.map(o=>o.name),subs);
});
test('SQLite migration có đầy đủ bảng và ràng buộc ticket không mở trùng',()=>{
 const db=makeDb();const rows=db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r=>r.name);
 for(const name of ['tickets','settings','voice_rooms','voice_room_requests','moderation_warnings','channel_locks','audit','botchat_requests'])assert.ok(rows.includes(name));
 db.prepare('INSERT INTO tickets(guild_id,owner_id,created_at) VALUES(?,?,?)').run('g','u',1);
 assert.throws(()=>db.prepare('INSERT INTO tickets(guild_id,owner_id,created_at) VALUES(?,?,?)').run('g','u',1),/UNIQUE/);
 db.prepare("UPDATE tickets SET status='closed' WHERE guild_id=?").run('g');
 db.prepare('INSERT INTO tickets(guild_id,owner_id,created_at) VALUES(?,?,?)').run('g','u',1);db.close();
});
test('SQLite settings update và đóng DB không có lỗi',()=>{const db=makeDb();assert.equal(setting(db,'g','x','default'),'default');setSetting(db,'g','x','1');setSetting(db,'g','x','2');assert.equal(setting(db,'g','x'),'2');db.close();});
test('Phân biệt ticket bằng prefix topic',()=>{assert.equal(isTicketChannel({topic:'after-hours-ticket:123366789012336678'}),true);assert.equal(isTicketChannel({topic:'normal'}),false);assert.equal(isTicketChannel(null),false);});
test('Escape HTML bảo vệ nội dung transcript',()=>{
 assert.equal(escapeHtml('<script>"'), '&lt;script&gt;&quot;');
});
test('Dashboard chỉ nhận trường cấu hình cho phép',()=>{
 const guild={id:'123366789012336678',roles:{cache:new Map()},channels:{cache:new Map()}};
 assert.deepEqual(validateSettings({ticket_transcript:'true',welcome_channel:''},guild),[['ticket_transcript','true'],['welcome_channel','']]);
 assert.throws(()=>validateSettings({discord_token:'secret'},guild));assert.throws(()=>validateSettings({ticket_transcript:'maybe'},guild));assert.throws(()=>validateSettings({welcome_channel:'123'},guild));
});
