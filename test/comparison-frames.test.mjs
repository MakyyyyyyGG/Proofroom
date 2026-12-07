import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { captureComparisonAnchor, launchBrowser } from '../lib/browser.mjs';
import { buildComparisonFrames, measureComparisonState } from '../lib/comparison-frames.mjs';

async function inputs(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(),'proofroom-frames-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const viewport = {width:8,height:10};
  const bundle = {directory:path.join(directory,'frames'),viewport};
  for (const [role,height,anchorY] of [['original',10,4],['minimal',7,2],['redesign',8,3]]) {
    const png = new PNG({width:8,height});
    for (let i=0;i<8*height;i++) {
      const p = i*4, row = Math.floor(i/8);
      png.data[p] = 100+row-anchorY;
      png.data[p+1] = i%8;
      png.data[p+2] = 55;
      png.data[p+3] = 255;
    }
    const file = path.join(directory,role+'.png');
    await writeFile(file,PNG.sync.write(png));
    bundle[role] = {file,anchorY,state:{...viewport,pixelRatio:1,overlays:[]}};
  }
  return bundle;
}

test('frames retain native pixels on the shared landmark and identify common coverage and overlays',async t=>{
  const bundle = await inputs(t);
  bundle.original.state.overlays.push({x:2,y:4,width:3,height:2});
  bundle.minimal.state.overlays.push({x:1,y:5,width:2,height:1});
  bundle.minimal.overlayOffsetY=1;
  const framed = await buildComparisonFrames(bundle);
  assert.equal(framed.status,'matched');
  assert.deepEqual(framed.commonRows,{top:2,bottom:9});
  assert.equal(framed.visiblePixels,7*8-8);
  const frames = await Promise.all(Object.values(framed.files).map(async f=>PNG.sync.read(await readFile(f))));
  for (const png of frames) {
    assert.equal(png.width,8);
    assert.equal(png.height,10);
    assert.deepEqual(png.data,frames[0].data);
    const pixel = (x,y)=>Array.from(png.data.subarray((y*8+x)*4,(y*8+x)*4+4));
    assert.deepEqual(pixel(0,4),[100,0,55,255]);
    assert.deepEqual(pixel(7,8),[104,7,55,255]);
    for (const [x,y] of [[7,0],[1,9],[3,4],[2,6]]) assert.ok([172,213].includes(pixel(x,y)[2]));
  }
});

test('rejects unknown overlay state, non-native scale, missing landmarks and wholly obscured frames',async t=>{
  const bundle = await inputs(t);
  const old = bundle.original;
  for (const original of [
    {...old,state:null}, {...old,state:{...old.state,pixelRatio:2}}, {...old,anchorY:-1},
    {...old,state:{...old.state,overlays:[{x:0,y:0,width:8,height:10}]}}
  ]) {
    const result = await buildComparisonFrames({...bundle,original});
    assert.equal(result.status,'incomparable');
    assert.deepEqual(result.files,{});
  }
});

test('fresh anchored source measures a below-fold section and its consent banner in the same viewport',async t=>{
  const html = '<meta name="viewport" content="width=device-width, initial-scale=1"><style>*{margin:0}#lead{height:1200px}section{height:1500px;padding-top:42px}aside{position:fixed;bottom:0;width:100%;height:80px;background:#ddd}</style><main><div id="lead">Opening content</div><section><h2>Letter specimen</h2></section></main><aside>Cookie choices</aside>';
  const server = createServer((req,res)=>{res.setHeader('Content-Type','text/html');res.end(html);});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url = 'http://127.0.0.1:'+server.address().port;
  const browser = await launchBrowser();
  t.after(()=>browser.close());
  const directory = await mkdtemp(path.join(os.tmpdir(),'proofroom-anchor-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const base = {entry:{path:'/',role:'Public'},variant:'supplied',device:'mobile',file:path.join(directory,'original.png')};
  const ctx={config:{previewUrl:url}};
  const result=await captureComparisonAnchor(ctx,browser,{...base,anchor:{label:'Letter specimen',top:1242}});
  assert.equal(result?.anchorKind,'section');
  assert.equal(result.anchorY+result.state.scrollY,1200);
  assert.deepEqual(result.state.overlays,[{x:0,y:764,width:390,height:80}]);
  const img=PNG.sync.read(await readFile(result.file));
  assert.deepEqual([img.width,img.height],[390,844]);
  assert.equal(await captureComparisonAnchor(ctx,browser,{...base,anchor:{label:'Moved section',top:1242}}),null);

  const page=await browser.newPage({viewport:{width:400,height:500}});
  await page.setContent('<dialog>Consent</dialog><cookie-box></cookie-box>');
  await page.evaluate(()=>{document.querySelector('cookie-box').attachShadow({mode:'open'}).innerHTML='<div style="position:fixed;bottom:0;left:0;width:400px;height:50px">Consent</div>';});
  assert.deepEqual((await page.evaluate(measureComparisonState)).overlays,[{x:0,y:450,width:400,height:50}]);
  await page.locator('dialog').evaluate(el=>el.showModal());
  assert.deepEqual((await page.evaluate(measureComparisonState)).overlays,[{x:0,y:0,width:400,height:500}]);
  await page.setContent('<style>*{margin:0}</style><div style="width:400px;height:90px"><p>We use cookies for analytics.</p><div><button>Accept cookies</button><button>Decline</button></div></div><footer><a>Cookie policy</a></footer>');
  assert.deepEqual((await page.evaluate(measureComparisonState)).overlays,[{x:0,y:0,width:400,height:90}]);
});
