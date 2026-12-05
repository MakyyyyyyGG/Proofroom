import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { projectChecks } from '../lib/project-checks.mjs';

test('configured frontend scripts report actual outcomes inside the selected app',async()=>{
  const sourceDir=await mkdtemp(path.join(tmpdir(),'proofroom-checks-'));
  try {
    const app=path.join(sourceDir,'web');await mkdir(app);
    await writeFile(path.join(app,'package.json'),JSON.stringify({private:true,scripts:{
      build:'node -e "process.exit(0)"',lint:'node -e "console.error(\'Fixture lint error\');process.exit(1)"'
    }}));
    const results=await projectChecks({sourceDir,config:{appDir:'web'},log:()=>{}});
    assert.deepEqual(results.map(c=>[c.name,c.status]),[['build','passed'],['lint','failed']]);
    assert.match(results[1].detail,/Fixture lint error/);
  } finally {await rm(sourceDir,{recursive:true,force:true});}
});

