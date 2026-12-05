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
function readStudent(id){return JSON.parse(props().getProperty('s:'+id)||'{}');}
function writeStudent(id,s){props().setProperty('s:'+id,JSON.stringify(s));}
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
  const month=(action==='forms'?data.month:null)||requested||today().slice(0,7);
  check(/^\d{4}-(0[1-9]|1[0-2])$/.test(month),'請選擇有效的出勤月份。');
  const months=[...new Set(cfg.contracts.map(c=>c.month))].sort();
  const contracts=cfg.contracts.filter(c=>validMonth(c,month));
  function person(id){
    const s=cleanStudent(id), schedule=s.schedule?Object.assign({},s.schedule,{original:Boolean(s.schedule.file)}):null;
    if(schedule)delete schedule.file;
    return Object.assign({},cfg.students.find(p=>p.id===id),{schedule});
  }
  if(action==='home'||action.startsWith('home?month='))return auth.role==='ta'?{role:'ta',term,month,students:ids.filter(id=>contracts.some(c=>c.student_id===id)).map(person),months,contracts:contractList(cfg)}:{role:'student',term,student:person(auth.sid)};
  if(action.startsWith('original/')){
    const id=action.slice(9);check(ids.includes(id)&&(auth.role==='ta'||auth.sid===id),'沒有權限。',403);
    const s=cleanStudent(id);check(s.schedule && s.schedule.file,'沒有原始 PDF。',404);
    return {bytes:Utilities.base64Encode(DriveApp.getFileById(s.schedule.file).getBlob().getBytes())};
  }
  if(action==='schedule'){
    check(auth.role==='student','沒有權限。',403);check(term,'八月為學期間空檔。');
    check(Array.isArray(data.slots)&&data.slots.length<=98&&data.slots.every(s=>typeof s==='string'&&/^[1-7]-(?:[1-9]|1[0-4])$/.test(s)),'課表節次格式錯誤。');
    const s=cleanStudent(auth.sid),old=s.schedule?.file;let file=null;
    if(data.pdf){check(data.pdf.length<=6990508 && data.pdf.startsWith('JVBERi0'),'請選擇 5 MB 以內的 PDF。');
      file=folder().createFile(Utilities.newBlob(Utilities.base64Decode(data.pdf),'application/pdf',auth.sid+'.pdf')).getId();}
    s.schedule={starts:term[0],ends:term[1],slots:[...new Set(data.slots)],updated:today(),file};
    writeStudent(auth.sid,s);if(old)DriveApp.getFileById(old).setTrashed(true);return {ok:true};
  }
  check(auth.role==='ta','此功能僅限助教。',403);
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
    const schedules={};targets.forEach(i=>{const s=person(i).schedule;if(s)schedules[i]=s.slots;});
    return {config:Object.assign({},cfg,{contracts:contracts.filter(c=>targets.includes(c.student_id))}),schedules};
  }
  check(false,'找不到功能。',404);
}
