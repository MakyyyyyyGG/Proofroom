import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { PNG } from 'pngjs';
import { captureBaseline } from '../lib/browser.mjs';

test('saved desktop and mobile pixels show settled entrances, including a section that hides again offscreen', {timeout:60000}, async t => {
  const html = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Entrances</title>
    <style>
      *{box-sizing:border-box}body{margin:0;background:white}header{position:fixed;inset:0 0 auto;height:32px;background:black;z-index:2}
      main{padding-top:60px}section{height:200px;opacity:0;background:#19a463;transition:opacity .24s ease-out}
      section.entered{opacity:1}.space{height:980px}.loop{position:absolute;width:10px;height:10px;animation:pulse .5s infinite alternate}
      @keyframes pulse{to{opacity:.3}}aside[hidden]{background:red;height:80px}
    </style><header>Navigation</header><main><section id="hero"><h1 style="margin:0">Welcome</h1></section>
    <div class="space"></div><section id="once"><h2 style="margin:0">Our work</h2></section>
    <div class="space"></div><section id="repeat"><h2 style="margin:0">Contact us</h2></section>
    <div class="space"></div><aside hidden>Closed drawer</aside><span class="loop"></span></main>
    <script>
      setTimeout(()=>hero.classList.add('entered'),450);
      const observer=new IntersectionObserver(entries=>{for(const {target,isIntersecting} of entries){
        clearTimeout(target.timer);
        if(isIntersecting)target.timer=setTimeout(()=>target.classList.add('entered'),200);
        else if(target.id==='repeat')target.classList.remove('entered');
      }});
      observer.observe(once);observer.observe(repeat);
    </script>`;
  const folder=await mkdtemp(path.join(os.tmpdir(),'proofroom-animated-'));
  const server=http.createServer((req,res)=>{res.setHeader('content-type','text/html');res.end(html);});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));await rm(folder,{recursive:true,force:true});});
  const previewUrl='http://127.0.0.1:'+server.address().port;
  const ctx={config:{mode:'analysis',pipelineVersion:1,previewUrl},artifactDir:folder,artifactUrl:p=>p,
    nodes:{discover:{result:{pages:[{path:'/',role:'Public',status:'checked'}]}}}};
  const result=await captureBaseline(ctx);
  for(const device of ['desktop','mobile']){
    const view=result.pages[0].supplied[device];
    assert.equal(view.status,'checked',view.reason);
    async function image(file){return PNG.sync.read(await readFile(path.join(folder,file)));}
    function rgb(png,y){const offset=(png.width*y+35)*4;return [...png.data.subarray(offset,offset+3)];}
    const first=await image(view.screenshot), overview=await image(view.fullPage);
    assert.deepEqual(rgb(first,130),[25,164,99],device+' delayed hero');
    for(const y of [130,1320,2500])assert.deepEqual(rgb(overview,y),[25,164,99],device+' full page at '+y);
    assert.deepEqual(rgb(overview,910),[255,255,255],device+' fixed header should not repeat');
    assert.doesNotMatch(JSON.stringify(view.headings),/Closed drawer/);
  }
});
