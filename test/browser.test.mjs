import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, mkdir, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { captureBaseline, discover, measureQA } from '../lib/browser.mjs';
import { linkBudget, matchesTemplate, repositoryRoutes, sitePath } from '../lib/site-routes.mjs';

test('route inventory preserves real URL variants and identifies representative dynamic pages',async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'proofroom-routes-')); t.after(()=>rm(root,{recursive:true,force:true}));
  for(const file of ['src/app/(sales)/products/[id]/page.tsx','src/app/page.tsx','src/pages/account/index.jsx','public/terms.html','src/routes.tsx']) {
    await mkdir(path.dirname(path.join(root,file)),{recursive:true}); await writeFile(path.join(root,file),file.endsWith('routes.tsx')?'<Route path="/settings" />':'');
  }
  const routes=await repositoryRoutes(root);
  assert.deepEqual(routes.sort(),['/','/products/[id]','/account','/terms.html','/settings'].sort());
  assert.equal(matchesTemplate('/products/[id]','/products/12'),true);
  assert.equal(matchesTemplate('/products/[id]','/products/12/change'),false);
  assert.equal(sitePath('/roles?utm_source=abc&tab=all#section','http://localhost:4000'),'/roles?tab=all');
  assert.equal(sitePath('/#/inbox','http://localhost:4000'),'/#/inbox');
  assert.equal(sitePath('https://outside.invalid/','http://localhost:4000'),null);
  assert.equal(sitePath('/logout','http://localhost:4000'),null);
});

test('enumerated URLs remain uncapped; link-generated combinatorial variants report a coverage gap',()=>{
  const budget=linkBudget();
  for(let i=0;i<1050;i++) for(const source of ['provided','sitemap','source']) {
    assert.equal(budget(source,'/products/'+i,'/products/[id]'),null);
  }
  for(let i=0;i<1000;i++) assert.equal(budget('link','/calendar?date='+i,'/calendar'),null);
  assert.match(budget('link','/calendar?date=1000','/calendar'),/Link expansion limit/);
  assert.equal(budget('provided','/calendar?date=1000','/calendar'),null);
  assert.equal(budget('link','/contact','/contact'),null);
});

function document(title,body,extra='') {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>body{font:18px Arial;color:#18212b;background:#fff;padding:16px}button,a,input{font:inherit}a{color:#24487a}${extra}</style></head><body><main><h1>${title}</h1>${body}</main></body></html>`;
}

test('layout evidence locates visible groups, clipping and fixed scroll panes on both devices', {timeout:45000}, async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'proofroom-layout-'));
  const html=`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>
    *{box-sizing:border-box}body{margin:0;font:16px Arial}aside{position:fixed;inset:0 auto 0 0;width:220px;padding:16px}
    main{position:fixed;inset:0 0 0 220px;overflow:auto;padding:16px}h1,h2{margin:0}
    .clip{overflow:hidden;width:102.5px}.clip button{width:150px;text-align:left}
    @media(max-width:600px){aside{width:110px}main{left:110px}}
  </style><aside><h1>Inputs</h1><label>Units<input value="PRIVATE_VALUE"></label></aside>
  <main><div style="height:32px"></div><h2>Results</h2><div class="clip"><button>More</button></div><p>Current options</p>
  <textarea aria-label="Comment">PRIVATE_TEXT</textarea><div contenteditable>PRIVATE_DRAFT</div>
  <div role="textbox">PRIVATE_CUSTOM_FIELD</div><pre>CODE_TOKEN</pre>
  <div style="height:950px"></div><p>OFF_PANE</p></main><aside hidden>HIDDEN_PANE</aside>
  <script>document.querySelector('main').scrollTop=32</script>`;
  const server=http.createServer((req,res)=>{res.setHeader('Content-Type','text/html');res.end(html);});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));await rm(dir,{recursive:true,force:true});});
  const url='http://127.0.0.1:'+server.address().port;
  const pages=[{path:'/',template:'/',role:'Public',status:'checked'}];
  const {pages:[page]}=await captureBaseline({config:{mode:'analysis',previewUrl:url},nodes:{discover:{result:{pages}}},artifactDir:dir,artifactUrl:p=>p});
  for(const [device,width,height,split] of [['desktop',1440,900,220],['mobile',390,844,110]]) {
    const evidence=page.supplied[device].layoutEvidence;
    assert.deepEqual(evidence.viewport,{width,height});
    const {regions}=evidence;
    const main=regions.find(r=>r.label==='main'), side=regions.find(r=>r.label==='aside');
    assert.deepEqual([main.x,main.width,side.x,side.width],[split,width-split,0,split]);
    assert.equal(main.position,'fixed');
    assert.equal(main.scroll.top,32);
    assert.ok(main.scroll.scrollHeight>main.scroll.clientHeight);
    const heading=regions.find(r=>r.label==='Inputs');
    assert.ok(heading,device+' '+JSON.stringify(regions));
    assert.equal(regions[heading.parent],side);
    assert.equal(regions.find(r=>r.label==='Results').y,16);
    assert.equal(regions[regions.find(r=>r.kind==='control' && r.label==='Units').parent],side);
    assert.equal(regions[regions.find(r=>r.label==='Current options').parent],main);
    const clipped=regions.find(r=>r.kind==='control' && r.label==='More');
    assert.equal(clipped.width,150);
    assert.equal(clipped.visibleBox.width,102.5);
    assert.ok(regions.length<=76);
    assert.doesNotMatch(JSON.stringify(evidence),/OFF_PANE|CODE_TOKEN|HIDDEN_PANE|PRIVATE_/);
  }
});

