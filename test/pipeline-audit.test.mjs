import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { captureBaseline, discover } from '../lib/browser.mjs';
import { runAudit } from '../lib/bots.mjs';

const artifactUrl=file=>'/api/artifacts/test/'+file;
const config={mode:'analysis',pipelineVersion:1};
const mockReport={summary:'Review complete.',findings:[{element:'Header',viewport:'both'}],preserve:[]};

test('ordinary web UI findings stream once with their device evidence and empty reviews stay empty',async()=>{
  const view=device=>({status:'checked',screenshot:artifactUrl(device+'.png')});
  const pages=['/','/status'].map(path=>({path,role:'Public',template:path,supplied:{mobile:view('mobile'),desktop:view('desktop')}}));
  const groups=[],calls=[];
  const ctx={config,artifactDir:os.tmpdir(),artifactUrl,nodes:{baseline:{result:{pages}}},auditPipeline:{onGroup:group=>groups.push(group)}};
  const report=await runAudit(ctx,async (_ctx,_label,schema,_prompt,data)=>{
    calls.push(data.path);
    assert.ok(schema.required.includes('webUiPatterns'));
    assert.deepEqual(schema.properties.findings.items.properties.kind.enum,['layout-craft','usability']);
    for(const group of ['findings','webUiPatterns']) {
      const entry=schema.properties[group].items;
      assert.ok(['renderValue','remedyFamily','designBrief'].every(field=>entry.required.includes(field)));
    }
    return {...mockReport,findings:[],webUiPatterns:data.path==='/'?[{element:'Services',patternName:'Repeated badge frames',viewport:'mobile'}]:[]};
  });
  assert.equal(calls.length,2);
  assert.equal(groups.flatMap(group=>group.findings).length,1);
  assert.equal(report.layouts.every(layout=>layout.webUiReviewed),true);
  assert.deepEqual(report.findings.map(item=>[item.kind,item.patternName,item.screenshot,item.viewport]),[
    ['design-pattern','Repeated badge frames',artifactUrl('mobile.png'),'mobile']]);
});

test('navigation order, three concurrent page audits, streamed groups and replayed checkpoints',async()=>{
  function page(path,order,desktop,mobile,role='Public') {
    const view=(device,key)=>({status:'checked',screenshot:artifactUrl(path.slice(1)+device+'.png'),auditFingerprint:key});
    return {path,role,template:'/shared-template',navigationOrder:order,supplied:{desktop:view('desktop',desktop),mobile:view('mobile',mobile)}};
  }
  const pages=[
    page('/long-tail',undefined,'e','f'),page('/about/',undefined,'c','d'),page('/about',1,'c','d'),
    page('/',0,'a','b'),page('/contact',2,'g','h'),page('/mobile-variant',4,'c','mobile-difference'),
    page('/members',6,'c','d','Member'),page('/old-capture',7,undefined,undefined)
  ];
  const ctx={config,artifactUrl,artifactDir:os.tmpdir(),nodes:{baseline:{result:{pages}}}};
  let active=0,max=0,release,firstWave;
  const received=[],calls=[];
  const gate=new Promise(resolve=>{release=resolve;});
  const started=new Promise(resolve=>{firstWave=resolve;});
  const result=await runAudit({...ctx,auditPipeline:{onGroup(result){
    received.push(result);if(received.length===1)release();
  }}},async(_ctx,_label,_schema,_prompt,data)=>{
    active++;max=Math.max(max,active);calls.push(data.path);
    if(calls.length===3)firstWave();
    if(data.path==='/')await started;
    else await gate;
    active--;
    return mockReport;
  });
  assert.deepEqual(calls.slice(0,3),['/','/about','/contact']);
  assert.equal(max,3);
  assert.equal(received[0].layouts[0].path,'/');
  assert.equal(received.length,7);
  assert.equal(calls.includes('/about/'),false);
  assert.deepEqual(result.findings.find(f=>f.path==='/about').affectedPaths,['/about','/about/']);
  assert.deepEqual(result.layouts.map(layout=>layout.path),['/','/about','/contact','/mobile-variant','/members','/old-capture','/long-tail']);
  const cached=result.layouts.slice(0,5), resumed=[];
  const replay=await runAudit({...ctx,auditPipeline:{completedLayouts:cached,onGroup:part=>resumed.push(part.layouts[0].path)}},async()=>mockReport);
  assert.deepEqual(resumed.sort(),['/long-tail','/old-capture']);
  assert.deepEqual(replay,result);
});

