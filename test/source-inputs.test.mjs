import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { normalizeRepoUrl } from '../lib/source-url.mjs';
import { captureBaseline, discover } from '../lib/browser.mjs';
import { command, freezeRevision, getDiff, prepareSource, pushRevision } from '../lib/project.mjs';

test('a GitHub repository input normalizes to one credential-free HTTPS repository',()=>{
  for(const value of ['MDN/demo','github.com/MDN/demo','https://www.github.com/MDN/demo','https://github.com/MDN/demo','https://github.com/MDN/demo.git/']) {
    assert.equal(normalizeRepoUrl(value),'https://github.com/MDN/demo');
  }
  assert.equal(normalizeRepoUrl(''),'');
  for(const invalid of ['https://gitlab.com/MDN/demo','https://user@github.com/a/b','https://github.com/a/b/tree/main','github.com/a/b/issues','https://github.com/a/b?token=private','http://github.com/a/b','a/..','//github.com/a/b','C:\\projects\\repo']) {
    assert.throws(()=>normalizeRepoUrl(invalid),/GitHub repository/);
  }
});

test('an isolated GitHub-style clone pins the default HEAD, survives retry, and rejects rewritten publishing destinations', async t=>{
  const temp=await mkdtemp(path.join(tmpdir(),'proofroom-input-git-')),original=path.join(temp,'upstream'),runDir=path.join(temp,'review');
  t.after(()=>rm(temp,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  await mkdir(original);
  const git=(args)=>command('git',args,{cwd:original});
  await git(['init','-b','trunk']);
  await writeFile(path.join(original,'index.html'),'<h1>Original</h1>');
  await git(['add','.']);await git(['-c','user.name=Test','-c','user.email=test@localhost','commit','-m','first']);
  const repoUrl='https://github.com/proofroom-test/source-input';
  const saved=process.env.GIT_CONFIG_COUNT, index=Number(saved || 0);
  process.env.GIT_CONFIG_COUNT=String(index+1);
  process.env['GIT_CONFIG_KEY_'+index]='url.'+pathToFileURL(original).href+'.insteadOf';
  process.env['GIT_CONFIG_VALUE_'+index]=repoUrl;
  t.after(()=>{delete process.env['GIT_CONFIG_KEY_'+index];delete process.env['GIT_CONFIG_VALUE_'+index];if(saved==null) delete process.env.GIT_CONFIG_COUNT;else process.env.GIT_CONFIG_COUNT=saved;});
  const ctx={id:'source-url',runDir,sourceDir:path.join(runDir,'source'),config:{repo:'',repoUrl}};
  const result=await prepareSource(ctx);
  assert.equal(result.defaultBranch,'trunk');assert.equal(result.original,repoUrl);
  assert.equal(await readFile(path.join(ctx.sourceDir,'index.html'),'utf8'),'<h1>Original</h1>');
  assert.equal((await command('git',['remote'],{cwd:ctx.sourceDir})).trim(),'');
  await writeFile(path.join(original,'index.html'),'<h1>Changed upstream</h1>');await git(['add','.']);await git(['-c','user.name=Test','-c','user.email=test@localhost','commit','-m','second']);
  assert.equal((await prepareSource(ctx)).base,result.base);
  const {revision}=await freezeRevision(ctx);assert.equal((await getDiff(ctx)).remote,repoUrl);
  await assert.rejects(pushRevision(ctx,revision),/different repository/);
});

async function listen(handler) {
  const server=http.createServer(handler);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  return {url:'http://127.0.0.1:'+server.address().port,close:()=>new Promise(resolve=>server.close(resolve))};
}
test('a URL-only review follows the initial redirect and captures the supplied site without a repository; repo-only captures just the running checkout', {timeout:120000},async t=>{
  const temp=await mkdtemp(path.join(tmpdir(),'proofroom-input-url-'));
  const site=await listen((req,res)=>{
    if(!['/welcome','/book','/'].includes(req.url)){res.writeHead(404);res.end();return;}
    res.setHeader('content-type','text/html');
    res.end('<!doctype html><html lang="en"><title>Service site</title><meta name="viewport" content="width=device-width,initial-scale=1"><main><h1>Services</h1><a href="/book">Book a visit</a></main></html>');
  });
  const vanity=await listen((req,res)=>{res.writeHead(302,{location:site.url+'/welcome'});res.end();});
  t.after(async()=>{await Promise.all([site.close(),vanity.close()]);await rm(temp,{recursive:true,force:true,maxRetries:4,retryDelay:100});});
  const ctx={config:{repo:'',repoUrl:'',sourceUrl:vanity.url,previewUrl:vanity.url,mode:'analysis'},localUrl:null,sourceDir:undefined,artifactDir:path.join(temp,'evidence'),artifactUrl:p=>'/api/artifacts/run/'+p,nodes:{}};
  const inventory=await discover(ctx);ctx.nodes.discover={result:inventory};
  assert.equal(inventory.canonicalPreviewUrl,site.url+'/welcome');
  assert.deepEqual(inventory.pages.map(p=>p.path).sort(),['/book','/welcome']);
  const capture=await captureBaseline(ctx);assert.deepEqual(capture.variants,['supplied']);assert.equal(capture.mismatch,false);
  for(const p of capture.pages){assert.equal(p.local,undefined);assert.equal(p.supplied.desktop.status,'checked');assert.ok(p.supplied.mobile.screenshot);}
  const source=path.join(temp,'src');await mkdir(source);await writeFile(path.join(source,'index.html'),'<h1>Local</h1>');
  const repo={...ctx,sourceDir:source,localUrl:site.url,config:{...ctx.config,sourceUrl:'https://github.com/mdn/demo',repoUrl:'https://github.com/mdn/demo',previewUrl:site.url},nodes:{}};
  repo.nodes.discover={result:await discover(repo)};
  const local=await captureBaseline(repo);
  assert.deepEqual(local.variants,['local']);assert.equal(local.mismatch,false);
  assert.ok(local.pages.every(p=>p.supplied===undefined && p.local.desktop.status==='checked'));
});
