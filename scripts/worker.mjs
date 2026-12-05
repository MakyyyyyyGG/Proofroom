import { setTimeout as delay } from 'node:timers/promises';
import { acquireWorker, heartbeat, queuedRuns, recoverInterrupted, releaseWorker } from '../lib/store.mjs';
import { executeStage } from '../lib/engine.mjs';
import * as browser from '../lib/browser.mjs';
import * as runtime from '../lib/runtime.mjs';
import { projectChecks } from '../lib/project-checks.mjs';

if(!acquireWorker(process.pid)) {console.error('A Proofroom worker is already active.');process.exit(0);}
recoverInterrupted();
const timer=setInterval(()=>{if(!heartbeat(process.pid)) process.exit(1);},4000);
let stopping=false;
process.on('SIGINT',()=>{stopping=true;});
process.on('SIGTERM',()=>{stopping=true;});
try {
  while(!stopping) {
    const [id]=queuedRuns();
    if(id) await executeStage(id,{...browser,...runtime,projectChecks});
    else await delay(500);
  }
} finally {clearInterval(timer); releaseWorker(process.pid);}

