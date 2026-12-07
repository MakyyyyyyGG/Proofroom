import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { assembleApprovedDesign, proposeRecommendation } from '../lib/bots.mjs';

const item={id:'scale',version:'v1',kind:'layout-craft',role:'Public',path:'/',element:'Scale workspace',fix:'Group the base and ratio with their scale.',criterion:'The selected base and ratio are visible with the resulting scale.'};
const frame={currentView:{desktop:'first viewport',mobile:'first viewport'},currentAnchor:{desktop:-1,mobile:-1}};
const intact={issues:[],removals:[]};
const lookup=async()=>({status:'not needed',items:[]});
const journey={name:'Inspect scale',steps:[{action:'expect',selector:'text="Base"',value:''}],mocks:[]};
function concept(id,refined=false){
  const grid=id==='A'?'display:grid;grid-template-columns:1fr 2fr':'display:flex;flex-direction:column-reverse';
  const title=id==='A'?'Scale controls beside specimen':'Specimen above controls';
  const html='<style>*{box-sizing:border-box}body{margin:0}main{'+grid+';'+(refined?'border-top:12px solid #149e78':'')+'}section,form{padding:24px;min-height:150px}form{background:#234;color:white}section{background:#ddd}@media(max-width:600px){main{display:flex;flex-direction:'+(id==='A'?'column':'column-reverse')+'}}</style><main data-proofroom-concept><form>Base 16 · Ratio 1.25</form><section>20 · 25 · 31.25</section></main>';
  return {title,html,media:[],rationale:title,fix:id+' draft suggestion',criterion:item.criterion};
}
async function fixture(t,mode){
  const runDir=await mkdtemp(path.join(os.tmpdir(),'proofroom-directions-'));
  t.after(()=>rm(runDir,{recursive:true,force:true,maxRetries:3}));
  const artifactUrl=name=>'/artifacts/'+name;
  const page={path:item.path,role:item.role,template:'/',supplied:{}};
  for(const [size,width] of [['desktop',1440],['mobile',390]]){
    const src=new PNG({width,height:140});
    src.data.fill(255);
    await writeFile(path.join(runDir,size+'.png'),PNG.sync.write(src));
    page.supplied[size]={screenshot:artifactUrl(size+'.png'),layoutWidth:width};
  }
  return {runDir,artifactDir:runDir,artifactUrl,config:{mode},nodes:{baseline:{result:{pages:[page]}}}};
}

