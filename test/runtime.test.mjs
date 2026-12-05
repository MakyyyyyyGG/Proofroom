import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { prepareSource, resetSource, startPreview, stopPreview, freezeRevision, getDiff, pushRevision, digest, saveJSON, command, listSources, frontendScope, inFrontendScope } from '../lib/project.mjs';
import { runImplementation, roleReviewEvidence } from '../lib/bots.mjs';

test('reviewers see journeys starting on other pages within the same role',()=>{
  const spec={name:'Read hours',path:'/',role:'Public',steps:[{action:'press',selector:'#hours',value:'Enter'},{action:'expect',selector:'h1',value:'Saturday'}]};
  const seen=roleReviewEvidence({journeys:[spec]},{pages:[
    {path:'/',role:'Public',desktop:{focus:{detail:'First Tab focused Hours'}},journeys:[{name:'Read hours',viewport:'desktop',detail:'Completed 2 approved steps.',status:'checked',screenshot:'/evidence.png'}]},
    {path:'/hours',role:'Public',journeys:[]},
    {path:'/',role:'Admin',journeys:[{name:'Private fixture'}]}
  ]},'Public');
  assert.deepEqual(seen.executedJourneys.map(j=>[j.startPath,j.name,j.stepResults.map(s=>s.status)]),[['/','Read hours',['checked','checked']]]);
  assert.equal(seen.executedJourneys[0].screenshot,'/evidence.png');
  assert.equal(seen.keyboard[0].focus.detail,'First Tab focused Hours');
});

test('context and freezing enforce application, shared UI and server-only boundaries',async t=>{
  const temp=await mkdtemp(path.join(os.tmpdir(),'proofroom-scope-')),repo=path.join(temp,'repo'),runDir=path.join(temp,'run');
  const ctx={id:'scope',runDir,sourceDir:path.join(runDir,'src'),config:{repo,appDir:'apps/shop'}};
  t.after(()=>rm(temp,{recursive:true,force:true,maxRetries:4,retryDelay:125}));
  const fixture={
    'apps/shop/page.tsx':"import { Button } from '@example/ui'; export default function Page(){return <Button/>}",
    'apps/shop/lib/db.ts':'export const secret=1;',
    'apps/shop/src/auth.ts':'export const auth=1;',
    'apps/shop/src/actions/placeOrder.ts':'export async function placeOrder(){}',
    'apps/shop/lib/gateway.ts':"'use server'; export async function submit(){}",
    'apps/billing/src/refunds.ts':'export const refund=1;',
    'apps/billing/UnrelatedPage.tsx':'export const Page=()=>null;',
    'packages/ui/package.json':'{"name":"@example/ui"}',
    'packages/ui/Button.tsx':'export const Button=()=> <button>Go</button>;',
    'packages/ui/server/Secret.tsx':'export const Secret=()=>null;',
    'packages/components/package.json':'{"name":"@example/unimported"}',
    'packages/components/Button.tsx':'export const Button=()=>null;'
  };
  for(const [name,body] of Object.entries(fixture)){const file=path.join(repo,name);await mkdir(path.dirname(file),{recursive:true});await writeFile(file,body);}
  for(const args of [['init'],['add','.'],['-c','user.name=Test','-c','user.email=test@localhost','commit','-m','fixture']])await command('git',args,{cwd:repo});
  await prepareSource(ctx);
  assert.deepEqual((await listSources(ctx)).sort(),['apps/shop/page.tsx','packages/ui/Button.tsx']);
  const scope=await frontendScope(ctx);
  for(const name of ['apps/billing/UnrelatedPage.tsx','apps/shop/src/auth.ts','apps/shop/lib/db.ts','apps/shop/src/actions/placeOrder.ts','packages/ui/server/Secret.tsx'])assert.equal(inFrontendScope(name,scope),false);
  const attempts=['apps/billing/UnrelatedPage.tsx','apps/shop/lib/gateway.ts','apps/shop/page.tsx'];
  for(const name of attempts){
    const outgoing=name.endsWith('/page.tsx')?"'use server'; export const submit=()=>1;":'export const x=1;';
    await writeFile(path.join(ctx.sourceDir,name),outgoing);
    await saveJSON(path.join(runDir,'frontend-edits.json'),{[name]:digest(outgoing)});
    await assert.rejects(freezeRevision(ctx),/outside the selected frontend|Server-only code/);
  }
});

test('an approved preserve-only design leaves a suitable site untouched',async()=>{
  const result=await runImplementation({nodes:{design:{result:{version:'one',layouts:[{path:'/status',preserveOnly:true}]}}},repairs:0});
  assert.deepEqual(result.files,[]);
});

