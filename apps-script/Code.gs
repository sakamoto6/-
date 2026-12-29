const props = () => PropertiesService.getScriptProperties();
const today = () => Utilities.formatDate(new Date(),'Asia/Taipei','yyyy-MM-dd');
function loginEnd(end) {
  const [year,month,day]=end.split('-').map(Number);
  const last=new Date(Date.UTC(year,month+6,0)).getUTCDate();
  return new Date(Date.UTC(year,month+5,Math.min(day,last))).toISOString().slice(0,10);
}
const canStudentAccess=(c,day)=>c.start<=day&&day<=loginEnd(c.end);
const periods = Array.from({length:10},(_,i)=>[String(8+i).padStart(2,'0')+':10',String(9+i).padStart(2,'0')+':00']).concat([['18:30','19:20'],['19:25','20:15'],['20:25','21:15'],['21:20','22:10']]);
function termOf(day) {
  const y=Number(day.slice(0,4)), m=Number(day.slice(5,7));
  if(m===8) return null;
  if(m>=2 && m<=7) return [y+'-02-01',y+'-07-31'];
  const first=m===1?y-1:y;
  return [first+'-09-01',(first+1)+'-01-31'];
}
function check(ok,msg,status) { if(!ok) {const e=new Error(msg);e.status=status||400;throw e;} }
function hash(text) {return Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,text,Utilities.Charset.UTF_8));}
function sessions(){return CacheService.getScriptCache();}
function doGet(){
  const ready=Boolean(props().getProperty('CONFIG_ID'));
  return ContentService.createTextOutput(ready?'出勤手帳後端已就緒，請從 GitHub Pages 網站登入。':'出勤手帳後端尚未匯入資料。')
    .setMimeType(ContentService.MimeType.TEXT);
}
function login(role,sid){
  const token=Utilities.getUuid()+Utilities.getUuid();
  sessions().put('session:'+hash(token),JSON.stringify({role,sid}),21600);
  return {token,role};
}
function folder(){return DriveApp.getFolderById(props().getProperty('FOLDER_ID'));}
function catalog(){return JSON.parse(DriveApp.getFileById(props().getProperty('CONFIG_ID')).getBlob().getDataAsString());}
function contractKey(c){
  return c.contract_id||'legacy-'+Utilities.base64EncodeWebSafe(Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,[c.student_id,c.project,c.start,c.end].join('\0'),Utilities.Charset.UTF_8));
}
function contractList(cfg){
  const names=Object.fromEntries(cfg.students.map(s=>[s.id,s.name])),grouped={};
  for(const c of cfg.contracts){
    const key=contractKey(c);
    if(!grouped[key])grouped[key]={id:key,studentId:c.student_id,name:names[c.student_id]||'',
      project:c.project,projectName:c.project_name||c.project,work:c.work||'',start:c.start,end:c.end,
      months:[],hours:0,payTotal:0};
    grouped[key].months.push(c.month);
    grouped[key].hours+=c.hours;
    grouped[key].payTotal+=c.pay_total;
  }
  return Object.values(grouped).sort((a,b)=>b.start.localeCompare(a.start)||b.studentId.localeCompare(a.studentId));
}
const signatureStatuses=['尚未列印','待簽名','已簽名'];
function signatureId(c){return hash([c.student_id,c.month,contractKey(c)].join('\0'));}
function signatureRecord(c){
  const saved=JSON.parse(props().getProperty('signature:'+signatureId(c))||'null')||{};
  return {id:signatureId(c),studentId:c.student_id,month:c.month,contractId:contractKey(c),
    project:c.project,projectName:c.project_name||c.project,
    signatureStatus:signatureStatuses.includes(saved.signatureStatus)?saved.signatureStatus:'尚未列印',
    signedAt:saved.signedAt||null,lastNotifiedAt:saved.lastNotifiedAt||null,
    notificationCount:Number(saved.notificationCount)||0};
}
function signatureRows(cfg,month){
  const names=Object.fromEntries(cfg.students.map(s=>[s.id,s.name]));
  return cfg.contracts.filter(c=>c.month===month).map(c=>Object.assign(signatureRecord(c),{name:names[c.student_id]||c.student_id}));
}
function saveSignature(row){
  props().setProperty('signature:'+row.id,JSON.stringify({signatureStatus:row.signatureStatus,
    signedAt:row.signedAt,lastNotifiedAt:row.lastNotifiedAt,notificationCount:row.notificationCount}));
}
function readStudent(id){return JSON.parse(props().getProperty('s:'+id)||'{}');}
function writeStudent(id,s){props().setProperty('s:'+id,JSON.stringify(s));}
function submissionKey(id,month){return 'attendance:'+id+':'+month;}
function submissionRecord(cfg,id,month){
  const saved=JSON.parse(props().getProperty(submissionKey(id,month))||'null');
  const keys=cfg.contracts.filter(c=>c.student_id===id&&c.month===month).map(contractKey).sort();
  return saved&&keys.length&&JSON.stringify(saved.keys)===JSON.stringify(keys)?saved:null;
}
function submissionFor(cfg,id,month){const saved=submissionRecord(cfg,id,month);return saved&&saved.status!=='returned'?saved.shifts:null;}
function submissionStatus(cfg,id,month){const saved=submissionRecord(cfg,id,month);return saved?{status:saved.status||'submitted',returnReason:saved.returnReason||null}: {status:'none',returnReason:null};}
function dailyProgressSummary(cfg,day){
  const month=day.slice(0,7),names=Object.fromEntries(cfg.students.map(s=>[s.id,s.name]));
  const ids=[...new Set(cfg.contracts.filter(c=>c.start.slice(0,7)<=month&&month<=c.end.slice(0,7)).map(c=>c.student_id))].sort();
  const groups={submitted:[],returned:[],none:[]};
  ids.forEach(id=>{const status=submissionStatus(cfg,id,month).status;groups[status==='returned'?'returned':status==='submitted'?'submitted':'none'].push((names[id]||id)+'（'+id+'）');});
  const lines=['統計日期：'+day+'（臺灣時間）','出勤月份：'+month,'應繳交：'+ids.length+' 人','已提交：'+groups.submitted.length+' 人','已退回待修改：'+groups.returned.length+' 人','尚未提交：'+groups.none.length+' 人'];
  if(groups.returned.length)lines.push('','已退回待修改：',...groups.returned.map(name=>'・'+name));
  if(groups.none.length)lines.push('','尚未提交：',...groups.none.map(name=>'・'+name));
  if(!ids.length)lines.push('','本月沒有合約學生。');
  return {day,month,total:ids.length,submitted:groups.submitted.length,returned:groups.returned.length,missing:groups.none.length,body:lines.join('\n')};
}
function sendDailyProgressEmail(){
  const recipient=String(props().getProperty('PROGRESS_EMAIL')||'').trim();
  check(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient),'請先設定 PROGRESS_EMAIL。');
  const day=today(),summary=dailyProgressSummary(catalog(),day);
  MailApp.sendEmail({to:recipient,subject:'出勤表繳交進度｜'+day,body:summary.body});
}
function validateSubmission(cfg,id,month,rows,slots){
  check(Array.isArray(rows)&&rows.length>0&&rows.length<=100,'請確認出勤時段。');
  const contracts=cfg.contracts.filter(c=>c.student_id===id&&c.month===month);
  check(contracts.length&&slots,'請先儲存適用於本學期的課表。');
  const holidays=new Set(cfg.holidays),classes=new Set(slots),totals={},weekly={},days={};
  for(const c of contracts)totals[c.project]={};
  const ordered=rows.map(r=>{
    const day=String(r.day||''),start=Number(r.start),end=Number(r.end),project=String(r.project||''),rate=Number(r.rate);
    check(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(day)&&!isNaN(Date.parse(day))&&new Date(day+'T00:00:00Z').toISOString().slice(0,10)===day,'出勤日期無效。');
    const c=contracts.find(item=>item.project===project&&item.start<=day&&day<=item.end);
    check(c&&day.slice(0,7)===month&&day>=cfg.calendar_start&&day<=cfg.calendar_end,'出勤日期不在合約或校曆範圍內。');
    const weekday=new Date(day+'T00:00:00Z').getUTCDay();
    check(weekday>=1&&weekday<=5&&!holidays.has(day),'出勤日期不能是週末或放假日。');
    check(Number.isInteger(start)&&Number.isInteger(end)&&start>=480&&end<=1320&&end>start&&start%30===0&&end%30===0,'出勤時段須為 08:00 至 22:00 間的半小時區段。');
    check(Number.isFinite(rate)&&rate>0,'時薪無效。');
    const classPeriods=[[490,540],[550,600],[610,660],[670,720],[730,780],[790,840],[850,900],[910,960],[970,1020],[1030,1080],[1110,1160],[1165,1215],[1225,1275],[1280,1330]];
    for(let p=0;p<classPeriods.length;p++)if(classes.has(weekday+'-'+(p+1))){
      const [a,b]=classPeriods[p];check(end<=a||start>=b,'出勤時段與課表重疊。');
    }
    const key=String(rate);totals[project][key]=(totals[project][key]||0)+end-start;
    return {day,start,end,project,rate:key};
  }).sort((a,b)=>a.day.localeCompare(b.day)||a.start-b.start);
  for(const c of contracts){
    const bands=c.pay_type==='monthly'?[{hours:c.hours,rate:c.pay_total/c.hours}]:c.pay_bands;
    const actual=totals[c.project];
    check(bands.every(b=>actual[String(Number(b.rate))]===Number(b.hours)*60)&&Object.keys(actual).length===bands.length,'出勤時數或薪級與合約不符。');
  }
  for(const r of ordered){
    const date=new Date(r.day+'T00:00:00Z'),weekday=date.getUTCDay();
    date.setUTCDate(date.getUTCDate()-weekday+1);
    const week=date.toISOString().slice(0,10),w=weekly[week]||(weekly[week]={minutes:0,dates:new Set()});
    w.minutes+=r.end-r.start;w.dates.add(r.day);
    const d=days[r.day]||(days[r.day]=[]);d.push(r);
    check(d.reduce((sum,s)=>sum+s.end-s.start,0)<=480,'單日出勤超過八小時。');
    const limited=contracts.some(c=>c.insurance_basis==='limited_student');
    check(w.minutes<=(limited?690:2400),'每週出勤時數超過限制。');
    const workdays=Array.from({length:5},(_,i)=>{const x=new Date(week+'T00:00:00Z');x.setUTCDate(x.getUTCDate()+i);return x.toISOString().slice(0,10);}).filter(x=>!holidays.has(x)).length;
    check(w.dates.size<=workdays-Number(limited),'每週出勤天數超過限制。');
  }
  for(const shifts of Object.values(days))for(let i=1;i<shifts.length;i++)check(shifts[i].start>=shifts[i-1].end+30,'同一天的出勤時段需相隔至少 30 分鐘。');
  for(const c of contracts){
    const groups={};
    for(const r of ordered.filter(row=>row.project===c.project)){const key=r.day+':'+r.rate;groups[key]=(groups[key]||0)+1;}
    check(Object.values(groups).reduce((sum,count)=>sum+Math.ceil(count/2),0)<=26,'出勤時段超過出勤表範本的 26 列。');
  }
  return ordered;
}
function cleanStudent(id){
  const s=readStudent(id);
  if(s.schedule && s.schedule.ends<today()){
    if(s.schedule.file) DriveApp.getFileById(s.schedule.file).setTrashed(true);
    delete s.schedule;writeStudent(id,s);
  }
  return s;
}
function cleanExpired(){
  const lock=LockService.getScriptLock();lock.waitLock(25000);
  try{catalog().students.forEach(p=>cleanStudent(p.id));}finally{lock.releaseLock();}
}
function doPost(e){
  const lock=LockService.getScriptLock();
  let result;
  try{
    const req=JSON.parse(e.postData.contents);
    lock.waitLock(25000);
    result={ok:true,value:route(req)};
  }catch(err){result={ok:false,status:err.status||503,error:err.status?err.message:'服務暫時無法處理，請稍後重試或聯絡助教。'};}
  finally{if(lock.hasLock())lock.releaseLock();}
  return ContentService.createTextOutput(JSON.stringify(result)).setMimeType(ContentService.MimeType.JSON);
}
function route(req){
  const action=req.action, data=req.data||{}, term=termOf(today());
  if(action==='config')return {periods};
  if(action==='login/ta'){
    const cache=sessions(), count=Number(cache.get('ta-fail')||0);
    check(count<20,'嘗試次數過多，請稍後再試。',429);
    if(data.username!=='AITA' || !props().getProperty('TA_HASH') || hash(props().getProperty('SALT')+data.password)!==props().getProperty('TA_HASH')){
      cache.put('ta-fail',String(count+1),600);check(false,'帳號或密碼錯誤。',401);
    }
    cache.remove('ta-fail');return login('ta','');
  }
  const cfg=catalog(), ids=cfg.students.map(s=>s.id);
  const validMonth=(c,month)=>c.start.slice(0,7)<=month&&month<=c.end.slice(0,7);
  if(action==='login/student'){
    const id=String(data.studentId||'').trim().toUpperCase();
    check(cfg.contracts.some(c=>c.student_id===id&&canStudentAccess(c,today())),'目前沒有可登入的合約，請確認學號或聯絡助教。',403);
    return login('student',id);
  }
  const key='session:'+hash(String(req.token||'')), auth=JSON.parse(sessions().get(key)||'null');
  check(auth,'請重新登入。',401);
  if(action==='logout'){sessions().remove(key);return {ok:true};}
  if(auth.role==='student')check(cfg.contracts.some(c=>c.student_id===auth.sid&&canStudentAccess(c,today())),'合約結束已超過六個月。',403);
  const requested=action.startsWith('home?month=')?decodeURIComponent(action.slice(11)):null;
  const month=(['forms','recommendation','submission','attendance/return','signature/status','signature/notify'].includes(action)?data.month:null)||requested||today().slice(0,7);
  check(/^\d{4}-(0[1-9]|1[0-2])$/.test(month),'請選擇有效的出勤月份。');
  const months=[...new Set(cfg.contracts.map(c=>c.month))].sort();
  const contracts=cfg.contracts.filter(c=>validMonth(c,month));
  function person(id){
    const s=cleanStudent(id), schedule=s.schedule?Object.assign({},s.schedule,{original:Boolean(s.schedule.file)}):null;
    if(schedule)delete schedule.file;
    return Object.assign({},cfg.students.find(p=>p.id===id),{schedule});
  }
  if(action==='home'||action.startsWith('home?month='))return auth.role==='ta'?{role:'ta',term,month,students:ids.filter(id=>contracts.some(c=>c.student_id===id)).map(id=>Object.assign(person(id),{attendance:submissionStatus(cfg,id,month)})),months,contracts:contractList(cfg),signatures:signatureRows(cfg,month)}:{role:'student',term,student:person(auth.sid),months:[...new Set(cfg.contracts.filter(c=>c.student_id===auth.sid).map(c=>c.month))].sort(),attendance:Object.fromEntries([...new Set(cfg.contracts.filter(c=>c.student_id===auth.sid).map(c=>c.month))].map(m=>[m,submissionStatus(cfg,auth.sid,m)]))};
  if(action.startsWith('original/')){
    const id=action.slice(9);check(ids.includes(id)&&(auth.role==='ta'||auth.sid===id),'沒有權限。',403);
    const s=cleanStudent(id);check(s.schedule && s.schedule.file,'沒有原始 PDF。',404);
    return {bytes:Utilities.base64Encode(DriveApp.getFileById(s.schedule.file).getBlob().getBytes())};
  }
  if(action==='schedule'){
    check(auth.role==='student','沒有權限。',403);check(term,'八月為學期間空檔。');
    check(Array.isArray(data.slots)&&data.slots.length<=98&&data.slots.every(s=>typeof s==='string'&&/^[1-7]-(?:[1-9]|1[0-4])$/.test(s)),'課表節次格式錯誤。');
    check(typeof data.pdf==='string'&&data.pdf.length<=6990508&&data.pdf.startsWith('JVBERi0'),'請選擇 5 MB 以內的 PDF 課表。');
    const s=cleanStudent(auth.sid),old=s.schedule?.file;
    const file=folder().createFile(Utilities.newBlob(Utilities.base64Decode(data.pdf),'application/pdf',auth.sid+'.pdf')).getId();
    s.schedule={starts:term[0],ends:term[1],slots:[...new Set(data.slots)],updated:today(),file};
    writeStudent(auth.sid,s);if(old)DriveApp.getFileById(old).setTrashed(true);return {ok:true};
  }
  if(action==='recommendation'){
    check(auth.role==='student','沒有權限。',403);
    const own=cfg.contracts.filter(c=>c.student_id===auth.sid&&c.month===month);
    check(own.length,'這個月份沒有合約。');
    const schedule=cleanStudent(auth.sid).schedule;
    return {config:Object.assign({},cfg,{students:cfg.students.filter(s=>s.id===auth.sid),contracts:cfg.contracts.filter(c=>c.student_id===auth.sid)}),
      slots:schedule?.slots||null,submission:submissionRecord(cfg,auth.sid,month)?.shifts||null};
  }
  if(action==='submission'){
    check(auth.role==='student','沒有權限。',403);
    const schedule=cleanStudent(auth.sid).schedule;
    const rows=validateSubmission(cfg,auth.sid,month,data.shifts,schedule?.slots);
    const keys=cfg.contracts.filter(c=>c.student_id===auth.sid&&c.month===month).map(contractKey).sort();
    const saved=JSON.stringify({keys,shifts:rows,status:'submitted',submittedAt:new Date().toISOString()});
    check(saved.length<8000,'出勤時段資料過多，請合併時段後再提交。');
    props().setProperty(submissionKey(auth.sid,month),saved);
    return {ok:true};
  }
  check(auth.role==='ta','此功能僅限助教。',403);
  if(action==='progress/preview')return dailyProgressSummary(cfg,today());
  if(action==='attendance/return'){
    const id=String(data.studentId||'');
    check(ids.includes(id),'學號不存在。');
    const reason=String(data.reason||'').trim();
    check(reason.length>0&&reason.length<=500,'請填寫 1 至 500 字的退回原因。');
    const saved=submissionRecord(cfg,id,month);
    check(saved&&saved.status!=='returned','此學生尚未提交可退回的出勤表。',409);
    saved.status='returned';saved.returnReason=reason;saved.returnedAt=new Date().toISOString();
    props().setProperty(submissionKey(id,month),JSON.stringify(saved));
    return {ok:true};
  }
  if(action==='signature/status'||action==='signature/notify'){
    const rows=signatureRows(cfg,month),selected=data.signatureIds;
    check(Array.isArray(selected)&&selected.length>0&&selected.length<=rows.length&&
      selected.every(id=>typeof id==='string'&&rows.some(row=>row.id===id)),'請勾選此月份的簽署紀錄。');
    const chosen=rows.filter(row=>selected.includes(row.id));
    if(action==='signature/status'){
      check(signatureStatuses.includes(data.status),'請選擇有效的簽署狀態。');
      const at=new Date().toISOString();
      chosen.forEach(row=>{row.signedAt=data.status==='已簽名'?(row.signedAt||at):null;row.signatureStatus=data.status;saveSignature(row);});
      return {updated:chosen.length,status:data.status};
    }
    check(chosen.every(row=>row.signatureStatus==='待簽名'),'僅能通知待簽名的學生。');
    const message=String(data.message||'').trim();
    check(message.length>0&&message.length<=5000,'通知內容須為 1 至 5000 字。');
    const token=props().getProperty('LINE_CHANNEL_ACCESS_TOKEN'),group=props().getProperty('LINE_GROUP_ID');
    check(token&&group,'尚未設定 LINE_CHANNEL_ACCESS_TOKEN 或 LINE_GROUP_ID，請至 Apps Script 指令碼屬性設定。',409);
    let response;
    try{response=UrlFetchApp.fetch('https://api.line.me/v2/bot/message/push',{
      method:'post',contentType:'application/json',
      headers:{Authorization:'Bearer '+token},
      payload:JSON.stringify({to:group,messages:[{type:'text',text:message}]}),muteHttpExceptions:true
    });}catch(err){return {sent:false,count:0,result:'LINE 連線或授權失敗，未記錄通知。'};}
    const code=response.getResponseCode();
    if(code<200||code>=300)return {sent:false,count:0,httpStatus:code,result:'LINE API 拒絕通知，未記錄通知。'};
    const at=new Date().toISOString();
    chosen.forEach(row=>{row.lastNotifiedAt=at;row.notificationCount+=1;saveSignature(row);});
    return {sent:true,count:chosen.length,httpStatus:code,result:'LINE API 已接受群組通知。'};
  }
  if(action==='contracts'){
    const rows=data.rows;
    check(Array.isArray(rows)&&rows.length>0&&rows.length<=24&&typeof data.student==='string'&&data.student.length>=2&&data.student.length<=40,'合約資料不完整。');
    check(typeof data.pdf==='string'&&data.pdf.length<=6990508&&data.pdf.startsWith('JVBERi0'),'請上傳 5 MB 以內的合約 PDF。');
    const sid=rows[0].student_id;
    check(/^[A-Z][0-9]{7}$/.test(sid)&&rows.every(c=>c.student_id===sid&&/^\d{4}-(0[1-9]|1[0-2])$/.test(c.month)&&c.start<=c.end&&validMonth(c,c.month)&&c.hours>0&&c.pay_total>0&&c.project),'合約資料不正確。');
    const student=cfg.students.find(s=>s.id===sid);
    check(!student||student.name===data.student,'此學號已登記其他姓名，請核對合約。');
    check(!rows.some(row=>cfg.contracts.some(c=>c.student_id===sid&&c.project===row.project&&c.month===row.month)),'此學生的相同計畫及月份已有合約。',409);
    const file=folder().createFile(Utilities.newBlob(Utilities.base64Decode(data.pdf),'application/pdf',sid+'-'+today()+'-合約.pdf'));
    try{
      const contractId=Utilities.getUuid();
      const saved=rows.map(c=>Object.assign({},c,{contract_id:contractId,source_file:file.getId()}));
      const next=Object.assign({},cfg,{students:cfg.students.concat(student?[]:[{id:sid,name:data.student}]),contracts:cfg.contracts.concat(saved)});
      if(cfg.calendar_start)next.calendar_start=rows.reduce((a,c)=>a<c.start?a:c.start,cfg.calendar_start);
      if(cfg.calendar_end)next.calendar_end=rows.reduce((a,c)=>a>c.end?a:c.end,cfg.calendar_end);
      DriveApp.getFileById(props().getProperty('CONFIG_ID')).setContent(JSON.stringify(next));
    }catch(err){file.setTrashed(true);throw err;}
    return {ok:true,student:data.student,months:data.months};
  }
  if(action==='contracts/delete'){
    const key=String(data.contractId||'');
    check(key,'請選擇要刪除的合約。');
    const removed=cfg.contracts.filter(c=>contractKey(c)===key);
    check(removed.length,'找不到這份合約，請重新整理名單。',404);
    const remaining=cfg.contracts.filter(c=>contractKey(c)!==key);
    DriveApp.getFileById(props().getProperty('CONFIG_ID')).setContent(JSON.stringify(Object.assign({},cfg,{contracts:remaining})));
    let fileCleanup=true;
    for(const fileId of [...new Set(removed.map(c=>c.source_file).filter(Boolean))]){
      if(remaining.some(c=>c.source_file===fileId))continue;
      try{DriveApp.getFileById(fileId).setTrashed(true);}catch(err){fileCleanup=false;}
    }
    return {ok:true,fileCleanup};
  }
  const id=data.studentId;check(id==null||ids.includes(id),'學號不存在。');
  const selected=data.studentIds;
  check(selected==null||(Array.isArray(selected)&&selected.length>0&&selected.length<=ids.length&&selected.every(i=>ids.includes(i))),'請勾選有效的學生。');
  const eligible=ids.filter(i=>contracts.some(c=>c.student_id===i));
  const targets=id?[id]:(selected?[...new Set(selected)]:eligible);
  if(action==='forms')check(targets.every(i=>eligible.includes(i)),'所選月份沒有這位學生的有效合約。');
  if(action==='forms'){
    const submissions={};targets.forEach(i=>{const s=submissionFor(cfg,i,month);if(s)submissions[i]=s;});
    check(targets.every(i=>Object.hasOwn(submissions,i)),'勾選學生尚未提交出勤表，或出勤表已退回修改。');
    return {config:Object.assign({},cfg,{contracts:contracts.filter(c=>targets.includes(c.student_id))}),submissions};
  }
  check(false,'找不到功能。',404);
}
