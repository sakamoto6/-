const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const row = (sid, month, id, file) => ({
  student_id: sid, month, start: '2026-11-01', end: '2026-12-31',
  project: 'P1', project_name: '測試計畫', work: '資料整理', hours: 8,
  pay_total: 1600, ...(id ? {contract_id: id, source_file: file} : {}),
});
let config = {
  students: [{id: 'D0101001', name: '甲'}, {id: 'D0101002', name: '乙'}],
  contracts: [row('D0101001', '2026-11', 'new-1', 'file-1'),
    row('D0101001', '2026-12', 'new-1', 'file-1'),
    row('D0101002', '2026-11')],
};
let trashed = false;
const ctx = vm.createContext({
  PropertiesService: {getScriptProperties: () => ({getProperty: key => key === 'CONFIG_ID' ? 'config' : ''})},
  DriveApp: {getFileById: id => id === 'config' ? {
    getBlob: () => ({getDataAsString: () => JSON.stringify(config)}),
    setContent: text => {config = JSON.parse(text);},
  } : {setTrashed: value => {assert.equal(id, 'file-1'); trashed = value;}}},
  CacheService: {getScriptCache: () => ({get: () => JSON.stringify({role: 'ta', sid: ''})})},
  Utilities: {
    formatDate: () => '2026-11-30',
    DigestAlgorithm: {SHA_256: 'sha256'}, Charset: {UTF_8: 'utf8'},
    computeDigest: (_algo, value) => [...crypto.createHash('sha256').update(value).digest()],
    base64EncodeWebSafe: bytes => Buffer.from(bytes).toString('base64url'),
  },
});
vm.runInContext(fs.readFileSync(path.join(__dirname, '../apps-script/Code.gs'), 'utf8'), ctx);
assert.equal(vm.runInContext("loginEnd('2026-08-31')", ctx), '2027-02-28');
assert.equal(vm.runInContext("canStudentAccess({start:'2026-11-01',end:'2026-11-30'},'2027-05-30')", ctx), true);
assert.equal(vm.runInContext("canStudentAccess({start:'2026-11-01',end:'2026-11-30'},'2027-05-31')", ctx), false);
const before = vm.runInContext('contractList(catalog())', ctx);
assert.equal(before.length, 2);
const uploaded = before.find(item => item.studentId === 'D0101001');
assert.deepEqual([...uploaded.months], ['2026-11', '2026-12']);
assert.equal(uploaded.hours, 16);
assert.equal(uploaded.payTotal, 3200);
const result = vm.runInContext(`route(${JSON.stringify({action: 'contracts/delete', token: 'test',
  data: {contractId: uploaded.id}})})`, ctx);
assert.equal(result.ok, true);
assert.equal(result.fileCleanup, true);
assert.equal(trashed, true);
assert.equal(config.contracts.length, 1);
assert.equal(config.contracts[0].student_id, 'D0101002');
const legacy = vm.runInContext('contractList(catalog())[0]', ctx);
assert.equal(legacy.studentId, 'D0101002');
vm.runInContext(`route(${JSON.stringify({action: 'contracts/delete', token: 'test',
  data: {contractId: legacy.id}})})`, ctx);
assert.equal(config.contracts.length, 0);
console.log('Apps Script contract grouping and deletion: OK');
