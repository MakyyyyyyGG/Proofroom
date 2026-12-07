import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const folder=await mkdtemp(path.join(tmpdir(),'proofroom-recommendations-'));
process.env.PROOFROOM_DATA=folder;
const {createRun:createCurrentRun, getRun, mutate, db}=await import('../lib/store.mjs');
const {executeStage}=await import('../lib/engine.mjs');
const {applyAction}=await import('../lib/actions.mjs');
after(async()=>{db().close();await rm(folder,{recursive:true,force:true});});
const preview='https://preview.example.org/';
const repository='https://github.com/example/store';
const finding=element=>({element,evidence:'Seen on the home page',fix:'Update '+element,criterion:element+' is clear',path:'/',role:'public'});
const noCall=()=>{throw Error('Unexpected adapter call');};
const previews=item=>({
  design:{element:item.element},visual:{desktop:'/api/artifacts/test/'+item.id+'-desktop.png',mobile:'/api/artifacts/test/'+item.id+'-mobile.png'}
});
// These fixtures model saved reviews from before the streaming workflow existed.
function createRun(config) {
  const run=createCurrentRun(config);
  return mutate(run.id,r=>{delete r.config.pipelineVersion;delete r.pipeline;});
}
function adapters(overrides={}) {
  return {
    startPreview:noCall,prepareSource:noCall,discover:async()=>({pages:[{path:'/'}]}),
    captureBaseline:async()=>({pages:[],mismatch:false}),
    runAudit:async()=>({findings:['Menu','Heading','Footer'].map(finding)}),
    proposeRecommendation:async(ctx,item,{redesign})=>({fix:(redesign?'Revised ':'Change ')+item.element,criterion:'Visible '+item.element,...previews(item)}),
    assembleApprovedDesign:async(ctx,items)=>({version:'signed',scope:'items',changes:items.map(item=>item.fix)}),
    runImplementation:noCall,freezeRevision:async()=>({revision:'abc'}),measureQA:async()=>({issues:[],pages:[]}),
    runReviewer:async()=>({pass:true,findings:[]}),getDiff:async()=>({revision:'abc'}),...overrides
  };
}
async function drain(id,tools) {
  for(let n=0;n<20 && getRun(id).status==='queued';n++) await executeStage(id,tools);
  const result=getRun(id);
  assert.notEqual(result.status,'queued','worker made no progress');
  return result;
}
function decide(run,item,decision) {
  return applyAction(run.id,{action:'recommendation',id:item.id,version:item.version,decision});
}
test('requesting a captured pattern prepares only that component and preserves earlier decisions',async()=>{
  const run=createRun({sourceUrl:preview});
  const pattern={title:'Fat left borders',desktop:'/api/artifacts/test/rails.png',mobile:'/api/artifacts/test/mobile-rails.png',signal:'Seven equal cards have different rails.',alternative:'Group the variants in one list.',criterion:'Pair every sample with its label.'};
  const tools=adapters({runAudit:async()=>({findings:[finding('Footer')],layouts:[{path:'/',role:'Public',patterns:[pattern]}]})});
  const ready=await drain(run.id,tools);
  decide(run,ready.recommendations[0],'keep');
  const request={action:'propose_pattern',path:'/',role:'Public',title:pattern.title};
  assert.throws(()=>applyAction(run.id,{...request,title:'Fake'}),/captured/);
  applyAction(run.id,request);
  const updated=await drain(run.id,tools);
  assert.equal(updated.status,'analysis_complete');
  assert.deepEqual(updated.recommendations.map(i=>i.status),['pending','kept']);
  assert.equal(updated.recommendations[0].patternTitle,pattern.title);
  assert.equal(updated.recommendations[0].screenshot,pattern.desktop);
  assert.equal(updated.recommendations[1].version,ready.recommendations[0].version);
  assert.throws(()=>applyAction(run.id,request),/already exists/);
});
test('preview-only analysis collects evidence and supports independent decisions without a checkout or implementation',async()=>{
  const run=createRun({sourceUrl:preview});
  assert.equal(run.config.mode,'analysis');
  const tools=adapters();
  const first=await drain(run.id,tools);
  assert.equal(first.status,'analysis_complete');
  const [menu,heading,footer]=first.recommendations;
  assert.ok(first.recommendations.every(item=>item.visual.desktop && item.visual.mobile));
  decide(run,menu,'approve');decide(run,footer,'keep');decide(run,heading,'redesign');
  const revised=await drain(run.id,tools);
  assert.equal(revised.status,'analysis_complete');
  assert.deepEqual(revised.recommendations.map(item=>item.status),['approved','pending','kept']);
  const alternative=revised.recommendations[1];
  assert.notEqual(alternative.version,heading.version);assert.equal(alternative.fix,'Revised Heading');
  assert.deepEqual([revised.recommendations[0].version,revised.recommendations[2].version],[menu.version,footer.version]);
  assert.throws(()=>decide(run,heading,'approve'),/changed/);
  decide(run,alternative,'approve');
  assert.equal(getRun(run.id).status,'analysis_complete');
  for(const input of [{action:'approve'},{action:'rerun',node:'implement'},{action:'push'},{action:'attach_source'}])
    assert.throws(()=>applyAction(run.id,input));
  assert.equal(getRun(run.id).nodes.implement.status,'pending');
  mutate(run.id,r=>{r.stage='implement';r.status='queued';});
  assert.match((await executeStage(run.id,tools)).nodes.implement.error,/analysis only/);
});
test('a completed review can request a new concept and retain its prior decision when the original wins',async()=>{
  const run=createCurrentRun({sourceUrl:preview,mode:'analysis'});
  const item={...finding('Hero'),id:'hero',version:'v1',status:'approved',...previews({id:'hero',element:'Hero'})};
  mutate(run.id,r=>{r.stage='approval';r.status='analysis_complete';r.nodes.audit.status='done';r.recommendations=[item];});
  applyAction(run.id,{action:'recommendation',id:item.id,version:item.version,decision:'redesign',feedback:'Compare the opening arrangement.'});
  const originalPreferred={assessment:'The existing hero served the task.',desktop:'The key action remains prominent.',mobile:'The phone number stays visible.'};
  const result=await drain(run.id,adapters({proposeRecommendation:async()=>({originalPreferred})}));
  assert.equal(result.status,'analysis_complete');
  assert.equal(result.recommendations[0].status,'approved');
  assert.equal(result.recommendations[0].version,item.version);
  assert.deepEqual(result.recommendations[0].visual,item.visual);
  assert.deepEqual(result.recommendations[0].originalPreferred,originalPreferred);
});