test('independent critic sees actual responsive A/B renders and only the winning revision reaches approval',async t=>{
  const ctx=await fixture(t,'implementation'),reviews=[];
  const ask=async(_ctx,label,schema,prompt,data,images)=>{
    if(schema.properties.A){
      assert.ok(schema.properties.B);
      assert.match(prompt,/different reading paths/);
      const A=concept('A');
      A.html=A.html.replace('</main>','<footer style="position:fixed;bottom:0;left:0;right:0;height:48px;background:#abc">Output</footer></main>').replace('<style>','<style>main{min-height:1600px}');
      return {...frame,A,B:concept('B')};
    }
    if(schema.properties.selected){
      assert.deepEqual(schema.properties.selected.enum,['A','B']);
      const frames={};
      for(const {view,url} of data.frames){
        const file=path.join(ctx.artifactDir,url.slice(ctx.artifactUrl('').length));
        assert.ok(images.includes(file));
        const image=PNG.sync.read(await readFile(file));
        assert.equal(image.width,view.endsWith('Mobile')?390:1440);
        if(['AMobile','ADesktop'].includes(view)){
          assert.equal(image.height,view==='AMobile'?844:900);
          assert.deepEqual([...image.data.subarray(-4,-1)],[170,187,204]);
        }
        frames[view]={url,color:[...image.data.subarray(0,3)]};
      }
      assert.deepEqual(Object.keys(frames),['currentDesktop','currentMobile','ADesktop','AMobile','AFullDesktop','AFullMobile','BDesktop','BMobile']);
      assert.deepEqual(frames.ADesktop.color,[34,51,68]);
      assert.deepEqual(frames.AMobile.color,[34,51,68]);
      assert.deepEqual(frames.BDesktop.color,reviews.length?[20,158,120]:[221,221,221]);
      assert.deepEqual(frames.BMobile.color,frames.BDesktop.color);
      reviews.push(frames);
      return {content:{A:intact,B:intact},selected:'B',verdict:reviews.length===1?'refine':'ready',assessment:'The specimens lead at both widths and the controls remain grouped below.',refinement:'Distinguish the beginning of the specimen.'};
    }
    if(label.startsWith('Refining composition')){
      assert.equal(data.selected,'B');
      assert.equal(data.previousConcept.title,concept('B').title);
      assert.equal(data.otherDirection,concept('A').title);
      return concept('B',true);
    }
    assert.match(label,/Preparing approval outcome/);
    assert.equal(data.concept.suggestion,concept('B').fix);
    assert.doesNotMatch(JSON.stringify(data),/A draft suggestion/);
    return {fix:item.fix,criterion:item.criterion,journeys:[journey]};
  };
  const proposal=await proposeRecommendation(ctx,item,{},ask,lookup);
  const {selected,reason,directions}=proposal.design.exploration;
  assert.equal(reviews.length,2);
  assert.equal(selected,'B');
  assert.match(reason,/both widths/);
  assert.equal(directions.length,2);
  assert.deepEqual(proposal.visual,{desktop:reviews[1].BDesktop.url,mobile:reviews[1].BMobile.url});
  assert.notEqual(reviews[0].BDesktop.url,proposal.visual.desktop);
  assert.notEqual(reviews[0].BMobile.url,proposal.visual.mobile);
  const original=PNG.sync.read(await readFile(path.join(ctx.artifactDir,reviews[0].BDesktop.url.slice(ctx.artifactUrl('').length))));
  assert.deepEqual([...original.data.subarray(0,3)],[221,221,221]);
  const plan=await assembleApprovedDesign(ctx,[{...item,...proposal,status:'approved'}]);
  assert.equal(plan.layouts[0].desktop,proposal.visual.desktop);
  assert.equal(plan.layouts[0].mobile,proposal.visual.mobile);
  assert.equal(plan.layouts[0].summary,item.fix);
  assert.deepEqual(plan.layouts[0].criteria,[item.criterion]);
  assert.equal(plan.journeys.length,1);
  const sharedPlan=await assembleApprovedDesign(ctx,[{...item,...proposal,status:'approved',affectedPaths:['/','/tools']}]);
  assert.deepEqual(sharedPlan.layouts[0].affectedPaths,['/','/tools']);
  assert.deepEqual(sharedPlan.journeys.map(check=>check.path),['/','/tools']);
  assert.notEqual(sharedPlan.version,plan.version);
  assert.ok(!JSON.stringify(plan).includes(directions[0].desktop));
  assert.equal(plan.layouts[0].exploration,undefined);
  const requested=directions[0];
  const revision=await proposeRecommendation(ctx,{...item,...proposal},{redesign:true,feedback:'Develop '+requested.title},async(_ctx,label,schema,_prompt,data,images)=>{
    if(schema.properties.A){
      assert.equal(data.previousExploration.selected,'B');
      assert.deepEqual(data.previousExploration.directions,directions);
      assert.equal(images.length,6);
      for(const d of directions)for(const url of [d.desktop,d.mobile])assert.ok(images.includes(path.join(ctx.artifactDir,url.slice(ctx.artifactUrl('').length))));
      return {...frame,A:{...concept('A'),fix:item.fix},B:{...concept('B'),fix:item.fix}};
    }
    if(schema.properties.selected){
      assert.deepEqual(data.requestedPrior,[{id:'A',title:requested.title}]);
      assert.ok(data.frames.some(f=>f.view==='previousAMobile' && f.url===requested.mobile));
      return {content:{A:intact,B:{issues:['An illustration is missing.'],removals:[]}},selected:'A',verdict:'ready',assessment:'Controls and specimen share the requested workspace.',refinement:''};
    }
    assert.match(label,/Preparing approval outcome/);
    return {fix:item.fix,criterion:item.criterion,journeys:[journey]};
  },lookup);
  assert.equal(revision.design.exploration.selected,'A');
  assert.deepEqual(revision.design.exploration.directions.map(d=>d.id),['A']);
  assert.notEqual(revision.visual.desktop,requested.desktop);
  assert.equal(revision.fix,proposal.fix);
});

