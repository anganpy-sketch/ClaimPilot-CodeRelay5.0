import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/app.ts';
import { receiptPdf, hash } from '../server/domain.ts';
import { extractReceipt } from '../server/ai.ts';
import { inProcessFetch } from './transport.ts';

let app: ReturnType<typeof createApp>, base: string, fetch: typeof globalThis.fetch;
type Session = { cookie: string; csrf: string; user: any };
let employee: Session, colleague: Session, manager: Session, other: Session;
before(async()=>{ app=createApp({ dbPath:':memory:', seed:true, key:'', startWorker:false, toolToken:'test-token-'.padEnd(40,'x') }); fetch=inProcessFetch(app.server);base='http://127.0.0.1:4310'; employee=await login('mira');colleague=await login('dev');manager=await login('farah');other=await login('arjun'); });
after(async()=>{await app.close();});
async function login(name:string){const r=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:name+'@claimpilot.demo',password:'RelayDemo!2026'})});assert.equal(r.status,200);const body:any=await r.json();return {...body,cookie:r.headers.get('set-cookie')!.split(';')[0]};}
async function request(session:Session,path:string,body?:any,headers:any={}){const response=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{Cookie:session.cookie,'X-CSRF-Token':session.csrf,...(body instanceof FormData?{}:{'Content-Type':'application/json'}),...headers},body:body===undefined?undefined:body instanceof FormData?body:JSON.stringify(body)});return {status:response.status,body:await response.json() as any};}
const detail=async(s:Session,id:string)=>(await request(s,'/api/claims/'+id)).body;
async function investigate(id:string,scenario?:string){app.worker.enqueue(id,'mgr-farah',scenario||null);await app.worker.tick();return app.store.claim(id);}
function upload(overrides:Record<string,string>={},file?:Blob){const f=new FormData();for(const[k,v]of Object.entries({merchant:'Test Merchant',amount:'650.00',category:'TRAVEL',currency:'INR',expenseDate:new Date().toISOString().slice(0,10),description:'Business travel for a customer workshop',shared:'false',...overrides}))f.set(k,v);f.set('receipt',file||new Blob([receiptPdf('UPLOAD-1','Test Merchant',65000,new Date().toISOString().slice(0,10))],{type:'application/pdf'}),'receipt.pdf');return f;}

