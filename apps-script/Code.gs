const props = () => PropertiesService.getScriptProperties();
const today = () => Utilities.formatDate(new Date(),'Asia/Taipei','yyyy-MM-dd');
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
function login(role,sid){
  const token=Utilities.getUuid()+Utilities.getUuid();
  sessions().put('session:'+hash(token),JSON.stringify({role,sid}),21600);
  return {token,role};
}
function folder(){return DriveApp.getFolderById(props().getProperty('FOLDER_ID'));}
function catalog(){return JSON.parse(DriveApp.getFileById(props().getProperty('CONFIG_ID')).getBlob().getDataAsString());}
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
  const validAt=(c,day)=>c.start<=day&&day<=c.end;
  const validMonth=(c,month)=>c.start.slice(0,7)<=month&&month<=c.end.slice(0,7);
  if(action==='login/student'){
    const id=String(data.studentId||'').trim().toUpperCase();
    check(cfg.contracts.some(c=>c.student_id===id&&validAt(c,today())),'目前沒有有效聘期的合約，請確認學號。',403);
    return login('student',id);
  }
  const key='session:'+hash(String(req.token||'')), auth=JSON.parse(sessions().get(key)||'null');
  check(auth,'請重新登入。',401);
  if(action==='logout'){sessions().remove(key);return {ok:true};}
  if(auth.role==='student')check(cfg.contracts.some(c=>c.student_id===auth.sid&&validAt(c,today())),'合約聘期已結束。',403);
  const requested=action.startsWith('home?month=')?decodeURIComponent(action.slice(11)):null;
  const month=(action==='forms'||action==='reminders'?data.month:null)||requested||today().slice(0,7);
  check(/^\d{4}-(0[1-9]|1[0-2])$/.test(month),'請選擇有效的出勤月份。');
  const months=[...new Set(cfg.contracts.map(c=>c.month))].sort();
  const contracts=cfg.contracts.filter(c=>validMonth(c,month));
  function person(id){
    const s=cleanStudent(id), schedule=s.schedule?Object.assign({},s.schedule,{original:Boolean(s.schedule.file)}):null;
    if(schedule)delete schedule.file;
    return Object.assign({},cfg.students.find(p=>p.id===id),{email:s.email||'',schedule});
  }
  if(action==='home'||action.startsWith('home?month='))return auth.role==='ta'?{role:'ta',term,month,students:ids.filter(id=>contracts.some(c=>c.student_id===id)).map(person),months}:{role:'student',term,student:person(auth.sid)};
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
      const next=Object.assign({},cfg,{students:cfg.students.concat(student?[]:[{id:sid,name:data.student}]),contracts:cfg.contracts.concat(rows)});
      if(cfg.calendar_start)next.calendar_start=rows.reduce((a,c)=>a<c.start?a:c.start,cfg.calendar_start);
      if(cfg.calendar_end)next.calendar_end=rows.reduce((a,c)=>a>c.end?a:c.end,cfg.calendar_end);
      DriveApp.getFileById(props().getProperty('CONFIG_ID')).setContent(JSON.stringify(next));
    }catch(err){file.setTrashed(true);throw err;}
    return {ok:true,student:data.student,months:data.months};
  }
  const id=data.studentId;check(id==null||ids.includes(id),'學號不存在。');
  const selected=data.studentIds;
  check(selected==null||(Array.isArray(selected)&&selected.length>0&&selected.length<=ids.length&&selected.every(i=>ids.includes(i))),'請勾選有效的學生。');
  const eligible=ids.filter(i=>contracts.some(c=>c.student_id===i));
  const targets=id?[id]:(selected?[...new Set(selected)]:eligible);
  if(action==='forms'||action==='reminders')check(targets.every(i=>eligible.includes(i)),'所選月份沒有這位學生的有效合約。');
  if(action==='contact'){
    const email=String(data.email||'').trim().toLowerCase();
    check(ids.includes(id)&&/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email),'電子郵件格式錯誤。');
    check(!ids.some(i=>i!==id&&readStudent(i).email===email),'信箱已登記於其他學號。');
    const s=readStudent(id);s.email=email;writeStudent(id,s);return {ok:true};
  }
  if(action==='reminders'){
    const sent=[], failed=[];
    for(const sid of targets){
      const p=person(sid);if(!p.email){failed.push(p.name+'（未登記信箱）');continue;}
      try{MailApp.sendEmail(p.email,'工讀出勤表簽名提醒',p.name+'同學您好，請與助教核對實際出勤日期、時段與工時，並前來簽署工讀出勤表。');sent.push(p.name);}
      catch(err){failed.push(p.name+'（寄送失敗或配額不足）');}
    }return {sent,failed};
  }
  if(action==='forms'){
    const schedules={};targets.forEach(i=>{const s=person(i).schedule;if(s)schedules[i]=s.slots;});
    return {config:Object.assign({},cfg,{contracts:contracts.filter(c=>targets.includes(c.student_id))}),schedules};
  }
  check(false,'找不到功能。',404);
}
