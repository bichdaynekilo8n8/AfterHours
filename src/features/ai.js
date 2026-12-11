const config=require('../config');const {ephemeral,clean}=require('../utils');const {log,redact}=require('../logger');
const last=new Map();
async function handle(i){if(!config.aiEnabled||!config.aiKey||!config.aiModel||!config.aiUrl)return i.reply(ephemeral('✨ Tính năng AI chưa được bật hoặc cấu hình đủ trên hosting.'));
 const key=`${i.guildId}:${i.user.id}`;const previous=last.get(key)||0;if(Date.now()-previous<45000)return i.reply(ephemeral('⏳ Hãy đợi 45 giây giữa các lần hỏi AI.'));last.set(key,Date.now());
 const question=clean(i.options.getString('question',true),1200);if(!question)return i.reply(ephemeral('Hãy nhập câu hỏi.'));
 await i.deferReply();try{
  const response=await fetch(config.aiUrl,{method:'POST',signal:AbortSignal.timeout(20000),headers:{'Content-Type':'application/json','Authorization':`Bearer ${config.aiKey}`},body:JSON.stringify({model:config.aiModel,input:[{role:'system',content:'Bạn là trợ lý của server Discord After Hours. Trả lời bằng tiếng Việt, rõ ràng, ngắn gọn, không thực thi lệnh hoặc tự điều chỉnh quyền server.'},{role:'user',content:redact(question)}],max_output_tokens:650})});
  if(!response.ok)throw Error(`AI API HTTP ${response.status}`);const data=await response.json();const answer=redact(data.output_text||data.output?.flatMap(o=>o.content||[]).map(x=>x.text||'').join('\n')||'').trim();
  if(!answer)return i.editReply('AI không trả về nội dung.');const chunks=answer.match(/[\s\S]{1,1900}/g)||[];await i.editReply({content:`✨ **After Hours AI**\n${chunks.shift()}`,allowedMentions:{parse:[]}});
  for(const chunk of chunks.slice(0,3))await i.followUp({content:chunk,allowedMentions:{parse:[]}});
 }catch(e){log('WARN','AI call failed',e.message);await i.editReply('⚠️ Không thể gọi AI lúc này. Kiểm tra model, endpoint, hạn mức và cấu hình API.');}
}
module.exports={handle};
