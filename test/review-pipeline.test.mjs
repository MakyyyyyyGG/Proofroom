import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = await mkdtemp(path.join(tmpdir(), 'proofroom-pipeline-'));
process.env.PROOFROOM_DATA = dir;
const { createRun, getRun, mutate, db } = await import('../lib/store.mjs');
const { executeStage } = await import('../lib/engine.mjs');
const { applyAction } = await import('../lib/actions.mjs');
after(async () => { db().close(); await rm(dir, { recursive: true, force: true }); });

function startAtAudit() {
  const run = createRun({ sourceUrl: 'https://example.org' });
  assert.equal(run.config.pipelineVersion, 1);
  mutate(run.id, r => { r.stage = 'audit'; });
  return run.id;
}
const finding = i => ({ path: '/p' + i, role: 'Public', element: 'Form ' + i, taskImpact: 'blocking',
  severity: 'high', evidence: 'Covered form', impact: 'Cannot submit', fix: 'Uncover form', criterion: 'Submit is reachable' });
const partial = i => ({ layouts: [{ auditKey: 'key-' + i, path: '/p' + i, role: 'Public', findings: [finding(i)] }],
  findings: [finding(i)], skipped: [], preserve: [] });
const visual = item => ({ ...item, design: { element: item.element }, visual: {
  desktop: '/api/artifacts/test/desktop.png', mobile: '/api/artifacts/test/mobile.png' } });
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

test('the first ready concept streams before audit completion, three slots are shared, and only five successes count', async () => {
  const id = startAtAudit();
  let active = 0, peak = 0, early = false;
  const completed = new Set();
  const track = async fn => {
    active++; peak = Math.max(peak, active);
    try { return await fn(); } finally { active--; }
  };
  const tools = {
    runAudit: async ({ auditPipeline }) => {
      await Promise.all(Array.from({ length: 10 }, (_, i) => auditPipeline.scheduleAudit(() => track(async () => {
        await wait(i === 0 ? 1 : 25);
        completed.add(i);
        await auditPipeline.onGroup(partial(i));
      }))));
      return { layouts: [...completed].flatMap(i => partial(i).layouts), findings: [...completed].map(finding), skipped: [] };
    },
    proposeRecommendation: async (_, item) => track(async () => {
      if (completed.size < 10) early = true;
      if (item.path === '/p0') throw Object.assign(Error('Needs another design pass'), { code: 'CONCEPT_NEEDS_PASS' });
      await wait(2);
      return visual(item);
    })
  };
  await executeStage(id, tools);
  const run = await executeStage(id, tools);
  assert.equal(run.status, 'analysis_complete');
  assert.equal(peak, 3);
  assert.equal(early, true);
  assert.equal(run.pipeline.readyAt.length, 5);
  assert.equal(run.recommendations.filter(i => i.conceptStatus === 'ready').length, 5);
  assert.equal(run.recommendations.find(i => i.path === '/p0').conceptStatus, 'needs_pass');
  assert.equal(run.recommendations.length, 10);
});

test('early approvals persist and two automatic slots are available to later, more important pages', async () => {
  const id = startAtAudit();
  const early = Array.from({length: 7}, (_, i) => ({...finding(i), taskImpact:'friction'}));
  const late = [finding(7), finding(8)];
  let approved;
  const tools = {
    runAudit: async ({auditPipeline}) => {
      await auditPipeline.onGroup({ ...partial(0), findings: early });
      for(let i=0; i<100 && getRun(id).pipeline.readyAt.length<3; i++) await wait(5);
      const intermediate=getRun(id);
      assert.equal(intermediate.nodes.audit.status,'running');
      assert.equal(intermediate.pipeline.readyAt.length,3);
      approved=intermediate.recommendations.find(i=>i.conceptStatus==='ready');
      applyAction(id,{action:'recommendation',id:approved.id,version:approved.version,decision:'approve'});
      await auditPipeline.onGroup({...partial(7), findings:late});
      return {layouts:[...partial(0).layouts,...partial(7).layouts],findings:[...early,...late],skipped:[]};
    },
    proposeRecommendation: async (_, item) => visual(item)
  };
  await executeStage(id, tools);
  const done=await executeStage(id, tools);
  assert.equal(done.status,'analysis_complete');
  assert.equal(done.recommendations.find(i=>i.id===approved.id).status,'approved');
  assert.deepEqual(done.recommendations.filter(i=>i.visual).map(i=>i.path),['/p0','/p1','/p2','/p7','/p8']);
  const onDemand=done.recommendations.find(i=>!i.visual);
  applyAction(id,{action:'render_concept',id:onDemand.id,version:onDemand.version});
  const added=await executeStage(id,tools);
  assert.equal(added.recommendations.filter(i=>i.visual).length,6);
  assert.equal(added.pipeline.automaticIds.length,5);
});

