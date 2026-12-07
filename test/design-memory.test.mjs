import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {PNG} from 'pngjs';
import {initializeMemory,memoryPage,relevantMemory} from '../lib/design-memory.mjs';

const folder=await mkdtemp(path.join(os.tmpdir(),'proofroom-feedback-'));
process.env.PROOFROOM_DATA=folder;
const {db,createRun,getRun,mutate,context}=await import('../lib/store.mjs');
const {applyAction}=await import('../lib/actions.mjs');
after(async()=>{db().close();await rm(folder,{recursive:true,force:true});});
const item={id:'notes',version:'v1',element:'Activity board',kind:'layout-craft',viewport:'mobile',path:'/',
  fix:'Group each note with its artwork.',status:'pending',design:{technique:'compact repeated items'},
  visual:{mobile:'/api/artifacts/test/m.png',desktop:'/api/artifacts/test/d.png'}};
function project(host) {
  const run=createRun({sourceUrl:'https://'+host,mode:'analysis'});
  return mutate(run.id,r=>{r.recommendations=[structuredClone(item)];r.status='analysis_complete';});
}
function decide(run,decision,feedback,shareNote=false,version='v1') {
  return applyAction(run.id,{action:'recommendation',id:item.id,version,decision,feedback,shareNote});
}

test('real decisions teach future designs, isolate projects, survive revisions and respect forgetting',()=>{
  const first=project('alpha.example'),second=project('beta.example'),third=project('gamma.example');
  const learn=(run,finding=item)=>relevantMemory(db(),run,finding);
  assert.equal(learn(first),null);
  assert.throws(()=>decide(first,'approve','never saved',false,'stale'),/changed/);
  decide(first,'approve','Private project phrase');
  decide(first,'approve','Private project phrase');
  assert.equal(memoryPage(db()).decisions,1);
  assert.equal(learn(first).examples[0].note,'Private project phrase');
  assert.equal(learn(third),null);
  decide(first,'keep','Keep this illustration large');
  assert.equal(memoryPage(db()).decisions,1);
  assert.equal(learn(first).examples[0].decision,'keep');
  decide(first,'redesign','Private project phrase');
  mutate(first.id,r=>{
    r.status='analysis_complete';delete r.revisionRequest;
    Object.assign(r.recommendations[0],{version:'v2',conceptStatus:'ready'});
  });
  decide(first,'approve','Now the grouping works',false,'v2');
  decide(second,'approve','Align the existing artwork with each note',true);
  const other=learn(third);
  assert.equal(other.examples.length,0);
  assert.deepEqual(other.sharedNotes.map(x=>x.note),['Align the existing artwork with each note']);
  assert.deepEqual({...other.patterns[0]},{technique:'compact repeated items',approved:2,redesigned:1,kept:0,projects:2});
  assert.doesNotMatch(JSON.stringify(other),/Private project phrase|alpha\.example|beta\.example|Group each note/);
  assert.equal(learn(third,{...item,kind:'usability'}),null);
  assert.equal(learn(third,{...item,viewport:'desktop'}),null);
  const history=memoryPage(db());
  assert.deepEqual(history.outcomes,[{total:3,approve:2,redesign:1,keep:0}]);
  db().prepare('DELETE FROM design_feedback WHERE id=?').run(history.entries[0].id);
  assert.equal(learn(third),null);
  assert.equal(getRun(second.id).recommendations[0].status,'approved');
  assert.equal(getRun(third.id).recommendations[0].status,'pending');
});

test('migration imports only actual historical decisions and does not resurrect forgotten entries',()=>{
  const conn=new DatabaseSync(':memory:');
  try {
    conn.exec('CREATE TABLE runs(data TEXT,updated TEXT)');
    conn.prepare('INSERT INTO runs VALUES(?,?)').run(JSON.stringify({id:'old',config:{sourceUrl:'https://example.org'},
      recommendations:['approved','kept','pending'].map((status,i)=>({...item,id:String(i),status}))}),'2026-01-01');
    initializeMemory(conn);
    assert.deepEqual(memoryPage(conn).entries.map(x=>x.decision),['keep','approve']);
    conn.exec('DELETE FROM design_feedback');
    initializeMemory(conn);
    assert.equal(memoryPage(conn).decisions,0);
  } finally{conn.close();}
});

test('a saved decision reaches a new proposal through the normal designer path and cannot waive the content check',async()=>{
  const {proposeRecommendation}=await import('../lib/bots.mjs');
  const older=project('lesson.example'),next=project('lesson.example');
  decide(older,'keep','Keep each illustration with its note.');
  const ctx=context(next),file='baseline.png';
  await writeFile(path.join(ctx.artifactDir,file),PNG.sync.write(new PNG({width:390,height:200})));
  const capture={screenshot:ctx.artifactUrl(file)};
  ctx.nodes.baseline={result:{pages:[{path:'/',role:'Public',supplied:{desktop:capture,mobile:capture}}]}};
  const finding={...item,kind:'design-pattern',role:'Public'};
  let passed=false;
  const agent=async(_ctx,label,schema,prompt,data)=>{
    if(schema.properties.html) {
      assert.equal(data.reviewMemory.examples[0].decision,'keep');
      assert.match(prompt,/Never infer a reason from a bare vote/);
      assert.match(prompt,/Keep every text string verbatim/);
      return {technique:'group related content',fix:'Keep the illustrated note together.',criterion:'The pair is legible.',rationale:'Proximity keeps the pair readable.',
        html:'<main data-proofroom-concept><p>Note</p></main>',media:[],currentView:{desktop:'first viewport',mobile:'first viewport'},currentAnchor:{desktop:-1,mobile:-1}};
    }
    if(schema.properties.assessment) {
      assert.equal(data.reviewMemory,undefined);
      return {verdict:'ready',assessment:'Reviewed.',content:{issues:passed?[]:['A caption is missing.'],removals:[]}};
    }
    assert.match(label,/Preparing approval/);
    return {fix:'Group the illustration with its note.',criterion:'The note is legible.'};
  };
  const propose=()=>proposeRecommendation(ctx,finding,{},agent,async()=>({status:'not needed',items:[]}));
  await assert.rejects(propose(),/caption is missing/);
  passed=true;
  const draft=await propose();
  assert.equal(draft.design.technique,'group related content');
  assert.equal(draft.design.memorySources.projectDecisions,1);
  assert.equal(getRun(next.id).recommendations[0].status,'pending');
});
