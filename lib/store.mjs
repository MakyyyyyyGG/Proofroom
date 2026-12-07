import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { normalizeRepoUrl } from './source-url.mjs';
import { initializeMemory } from './design-memory.mjs';

export const steps = ['discover','baseline','audit','design','approval','implement','qa','delivery'];
export const dataDir = path.resolve(/*turbopackIgnore: true*/ process.env.PROOFROOM_DATA || '.proofroom');
let connection;
export function db() {
  if (connection) return connection;
  mkdirSync(dataDir,{recursive:true});
  const conn = new DatabaseSync(path.join(dataDir,'proofroom.sqlite'));
  conn.exec('PRAGMA busy_timeout=5000');
  const deadline=Date.now()+6000;
  try {
    for (;;) {
      try {conn.exec('PRAGMA journal_mode=WAL');break;}
      catch (error) {
        if(error.errcode!==5 || Date.now()>=deadline)throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,75);
      }
    }
    conn.exec(`
    CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, data TEXT NOT NULL, updated TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY, run TEXT, node TEXT, time TEXT, message TEXT);
    CREATE INDEX IF NOT EXISTS events_run ON events(run,seq);
    CREATE TABLE IF NOT EXISTS stage_timings (run TEXT, phase TEXT, elapsed INTEGER, ok INTEGER, rateLimited INTEGER);
    CREATE INDEX IF NOT EXISTS timings_run ON stage_timings(run,phase);
    CREATE TABLE IF NOT EXISTS profiles (repo TEXT PRIMARY KEY, name TEXT, config TEXT);
    CREATE TABLE IF NOT EXISTS llm_connection (id INTEGER PRIMARY KEY CHECK(id=1), provider TEXT NOT NULL, verifiedAt TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS worker (id INTEGER PRIMARY KEY, pid INTEGER, time INTEGER);`);
    initializeMemory(conn);
    connection=conn;
  } catch(error) {conn.close();throw error;}
  return connection;
}
export function transaction(fn) {
  const conn=db(); conn.exec('BEGIN IMMEDIATE');
  try { const result=fn(); conn.exec('COMMIT'); return result; }
  catch (error) { conn.exec('ROLLBACK'); throw error; }
}
const now=()=>new Date().toISOString();
export function event(id,node,message) {
  db().prepare('INSERT INTO events(run,node,time,message) VALUES(?,?,?,?)').run(id,node,now(),String(message).slice(0,1600));
}
export function save(run) {
  run.updatedAt=now();
  db().prepare('INSERT OR REPLACE INTO runs(id,data,updated) VALUES(?,?,?)').run(run.id,JSON.stringify(run),run.updatedAt);
  return run;
}
export function getRun(id, includeEvents=false) {
  const row=db().prepare('SELECT data FROM runs WHERE id=?').get(id);
  if (!row) throw new Error('Review not found.');
  const run=JSON.parse(row.data);
  if (includeEvents) run.events=db().prepare('SELECT time,node,message FROM (SELECT seq,time,node,message FROM events WHERE run=? ORDER BY seq DESC LIMIT 400) ORDER BY seq').all(id);
  if (includeEvents && run.pipeline) {
    run.pipeline.timings=db().prepare('SELECT phase,count(*) calls,sum(elapsed) elapsedMs,sum(1-ok) failures,sum(rateLimited) rateLimited FROM stage_timings WHERE run=? GROUP BY phase').all(id);
  }
  return run;
}
export function listRuns() {
  const runs=db().prepare("SELECT id,json_extract(data,'$.name') name,json_extract(data,'$.status') status,json_extract(data,'$.stage') stage,json_extract(data,'$.config.mode') mode,updated updatedAt FROM runs ORDER BY updated DESC").all();
  const profiles=db().prepare('SELECT name,config FROM profiles ORDER BY rowid DESC').all().map(p=>({...p,config:JSON.parse(p.config)}));
  const beat=db().prepare('SELECT time FROM worker WHERE id=1').get();
  return {runs,profiles,llmConnection:getLlmConnection(),workerOnline:!!beat && Date.now()-beat.time<30000};
}
export function getLlmConnection() {
  return db().prepare('SELECT provider,verifiedAt FROM llm_connection WHERE id=1').get() || null;
}
export function saveLlmConnection(provider) {
  const verifiedAt=now();
  db().prepare('INSERT OR REPLACE INTO llm_connection(id,provider,verifiedAt) VALUES(1,?,?)').run(provider,verifiedAt);
  return {provider,verifiedAt};
}
export function mutate(id, fn) {
  return transaction(()=>{const run=getRun(id); fn(run); return save(run);});
}
function httpURL(value) {
  const url=new URL(value);
  if (!['http:','https:'].includes(url.protocol) || url.username || url.password) throw new Error('Use an HTTP or HTTPS preview URL without credentials.');
  return url.href;
}
function legacyConfig(input) {
  const repo=String(input.repo||'').trim();
  if (!path.isAbsolute(repo) || !existsSync(repo) || !statSync(repo).isDirectory()) throw new Error('Select an existing local Git project using an absolute folder path.');
  const config={repo:path.resolve(repo),previewUrl:httpURL(input.previewUrl),name:String(input.name||path.basename(repo)).trim(),goal:String(input.goal||'').trim(),audience:String(input.audience||'').trim(),brand:String(input.brand||''),siteType:String(input.siteType||'mixed'),extraUrls:(input.extraUrls||[]).map(String),roles:(input.roles||[]).map(r=>({name:String(r.name).trim(),storageState:String(r.storageState||''),urls:(r.urls||[]).map(String)})),appDir:String(input.appDir||''),command:String(input.command||'')};
  if (!config.goal) throw new Error('Describe the visitor task before starting a review.');
  const appRoot=path.resolve(config.repo,config.appDir);
  const rel=path.relative(config.repo,appRoot);
  if (rel.startsWith('..'+path.sep) || rel==='..' || path.isAbsolute(rel)) throw new Error('The app directory must be inside the project.');
  if (config.roles.some(r=>!r.name)) throw new Error('Give every signed-in role a name.');
  if(new Set(['public',...config.roles.map(r=>r.name.toLowerCase())]).size!==config.roles.length+1) throw new Error('Use a distinct name for each signed-in role. Public is included automatically.');
  return config;
}
function reviewConfig(input) {
  const mode=input.mode ?? 'analysis';
  if(!['analysis','implementation'].includes(mode)) throw new Error('Choose Analysis & recommendations or Full implementation.');
  const value=String(input.sourceUrl??input.previewUrl??input.repoUrl??'').trim();
  if(!value) throw new Error('Enter a GitHub repository or website preview URL.');
  const isGitHub=/^(?:(?:https?:\/\/)?(?:www\.)?github\.com(?:[/:?#]|$)|[\w.-]+\/[\w.-]+\/?$)/i.test(value);
  const repoUrl=isGitHub?normalizeRepoUrl(value):'';
  const url=repoUrl || httpURL(value);
  const name=String(input.name||'').trim() || (repoUrl?new URL(repoUrl).pathname.slice(1):new URL(url).host);
  return {name,mode,pipelineVersion:1,sourceUrl:url,repoUrl,previewUrl:repoUrl?'':url,repo:'',goal:'',audience:'',brand:'',siteType:'inferred',extraUrls:[],roles:[],appDir:'',command:''};
}
export function createRun(input,{requireConnection=false}={}) {
  const config=input.repo && !input.mode && !input.sourceUrl?legacyConfig(input):reviewConfig(input);
  return transaction(()=>{
    const modelConnection=getLlmConnection();
    if(requireConnection && !modelConnection)throw Error('Connect an LLM on this device before starting a review.');
    if(requireConnection && input.provider && input.provider!==modelConnection.provider)
      throw Error('The LLM connection changed. Check the provider shown and start the review again.');
    config.provider=modelConnection?.provider || 'codex';
    const run={id:randomUUID(),name:config.name,config,status:'queued',stage:'discover',nodes:Object.fromEntries(steps.map(s=>[s,{status:'pending'}])),repairs:0};
    if(config.pipelineVersion===1) run.pipeline={startedAt:now(),automaticIds:[],readyAt:[]};
    if(config.mode) run.baselineChoice=config.repoUrl?'local':'supplied';
    db().prepare('INSERT OR REPLACE INTO profiles(repo,name,config) VALUES(?,?,?)').run(config.sourceUrl || config.repo,config.name,JSON.stringify(config));
    event(run.id,'discover','Review queued.'); return save(run);
  });
}
export function context(run) {
  const runDir=path.join(dataDir,'runs',run.id), artifactDir=path.join(runDir,'artifacts');
  mkdirSync(artifactDir,{recursive:true});
  return {...run,runDir,sourceDir:path.join(runDir,'source'),artifactDir,
    artifactUrl:rel=>'/api/artifacts/'+run.id+'/'+rel.replaceAll('\\','/').split('/').map(encodeURIComponent).join('/'),
    log:msg=>event(run.id,run.stage,msg),
    recordTiming:run.config.pipelineVersion===1?({phase,elapsedMs,ok=true,rateLimited=false})=>{
      db().prepare('INSERT INTO stage_timings VALUES(?,?,?,?,?)').run(run.id,phase,Math.max(0,Math.round(elapsedMs)),Number(ok),Number(rateLimited));
    }:undefined};
}
export function acquireWorker(pid) {
  return transaction(()=>{
    const row=db().prepare('SELECT pid,time FROM worker WHERE id=1').get();
    if(row && row.pid!==pid) {
      let alive=true;
      try {process.kill(row.pid,0);} catch {alive=false;}
      if(alive && Date.now()-row.time<90000) return false;
    }
    db().prepare('INSERT OR REPLACE INTO worker(id,pid,time) VALUES(1,?,?)').run(pid,Date.now());
    return true;
  });
}
export function heartbeat(pid) {return db().prepare('UPDATE worker SET time=? WHERE id=1 AND pid=?').run(Date.now(),pid).changes===1;}
export function releaseWorker(pid) { db().prepare('DELETE FROM worker WHERE id=1 AND pid=?').run(pid); }
export function queuedRuns() {
  return db().prepare("SELECT id FROM runs WHERE json_extract(data,'$.status')='queued' ORDER BY updated,id").all().map(r=>r.id);
}
export function recoverInterrupted() {
  for(const {id} of db().prepare("SELECT id FROM runs WHERE json_extract(data,'$.status')='running'").all()) {
    mutate(id,r=>{
      if(r.operation==='push') {
        r.status='complete'; delete r.operation;
        event(id,'delivery','Publish was interrupted. Inspect the destination and confirm the reviewed revision again.');
      } else {
        r.status='queued';
        event(id,r.stage,'Worker restarted. Resuming from the last completed step.');
      }
    });
  }
}

