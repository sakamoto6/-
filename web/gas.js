let runtimePromise;
async function attendanceRuntime(){
  if (!runtimePromise) runtimePromise=(async()=>{
    const root='https://cdn.jsdelivr.net/pyodide/v0.27.7/full/';
    const {loadPyodide}=await import(root+'pyodide.mjs');
    const py=await loadPyodide({indexURL:root});
    const bytes=async name=>{
      const r=await fetch('./runtime/'+name);
      if(!r.ok)throw Error('課表工具載入失敗，請重試。');
      return new Uint8Array(await r.arrayBuffer());
    };
    for(const name of ['forms.py','timetable.py','contract_parser.py','form-template.xlsx'])
      py.FS.writeFile('/home/pyodide/'+name,await bytes(name));
    return {py,bytes};
  })().catch(e=>{runtimePromise=null;throw e;});
  return runtimePromise;
}
let parserReady;
async function importPayload(file,sid){
  if(!file || file.size>5*1024*1024)throw Error('請選擇 5 MB 以內的 PDF。');
  const {py,bytes}=await attendanceRuntime();
  if(!parserReady)parserReady=(async()=>{
    await py.loadPackage('cryptography');
    for(const name of ['pdfplumber','pdfminer','charset']){
      py.unpackArchive(await bytes(name+'.zip'),'zip',{extractDir:'/home/pyodide'});
    }
  })().catch(e=>{parserReady=null;throw e;});
  await parserReady;
  const raw=new Uint8Array(await file.arrayBuffer());
  py.globals.set('pdf_input',raw);py.globals.set('student_id',sid);
  try{
    return JSON.parse(py.runPython("import base64,json\nfrom timetable import parse_timetable\nb=bytes(pdf_input)\njson.dumps(dict(slots=parse_timetable(b,student_id),pdf=base64.b64encode(b).decode()))"));
  }finally{py.runPython("globals().pop('b',None); globals().pop('pdf_input',None); None");}
}
async function contractPayload(form){
  const file=form.get('file');
  if(!file || file.size>5*1024*1024)throw Error('請選擇 5 MB 以內的合約 PDF。');
  const {py,bytes}=await attendanceRuntime();
  if(!parserReady)parserReady=(async()=>{
    await py.loadPackage('cryptography');
    for(const name of ['pdfplumber','pdfminer','charset'])py.unpackArchive(await bytes(name+'.zip'),'zip',{extractDir:'/home/pyodide'});
  })();
  await parserReady;
  const raw=new Uint8Array(await file.arrayBuffer());
  py.globals.set('pdf_input',raw);
  py.globals.set('contract_sid',String(form.get('studentId')||'').trim().toUpperCase());
  py.globals.set('insurance_basis',String(form.get('insuranceBasis')||''));
  try{
    return JSON.parse(py.runPython("import base64,json\nfrom contract_parser import parse_contract,monthly_rows\nb=bytes(pdf_input)\nc=parse_contract(b,contract_sid,insurance_basis)\njson.dumps(dict(student=c['name'],months=c['months'],rows=monthly_rows({k:v for k,v in c.items() if k not in ('name','months')}),pdf=base64.b64encode(b).decode()))"));
  }finally{py.runPython("globals().pop('pdf_input',None);globals().pop('b',None);None");}
}
async function recommendAttendance(payload){
  if(payload.submission)return payload.submission;
  if(!payload.slots)throw Error('請先儲存本學期課表。');
  const {py}=await attendanceRuntime();
  py.globals.set('request_data',JSON.stringify(payload));
  return JSON.parse(py.runPython("import json\nfrom forms import recommend_shifts\nr=json.loads(request_data)\njson.dumps(recommend_shifts(r['config'],r['config']['students'][0]['id'],r['slots']))"));
}
async function gasApi(endpoint,action,data,session,sid){
  if(data instanceof FormData){
    if(action==='contracts')data=await contractPayload(data);
    else data=await importPayload(data.get('file'),sid);
  }
  const r=await fetch(endpoint,{method:'POST',credentials:'omit',headers:{'Content-Type':'text/plain;charset=UTF-8'},body:JSON.stringify({action,data,token:session})});
  const result=await r.json().catch(()=>{throw Error('Google 後端連線失敗，請確認網路與部署權限。');});
  if(!result.ok){if(result.status===401 && session)signOutLocal();throw Error(result.error);}
  const v=result.value;
  if(action.startsWith('original/'))return new Response(Uint8Array.from(atob(v.bytes),c=>c.charCodeAt(0)),{headers:{'Content-Type':'application/pdf'}});
  if(action!=='forms')return v;
  const {py}=await attendanceRuntime();
  py.globals.set('request_data',JSON.stringify({...v,...data}));
  const out=JSON.parse(py.runPython("import json,base64\nfrom forms import generate_forms\nr=json.loads(request_data)\nn,b=generate_forms(r['config'],r.get('month'),[r['studentId']] if r.get('studentId') else r.get('studentIds'),{},r['submissions'])\njson.dumps([n,base64.b64encode(b).decode()])"));
  return new Response(Uint8Array.from(atob(out[1]),c=>c.charCodeAt(0)),{headers:{'Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(out[0])}});
}
