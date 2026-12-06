const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const fs=require('node:fs');
const vm=require('node:vm');
const contracts=[
  {student_id:'D0101001',month:'2026-12',start:'2026-12-01',end:'2026-12-31',project:'P1',project_name:'計畫一',contract_id:'contract-1'},
  {student_id:'D0101001',month:'2026-12',start:'2026-12-01',end:'2026-12-31',project:'P2',project_name:'計畫二',contract_id:'contract-2'},
  {student_id:'D0101002',month:'2026-12',start:'2026-12-01',end:'2026-12-31',project:'P3',project_name:'計畫三',contract_id:'contract-3'},
  {student_id:'D0101001',month:'2027-01',start:'2027-01-01',end:'2027-01-31',project:'P1',project_name:'計畫一',contract_id:'contract-1'},
];
const cfg={students:[{id:'D0101001',name:'甲'},{id:'D0101002',name:'乙'}],contracts};
const values={CONFIG_ID:'config'};
const cache=new Map();let fetchCalls=[],httpStatus=200;
const ctx=vm.createContext({
  PropertiesService:{getScriptProperties:()=>({getProperty:k=>values[k],setProperty:(k,v)=>{values[k]=v;}})},
  DriveApp:{getFileById:()=>({getBlob:()=>({getDataAsString:()=>JSON.stringify(cfg)})})},
  CacheService:{getScriptCache:()=>({get:k=>cache.get(k),put:(k,v)=>cache.set(k,v)})},
  Utilities:{formatDate:()=> '2026-12-06',DigestAlgorithm:{SHA_256:'sha256'},Charset:{UTF_8:'utf8'},computeDigest:(_a,s)=>[...crypto.createHash('sha256').update(s).digest()],base64EncodeWebSafe:b=>Buffer.from(b).toString('base64url')},
  UrlFetchApp:{fetch:(url,options)=>{fetchCalls.push({url,options});return {getResponseCode:()=>httpStatus};}},
});
vm.runInContext(fs.readFileSync('apps-script/Code.gs','utf8'),ctx);
const route=req=>vm.runInContext('route('+JSON.stringify(req)+')',ctx);
const digest=t=>vm.runInContext('hash('+JSON.stringify(t)+')',ctx);
cache.set('session:'+digest('ta'),JSON.stringify({role:'ta',sid:''}));
cache.set('session:'+digest('student'),JSON.stringify({role:'student',sid:'D0101001'}));
const home=route({action:'home?month=2026-12',token:'ta'});
assert.equal(home.signatures.length,3);
const [first,second,third]=home.signatures;
assert.notEqual(first.id,second.id);
assert.equal(first.signatureStatus,'尚未列印');
assert.equal(first.notificationCount,0);
assert.throws(()=>route({action:'signature/status',token:'student',data:{month:'2026-12',signatureIds:[first.id],status:'待簽名'}}),/助教/);
assert.throws(()=>route({action:'signature/status',token:'ta',data:{month:'2027-01',signatureIds:[first.id],status:'待簽名'}}),/勾選/);
assert.equal(route({action:'signature/status',token:'ta',data:{month:'2026-12',signatureIds:[first.id,third.id],status:'待簽名'}}).updated,2);
assert.equal(route({action:'home?month=2026-12',token:'ta'}).signatures[1].signatureStatus,'尚未列印');
assert.throws(()=>route({action:'signature/notify',token:'ta',data:{month:'2026-12',signatureIds:[second.id],message:'請簽名'}}),/僅能通知/);
assert.throws(()=>route({action:'signature/notify',token:'ta',data:{month:'2026-12',signatureIds:[first.id],message:'請簽名'}}),/尚未設定/);
values.LINE_CHANNEL_ACCESS_TOKEN='test-token';values.LINE_GROUP_ID='Ctest-group';
httpStatus=429;
const failed=route({action:'signature/notify',token:'ta',data:{month:'2026-12',signatureIds:[first.id],message:'請簽名'}});
assert.equal(failed.sent,false);
assert.equal(route({action:'home?month=2026-12',token:'ta'}).signatures[0].notificationCount,0);
httpStatus=200;
const sent=route({action:'signature/notify',token:'ta',data:{month:'2026-12',signatureIds:[first.id,third.id],message:'請簽名'}});
assert.equal(sent.sent,true);assert.equal(sent.count,2);
assert.equal(fetchCalls.at(-1).url,'https://api.line.me/v2/bot/message/push');
assert.equal(fetchCalls.at(-1).options.headers.Authorization,'Bearer test-token');
assert.deepEqual(JSON.parse(fetchCalls.at(-1).options.payload),{to:'Ctest-group',messages:[{type:'text',text:'請簽名'}]});
const after=route({action:'home?month=2026-12',token:'ta'}).signatures;
assert.equal(after[0].notificationCount,1);assert.ok(after[0].lastNotifiedAt);
assert.equal(after[1].notificationCount,0);
assert.equal(route({action:'signature/status',token:'ta',data:{month:'2026-12',signatureIds:[first.id],status:'已簽名'}}).status,'已簽名');
assert.ok(route({action:'home?month=2026-12',token:'ta'}).signatures[0].signedAt);
console.log('Signature records, permissions and LINE results: OK');
