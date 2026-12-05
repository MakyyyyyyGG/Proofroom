import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { open, mkdir, readFile, writeFile, rename, rm, realpath, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
import { normalizeRepoUrl } from './source-url.mjs';
import { command } from './command.mjs';
export { command };

const hostScript = fileURLToPath(new URL('./preview-host.mjs', import.meta.url));
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
export const digest = text => createHash('sha256').update(text).digest('hex');
export async function jsonFile(file, fallback) {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT' && arguments.length === 2) return fallback; throw e; }
}
export async function saveJSON(file, value) {
  await mkdir(path.dirname(file), {recursive:true});
  const temp = file + '.' + randomUUID() + '.tmp';
  await writeFile(temp, JSON.stringify(value));
  await rename(temp, file);
}
export function contained(base, candidate) {
  const relative = path.relative(path.resolve(base), path.resolve(candidate));
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}
const git = (dir,args,opts={})=>command('git',['-c','core.quotepath=false','-c','core.hooksPath='+path.join(dir,'.git','proofroom-empty-hooks'),...args],{cwd:dir,...opts,env:{GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'Never',...opts.env}});
const infoPath = ctx => path.join(ctx.runDir,'checkout.json');
const hostPath = ctx => path.join(ctx.runDir,'preview-host.json');
const cleanLine = text => text.trim();
async function checkoutOrigin(ctx) {
  const github=normalizeRepoUrl(ctx.config.repoUrl);
  if(github)return {original:github,github};
  if(!ctx.config.repo) throw Error('Attach a GitHub repository before starting implementation.');
  return {original:await realpath(ctx.config.repo),github:''};
}
async function ensureOwned(ctx) {
  const root=await realpath(ctx.runDir),source=await realpath(ctx.sourceDir),{original,github}=await checkoutOrigin(ctx);
  if(!contained(root,source) || source===root || (!github && (contained(original,source) || contained(source,original)))) throw new Error('The review checkout must be separate from the original repository.');
  const info = await jsonFile(infoPath(ctx));
  if(info.original !== original || info.id !== ctx.id || !/^[a-f0-9]{40,64}$/i.test(info.base)) throw new Error('This checkout does not belong to the review.');
  return info;
}
async function remoteFor(original) {
  let remote;
  try { remote=(await git(original,['remote','get-url','--push','origin'])).trim(); }
  catch { return ''; }
  if(!remote || remote.startsWith('-') || remote.includes('\n') || remote.includes('\r') || remote.includes('::')) throw new Error('Unsupported Git remote. Configure a standard origin push URL.');
  if(/^[a-z][a-z0-9+.-]*:\/\//i.test(remote)) {
    const url=new URL(remote);
    if(!['https:','http:','ssh:','file:','git:'].includes(url.protocol)) throw new Error('Unsupported origin protocol.');
    if(url.password || (['https:','http:'].includes(url.protocol) && url.username) || url.search || url.hash) throw new Error('Use the Git credential manager for this origin instead of an embedded credential.');
  } else if(path.isAbsolute(remote) || !/^(?:[\w.-]+@)?[\w.-]+:.+/.test(remote)) remote=path.resolve(original,remote);
  return remote;
}
export async function prepareSource(ctx) {
  const {original,github}=await checkoutOrigin(ctx);
  await mkdir(ctx.runDir,{recursive:true});
  const dest=path.resolve(ctx.sourceDir), runRoot=await realpath(ctx.runDir);
  if(!contained(runRoot,dest) || dest===runRoot || (!github && (contained(original,dest) || contained(dest,original)))) throw new Error('Select a repository outside the review data folder.');
  const existing=await jsonFile(infoPath(ctx),null);
  if(existing && (existing.id!==ctx.id || existing.original!==original)) throw new Error('This checkout does not belong to the selected repository.');
  if(existing && await stat(dest).catch(()=>false)) { await ensureOwned(ctx); return {...existing,sourceDir:dest}; }
  let base=existing?.base || (!github && cleanLine(await git(original,['rev-parse','--verify','HEAD^{commit}'])));
  const stage=path.join(runRoot,'checkout-'+randomUUID());
  try {
    try {
      await git(runRoot,['clone','--no-local','--no-checkout',...(github?['--depth','1','--single-branch']:[]),'--',original,stage],{timeout:300000});
      if(github && base) await git(stage,['fetch','--depth','1','origin',base],{timeout:300000});
    } catch(error) {
      if(!github)throw error;
      throw Error('Git could not read '+github+'. Check the URL, network, and read access. For private repositories, sign in through Git Credential Manager on this PC and retry.');
    }
    if(!base) base=cleanLine(await git(stage,['rev-parse','--verify','HEAD^{commit}']));
    const defaultBranch=github ? cleanLine(await git(stage,['symbolic-ref','--short','HEAD'])) : '';
    await git(stage,['checkout','--detach',base]);
    await git(stage,['remote','remove','origin']);
    await mkdir(path.join(stage,'.git','proofroom-empty-hooks'),{recursive:true});
    const exclude=path.join(stage,'.git','info','exclude');
    const fd=await open(exclude,'a');
    try {await fd.write('\nnode_modules/\n.next/\n.turbo/\n.vite/\ncoverage/\n.env\n.env.*\n');} finally {await fd.close();}
    const info={id:ctx.id,base,original,...(github?{repoUrl:github,defaultBranch}:{})};
    await saveJSON(infoPath(ctx),info);
    await rename(stage,dest);
    return {...info,sourceDir:dest};
  } finally { if(contained(runRoot,stage)) await rm(stage,{recursive:true,force:true}).catch(()=>{}); }
}
export async function appDirectory(ctx) {
  const source=await realpath(ctx.sourceDir), cwd=await realpath(path.resolve(source,ctx.config.appDir || '.'));
  if(!contained(source,cwd)) throw new Error('App directory must be inside the review copy.');
  return cwd;
}
export async function listSources(ctx) {
  const list=(await git(ctx.sourceDir,['ls-files','-co','--exclude-standard','-z'])).split('\0').filter(Boolean);
  const scope=await frontendScope(ctx), names=[];
  for(const name of new Set(list)) {
    if(!inFrontendScope(name,scope))continue;
    const actual=await realpath(path.join(ctx.sourceDir,name)).catch(()=>null);
    if(!actual || !contained(ctx.sourceDir,actual))continue;
    const info=await stat(actual);
    if(info.isFile() && info.size<=1024*1024 && frontendContent(await readFile(actual,'utf8')))names.push(name);
  }
  return names;
}
export function frontendFile(rel) {
  return typeof rel==='string' && !rel.includes('\\') && !rel.split('/').some(p=>!p || p==='..' || p==='.' || p.startsWith('.')) && !path.isAbsolute(rel) && !/[:\x00-\x1f]/.test(rel) &&
    !/(?:^|\/)(?:node_modules|dist|build|coverage|vendor|api|migrations|backend|secrets?|credentials?|scripts|server|server-only|db|database|auth|actions|prisma|infrastructure|workers|cloud-functions)(?:\/|$)/i.test(rel) &&
    !/(?:^|\/)(?:route|middleware|proxy|next-env|vite-env|vite\.config|next\.config|postcss\.config|webpack\.config|server|db|database|auth|refunds?|payments?|sessions?)\.[^/]+$/i.test(rel) &&
    !/(?:\.server\.|(?:^|\/)(?:server[-_.]|serverOnly|server[A-Z][a-z]))[^/]*$/.test(rel) &&
    (/\.(?:[cm]?[jt]sx?|css|scss|sass|less|html?|mdx|svelte|vue|astro|svg)$/i.test(rel) || /(?:^|\/)(?:messages|locales|translations|content|i18n|data)\/.+\.(?:md|json)$/i.test(rel));
}
export function frontendContent(text) {
  if(text===null)return true;
  return !/(?:^|[;{}\s])["']use server["'](?=\s*(?:;|$|\/\/|\/\*|}))/m.test(text) &&
    !/(?:from\s*|import\s*(?:\(\s*)?|require\(\s*)['"][^'"\n]*(?:\/(?:server-only|server|db|database|prisma)\/|\/(?:server-only|db|database)(?:\.[mc]?[jt]s)?['"])/i.test(text) &&
    !/(?:from\s*|import\s*(?:\(\s*)?|require\(\s*)['"](?:server-only|next\/(?:headers|server)|node:(?:fs|child_process|http|net|tls|crypto)|(?:@prisma\/client|drizzle-orm|mysql2?|pg|mongoose|bcrypt|stripe|fs|child_process)(?:\/|['"]))/i.test(text) &&
    !/process\.env\.(?!(?:NEXT_PUBLIC_|VITE_|PUBLIC_|NODE_ENV\b))[A-Z][A-Z0-9_]*/.test(text);
}
export function inFrontendScope(name,scope) {
  if(!frontendFile(name))return false;
  if(scope.shared.some(root=>name.startsWith(root+'/')))return true;
  if(scope.application)return name.startsWith(scope.application+'/');
  return !/^(?:apps|packages|services|libs)\//i.test(name);
}
export async function frontendScope(ctx) {
  if(ctx.frontendScope)return ctx.frontendScope;
  const root=await realpath(ctx.sourceDir),app=await appDirectory(ctx),application=path.relative(root,app).split(path.sep).join('/');
  const scope={application,shared:[]};
  const {base}=await jsonFile(infoPath(ctx));
  // Only a shipped import from the original checkout can admit a shared UI package.
  for(const collection of ['packages','libs']){
    const children=await readdir(path.join(root,collection),{withFileTypes:true}).catch(()=>[]);
    for(const entry of children) {
      if(!entry.isDirectory() || !/^(ui|ui-kit|design-system|components)$/.test(entry.name))continue;
      const folder=collection+'/'+entry.name;
      let manifest;
      try{manifest=JSON.parse(await git(root,['show',base+':'+folder+'/package.json']));}catch{continue;}
      if(typeof manifest.name!=='string' || !manifest.name)continue;
      let hits;
      try{hits=await git(root,['grep','-I','-F','-e',manifest.name,'-e',folder,base,'--',application || '.']);}catch{continue;}
      const imported=hits.split('\n').some(line=>{
        const colon=line.indexOf(':',base.length+1),name=line.slice(base.length+1,colon);
        if(colon===-1 || !inFrontendScope(name,{application,shared:[]}))return false;
        for(const m of line.slice(colon+1).matchAll(/(?:\bfrom\s*|\bimport\s*(?:\(\s*)?|\brequire\(\s*)["']([^"']+)["']/g)){
          if(m[1]===manifest.name || m[1].startsWith(manifest.name+'/'))return true;
          if(m[1].startsWith('.') && contained(path.join(root,folder),path.resolve(root,path.dirname(name),m[1])))return true;
        }
        return false;
      });
      if(imported)scope.shared.push(folder);
    }
  }
  ctx.frontendScope=scope;
  return scope;
}
export async function resetSource(ctx) {
  const {base}=await ensureOwned(ctx);
  await stopPreview(ctx);
  await git(ctx.sourceDir,['reset','--hard',base]);
  await git(ctx.sourceDir,['clean','-fd']);
  await rm(path.join(ctx.runDir,'implementation-transaction.json'),{force:true});
  await rm(path.join(ctx.runDir,'frontend-edits.json'),{force:true});
  await rm(path.join(ctx.runDir,'frozen.json'),{force:true});
}
async function hostStatus(meta) {
  if(!meta?.control || !meta?.token || !Number.isInteger(meta.port)) return 'missing';
  try {
    const res=await fetch('http://127.0.0.1:'+meta.control+'/health',{headers:{'x-proofroom-token':meta.token},signal:AbortSignal.timeout(1000)});
    return (await res.text())===meta.token ? (res.ok?'ready':'starting') : 'missing';
  } catch {return 'missing';}
}
export async function stopPreview(ctx) {
  const meta=await jsonFile(hostPath(ctx),null);
  if(await hostStatus(meta)!=='missing') await fetch('http://127.0.0.1:'+meta.control+'/stop',{method:'POST',headers:{'x-proofroom-token':meta.token},signal:AbortSignal.timeout(5000)}).catch(()=>{});
  await rm(hostPath(ctx),{force:true});
}
async function freePort() {
  const sock=net.createServer();
  await new Promise((ok,no)=>{sock.once('error',no);sock.listen(0,'127.0.0.1',ok);});
  const port=sock.address().port;
  await new Promise(ok=>sock.close(ok));
  return port;
}
const starts=new Map();
export async function startPreview(ctx) {
  if(starts.has(ctx.runDir)) return starts.get(ctx.runDir);
  const pending=openPreview(ctx).finally(()=>starts.delete(ctx.runDir));
  starts.set(ctx.runDir,pending);
  return pending;
}
async function openPreview(ctx) {
  await ensureOwned(ctx);
  const old=await jsonFile(hostPath(ctx),null);
  if(old){
    const deadline=(old.started || Date.now())+6*60000;
    let status=await hostStatus(old);
    while(status==='starting' || (status==='missing' && Date.now()-old.started<2000)){
      if(Date.now()>deadline){await stopPreview(ctx);break;}
      await sleep(350);status=await hostStatus(old);
    }
    if(status==='ready')return 'http://127.0.0.1:'+old.port;
  }
  const cwd=await appDirectory(ctx), port=await freePort();
  let control=await freePort(); while(control===port) control=await freePort();
  const meta={cwd,sourceDir:ctx.sourceDir,port,control,token:randomUUID(),command:ctx.config.command || '',started:Date.now()};
  const logFile=path.join(ctx.runDir,'preview.log'),fd=await open(logFile,'w');
  await saveJSON(hostPath(ctx),meta);
  let child;
  try {
    child=spawn(process.execPath,[hostScript,hostPath(ctx)],{detached:true,windowsHide:true,stdio:['ignore',fd.fd,fd.fd]});
    await new Promise((ok,no)=>{child.once('spawn',ok);child.once('error',no);});
    child.unref();
  } finally {await fd.close();}
  const deadline=Date.now()+6*60000;
  while(Date.now()<deadline) {
    if(await hostStatus(meta)==='ready') return 'http://127.0.0.1:'+port;
    if(child.exitCode!==null || child.signalCode) break;
    await sleep(350);
  }
  await stopPreview(ctx);
  const log=(await readFile(logFile,'utf8').catch(()=>'' )).slice(-2400);
  throw new Error('Local preview did not start. Check the app directory and startup command. '+log);
}
export async function freezeRevision(ctx) {
  const {base}=await ensureOwned(ctx);
  const scope=await frontendScope(ctx);
  const edited=await jsonFile(path.join(ctx.runDir,'frontend-edits.json'),{});
  for(const [name,hash] of Object.entries(edited)) {
    if(!inFrontendScope(name,scope)) throw Error('Unexpected path outside the selected frontend in review manifest: '+name);
    const actual=await realpath(path.join(ctx.sourceDir,name));
    if(!contained(ctx.sourceDir,actual))throw Error('Frontend path escapes the checkout.');
    const text=await readFile(actual,'utf8');
    const atBase=await git(ctx.sourceDir,['show',base+':'+name]).catch(()=>null);
    if(!frontendContent(atBase) || !frontendContent(text))throw Error('Server-only code cannot be published by a frontend review: '+name);
    if(digest(text)!==hash) throw Error('Reviewed source changed before QA: '+name);
  }
  // Dependencies, dev-server output and local configuration never enter the index.
  const approved=Object.keys(edited);
  for(let start=0;start<approved.length;start+=100) await git(ctx.sourceDir,['--literal-pathspecs','add','--',...approved.slice(start,start+100)]);
  const unexpected=(await git(ctx.sourceDir,['diff','--cached','--name-only','-z',base,'--'])).split('\0').filter(f=>f && !Object.hasOwn(edited,f));
  if(unexpected.length) throw Error('The checkout index contains unreviewed changes: '+unexpected.join(', '));
  const staged=await git(ctx.sourceDir,['diff','--cached','--name-only','HEAD','--']);
  if(staged.trim()) await git(ctx.sourceDir,['-c','user.name=Proofroom','-c','user.email=proofroom@localhost','-c','commit.gpgSign=false','commit','-m','Apply reviewed frontend redesign']);
  const revision=cleanLine(await git(ctx.sourceDir,['rev-parse','HEAD']));
  await saveJSON(path.join(ctx.runDir,'frozen.json'),{revision,base});
  return {revision};
}
export async function getDiff(ctx) {
  const {base,original,repoUrl}=await ensureOwned(ctx);
  const {revision}=await jsonFile(path.join(ctx.runDir,'frozen.json'));
  const head=cleanLine(await git(ctx.sourceDir,['rev-parse','HEAD']));
  const changed=(await git(ctx.sourceDir,['diff','--name-only','-z','HEAD','--'])).split('\0').filter(frontendFile);
  const added=(await git(ctx.sourceDir,['ls-files','--others','--exclude-standard','-z'])).split('\0').filter(frontendFile);
  if(revision!==head || changed.length || added.length) throw new Error('The local frontend changed after QA. Rerun QA to review this revision.');
  const branch='redesign/'+ctx.id;
  await git(ctx.sourceDir,['check-ref-format','--branch',branch]);
  const diff=await git(ctx.sourceDir,['diff','--no-ext-diff','--no-textconv',base,revision,'--']);
  return {revision,branch,diff,remote:repoUrl || await remoteFor(original)};
}
export async function pushRevision(ctx,revision) {
  const state=await getDiff(ctx);
  if(ctx.expectedRemote!==undefined && ctx.expectedRemote!==state.remote) throw new Error('The origin changed. Inspect the destination again.');
  if(!state.remote) throw new Error('The original repository has no origin push URL.');
  if(!revision || revision!==state.revision) throw new Error('The reviewed revision changed. Inspect the diff again.');
  const ref='refs/heads/'+state.branch;
  if(ctx.config.repoUrl) {
    const destination=normalizeRepoUrl(ctx.config.repoUrl);
    const config=await git(ctx.sourceDir,['config','--null','--get-regexp','^url\\..*\\.(insteadof|pushinsteadof)$']).catch(error=>{
      if(error.message==='git exited with code 1')return '';
      throw error;
    });
    const effective={};
    for(const line of config.split('\0').filter(Boolean)) {
      const eol=line.indexOf('\n'),key=line.slice(0,eol),prefix=line.slice(eol+1),dot=key.lastIndexOf('.'),kind=key.slice(dot+1);
      if(destination.startsWith(prefix) && (!effective[kind] || prefix.length>effective[kind].prefix.length)) effective[kind]={prefix,url:key.slice(4,dot)+destination.slice(prefix.length)};
    }
    // Check URLs for both ls-remote and push. Git uses the longest matching rewrite.
    for(const resolved of [state.remote,...Object.values(effective).map(r=>r.url)]) {
      const ssh=/^(?:git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+)\/?$/i.exec(resolved);
      let normalized;
      try {normalized=normalizeRepoUrl(ssh?ssh[1]:resolved);} catch {}
      if(!normalized || normalized.toLowerCase()!==destination.toLowerCase()) throw Error('Git resolves the push to a different repository. Review your Git URL rewrite settings.');
    }
  }
  const old=(await git(ctx.sourceDir,['ls-remote','--heads',state.remote,ref])).trim().split(/\s/)[0];
  if(old && old!==revision) throw new Error('The redesign branch already exists at another revision. Nothing was pushed.');
  // Empty expected object ID makes creation atomic even if another writer races ls-remote.
  if(!old) await git(ctx.sourceDir,['push','--force-with-lease='+ref+':',state.remote,revision+':'+ref],{timeout:180000});
  const match=state.remote.match(/^(?:https:\/\/|git@)(github\.com)[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?$/i);
  return {revision,branch:state.branch,remote:state.remote,...(match?{branchUrl:'https://'+match[1]+'/'+match[2]+'/'+match[3]+'/tree/'+state.branch}:{})};
}
