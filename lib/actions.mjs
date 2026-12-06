import { db, event, mutate, steps } from './store.mjs';
import { rememberDecision } from './design-memory.mjs';
import { finishDecisions, verifyScope } from './recommendations.mjs';
import { normalizeRepoUrl } from './source-url.mjs';
import { hasVisualPreview } from './visual-preview.mjs';
import { patternFinding } from './patterns.mjs';
import { randomUUID } from 'node:crypto';
const allowed=(condition,message)=>{if(!condition)throw new Error(message);};
function queue(run,stage) { run.stage=stage; run.status='queued'; }
function invalidate(run,start) {
  for(const key of steps.slice(steps.indexOf(start))) run.nodes[key]={status:run.nodes[key].status==='pending'?'pending':'stale'};
  run.repairs=0; delete run.approval; delete run.previewUrl;
}
export function applyAction(id,input) {
  return mutate(id,run=>{
    const action=input.action;
    allowed(!['queued','running'].includes(run.status),'The worker is already running this review.');
    const mode=run.config.mode;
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
        allowed(mode==='analysis' && run.status==='analysis_complete' && run.recommendations?.some(item=>!hasVisualPreview(item)),
          'This report already has visual previews, or is still processing.');
        run.operation='render_previews';
        queue(run,'design');break;
      }
      case 'recommendation': {
        allowed(mode && ['analysis_complete','waiting_recommendations','waiting_source'].includes(run.status),'Recommendations are not ready for decisions.');
        const item=run.recommendations.find(candidate=>candidate.id===input.id);
        allowed(item && item.version===input.version,'This recommendation changed. Refresh and review its current version.');
        allowed(['approve','redesign','keep'].includes(input.decision),'Choose Approve, Redesign, or Keep.');
        if(input.decision==='approve') allowed(hasVisualPreview(item),'Render both visual previews before approving this direction.');
        const note=String(input.feedback || '').trim().slice(0,4000);
        rememberDecision(db(),run,item,input.decision,note,input.shareNote);
        if(input.decision==='redesign') {
          item.status='pending';
          delete item.redesignError;
          run.revisionRequest={id:item.id,version:item.version,feedback:note};
          queue(run,'design');
        } else {
          item.status=input.decision==='approve'?'approved':'kept';
          finishDecisions(run);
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
          delete run.recommendations;invalidate(run,'audit');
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

