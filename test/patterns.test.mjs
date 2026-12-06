import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,mkdir,writeFile,readFile,rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { PNG } from 'pngjs';
import { runAudit,proposeRecommendation } from '../lib/bots.mjs';
import { gallerySpecimens } from '../lib/patterns.mjs';

test('pattern review inventories every specimen, isolates its pixels, and renders at the real component widths',async t=>{
  const runDir=await mkdtemp(path.join(os.tmpdir(),'proofroom-patterns-')),artifactDir=path.join(runDir,'artifacts');
  t.after(()=>rm(runDir,{recursive:true,force:true,maxRetries:3}));
  await mkdir(artifactDir);
  const artifactUrl=file=>'/api/artifacts/test/'+file;
  const titles=['Badges','Fat left borders','Frosted cards','Alerts','Testimonial'];
  const views={};
  for(const [size,width] of [['desktop',656],['mobile',350]]) {
    const specimens=[];
    for(const [index,title] of titles.entries()){
      const file=size+'-'+index+'.png';
      await writeFile(path.join(artifactDir,file),PNG.sync.write(new PNG({width,height:82})));
      specimens.push({title,width,height:82,screenshot:artifactUrl(file)});
    }
    views[size]={title:'Slopstrap',screenshot:artifactUrl('hero.png'),fullPage:artifactUrl('site.png'),specimens};
  }
  const page={path:'/',role:'Public',template:'/',supplied:views};
  const ctx={config:{mode:'analysis'},nodes:{baseline:{result:{pages:[page]}}},runDir,artifactDir,artifactUrl};
  let batches=0;
  const audit=await runAudit(ctx,async(_ctx,_label,_schema,prompt,{frames},images)=>{
    batches++;assert.match(prompt,/only these cropped live examples/);
    assert.ok(images.every(file=>!/hero|site\.png/.test(file)));
    return {patterns:frames.filter(f=>f.size==='desktop').map(({index,title})=>({index,signal:'Visible '+title,risk:'Repeated color competes with content.',alternative:'Use one comparison surface.',keepWhen:'Colors encode real groups.',criterion:'Each variant is identifiable.',referencePattern:'Color swatch comparison',family:['Fat left borders','Alerts'].includes(title)?'accent rails':title==='Frosted cards'?'card containers':'other'}))};
  });
  assert.equal(batches,2);
  assert.equal(audit.layouts[0].patterns.length,5);
  assert.deepEqual(audit.findings.map(f=>f.patternTitle),['Fat left borders','Frosted cards']);
  assert.deepEqual(gallerySpecimens({...views,desktop:{...views.desktop,title:'Brand'},mobile:{...views.mobile,title:'Brand'}}),[]);
  ctx.nodes.audit={result:audit};
  const item={...audit.findings[0],id:'one'};
  const proposal=await proposeRecommendation(ctx,item,{},async(_ctx,label,_schema,prompt,data,images)=>{
    if(label.startsWith('Preparing approval')){
      assert.match(prompt,/applies to the picture/);
      assert.equal(images,undefined);
      return {fix:'Compare seven treatments.',criterion:'All variants are distinguishable.'};
    }
    assert.ok(images.every(file=>!/hero|site\.png/.test(file)));
    if(label.startsWith('Reviewing'))return {content:{issues:[],removals:[]},verdict:'ready',assessment:'The component is readable.',refinement:''};
    assert.match(prompt,/Design only the component/);
    assert.equal(data.evidence.desktop.layoutWidth,656);
    assert.deepEqual(images.map(f=>path.basename(f)),['desktop-1.png','mobile-1.png']);
    return {html:'<style>*{margin:0}</style><main data-proofroom-concept>Variant comparison</main>',fix:'Compare the variants.',criterion:'Variants are distinguishable.',rationale:'Group related samples.',media:[],currentAnchor:{desktop:-1,mobile:-1},currentView:{desktop:'first viewport',mobile:'first viewport'}};
  },async()=>({status:'not needed',items:[]}));
  assert.equal(proposal.design.beforeDesktop,item.screenshot);
  for(const [size,width] of [['desktop',656],['mobile',350]]){
    const candidate=await readFile(path.join(artifactDir,proposal.visual[size].slice(artifactUrl('').length)));
    assert.equal(PNG.sync.read(candidate).width,width);
  }
});
