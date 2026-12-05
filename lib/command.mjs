import { spawn } from 'node:child_process';

export function command(binary, args, {cwd,input,timeout=60000,env={},maxBytes=24*1024*1024,onLine} = {}) {
  return new Promise((resolve,reject) => {
    const child = spawn(binary, args, {cwd,env:{...process.env,...env},windowsHide:true,shell:false,stdio:'pipe'});
    let out='', err='', tail='', failure;
    const stop = reason => { failure = new Error(reason); child.kill(); };
    const timer = setTimeout(() => stop(binary + ' timed out.'),timeout);
    child.stdout.setEncoding('utf8').on('data',chunk=>{
      out += chunk;
      if(out.length>maxBytes) stop(binary+' produced too much output.');
      if(onLine) {
        tail += chunk;
        const lines = tail.split('\n');
        tail = lines.pop();
        for(const line of lines) onLine(line);
      }
    });
    child.stderr.setEncoding('utf8').on('data',chunk=>{ err=(err+chunk).slice(-20000); });
    child.on('error',error=>{clearTimeout(timer);reject(error);});
    child.on('close',code=>{
      clearTimeout(timer);
      if(onLine && tail) onLine(tail);
      if(failure) return reject(failure);
      if(code!==0) return reject(new Error((err.trim() || out.trim() || binary+' exited with code '+code).slice(-2500)));
      resolve(out);
    });
    child.stdin.on('error',()=>{});
    child.stdin.end(input);
  });
}
