import { randomUUID } from 'node:crypto';
import { mutate } from './store.mjs';
import { hasVisualPreview } from './visual-preview.mjs';
import { publishOriginalPreferred } from './concept-priority.mjs';

export function recommendationsFrom(audit) {
  return audit.findings.map(finding=>({...finding,id:randomUUID(),version:randomUUID(),status:'pending'}));
}

export function finishDecisions(run) {
  run.stage='approval';
  const items=run.recommendations;
  if(run.config.mode==='analysis') {
    run.status='analysis_complete';
  } else if(run.config.pipelineVersion===1 && !run.implementationSelection) {
    run.status=items.every(item=>item.status==='kept')?'kept':'waiting_recommendations';
  } else if(run.config.pipelineVersion!==1 && items.some(item=>item.status==='pending')) {
    run.status='waiting_recommendations';
  } else if(!items.some(item=>item.status==='approved')) {
    run.status='kept';
  } else if(!run.config.repoUrl) {
    run.status='waiting_source';
  } else if(run.config.previewUrl && run.verifiedRepository!==run.config.repoUrl) {
    run.operation='attach_source';
    run.stage='baseline';
    run.status='queued';
  } else {
    run.status='queued';
  }
  run.nodes.approval={status:['analysis_complete','kept'].includes(run.status)?'done':'waiting'};
}

export function decidedScope(run) {
  const items=run.recommendations || [];
  const selected=items.filter(item=>item.status==='approved');
  if(run.config.pipelineVersion===1 &&
      (run.nodes.audit.status!=='done' || !sameSelection(run.implementationSelection,selected))) {
    throw Error('Confirm the current approved changes after the audit finishes.');
  }
  if(run.config.mode!=='implementation' || !run.config.repoUrl || !selected.length ||
    (run.config.previewUrl && run.verifiedRepository!==run.config.repoUrl) ||
    selected.some(item=>!hasVisualPreview(item)) ||
    (run.config.pipelineVersion!==1 && items.some(item=>!['approved','kept'].includes(item.status)))) {
    throw Error('Decide on each recommendation and provide a repository before implementation.');
  }
  return selected;
}

export function sameSelection(signed,items) {
  return Array.isArray(signed) && signed.length===items.length &&
    items.every(item=>signed.some(entry=>entry?.id===item.id && entry.version===item.version));
}

export function verifyScope(run) {
  const selected=decidedScope(run);
  const signed=run.approval?.items;
  if(!Array.isArray(signed) || signed.length!==selected.length ||
     !selected.every(item=>signed.some(entry=>entry.id===item.id && entry.version===item.version))) {
    throw Error('These recommendations need current individual approvals.');
  }
  return selected;
}

export function scopedContext(ctx,items) {
  return {...ctx,recommendations:items,nodes:{...ctx.nodes,audit:{status:'done',result:{findings:items}}}};
}

export async function proposeItems(run,ctx,tools) {
  const revision=run.revisionRequest;
  if(revision?.completed) return {summary:'Updated one recommendation.'};
  const targets=revision?run.recommendations.filter(item=>item.id===revision.id && item.version===revision.version):
    run.recommendations.filter(item=>!hasVisualPreview(item));
  if(revision && targets.length!==1) throw Error('The recommendation changed. Refresh the review.');
  for(const item of targets) {
    let proposal;
    try {
      proposal=await tools.proposeRecommendation(ctx,item,{redesign:!!revision && !revision.initial,feedback:revision?.feedback || ''});
    } catch(error) {
      const independent=['pattern','layout-craft'].includes(item.kind);
      if(revision || !independent || !/needs another design pass|No composition could be rendered/.test(error.message))throw error;
      mutate(run.id,r=>{
        const current=r.recommendations.find(candidate=>candidate.id===item.id);
        if(current?.version===item.version)current.redesignError=error.message;
      });
      continue;
    }
    mutate(run.id,r=>{
      const current=r.recommendations.find(candidate=>candidate.id===item.id);
      if(current.version!==item.version) throw Error('The recommendation changed during redesign.');
      if(publishOriginalPreferred(current,proposal,revision?.previousStatus)) {
        if(revision) r.revisionRequest.completed=true;
        return;
      }
      if(!proposal.fix || !proposal.criterion || !hasVisualPreview(proposal))
        throw Error('The designer did not finish both visual previews. Retry this step.');
      Object.assign(current,{fix:proposal.fix,criterion:proposal.criterion,visual:proposal.visual??null,design:proposal.design??null});
      delete current.originalPreferred;
      if(r.config.pipelineVersion===1) {
        current.conceptStatus='ready';
        delete current.conceptRequest;
      }
      delete current.redesignError;
      // A decision belongs to the version the person saw, including its preview.
      current.version=randomUUID();
      if(revision) r.revisionRequest.completed=true;
      if(current.status==='approved') current.status='pending';
    });
  }
  return {summary:revision?'Updated one recommendation.':'Individual proposals ready.'};
}
