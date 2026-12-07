import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { runAudit } from '../lib/bots.mjs';
import { findingsByViewport } from '../lib/finding-viewport.mjs';

test('device queues keep independent findings on the same element and count shared findings once',()=>{
  const items=['desktop','mobile','both',undefined,'mobile'].map((viewport,id)=>({element:'Navigation',viewport,id}));
  assert.deepEqual(findingsByViewport(items).map(group=>[group.key,group.items.map(item=>item.id)]),[
    ['mobile',[1,4]],['desktop',[0]],['both',[2]],['unspecified',[3]]
  ]);
  assert.deepEqual(findingsByViewport([]),[]);
});

test('a mobile spacing finding retains the affected capture and rendered geometry',async()=>{
  const artifactUrl=name=>'/api/artifacts/demo/'+name;
  const layoutEvidence={viewport:{width:390,height:844},regions:[
    {kind:'heading',label:'Schedule',x:10,y:90,width:200,height:48,debugHTML:'unrelated markup'},
    {kind:'text',label:'Workshop',x:10,y:340,width:300,height:38}
  ]};
  const page={path:'/schedule',role:'Public',template:'/schedule',supplied:{
    desktop:{screenshot:artifactUrl('desktop.png')},mobile:{screenshot:artifactUrl('phone.png'),layoutEvidence}
  }};
  const ctx={config:{mode:'analysis'},artifactUrl,artifactDir:path.resolve('fixtures'),nodes:{baseline:{result:{pages:[page]}}}};
  const result=await runAudit(ctx,async(_ctx,_label,schema,prompt,data)=>{
    assert.ok(schema.properties.findings.items.properties.kind.enum.includes('layout-craft'));
    assert.match(prompt,/layout-craft/);
    assert.equal(data.mobile.layoutEvidence.regions[1].y,340);
    assert.doesNotMatch(JSON.stringify(data),/unrelated markup/);
    return {summary:'Time and title separate on mobile.',visitorTask:'Find the workshop time.',taskEvidence:'Workshop schedule',preserve:['The desktop time column'],findings:[{element:'Time and workshop',kind:'layout-craft',viewport:'mobile'}]};
  });
  assert.equal(result.findings[0].screenshot,artifactUrl('phone.png'));
  assert.equal(result.findings[0].kind,'layout-craft');
  assert.deepEqual(result.preserve,['The desktop time column']);
});
