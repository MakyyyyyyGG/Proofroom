import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { PNG } from 'pngjs';
import { assembleApprovedDesign, proposeRecommendation, scopedRepairFeedback, runAudit, runDesign, runImplementation, runReviewer } from '../lib/bots.mjs';
import { command, digest } from '../lib/project.mjs';

test('rendered-page evidence produces desktop and mobile concepts in both modes and on redesign',async t=>{
  const runDir=await mkdtemp(path.join(os.tmpdir(),'proofroom-concepts-'));
  t.after(()=>rm(runDir,{recursive:true,force:true,maxRetries:3}));
  const artifactDir=path.join(runDir,'artifacts'),artifactUrl=name=>'/artifacts/'+name;
  await mkdir(artifactDir);
  const raw='RAW_CAPTURE_SOURCE_CANARY';
  const device=name=>({screenshot:artifactUrl(name+'.png'),fullPage:artifactUrl(name+'-page.png'),layoutWidth:name==='desktop'?1440:390,overflow:0,headings:[raw],controls:[{label:raw}],text:raw,html:raw});
  const page={path:'/',role:'Public',template:'/',supplied:{desktop:device('desktop'),mobile:device('mobile')}};
  const ctx={config:{mode:'analysis'},runDir,artifactDir,artifactUrl,nodes:{baseline:{result:{pages:[page]}}},get sourceDir(){throw Error('Proposal read the repository');}};
  const item={id:'one',version:'v1',path:'/',role:'Public',element:'Opening hours',fix:'Show the opening hours beside the contact action.',criterion:'Visitors can see opening hours at the contact action.'};
  const journey={name:'Find hours',path:'/',role:'Public',steps:[{action:'expect',selector:'text="Opening hours"',value:''}],mocks:[]};
  const markup=(red=51)=>'<style>body{background:rgb('+red+',34,17)}@media(max-width:600px){body{background:rgb(17,34,51)}}</style><main data-proofroom-concept style="height:192px"><h2>Opening hours</h2></main><footer style="height:1800px">Extra context</footer>';
  const rationale='Group opening hours with the contact action and stack both on small screens.';
  const proposed={html:markup(),fix:item.fix,criterion:item.criterion,rationale,media:[],currentView:{desktop:'first viewport',mobile:'full page'},currentAnchor:{desktop:-1,mobile:-1}};
  const references={status:'referenced',items:[{app:'Layout fixture',url:'https://example.invalid/layout',observation:'Contact details sit beside the main action.'}]};
  const lookup=async()=>references;
  const audit=await runAudit(ctx,async(_ctx,_label,_schema,prompt,data,images)=>{
    assert.doesNotMatch(JSON.stringify(data),new RegExp(raw));
    assert.match(prompt,/Keep every text string verbatim/);
    assert.match(prompt,/Code examples, preformatted source/);
    assert.match(prompt,/intentional satire/);
    assert.deepEqual(images.map(f=>path.basename(f)),['desktop.png','mobile.png','desktop-page.png','mobile-page.png']);
    return {summary:'Hours are hard to find.',preserve:[],findings:[item]};
  });
  ctx.nodes.audit={result:audit};
  const file=url=>path.join(artifactDir,url.slice(artifactUrl('').length));
  async function assertPng(url,width,firstPixel) {
    const image=PNG.sync.read(await readFile(file(url)));
    assert.equal(image.width,width);
    assert.deepEqual([...image.data.subarray(0,3)],firstPixel);
    return image;
  }
  const inspect=(generate,critique=()=>({verdict:'ready',assessment:'Hours and Contact share a clear group at both widths.',refinement:''}))=>async(ctx,label,schema,prompt,data,images)=>{
    if(label.startsWith('Preparing approval outcome')){
      assert.equal(!!schema.properties.journeys,ctx.config.mode==='implementation');
      assert.equal(images,undefined);
      assert.equal(schema.properties.html,undefined);
      assert.match(prompt,/different arrangement/);
      assert.match(prompt,/reviewed removals list is exhaustive/);
      assert.ok(!JSON.stringify(data).includes('data-proofroom-concept'));
      return {fix:data.operatorFeedback?data.concept.suggestion:'Make opening hours easy to find when contacting the team.',criterion:data.operatorFeedback?data.concept.exampleCheck:'Visitors can find the actual service hours on desktop and mobile.',journeys:[journey]};
    }
    if(!schema.properties.assessment)return generate(ctx,label,schema,prompt,data,images);
    assert.match(prompt,/Taste Skill and Impeccable/);
    assert.deepEqual(data.references,references);
    for(const [view,width] of [['proposedDesktop',1440],['proposedMobile',390]]) {
      const frame=data.frames.find(f=>f.view===view);
      assert.ok(images.includes(file(frame.url)));
      assert.equal(PNG.sync.read(await readFile(file(frame.url))).width,width);
    }
    assert.ok(data.frames.some(f=>f.view.startsWith('current')));
    return {content:{issues:[],removals:[]},...await critique(data)};
  };
  const askInitial=async(_ctx,_label,schema,prompt,data,images)=>{
    assert.doesNotMatch(JSON.stringify(data),new RegExp(raw));
    assert.match(prompt,/visual inspiration/);
    assert.match(prompt,/Keep every text string verbatim/);
    assert.ok(schema.properties.fix);
    assert.match(prompt,/complete affected section/i);
    assert.deepEqual(data.references,references);
    assert.equal(schema.properties.journeys,undefined);
    assert.equal(images.length,4);
    return {...proposed,journeys:[journey]};
  };
  for(const mode of ['analysis','implementation']){
    ctx.config.mode=mode;
    const first=await proposeRecommendation(ctx,item,{},inspect(askInitial),lookup);
    assert.equal(first.fix,'Make opening hours easy to find when contacting the team.');
    assert.equal(first.criterion,'Visitors can find the actual service hours on desktop and mobile.');
    assert.doesNotMatch(first.criterion,/beside|row|stack/i);
    assert.equal(first.design.beforeDesktop,page.supplied.desktop.screenshot);
    assert.equal(first.design.beforeMobile,page.supplied.mobile.fullPage);
    assert.equal(first.design.journeys.length,mode==='implementation'?1:0);
    assert.equal(first.design.rationale,rationale);
    assert.deepEqual(first.design.references,references);
    assert.equal(first.design.critique.rounds,1);
    assert.ok((await assertPng(first.visual.desktop,1440,[51,34,17])).height<250);
    await assertPng(first.visual.mobile,390,[17,34,51]);
    const revision=await proposeRecommendation(ctx,{...item,...first},{redesign:true,feedback:'Place it directly in the contact row.'},inspect(async(_ctx,_label,schema,_prompt,data,images)=>{
      assert.ok(schema.properties.fix && schema.properties.criterion);
      assert.equal(images.length,6);
      assert.match(data.feedback,/contact row/);
      return {...proposed,html:markup(102),fix:'Place hours in the contact row.',criterion:'The contact row shows opening hours.',journeys:[journey]};
    }),async(_ctx,match)=>{assert.match(match.referencePattern,/contact row/);return references;});
    assert.notEqual(revision.visual.desktop,first.visual.desktop);
    assert.notEqual(revision.fix,first.fix);
    await assertPng(revision.visual.desktop,1440,[102,34,17]);
  }
  const legacy=await runDesign(ctx,inspect(async(_ctx,_label,schema,_prompt,data)=>{
    assert.doesNotMatch(JSON.stringify(data),new RegExp(raw));
    return schema.properties.principles?{summary:'Keep hours near contact.',principles:[],referencePattern:''}:
      {summary:'Group hours and contact.',changes:[item.fix],criteria:[item.criterion],html:markup(),journeys:[journey]};
  }),lookup);
  await assertPng(legacy.layouts[0].mobile,390,[17,34,51]);
  for(const [size,width,top,height] of [['desktop',1440,1350,900],['mobile',390,1020,844]]){
    const capture=page.supplied[size];
    capture.visualAnchors=[{label:'const hidden = '+raw,top:260},{label:'Opening hours',top}];
    const source=new PNG({width,height:2500});
    source.data.fill(255);
    if(size==='desktop')for(let y=0;y<24;y++)for(let x=720;x<750;x++)
      source.data.set([40,110,90,255],4*(y*width+x));
    const firstRow=top-Math.round(height*0.15);
    source.data.fill(119,4*width*firstRow,4*width*(firstRow+1));
    await writeFile(file(capture.fullPage),PNG.sync.write(source));
  }
  page.supplied.desktop.visualAnchors[1].label='Hours for weekend service calls';
  const contextual=await proposeRecommendation(ctx,{...item,evidence:'“Hours for weekend service calls” is hard to find.'},{},inspect(async(_ctx,_label,_schema,_prompt,data)=>{
    assert.doesNotMatch(JSON.stringify(data),new RegExp(raw));
    assert.deepEqual(data.evidence.mobile.visualAnchors,[{label:'Opening hours',top:1020}]);
    assert.equal(_schema.properties.media.maxItems,undefined);
    const media=Array.from({length:11},()=>({capture:'desktopPage',left:5,top:5,right:10,bottom:10}));
    media[10]={capture:'desktopPage',left:500,top:0,right:510,bottom:5};
    const images=media.map((_,i)=>'<img style="position:absolute;top:8px;left:'+(8+i*15)+'px;width:12px;height:32px" src="proofroom-media:'+i+'">').join('');
    return {...proposed,currentAnchor:{desktop:-1,mobile:0},journeys:[journey],media,html:markup().replace('<h2>',images+'<h2>')};
  }),lookup);
  assert.equal((await assertPng(contextual.design.beforeDesktop,1440,[119,119,119])).height,900);
  assert.equal((await assertPng(contextual.design.beforeMobile,390,[119,119,119])).height,844);
  const withMedia=PNG.sync.read(await readFile(file(contextual.visual.desktop)));
  for(let i=0;i<11;i++) {
    const offset=(20*withMedia.width+12+i*15)*4;
    assert.deepEqual([...withMedia.data.subarray(offset,offset+3)],i===10?[40,110,90]:[255,255,255]);
  }
  delete page.supplied.desktop;
  const partial=await proposeRecommendation(ctx,{...item,status:'kept',screenshot:page.supplied.mobile.screenshot},{},inspect(async(_ctx,_label,schema)=>{
    assert.equal(schema.properties.fix,undefined);
    return {...proposed,fix:'Unrequested change',html:markup().replace('data-proofroom-concept',''),currentAnchor:{desktop:0,mobile:99},journeys:[journey]};
  }),lookup);
  assert.equal(partial.fix,item.fix);
  assert.equal(partial.design.beforeDesktop,undefined);
  assert.equal(partial.design.beforeMobile,page.supplied.mobile.fullPage);
  assert.equal((await assertPng(partial.visual.desktop,1440,[51,34,17])).height,900);
  let reviews=0;
  const corrected=await proposeRecommendation(ctx,item,{},inspect(async(_ctx,_label,_schema,_prompt,data)=>{
    const changed=!!data.renderCritique;
    if(changed)assert.match(data.renderCritique.refinement,/contrast/);
    return {...proposed,html:markup(changed?125:51),journeys:[journey]};
  },async data=>{
    reviews++;
    const expected=reviews===1?51:125;
    await assertPng(data.frames.find(f=>f.view==='proposedDesktop').url,1440,[expected,34,17]);
    return {verdict:reviews===1?'refine':'ready',assessment:'Measured against the original view.',refinement:'Increase the section contrast.'};
  }),lookup);
  assert.equal(corrected.design.critique.rounds,2);
  assert.equal(reviews,2);
  let rejected=0;
  await assert.rejects(()=>proposeRecommendation(ctx,item,{},inspect(async()=>({...proposed,journeys:[journey]}),()=>{
    rejected++;
    return {verdict:'refine',assessment:'The section is empty.',refinement:'Show the actual service hours.'};
  }),lookup),/Show the actual service hours/);
  assert.equal(rejected,2);
  await assert.rejects(()=>proposeRecommendation(ctx,item,{},inspect(async()=>({...proposed,journeys:[journey]}),()=>({
    verdict:'ready',assessment:'Strong layout.',content:{issues:['The original image and caption are missing.'],removals:[]}
  })),lookup),/original image and caption are missing/);
  const removal={kind:'link',label:'Second Contact link in the same row',reason:'It overlaps the first Contact link to the same destination.'};
  const qualified=await proposeRecommendation(ctx,item,{},inspect(async()=>({...proposed,journeys:[journey]}),()=>({
    verdict:'ready',assessment:'The original caption and linked photo remain.',content:{issues:[],removals:[removal]}
  })),lookup);
  assert.deepEqual(qualified.design.removals,[removal]);
  const approved={...item,...qualified,status:'approved'};
  assert.deepEqual((await assembleApprovedDesign(ctx,[approved])).layouts[0].removals,[removal]);
  await assert.rejects(assembleApprovedDesign(ctx,[{...approved,design:{...approved.design,removals:[]}}]),/changed after/);
});