test('scoped baselines crop labeled example panels on both devices, including below the overview', {timeout:60000}, async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'proofroom-specimens-'));
  const panel=(label,content)=>`<div class="pair"><div class="demo"><div class="caption"><span>${label}</span><span>Preview</span></div><div class="content">${content}</div></div><pre><code>Live Example</code></pre></div>`;
  const first=panel('Live Example','<h3>Heading inside example</h3><code>.visible-badge</code>');
  const second=panel('LIVE EXAMPLE — Card collection','<div class="lazy">Rendered on scroll</div>');
  const css='header{position:fixed;inset:0 0 auto;height:60px;background:red;z-index:2}.pair{display:flex}.demo{flex:none;width:480px;background:#123456;height:170px}.caption{display:flex;justify-content:space-between}pre{background:red}section:last-of-type .demo{height:985px}.lazy{margin-top:760px;height:110px}@media(max-width:600px){.demo{width:240px}}';
  const gallery=document('Example collection',`<header>Site header</header><section><h2>First <span aria-hidden="true">Hidden</span>section</h2>${first}</section><div style="height:11000px"></div><section><h2>Second section</h2>${second}</section><script>const box=document.querySelector('.lazy');new IntersectionObserver(entries=>{if(entries.some(e=>e.isIntersecting)) box.style.background='#22cc88'}).observe(box)</script>`,css);
  const ordinary=document('Local services',`<h2>Estimate</h2>${first}<div hidden>${second}</div>`,css);
  const server=http.createServer((req,res)=>{res.setHeader('content-type','text/html');res.end(req.url==='/gallery'?gallery:ordinary);});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));await rm(dir,{recursive:true,force:true});});
  const url='http://127.0.0.1:'+server.address().port;
  const pages=['/','/gallery'].map(route=>({path:route,role:'Public',template:route,status:'checked'}));
  const ctx={config:{mode:'analysis',previewUrl:url},nodes:{discover:{result:{pages}}},artifactDir:dir,artifactUrl:relative=>relative};
  const baseline=await captureBaseline(ctx);
  for(const device of ['desktop','mobile']) {
    assert.deepEqual(baseline.pages[0].supplied[device].specimens,[]);
    const view=baseline.pages[1].supplied[device];
    assert.match(view.overviewNote,/10,000/);
    assert.deepEqual(view.specimens.map(s=>s.title),['First section','Second section']);
    for(const [i,specimen] of view.specimens.entries()) {
      const png=PNG.sync.read(await readFile(path.join(dir,specimen.screenshot)));
      assert.equal(specimen.width,png.width);assert.equal(specimen.height,png.height);
      assert.equal(png.width,device==='desktop'?480:240);assert.equal(png.height,i?985:170);
      const rgbAt=(x,y)=>[...png.data.subarray((y*png.width+x)*4,(y*png.width+x)*4+3)];
      assert.deepEqual(rgbAt(png.width-1,2),[18,52,86]);
      if(i) assert.deepEqual(rgbAt(200,810),[34,204,136]);
    }
  }
});

