import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,stat} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {PNG} from 'pngjs';
import {verifyProvider} from '../lib/llm.mjs';

const folder=await mkdtemp(path.join(os.tmpdir(),'proofroom-connection-test-'));
process.env.PROOFROOM_DATA=folder;
const {db,createRun,listRuns,getRun,saveLlmConnection}=await import('../lib/store.mjs');
after(async()=>{db().close();await rm(folder,{recursive:true,force:true});});

test('fresh installations require a connection, new reviews pin it, and a different selection cannot race the form',()=>{
  const input={sourceUrl:'https://example.org/',mode:'analysis'};
  assert.equal(listRuns().llmConnection,null);
  assert.throws(()=>createRun(input,{requireConnection:true}),/Connect an LLM/);
  saveLlmConnection('claude');
  const first=createRun({...input,provider:'claude'},{requireConnection:true});
  saveLlmConnection('antigravity');
  assert.equal(getRun(first.id).config.provider,'claude');
  assert.throws(()=>createRun({...input,provider:'claude'},{requireConnection:true}),/connection changed/);
  assert.equal(createRun(input,{requireConnection:true}).config.provider,'antigravity');
});

test('only a correct visual answer passes verification and the generated evidence is cleaned up',async()=>{
  let dir;
  await verifyProvider('claude',async(id,{cwd,schema,images})=>{
    dir=cwd;
    assert.equal(id,'claude');
    const png=PNG.sync.read(await readFile(images[0]));
    const palette={'225,20,25':'red','18,172,40':'green','25,50,235':'blue','255,230,0':'yellow','0,0,0':'black','255,255,255':'white'};
    assert.equal(schema.required[0],'colors');
    return {colors:[40,120,200].map(x=>palette[png.data.subarray(x*4,x*4+3).join(',')])};
  });
  await assert.rejects(stat(dir),{code:'ENOENT'});
  await assert.rejects(verifyProvider('codex',async()=>({colors:['red','red','red']})),/test image/);
  await assert.rejects(verifyProvider('toString',()=>{throw Error('unexpected call');}),/listed LLM/);
});