test('a saved startup command runs in its nested app directory on an assigned local port',async t=>{
  const temp=await mkdtemp(path.join(os.tmpdir(),'proofroom-profile-')),repo=path.join(temp,'repo'),runDir=path.join(temp,'run'),appDir='apps/frontend project';
  const ctx={id:'custom',runDir,sourceDir:path.join(runDir,'src'),config:{repo,appDir,command:'node serve.mjs {port}'}};
  t.after(async()=>{await stopPreview(ctx).catch(()=>{});await rm(temp,{recursive:true,force:true,maxRetries:5,retryDelay:150});});
  await mkdir(path.join(repo,appDir),{recursive:true});
  await writeFile(path.join(repo,appDir,'serve.mjs'),"import http from 'node:http'; http.createServer((q,r)=>r.end('profile ready')).listen(Number(process.argv[2]),'127.0.0.1');");
  for(const args of [['init'],['add','.'],['-c','user.name=Test','-c','user.email=test@localhost','commit','-m','fixture']])await command('git',args,{cwd:repo});
  await prepareSource(ctx);
  const url=await startPreview(ctx);
  assert.equal(await (await fetch(url)).text(),'profile ready');
});

test('a static preview and explicit create-only push use only the reviewed checkout',async t=>{
  const temp=await mkdtemp(path.join(os.tmpdir(),'proofroom-runtime-'));
  const repo=path.join(temp,'site'),remote=path.join(temp,'upstream.git'),runDir=path.join(temp,'review');
  const ctx={id:'one',runDir,sourceDir:path.join(runDir,'source'),config:{repo}};
  t.after(async()=>{await stopPreview(ctx).catch(()=>{});await rm(temp,{recursive:true,force:true,maxRetries:5,retryDelay:150});});
  await mkdir(repo);
  const git=(cwd,args)=>command('git',args,{cwd});
  await git(temp,['init','--bare',remote]);
  await git(repo,['init','-b','main']);
  await writeFile(path.join(repo,'index.html'),'<h1>Original</h1>');
  await git(repo,['add','index.html']);
  await git(repo,['-c','user.name=Test','-c','user.email=test@localhost','commit','-m','Initial']);
  await git(repo,['remote','add','origin',remote]);
  const {base}=await prepareSource(ctx);
  assert.equal((await prepareSource(ctx)).base,base);
  const url=await startPreview(ctx);
  assert.equal(await (await fetch(url)).text(),'<h1>Original</h1>');
  assert.equal((await fetch(url+'/.git/HEAD')).status,404);
  assert.equal(await startPreview(ctx),url);
  const updated='<h1>Redesigned</h1>';
  await writeFile(path.join(ctx.sourceDir,'index.html'),updated);
  await mkdir(path.join(ctx.sourceDir,'.next'),{recursive:true});
  await writeFile(path.join(ctx.sourceDir,'.next','build.js'),'private cache');
  await writeFile(path.join(ctx.sourceDir,'.env.local'),'PLACEHOLDER=ignored');
  await saveJSON(path.join(runDir,'frontend-edits.json'),{'index.html':digest(updated)});
  const {revision}=await freezeRevision(ctx);
  const diff=await getDiff(ctx);
  assert.equal(diff.revision,revision);
  assert.match(diff.diff,/Redesigned/);
  assert.doesNotMatch(diff.diff,/PLACEHOLDER|private cache/);
  assert.equal((await git(repo,['rev-parse','HEAD'])).trim(),base);
  assert.equal(await readFile(path.join(repo,'index.html'),'utf8'),'<h1>Original</h1>');
  assert.equal((await git(temp,['--git-dir',remote,'show-ref']).catch(()=>'')),'');
  await assert.rejects(pushRevision(ctx,base),/revision/i);
  await assert.rejects(pushRevision({...ctx,expectedRemote:'unexpected'},revision),/origin changed/i);
  assert.equal((await pushRevision(ctx,revision)).branch,'redesign/one');
  assert.equal((await pushRevision(ctx,revision)).revision,revision);
  assert.equal((await git(temp,['--git-dir',remote,'rev-parse','refs/heads/redesign/one'])).trim(),revision);
  assert.equal((await git(repo,['status','--porcelain'])).trim(),'');
  await writeFile(path.join(ctx.sourceDir,'index.html'),'Unexpected');
  await assert.rejects(getDiff(ctx),/changed after QA/i);
  const repaired='<h1>Repaired after QA</h1>';
  await writeFile(path.join(ctx.sourceDir,'index.html'),repaired);
  await saveJSON(path.join(runDir,'frontend-edits.json'),{'index.html':digest(repaired)});
  const second=await freezeRevision(ctx);
  assert.notEqual(second.revision,revision);
  assert.equal((await freezeRevision(ctx)).revision,second.revision);
  assert.match((await getDiff(ctx)).diff,/Repaired after QA/);
  await assert.rejects(pushRevision(ctx,second.revision),/already exists/i);
  await resetSource(ctx);
  assert.equal(await readFile(path.join(ctx.sourceDir,'index.html'),'utf8'),'<h1>Original</h1>');
});