test('scoped inventory and captures use only visitor-facing rendered pages and copy', {timeout:90000}, async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'proofroom-rendered-'));
  const requests=[];
  const server=http.createServer((req,res)=>{
    requests.push([req.method,req.url]);
    const here='http://'+req.headers.host;
    const pages={
      '/':document('Reader tools','<a href="/agents">Find a local agent</a> <a href="/guide">Read the guide</a> <a href="/automation">Machine instructions</a> <a href="/source">Source</a> <a href="/viewer">View file</a><a href="/hidden-link" hidden>HIDDEN</a><a class="mobile" href="/phone">Phone booking</a>','@media(min-width:600px){.mobile{display:none}}'),
      '/phone':document('Phone booking','<p>Open the booking app.</p>'),
      '/guide':document('Guide','<p>Choose how to book. <code>CODE_ONLY</code></p><div>Contact the local team</div><button>Book<span hidden>HIDDEN_LABEL</span></button><pre>PRE_ONLY <a href="/code-link">Code link</a></pre><aside aria-hidden="true">HIDDEN_ASIDE</aside><p style="opacity:0">HIDDEN_STYLE</p><script type="application/json">"SCRIPT_ONLY"</script><figure><figcaption>Reader gallery <code>CODE_ONLY</code></figcaption></figure><h2 style="position:absolute;top:10030px">Below capture</h2>','figure{position:absolute;left:16px;top:1300px;margin:0}@media(max-width:600px){figure{top:950px}}'),
      '/agents':document('Instructions for travel agents','<form><label>City <input></label><button>Search agents</button></form>'),
      '/automation':'<title>Instructions for AI coding agents</title><h1>Agent instructions</h1><p>Follow this spec.</p><a href="/machine-link">Next</a>',
      '/source':'<!doctype html><title>Source</title><pre><code>export const sourceOnly = true</code></pre>',
      '/viewer':document('product.ts','<button>Copy raw</button><pre>export const sourceOnly = true</pre>'),
      '/sitemap-page':document('From sitemap','<p>Contact the office.</p>'),
    };
    if(req.url==='/robots.txt') {res.setHeader('content-type','text/plain');return res.end('Sitemap: '+here+'/valid.xml');}
    if(req.url==='/sitemap.xml') {res.setHeader('content-type','application/xml');return res.end('<feed><loc>'+here+'/bogus-sitemap-page</loc></feed>');}
    if(req.url==='/valid.xml') {res.setHeader('content-type','application/xml');return res.end('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"><url><loc>'+here+'/sitemap-page</loc><image:image><image:loc>'+here+'/image-route</image:loc></image:image></url></urlset>');}
    if(req.url==='/plain') {res.setHeader('content-type','text/plain');return res.end('raw text document');}
    res.setHeader('content-type','text/html');
    if(!pages[req.url]) res.writeHead(404);
    res.end(pages[req.url] || 'Missing');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));await rm(dir,{recursive:true,force:true,maxRetries:4,retryDelay:100});});
  const url='http://127.0.0.1:'+server.address().port;
  // A running checkout is enough. There is no source directory for discovery to inspect.
  const ctx={config:{mode:'implementation',repoUrl:'https://github.com/example/site',previewUrl:url},localUrl:url,nodes:{},artifactDir:dir,artifactUrl:p=>p};
  const inventory=await discover(ctx);
  assert.deepEqual(inventory.pages.map(x=>x.path).sort(),['/','/agents','/guide','/phone','/sitemap-page']);
  assert.deepEqual(inventory.excluded.map(x=>x.page).sort(),['/automation','/source','/viewer']);
  assert.match(inventory.excluded.find(x=>x.page==='/automation').reason,/software agents/);
  assert.deepEqual(inventory.blocked,[]);
  ctx.nodes.discover={result:inventory};
  const baseline=await captureBaseline(ctx);
  for(const device of ['desktop','mobile']) {
    const guide=baseline.pages.find(x=>x.path==='/guide').local[device];
    assert.equal(guide.status,'checked');
    assert.ok(guide.screenshot);
    assert.match(guide.text,/Choose how to book/);
    assert.ok(guide.controls.some(el=>el.label==='Book'));
    assert.doesNotMatch(JSON.stringify(guide),/CODE_ONLY|PRE_ONLY|HIDDEN_|SCRIPT_ONLY/);
    assert.deepEqual(guide.visualAnchors.find(a=>a.label==='Reader gallery'),{label:'Reader gallery',top:device==='desktop'?1300:950});
    assert.ok(guide.visualAnchors.some(a=>a.label==='Choose how to book.'));
    assert.ok(guide.visualAnchors.some(a=>a.label==='Contact the local team'));
    assert.ok(!guide.visualAnchors.some(a=>a.label==='Below capture'));
  }
  for(const raw of ['/source','/automation','/plain','/script.js']) {
    await assert.rejects(discover({...ctx,localUrl:null,config:{mode:'analysis',previewUrl:url+raw}}),/visitor-facing website URL/);
  }
  assert.ok(requests.every(([method])=>method==='GET' || method==='HEAD'));
  assert.ok(!requests.some(([,p])=>['/code-link','/hidden-link','/machine-link','/image-route','/bogus-sitemap-page'].includes(p)));
});

