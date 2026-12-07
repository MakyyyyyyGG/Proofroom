import { randomUUID } from 'node:crypto';
import { context, event, getRun, mutate, steps } from './store.mjs';
import { decidedScope, finishDecisions, proposeItems, recommendationsFrom, scopedContext, verifyScope } from './recommendations.mjs';
import { hasVisualPreview } from './visual-preview.mjs';
import { auditAndStream, finishConceptQueue } from './review-pipeline.mjs';

function next(run,key) {run.stage=key;run.status='queued';}
function storeResult(run,key,result) {run.nodes[key]={status:'done',result};}
function resumeDeliveredReport(run) {
  run.nodes.design.status='done';
  run.stage='delivery';
  run.status=run.returnStatus;
  delete run.returnStatus; delete run.operation; delete run.revisionRequest;
}
function approved(run) {
  if(!run.approval || run.approval.version!==run.nodes.design.result?.version) throw new Error('The redesign does not have a current approval.');
  return run.config.mode?verifyScope(run):null;
}
function blockers(value) {
  if (Array.isArray(value)) return value.length;
  return value ? 1 : 0;
}
export async function executeStage(id,tools) {
  const run=mutate(id,r=>{
    if(r.status!=='queued') throw new Error('Review is not queued.');
    r.status='running';
    r.nodes[r.stage]={...r.nodes[r.stage],status:'running'};
  });
  const key=run.stage, mode=run.config.mode;
  let ctx=context(run);
  try {
    event(id,key,'Started '+key+'.');
    if(mode==='analysis' && !['discover','baseline','audit','design'].includes(key))
      throw Error('This review is analysis only.');
    if(['implement','qa','delivery'].includes(key)) {
      const selected=approved(run);
      if(selected) ctx=scopedContext(ctx,selected);
    }
    if(run.resetBefore) {
      await tools.resetSource(ctx);
      mutate(id,r=>{delete r.resetBefore;});
    }
    const hasSource=!!(run.config.repoUrl || run.config.repo);
    const attaching=key==='baseline' && run.operation==='attach_source';
    if(hasSource && (key==='discover' || attaching)) await tools.prepareSource(ctx);
    if(hasSource && ['discover','baseline','qa'].includes(key)) {
      ctx.localUrl=await tools.startPreview(ctx);
      if(!ctx.config.previewUrl) ctx.config={...ctx.config,previewUrl:ctx.localUrl};
    }
    if(attaching) {
      const discovery=await tools.discover(ctx);
      ctx.nodes.discover={status:'done',result:discovery};
      mutate(id,r=>storeResult(r,'discover',discovery));
    }
    let result;
    switch(key) {
      case 'discover': result=await tools.discover(ctx);break;
      case 'baseline': result=await tools.captureBaseline(ctx);break;
      case 'audit':
        result=run.config.pipelineVersion===1?await auditAndStream(run,ctx,tools):await tools.runAudit(ctx);
        break;
      case 'design': {
        if(run.config.pipelineVersion===1 && !run.revisionRequest) {result=await finishConceptQueue(run,tools);break;}
        if(mode) {result=await proposeItems(run,ctx,tools);break;}
        result=await tools.runDesign(ctx);
        result={...result,version:result.version || randomUUID()};break;
      }
      case 'approval': {
        const selected=decidedScope(run);
        result=await tools.assembleApprovedDesign(scopedContext(ctx,selected),selected);
        if(!result?.version || result.scope!=='items') throw Error('Could not assemble the individually approved designs.');
        break;
      }
      case 'implement': result=await tools.runImplementation(ctx);break;
      case 'qa': {
        const {revision}=await tools.freezeRevision(ctx);
        const measurement=await tools.measureQA(ctx);
        if(tools.projectChecks) {
          measurement.projectChecks=await tools.projectChecks(ctx);
          for(const check of measurement.projectChecks.filter(c=>c.status==='failed')) {
            measurement.issues.push({type:'project check',name:check.name,reason:check.detail});
          }
        }
        const review=await tools.runReviewer({...ctx,measurement});
        result={measurement,review,repairs:run.repairs,revision};
        break;
      }
      case 'delivery': {
        if(run.operation==='push') {
          const push=await tools.pushRevision(ctx,run.requestedRevision);
          result={...run.nodes.delivery.result,push};
        } else {
          const previewUrl=await tools.startPreview(ctx);
          if(run.operation==='preview') result={...run.nodes.delivery.result,previewUrl};
          else {
            const {revision}=await tools.getDiff(ctx);
            if(revision!==run.nodes.qa.result?.revision) throw new Error('The reviewed source changed. Rerun Independent QA.');
            result={revision,branch:'redesign/'+id,previewUrl};
          }
        }
        break;
      }
      default: throw new Error('Unsupported workflow stage.');
    }
    mutate(id,r=>{
      if(key==='design' && r.operation==='report_concept') {
        event(id,key,'Finished the requested report concept.');
        resumeDeliveredReport(r);return;
      }
      storeResult(r,key,result);event(id,key,'Finished '+key+'.');
      if(key==='baseline' && result.mismatch && (attaching || !r.baselineChoice)) {
        r.nodes.baseline.status='waiting'; r.status='waiting_baseline'; return;
      }
      if(key==='baseline' && mode && r.config.repoUrl && r.config.previewUrl) r.verifiedRepository=r.config.repoUrl;
      if(attaching) {
        delete r.operation;
        finishDecisions(r);return;
      }
      if(key==='audit' && mode) {
        if(r.config.pipelineVersion===1) {
          if(r.pipeline.designError && !r.implementationSelection) {
            r.stage='design'; r.status='blocked';
            r.nodes.design={status:'failed',error:r.pipeline.designError};
            delete r.pipeline.designError;
          } else {
            delete r.pipeline.designError;
            next(r,'design');
          }
          return;
        }
        r.recommendations=recommendationsFrom(result);
        if(!r.recommendations.length) finishDecisions(r);
        else next(r,'design');
        return;
      }
      if(key==='design') {
        if(mode) {
          delete r.revisionRequest;
          if(r.operation==='render_previews') delete r.operation;
          if(r.config.pipelineVersion===1 && !r.implementationSelection && r.recommendations?.some(i=>i.conceptRequest?.version===i.version)) {
            next(r,'design');return;
          }
          finishDecisions(r);return;
        }
        r.stage='approval';r.status='waiting_approval';r.nodes.approval={status:'waiting'};
        event(id,'approval','Visual proposal ready for review.');return;
      }
      if(key==='approval' && mode) {
        const items=decidedScope(r).map(({id,version})=>({id,version}));
        storeResult(r,'design',result);
        r.approval={items,version:result.version,time:new Date().toISOString()};
        storeResult(r,'approval',r.approval);
        next(r,'implement');return;
      }
      if(key==='qa') {
        const {measurement,review}=result;
        const remaining=!!(measurement.issues?.length || review.pass!==true || review.outOfScope?.length);
        const selectedIds=mode?new Set(verifyScope(r).map(item=>item.id)):null;
        const repairable=mode?(review.findings || []).filter(f=>selectedIds.has(f.itemId)):review.findings;
        r.qaHistory=[...(r.qaHistory||[]),{version:r.approval.version,revision:result.revision,round:r.repairs,time:new Date().toISOString(),passed:!remaining,summary:review.summary,findings:review.findings,issues:measurement.issues}];
        if(remaining && (!mode || repairable.length)) {
          r.feedback=mode?JSON.stringify({reviewer:repairable}):JSON.stringify({summary:review.summary,reviewer:review.findings,checks:review.checks,failedChecks:measurement.issues});
          if(r.repairs<3) {
            r.repairs++; r.nodes.qa.status='failed';r.nodes.implement.status='stale';
            event(id,key,'Returned to implementation for repair '+r.repairs+' of 3.');
            next(r,'implement');return;
          }
          r.status='blocked';r.nodes.qa.status='failed';r.nodes.qa.error='Three repair rounds completed. Review the remaining findings.';return;
        }
        const discovery=r.nodes.discover.result, baseline=r.nodes.baseline.result;
        const variant=r.baselineChoice==='supplied'?'supplied':'local';
        r.baselineGaps=(baseline?.pages||[]).flatMap(p=>['desktop','mobile'].filter(device=>!p[variant]?.[device]?.screenshot).map(device=>({page:p.path,role:p.role,viewport:device,reason:'No capture for the selected '+variant+' baseline.'})));
        r.partial=Boolean(remaining||r.baselineGaps.length||blockers(r.nodes.audit.result?.skipped)||blockers(review.unverified)||blockers(measurement.blocked)||blockers(discovery?.blocked)||blockers(discovery?.unresolved)||blockers(discovery?.gaps)||blockers(baseline?.blocked)||discovery?.truncated||measurement.pages?.some(p=>['blocked','failed'].includes(p.status)));
      }
      if(key==='delivery') {
        r.previewUrl=result.previewUrl;
        r.status=r.operation==='preview'?r.returnStatus:(r.partial?'incomplete':'complete');
        delete r.operation;delete r.returnStatus;delete r.requestedRevision;return;
      }
      next(r,steps[steps.indexOf(key)+1]);
    });
  } catch(error) {
    mutate(id,r=>{
      const message=String(error.message||error).slice(0,3500);
      const previous=key==='design' && r.revisionRequest && r.recommendations?.find(item=>item.id===r.revisionRequest.id);
      if(key==='design' && r.config.pipelineVersion===1 && r.implementationSelection && !r.revisionRequest) {
        // An unrelated in-flight preview can fail after the operator confirms
        // a fully reviewed subset. Its error stays visible on that finding.
        storeResult(r,key,{summary:'Approved concepts submitted for implementation.'});
        finishDecisions(r);
      } else if(previous && (r.config.pipelineVersion===1 || hasVisualPreview(previous) || ['layout','pattern','layout-craft'].includes(previous.kind)) && !r.revisionRequest.completed) {
        previous.redesignError=message;
        if(r.config.pipelineVersion===1) {
          previous.conceptStatus=error.code==='CONCEPT_NEEDS_PASS'?'needs_pass':'unavailable';
          delete previous.conceptRequest;
        }
        delete r.revisionRequest;
        r.nodes.design.status='done';
        if(r.operation==='report_concept') resumeDeliveredReport(r);
        else finishDecisions(r);
      } else if(r.operation==='push'||r.operation==='preview') {
        r.status=r.returnStatus||(r.partial?'incomplete':'complete');
        r.nodes.delivery.status='done';r.nodes.delivery.error=message;
        delete r.operation;delete r.returnStatus;delete r.requestedRevision;
      } else {
        r.status='blocked';r.nodes[key].status='failed';r.nodes[key].error=message;
      }
      event(id,key,message);
    });
  }
  return getRun(id);
}

