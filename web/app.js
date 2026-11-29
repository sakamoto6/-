'use strict';
const $ = (q, root = document) => root.querySelector(q);
const app = $('#app'), modal = $('#modal'), mb = $('#modalBody');
const apiOrigin = window.ATTENDANCE_API || '';
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const days = Array.from('一二三四五六日');
let token = sessionStorage.getItem('attendance-session') || '';
let state, config, loginRole = 'student', month = '', noticeTimer;
const pending = new Set();

function notify(message) {
  clearTimeout(noticeTimer);
  const node = $('#notice');
  node.textContent = message;
  node.hidden = false;
  noticeTimer = setTimeout(() => { node.hidden = true; }, 8000);
}
async function api(path, data, file = false) {
  if (apiOrigin.startsWith('https://script.google.com/')) return gasApi(apiOrigin,path,data,token,state?.student?.id);
  if (window.ATTENDANCE_API === null) throw Error('網站已發布，管理者尚未連接出勤後端。');
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  let body;
  if (data instanceof FormData) body = data;
  else if (data !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(data);
  }
  let response;
  try {
    response = await fetch(apiOrigin + '/api/' + path, {method: body === undefined ? 'GET' : 'POST', headers, body, cache:'no-store'});
  } catch { throw Error('無法連線到出勤服務，請確認網路後再試。'); }
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    if (response.status === 401 && token && !path.startsWith('login/')) signOutLocal();
    throw Error(result.error || '服務暫時無法使用，請稍後重試。');
  }
  return file ? response : response.json();
}
function doOnce(key, button, fn) {
  if (pending.has(key)) return;
  pending.add(key);
  if (button) button.disabled = true;
  return Promise.resolve().then(fn).catch(e => {
    const target = modal.open ? $('#dialogError') : $('#pageError');
    if (target) target.textContent = e.message;
    else notify(e.message);
  }).finally(() => {
    pending.delete(key);
    if (button) button.disabled = false;
  });
}
function signOutLocal() {
  token = ''; state = null; month = '';
  sessionStorage.removeItem('attendance-session');
  if (modal.open) modal.close();
  login();
}
const msgArea = '<p id="pageError" class="error" role="alert"></p>';
function notebook() {
  const cells = Array.from({length:25}, (_,i) => '<i class="'+([1,3,5,6,12,14,15,18,22].includes(i)?'busy ':'')+([3,14,18].includes(i)?'sun':'')+'"></i>').join('');
  return '<aside class="art" aria-hidden="true"><div class="notebook"><div class="rings">'+ '<i></i>'.repeat(7) +'</div><div class="paper-heading"><strong>每週課表</strong><span>WEEKLY</span></div><div class="paper-week">'+days.slice(0,5).map(d=>'<b>'+d+'</b>').join('')+'</div><div class="paper-grid">'+cells+'</div></div><div class="pencil"></div></aside>';
}
function login() {
  $('#headerAction').innerHTML = '<span class="date-label">'+esc(new Intl.DateTimeFormat('zh-TW',{year:'numeric',month:'long',day:'numeric',timeZone:'Asia/Taipei'}).format(new Date()))+'</span>';
  app.innerHTML = '<div class="intro"><h1>工讀出勤工作區</h1><p>請選擇身分，登入你的工作區。</p></div><div class="login-layout"><section class="login-card"><div class="roles" aria-label="登入身分"><button id="studentRole">學生入口</button><button id="taRole">助教入口</button></div><div id="loginPanel"></div></section>'+notebook()+'</div>';
  $('#studentRole').onclick = () => switchRole('student');
  $('#taRole').onclick = () => switchRole('ta');
  switchRole(loginRole);
}
function switchRole(role) {
  loginRole = role;
  $('#studentRole').setAttribute('aria-pressed',role==='student');
  $('#taRole').setAttribute('aria-pressed',role==='ta');
  const panel = $('#loginPanel');
  if (role === 'ta') {
    panel.innerHTML = '<h2>助教登入</h2><p>查看學生課表、寄送簽名提醒與產生出勤表。</p><form id="loginForm"><label class="field">帳號<input name="username" autocomplete="username" required></label><label class="field">密碼<input type="password" name="password" autocomplete="current-password" required></label><button class="btn full">登入助教工作區</button></form>'+msgArea;
    $('#loginForm').onsubmit = e => { e.preventDefault(); const form=e.currentTarget; doOnce('login', $('button',form), () => submitLogin('ta',Object.fromEntries(new FormData(form)))); };
  } else {
    panel.innerHTML = '<h2>學生登入</h2><p>輸入有效合約對應的學號，即可進入學生工作區。</p><form id="loginForm"><label class="field">學號<input name="studentId" required maxlength="30" autocomplete="off" autocapitalize="characters" placeholder="請輸入學號"></label><button class="btn full">進入學生工作區</button></form>'+msgArea;
    $('#loginForm').onsubmit=e=>{e.preventDefault();const form=e.currentTarget;doOnce('login',$('button',form),()=>submitLogin('student',{studentId:form.studentId.value}));};
  }
}
async function submitLogin(role,data) {
  const result=await api('login/'+role,data);
  token=result.token; sessionStorage.setItem('attendance-session',token);
  await refresh();
}
function termText() {
  if (!state.term) return '八月學期間空檔';
  const [start,end]=state.term;
  return start.replaceAll('-','/')+' – '+end.replaceAll('-','/');
}
function grid(slots, editable=false) {
  const set=new Set(slots);
  const rows=config.periods.map(([start,end],p)=>'<tr><th scope="row">'+(p+1)+' 節<small>'+start+'–'+end+'</small></th>'+days.map((d,i)=>{
    const key=(i+1)+'-'+(p+1), on=set.has(key);
    const text=on?'●':'';
    return '<td class="'+(on?'occupied':'')+'">'+(editable?'<button type="button" class="slot" data-slot="'+key+'" aria-label="週'+d+'第'+(p+1)+'節" aria-pressed="'+on+'">'+text+'</button>':(on?'<span aria-label="有課">●</span>':'<span class="visually-hidden">空堂</span>'))+'</td>';
  }).join('')+'</tr>').join('');
  return '<div class="table-scroll"><table class="schedule" aria-label="每週課表"><thead><tr><th scope="col">節次</th>'+days.map(d=>'<th scope="col">週'+d+'</th>').join('')+'</tr></thead><tbody>'+rows+'</tbody></table></div>';
}
const legend='<div class="legend"><span>有課</span><span>空堂</span></div>';
function dialog(title,html) {
  $('#modalTitle').textContent=title;
  mb.innerHTML=html+'<p class="error" id="dialogError" role="alert"></p>';
  if (!modal.open) modal.showModal();
}
$('#closeModal').onclick=()=>modal.close();
function detail(person) {
  const s=person.schedule;
  const original=s?.original?'<button class="link-btn" id="original">下載原始 PDF</button>':'';
  dialog(person.name+'的課表',s?'<p class="hint">'+esc(person.id)+' · 有效至 '+esc(s.ends)+'</p>'+grid(s.slots)+legend+'<div class="modal-foot">'+original+'</div>':'<p class="empty">這位學生尚未儲存本學期課表。</p>');
  if ($('#original')) $('#original').onclick=e=>doOnce('pdf',e.currentTarget,async()=>download(await api('original/'+encodeURIComponent(person.id),undefined,true),person.id+'.pdf'));
}
async function refresh() {
  if (!config) config=await api('config');
  state=await api('home'+(month?'?month='+encodeURIComponent(month):''));
  if (state.role==='ta') {
    if (!month) month=state.month;
    if (state.months.length && !state.months.includes(month)) {
      month=state.months[state.months.length-1];
      state=await api('home?month='+encodeURIComponent(month));
    }
  }
  $('#headerAction').innerHTML='<button class="link-btn" id="logout">登出</button>';
  $('#logout').onclick=e=>doOnce('logout',e.currentTarget,async()=>{await api('logout',{});signOutLocal();});
  if (state.role==='student') studentHome(); else taHome();
}
function pageHead(role,title) {
  return '<div class="section-title"><div><div class="role-label">'+role+'工作區</div><h1>'+esc(title)+'</h1><p class="term">'+termText()+'</p></div></div>';
}
function studentHome() {
  const person=state.student,s=person.schedule;
  app.innerHTML='<div class="dashboard">'+pageHead('學生','我的課表')+'<section class="card"><div class="card-header"><div><h2>'+esc(person.name)+' <span class="person-id">'+esc(person.id)+'</span></h2></div><span class="pill">'+(s?'已儲存':'尚未填寫')+'</span></div>'+
    (state.term?'<p>匯入學校的 PDF 課表，或點選每週有課的節次。重新儲存會取代本學期原有課表。</p><div class="actions work-actions"><button class="btn" id="import">匯入課表</button><button class="link-btn" id="manual">填寫課表</button>'+(s?.original?'<button class="link-btn" id="original">下載原始 PDF</button>':'')+'</div><input type="file" id="file" accept=".pdf,application/pdf" hidden><p class="hint">支援單頁文字版 PDF，檔案大小上限 5 MB。</p>':'<p>九月一日起開放新學期課表。</p>')+msgArea+'</section>'+
    (s?'<section class="card"><div class="card-header"><h2>每週課表</h2>'+legend+'</div>'+grid(s.slots)+'<p class="hint">最近儲存 '+esc(s.updated)+' · 保存至 '+esc(s.ends)+'</p></section>':'')+'</div>';
  if (!state.term) return;
  $('#import').onclick=()=>$('#file').click();
  $('#file').onchange=()=>{const file=$('#file').files[0];$('#file').value='';if (!file) return;
    doOnce('save',$('#import'),async()=>{const d=new FormData();d.append('file',file);await api('schedule',d);await refresh();notify('課表已匯入');});};
  $('#manual').onclick=()=>editGrid(s?.slots || []);
  if ($('#original')) $('#original').onclick=e=>doOnce('pdf',e.currentTarget,async()=>download(await api('original/'+encodeURIComponent(person.id),undefined,true),person.id+'.pdf'));
}
function editGrid(slots) {
  const chosen=new Set(slots);
  dialog('填寫每週課表','<p class="hint">點選有課的節次，再點一次即可取消。</p>'+grid(slots,true)+'<div class="modal-foot"><span class="hint" id="count"></span><button class="btn" id="saveGrid">儲存課表</button></div>');
  const count=()=>{$('#count').textContent='已選 '+chosen.size+' 節';}; count();
  mb.querySelectorAll('[data-slot]').forEach(b=>b.onclick=()=>{
    const k=b.dataset.slot;
    if (chosen.has(k)) chosen.delete(k); else chosen.add(k);
    b.setAttribute('aria-pressed',chosen.has(k)); b.textContent=chosen.has(k)?'●':'';
    b.parentElement.classList.toggle('occupied',chosen.has(k));count();
  });
  $('#saveGrid').onclick=e=>doOnce('save',e.currentTarget,async()=>{await api('schedule',{slots:[...chosen]});modal.close();await refresh();notify('課表已儲存');});
}
function taHome() {
  const cards=state.students.map((s,i)=>'<article class="person card"><div class="person-top"><div><label class="person-select"><input type="checkbox" class="student-check" value="'+esc(s.id)+'" aria-label="勾選 '+esc(s.name)+'"><span><strong>'+esc(s.name)+'</strong><br><span class="person-id">'+esc(s.id)+'</span></span></label></div><span class="pill">'+(s.schedule?'已交課表':'未交課表')+'</span></div><p class="email">'+esc(s.email||'尚未登記電子郵件')+'</p><div class="actions" data-index="'+i+'"><button class="link-btn" data-act="view">查看課表</button><button class="link-btn" data-act="email">'+(s.email?'編輯信箱':'新增信箱')+'</button><button class="link-btn" data-act="remind">提醒簽名</button><button class="link-btn" data-act="form">產生出勤表</button></div></article>').join('');
  const monthOptions=state.months.map(m=>'<option value="'+esc(m)+'">'+esc(m.replace('-',' 年 '))+' 月</option>').join('');
  app.innerHTML='<div class="dashboard">'+pageHead('助教','工讀出勤管理')+'<section class="card"><div class="card-header"><h2>出勤表與簽名提醒</h2><label class="align-select">出勤月份<select id="month">'+monthOptions+'</select></label></div><label class="person-select"><input type="checkbox" id="selectAll">全選學生</label><p id="selectionCount" class="hint">已勾選 0 人</p><div class="actions"><button class="btn" id="allForms" disabled>產生勾選學生出勤表</button><button class="link-btn" id="allReminders" disabled>提醒勾選學生簽名</button></div><p class="hint">出勤表依合約與課表預排。簽名前請依實際出勤核對日期、時段與金額。</p>'+msgArea+'</section><section class="card"><h2>合約管理</h2><p class="hint">上傳校方文字版 PDF 合約。合約內無學號欄位，請輸入對應學號；姓名、聘期、計畫與薪資會由 PDF 擷取。</p><form id="contractForm"><label class="field">學號<input name="studentId" required maxlength="8" pattern="[A-Za-z][0-9]{7}" autocapitalize="characters"></label><label class="field">健保狀態<select name="insuranceBasis" required><option value="school">依校方合約</option><option value="outside_employer">校外雇主投保</option><option value="limited_student">學生兼任限制</option></select></label><label class="field">合約 PDF<input type="file" name="file" accept=".pdf,application/pdf" required></label><button class="btn">上傳合約</button></form></section><h2 class="roster-heading">學生名單 <span class="pill">'+state.students.length+' 人</span></h2><div class="roster">'+(cards||'<p class="empty">此月份沒有有效合約的學生。</p>')+'</div></div>';
  $('#month').value=month;$('#month').onchange=e=>{month=e.target.value;doOnce('month',e.target,refresh);};
  $('#contractForm').onsubmit=e=>{e.preventDefault();const form=e.currentTarget;doOnce('contract',$('button',form),async()=>{const data=new FormData(form);const r=await api('contracts',data);await refresh();notify(r.student+'的合約已新增');});};
  const updateSelection=()=>{const total=state.students.length,count=selectedStudents().length;$('#selectionCount').textContent='已勾選 '+count+' 人';$('#allForms').disabled=!count;$('#allReminders').disabled=!count;$('#selectAll').checked=total>0&&count===total;$('#selectAll').indeterminate=count>0&&count<total;};
  $('#selectAll').onchange=e=>{document.querySelectorAll('.student-check').forEach(b=>b.checked=e.target.checked);updateSelection();};
  document.querySelectorAll('.student-check').forEach(b=>b.onchange=updateSelection);
  $('#allForms').onclick=e=>forms(null,e.currentTarget,selectedStudents());
  $('#allReminders').onclick=()=>reminder(null,selectedStudents());
  $('.roster').onclick=e=>{
    const b=e.target.closest('button[data-act]'); if (!b) return;
    const s=state.students[Number(b.parentElement.dataset.index)];
    if (b.dataset.act==='view') detail(s);
    if (b.dataset.act==='email') contact(s);
    if (b.dataset.act==='remind') reminder(s);
    if (b.dataset.act==='form') forms(s,b);
  };
}
function selectedStudents(){return [...document.querySelectorAll('.student-check:checked')].map(b=>b.value);}
function contact(s) {
  dialog(s.name+'的電子郵件','<form id="emailForm"><label class="field">電子郵件<input required type="email" maxlength="254" value="'+esc(s.email)+'" name="email" autocomplete="off"></label><p class="hint">簽名提醒會寄到這個地址。</p><div class="modal-foot"><button class="btn">儲存信箱</button></div></form>');
  $('#emailForm').onsubmit=e=>{e.preventDefault();const form=e.currentTarget;doOnce('contact',$('button',form),async()=>{await api('contact',{studentId:s.id,email:form.email.value});modal.close();await refresh();notify('電子郵件已儲存');});};
}
function reminder(s,selectedIds=null) {
  const people=s?[s]:state.students.filter(x=>selectedIds?.includes(x.id)), recipients=people.filter(x=>x.email);
  const missing=people.filter(x=>!x.email).map(x=>x.name);
  dialog('寄送簽名提醒','<p>收件人：'+(recipients.length?recipients.map(x=>esc(x.name)+'（'+esc(x.email)+'）').join('、'):'尚無可寄送的信箱')+'</p>'+(missing.length?'<p class="hint">尚未登記信箱：'+esc(missing.join('、'))+'</p>':'')+(recipients.length?'<div class="modal-foot"><button class="btn" id="sendMail">寄送 '+recipients.length+' 封提醒</button></div>':''));
  if ($('#sendMail')) $('#sendMail').onclick=e=>doOnce('sendMail',e.currentTarget,async()=>{
    const r=await api('reminders',s?{studentId:s.id,month}:{studentIds:selectedIds,month});
    dialog('提醒寄送結果','<p>寄信服務已接受 '+r.sent.length+' 封提醒。</p>'+(r.sent.length?'<p class="hint">'+esc(r.sent.join('、'))+'</p>':'')+(r.failed.length?'<p class="error">'+esc(r.failed.join('、'))+'</p>':''));
  });
}
function forms(s,button,selectedIds=null) {
  doOnce('forms',button,async()=>{
    $('#pageError').textContent='';
    const r=await api('forms',{studentId:s?.id??null,studentIds:selectedIds,month:month||null},true);
    const disposition=r.headers.get('Content-Disposition')||'';
    const match=disposition.match(/filename\*=UTF-8''([^;]+)/i);
    await download(r,match?decodeURIComponent(match[1]):'工讀出勤表'+(r.headers.get('Content-Type')?.includes('zip')?'.zip':'.xlsx'));
    notify('出勤表已產生，請於簽名前核對');
  });
}
async function download(response,filename) {
  const url=URL.createObjectURL(await response.blob());
  const link=document.createElement('a');link.href=url;link.download=filename;
  document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
}
async function start() {
  login();
  try {
    config=await api('config');
    if (token) await refresh();
    else if (loginRole==='student') switchRole('student');
  } catch(e) { if ($('#pageError')) $('#pageError').textContent=e.message; }
}
start();