test('GitHub reviews send only approved recommendations to assembly, implementation and repair',async()=>{
  const run=createRun({sourceUrl:repository,mode:'implementation'});
  let selected,rounds=0;
  const tools=adapters({prepareSource:async()=>{},startPreview:async()=>'http://127.0.0.1:6789/',
    runImplementation:async ctx=>{
      rounds++;
      assert.deepEqual(ctx.recommendations.map(i=>i.id),[selected.id]);
      assert.deepEqual(ctx.nodes.audit.result.findings.map(i=>i.id),[selected.id]);
      assert.deepEqual(ctx.nodes.design.result.changes,[selected.fix]);
      if(rounds===2) assert.deepEqual(JSON.parse(ctx.feedback).reviewer.map(f=>f.itemId),[selected.id]);
      return {summary:'Updated menu'};
    },
    runReviewer:async()=>rounds===1?{pass:false,findings:[{itemId:selected.id,fix:'Adjust menu'},{itemId:'unapproved',fix:'Edit footer'}]}:
      {pass:false,findings:[],outOfScope:['Existing footer issue']},
  });
  const first=await drain(run.id,tools);
  assert.equal(first.status,'waiting_recommendations');assert.ok(first.recommendations.every(item=>item.design));
  const [menu,heading,footer]=first.recommendations;selected=menu;
  decide(run,menu,'approve');decide(run,heading,'keep');
  assert.equal(getRun(run.id).status,'waiting_recommendations');assert.equal(rounds,0);
  decide(run,footer,'keep');
  const result=await drain(run.id,tools);
  assert.equal(rounds,2);assert.equal(result.status,'incomplete');assert.equal(result.repairs,1);
  assert.deepEqual(result.approval.items,[{id:menu.id,version:menu.version}]);
  assert.throws(()=>applyAction(run.id,{action:'push',revision:'abc'}),/exact/);
});
test('full preview review waits for source, then checks whether approved recommendations apply to it',async()=>{
  for(const choice of ['local','supplied']) {
    const run=createRun({sourceUrl:preview,mode:'implementation'});
    let attached=false,implemented=0;
    const tools=adapters({prepareSource:async()=>{attached=true;},startPreview:async()=>'http://127.0.0.1:6789/',
      captureBaseline:async()=>({pages:[],mismatch:attached}),runImplementation:async()=>{implemented++;return {};}});
    const first=await drain(run.id,tools);
    const [menu,...others]=first.recommendations;
    decide(run,menu,'approve');others.forEach(item=>decide(run,item,'keep'));
    assert.equal(getRun(run.id).status,'waiting_source');assert.equal(attached,false);
    assert.throws(()=>applyAction(run.id,{action:'attach_source',repoUrl:'https://example.org/bad'}));
    applyAction(run.id,{action:'attach_source',repoUrl:repository});
    assert.equal((await drain(run.id,tools)).status,'waiting_baseline');assert.equal(implemented,0);
    applyAction(run.id,{action:'baseline',choice});
    const result=await drain(run.id,tools);
    if(choice==='local') {
      assert.equal(result.status,'waiting_recommendations');assert.equal(implemented,0);
      assert.ok(result.recommendations.every(item=>item.status==='pending'));assert.notEqual(result.recommendations[0].id,menu.id);
    } else {assert.equal(result.status,'complete');assert.equal(implemented,1);}
  }
});
test('all kept and no findings end a full review without asking for source',async()=>{
  for(const findings of [[finding('Menu')],[]]) {
    const run=createRun({sourceUrl:preview,mode:'implementation'});
    const result=await drain(run.id,adapters({runAudit:async()=>({findings})}));
    if(result.recommendations.length) decide(run,result.recommendations[0],'keep');
    assert.equal(getRun(run.id).status,'kept');assert.equal(getRun(run.id).nodes.implement.status,'pending');
  }
});
for(const mode of ['implementation','analysis']) test(mode+' retries missing visual pairs and keeps completed recommendations intact',async()=>{
  const run=createRun({sourceUrl:preview,mode});
  const calls=[];let fail=true;
  const tools=adapters({proposeRecommendation:async(ctx,item)=>{
    calls.push(item.element);
    if(item.element==='Heading' && fail){fail=false;return {...item,design:{element:item.element},visual:{desktop:'/api/artifacts/test/desktop.png'}};}
    return {...item,...previews(item)};
  }});
  assert.equal((await drain(run.id,tools)).status,'blocked');
  applyAction(run.id,{action:'rerun',node:'design'});
  assert.equal((await drain(run.id,tools)).status,mode==='analysis'?'analysis_complete':'waiting_recommendations');
  assert.deepEqual(calls,['Menu','Heading','Heading','Footer']);
});
test('older analysis reports can render previews and require a fresh decision on text-only approvals',async()=>{
  const run=createRun({sourceUrl:preview});
  const original=await drain(run.id,adapters());
  decide(run,original.recommendations[0],'approve');
  decide(run,original.recommendations[1],'keep');
  mutate(run.id,r=>{for(const item of r.recommendations.slice(0,2)){delete item.visual;delete item.design;}});
  assert.throws(()=>decide(run,original.recommendations[0],'approve'),/previews/);
  applyAction(run.id,{action:'render_previews'});
  const updated=await drain(run.id,adapters());
  assert.equal(updated.status,'analysis_complete');
  assert.deepEqual(updated.recommendations.map(item=>item.status),['pending','kept','pending']);
  assert.equal(updated.recommendations[2].version,original.recommendations[2].version);
  assert.throws(()=>decide(run,original.recommendations[0],'approve'),/changed/);
  assert.equal(updated.nodes.implement.status,'pending');
});
test('a rejected replacement preserves its prior preview and every independent decision',async()=>{
  const run=createRun({sourceUrl:preview,mode:'implementation'});
  const ready=await drain(run.id,adapters());
  const [menu,heading]=ready.recommendations;
  decide(run,heading,'approve');
  decide(run,menu,'redesign');
  const recovered=await drain(run.id,adapters({proposeRecommendation:async()=>{throw Error('Mobile labels are unreadable.');}}));
  assert.equal(recovered.status,'waiting_recommendations');
  assert.equal(recovered.recommendations[0].version,menu.version);
  assert.deepEqual(recovered.recommendations[0].visual,menu.visual);
  assert.match(recovered.recommendations[0].redesignError,/Mobile/);
  assert.equal(recovered.recommendations[1].status,'approved');
  decide(run,menu,'redesign');
  const revised=await drain(run.id,adapters());
  assert.equal(revised.recommendations[0].redesignError,undefined);
  assert.notEqual(revised.recommendations[0].version,menu.version);
});
test('a rejected layout concept leaves sibling proposals reviewable and can be redesigned on its own',async()=>{
  const run=createRun({sourceUrl:preview});
  const findings=['Scale output','Bases'].map(element=>({...finding(element),kind:'layout-craft'}));
  const tools=adapters({runAudit:async()=>({findings}),proposeRecommendation:async(ctx,item)=>{
    if(item.element==='Scale output')throw Error('The rendered direction for Scale output needs another design pass.');
    return {...item,...previews(item)};
  }});
  const first=await drain(run.id,tools);
  assert.equal(first.status,'analysis_complete');
  const [scale,bases]=first.recommendations;
  assert.match(scale.redesignError,/another design pass/);
  assert.throws(()=>decide(first,scale,'approve'),/both visual previews/);
  decide(first,bases,'keep');
  decide(first,scale,'redesign');
  const next=await drain(run.id,adapters());
  assert.equal(next.recommendations[0].redesignError,undefined);
  assert.ok(next.recommendations[0].visual.mobile);
  assert.deepEqual(next.recommendations.map(i=>i.status),['pending','kept']);
  assert.equal(next.recommendations[1].version,bases.version);
  assert.equal(next.nodes.implement.status,'pending');
});
test('layout exploration renders one separate, unapproved option for the selected reviewed page',async()=>{
  const run=createRun({sourceUrl:preview});
  const tools=adapters({runAudit:async()=>({layouts:[{path:'/',role:'public',desktop:'/screenshot.png',visitorTask:'Browse collections'}],findings:[finding('Menu')]})});
  const ready=await drain(run.id,tools);
  decide(run,ready.recommendations[0],'keep');
  const request={action:'explore_layout',path:'/',role:'public',feedback:'Explore the gallery entrance.'};
  assert.throws(()=>applyAction(run.id,{...request,path:'/unvisited'}),/reviewed page/);
  applyAction(run.id,request);
  const visited=[];
  const explored=await drain(run.id,{...tools,proposeRecommendation:async(ctx,item,options)=>{
    visited.push(item.kind);assert.deepEqual(options,{redesign:false,feedback:request.feedback});return {...item,...previews(item)};
  }});
  assert.deepEqual(visited,['layout']);assert.equal(explored.status,'analysis_complete');
  assert.equal(explored.recommendations[0].status,'pending');
  assert.equal(explored.recommendations[1].status,'kept');
  assert.equal(explored.recommendations[1].version,ready.recommendations[0].version);
  assert.equal(explored.nodes.implement.status,'pending');
});
