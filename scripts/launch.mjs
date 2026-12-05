import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const require=createRequire(import.meta.url);
const dev=process.argv.includes('--dev');
const port=process.env.PROOFROOM_PORT||'4317';
const children=[];
function start(args) {
  const child=spawn(process.execPath,args,{cwd:root,stdio:'inherit',windowsHide:true,env:{...process.env,NEXT_TELEMETRY_DISABLED:'1'}});
  children.push(child);return child;
}
const worker=start(['scripts/worker.mjs']);
const web=start([require.resolve('next/dist/bin/next'),dev?'dev':'start','-H','127.0.0.1','-p',port]);
let stopping=false;
function stop(code) {
  if(stopping)return;stopping=true;
  for(const child of children) if(child.exitCode===null) child.kill();
  process.exit(code);
}
process.on('SIGINT',()=>stop(0));process.on('SIGTERM',()=>stop(0));
web.on('exit',code=>stop(code||0));
worker.on('exit',code=>{if(code && !stopping){console.error('Worker exited with code '+code);stop(code);}});