test('recovered audit reuses its checkpoints and publishes an interrupted concept once', async () => {
  const id=startAtAudit();
  mutate(id, r=>{
    r.nodes.audit={status:'running',result:partial(0)};
    r.recommendations=[{...finding(0),id:'prior',version:'v1',status:'pending',conceptStatus:'rendering'}];
  });
  let attempts=0;
  const tools={
    runAudit:async ({auditPipeline})=>{
      assert.deepEqual(auditPipeline.completedLayouts.map(l=>l.auditKey),['key-0']);
      return partial(0);
    },
    proposeRecommendation:async (_,item)=>{attempts++;return visual(item);}
  };
  await executeStage(id,tools);const done=await executeStage(id,tools);
  assert.equal(done.recommendations.length,1);
  assert.deepEqual(done.pipeline.automaticIds,['prior']);
  assert.equal(attempts,1);
});

test('a failing in-flight concept does not block a separately approved implementation', async () => {
  const id=createRun({sourceUrl:'https://github.com/example/demo', mode:'implementation'}).id;
  mutate(id,r=>{
    r.stage='design';r.nodes.audit={status:'done',result:partial(0)};
    const approved={...finding(0),id:'approved',version:'1',status:'approved',conceptStatus:'ready'};
    r.recommendations=[visual(approved),{...finding(1),id:'later',version:'2',status:'pending'}];
  });
  const done=await executeStage(id,{proposeRecommendation:async ()=>{
    applyAction(id,{action:'implement_approved',items:[{id:'approved',version:'1'}]});
    throw Error('Provider temporary failure');
  }});
  assert.equal(done.status,'queued');
  assert.equal(done.stage,'approval');
  assert.deepEqual(done.implementationSelection,[{id:'approved',version:'1'}]);
  assert.match(done.recommendations[1].redesignError,/temporary failure/);
});

test('parallel lanes reserve distinct remedies and leave mechanical fixes available for manual rendering',async()=>{
  const id=startAtAudit();
  mutate(id,r=>{r.nodes.baseline.result={pages:[{role:'Public',path:'/care',navigationOrder:1}]};});
  const findings=[
    {...finding(0),path:'/tiny-gap',renderValue:'quick-fix',taskImpact:'blocking',remedyFamily:'adjust spacing'},
    {...finding(1),path:'/case',remedyFamily:'flatten-repeated-cards'},
    {...finding(2),path:'/care',remedyFamily:'Flatten repeated cards'},
    {...finding(3),path:'/',remedyFamily:'regroup actions'}
  ];
  const calls=[];
  const tools={
    runAudit:async()=>({findings,layouts:[],skipped:[]}),
    proposeRecommendation:async(_,item)=>{calls.push(item.path);await wait(2);return visual(item);}
  };
  await executeStage(id,tools);
  const run=await executeStage(id,tools);
  assert.deepEqual(calls,['/','/care']);
  assert.equal(run.recommendations.length,4);
  const quick=run.recommendations[0];
  applyAction(id,{action:'render_concept',id:quick.id,version:quick.version});
  const manual=await executeStage(id,tools);
  assert.deepEqual(calls,['/','/care','/tiny-gap']);
  assert.equal(manual.recommendations[0].conceptStatus,'ready');
  assert.equal(manual.pipeline.automaticIds.length,2);
});

