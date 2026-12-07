import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';

const folder=await mkdtemp(path.join(tmpdir(),'proofroom-pipeline-decisions-'));
process.env.PROOFROOM_DATA=folder;
const {createRun,mutate,getRun,db}=await import('../lib/store.mjs');
const {applyAction}=await import('../lib/actions.mjs');
const {decidedScope,finishDecisions}=await import('../lib/recommendations.mjs');
const {executeStage}=await import('../lib/engine.mjs');
after(async()=>{db().close();await rm(folder,{recursive:true,force:true});});

function setup() {
  const run=createRun({sourceUrl:'https://github.com/example/demo',mode:'implementation'});
  assert.equal(run.config.pipelineVersion,1);
  return mutate(run.id,r=>{
    r.stage='audit';r.status='running';r.nodes.audit.status='running';
    r.recommendations=[
      {id:'a',version:'1',path:'/',element:'Menu',status:'pending',conceptStatus:'ready',design:{},
        visual:{desktop:'/api/artifacts/x/desktop.png',mobile:'/api/artifacts/x/mobile.png'}},
      {id:'b',version:'1',path:'/about',element:'About',status:'pending'},
    ];
  });
}
const approve=(run,id='a',version='1')=>applyAction(run.id,{action:'recommendation',decision:'approve',id,version});
const implement=(run,items=[{id:'a',version:'1'}])=>applyAction(run.id,{action:'implement_approved',items});

test('ready concepts accept decisions during auditing and implementation requires an explicit current selection',()=>{
  const run=setup();
  assert.throws(()=>approve(run,'a','old'),/changed/);
  assert.throws(()=>approve(run,'b'),/both visual previews/);
  assert.equal(approve(run).stage,'audit');
  assert.throws(()=>implement(run),/Finish the site audit/);
  mutate(run.id,r=>{r.nodes.audit.status='done';finishDecisions(r);});
  assert.equal(getRun(run.id).status,'waiting_recommendations');
  assert.throws(()=>implement(run,[{id:'a',version:'stale'}]),/selection changed/);
  const next=implement(run);
  assert.equal(next.stage,'approval');
  assert.equal(next.status,'queued');
  assert.deepEqual(decidedScope(next).map(item=>item.id),['a']);
  assert.equal(next.recommendations[1].status,'pending');
});

test('manual concept requests stay in the current audit and a pending request cannot race a second decision',()=>{
  const run=setup();
  const request={action:'render_concept',id:'b',version:'1'};
  const next=applyAction(run.id,request);
  assert.equal(next.stage,'audit');
  assert.equal(next.status,'running');
  assert.equal(next.recommendations[1].conceptRequest.version,'1');
  assert.equal(next.recommendations[1].conceptRequest.redesign,false);
  assert.throws(()=>applyAction(run.id,request),/already being prepared/);
  assert.throws(()=>applyAction(run.id,{...request,action:'recommendation',decision:'keep'}),/already being prepared/);
  approve(run);
  assert.equal(getRun(run.id).recommendations[0].status,'approved');
});

test('a blocked concept queue keeps successful previews actionable without clearing the provider error',()=>{
  const run=setup();
  mutate(run.id,r=>{
    r.stage='design';r.status='blocked';r.nodes.audit.status='done';
    r.nodes.design={status:'failed',error:'Provider unavailable'};
    r.recommendations[1].conceptStatus='unavailable';
  });
  const decided=approve(run);
  assert.equal(decided.status,'blocked');
  assert.equal(decided.nodes.design.error,'Provider unavailable');
  assert.throws(()=>approve(run,'b'),/both visual previews/);
  const selected=implement(run);
  assert.equal(selected.status,'queued');
  assert.deepEqual(decidedScope(selected).map(item=>item.id),['a']);
});

test('selection is frozen while the design stage drains, and later manual rendering preserves the signed scope',async()=>{
  const run=setup();
  approve(run);
  applyAction(run.id,{action:'render_concept',id:'b',version:'1'});
  mutate(run.id,r=>{r.nodes.audit.status='done';r.stage='design';});
  const draining=implement(run);
  assert.equal(draining.stage,'design');
  assert.deepEqual(draining.implementationSelection,[{id:'a',version:'1'}]);
  assert.equal(draining.recommendations[1].conceptRequest,undefined);
  assert.throws(()=>applyAction(run.id,{action:'recommendation',decision:'keep',id:'a',version:'1'}),/submitted/);
  mutate(run.id,r=>{
    r.stage='delivery';r.status='complete';r.approval={version:'design',items:r.implementationSelection};
    r.nodes.design={status:'done',result:{version:'design',scope:'items'}};
    r.nodes.delivery={status:'done',result:{revision:'published-revision'}};
  });
  const requested=applyAction(run.id,{action:'render_concept',id:'b',version:'1'});
  assert.equal(requested.operation,'report_concept');
  assert.equal(requested.returnStatus,'complete');
  assert.deepEqual(requested.approval.items,draining.implementationSelection);
  assert.equal(requested.revisionRequest.id,'b');
  const rejected=await executeStage(run.id,{proposeRecommendation:async()=>{throw Error('Design needs another pass');}});
  assert.equal(rejected.status,'complete');
  assert.equal(rejected.nodes.design.result.version,'design');
  assert.match(rejected.recommendations[1].redesignError,/another pass/);
  applyAction(run.id,{action:'render_concept',id:'b',version:'1'});
  const updated=await executeStage(run.id,{proposeRecommendation:async()=>({
    fix:'Make navigation visible.',criterion:'Label is visible.',design:{title:'Clear navigation'},
    visual:{desktop:'/api/artifacts/x/b-desktop.png',mobile:'/api/artifacts/x/b-mobile.png'},
  })});
  assert.equal(updated.status,'complete');
  assert.equal(updated.stage,'delivery');
  assert.equal(updated.nodes.delivery.result.revision,'published-revision');
  assert.equal(updated.nodes.design.result.version,'design');
  assert.deepEqual(updated.approval,requested.approval);
  assert.equal(updated.recommendations[1].conceptStatus,'ready');
});

test('retrying a failed audit keeps checkpoints and decisions, while a fresh audit clears earlier measurements',()=>{
  const run=setup();
  approve(run);
  mutate(run.id,r=>{
    r.status='blocked';
    r.nodes.audit={status:'failed',result:{layouts:[{path:'/'}]}};
    r.pipeline.readyAt=['2026-12-07T01:00:00Z'];
  });
  db().prepare('INSERT INTO stage_timings VALUES(?,?,?,?,?)').run(run.id,'audit',3000,1,0);
  const resumed=applyAction(run.id,{action:'rerun',node:'audit'});
  assert.equal(resumed.recommendations[0].status,'approved');
  assert.equal(resumed.nodes.audit.result.layouts[0].path,'/');
  assert.equal(getRun(run.id,true).pipeline.timings[0].elapsedMs,3000);
  mutate(run.id,r=>{r.status='waiting_recommendations';r.stage='approval';r.nodes.audit.status='done';});
  const fresh=applyAction(run.id,{action:'rerun',node:'audit'});
  assert.equal(fresh.recommendations,undefined);
  assert.equal(fresh.nodes.audit.result,undefined);
  assert.deepEqual(getRun(run.id,true).pipeline.timings,[]);
});
