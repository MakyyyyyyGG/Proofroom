import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { appDirectory, command, contained } from './project.mjs';

export async function projectChecks(ctx) {
  const cwd=await appDirectory(ctx);
  let pkg;
  try {pkg=JSON.parse(await readFile(path.join(cwd,'package.json'),'utf8'));}
  catch(error){if(error.code==='ENOENT')return [{name:'Project scripts',status:'not configured',detail:'Static site without a package manifest.'}];throw error;}
  const managerFor=(dir)=>existsSync(path.join(dir,'pnpm-lock.yaml'))?'pnpm':existsSync(path.join(dir,'yarn.lock'))?'yarn':existsSync(path.join(dir,'package-lock.json'))?'npm':null;
  let manager='npm';
  for(let dir=cwd;contained(ctx.sourceDir,dir);dir=path.dirname(dir)) {
    const found=managerFor(dir);if(found){manager=found;break;}
    if(dir===ctx.sourceDir)break;
  }
  const scripts=pkg.scripts||{};
  const names=['build','lint',['typecheck','type-check','check:types'].find(n=>scripts[n])].filter(n=>n && scripts[n]);
  if(!names.length)return [{name:'Project scripts',status:'not configured',detail:'No declared build, lint or type-check script.'}];
  const results=[];
  for(const name of names) {
    ctx.log('Running project check: '+name);
    const isWindows=process.platform==='win32';
    // Manager and script names come from the fixed choices above.
    const binary=isWindows?'cmd.exe':manager;
    const args=isWindows?['/d','/c',manager+'.cmd run '+name]:['run',name];
    try {
      await command(binary,args,{cwd,timeout:240000,env:{CI:'true',NEXT_TELEMETRY_DISABLED:'1',BROWSER:'none'}});
      results.push({name,status:'passed'});
    } catch(error) {
      results.push({name,status:'failed',detail:error.message.replace(/\u001b\[[0-9;]*m/g,'').slice(-1400)});
    }
  }
  return results;
}

