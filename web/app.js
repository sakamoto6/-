'use strict';
const $ = (q, root = document) => root.querySelector(q);
const app = $('#app'), modal = $('#modal'), mb = $('#modalBody');
const apiOrigin = window.ATTENDANCE_API || '';
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const days = Array.from('一二三四五六日');
let token = sessionStorage.getItem('attendance-session') || '';
let state, config, loginRole = 'student', month = '', noticeTimer, lineResult = '', studentPage = 0;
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
  token = ''; state = null; month = ''; lineResult = ''; studentPage = 0;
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
    panel.innerHTML = '<h2>助教登入</h2><p>查看學生課表與下載已提交的出勤表。</p><form id="loginForm"><label class="field">帳號<input name="username" autocomplete="username" required></label><label class="field">密碼<input type="password" name="password" autocomplete="current-password" required></label><button class="btn full">登入助教工作區</button></form>'+msgArea;
    $('#loginForm').onsubmit = e => { e.preventDefault(); const form=e.currentTarget; doOnce('login', $('button',form), () => submitLogin('ta',Object.fromEntries(new FormData(form)))); };
  } else {
    panel.innerHTML = '<h2>學生登入</h2><p>輸入合約對應的學號；合約結束後六個月內仍可登入。</p><form id="loginForm"><label class="field">學號<input name="studentId" required maxlength="30" autocomplete="off" autocapitalize="characters" placeholder="請輸入學號"></label><button class="btn full">進入學生工作區</button></form>'+msgArea;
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
  const schedulePage='<section class="book-page" id="schedulePage"'+(studentPage===0?'':' hidden')+'><div class="book-page-heading"><span>01 / 課表</span><h2>我的課表</h2></div><section class="card"><div class="card-header"><div><h2>'+esc(person.name)+' <span class="person-id">'+esc(person.id)+'</span></h2></div><span class="pill">'+(s?'已儲存':'尚未填寫')+'</span></div>'+
    (state.term?'<p>匯入學校的 PDF 課表，或點選每週有課的節次。重新儲存會取代本學期原有課表。</p><div class="actions work-actions"><button class="btn" id="import">匯入課表</button><button class="link-btn" id="manual">填寫課表</button>'+(s?.original?'<button class="link-btn" id="original">下載原始 PDF</button>':'')+'</div><input type="file" id="file" accept=".pdf,application/pdf" hidden><p class="hint">支援單頁文字版 PDF，檔案大小上限 5 MB。</p>':'<p>九月一日起開放新學期課表。</p>')+msgArea+'</section>'+
    (s?'<section class="card"><div class="card-header"><h2>每週課表</h2>'+legend+'</div>'+grid(s.slots)+'<p class="hint">最近儲存 '+esc(s.updated)+' · 保存至 '+esc(s.ends)+'</p></section>':'')+'</section>';
  const attendancePage='<section class="book-page" id="attendancePage"'+(studentPage===1?'':' hidden')+'><div class="book-page-heading"><span>02 / 出勤表</span><h2>我的出勤表</h2></div>'+
    (state.months?.length?'<section class="card"><div class="card-header"><label class="align-select">出勤月份<select id="studentMonth">'+state.months.map(m=>'<option value="'+esc(m)+'">'+esc(m.slice(0,4))+' 年 '+Number(m.slice(5))+' 月</option>').join('')+'</select></label></div><p id="attendanceStatus" class="hint" role="status"></p><p class="hint">推薦時段會盡量安排在月初。請確認日期與時間，必要時手動修改，再提交給助教下載。</p><div class="actions"><button class="btn" id="recommend">推薦出勤表</button></div></section>':'<p class="empty">目前沒有可填寫的出勤月份。</p>')+'</section>';
  app.innerHTML='<div class="dashboard student-dashboard">'+pageHead('學生',studentPage===0?'我的課表':'我的出勤表')+'<nav class="book-nav" aria-label="學生頁面"><button type="button" id="pageSchedule" aria-current="'+(studentPage===0?'page':'false')+'">我的課表</button><button type="button" id="pageAttendance" aria-current="'+(studentPage===1?'page':'false')+'">我的出勤表</button></nav><div class="student-book"><div class="book-binding" aria-hidden="true"></div><div class="book-paper">'+schedulePage+attendancePage+'</div></div><div class="book-footer"><button class="link-btn" type="button" id="pagePrevious"'+(studentPage===0?' disabled':'')+'>← 上一頁</button><span id="bookPageNumber">'+(studentPage+1)+' / 2</span><button class="link-btn" type="button" id="pageNext"'+(studentPage===1?' disabled':'')+'>下一頁 →</button></div></div>';
  let turning=false;
  const switchPage=next=>{
    if(next===studentPage||turning)return;
    const paper=$('.book-paper');
    const show=()=>{studentPage=next;$('#schedulePage').hidden=next!==0;$('#attendancePage').hidden=next!==1;$('#pageSchedule').setAttribute('aria-current',next===0?'page':'false');$('#pageAttendance').setAttribute('aria-current',next===1?'page':'false');$('#pagePrevious').disabled=next===0;$('#pageNext').disabled=next===1;$('#bookPageNumber').textContent=(next+1)+' / 2';$('.student-dashboard h1').textContent=next===0?'我的課表':'我的出勤表';paper.scrollIntoView({block:'start',behavior:'smooth'});};
    if(window.matchMedia('(prefers-reduced-motion: reduce)').matches){show();return;}
    turning=true;
    const scheduleScroll=$('#schedulePage').scrollTop;
    const sheet=$('#schedulePage').cloneNode(true);
    sheet.removeAttribute('id');sheet.hidden=false;sheet.inert=true;sheet.setAttribute('aria-hidden','true');
    sheet.classList.add('book-flip-sheet',next===1?'book-flip-forward':'book-flip-backward');
    if(next===1)show();
    paper.append(sheet);
    sheet.scrollTop=scheduleScroll;
    setTimeout(()=>{if(next===0)show();sheet.remove();turning=false;},520);
  };
  $('#pageSchedule').onclick=()=>switchPage(0);$('#pageAttendance').onclick=()=>switchPage(1);
  $('#pagePrevious').onclick=()=>switchPage(0);$('#pageNext').onclick=()=>switchPage(1);
  if ($('#studentMonth')) {const parts=Object.fromEntries(new Intl.DateTimeFormat('en-US',{year:'numeric',month:'2-digit',timeZone:'Asia/Taipei'}).formatToParts(new Date()).map(p=>[p.type,p.value]));const current=parts.year+'-'+parts.month;$('#studentMonth').value=state.months.includes(current)?current:state.months.at(-1);const showStatus=()=>{const record=state.attendance?.[$('#studentMonth').value]||{status:'none'};$('#attendanceStatus').textContent=record.status==='returned'?'已退回修改。退回原因：'+record.returnReason:record.status==='submitted'?'已提交給助教。':'尚未提交出勤表。';$('#recommend').textContent=record.status==='returned'?'修改退回的出勤表':'推薦出勤表';};$('#studentMonth').onchange=showStatus;showStatus();$('#recommend').onclick=e=>doOnce('recommend',e.currentTarget,async()=>{const selected=$('#studentMonth').value;const payload=await api('recommendation',{month:selected});editAttendance(selected,await recommendAttendance(payload));});}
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
function editAttendance(selectedMonth,initial) {
  const rows=initial.map(r=>({...r}));
  const clock=n=>String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0');
  const minutes=value=>{const [hour,minute]=value.split(':').map(Number);return hour*60+minute;};
  dialog(selectedMonth+' 出勤表','<p class="hint">請核對推薦時段。可修改日期與起迄時間，增減時段後仍須符合合約工時、課表及校曆限制。</p><div id="attendanceRows"></div><div class="modal-foot"><button class="btn" id="submitAttendance">確認並提交出勤表</button></div>');
  const render=()=>{
    $('#attendanceRows').innerHTML=rows.map((r,i)=>'<div class="attendance-row" data-row="'+i+'"><strong>'+esc(r.project)+' · NT$'+esc(r.rate)+'/時</strong><label>日期<input type="date" data-field="day" value="'+esc(r.day)+'"></label><label>開始<input type="time" data-field="start" step="1800" value="'+clock(r.start)+'"></label><label>結束<input type="time" data-field="end" step="1800" value="'+clock(r.end)+'"></label><button type="button" class="link-btn" data-add="'+i+'">新增同薪級時段</button><button type="button" class="link-btn danger" data-remove="'+i+'">刪除</button></div>').join('');
    $('#attendanceRows').querySelectorAll('input').forEach(input=>input.onchange=()=>{const r=rows[Number(input.closest('[data-row]').dataset.row)];r[input.dataset.field]=input.type==='time'?minutes(input.value):input.value;});
    $('#attendanceRows').querySelectorAll('[data-add]').forEach(b=>b.onclick=()=>{const i=Number(b.dataset.add);rows.splice(i+1,0,{...rows[i]});render();});
    $('#attendanceRows').querySelectorAll('[data-remove]').forEach(b=>b.onclick=()=>{rows.splice(Number(b.dataset.remove),1);render();});
  };
  render();
  $('#submitAttendance').onclick=e=>doOnce('submit-attendance',e.currentTarget,async()=>{await api('submission',{month:selectedMonth,shifts:rows});modal.close();await refresh();$('#studentMonth').value=selectedMonth;$('#studentMonth').dispatchEvent(new Event('change'));notify('出勤表已提交給助教下載');});
}
function taHome() {
  const cards=state.students.map((s,i)=>'<article class="person card"><div class="person-top"><div><label class="person-select"><input type="checkbox" class="student-check" value="'+esc(s.id)+'" aria-label="勾選 '+esc(s.name)+'"><span><strong>'+esc(s.name)+'</strong><br><span class="person-id">'+esc(s.id)+'</span></span></label></div><span class="pill">'+(s.attendance.status==='submitted'?'已提交出勤表':s.attendance.status==='returned'?'已退回修改':'尚未提交出勤表')+'</span></div>'+(s.attendance.status==='returned'?'<p class="hint">退回原因：'+esc(s.attendance.returnReason)+'</p>':'')+'<div class="actions" data-index="'+i+'"><button class="link-btn" data-act="view">查看課表</button><button class="link-btn" data-act="form"'+(s.attendance.status==='submitted'?'':' disabled')+'>下載出勤表</button>'+(s.attendance.status==='submitted'?'<button class="link-btn danger" data-act="return">退回修改</button>':'')+'</div></article>').join('');
  const contractCards=(state.contracts||[]).map((c,i)=>'<article class="contract-item"><div><strong>'+esc(c.name)+' <span class="person-id">'+esc(c.studentId)+'</span></strong><p>'+esc(c.projectName)+' <span class="person-id">'+esc(c.project)+'</span></p><p class="hint">聘期 '+esc(c.start)+' 至 '+esc(c.end)+' · '+esc([...new Set(c.months)].join('、'))+'</p><p class="hint">工時 '+esc(c.hours)+' 小時 · 合約金額 NT$'+esc(Number(c.payTotal).toLocaleString('zh-TW'))+'</p>'+(c.work?'<p class="hint">工作內容：'+esc(c.work)+'</p>':'')+'</div><button class="link-btn danger" type="button" data-contract-index="'+i+'">刪除合約</button></article>').join('');
  const signatureCards=(state.signatures||[]).map(r=>'<label class="signature-item"><input class="signature-check" type="checkbox" value="'+esc(r.id)+'" aria-label="勾選 '+esc(r.name)+' '+esc(r.projectName)+' 簽署紀錄"><span><strong>'+esc(r.name)+'</strong> <span class="person-id">'+esc(r.studentId)+'</span><br><small>'+esc(r.projectName)+' · '+esc(r.month)+'</small><br><small>簽署狀態：'+esc(r.signatureStatus)+' · 簽名時間：'+esc(r.signedAt?new Date(r.signedAt).toLocaleString('zh-TW',{timeZone:'Asia/Taipei'}):'—')+'</small><br><small>最後通知：'+esc(r.lastNotifiedAt?new Date(r.lastNotifiedAt).toLocaleString('zh-TW',{timeZone:'Asia/Taipei'}):'—')+' · 通知次數：'+esc(r.notificationCount)+'</small></span></label>').join('');
  const signaturePanel='<section class="card"><h2>簽署管理</h2><p class="hint">簽署紀錄依目前選擇的月份、合約及學生分開保存；LINE 通知會送到設定的群組。</p><div class="signature-list">'+(signatureCards||'<p class="empty">此月份沒有合約簽署紀錄。</p>')+'</div><div class="actions"><button class="link-btn" id="selectPending" type="button">全選待簽名學生</button><label class="align-select">批次狀態<select id="signatureStatus"><option>尚未列印</option><option>待簽名</option><option>已簽名</option></select></label><button class="btn" id="updateSignatures" disabled>修改勾選狀態</button><button class="btn" id="lineNotify" disabled>LINE 通知</button></div><p id="signatureCount" class="hint">已勾選 0 筆簽署紀錄</p><p id="lineResult" class="hint" role="status">'+esc(lineResult)+'</p></section>';
  const currentYear=Number(new Intl.DateTimeFormat('en-US',{year:'numeric',timeZone:'Asia/Taipei'}).format(new Date()));
  const years=[...new Set([currentYear,Number(month.slice(0,4)),...state.months.map(m=>Number(m.slice(0,4)))])].filter(y=>Number.isInteger(y)&&y>=1900&&y<=9999).sort((a,b)=>a-b);
  const monthOptions=years.flatMap(y=>Array.from({length:12},(_,i)=>'<option value="'+y+'-'+String(i+1).padStart(2,'0')+'">'+y+' 年 '+(i+1)+' 月</option>')).join('');
  app.innerHTML='<div class="dashboard">'+pageHead('助教','工讀出勤管理')+'<section class="card"><div class="card-header"><h2>出勤表</h2><label class="align-select">出勤月份<select id="month">'+monthOptions+'</select></label></div><label class="person-select"><input type="checkbox" id="selectAll">全選學生</label><p id="selectionCount" class="hint">已勾選 0 人</p><div class="actions"><button class="btn" id="allForms" disabled>下載勾選學生出勤表</button></div><p class="hint">下載學生確認並提交的出勤表。</p>'+msgArea+'</section><h2 class="roster-heading">學生名單 <span class="pill">'+state.students.length+' 人</span></h2><div class="roster">'+(cards||'<p class="empty">此月份沒有有效合約的學生。</p>')+'</div>'+signaturePanel+'<section class="card"><h2>合約管理</h2><p class="hint">上傳校方文字版 PDF 合約。合約內無學號欄位，請輸入對應學號；姓名、聘期、計畫與薪資會由 PDF 擷取。</p><form id="contractForm"><label class="field">學號<input name="studentId" required maxlength="8" pattern="[A-Za-z][0-9]{7}" autocapitalize="characters"></label><label class="field">健保狀態<select name="insuranceBasis" required><option value="school">依校方合約</option><option value="outside_employer">校外雇主投保</option><option value="limited_student">學生兼任限制</option></select></label><label class="field">合約 PDF<input type="file" name="file" accept=".pdf,application/pdf" required></label><button class="btn">上傳合約</button></form><h3 class="contract-heading">合約清單 <span class="pill">'+(state.contracts||[]).length+' 份</span></h3><div class="contract-list">'+(contractCards||'<p class="empty">尚無合約。</p>')+'</div></section></div>';
  $('#month').value=month;$('#month').onchange=e=>{month=e.target.value;lineResult='';doOnce('month',e.target,refresh);};
  $('#contractForm').onsubmit=e=>{e.preventDefault();const form=e.currentTarget;doOnce('contract',$('button',form),async()=>{const data=new FormData(form);const r=await api('contracts',data);await refresh();notify(r.student+'的合約已新增');});};
  $('.contract-list').onclick=e=>{const button=e.target.closest('[data-contract-index]');if(button) removeContract(state.contracts[Number(button.dataset.contractIndex)]);};
  const updateSelection=()=>{const total=state.students.length,count=selectedStudents().length;$('#selectionCount').textContent='已勾選 '+count+' 人';$('#allForms').disabled=!count;$('#selectAll').checked=total>0&&count===total;$('#selectAll').indeterminate=count>0&&count<total;};
  $('#selectAll').onchange=e=>{document.querySelectorAll('.student-check').forEach(b=>b.checked=e.target.checked);updateSelection();};
  document.querySelectorAll('.student-check').forEach(b=>b.onchange=updateSelection);
  $('#allForms').onclick=e=>forms(null,e.currentTarget,selectedStudents());
  $('.roster').onclick=e=>{
    const b=e.target.closest('button[data-act]'); if (!b) return;
    const s=state.students[Number(b.parentElement.dataset.index)];
    if (b.dataset.act==='view') detail(s);
    if (b.dataset.act==='form') forms(s,b);
    if (b.dataset.act==='return') returnAttendance(s);
  };
  const checkedSignatures=()=>[...document.querySelectorAll('.signature-check:checked')].map(b=>b.value);
  const updateSignatureSelection=()=>{const count=checkedSignatures().length;$('#signatureCount').textContent='已勾選 '+count+' 筆簽署紀錄';$('#updateSignatures').disabled=!count;$('#lineNotify').disabled=!count;};
  document.querySelectorAll('.signature-check').forEach(b=>b.onchange=updateSignatureSelection);
  $('#selectPending').onclick=()=>{const pending=new Set((state.signatures||[]).filter(r=>r.signatureStatus==='待簽名').map(r=>r.id));document.querySelectorAll('.signature-check').forEach(b=>b.checked=pending.has(b.value));updateSignatureSelection();};
  $('#updateSignatures').onclick=e=>doOnce('signature-status',e.currentTarget,async()=>{const result=await api('signature/status',{month,signatureIds:checkedSignatures(),status:$('#signatureStatus').value});await refresh();notify('已更新 '+result.updated+' 筆簽署狀態');});
  $('#lineNotify').onclick=()=>{
    const selected=new Set(checkedSignatures()),rows=(state.signatures||[]).filter(r=>selected.has(r.id));
    if(rows.some(r=>r.signatureStatus!=='待簽名')){$('#pageError').textContent='LINE 通知僅適用待簽名紀錄。';return;}
    const message='【出勤表簽名提醒】\n'+month+' 出勤表請以下同學前來簽名：\n'+rows.map(r=>'・'+r.name+'（'+r.projectName+'）').join('\n')+'\n請與助教確認簽名時間。';
    dialog('LINE 通知預覽','<p class="hint">將發送至設定的 LINE 群組。請確認或編輯內容後再送出。</p><label class="field">通知內容<textarea id="lineMessage" rows="9" maxlength="5000">'+esc(message)+'</textarea></label><div class="modal-foot"><button class="btn" id="sendLine">發送 LINE 通知</button></div>');
    $('#sendLine').onclick=e=>doOnce('line-notify',e.currentTarget,async()=>{const result=await api('signature/notify',{month,signatureIds:rows.map(r=>r.id),message:$('#lineMessage').value});lineResult=result.result+(result.httpStatus?'（HTTP '+result.httpStatus+'）':'')+(result.sent?' 已記錄 '+result.count+' 筆通知。':'');modal.close();if(result.sent)await refresh();else $('#lineResult').textContent=lineResult;notify(lineResult);});
  };
}
function returnAttendance(s) {
  dialog('退回出勤表','<p>退回 '+esc(s.name)+'（'+esc(s.id)+'）的 '+esc(month)+' 出勤表。學生會在出勤表頁面看到原因，修改後可以重新提交。</p><label class="field">退回原因<textarea id="returnReason" rows="4" maxlength="500" required></textarea></label><div class="modal-foot"><button class="btn" id="confirmReturn">確認退回</button></div>');
  $('#confirmReturn').onclick=e=>doOnce('return-attendance',e.currentTarget,async()=>{const reason=$('#returnReason').value.trim();if(!reason)throw Error('請填寫退回原因。');await api('attendance/return',{studentId:s.id,month,reason});modal.close();await refresh();notify('已退回出勤表，等待學生修改');});
}
function removeContract(c) {
  dialog('刪除合約','<p>確定刪除 <strong>'+esc(c.name)+'（'+esc(c.studentId)+'）</strong>的 '+esc(c.projectName)+' 合約？</p><p class="hint">聘期 '+esc(c.start)+' 至 '+esc(c.end)+'。刪除後，對應月份的名單和出勤表會立即更新。</p><div class="modal-foot"><button class="link-btn" id="cancelDelete">取消</button><button class="btn" id="confirmDelete">確認刪除</button></div>');
  $('#cancelDelete').onclick=()=>modal.close();
  $('#confirmDelete').onclick=e=>doOnce('delete-contract',e.currentTarget,async()=>{
    const result=await api('contracts/delete',{contractId:c.id});
    modal.close();await refresh();
    notify(result.fileCleanup===false?'合約已刪除，原始 PDF 清理失敗，請檢查私有雲端硬碟。':'合約已刪除');
  });
}
function selectedStudents(){return [...document.querySelectorAll('.student-check:checked')].map(b=>b.value);}
function forms(s,button,selectedIds=null) {
  doOnce('forms',button,async()=>{
    $('#pageError').textContent='';
    const r=await api('forms',{studentId:s?.id??null,studentIds:selectedIds,month:month||null},true);
    const disposition=r.headers.get('Content-Disposition')||'';
    const match=disposition.match(/filename\*=UTF-8''([^;]+)/i);
    await download(r,match?decodeURIComponent(match[1]):'工讀出勤表'+(r.headers.get('Content-Type')?.includes('zip')?'.zip':'.xlsx'));
    notify('出勤表已下載');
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
