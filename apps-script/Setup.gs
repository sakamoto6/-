// Run once from the owner's script editor after setting the three script properties.
function initializeAttendance(){
  const p=props(), seedId=p.getProperty('IMPORT_FILE_ID');
  check(seedId && p.getProperty('GOOGLE_CLIENT_ID'),'請先設定匯入檔案 ID 和 Google 用戶端 ID。');
  const source=DriveApp.getFileById(seedId);
  const seed=JSON.parse(source.getBlob().getDataAsString());
  const password=p.getProperty('INITIAL_TA_PASSWORD');
  check(password || p.getProperty('TA_HASH'),'請設定助教初始密碼。');
  const lock=LockService.getScriptLock();lock.waitLock(25000);
  try{
    if(!p.getProperty('FOLDER_ID'))p.setProperty('FOLDER_ID',DriveApp.createFolder('出勤手帳・私有資料').getId());
    if(!p.getProperty('CONFIG_ID'))p.setProperty('CONFIG_ID',folder().createFile('config.json',JSON.stringify(seed.config),MimeType.PLAIN_TEXT).getId());
    if(password){const salt=Utilities.getUuid();p.setProperties({SALT:salt,TA_HASH:hash(salt+password)});p.deleteProperty('INITIAL_TA_PASSWORD');}
    for(const row of seed.students){
      if(p.getProperty('s:'+row.id))continue;
      const s={email:row.email,subject:row.subject};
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