test('primary menu destinations precede sitemap order and collapsed submenu children', {timeout:60000},async t=>{
  const routes=['/','/elsewhere','/about','/services','/services/a','/services/b','/contact'];
  const nav='<header><a href="/" aria-label="Home">Logo</a><nav aria-label="Main"><ul>'+
    '<li><a href="/about">About</a></li><li><button aria-expanded="false" aria-controls="services">Services</button>'+
    '<ul id="services" hidden></ul></li>'+
    '<li><a href="/contact">Contact</a></li></ul></nav></header>';
  const reveal=`<script>
    const control=document.querySelector('button'), menu=document.getElementById('services');
    control.onclick=()=>{menu.hidden=!menu.hidden;control.setAttribute('aria-expanded',String(!menu.hidden));
    menu.innerHTML=menu.hidden?'':'<li><a href="/services/a">Service A</a></li><li><a href="/services">Overview</a></li><li><a href="/services/b">Service B</a></li>';};
  </script>`;
  const server=http.createServer((req,res)=>{
    if(req.url==='/sitemap.xml'){res.setHeader('Content-Type','application/xml');res.end('<urlset>'+routes.map(route=>'<url><loc>http://'+req.headers.host+route+'</loc></url>').join('')+'</urlset>');return;}
    if(!routes.includes(req.url)){res.writeHead(404);res.end();return;}
    res.setHeader('Content-Type','text/html');res.end('<!doctype html><title>Test</title>'+nav+'<main><h1>Welcome</h1></main>'+reveal);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
  const previewUrl='http://127.0.0.1:'+server.address().port;
  const result=await discover({config:{...config,previewUrl}});
  const ranked=result.pages.slice().sort((a,b)=>(a.navigationOrder??Infinity)-(b.navigationOrder??Infinity));
  assert.deepEqual(ranked.map(p=>p.path),['/','/about','/services','/contact','/services/a','/services/b','/elsewhere']);
});

test('capture fingerprints compare complete page pixels and control destinations at both sizes', {timeout:60000},async t=>{
  const paths=['/page','/page/','/link-difference','/mobile-difference'];
  const dir=await mkdtemp(path.join(os.tmpdir(),'proofroom-evidence-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const server=http.createServer((req,res)=>{
    res.setHeader('Content-Type','text/html');
    const color=req.url==='/mobile-difference'?'blue':'red';
    const link=req.url==='/link-difference'?'/other':'/same';
    res.end(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Page</title>
      <style>.gap{height:1250px}.end{height:45px;background:red}@media (max-width:600px){.end{background:${color}}}</style>
      <main><h1>Page</h1><a href="${link}">Visit</a><div class="gap"></div><div class="end"></div></main>`);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
  const ctx={config:{...config,previewUrl:'http://127.0.0.1:'+server.address().port},artifactDir:dir,artifactUrl,nodes:{discover:{result:{
    pages:paths.map(route=>({path:route,template:route,role:'Public',status:'checked'}))
  }}}};
  const baseline=await captureBaseline(ctx);
  ctx.nodes.baseline={result:baseline};
  const result=await runAudit(ctx,async()=>mockReport);
  assert.deepEqual(result.layouts.map(l=>l.affectedPaths),[['/page','/page/'],['/link-difference'],['/mobile-difference']]);
  assert.equal(baseline.pages[0].supplied.desktop.semantics,undefined);
  assert.equal(baseline.pages[0].supplied.desktop.auditFingerprint,baseline.pages[3].supplied.desktop.auditFingerprint);
});
