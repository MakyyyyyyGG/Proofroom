import { randomUUID } from 'node:crypto';
import { context, event, getRun, mutate } from './store.mjs';
import { mergeFindings, needsEarlyConcept, rankFindings } from './concept-priority.mjs';
import { hasVisualPreview } from './visual-preview.mjs';

const slots = 3;
const earlyLimit = 3;
const automaticLimit = 5;
const timestamp = () => new Date().toISOString();
const newItem = finding => ({ ...finding, id: randomUUID(), version: randomUUID(), status: 'pending' });

// Model work within a single audit or concept is sequential. A reserved slot
// covers references, model calls and rendering for its entire unit of work.
function workPool() {
  const audits = [], concepts = [];
  let active = 0;
  function dispatch() {
    while (active < slots && (concepts.length || audits.length)) {
      const { task, resolve, reject } = concepts.shift() || audits.shift();
      active++;
      Promise.resolve().then(task).then(resolve, reject).finally(() => { active--; dispatch(); });
    }
  }
  return (task, concept = false) => new Promise((resolve, reject) => {
    (concept ? concepts : audits).push({ task, resolve, reject });
    dispatch();
  });
}

function nextCandidate(run, early) {
  if (run.implementationSelection) return null;
  const items = run.recommendations || [];
  const manual = items.find(i => i.conceptRequest?.version === i.version && i.conceptStatus === 'queued');
  if (manual) return manual;
  const reserved = items.filter(i => i.conceptStatus === 'rendering' && !i.conceptRequest).length;
  if (run.pipeline.automaticIds.length + reserved >= (early ? earlyLimit : automaticLimit)) return null;
  return rankFindings(items.filter(i => i.status === 'pending' && !hasVisualPreview(i) &&
    !['needs_pass','queued','rendering'].includes(i.conceptStatus) && (!early || needsEarlyConcept(i))))[0];
}

function recoverClaims(run) {
  for (const item of run.recommendations || []) {
    if (item.conceptStatus === 'rendering') item.conceptStatus = item.conceptRequest ? 'queued' : undefined;
  }
}

// Claim and publish by version. A dashboard poll can see and act on a finished
// item while other calls are running. An old model reply cannot replace it.
async function renderNext(id, tools, early) {
  let claim;
  const run = mutate(id, current => {
    const item = nextCandidate(current, early);
    if (!item) return;
    item.conceptStatus = 'rendering';
    claim = { id: item.id, version: item.version, request: item.conceptRequest };
  });
  if (!claim) return false;
  const item = run.recommendations.find(i => i.id === claim.id);
  const ctx = context(run);
  ctx.log = msg => event(id, 'design', msg);
  try {
    const proposal = await tools.proposeRecommendation(ctx, item, {
      redesign: !!claim.request?.redesign, feedback: claim.request?.feedback || ''
    });
    if (!proposal?.fix || !proposal.criterion || !hasVisualPreview(proposal)) throw Error('The designer did not finish both visual previews. Retry this step.');
    mutate(id, current => {
      const target = current.recommendations.find(i => i.id === claim.id);
      if (target?.version !== claim.version) return;
      Object.assign(target, { fix: proposal.fix, criterion: proposal.criterion, visual: proposal.visual,
        design: proposal.design, version: randomUUID(), conceptStatus: 'ready', status: 'pending' });
      delete target.redesignError;
      delete target.conceptRequest;
      if (!claim.request && !current.pipeline.automaticIds.includes(item.id)) {
        current.pipeline.automaticIds.push(item.id);
        current.pipeline.readyAt.push(timestamp());
      }
      event(id, 'design', 'Concept ready: ' + target.element);
    });
  } catch (error) {
    const rejected = error.code === 'CONCEPT_NEEDS_PASS';
    mutate(id, current => {
      const target = current.recommendations.find(i => i.id === claim.id);
      if (target?.version !== claim.version) return;
      target.redesignError = String(error.message).slice(0, 1600);
      const retryManually = rejected || !!current.implementationSelection;
      target.conceptStatus = rejected ? 'needs_pass' : claim.request && !retryManually ? 'queued' : 'unavailable';
      if (retryManually) delete target.conceptRequest;
      event(id, 'design', target.element + ' — ' + target.redesignError);
    });
    if (!rejected) throw error;
  }
  return true;
}

export async function auditAndStream(run, ctx, tools) {
  const id = run.id;
  const start = mutate(id, current => {
    current.pipeline ??= { startedAt: timestamp(), automaticIds: [], readyAt: [] };
    current.pipeline.auditStartedAt ??= timestamp();
    current.recommendations ??= [];
    recoverClaims(current);
    delete current.pipeline.designError;
  });
  const schedule = workPool();
  let rendering, designError, closing = false;
  function offerConcept(current) {
    if (closing || rendering || designError || !nextCandidate(current, true)) return;
    rendering = schedule(async () => {
      while (!closing && await renderNext(id, tools, true)) { /* keep one concept slot */ }
    }, true).catch(error => { designError = error; }).finally(() => { rendering = undefined; });
  }
  const previous = start.nodes.audit.result?.layouts || [];
  ctx.auditPipeline = {
    completedLayouts: previous,
    scheduleAudit: task => schedule(task),
    onGroup: partial => {
      const updated = mutate(id, current => {
        const result = current.nodes.audit.result ??= { layouts: [], findings: [], skipped: [], preserve: [] };
        result.layouts.push(...partial.layouts);
        result.findings.push(...partial.findings);
        result.skipped.push(...(partial.skipped || []));
        mergeFindings(current.recommendations, partial.findings, newItem);
      });
      offerConcept(updated);
    }
  };
  offerConcept(start);
  let result;
  try {
    result = await tools.runAudit(ctx);
    mutate(id, current => {
      // The production adapter checkpoints each group. Adapters returning a
      // complete audit in one call can still populate the same queue.
      if (!current.nodes.audit.result?.layouts?.length) mergeFindings(current.recommendations, result.findings, newItem);
      current.nodes.audit = { status: 'done', result };
      current.pipeline.auditCompletedAt = timestamp();
    });
  } finally {
    closing = true;
    await rendering;
  }
  if (designError) mutate(id, current => { current.pipeline.designError = String(designError.message); });
  return result;
}

export async function finishConceptQueue(run, tools) {
  mutate(run.id, recoverClaims);
  let failure;
  async function lane() {
    try {
      while (!failure && await renderNext(run.id, tools, false)) { /* fill available slots */ }
    } catch (error) { failure ??= error; }
  }
  await Promise.all(Array.from({ length: slots }, lane));
  if (failure) throw failure;
  return { summary: 'Automatic concepts finished. Remaining findings are available on demand.' };
}
