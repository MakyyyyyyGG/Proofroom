import path from 'node:path';
import { readFile, realpath, stat } from 'node:fs/promises';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { createRun, dataDir, db, getRun, listRuns, getLlmConnection, saveLlmConnection } from '../../../lib/store.mjs';
import { memoryPage } from '../../../lib/design-memory.mjs';
import { listProviders, verifyProvider } from '../../../lib/llm.mjs';
import { applyAction } from '../../../lib/actions.mjs';

export const dynamic='force-dynamic';
export const runtime='nodejs';
const exec=promisify(execFile);
const json=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store'}});
function localRequest(req) {
  const host=req.headers.get('host')||'';
  if(!/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host))return false;
  const origin=req.headers.get('origin');
  return !origin || origin==='http://'+host || origin==='https://'+host;
}
function errorResponse(e) {
  const message=String(e.message||e);
  return json({error:message},message==='Review not found.'?404:400);
}
async function artifact(parts) {
  const [,id,...segments]=parts;
  getRun(id);
  if(!segments.length || segments.some(s=>s.startsWith('.') || /[\\/:\x00]/.test(s))) return json({error:'Invalid evidence file.'},400);
  const types={'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.json':'application/json','.txt':'text/plain'};
  const type=types[path.extname(segments.at(-1)).toLowerCase()];
  if(!type)return json({error:'Unsupported evidence format.'},400);
  const base=await realpath(path.join(dataDir,'runs',id,'artifacts'));
  const file=await realpath(path.join(base,...segments));
  if(!file.startsWith(base+path.sep) || !(await stat(file)).isFile())return json({error:'Unknown evidence file.'},404);
  return new Response(await readFile(file),{headers:{'Content-Type':type,'X-Content-Type-Options':'nosniff','Cache-Control':'private, no-cache'}});
}
export async function GET(req,{params}) {
  if(!localRequest(req))return json({error:'Open Proofroom on localhost.'},403);
  try {
    const {parts}=await params;
    if(parts.length===1 && parts[0]==='design-memory') {
      const before=Number(new URL(req.url).searchParams.get('before') || 0);
      if(!Number.isSafeInteger(before) || before<0)throw Error('Invalid memory page.');
      return json(memoryPage(db(),before));
    }
    if(parts.length===1 && parts[0]==='llm')return json({providers:await listProviders(),connection:getLlmConnection()});
    if(parts[0]==='artifacts')return await artifact(parts);
    if(parts[0]==='runs' && parts.length===1)return json(listRuns());
    if(parts[0]==='runs' && parts.length===2)return json(getRun(parts[1],true));
    if(parts[0]==='runs' && parts[2]==='diff' && parts.length===3) {
      const run=getRun(parts[1]);
      if(!run.nodes.delivery.result?.revision)return json({error:'This review has no frozen revision.'},409);
      const {stdout}=await exec(process.execPath,['scripts/diff.mjs',run.id],{cwd:process.cwd(),encoding:'utf8',windowsHide:true,maxBuffer:25*1024*1024});
      return json(JSON.parse(stdout));
    }
    return json({error:'Not found.'},404);
  } catch(e){return errorResponse(e);}
}
export async function POST(req,{params}) {
  if(!localRequest(req) || !req.headers.get('content-type')?.startsWith('application/json'))return json({error:'Use the local dashboard to update a review.'},403);
  try {
    const {parts}=await params;
    const body=await req.json();
    if(parts.length===1 && parts[0]==='design-memory') {
      if(body.action!=='forget' || !Number.isSafeInteger(body.id) || body.id<=0)throw Error('Choose a saved decision to forget.');
      db().prepare('DELETE FROM design_feedback WHERE id=?').run(body.id);
      return json(memoryPage(db()));
    }
    if(parts.length===1 && parts[0]==='llm') {
      await verifyProvider(body.provider);
      return json(saveLlmConnection(body.provider));
    }
    if(parts[0]==='runs' && parts.length===1)return json(createRun({sourceUrl:body.sourceUrl??body.previewUrl??body.repoUrl,name:body.name,mode:body.mode??'analysis',provider:body.provider},{requireConnection:true}),201);
    if(parts[0]==='runs' && parts.length===3 && parts[2]==='actions')return json(applyAction(parts[1],body));
    return json({error:'Not found.'},404);
  } catch(e){return errorResponse(e);}
}

