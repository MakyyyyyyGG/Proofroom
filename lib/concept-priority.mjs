import { randomUUID } from 'node:crypto';

const choice = (...values) => ({type:'string', enum:values});
const sharedProperties = {
  component:choice('none','header','navigation','footer','sticky control'),
  anchor:{type:'string'},
  defect:choice('none','obstruction','clipping','order','legibility','affordance','grouping'),
  effect:{type:'string'},
  correction:{type:'string'}
};
export const auditClassification = {
  taskImpact:choice('blocking','friction','polish'),
  mainJourney:{type:'boolean'},
  conceptStrategy:choice('single','compare'),
  shared:{type:'object', properties:sharedProperties, required:Object.keys(sharedProperties), additionalProperties:false}
};
export const classificationPrompt = [
  'Classify taskImpact as blocking only when evidence shows the task cannot be completed, friction for measurable difficulty, or polish for minor improvements. Set mainJourney when the finding affects the primary visitor task.',
  'Use single for a targeted remedy such as spacing, clipping, overlap, order, or contrast. Use compare only when two substantially different useful section structures could solve the task and a visual comparison would inform the choice.',
  'For shared, identify a defect intrinsic to a repeated site header, navigation, footer or sticky control only when it can use the very same fix and visitor outcome across routes. A page-specific relationship, overlap with particular content, or uncertainty must use component and defect none and empty strings.',
  'For a shared component copy the exact visible label of a specific control or text region in layoutEvidence as anchor. Use a short, specific lowercase phrase for the visitor task impaired in effect and the precise adjustment in correction. Avoid page names in those phrases unless the finding is page-specific.'
].join(' ');

const normalize = value => String(value ?? '').trim().toLowerCase().replace(/\s+/g,' ');
const levels = {blocking:3, friction:2, polish:1};
const severity = {high:3, medium:2, low:1};

// Only concrete labels in the captured shared chrome can establish its identity.
function anchorSignature(regions, shared) {
  const anchor=normalize(shared.anchor);
  if(!anchor || ['text','a','button','span','div'].includes(anchor))return null;
  const matches=(regions || []).filter(region=>normalize(region.label)===anchor);
  if(matches.length!==1)return null;
  const region=matches[0], ancestors=[];
  let current=region;
  while(current && !ancestors.includes(current)) {
    ancestors.push(current);
    current=Number.isInteger(current.parent)?regions[current.parent]:null;
  }
  const landmark={header:['header','banner'],navigation:['nav','navigation'],footer:['footer','contentinfo']};
  const owner=ancestors.find(parent=>shared.component==='sticky control'?
    ['sticky','fixed'].includes(parent.position):landmark[shared.component]?.includes(normalize(parent.label)));
  return owner?[owner.kind,owner.label,owner.position || '',region.kind,anchor,region.width,region.height]:null;
}

export function bindSharedEvidence(finding,evidence) {
  const shared=finding.shared;
  if(!shared || shared.component==='none' || shared.defect==='none' || !shared.effect?.trim() || !shared.correction?.trim())return finding;
  const sizes=finding.viewport==='both'?['desktop','mobile']:[finding.viewport];
  const signatures=sizes.map(size=>anchorSignature(evidence[size]?.layoutEvidence?.regions,shared));
  if(signatures.some(signature=>!signature))return finding;
  return {...finding,sharedKey:JSON.stringify([evidence.role, finding.viewport, shared.component, shared.defect,
    normalize(shared.effect), normalize(shared.correction), finding.taskImpact, finding.conceptStrategy, ...signatures])};
}

export function mergeFindings(items, findings, createItem) {
  for(const finding of findings) {
    const paths=[...new Set([finding.path,...(finding.affectedPaths || [])])];
    // Only extend pending decisions. Reviewed scopes keep the precise destinations the operator saw.
    const existing=finding.sharedKey && items.find(item=>item.sharedKey===finding.sharedKey &&
      item.role===finding.role && item.status==='pending' && !item.conceptRequest &&
      item.conceptStatus!=='queued' && !(item.conceptStatus==='rendering' && item.visual) && !item.affectedPaths?.includes(finding.path));
    if(!existing) {
      items.push(createItem({...finding,affectedPaths:paths}));
      continue;
    }
    existing.affectedPaths=[...new Set([existing.path,...(existing.affectedPaths || []),...paths])];
    // A first automatic render has no approvable preview yet; publishing it issues a fresh version.
    if(existing.conceptStatus!=='rendering')existing.version=randomUUID();
    if(severity[finding.severity]>severity[existing.severity])existing.severity=finding.severity;
    existing.mainJourney=existing.mainJourney || finding.mainJourney;
  }
  return items;
}

export function needsEarlyConcept(item) {
  return item.taskImpact?levels[item.taskImpact]>=levels.friction:item.severity==='high';
}

export function rankFindings(items) {
  const impact=item=>levels[item.taskImpact] || (item.severity==='high'?levels.friction:levels.polish);
  return [...items].sort((a,b)=>
    impact(b)-impact(a) ||
    (severity[b.severity] || 0)-(severity[a.severity] || 0) ||
    (b.affectedPaths?.length || 1)-(a.affectedPaths?.length || 1) ||
    Number(!!b.mainJourney)-Number(!!a.mainJourney) ||
    Number(!!b.patternName)-Number(!!a.patternName));
}