async function fixture(local) {
  let writes=0,changed=false;
  const server=http.createServer((req,res)=>{
    const url=new URL(req.url,'http://'+req.headers.host);
    if(!['GET','HEAD'].includes(req.method)) {writes++;res.writeHead(400);res.end();return;}
    if(url.pathname==='/sitemap.xml'){res.setHeader('Content-Type','application/xml');res.end(`<urlset><url><loc>${url.origin}/estimate</loc></url></urlset>`);return;}
    res.setHeader('Content-Type','text/html');
    if(url.pathname==='/')return res.end(document(local?'Alder Plumbing':'Alder Plumbing · AI Edition','<nav><a href="/estimate">Request an estimate</a> <a href="/workspace">Open dashboard</a> '+(changed?'<a href="/service-area">Service area</a>':'')+'</nav>'));
    if(changed && url.pathname==='/service-area')return res.end(document('Service area','<details><summary>Service availability</summary><p>East district service operational.</p></details>'));
    if(changed && url.pathname==='/estimate' && String(req.headers.cookie).includes('demo=member')) {res.writeHead(404);res.end(document('Missing route',''));return;}
    if(url.pathname==='/estimate')return res.end(document('Request an estimate','<form><label>Email <input name="email" type="email" required></label> <button>Send test request</button></form><output></output><script>document.querySelector("form").onsubmit=async e=>{e.preventDefault();let r=await fetch("/api/request",{method:"POST"});document.querySelector("output").textContent=r.ok?"Request sent":"Try again"}</script>'));
    if(url.pathname==='/workspace'){
      if(!String(req.headers.cookie).includes('demo=member')) {res.writeHead(403);res.end(document('Members only',''));return;}
      return res.end(document('Workspace status','<p role="status">Service operational</p><label>Filter tasks <input id="q"></label><button onclick="document.querySelector(\'output\').textContent=\'No tasks match\'">Filter</button><output></output>','main{min-width:540px}'));
    }
    res.writeHead(404);res.end(document('Missing',''));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  return {url:'http://127.0.0.1:'+server.address().port,close:()=>new Promise(resolve=>server.close(resolve)),writes:()=>writes,redesign:()=>{changed=true;}};
}

test('real browser covers marketing and role-gated app, compares previews, and simulates form delivery', {timeout:240000}, async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'proofroom-browser-'));
  const preview=await fixture(false),local=await fixture(true);
  t.after(async()=>{await Promise.all([preview.close(),local.close()]);await rm(dir,{recursive:true,force:true});});
  const sourceDir=path.join(dir,'src'), artifactDir=path.join(dir,'artifacts');await mkdir(sourceDir);await mkdir(artifactDir);
  const state=path.join(dir,'member.json');await writeFile(state,JSON.stringify({cookies:[{name:'demo',value:'member',domain:'127.0.0.1',path:'/',expires:-1,httpOnly:false,secure:false,sameSite:'Lax'}],origins:[]}));
  const ctx={config:{previewUrl:preview.url,roles:[{name:'Member',storageState:state,urls:['/workspace']}]},sourceDir,artifactDir,localUrl:local.url,artifactUrl:file=>'/api/artifacts/test/'+file,nodes:{}};
  const inventory=await discover(ctx);ctx.nodes.discover={result:inventory};
  assert.equal(inventory.pages.length,6);
  assert.equal(inventory.pages.find(p=>p.role==='Public' && p.path==='/workspace').status,'blocked');
  assert.equal(inventory.pages.find(p=>p.role==='Member' && p.path==='/workspace').status,'checked');
  const baseline=await captureBaseline(ctx);ctx.nodes.baseline={result:baseline};assert.equal(baseline.mismatch,true);
  const shot=baseline.pages.find(p=>p.path==='/').local.mobile.screenshot;
  assert.ok((await stat(path.join(artifactDir,shot.split('/').slice(4).join('/')))).size>1000);
  ctx.nodes.design={result:{journeys:[
    {name:'Request estimate',path:'/estimate',role:'Public',fixture:'success',steps:[{action:'fill',selector:'input',value:'demo@example.invalid'},{action:'click',selector:'button'},{action:'expect',selector:'output',value:'Request sent'}]},
    {name:'Recover from failed estimate',path:'/estimate',role:'Public',fixture:'error',steps:[{action:'fill',selector:'input',value:'demo@example.invalid'},{action:'click',selector:'button'},{action:'expect',selector:'output',value:'Try again'}]},
    {name:'Filter member tasks',path:'/workspace',role:'Member',steps:[{action:'fill',selector:'#q',value:'no matches'},{action:'click',selector:'button'},{action:'expect',selector:'output',value:'No tasks match'}]}
  ]}};
  local.redesign();
  const qa=await measureQA(ctx);
  const added=qa.pages.find(p=>p.path==='/service-area' && p.role==='Public');
  assert.equal(added.status,'checked');
  assert.ok(added.desktop.controls.some(c=>c.kind==='summary' && c.label==='Service availability'));
  assert.equal(added.desktop.focus.status,'checked');
  for(const device of ['desktop','mobile']) {
    const focus=qa.pages.find(p=>p.path==='/' && p.role==='Public')[device].focus;
    assert.equal(focus.label,'Request an estimate');
    assert.equal(focus.tag,'a');assert.equal(focus.focusVisible,true);
    assert.ok(focus.rect.width>0 && focus.rect.height>0);
    assert.ok(focus.computedStyle.outlineStyle);
    assert.ok((await stat(path.join(artifactDir,focus.screenshot.split('/').slice(4).join('/')))).size>1000);
  }
  assert.equal(added.desktop.disclosures[0].status,'checked');
  assert.match(added.desktop.disclosures[0].expandedText,/East district/);
  assert.ok(qa.issues.some(x=>x.rule==='horizontal-overflow' && x.role==='Member' && x.viewport==='mobile'));
  assert.ok(qa.issues.some(x=>x.rule==='reflow-320' && x.role==='Member'));
  assert.ok(qa.issues.some(x=>x.rule==='route-regression' && x.page==='/estimate' && x.role==='Member'));
  assert.equal(qa.pages.find(p=>p.path==='/estimate' && p.role==='Member').status,'failed');
  assert.equal(qa.issues.some(x=>x.rule==='route-regression' && x.page==='/workspace' && x.role==='Public'),false);
  assert.ok(qa.blocked.some(x=>x.page==='/workspace' && x.role==='Public'));
  const journeys=qa.pages.flatMap(p=>p.journeys);
  for(const name of ['Request estimate','Recover from failed estimate','Filter member tasks']) {
    for(const device of ['desktop','mobile']) {
      const check=journeys.find(j=>j.name===name && j.viewport===device);
      assert.equal(check?.status,'checked',JSON.stringify(journeys));
      assert.equal(check.pointer,device==='mobile'?'touch':'mouse');
      assert.equal(check.stepResults.length,3);
      assert.ok(check.stepResults.every(s=>s.status==='checked' && s.observedPath.startsWith('/')));
      assert.equal(check.stepResults.at(-1).action,'expect');
    }
  }
  assert.equal(local.writes(),0);assert.equal(preview.writes(),0);
});