test('a visual decision can keep the original after reviewing aligned minimal and redesign frames on both devices',async t=>{
  const ctx=await fixture(t,'analysis');
  ctx.config.pipelineVersion=1;
  const page=ctx.nodes.baseline.result.pages[0];
  for(const [size,width,height] of [['desktop',1440,900],['mobile',390,844]]) {
    const capture=new PNG({width,height}); capture.data.fill(255);
    await writeFile(path.join(ctx.runDir,size+'.png'),PNG.sync.write(capture));
    Object.assign(page.supplied[size],{visualAnchors:[{label:'Scale workspace',top:0,sectionTop:0}],
      comparisonState:{width,height,pixelRatio:1,scrollY:0,overlays:[]}});
  }
  const designBrief={decision:'Choose a usable scale',preserve:'The specimen',improve:'Clarify units',guardrail:'Keep base controls visible'};
  let critiques=0;
  const result=await proposeRecommendation(ctx,{...item,renderValue:'visual-decision',designBrief},{},async (_ctx,label,schema,prompt,data)=>{
    if(schema.properties.A) {
      assert.deepEqual(data.finding.designBrief,designBrief);
      return {...frame,currentAnchor:{desktop:0,mobile:0},A:concept('A'),B:concept('B')};
    }
    if(label.startsWith('Refining composition'))return concept('A',true);
    assert.ok(schema.properties.selected.enum.includes('original'));
    assert.match(label,/Comparing rendered/);
    assert.equal(data.frames.filter(f=>f.view.startsWith('matched')).length,6);
    assert.equal(data.comparisonEvidence.mobile.width,390);
    if(++critiques===1)return {selected:'A',verdict:'refine',assessment:'The control is hard to locate.',desktop:'Grouped.',mobile:'Too far below the result.',refinement:'Keep the controls visible.',content:{A:intact,B:intact}};
    assert.deepEqual(schema.properties.verdict.enum,['ready']);
    return {selected:'original',verdict:'ready',assessment:'The original preserves the strongest hierarchy.',desktop:'The base stays beside the result.',mobile:'Neither change improves selection.',content:{A:intact,B:intact}};
  },lookup);
  assert.equal(result.originalPreferred.comparison.selected,'original');
  assert.equal(critiques,2);
  assert.ok(result.originalPreferred.comparison.matched.mobile.minimal.endsWith('.png'));
  assert.equal(result.visual,undefined);
});

test('explicit exploration can select one surviving composition and rejects a pair with no renderable direction',async t=>{
  const ctx=await fixture(t,'analysis');
  delete ctx.nodes.baseline.result.pages[0].supplied.mobile;
  const layout={...item,kind:'layout',status:'kept'};
  const ask=async(_ctx,_label,schema,_prompt,data)=>{
    if(schema.properties.A)return {...frame,A:{},B:concept('B')};
    assert.deepEqual(schema.properties.selected.enum,['B']);
    assert.deepEqual(data.frames.map(f=>f.view),['currentDesktop','BDesktop','BMobile']);
    return {content:{B:intact},selected:'B',verdict:'ready',assessment:'The specimen now leads the controls.',refinement:''};
  };
  const proposal=await proposeRecommendation(ctx,layout,{},ask,lookup);
  assert.equal(proposal.design.title,concept('B').title);
  assert.deepEqual(proposal.design.exploration.directions.map(d=>d.id),['B']);
  assert.equal(proposal.fix,item.fix);
  assert.equal(proposal.criterion,item.criterion);
  assert.deepEqual(proposal.design.journeys,[]);
  await assert.rejects(()=>proposeRecommendation(ctx,layout,{},async()=>({...frame,A:{},B:{}}),lookup),/No composition could be rendered/);
});

test('pipeline renders one targeted fix, times both viewport renders and critic, then releases a repeatedly rejected item',async t=>{
  const ctx=await fixture(t,'analysis'),timings=[];
  ctx.config.pipelineVersion=1;
  ctx.recordTiming=entry=>timings.push(entry);
  const target={...item,conceptStrategy:'single'};
  let reviews=0;
  const model=async(_ctx,label,schema)=>{
    if(label.startsWith('Reviewing rendered')) {
      reviews++;
      return {verdict:'refine',refinement:'The mobile control remains clipped.',assessment:'Clipping persists.',content:intact};
    }
    assert.equal(schema.properties.A,undefined);
    return {...frame,...concept('A')};
  };
  await assert.rejects(()=>proposeRecommendation(ctx,target,{},model,lookup),{code:'CONCEPT_NEEDS_PASS'});
  assert.equal(reviews,2);
  assert.deepEqual(timings.map(t=>t.phase),['reference_lookup','design_model','render','critique_model','refinement','render','critique_model']);
  assert.ok(timings.every(t=>t.itemId===item.id && t.elapsedMs>=0));

  const broken=Object.assign(new Error('Provider capacity is exhausted'),{code:'MODEL_RATE_LIMIT'});
  await assert.rejects(()=>proposeRecommendation(ctx,target,{},async()=>{throw broken;},lookup),error=>error===broken);
  assert.equal(timings.at(-1).rateLimited,true);
});
