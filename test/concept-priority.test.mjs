import test from 'node:test';
import assert from 'node:assert/strict';
import { auditClassification, bindSharedEvidence, mergeFindings, needsEarlyConcept, publishOriginalPreferred, rankFindings } from '../lib/concept-priority.mjs';

const geometry={layoutEvidence:{regions:[
  {label:'nav',kind:'landmark'},
  {label:'Consultation',kind:'control',width:72,height:20,parent:0}
]}};
const first={role:'Public',path:'/about',viewport:'both',severity:'medium',taskImpact:'friction',conceptStrategy:'single',
  shared:{component:'navigation',anchor:'Consultation',defect:'clipping',effect:'read consultation link',correction:'wrap consultation link'}};
const evidence={role:'Public',desktop:geometry,mobile:geometry};
const make=finding=>({...finding,status:'pending',id:'id'+finding.path,version:'v1'});
test('grouping requires matching visitor context, shared structure, defect, effect and remedy on all affected widths',()=>{
  const item=bindSharedEvidence(first,evidence);
  assert.ok(item.sharedKey);
  const second={...first,path:'/services'};
  const items=mergeFindings([], [item,bindSharedEvidence(second,evidence)],make);
  assert.equal(items.length,1);
  assert.deepEqual(items[0].affectedPaths,['/about','/services']);
  assert.notEqual(items[0].version,'v1');
  const differentSize={layoutEvidence:{regions:[geometry.layoutEvidence.regions[0],{...geometry.layoutEvidence.regions[1],width:55}]}};
  mergeFindings(items,[bindSharedEvidence({...first,path:'/cases'},{...evidence,mobile:differentSize}),
    bindSharedEvidence({...first,path:'/team',shared:{...first.shared,correction:'enlarge tap target'}},evidence),
    bindSharedEvidence({...first,path:'/contact'},{...evidence,mobile:{}})],make);
  assert.equal(items.length,4);
  const approved={...items[0],status:'approved'};
  const expanded=mergeFindings([approved],[bindSharedEvidence({...first,path:'/more'},evidence)],make);
  assert.equal(expanded.length,2);
  assert.deepEqual(approved.affectedPaths,['/about','/services']);
});

test('audit classifies render value separately from urgency and requires a section-specific decision brief',()=>{
  assert.deepEqual(auditClassification.renderValue.enum,['quick-fix','visual-decision']);
  assert.deepEqual(auditClassification.designBrief.required,['decision','preserve','improve','guardrail']);
  assert.equal(auditClassification.remedyFamily.type,'string');
  assert.equal(needsEarlyConcept({renderValue:'quick-fix',taskImpact:'blocking'}),false);
  assert.equal(needsEarlyConcept({renderValue:'visual-decision',taskImpact:'friction'}),true);
});

test('similar findings favor the homepage and observed navigation routes in the same visitor role',()=>{
  const base={taskImpact:'friction',severity:'medium',role:'Public'};
  const pages=[{role:'Public',path:'/care',navigationOrder:1},{role:'Member',path:'/settings',navigationOrder:0}];
  const items=['/settings','/care','/'].map(path=>({...base,path}));
  const important={...base,path:'/urgent',taskImpact:'blocking'};
  assert.deepEqual(rankFindings([...items,important],pages).map(item=>item.path),['/urgent','/','/care','/settings']);
});

test('an original-preferred decision requires an assessment at both widths',()=>{
  const item={version:'v1',status:'pending'};
  assert.equal(publishOriginalPreferred(item,{}),false);
  assert.throws(()=>publishOriginalPreferred(item,{originalPreferred:{assessment:'Legible',desktop:'Clear',mobile:' '}}),/both viewport sizes/);
  assert.deepEqual(item,{version:'v1',status:'pending'});
});

test('an automatic first render can learn of other affected routes while a requested redesign retains its reviewed scope',()=>{
  const finding=bindSharedEvidence(first,evidence);
  const started={...make(finding),affectedPaths:['/about'],conceptStatus:'rendering'};
  const next={...finding,path:'/cases'};
  assert.equal(mergeFindings([started],[next],make).length,1);
  assert.equal(started.version,'v1');
  assert.deepEqual(started.affectedPaths,['/about','/cases']);
  const requested={...started,conceptRequest:{version:'v1'}};
  assert.equal(mergeFindings([requested],[{...finding,path:'/practice'}],make).length,2);
});

test('task blockers outrank polish, and equal-impact findings favor the issue affecting more pages',()=>{
  const polish={severity:'high',taskImpact:'polish'}, blocker={severity:'medium',taskImpact:'blocking'};
  const smaller={severity:'high',taskImpact:'friction',affectedPaths:['/']};
  const larger={...smaller,affectedPaths:['/','/team']};
  assert.deepEqual(rankFindings([polish,smaller,larger,blocker]),[blocker,larger,smaller,polish]);
  const pattern={...smaller,patternName:'Equal-weight service cards'};
  assert.deepEqual(rankFindings([smaller,pattern,larger,blocker]),[blocker,larger,pattern,smaller]);
  assert.equal(needsEarlyConcept(polish),false);
  assert.equal(needsEarlyConcept(blocker),true);
});
