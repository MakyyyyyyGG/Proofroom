import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const temp=await mkdtemp(path.join(tmpdir(),'proofroom-flow-'));
process.env.PROOFROOM_DATA=path.join(temp,'db');
const {createRun,getRun,db,mutate,recoverInterrupted}=await import('../lib/store.mjs');
const {applyAction}=await import('../lib/actions.mjs');
const {executeStage}=await import('../lib/engine.mjs');
const setup=()=>createRun({repo:temp,name:'Fixture',previewUrl:'http://localhost:4000',goal:'Open a task'});
after(async()=>{db().close();await rm(temp,{recursive:true,force:true});});
function adapters(custom={}) {
  return {prepareSource:async()=>{},startPreview:async()=>'http://127.0.0.1:7777',discover:async()=>({pages:[{path:'/'}]}),
    captureBaseline:async()=>({pages:[],mismatch:false}),runAudit:async()=>({findings:[]}),
    runDesign:async()=>({summary:'Review direction',layouts:[{}]}),runImplementation:async()=>({summary:'Edited'}),
    measureQA:async()=>({issues:[],blocked:[],pages:[]}),runReviewer:async()=>({pass:true,findings:[]}),
    freezeRevision:async()=>({revision:'accepted-sha'}),getDiff:async()=>({revision:'accepted-sha'}),resetSource:async()=>{},...custom};
}
async function drain(id,tools) {
  for(let i=0;i<30 && getRun(id).status==='queued';i++) await executeStage(id,tools);
  return getRun(id);
}
test('baseline selection, revision approval, frontend repair, delivery and explicit publishing',async()=>{
  const r=setup();let qa=0,implement=0,push=0;
  const tools=adapters({captureBaseline:async()=>({mismatch:true}),runImplementation:async()=>({edit:++implement}),
    runReviewer:async()=>({pass:++qa>1,findings:qa===1?['Expected error state missing']:[]}),pushRevision:async(ctx,revision)=>{push++;return {revision,branch:'redesign/test'};}});
  assert.equal((await drain(r.id,tools)).status,'waiting_baseline');
  applyAction(r.id,{action:'baseline',choice:'local'});
  const pending=await drain(r.id,tools);const v=pending.nodes.design.result.version;
  assert.equal(pending.status,'waiting_approval');assert.equal(implement,0);
  applyAction(r.id,{action:'revise',version:v,feedback:'Make the action clearer.'});
  const changed=await drain(r.id,tools);
  assert.throws(()=>applyAction(r.id,{action:'approve',version:v}),/changed/);
  applyAction(r.id,{action:'approve',version:changed.nodes.design.result.version});
  const done=await drain(r.id,tools);
  assert.equal(done.status,'complete');assert.equal(implement,2);assert.equal(done.repairs,1);assert.equal(push,0);
  assert.throws(()=>applyAction(r.id,{action:'push',revision:'unreviewed'}),/exact/);
  applyAction(r.id,{action:'push',revision:'accepted-sha',remote:'fixture',branch:done.nodes.delivery.result.branch});await drain(r.id,tools);assert.equal(push,1);
  assert.throws(()=>applyAction(r.id,{action:'push',revision:'accepted-sha'}),/already/);
  applyAction(r.id,{action:'rerun',node:'audit'});
  assert.equal(getRun(r.id).approval,undefined);
  assert.equal((await drain(r.id,tools)).status,'waiting_approval');
});
test('retries end after three repairs and unknown pages cannot yield an unqualified pass',async()=>{
  for(const partial of [true,false]){
    const run=setup();
    const tools=adapters({measureQA:async()=>({issues:partial?[]:['overflow'],blocked:partial?['/account']:[],pages:[]})});
    const pending=await drain(run.id,tools);applyAction(run.id,{action:'approve',version:pending.nodes.design.result.version});
    const result=await drain(run.id,tools);
    assert.equal(result.status,partial?'incomplete':'blocked');
    assert.equal(result.repairs,partial?0:3);
    assert.throws(()=>applyAction(run.id,{action:'push',revision:'accepted-sha'}),/exact/);
  }
});
test('worker resumes the same implementation journal during a repair',async()=>{
  const run=setup();mutate(run.id,r=>{r.stage='implement';r.status='running';r.repairs=1;r.feedback='Repair mobile';});
  recoverInterrupted();const recovered=getRun(run.id);
  assert.equal(recovered.resetBefore,undefined);assert.equal(recovered.repairs,1);assert.equal(recovered.feedback,'Repair mobile');assert.equal(recovered.status,'queued');
});

test('a missing viewport on the selected baseline keeps the result incomplete',async()=>{
  const run=setup();
  const tools=adapters({captureBaseline:async()=>({mismatch:true,pages:[{path:'/',role:'Public',local:{desktop:{screenshot:'/a'},mobile:{screenshot:'/b'}},supplied:{desktop:{screenshot:'/c'},mobile:{status:'blocked'}}}]})});
  await drain(run.id,tools);
  applyAction(run.id,{action:'baseline',choice:'supplied'});
  const pending=await drain(run.id,tools);
  applyAction(run.id,{action:'approve',version:pending.nodes.design.result.version});
  const result=await drain(run.id,tools);
  assert.equal(result.status,'incomplete');
  assert.equal(result.baselineGaps[0].viewport,'mobile');
});

