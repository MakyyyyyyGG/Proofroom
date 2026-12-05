import { mkdir, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { command, saveJSON } from './project.mjs';

const guidelinesURL='https://raw.githubusercontent.com/vercel-labs/web-interface-guidelines/main/command.md';
// These observations describe the listed public examples. Only their fixed publisher URLs leave the machine.
const marketplace='https://www.framer.com/marketplace/';
const gallery='https://www.framer.com/community/gallery/';
const precedents=[
  {
    app:'Utopia · Fluid type scale calculator',title:'Fluid type scale calculator | Utopia',url:'https://utopia.fyi/type/calculator/',site:true,
    pattern:/\b(typographic scales?|type scales?|modular scales?|calculator|numeric controls?|font sizes?|base and ratio|output pane)\b/gi,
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
    pattern:/\b(alerts?|callouts?|notifications?|notices?|message list)\b/gi,
    observation:'The component’s update list identifies each message with a title, a description and a date. Its unread count appears on the bell.',
    application:'Give each real message a readable identity and let a state marker carry one consistent meaning.',
  },
  {
    app:'Awwwards · Pangram Pangram Foundry',title:'Pangram Pangram Foundry',url:'https://www.awwwards.com/sites/pangram-pangram-foundry',site:true,
    pattern:/\b(hero|masthead|headline|typograph\w*|typeface|specimens?|product launch|opening composition|landing page)\b/gi,
    observation:'The Eiko launch puts enormous letterforms over a single image. A small caption anchors one corner, and the product itself demonstrates what is being sold.',
    application:'Give one existing product example the largest area. Keep the surrounding title, explanation and primary action on a quieter scale.',
  },{
    app:'Awwwards · The Brand Identity',title:'The Brand Identity',url:'https://www.awwwards.com/sites/the-brand-identity',site:true,
    pattern:/\b(galler\w*|editorial|collections?|catalog\w*|portfolio|stories|archive|grid|exhibits?|component library)\b/gi,
    observation:'The archived desktop design uses four aligned project columns. Each image leads into its small category and headline, with the next row repeating those positions.',
    application:'Use the site’s strongest existing examples as the entry points. Align their captions so visitors can compare them without equally weighting every piece of text.',
  },{
    app:'Framer Gallery · Blaze Type Guide',title:'Blaze Type Guide',url:gallery+'blaze-type-guide/',site:true,
    pattern:/\b(type (?:design|guide)|typeface|typograph\w*|guide|book|teaching|learning|headline|product launch)\b/gi,
    observation:'A small display-serif title sits above a huge red, three-line teaching promise. The book action remains visible in the upper-right corner of the otherwise sparse opening.',
    application:'Use the project’s own type and voice to articulate one promise, while keeping its existing main action distinct and reachable.',
  },{
    app:'Framer Gallery · Regen Toolkit',title:'Regen Toolkit',url:gallery+'regen-toolkit/',site:true,
    pattern:/\b(library|case stud\w*|toolkit|filters?|discover\w*|resources?|searchable|catalog\w*|listing|component gallery)\b/gi,
    observation:'The library opens with a short introduction and a featured case study. Visitors can then search the collection and combine filters to narrow the results.',
    application:'Establish what an entry contains with one featured example, then make the existing collection easy to navigate at a glance.',
  },{
    app:'Framer · Editorial Stage',title:'Editorial Stage',url:marketplace+'components/editorial-stage/',
    pattern:/\b(galler\w*|collection|catalog\w*|editorial|portfolio|showcase|examples?|components?|specimens?)\b/gi,
    observation:'A large image shares the stage with a contrasting text panel. A short row beneath identifies the other stories. The mobile composition stacks image and text.',
    application:'Give a representative example a clear focal area. Use the existing section names to make the rest of the collection easy to scan.',
  },{
    app:'Framer · Before - After Slide',title:'Before - After Slide',url:marketplace+'components/before-after-slide/',
    pattern:/\b(before.and.after|before.after|before|after state|compar(?:e|ing|ison)|original and|toggle|transformation)\b/gi,
    observation:'The two versions of a landscape share the same crop. A narrow divider and a small, high-contrast handle reveal the change in place.',
    application:'Align comparable states to a common frame and clearly label both. Keep existing keyboard and touch controls.',
  },{
    app:'Framer · Press Testimonials',title:'Press Testimonials',url:marketplace+'components/press-testimonials/',
    pattern:/\b(testimonials?|attribution|quotes?|endorsements?|credibility|trust strip|logo (?:strip|wall|marquee)|social proof)\b/gi,
    observation:'A large quotation sits above a compact attribution. A separate row of names lets readers choose another quote without crowding the current one.',
    application:'Give a statement and its real source a readable hierarchy. Identify illustrative or satirical material as such and use only existing claims.',
  },{
    app:'Framer · Contents',title:'Contents',url:marketplace+'components/contents/',
    pattern:/\b(navigat\w*|nav|contents|chapters?|index|jump|section links?|wayfinding|long read|table of contents)\b/gi,
    observation:'The contents rail aligns short section names and marks the active heading with a single dot. The publisher shows the compact mobile version as a dropdown.',
    application:'Group existing section destinations into a short outline and make the current location identifiable on narrow screens.',
  },{
    app:'Framer · NR MultiStep Form',title:'NR — MultiStep Form',url:marketplace+'components/nr-multistep-form/',
    pattern:/\b(forms?|fields?|validat\w*|checkout|sign.?up|submission|inputs?|onboarding)\b/gi,
    observation:'A narrow form places the step indicator above its heading. Related short fields share one row, and a single action closes the group.',
    application:'Group related fields and give the current action a clear place. Preserve the existing steps and field requirements.',
  },{
    app:'Framer · Fixedpoint',title:'Fixedpoint',url:marketplace+'templates/fixedpoint/',
    pattern:/\b(opening hours|weekend hours|contact|book(?:ing)?|plumb\w*|service area|local service|emergency|estimate|appointment)\b/gi,
    observation:'The booking and call actions sit together directly below the service description. A compact availability line stays immediately below them.',
    application:'Place the existing timing or availability detail beside the action a customer can actually take.',
  },{
    app:'Framer · Table Stakes',title:'Table Stakes',url:marketplace+'components/table-stakes/',
    pattern:/\b(dashboard|data table|table rows?|sort(?:ing)?|filter(?:ing)?|directory|schedule|search results?|records?)\b/gi,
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
async function discoverGalleryReference(category) {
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
    for(const [pattern,application] of describedLayouts) {
      const phrase=about.match(pattern)?.[0];
      if(phrase) return {app:'Framer Gallery · '+entry.name,url:entry.url,observation:'The gallery’s project description identifies “'+phrase+'” in this site’s design.',application,source:'live-gallery',kind:'website'};
    }
    return null;
  }));
  return results.find(Boolean);
}

