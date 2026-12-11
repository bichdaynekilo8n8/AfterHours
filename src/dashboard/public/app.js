'use strict';
const $=id=>document.getElementById(id);const escape=s=>String(s??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
let csrf='',view='overview',viewRevision=0,channels=[],roles=[];
async function api(endpoint,method='GET',body){const response=await fetch(endpoint,{method,credentials:'same-origin',headers:{...(body?{'Content-Type':'application/json'}:{}),...(method==='POST'?{'X-CSRF-Token':csrf}:{})},body:body?JSON.stringify(body):undefined});if(!response.ok){const err=await response.json().catch(()=>({error:'Yêu cầu thất bại'}));throw Error(err.error||response.status)}return response.json();}
const time=ms=>ms?new Date(ms).toLocaleString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh'}):'—';
const table=(head,rows)=>`<div class="table-wrap"><table><thead><tr>${head.map(h=>`<th>${escape(h)}</th>`).join('')}</tr></thead><tbody>${rows.length?rows.map(c=>`<tr>${c.map(x=>`<td>${x}</td>`).join('')}</tr>`).join(''):`<tr><td colspan="${head.length}" class="empty">Chưa có dữ liệu</td></tr>`}</tbody></table></div>`;
const card=(name,value,detail)=>`<div class="card"><div class="label">${escape(name)}</div><div class="big">${escape(value)}</div><div class="detail">${escape(detail||'After Hours')}</div></div>`;
async function renderOverview(current){let data=await api('/api/overview');if(!current())return;$('content').innerHTML=`<div class="cards">${card('Trạng thái bot',data.status,'Đang kết nối với Discord')}${card('Thành viên',data.memberCount,'Server hiện tại')}${card('Ticket đang mở',data.openTickets,'Cần được hỗ trợ')}${card('Số server',data.serverCount,'Đang có bot hoạt động')}${card('Uptime',`${Math.floor(data.uptime/3600)}h ${Math.floor((data.uptime%3600)/60)}m`,'Từ lần khởi động gần nhất')}</div><div class="panel"><h2>🌙 Welcome to After Hours</h2><p>Theo dõi ticket, phòng Voice và hoạt động quản trị của server.</p></div>`;}
function optionList(data,chosen,filter){
 const available=data.filter(filter);
 const unavailable=chosen&&!available.some(o=>o.id===chosen)?`<option value="${escape(chosen)}" selected>Không còn khả dụng</option>`:'';
 return '<option value="">— Không chọn / Tắt —</option>'+unavailable+available.map(o=>`<option value="${escape(o.id)}" ${o.id===chosen?'selected':''}>${escape(o.name)}</option>`).join('');
}
async function renderSettings(current){const settings=await api('/api/settings');channels=await api('/api/channels');roles=await api('/api/roles');if(!current())return;const fields=[['welcome_channel','Kênh Welcome',channels,c=>c.type===0],['goodbye_channel','Kênh Goodbye',channels,c=>c.type===0],['modlog_channel','Kênh nhật ký kiểm duyệt',channels,c=>c.type===0],['auto_role','Auto Role',roles,r=>r.autoAllowed],['ticket_category','Nhóm kênh Ticket',channels,c=>c.type===4],['ticket_staff_role','Role hỗ trợ Ticket',roles,()=>true],['voice_lobby','Kênh tạo Voice',channels,c=>c.type===2]];
 $('content').innerHTML=`<div class="panel"><h2>⚙️ Thiết lập server</h2><p>Thay đổi các kênh và role ngay tại đây. Hệ thống kiểm tra quyền và dữ liệu ở server.</p><form id="settings-form"><div class="settings-grid">${fields.map(([key,label,items,filter])=>`<div class="field"><label for="s_${key}">${escape(label)}</label><select id="s_${key}" name="${key}">${optionList(items,settings[key],filter)}</select></div>`).join('')}<div class="field"><label for="s_ticket_transcript">Lưu transcript ticket</label><select id="s_ticket_transcript" name="ticket_transcript"><option value="false" ${settings.ticket_transcript!=='true'?'selected':''}>Tắt</option><option value="true" ${settings.ticket_transcript==='true'?'selected':''}>Bật (tối đa 500 tin nhắn)</option></select></div></div><button class="btn" type="submit">Lưu cấu hình</button> <span class="message" id="save-status"></span></form></div>`;
 const form=$('settings-form'), status=$('save-status'), button=form.querySelector('[type=submit]');
 const saved=Object.fromEntries(new FormData(form));
 form.addEventListener('submit',async e=>{
  e.preventDefault();
  if(button.disabled)return;
  const changes=Object.fromEntries([...new FormData(form)].filter(([key,value])=>value!==saved[key]));
  if(!Object.keys(changes).length){status.textContent='Chưa có thay đổi.';return;}
  button.disabled=true;
  status.textContent='Đang lưu...';
  try{
   await api('/api/settings','POST',changes);
   Object.assign(saved,changes);
   status.textContent='✓ Đã lưu thành công';
  }catch(err){status.textContent='⚠ '+err.message;}
  finally{button.disabled=false;}
 });
}
async function renderVoice(current){const rows=await api('/api/voice');if(!current())return;$('content').innerHTML=`<div class="panel"><h2>🔊 Phòng Voice đang quản lý</h2>${table(['Mã phòng','Chủ phòng','Thành viên','Thời gian tạo'],rows.map(r=>[escape(r.channel_id),escape(r.owner_id),escape(r.memberCount),escape(time(r.created_at))]))}</div>`;}
function transcriptCell(ticket){
 if(ticket.has_transcript){
  const label={limited:'Xem 500 tin gần nhất',recovered:'Xem bản phục hồi'}[ticket.transcript_status]||'Xem';
  return `<a href="/api/transcript?id=${encodeURIComponent(ticket.id)}" target="_blank" rel="noopener">${label}</a>`;
 }
 return {pending:'Đang lưu',missing:'Bị thiếu',failed:'Lưu thất bại'}[ticket.transcript_status]||'—';
}
async function renderTickets(current){const rows=await api('/api/tickets');if(!current())return;$('content').innerHTML=`<div class="panel"><h2>🎫 Danh sách ticket</h2>${table(['Mã','Người tạo','Trạng thái','Ngày tạo','Transcript'],rows.map(r=>[escape('#'+r.id),escape(r.owner_id),`<span class="pill ${r.status==='open'?'':'closed'}">${escape(r.status)}</span>`,escape(time(r.created_at)),transcriptCell(r)]))}</div>`;}
async function renderLogs(current){const rows=await api('/api/logs');if(!current())return;$('content').innerHTML=`<div class="panel"><h2>≡ Nhật ký hoạt động quản trị</h2>${table(['Thời gian','Người thực hiện','Sự kiện','Thông tin'],rows.map(r=>[escape(time(r.created_at)),escape(r.actor_id||'system'),escape(r.action),escape(r.details||'—')]))}</div><div class="panel"><h2>🛡️ Nhật ký hệ thống</h2><div class="field"><label for="log-level">Lọc cấp độ</label><select id="log-level"><option value="ALL">Tất cả</option><option value="INFO">INFO</option><option value="WARN">WARN</option><option value="ERROR">ERROR</option></select></div><div id="system-log-rows"></div></div>`;
 async function refresh(){const level=$('log-level').value;const events=await api('/api/system-logs?level='+encodeURIComponent(level));if(!current())return;$('system-log-rows').innerHTML=table(['Log'],events.map(line=>[escape(line)]));}
 $('log-level').addEventListener('change',()=>refresh().catch(console.error));await refresh();}

const renderers={overview:renderOverview,settings:renderSettings,voice:renderVoice,tickets:renderTickets,logs:renderLogs,botchat:()=>window.AfterHoursBotChat.mount($('content'),csrf)};
const titles={overview:['Tổng quan','Theo dõi hoạt động của bot và server.'],settings:['Cấu hình server','Thiết lập tự động hóa và phân quyền.'],voice:['Voice','Những căn phòng do bot tạo ra.'],tickets:['Tickets','Theo dõi yêu cầu hỗ trợ riêng tư.'],logs:['Nhật ký','Các thay đổi và sự kiện được lưu lại.'],botchat:['Bot Chat','Trò chuyện dưới danh nghĩa After Hours Bot.']};
async function setView(name){const revision=++viewRevision;const current=()=>revision===viewRevision;if(view==='botchat')window.AfterHoursBotChat.unmount();view=name;document.querySelectorAll('.nav-button').forEach(b=>b.classList.toggle('active',b.dataset.view===name));$('page-title').textContent=titles[name][0];$('subtitle').textContent=titles[name][1];$('content').innerHTML='<div class="panel">Đang tải dữ liệu...</div>';try{await renderers[name](current)}catch(e){if(current())$('content').innerHTML=`<div class="panel"><h2>⚠️ Không thể tải</h2><p>${escape(e.message)}</p></div>`}}
async function init(){try{const me=await api('/api/me');csrf=me.csrf;$('username').textContent=me.username;document.querySelectorAll('.nav-button').forEach(b=>b.classList.toggle('hidden',b.dataset.view==='botchat'?!me.botChat:!me.dashboard));$('shell').classList.remove('hidden');$('login').classList.add('hidden');await setView(me.dashboard?'overview':'botchat');}catch{$('login').classList.remove('hidden');$('shell').classList.add('hidden');}}
document.querySelectorAll('.nav-button').forEach(b=>b.addEventListener('click',()=>setView(b.dataset.view)));
$('logout').addEventListener('click',async()=>{window.AfterHoursBotChat.unmount();try{await api('/api/logout','POST')}finally{location.href='/'}});
void init();