test('implementation sees native sources and optional inspiration while QA judges actual renders',async t=>{
  const runDir=await mkdtemp(path.join(os.tmpdir(),'proofroom-concept-handoff-')),sourceDir=path.join(runDir,'src');
  t.after(()=>rm(runDir,{recursive:true,force:true,maxRetries:3}));
  await mkdir(sourceDir);
  await writeFile(path.join(sourceDir,'index.html'),'<button>Contact</button>');
  await command('git',['init','-q'],{cwd:sourceDir});
  const artifactUrl=name=>'/artifacts/'+name;
  const rationale='The contact row groups the weekday and weekend schedule at a glance.';
  const layout={itemId:'one',path:'/',role:'Public',element:'Opening hours',beforeDesktop:artifactUrl('original.png'),summary:'Keep hours near Contact.',criteria:['Contact shows opening hours.'],rationale,desktop:artifactUrl('concept-desktop.png'),mobile:artifactUrl('concept-mobile.png'),markupId:'1',markupVersion:randomUUID()};
  const design={scope:'items',version:'approved',layouts:[layout],journeys:[]};
  const ctx={runDir,sourceDir,config:{},artifactDir:runDir,artifactUrl,frontendScope:{application:'',shared:[]},nodes:{design:{result:design}}};
  let handoff=false;
  await runImplementation(ctx,async(_ctx,_label,_schema,prompt,data,images)=>{
    handoff=true;
    assert.match(prompt,/native components/);
    assert.deepEqual(data.approvedChanges[0].removals,[]);
    assert.match(prompt,/empty list permits none/);
    assert.deepEqual(data.source,[{path:'index.html',text:'<button>Contact</button>'}]);
    assert.equal(data.approvedChanges[0].element,layout.element);
    assert.equal(data.approvedChanges[0].inspiration.desktop,layout.desktop);
    assert.equal(data.approvedChanges[0].inspiration.rationale,rationale);
    assert.doesNotMatch(JSON.stringify(data),/markupVersion|markupId|approvedMarkup/);
    assert.deepEqual(images.map(f=>path.basename(f)),['concept-desktop.png','concept-mobile.png']);
    return {summary:'Already present in this fixture.',edits:[],checks:[]};
  });
  assert.ok(handoff);
  t.mock.method(globalThis,'fetch',async()=>({ok:true,text:async()=>'Accessibility'}));
  const measurement={pages:[{path:'/',role:'Public',desktop:{screenshot:artifactUrl('actual.png'),text:'RAW_QA_CAPTURE'},mobile:{screenshot:artifactUrl('mobile.png')}}],issues:[]};
  const qa=await runReviewer({...ctx,measurement},async(_ctx,_label,_schema,prompt,data,images)=>{
    assert.match(prompt,/visual difference alone cannot require repair/i);
    assert.doesNotMatch(JSON.stringify(data),/concept-desktop|RAW_QA_CAPTURE/);
    assert.ok(!JSON.stringify(data).includes(rationale));
    assert.deepEqual(images.map(f=>path.basename(f)),['actual.png','mobile.png','original.png']);
    assert.match(prompt,/Compare with the attached original/);
    return {verdict:'pass',summary:'Opening hours appear near Contact.',checks:['Hours visible.'],findings:[],unverified:[],matchedIssues:[]};
  });
  assert.equal(qa.pass,true);
});