test('a reviewed original consumes one automatic slot, remains pending, and the queue moves on',async()=>{
  const id=startAtAudit(),calls=[];
  const originalPreferred={assessment:'The original groups the choices clearly.',desktop:'Clear hierarchy.',mobile:'Readable order.',
    comparison:{desktop:'/api/artifacts/test/d.png',mobile:'/api/artifacts/test/m.png'}};
  const findings=Array.from({length:7},(_,i)=>({...finding(i),renderValue:'visual-decision'}));
  const tools={runAudit:async()=>({findings,layouts:[],skipped:[]}),proposeRecommendation:async(_,item)=>{
    calls.push(item.path);
    return item.path==='/p0'?{originalPreferred}:visual(item);
  }};
  await executeStage(id,tools);
  const run=await executeStage(id,tools);
  assert.equal(run.status,'analysis_complete');
  assert.equal(calls.length,5);
  assert.equal(calls.filter(path=>path==='/p0').length,1);
  assert.equal(run.pipeline.readyAt.length,4);
  assert.equal(run.pipeline.automaticIds.length,5);
  assert.deepEqual(run.recommendations[0].originalPreferred,originalPreferred);
  assert.equal(run.recommendations[0].conceptStatus,'original_preferred');
  assert.equal(run.recommendations[0].status,'pending');
  assert.equal(run.recommendations[0].visual,undefined);
});

test('a streaming redesign that favors the original retains the signed version and the previous visual',async()=>{
  const id=startAtAudit(), old=visual({...finding(0),id:'item',version:'existing',status:'pending'});
  mutate(id,r=>{
    r.recommendations=[{...old,conceptStatus:'queued',conceptRequest:{redesign:true,version:old.version,previousStatus:'approved'}}];
  });
  const originalPreferred={assessment:'Keep the current hierarchy.',desktop:'Editor leads.',mobile:'Order holds.'};
  const tools={runAudit:async()=>({findings:[],layouts:[],skipped:[]}),proposeRecommendation:async()=>({originalPreferred})};
  await executeStage(id,tools);
  const run=await executeStage(id,tools);
  const item=run.recommendations[0];
  assert.deepEqual(item.visual,old.visual);
  assert.deepEqual(item.design,old.design);
  assert.equal(item.fix,old.fix);
  assert.equal(item.version,'existing');
  assert.equal(item.status,'approved');
  assert.equal(item.conceptRequest,undefined);
  assert.equal(item.conceptStatus,'original_preferred');
  assert.deepEqual(run.pipeline.automaticIds,[]);
});

test('an original-preferred redesign cannot add an old approval to a newly submitted scope',async()=>{
  const id=createRun({sourceUrl:'https://github.com/example/demo',mode:'implementation'}).id;
  const selected=visual({...finding(0),id:'selected',version:'1',status:'approved',conceptStatus:'ready'});
  const other=visual({...finding(1),id:'other',version:'2',status:'pending',conceptStatus:'queued',
    conceptRequest:{redesign:true,version:'2',previousStatus:'approved'}});
  mutate(id,r=>{r.stage='design';r.nodes.audit={status:'done',result:partial(0)};r.recommendations=[selected,other];});
  const run=await executeStage(id,{proposeRecommendation:async()=>{
    applyAction(id,{action:'implement_approved',items:[{id:'selected',version:'1'}]});
    return {originalPreferred:{assessment:'Original works.',desktop:'Visible.',mobile:'Readable.'}};
  }});
  assert.equal(run.status,'queued');
  assert.equal(run.stage,'approval');
  assert.deepEqual(run.recommendations.filter(i=>i.status==='approved').map(i=>i.id),['selected']);
  assert.equal(run.recommendations[1].conceptStatus,'original_preferred');
  assert.deepEqual(run.recommendations[1].visual,other.visual);
});
