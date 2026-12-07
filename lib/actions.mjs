import { db, event, mutate, steps } from './store.mjs';
import { rememberDecision } from './design-memory.mjs';
import { finishDecisions, sameSelection, verifyScope } from './recommendations.mjs';
import { normalizeRepoUrl } from './source-url.mjs';
import { hasVisualPreview } from './visual-preview.mjs';
import { patternFinding } from './patterns.mjs';
import { randomUUID } from 'node:crypto';
const allowed=(condition,message)=>{if(!condition)throw new Error(message);};
function queue(run,stage) { run.stage=stage; run.status='queued'; }
function resetPipeline(run) {
  if(run.config.pipelineVersion!==1)return;
  run.pipeline={startedAt:new Date().toISOString(),automaticIds:[],readyAt:[]};
  delete run.implementationSelection;
  db().prepare('DELETE FROM stage_timings WHERE run=?').run(run.id);
}
function currentItem(run,input) {
  const item=run.recommendations?.find(candidate=>candidate.id===input.id);
  allowed(item && item.version===input.version,'This recommendation changed. Refresh and review its current version.');
  allowed(!item.conceptRequest && !['queued','rendering'].includes(item.conceptStatus),'This concept is already being prepared.');
  return item;
}
function requestConcept(run,item,streaming,redesign,feedback='',previousStatus=item.status) {
  if(streaming) {
    item.conceptRequest={version:item.version,redesign,feedback,previousStatus};
  } else {
    run.revisionRequest={id:item.id,version:item.version,initial:!redesign,feedback,previousStatus};
    queue(run,'design');
  }
  if(run.config.pipelineVersion===1) item.conceptStatus='queued';
  delete item.redesignError;
}
function invalidate(run,start) {
  for(const key of steps.slice(steps.indexOf(start))) run.nodes[key]={status:run.nodes[key].status==='pending'?'pending':'stale'};
  run.repairs=0; delete run.approval; delete run.previewUrl;
}
export function applyAction(id,input) {
  return mutate(id,run=>{
    const action=input.action;
    const pipeline=run.config.pipelineVersion===1;
    const working=['queued','running'].includes(run.status);
    const streaming=pipeline && working && ['audit','design'].includes(run.stage) && !run.revisionRequest;
    const reviewable=['analysis_complete','waiting_recommendations','waiting_source'].includes(run.status);
    const delivered=['complete','incomplete'].includes(run.status);
    const pausedDesign=pipeline && run.status==='blocked' && run.stage==='design' && run.nodes.audit.status==='done';
    allowed(!working || (streaming && ['implement_approved','recommendation','render_concept'].includes(action)),
      'The worker is already running this review.');
    const mode=run.config.mode;
    if(pipeline && ['recommendation','render_concept','implement_approved','explore_layout','propose_pattern'].includes(action) &&
        !(delivered && action==='render_concept'))
      allowed(!run.implementationSelection,'The approved changes have already been submitted for implementation.');
    if(mode && ['approve','revise'].includes(action)) throw Error('Review each recommendation individually.');
    if(mode==='analysis' && ['push','preview','attach_source'].includes(action)) throw Error('This review is analysis only.');
    switch(action) {
      case 'propose_pattern': {
        allowed(mode && ['analysis_complete','waiting_recommendations','waiting_source','kept'].includes(run.status),'Finish the component audit before requesting a preview.');
        const page=run.nodes.audit.result?.layouts?.find(p=>p.path===input.path && p.role===input.role);
        const pattern=page?.patterns?.find(p=>p.title===input.title);
        allowed(pattern && (pattern.desktop || pattern.mobile),'Choose a captured component pattern.');
        allowed(!run.recommendations.some(i=>i.patternTitle===pattern.title && i.path===page.path && i.role===page.role),'A recommendation for this component already exists.');
        const item={...patternFinding(pattern,page),id:randomUUID(),version:randomUUID(),status:'pending'};
        run.recommendations.unshift(item);
        run.revisionRequest={id:item.id,version:item.version,initial:true};
        queue(run,'design');break;
      }
      case 'explore_layout': {
        allowed(mode && ['analysis_complete','waiting_recommendations','waiting_source'].includes(run.status),'Finish the visual audit before exploring a layout.');
        const page=run.nodes.audit.result?.layouts?.find(p=>p.path===input.path && p.role===input.role);
        allowed(page && (page.desktop || page.mobile),'Choose a reviewed page with a visible capture.');
        const feedback=String(input.feedback || '').trim().slice(0,4000);
        const item={id:randomUUID(),version:randomUUID(),kind:'layout',status:'pending',
          path:page.path,role:page.role,template:page.template,screenshot:page.desktop || page.mobile,
          element:'Layout direction',evidence:page.taskEvidence || page.summary,impact:page.visitorTask || '',
          fix:'Explore how the page layout could better support the primary visitor task.',
          criterion:'The proposed composition supports the same visitor task on desktop and mobile.'};
        run.recommendations.unshift(item);
        run.revisionRequest={id:item.id,version:item.version,initial:true,feedback};
        queue(run,'design');break;
      }
      case 'render_previews': {
        allowed(!pipeline && mode==='analysis' && run.status==='analysis_complete' && run.recommendations?.some(item=>!hasVisualPreview(item)),
          'This report already has visual previews, or is still processing.');
        run.operation='render_previews';
        queue(run,'design');break;
      }
      case 'render_concept': {
        allowed(pipeline && (streaming || pausedDesign || reviewable || delivered || run.status==='kept'),'Choose a finding from the review.');
        const item=currentItem(run,input);
        allowed(!hasVisualPreview(item),'This concept is already available.');
        const previousStatus=item.status;
        if(delivered) {
          allowed(!run.approval?.items?.some(entry=>entry.id===item.id),'The implemented direction is already signed.');
          run.operation='report_concept';
          run.returnStatus=run.status;
        } else if(item.status==='kept') item.status='pending';
        requestConcept(run,item,streaming || pausedDesign,false,'',previousStatus);
        if(pausedDesign) queue(run,'design');
        break;
      }
      case 'implement_approved': {
        allowed(pipeline && mode==='implementation' && (streaming || pausedDesign || run.status==='waiting_recommendations') &&
          run.nodes.audit.status==='done','Finish the site audit before implementing approved changes.');
        const selected=(run.recommendations || []).filter(item=>item.status==='approved');
        allowed(selected.length && selected.every(hasVisualPreview) && sameSelection(input.items,selected),
          'The approved selection changed. Review the current selection and try again.');
        run.implementationSelection=selected.map(({id,version})=>({id,version}));
        for(const item of run.recommendations) {
          if(item.conceptStatus!=='queued')continue;
          delete item.conceptRequest;
          if(hasVisualPreview(item))item.conceptStatus='ready';
          else delete item.conceptStatus;
        }
        if(!streaming) finishDecisions(run);
        break;
      }
      case 'recommendation': {
        allowed(mode && (reviewable || streaming || pausedDesign),'Recommendations are not ready for decisions.');
        const item=currentItem(run,input);
        allowed(['approve','redesign','keep'].includes(input.decision),'Choose Approve, Redesign, or Keep.');
        if(input.decision==='approve') allowed(hasVisualPreview(item),'Render both visual previews before approving this direction.');
        const note=String(input.feedback || '').trim().slice(0,4000);
        rememberDecision(db(),run,item,input.decision,note,input.shareNote);
        if(input.decision==='redesign') {
          const previousStatus=item.status;
          item.status='pending';
          requestConcept(run,item,streaming || pausedDesign,true,note,previousStatus);
          if(pausedDesign) queue(run,'design');
        } else {
          item.status=input.decision==='approve'?'approved':'kept';
          if(!streaming && !pausedDesign) finishDecisions(run);
        }
        event(id,'approval',input.decision+' — '+item.element);
        return;
      }
      case 'attach_source': {
        allowed(mode==='implementation' && run.status==='waiting_source','A source repository is not required at this step.');
        const repoUrl=normalizeRepoUrl(input.repoUrl);
        allowed(repoUrl,'Enter a GitHub repository URL.');
        run.config.repoUrl=repoUrl;
        run.operation='attach_source';
        queue(run,'baseline');break;
      }
      case 'baseline': {
        allowed(run.status==='waiting_baseline' && ['local','supplied'].includes(input.choice),'Select a valid baseline for this pending decision.');
        run.baselineChoice=input.choice; run.nodes.baseline.status='done';
        if(mode && run.config.repoUrl && run.config.previewUrl) run.verifiedRepository=run.config.repoUrl;
        if(run.operation==='attach_source') {
          delete run.operation;
          if(input.choice==='supplied') {finishDecisions(run);break;}
          delete run.recommendations;resetPipeline(run);
          invalidate(run,'audit');
        }
        queue(run,'audit'); break;
      }
      case 'approve':
      case 'revise': {
        const version=run.nodes.design.result?.version;
        allowed(run.status==='waiting_approval' && version && input.version===version,'This proposal changed. Refresh and review the current version.');
        if(action==='revise') {
          allowed(String(input.feedback||'').trim(),'Describe the changes you want.');
          run.feedback=String(input.feedback); invalidate(run,'design'); queue(run,'design');
        } else {
          run.approval={version,time:new Date().toISOString()};
          run.nodes.approval={status:'done',result:run.approval}; delete run.feedback; queue(run,'implement');
        }
        break;
      }
      case 'rerun': {
        const key=input.node;
        if(mode) {
          if(pipeline && key==='audit' && run.stage==='audit' && run.status==='blocked' &&
              run.nodes.audit.status==='failed') {
            queue(run,'audit');break;
          }
          if(key==='design' || key==='approval') {
            allowed(run.stage===key && run.nodes[key].status==='failed' &&
              (mode==='implementation' || key==='design'),
              'Use Redesign on the individual recommendation you want to change.');
            queue(run,key);break;
          }
          if(mode==='analysis') allowed(['discover','baseline','audit'].includes(key),'This review is analysis only.');
          if(['implement','qa','delivery'].includes(key)) verifyScope(run);
          if(['discover','baseline','audit'].includes(key)) {
            allowed(!['pending','stale'].includes(run.nodes[key].status),'Complete the earlier steps first.');
            if(run.operation==='attach_source' && key==='baseline' && run.status==='blocked') {queue(run,key);break;}
            delete run.operation;delete run.recommendations;delete run.revisionRequest;
            resetPipeline(run);
          }
        }
        if(key==='delivery' && run.nodes.delivery.status==='failed') {
          allowed(run.nodes.qa.status==='done','Independent QA must finish first.');
          queue(run,'delivery'); break;
        }
        allowed(steps.includes(key) && !['approval','delivery'].includes(key),'Select a work node to rerun.');
        allowed(!['pending','stale'].includes(run.nodes[key].status),'Complete the earlier steps first.');
        if(steps.indexOf(key)<4) {
          if(!['pending','stale'].includes(run.nodes.implement.status)) run.resetBefore=true;
          if(steps.indexOf(key)<=1) {
            delete run.verifiedRepository;
            if(!mode || run.config.repoUrl && run.config.previewUrl) delete run.baselineChoice;
            else run.baselineChoice=run.config.repoUrl?'local':'supplied';
          }
          invalidate(run,key); delete run.feedback;
        } else {
          allowed(run.approval?.version===run.nodes.design.result?.version && !!run.approval,'The current proposal needs approval.');
          if(key==='implement' && run.nodes.implement.status==='failed') {
            queue(run,key); break;
          }
          for(const s of steps.slice(steps.indexOf(key))) run.nodes[s]={status:'stale'};
          run.repairs=0; delete run.previewUrl;
          if(key==='implement') {run.resetBefore=true;delete run.feedback;}
        }
        queue(run,key); break;
      }
      case 'preview':
        allowed(['complete','incomplete'].includes(run.status),'The reviewed site is not ready.'); run.operation='preview'; run.returnStatus=run.status; queue(run,'delivery'); break;
      case 'push': {
        const deliver=run.nodes.delivery.result;
        allowed(run.status==='complete' && deliver?.revision && input.revision===deliver.revision,'Only the exact reviewed revision of a passing site can be pushed.');
        allowed(!deliver.push,'This revision has already been published.');
        allowed(typeof input.remote==='string' && input.remote && input.branch===deliver.branch,'Review the destination and branch before confirming the push.');
        run.expectedRemote=input.remote;
        run.operation='push'; run.requestedRevision=input.revision; queue(run,'delivery'); break;
      }
      default: throw new Error('Unknown review action.');
    }
    event(id,run.stage,action==='approve'?'Visual direction approved.':action+' requested.');
  });
}

