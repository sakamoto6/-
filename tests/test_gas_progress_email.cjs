const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict');
const cfg={students:[{id:'D0101001',name:'甲'},{id:'D0101002',name:'乙'},{id:'D0101003',name:'丙'}],contracts:[
  {student_id:'D0101001',month:'2026-12',start:'2026-12-01',end:'2026-12-31',contract_id:'c1'},
  {student_id:'D0101001',month:'2026-12',start:'2026-12-01',end:'2026-12-31',contract_id:'c2'},
  {student_id:'D0101002',month:'2026-12',start:'2026-12-01',end:'2026-12-31',contract_id:'c3'},
  {student_id:'D0101003',month:'2026-12',start:'2026-12-01',end:'2026-12-31',contract_id:'c4'}]};
const values={CONFIG_ID:'config',PROGRESS_EMAIL:'ta@example.edu',
  'attendance:D0101001:2026-12':JSON.stringify({keys:['c1','c2'],shifts:[{}]}),
  'attendance:D0101002:2026-12':JSON.stringify({keys:['c3'],shifts:[{}],status:'returned'})};
const messages=[],triggers=[];
const ctx=vm.createContext({PropertiesService:{getScriptProperties:()=>({getProperty:k=>values[k]})},
  DriveApp:{getFileById:()=>({getBlob:()=>({getDataAsString:()=>JSON.stringify(cfg)})})},
  Utilities:{formatDate:()=> '2026-12-05'},MailApp:{sendEmail:message=>messages.push(message)},
  ScriptApp:{getProjectTriggers:()=>triggers,newTrigger:name=>({timeBased:()=>({everyDays:()=>({atHour:hour=>({inTimezone:zone=>({create:()=>triggers.push({getHandlerFunction:()=>name,hour,zone})})})})})})}});
vm.runInContext(fs.readFileSync('apps-script/Code.gs','utf8'),ctx);
vm.runInContext(fs.readFileSync('apps-script/Setup.gs','utf8'),ctx);
const summary=vm.runInContext("dailyProgressSummary(catalog(),'2026-12-05')",ctx);
assert.deepEqual([summary.total,summary.submitted,summary.returned,summary.missing],[3,1,1,1]);
assert.match(summary.body,/已退回待修改：1 人/);
assert.match(summary.body,/乙（D0101002）/);
assert.equal(vm.runInContext('installDailyProgressEmail()',ctx),'已建立每天上午 9 點的寄信排程。');
assert.equal(vm.runInContext('installDailyProgressEmail()',ctx),'每日寄信排程已存在。');
assert.equal(triggers.length,1);assert.equal(triggers[0].hour,9);assert.equal(triggers[0].zone,'Asia/Taipei');
vm.runInContext('sendDailyProgressEmail()',ctx);
assert.equal(messages.length,1);assert.equal(messages[0].to,'ta@example.edu');
assert.match(messages[0].subject,/2026-12-05/);
console.log('Daily progress email summary and schedule: OK');