export async function layoutReferences(ctx,item) {
  const task=ctx.nodes?.audit?.result?.layouts?.find(layout=>layout.path===item.path && layout.role===item.role)?.visitorTask;
  const ranked=precedents.map(entry=>{
    const hits=value=>Math.min(4,String(value || '').match(entry.pattern)?.length || 0);
    const score=8*hits(item.element)+5*hits(item.referencePattern)+2*hits(item.fix)+hits(item.evidence)+hits(task)+hits(ctx.config?.siteType);
    return {entry,score};
  }).filter(candidate=>candidate.score>0).sort((a,b)=>b.score-a.score);
  const broad=!item.patternTitle && /\b(hero|opening|gallery|layout|catalog\w*|showcase|landing|masthead|library|collection)\b/i.test([item.element,item.referencePattern,item.fix].join(' '));
  const category=categories.find(([,pattern])=>pattern.test([task,ctx.config?.siteType,item.element,item.evidence,item.fix].join(' ')))?.[0];
  const selected=(item.patternTitle?ranked.filter(x=>!x.entry.site):ranked).slice(0,3).map(x=>x.entry);
  const bestSite=ranked.find(x=>x.entry.site)?.entry;
  if(broad && bestSite && !selected.includes(bestSite)) selected.push(bestSite);
  const [live,...curated]=await Promise.all([
    !item.patternTitle && category && (broad || !ranked.length)?discoverGalleryReference(category):null,
    ...selected.map(async entry=>{
      const title=documentTitle(await publicHTML(entry.url));
      if(!(title===entry.title || title?.startsWith(entry.title+' — ') || title?.startsWith(entry.title+' - '))) return null;
      const {app,url,observation,application}=entry;
      return {app,url,observation,application,source:'curated',kind:entry.site?'website':'marketplace'};
    })
  ]);
  const verified=curated.filter(Boolean);
  const site=live || (broad && verified.find(reference=>reference.kind==='website'));
  const second=site && verified.find(reference=>reference.kind!=='website' && reference.url!==site.url);
  const items=[];
  for(const reference of [site,second,...verified]) {
    if(reference && !items.some(item=>item.url===reference.url)) items.push(reference);
    if(items.length===(item.patternTitle?1:2)) break;
  }
  return {status:items.length?'referenced':ranked.length || category?'Matching reference pages could not be verified. Use the captured site and its design guidance.':'No matching layout reference. Use the captured site and its design guidance.',items};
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
export async function mobbinReferences(ctx,pattern) {
  if(!pattern?.trim())return {status:'not needed',items:[]};
  if(ctx.config?.provider && ctx.config.provider!=='codex')return {status:'Mobbin requires the Codex connector',items:[]};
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
      try{const u=new URL(r.url);return u.protocol==='https:' && (u.hostname==='mobbin.com'||u.hostname.endsWith('.mobbin.com')) && receipts.some(raw=>raw.includes(r.url));}catch{return false;}
    });
    if(items.length)return {status:'referenced',items};
  } catch { /* The provider is optional. A missing precedent must not be invented. */ }
  ctx.log?.('No verified Mobbin reference was returned. The proposal uses the supplied brand and site evidence.');
  return {status:'No verified reference available',items:[]};
}