test('server enforces ownership, team scope, authenticated receipts and CSRF',async()=>{
 assert.equal((await request(employee,'/api/claims/CP-1002')).status,404);
 assert.equal((await request(manager,'/api/claims/CP-2001')).status,404);
 assert.equal((await request(other,'/api/claims/CP-1001')).status,404);
 assert.equal((await request(employee,'/api/team')).status,403);
 assert.equal((await fetch(base+'/api/claims/CP-1001/receipt')).status,401);
 const r=await fetch(base+'/api/claims/CP-1001/investigate',{method:'POST',headers:{Cookie:employee.cookie,'Content-Type':'application/json'},body:'{}'});assert.equal(r.status,403);
});
test('invalid declarations and spoofed files stop before jobs or AI',async()=>{
 const count=app.store.get('SELECT COUNT(*) n FROM jobs').n;
 const invalid=await request(employee,'/api/claims',upload({amount:'-1',expenseDate:'2099-01-01'}),{'Idempotency-Key':'invalid-case-0001'});
 assert.equal(invalid.status,422);assert.ok(invalid.body.error.details.amount);assert.ok(invalid.body.error.details.expenseDate);
 const fake=await request(employee,'/api/claims',upload({},new Blob(['not a PDF'],{type:'application/pdf'})),{'Idempotency-Key':'invalid-file-0001'});assert.equal(fake.status,422);assert.equal(fake.body.error.code,'INVALID_FILE_TYPE');
 assert.equal(app.store.get('SELECT COUNT(*) n FROM jobs').n,count);
});
test('valid upload persists once, rejects idempotency conflicts, and pauses honestly without Gemini',async()=>{
 const first=await request(employee,'/api/claims',upload(),{'Idempotency-Key':'upload-case-0001'});assert.equal(first.status,201);const id=first.body.claim.id;
 const again=await request(employee,'/api/claims',upload(),{'Idempotency-Key':'upload-case-0001'});assert.equal(again.status,200);assert.equal(again.body.claim.id,id);
 assert.equal((await request(employee,'/api/claims',upload({amount:'651'}),{'Idempotency-Key':'upload-case-0001'})).status,409);
 await app.worker.tick();assert.equal(app.store.claim(id).status,'NEEDS_CONFIGURATION');assert.equal(app.store.get('SELECT evidence FROM receipts WHERE id=?',app.store.claim(id).receiptId).evidence,null);
});
test('deterministic score separates current violations and uncertainty from past verified history',async()=>{
 const c=await investigate('CP-1004');assert.equal(c.riskScore,45);assert.deepEqual(c.findings.map((f:any)=>f.code).sort(),['AMOUNT_MISMATCH','OVER_LIMIT']);
 const a=await investigate('CP-1001');assert.equal(a.riskScore,30);assert.equal(a.findings[0].kind,'verification');assert.equal(app.store.history('emp-mira').verified,4);
 assert.equal((await detail(employee,'CP-1001')).claim.report.related[0].employeeId,undefined);
});
test('a clarification cannot reach an employee until manager approval, then reply resumes',async()=>{
 await investigate('CP-1002');let d=await detail(manager,'CP-1002');assert.equal(d.tasks.length,0);assert.ok(d.approvals.length);
 const approval=d.approvals[0];
 assert.equal((await request(colleague,'/api/claims/CP-1002/approve-action',{approvalId:approval.id,revision:d.claim.revision})).status,403);
 const approved=await request(manager,'/api/claims/CP-1002/approve-action',{approvalId:approval.id,revision:d.claim.revision});assert.equal(approved.status,200);
 const repeated=await request(manager,'/api/claims/CP-1002/approve-action',{approvalId:approval.id,revision:d.claim.revision});assert.equal(repeated.status,404);
 d=await detail(colleague,'CP-1002');assert.equal(d.tasks.length,1);assert.equal(d.claim.status,'NEEDS_INFO');
 const replied=await request(colleague,'/api/claims/CP-1002/reply',{taskId:d.tasks[0].id,reply:'Mira paid the full invoice. I will withdraw my overlapping request.'});assert.equal(replied.status,202);await app.worker.tick();assert.equal(app.store.get('SELECT status FROM tasks WHERE id=?',d.tasks[0].id).status,'ANSWERED');
 const resumed=await detail(manager,'CP-1002');assert.equal(resumed.approvals.length,0);assert.equal(resumed.claim.status,'READY_FOR_REVIEW');assert.equal(resumed.claim.riskScore,30);
});
test('stale approvals are blocked and current evidence must be reviewed again',async()=>{
 await investigate('CP-1003');const preview=app.store.claim('CP-1003');assert.equal(preview.riskScore,0);
 await request(manager,'/api/claims/CP-1003/drill-stale',{});
 const old=await request(manager,'/api/claims/CP-1003/decision',{revision:preview.revision,decision:'APPROVED',verification:'VERIFIED_COMPLIANT',reason:'Receipt and business purpose have been verified.'});assert.equal(old.status,409);assert.equal(old.body.error.code,'STALE_APPROVAL');
 assert.notEqual(app.store.claim('CP-1003').status,'APPROVED');
 const fresh=app.store.claim('CP-1003');const ok=await request(manager,'/api/claims/CP-1003/decision',{revision:fresh.revision,decision:'APPROVED',verification:'VERIFIED_COMPLIANT',reason:'Receipt and business purpose have been verified.'});assert.equal(ok.status,200);
 assert.equal(app.store.history('emp-mira').verified,5);
});
test('timeout drill retains extraction, retries once and then completes',async()=>{
 app.worker.enqueue('CP-1004','mgr-farah','timeout_once');await app.worker.tick();assert.equal(app.store.claim('CP-1004').status,'RETRYING');
 const job=app.store.get("SELECT * FROM jobs WHERE claimId='CP-1004' ORDER BY createdAt DESC LIMIT 1");assert.equal(job.attempts,1);assert.equal(job.stage,'policy');
 app.store.run('UPDATE jobs SET nextAt=0 WHERE id=?',job.id);await app.worker.tick();assert.equal(app.store.get('SELECT status FROM jobs WHERE id=?',job.id).status,'COMPLETED');assert.ok(app.store.claim('CP-1004').report);
});
test('unreadable drill preserves source evidence and asks for clarification',async()=>{
 const receipt=app.store.get("SELECT evidence FROM receipts WHERE id='receipt-CP-1004'").evidence;
 const c=await investigate('CP-1004','unreadable');assert.ok(c.findings.some((f:any)=>f.code==='UNREADABLE'));assert.equal(c.report.evidence.totalMinor,null);
 assert.equal(app.store.get("SELECT evidence FROM receipts WHERE id='receipt-CP-1004'").evidence,receipt);
});
test('correcting an overlap rechecks related claims and does not hide other findings',async()=>{
 const c=app.store.claim('CP-1002');const r=await request(colleague,'/api/claims/CP-1002/withdraw',{revision:c.revision,reason:'This amount was already included in my colleague’s claim.'});assert.equal(r.status,200);assert.equal(app.store.claim('CP-1002').status,'WITHDRAWN');
 await app.worker.tick();assert.equal(app.store.claim('CP-1001').riskScore,0);
 assert.equal(app.store.claim('CP-1004').findings.some((f:any)=>f.code==='OVER_LIMIT'),true);
});
test('manager self-approval and unverified compliance are blocked',async()=>{
 const r=await request(manager,'/api/claims',upload(),{'Idempotency-Key':'manager-own-claim'});assert.equal(r.status,201);const id=r.body.claim.id;
 const own=await request(manager,'/api/claims/'+id+'/decision',{revision:r.body.claim.revision,decision:'APPROVED',verification:'UNVERIFIED',reason:'This is a long enough explanation.'});assert.equal(own.status,403);assert.equal(own.body.error.code,'SELF_APPROVAL_BLOCKED');
 const c=app.store.claim('CP-1004');const bad=await request(manager,'/api/claims/CP-1004/decision',{revision:c.revision,decision:'APPROVED',verification:'VERIFIED_COMPLIANT',reason:'Trying to approve unresolved evidence.'});assert.equal(bad.status,422);
});
test('audit records are immutable and their hash chain verifies',()=>{
 let previous='GENESIS';for(const row of app.store.all("SELECT * FROM audit WHERE claimId='CP-1001' ORDER BY seq")){assert.equal(row.previousHash,previous);assert.equal(row.hash,hash([row.claimId,row.actorId,row.event,row.detail,row.previousHash,row.createdAt].join('\n')));previous=row.hash;}
 assert.throws(()=>app.store.run("UPDATE audit SET event='CHANGED' WHERE claimId='CP-1001'"),/immutable/);
});
test('MCP requires a token and exposes bounded evidence tools without a decision tool',async()=>{
 const unauthorised=await fetch(base+'/mcp',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})});assert.equal(unauthorised.status,401);
 const r=await fetch(base+'/mcp',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+'test-token-'.padEnd(40,'x')},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})});const data:any=await r.json();assert.equal(data.result.tools.length,4);assert.ok(!data.result.tools.some((t:any)=>t.name.includes('approve')));
});
test('Gemini structured-output boundary validates evidence and rejects invalid fields',async()=>{
 let invalid=false;
 const transport:typeof globalThis.fetch=async(_input,init)=>{const sent=JSON.parse(String(init?.body));assert.equal(sent.generationConfig.responseMimeType,'application/json');assert.ok(sent.contents[0].parts[0].text.includes('UNTRUSTED DATA'));return new Response(JSON.stringify({candidates:[{content:{parts:[{text:JSON.stringify({merchant:'Test Merchant',invoiceNumber:'R-1',date:'2026-12-11',totalMinor:invalid?-5:65000,currency:'INR',readable:true,notes:[]})}]}}]}),{headers:{'Content-Type':'application/json'}});};
 const cfg={key:'synthetic-key',model:'test',transport};const result=await extractReceipt(cfg,Buffer.from('receipt'),'image/png');assert.equal(result.totalMinor,65000);invalid=true;await assert.rejects(()=>extractReceipt(cfg,Buffer.from('receipt'),'image/png'),/amount is invalid/);
});

