import { createServer } from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { stat, realpath } from 'node:fs/promises';
import { createReadStream, existsSync } from 'node:fs';
import path from 'node:path';
import { contained, jsonFile, sleep } from './project.mjs';

const meta=await jsonFile(process.argv[2]);
const {cwd,sourceDir,port,control,token}=meta, host='127.0.0.1';
const env={...process.env,PORT:String(port),HOST:host,HOSTNAME:host,BROWSER:'none',NEXT_TELEMETRY_DISABLED:'1',CI:'true'};
let child,ready=false,stopping=false;
function stopChild() {
  if(stopping)return;
  stopping=true;
  if(child?.pid && child.exitCode===null) {
    if(process.platform==='win32') spawnSync('taskkill.exe',['/pid',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore',timeout:8000});
    else {try {process.kill(-child.pid,'SIGTERM');} catch { child.kill(); }}
  }
}
function stop(code=0) {
  stopChild();
  process.exit(code);
}
process.on('SIGTERM',()=>stop()); process.on('SIGINT',()=>stop());
function start(exe,args,where=cwd) {
  child=spawn(exe,args,{cwd:where,env,windowsHide:true,stdio:'inherit',detached:process.platform!=='win32'});
  child.on('error',error=>{console.error(error.message);stop(1);});
  return child;
}
const service=createServer((req,res)=>{
  if(req.headers['x-proofroom-token']!==token){res.writeHead(403).end();return;}
  if(req.method==='POST' && req.url==='/stop'){stopChild();res.end('Stopped',()=>process.exit(0));return;}
  if(req.method==='GET' && req.url==='/health'){res.writeHead(ready?200:503).end(token);return;}
  res.writeHead(404).end();
});
service.on('error',error=>{console.error(error.message);stop(1);});
service.listen(control,host);
const mime={'.html':'text/html; charset=utf-8','.htm':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript','.mjs':'text/javascript','.json':'application/json','.svg':'image/svg+xml','.png':'image/png','.webp':'image/webp','.gif':'image/gif','.jpg':'image/jpeg','.jpeg':'image/jpeg','.ico':'image/x-icon','.woff2':'font/woff2','.woff':'font/woff','.xml':'application/xml','.txt':'text/plain','.mp4':'video/mp4','.avif':'image/avif'};
async function serveStatic(req,res) {
  try {
    if(!['GET','HEAD'].includes(req.method)){res.writeHead(405).end();return;}
    const pathname=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
    if(pathname.includes('\\') || pathname.includes('\0') || pathname.split('/').some(p=>p.startsWith('.') || p==='node_modules')) throw Error();
    const target=path.resolve(cwd,'.'+pathname);
    for(const file of [target,path.join(target,'index.html'),target+'.html']) {
      const resolved=await realpath(file).catch(()=>null);
      if(!resolved || !contained(cwd,resolved) || path.relative(cwd,resolved).split(path.sep).some(p=>p.startsWith('.') || p==='node_modules') || !(await stat(resolved)).isFile()) continue;
      res.writeHead(200,{'Content-Type':mime[path.extname(file)] || 'application/octet-stream','Cache-Control':'no-store'});
      if(req.method==='HEAD') res.end(); else createReadStream(resolved).on('error',()=>res.destroy()).pipe(res);
      return;
    }
  } catch {}
  res.writeHead(404).end('Not found');
}
function npmCommand(manager,args) {
  if(manager==='npm') {
    const script=path.join(path.dirname(process.execPath),'node_modules','npm','bin','npm-cli.js');
    if(existsSync(script)) return [process.execPath,[script,...args]];
  }
  if(process.platform==='win32') {
    // Only fixed package-manager commands and the numeric listening port reach this shell.
    return [process.env.ComSpec || 'cmd.exe',['/d','/s','/c',[manager,...args].join(' ')]];
  }
  return [manager,args];
}
async function launch() {
  const manifest=await jsonFile(path.join(cwd,'package.json'),{});
  const deps={...manifest.dependencies,...manifest.devDependencies}, framework=deps.next?'next':deps.vite?'vite':null;
  if(!meta.command && !framework) {
    if(!existsSync(path.join(cwd,'index.html')) && !existsSync(path.join(cwd,'index.htm'))) throw new Error('Set an app directory containing index.html or supply a startup command, e.g. npm run dev -- --port {port}.');
    const site=createServer(serveStatic);
    await new Promise((ok,no)=>{site.on('error',no);site.listen(port,host,ok);});
    ready=true; return;
  }
  let installRoot=cwd;
  for(let dir=cwd;contained(sourceDir,dir);dir=path.dirname(dir)) {
    if(['pnpm-lock.yaml','yarn.lock','package-lock.json'].some(name=>existsSync(path.join(dir,name)))) {installRoot=dir;break;}
    if(dir===sourceDir)break;
  }
  const manager=existsSync(path.join(installRoot,'pnpm-lock.yaml'))?'pnpm':existsSync(path.join(installRoot,'yarn.lock'))?'yarn':'npm';
  if(Object.keys(deps).length && !existsSync(path.join(installRoot,'node_modules')) && !existsSync(path.join(cwd,'node_modules'))) {
    const locked=existsSync(path.join(installRoot,'package-lock.json'));
    let args;
    if(manager==='npm') args=locked?['ci','--no-audit','--no-fund']:['install','--no-package-lock','--no-audit','--no-fund'];
    else if(manager==='pnpm') args=['install','--frozen-lockfile'];
    else args=['install','--frozen-lockfile'];
    const [exe,argv]=npmCommand(manager,args),install=start(exe,argv,installRoot);
    await new Promise((ok,no)=>install.on('exit',code=>code===0?ok():no(Error('Dependency installation failed for '+manager+'.'))));
  }
  let live;
  if(meta.command) {
    const text=meta.command.replaceAll('{port}',String(port));
    live=process.platform==='win32'?start('powershell.exe',['-NoProfile','-NonInteractive','-Command',text]):start('/bin/sh',['-c',text]);
  } else {
    const name=framework==='next'?'next/dist/bin/next':'vite/bin/vite.js';
    let entry;
    for(let dir=cwd;contained(sourceDir,dir);dir=path.dirname(dir)) {
      const candidate=path.join(dir,'node_modules',name);
      if(existsSync(candidate)){entry=candidate;break;}
      if(dir===sourceDir)break;
    }
    if(!entry) throw Error('Framework executable unavailable. Set a custom startup command.');
    live=start(process.execPath,framework==='next'?[entry,'dev','--hostname',host,'--port',String(port)]:[entry,'--host',host,'--port',String(port),'--strictPort']);
  }
  live.on('exit',code=>{if(!stopping)stop(code || 0);});
  const deadline=Date.now()+4*60000;
  while(Date.now()<deadline && live.exitCode===null) {
    try {
      const res=await fetch('http://'+host+':'+port+'/',{method:'HEAD',signal:AbortSignal.timeout(5500),redirect:'manual'});
      if(res.status<500){ready=true;return;}
    } catch {}
    await sleep(400);
  }
  throw Error('Startup command must serve HTTP on 127.0.0.1:'+port+' using PORT or {port}.');
}
launch().catch(error=>{console.error(error.message);stop(1);});