test('same-page approved elements retain independent visuals and exclude other decisions from repair',async t=>{
  const runDir=await mkdtemp(path.join(os.tmpdir(),'proofroom-item-scope-'));
  t.after(()=>rm(runDir,{recursive:true,force:true}));
  const ctx={runDir},items=[];
  for(const [key,element,change] of [['a','Hours link','Clarify the link label'],['b','Hero badge','Remove the empty announcement']]){
    const markupVersion=randomUUID(),html='<main>'+element+'</main>',dir=path.join(runDir,'approved-layouts',markupVersion);
    const design={itemId:key,element,path:'/',role:'Public',template:'/',markupId:'1',markupVersion,markupHash:digest(html),rationale:'Clarify '+element,journeys:[{itemId:key,name:key+' · Check'}]};
    const proposal={fix:change,criterion:'Check '+element,visual:{desktop:key+'.png',mobile:key+'-mobile.png'},design};
    await mkdir(dir,{recursive:true});
    await writeFile(path.join(dir,'scope.json'),JSON.stringify(proposal));
    await writeFile(path.join(dir,'1.html'),html);
    items.push({id:key,element,version:'v1',path:'/',role:'Public',status:'approved',...proposal});
  }
  const plan=await assembleApprovedDesign(ctx,items);
  assert.equal(plan.scope,'items');
  assert.equal(plan.layouts.length,2);
  assert.deepEqual(plan.layouts.map(x=>x.itemId),['a','b']);
  assert.equal(plan.layouts[0].rationale,items[0].design.rationale);
  assert.notEqual(plan.layouts[0].markupVersion,plan.layouts[1].markupVersion);
  assert.equal((await assembleApprovedDesign(ctx,[items[0]])).layouts.length,1);
  await assert.rejects(()=>assembleApprovedDesign(ctx,[{...items[0],status:'kept'}]),/ineligible/);
  await assert.rejects(()=>assembleApprovedDesign(ctx,[{...items[0],fix:'Substitute another fix'}]),/changed/);
  const notes=scopedRepairFeedback(plan,JSON.stringify({reviewer:[{itemId:'a',fix:'Restore approved label',privateNote:'ignore'},{itemId:'kept',fix:'Rewrite page'}],failedChecks:[{fix:'Unrelated change'}]}));
  assert.deepEqual(notes.map(x=>x.itemId),['a']);
  assert.equal(JSON.stringify(notes).includes('Unrelated'),false);
  assert.equal(JSON.stringify(notes).includes('privateNote'),false);
  await assert.rejects(()=>runImplementation({nodes:{design:{result:plan}},repairs:1,feedback:'A general cleanup'}),/No failed approved item/);
});