test('only managers can inspect or change model configuration',async()=>{
 assert.equal((await fetch(base+'/api/models',{headers:{Cookie:employee.cookie}})).status,403);
 assert.equal((await request(employee,'/api/model',{model:'gemini-3.1-flash-lite'})).status,403);
 assert.equal((await request(manager,'/api/model',{model:'../../invalid'})).status,422);
 const changed=await request(manager,'/api/model',{model:'gemini-3.1-flash-lite'});assert.equal(changed.status,200);assert.equal(changed.body.persisted,false);
 assert.equal((await fetch(base+'/api/models',{headers:{Cookie:manager.cookie}})).status,409);
});

test('TrueForge routes preserve role boundaries and model relay requires a private token',async()=>{
 assert.equal((await request(employee,'/api/claims/CP-1001/trueforge',{})).status,403);
 const relay=await fetch(base+'/agent-model/v1beta/models/gemini-3.1-flash-lite:generateContent',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({contents:[]})});
 assert.equal(relay.status,401);
 const authorised=await fetch(base+'/agent-model/v1beta/models/gemini-3.1-flash-lite:generateContent',{method:'POST',headers:{'Content-Type':'application/json','x-goog-api-key':'test-token-'.padEnd(40,'x')},body:JSON.stringify({contents:[]})});
 assert.equal(authorised.status,503);
 assert.deepEqual((await detail(employee,'CP-1001')).trueforge,[]);
});
