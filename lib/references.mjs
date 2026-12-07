import { mkdir, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { command, saveJSON } from './project.mjs';

const guidelinesURL='https://raw.githubusercontent.com/vercel-labs/web-interface-guidelines/main/command.md';
// These observations describe the listed public examples. Only their fixed publisher URLs leave the machine.
const marketplace='https://www.framer.com/marketplace/';
const gallery='https://www.framer.com/community/gallery/';
const visualComparison=/\b((?:(?:before[\s/-]+(?:and[\s/-]+)?after|image comparison|photo comparison) (?:image |photo )?(?:slider|slide|reveal|divider|handle))|(?:drag|slide) (?:the |a )?(?:handle|divider) to (?:compare|reveal) (?:the |two |both )?(?:images|photos))\b/gi;
const hasVisualComparison=item=>[item?.element,item?.evidence,item?.designBrief?.decision].some(text=>String(text || '').match(visualComparison));
const precedents=[
  {
    app:'Utopia · Fluid type scale calculator',title:'Fluid type scale calculator | Utopia',url:'https://utopia.fyi/type/calculator/',site:true,
    pattern:/\b(typographic scales?|type scales?|modular scales?|base and ratio)\b/gi,
    observation:'Two groups of inputs lead into the calculated font sizes. Table, graph and visualiser controls sit with the same result.',
    application:'Keep related inputs together. Put controls for changing a result’s representation where the visitor reads the result.',
  },
  {
    app:'Framer · Auto Color Swatches',title:'Auto Color Swatches',url:marketplace+'components/auto-color-display/',
    pattern:/\b(swatches|swatch|palette|color variants?|colour variants?|(?:colored |coloured |left )?border treatments?|fat left borders|accent rails?)\b/gi,
    observation:'The published component pairs a visible color with its name or value. Its preview shows how those parts can form a swatch.',
    application:'Show the meaningful differences directly in the samples. Give every variant a visible label and group treatments that can be compared together.',
  },{
    app:'Framer · Notification Center',title:'Notification Center',url:marketplace+'components/notification-center/',
    pattern:/\b(alerts?|notifications?|message list|unread messages?)\b/gi,
    observation:'The component’s update list identifies each message with a title, a description and a date. Its unread count appears on the bell.',
    application:'Give each real message a readable identity and let a state marker carry one consistent meaning.',
  },
  {
    app:'Awwwards · Pangram Pangram Foundry',title:'Pangram Pangram Foundry',url:'https://www.awwwards.com/sites/pangram-pangram-foundry',site:true,
    pattern:/\b(typefaces?|font (?:foundry|family|specimens?)|type specimens?|letterforms?)\b/gi,
    observation:'The Eiko launch puts enormous letterforms over a single image. A small caption anchors one corner, and the product itself demonstrates what is being sold.',
    application:'Give one existing product example the largest area. Keep the surrounding title, explanation and primary action on a quieter scale.',
  },{
    app:'Awwwards · The Brand Identity',title:'The Brand Identity',url:'https://www.awwwards.com/sites/the-brand-identity',site:true,
    pattern:/\b((?:project|editorial|design|portfolio) (?:gallery|grid|archive|collection)|portfolio projects?|design portfolio)\b/gi,
    observation:'The archived desktop design uses four aligned project columns. Each image leads into its small category and headline, with the next row repeating those positions.',
    application:'Use the site’s strongest existing examples as the entry points. Align their captions so visitors can compare them without equally weighting every piece of text.',
  },{
    app:'Framer Gallery · Blaze Type Guide',title:'Blaze Type Guide',url:gallery+'blaze-type-guide/',site:true,
    pattern:/\b(type (?:design|guide)|typography (?:book|guide|course)|teach(?:ing)? typography)\b/gi,
    observation:'A small display-serif title sits above a huge red, three-line teaching promise. The book action remains visible in the upper-right corner of the otherwise sparse opening.',
    application:'Use the project’s own type and voice to articulate one promise, while keeping its existing main action distinct and reachable.',
  },{
    app:'Framer Gallery · Regen Toolkit',title:'Regen Toolkit',url:gallery+'regen-toolkit/',site:true,
    pattern:/\b(case stud(?:y|ies) (?:library|collection|archive)|(?:filterable|searchable) (?:resource |case study )?(?:library|toolkit)|resource library)\b/gi,
    observation:'The library opens with a short introduction and a featured case study. Visitors can then search the collection and combine filters to narrow the results.',
    application:'Establish what an entry contains with one featured example, then make the existing collection easy to navigate at a glance.',
  },{
    app:'Framer · Editorial Stage',title:'Editorial Stage',url:marketplace+'components/editorial-stage/',
    pattern:/\b((?:editorial|project|portfolio) (?:gallery|showcase|stage|stories)|featured (?:project|story)|story (?:carousel|rail))\b/gi,
    observation:'A large image shares the stage with a contrasting text panel. A short row beneath identifies the other stories. The mobile composition stacks image and text.',
    application:'Give a representative example a clear focal area. Use the existing section names to make the rest of the collection easy to scan.',
  },{
    app:'Framer · Before - After Slide',title:'Before - After Slide',url:marketplace+'components/before-after-slide/',
    pattern:visualComparison,
    observation:'The two versions of a landscape share the same crop. A narrow divider and a small, high-contrast handle reveal the change in place.',
    application:'Align comparable states to a common frame and clearly label both. Keep existing keyboard and touch controls.',
  },{
    app:'Framer · Press Testimonials',title:'Press Testimonials',url:marketplace+'components/press-testimonials/',
    pattern:/\b(testimonials?|attributed (?:quotes?|endorsements?)|customer (?:quotes?|endorsements?))\b/gi,
    observation:'A large quotation sits above a compact attribution. A separate row of names lets readers choose another quote without crowding the current one.',
    application:'Give a statement and its real source a readable hierarchy. Identify illustrative or satirical material as such and use only existing claims.',
  },{
    app:'Framer · Contents',title:'Contents',url:marketplace+'components/contents/',
    pattern:/\b(table of contents|section (?:links?|index|navigation)|chapter navigation|in-page navigation|jump links?)\b/gi,
    observation:'The contents rail aligns short section names and marks the active heading with a single dot. The publisher shows the compact mobile version as a dropdown.',
    application:'Group existing section destinations into a short outline and make the current location identifiable on narrow screens.',
  },{
    app:'Framer · NR MultiStep Form',title:'NR — MultiStep Form',url:marketplace+'components/nr-multistep-form/',
    pattern:/\b(multi[- ]?step (?:forms?|checkout|registration|onboarding)|form steps?|step indicator|groups? of fields)\b/gi,
    observation:'A narrow form places the step indicator above its heading. Related short fields share one row, and a single action closes the group.',
    application:'Group related fields and give the current action a clear place. Preserve the existing steps and field requirements.',
  },{
    app:'Framer · Fixedpoint',title:'Fixedpoint',url:marketplace+'templates/fixedpoint/',
    pattern:/\b(opening hours|weekend hours|plumbing (?:services?|appointments?)|service availability|booking availability)\b/gi,
    observation:'The booking and call actions sit together directly below the service description. A compact availability line stays immediately below them.',
    application:'Place the existing timing or availability detail beside the action a customer can actually take.',
  },{
    app:'Framer · Table Stakes',title:'Table Stakes',url:marketplace+'components/table-stakes/',
    pattern:/\b(data table|sortable (?:table|records?|columns?)|sorted column|tabular (?:records?|results?))\b/gi,
    observation:'Search and the result count sit above a compact table. The sorted column is shaded down its full length so readers can follow the ordering.',
    application:'Use a consistent order for comparable fields and keep a record’s identity with its values as the layout narrows.',
  }
];

// Select a public gallery category locally. Generated search strings and arbitrary website addresses are never requested.
const categories=[
  ['medical',/\b(clinic|medical|doctor|patients?|healthcare)\b/i],['hospitality',/\b(hotel|resort|hospitality|lodging)\b/i],
  ['food',/\b(restaurant|food|dining|cafe|menu items)\b/i],['architecture',/\b(architecture|architects?)\b/i],
  ['fashion',/\b(fashion|apparel|clothing)\b/i],['fitness',/\b(gym|fitness|workout)\b/i],
  ['finance',/\b(financial|finance|banking|investing)\b/i],['education',/\b(education|students?|curriculum|courses?)\b/i],
  ['nonprofits',/\b(nonprofit|charity|donations?)\b/i],['ecommerce',/\b(ecommerce|e-commerce|storefront|shopping)\b/i],
  ['software',/\b(software|saas|software as a service)\b/i],
];
const describedLayouts=[
  [/\b(?:oversized|large-scale) (?:grotesque |serif |display )?(?:headlines?|typography|type)\b/i,'Give the primary existing message a distinct scale and let supporting copy recede.'],
  [/\b(?:split[- ]screen|two[- ]column|editorial (?:black and white )?)\s*(?:layout|composition)\b/i,'Test a clear visual division between the lead content and the supporting material.'],
  [/\b(?:full[- ]bleed|edge[- ]to[- ]edge) (?:black-and-white |film )*(?:photography|images?|imagery)\b/i,'Use the existing lead visual at a purposeful scale and keep its caption readable.'],
  [/\b(?:sticky sidebar|sidebar navigation|section index|numbered section labels)\b/i,'Anchor existing section names consistently so visitors can find their place.'],
  [/\b(?:collection filter system|(?:filterable|searchable) (?:case.study |project |product )?(?:archive|library|gallery|catalogue))\b/i,'Keep the collection and its existing browsing controls together.'],
  [/\b(?:project|product|image|modular|editorial|asymmetric) grid\b/i,'Align the recurring pieces of information so neighboring entries are easy to compare.'],
];
async function publicHTML(url) {
  try {
    const response=await fetch(url,{headers:{accept:'text/html'},redirect:'error',signal:AbortSignal.timeout(3000)});
    if(response.ok && response.headers.get('content-type')?.includes('text/html')) return await response.text();
    await response.body?.cancel();
  } catch { /* Missing or changed public entries provide no evidence. */ }
  return '';
}
const documentTitle=html=>html.match(/<title\b[^>]*>([^<]*)<\/title>/i)?.[1].trim();
// Layout words occur throughout audit briefs. Topic overlap should come from the
// visitor's subject or action, even when that subject isn't in the curated catalog.
const genericWords=new Set(('the and for from that this with without into what which their there before after then how when where whether '+
  'make help use using keep show find choose compare comparison comparing read improve preserve existing current clear clearly visitor visitors user users '+
  'page section site design layout visual content headline heading text title label labels action control primary mobile desktop '+
  'display hero card cards group grouping panel list grid above below area visible first same all able each as can they need next').split(' '));
function topicWords(value) {
  const words=String(value || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  return new Set(words.filter(word=>word.length>2 && !genericWords.has(word)).map(word=>word.replace(/ies$/,'y').replace(/(?<!s)s$/,'')));
}
function sharedWords(words,text) {
  return [...topicWords(text)].filter(word=>words.has(word)).length;
}
async function discoverGalleryReference(category,topics) {
  const listing=await publicHTML(gallery+'categories/'+category+'/');
  let entries=[];
  for(const script of listing.matchAll(/<script\b[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {const list=JSON.parse(script[1]);if(list['@type']==='ItemList' && Array.isArray(list.itemListElement)) entries=list.itemListElement;} catch {}
  }
  const candidates=entries.filter(entry=>typeof entry?.name==='string' && /^https:\/\/www\.framer\.com\/community\/gallery\/[a-z0-9-]+\/$/.test(entry.url)).slice(0,3);
  const results=await Promise.all(candidates.map(async entry=>{
    const page=await publicHTML(entry.url), title=documentTitle(page);
    if(title!==entry.name.replaceAll('&','&amp;')+' — Framer Gallery' && title!==entry.name+' — Framer Gallery') return null;
    const about=page.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)?.[1].replace(/<[^>]*>/g,' ').replace(/\s+/g,' ') || '';
    for(const sentence of about.split(/(?<=[.!?])\s+/)) {
      if(sentence.length>400 || sharedWords(topics,sentence)<Math.min(topics.size,2)) continue;
      for(const [pattern,application] of describedLayouts) {
        if(pattern.test(sentence)) return {app:'Framer Gallery · '+entry.name,url:entry.url,observation:'The gallery’s project description says “'+sentence.trim()+'”',application,source:'live-gallery',kind:'website'};
      }
    }
    return null;
  }));
  return results.find(Boolean);
}

function capturedReference(ctx,item,layouts,topics) {
  if(!topics.size || !item.role || item.patternTitle) return null;
  const pages=ctx.nodes?.baseline?.result?.pages || [];
  const prefix=ctx.artifactUrl?.('') || '/api/artifacts/';
  const captured=url=>typeof url==='string' && url.startsWith(prefix) && /^\/(?!\/)[^\\?#]+\.png$/i.test(url) && !url.split('/').includes('..');
  const validLabel=value=>typeof value==='string' && value.trim() && value.length<=180 && !/[<>{}`\x00-\x1f]|=>|(?:^|\s)(?:function|const|let|import|export)\s+\w+/.test(value);
  const preserveWords=topicWords(item.designBrief?.preserve);
  let best;
  for(const layout of layouts) {
    if(layout.role!==item.role || !layout.path) continue;
    const page=pages.find(p=>p.path===layout.path && p.role===layout.role);
    const devices=item.viewport==='mobile'?['mobile','desktop']:['desktop','mobile'];
    for(const size of devices) {
      if(!captured(layout[size])) continue;
      // The screenshot identity also selects the baseline the reviewer actually audited.
      const view=[page?.local,page?.supplied,page].map(variant=>variant?.[size]).find(v=>v?.screenshot===layout[size]);
      const full=captured(view?.fullPage)?view.fullPage:null;
      function consider(text,observation,application,url,quality) {
        const overlap=sharedWords(topics,text);
        if(!overlap) return;
        const score=overlap*4+Math.min(2,sharedWords(preserveWords,text))+quality+(item.path!==layout.path?1:0);
        if(!best || score>best.score) best={score,reference:{app:'Captured site · '+layout.path,path:layout.path,url,
          observation,application,source:'captured-site',kind:'captured-section'}};
      }
      for(const strength of layout.preserve || []) {
        if(typeof strength==='string' && strength.trim()) consider(strength,'The visual audit of '+layout.path+' records “'+strength.trim()+'”',
          'Consider how this documented strength from '+layout.path+' could support '+item.element+'.',full || layout[size],2);
      }
      if(layout.taskEvidence) consider(layout.taskEvidence,'The visual audit of '+layout.path+' records “'+layout.taskEvidence+'”',
        'Use the recorded cue as a reference for how '+item.element+' communicates its purpose.',full || layout[size],0);
      const anchors=(view?.visualAnchors || []).filter(anchor=>validLabel(anchor?.label) && Number.isInteger(anchor.top) && anchor.top>=0 &&
        (full || anchor.top<view.layoutEvidence?.viewport?.height)).sort((a,b)=>a.top-b.top);
      for(const [index,anchor] of anchors.entries()) {
        const next=anchors[index+1];
        if(!next || next.top<=anchor.top || next.top-anchor.top>180 || next.label===anchor.label) continue;
        consider(anchor.label+' '+next.label,'On '+layout.path+' the '+size+' capture places “'+anchor.label+'” above “'+next.label+'”.',
          'Consider the order of these two labels when sequencing related information in '+item.element+'.',full || layout[size],0);
      }
    }
  }
  return best?.reference;
}

export async function layoutReferences(ctx,item) {
  const layouts=ctx.nodes?.audit?.result?.layouts || [];
  const task=layouts.find(layout=>layout.path===item.path && layout.role===item.role)?.visitorTask;
  const brief=item.designBrief || {};
  const intent=[brief.decision,brief.improve].filter(Boolean).join(' ');
  const topics=topicWords(intent || [item.element,item.fix,task].filter(Boolean).join(' '));
  const local=capturedReference(ctx,item,layouts,topics);
  const selected=precedents.flatMap(entry=>{
    if(item.patternTitle && entry.site) return [];
    if(entry.pattern===visualComparison && !hasVisualComparison(item)) return [];
    const hits=value=>new Set(String(value || '').toLowerCase().match(entry.pattern)).size;
    const focus=hits(intent), element=hits(item.element), evidence=hits(item.evidence);
    const suggestion=hits(item.referencePattern)+hits(item.fix);
    // A suggested pattern or page-wide task can refine a match. Neither alone
    // establishes the job of this particular section.
    if(!focus && !element && !(suggestion && (evidence || (!intent && hits(task))))) return [];
    if(intent && !focus && (!element || !suggestion || !sharedWords(topics,[item.element,item.evidence].join(' ')))) return [];
    const score=8*focus+6*element+3*evidence+suggestion+(!intent?hits(task):0);
    return [{entry,score}];
  }).sort((a,b)=>b.score-a.score).slice(0,3).map(x=>x.entry);
  const category=categories.find(([,pattern])=>pattern.test([intent,task,ctx.config?.siteType,item.element,item.evidence].join(' ')))?.[0];
  const galleryTopics=topicWords(intent || task || item.fix);
  const curated=await Promise.all(selected.map(async entry=>{
    const title=documentTitle(await publicHTML(entry.url));
    if(!(title===entry.title || title?.startsWith(entry.title+' — ') || title?.startsWith(entry.title+' - '))) return null;
    const {app,url,observation,application}=entry;
    return {app,url,observation,application,source:'curated',kind:entry.site?'website':'marketplace'};
  }));
  const live=!item.patternTitle && category && !local && !curated.some(Boolean)?await discoverGalleryReference(category,galleryTopics):null;
  const items=[local,live,...curated].filter(Boolean).slice(0,item.patternTitle?1:2);
  return {status:items.length?'referenced':selected.length || category?'Matching reference pages could not be verified. Use the captured site and its design guidance.':'No matching layout reference. Use the captured site and its design guidance.',items};
}

export async function interfaceGuidelines(ctx) {
  try {
    const res=await fetch(guidelinesURL,{signal:AbortSignal.timeout(7000)});
    if(!res.ok) throw Error('HTTP '+res.status);
    const rules=await res.text();
    if(!rules.includes('Accessibility') || rules.length>60000)throw Error('Unexpected guideline format');
    return rules;
  } catch {
    ctx.log?.('Live interface guidelines unavailable. The reviewer will apply the installed frontend practices and browser checks.');
    return 'Live Web Interface Guidelines were unavailable. Use the installed frontend guidance and identify this limitation.';
  }
}
const connector='app-69fdb9081018819193707354f21b366e';
async function mobbinGuidance() {
  const folder=path.join(os.homedir(),'.codex','plugins','cache','openai-curated-remote',connector);
  const versions=await readdir(folder).catch(()=>[]);
  const version=versions.sort((a,b)=>b.localeCompare(a,undefined,{numeric:true}))[0];
  if(!version) return '';
  const root=path.join(folder,version,'skills');
  return (await Promise.all(['best-practices','search','redesign-screen','plain-writing'].map(s=>readFile(path.join(root,s,'SKILL.md'),'utf8').catch(()=>'')))).join('\n');
}
export async function mobbinReferences(ctx,pattern,item) {
  if(!pattern?.trim())return {status:'not needed',items:[]};
  if(ctx.config?.provider && ctx.config.provider!=='codex')return {status:'Mobbin requires the Codex connector',items:[]};
  // Use the private brief solely for local checks. The connector still receives
  // only the generic interaction name supplied for reference lookup.
  const brief=item?.designBrief;
  const topics=topicWords([brief?.decision,brief?.improve].filter(Boolean).join(' '));
  if(item && pattern.match(visualComparison) && !hasVisualComparison(item))return {status:'No matching interaction reference',items:[]};
  if(topics.size && !sharedWords(topics,pattern)) return {status:'No matching interaction reference',items:[]};
  const cwd=path.join(ctx.runDir,'reference-sessions',randomUUID());
  await mkdir(cwd,{recursive:true});
  const schema={type:'object',additionalProperties:false,required:['items'],properties:{items:{type:'array',items:{type:'object',additionalProperties:false,required:['app','url','observation'],properties:{app:{type:'string'},url:{type:'string'},observation:{type:'string'}}}}}};
  const schemaFile=path.join(cwd,'schema.json');await saveJSON(schemaFile,schema);
  const args=['-a','never','exec','--ignore-user-config','--ephemeral','--skip-git-repo-check','--sandbox','read-only','--enable','apps','--disable','plugins','--disable','shell_tool','--disable','browser_use','--disable','computer_use','--disable','hooks','--disable','multi_agent','-c','web_search="disabled"','-c','apps._default.enabled=false','-c','apps._default.destructive_enabled=false','-c','apps._default.open_world_enabled=false','-c','apps.'+connector+'.enabled=true','--output-schema',schemaFile,'--json','-'];
  const skill=await mobbinGuidance();
  const query=String(pattern).slice(0,300);
  const prompt='Use the Mobbin search connector for this generic web interface pattern: '+query+'. Apply the supplied Mobbin skills to this reference search only. Do not use any other app, create a collection, or modify anything. Return at most two first-hand visible matches with their exact mobbin_url. If unavailable or no relevant result, return an empty list.\n'+skill;
  try {
    ctx.log?.('Looking for a structural precedent in Mobbin.');
    const output=await command('codex',args,{cwd,input:prompt,timeout:90000,maxBytes:16*1024*1024});
    let answer;const receipts=[];
    for(const line of output.split('\n')) {
      let e;try{e=JSON.parse(line);}catch{continue;}
      const i=e.item;
      if(e.type==='item.completed' && i?.type==='agent_message')answer=i.text;
      if(i?.type==='mcp_tool_call' && JSON.stringify([i.server,i.tool]).toLowerCase().includes('mobbin') && i.result)receipts.push(JSON.stringify(i.result));
    }
    const items=(JSON.parse(answer||'{}').items||[]).filter(r=>{
      if(topics.size && !sharedWords(topics,r.observation))return false;
      if(item && [r.app,r.observation].some(text=>String(text || '').match(visualComparison)) && !hasVisualComparison(item))return false;
      try{const u=new URL(r.url);return u.protocol==='https:' && (u.hostname==='mobbin.com'||u.hostname.endsWith('.mobbin.com')) && receipts.some(raw=>raw.includes(r.url));}catch{return false;}
    });
    if(items.length)return {status:'referenced',items};
  } catch { /* The provider is optional. A missing precedent must not be invented. */ }
  ctx.log?.('No verified Mobbin reference was returned. The proposal uses the supplied brand and site evidence.');
  return {status:'No verified reference available',items:[]};
}

