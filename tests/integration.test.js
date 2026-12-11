const test=require('node:test');const assert=require('node:assert/strict');
const {REST}=require('discord.js');const {openDatabase}=require('../src/db');const tickets=require('../src/features/tickets');const voice=require('../src/features/voice');
const G='123456789012345678',U='234567890123456789',V='345678901234567890',C='456789012345678901';
function db(){return openDatabase(':memory:')}
test('Ticket mở hai lần vẫn chỉ có một kênh, ghi DB đúng',async t=>{
 const database=db();const channels=new Map();let created=0;
 const guild={id:G,client:{token:'test-only'},members:{fetchMe:async()=>({id:V,permissions:{has:()=>true}})},roles:{cache:new Map()},channels:{fetch:async id=>channels.get(id)||null}};
 t.mock.method(REST.prototype,'post',async function(_route,{body}){
  assert.equal(this.options.retries,0);
  created++;
  const channel={id:C,guildId:G,type:body.type,topic:body.topic,send:async()=>{}};
  channels.set(C,channel);
  return {id:C,guild_id:G};
 });
 const interaction={guild,user:{id:U},deferReply:async()=>{},editReply:async()=>{}};
 await tickets.create(interaction,database);assert.equal(created,1);
 await tickets.create(interaction,database);assert.equal(created,1);
 assert.equal(database.prepare("SELECT COUNT(*) n FROM tickets WHERE status='open'").get().n,1);
 database.close();
});
test('Voice State thay đổi không xóa phòng bình thường ngoài DB',async()=>{
 const database=db();let deleted=false;const guild={id:G,channels:{fetch:async()=>({id:C,members:new Map(),delete:async()=>{deleted=true}})}};
 await voice.onVoiceUpdate({channelId:C},{guild,id:U,channelId:null},database);
 assert.equal(deleted,false);database.close();
});
test('Auto Role chỉ chọn role thường và quyền của bot cao hơn',()=>{
 const {safeRole}=require('../src/features/settings');const {PermissionFlagsBits}=require('discord.js');const guild={id:G,members:{me:{roles:{highest:{comparePositionTo:()=>1}}}}};
 const role={id:V,managed:false,permissions:{has:x=>false}};
 assert.equal(safeRole(guild,role),true);assert.equal(safeRole(guild,{...role,permissions:{has:x=>x===PermissionFlagsBits.Administrator}}),false);
 assert.equal(safeRole(guild,{...role,managed:true}),false);guild.members.me.roles.highest.comparePositionTo=()=>-1;assert.equal(safeRole(guild,role),false);
});
