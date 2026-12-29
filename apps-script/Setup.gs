// Run once from the owner's script editor after setting IMPORT_FILE_ID.
function initializeAttendance(){
  const p=props(), seedId=p.getProperty('IMPORT_FILE_ID');
  check(seedId,'請先設定匯入檔案 ID。');
  const source=DriveApp.getFileById(seedId);
  const seed=JSON.parse(source.getBlob().getDataAsString());
  const password=p.getProperty('INITIAL_TA_PASSWORD') || (!p.getProperty('TA_HASH')?'123456789':'');
  check(password || p.getProperty('TA_HASH'),'請設定助教初始密碼。');
  const lock=LockService.getScriptLock();lock.waitLock(25000);
  try{
    if(!p.getProperty('FOLDER_ID'))p.setProperty('FOLDER_ID',DriveApp.createFolder('出勤手帳・私有資料').getId());
    if(!p.getProperty('CONFIG_ID'))p.setProperty('CONFIG_ID',folder().createFile('config.json',JSON.stringify(seed.config),MimeType.PLAIN_TEXT).getId());
    if(password){const salt=Utilities.getUuid();p.setProperties({SALT:salt,TA_HASH:hash(salt+password)});p.deleteProperty('INITIAL_TA_PASSWORD');}
    for(const row of seed.students){
      if(p.getProperty('s:'+row.id))continue;
      const s={};
      if(row.schedule && row.schedule.ends>=today()){
        const schedule=row.schedule;
        if(schedule.pdf)schedule.file=folder().createFile(Utilities.newBlob(Utilities.base64Decode(schedule.pdf),'application/pdf',row.id+'.pdf')).getId();
        delete schedule.pdf;s.schedule=schedule;
      }
      writeStudent(row.id,s);
    }
    if(!ScriptApp.getProjectTriggers().some(t=>t.getHandlerFunction()==='cleanExpired'))
      ScriptApp.newTrigger('cleanExpired').timeBased().everyDays(1).atHour(0).inTimezone('Asia/Taipei').create();
    source.setTrashed(true);p.deleteProperty('IMPORT_FILE_ID');
  }finally{lock.releaseLock();}
}
// Run once after setting PROGRESS_EMAIL; Apps Script may request mail permission.
function installDailyProgressEmail(){
  const recipient=String(props().getProperty('PROGRESS_EMAIL')||'').trim();
  check(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient),'請先設定 PROGRESS_EMAIL。');
  check(props().getProperty('CONFIG_ID'),'請先完成系統初始化。');
  const triggers=ScriptApp.getProjectTriggers().filter(t=>t.getHandlerFunction()==='sendDailyProgressEmail');
  if(triggers.length) return '每日寄信排程已存在。';
  ScriptApp.newTrigger('sendDailyProgressEmail').timeBased().everyDays(1).atHour(9).inTimezone('Asia/Taipei').create();
  return '已建立每天上午 9 點的寄信排程。';
}
