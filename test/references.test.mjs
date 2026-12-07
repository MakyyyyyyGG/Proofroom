import test from 'node:test';
import assert from 'node:assert/strict';
import { layoutReferences, mobbinReferences } from '../lib/references.mjs';

const gallery='https://www.framer.com/community/gallery/';
const brand='https://www.awwwards.com/sites/the-brand-identity';
const stage='https://www.framer.com/marketplace/components/editorial-stage/';
const html=body=>new Response(body,{headers:{'content-type':'text/html'}});

test('a gallery concept pairs a verified whole site with a structural example in either mode',async t=>{
  const titles=new Map([[brand,'The Brand Identity - Awwwards Honorable Mention'],[stage,'Editorial Stage — Free Component for Framer']]);
  const requests=[];
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    requests.push(url);
    assert.equal(options.redirect,'error');
    assert.deepEqual(options.headers,{accept:'text/html'});
    return html('<title>'+(titles.get(url) || 'Search results')+'</title>');
  });
  for(const mode of ['analysis','implementation']) {
    const result=await layoutReferences({config:{mode}},{element:'Editorial project gallery grid',evidence:'PRIVATE-FIXTURE-DETAIL'});
    assert.deepEqual(result.items.map(item=>item.url),[brand,stage]);
    assert.ok(result.items.every(item=>item.observation && item.application && item.source==='curated'));
    assert.equal(result.items[0].kind,'website');
  }
  assert.ok(requests.every(url=>!url.includes('PRIVATE') && !new URL(url).search));
});

test('live discovery accepts only a category-listed Framer entry with a matching title and specific layout detail',async t=>{
  const listed=gallery+'example-clinic/';
  const entries=[{name:'External',url:'https://other.invalid/project/'},{name:'A removed site',url:gallery+'gone/'},{name:'Example clinic',url:listed}];
  const category=gallery+'categories/medical/';
  const calls=[];
  t.mock.method(globalThis,'fetch',async url=>{
    calls.push(url);
    if(url===category) return html('<script type="application/ld+json">'+JSON.stringify({'@type':'ItemList',itemListElement:entries})+'</script>');
    if(url===listed) return html('<title>Example clinic — Framer Gallery</title><article><p>The practice uses a two-column layout for each treatment.</p></article>');
    return html('<title>Missing entry</title><article>oversized headlines</article>');
  });
  const result=await layoutReferences({config:{}},{element:'Medical practice',evidence:'PRIVATE-FIXTURE-DETAIL'});
  assert.equal(result.status,'referenced');
  assert.deepEqual(result.items.map(item=>item.url),[listed]);
  assert.equal(result.items[0].source,'live-gallery');
  assert.match(result.items[0].observation,/two-column layout/);
  assert.deepEqual(calls.sort(),[category,gallery+'gone/',listed].sort());
});

test('missing, unrelated or offline entries cannot become reference claims',async t=>{
  let calls=0;
  t.mock.method(globalThis,'fetch',async()=>{calls++;throw Error('offline');});
  const unmatched=await layoutReferences({config:{}},{element:'Mnemonic'});
  assert.deepEqual(unmatched.items,[]);assert.equal(calls,0);
  const missing=await layoutReferences({config:{}},{element:'Typeface specimen'});
  assert.deepEqual(missing.items,[]);assert.match(missing.status,/could not be verified/);
});

test('comparison language in a task or guardrail cannot qualify an image slider',async t=>{
  const calls=[];
  t.mock.method(globalThis,'fetch',async url=>{calls.push(url);return html('<title>Before - After Slide</title>');});
  const item={element:'Departure times',evidence:'Read both schedules before choosing a flight.',
    referencePattern:'Before and after image slider',designBrief:{decision:'Compare morning departures before booking.',
      improve:'Make the departure time easy to find.',preserve:'Keep the toggle.',guardrail:'Avoid a before and after slider.'}};
  assert.deepEqual((await layoutReferences({},item)).items,[]);
  assert.deepEqual((await layoutReferences({},{...item,designBrief:{...item.designBrief,improve:'Use a before and after slider for the flight times.'}})).items,[]);
  assert.deepEqual(calls,[]);
  const visual=await layoutReferences({},{element:'Photo restoration',designBrief:{decision:'Use the image comparison slider to inspect the restored photo.'}});
  assert.deepEqual(visual.items.map(i=>i.url),['https://www.framer.com/marketplace/components/before-after-slide/']);
});

test('a scoped brief selects a documented treatment from the audited site with its route and capture',async t=>{
  const local='/api/artifacts/run/inventory.png';
  const capture='/api/artifacts/run/departs.png';
  const full='/api/artifacts/run/departs-full.png';
  const phrase='Departure times sit beside each flight number.';
  const layouts=[
    {path:'/private',role:'staff',desktop:local,preserve:[phrase]},
    {path:'/schedule',role:'public',desktop:capture,preserve:[phrase]},
    {path:'/missing',role:'public',preserve:[phrase]}
  ];
  const ctx={nodes:{audit:{result:{layouts}},baseline:{result:{pages:[
    {path:'/schedule',role:'public',supplied:{desktop:{screenshot:capture,fullPage:full}},local:{desktop:{screenshot:local,fullPage:local}}}
  ]}}}};
  const calls=[];
  t.mock.method(globalThis,'fetch',async url=>{calls.push(url);return html('<title>Unrelated listing</title>');});
  const item={path:'/flights',role:'public',element:'Hero headline',referencePattern:'Editorial project gallery grid',
    designBrief:{decision:'Which flight departs first?',improve:'Compare departure times before booking.',
      preserve:'Keep the flight number visible.',guardrail:'Avoid a portfolio grid.'}};
  const {items}=await layoutReferences(ctx,item);
  assert.equal(items.length,1);
  assert.deepEqual([items[0].source,items[0].path,items[0].url],['captured-site','/schedule',full]);
  assert.ok(items[0].observation.includes(phrase));
  assert.deepEqual(calls,[]);
});

test('a weak suggested interaction also skips the implementation-mode connector fallback',async()=>{
  const result=await mobbinReferences({config:{provider:'codex'}},'Before and after image slider',{
    designBrief:{decision:'Make a price comparison before booking.',improve:'Identify departure times.'}
  });
  assert.deepEqual(result.items,[]);
  assert.equal(result.status,'No matching interaction reference');
});

test('a site capture can supply concrete label order without a written audit strength',async()=>{
  const url='/api/artifacts/run/clinic.png';
  const ctx={nodes:{baseline:{result:{pages:[{path:'/visit',role:'public',desktop:{screenshot:url,
    layoutEvidence:{viewport:{height:900}},visualAnchors:[{label:'Check-in time',top:90},{label:'Arrive at reception',top:126}]}}]}},
    audit:{result:{layouts:[{role:'public',path:'/visit',desktop:url}]}}}};
  const result=await layoutReferences(ctx,{path:'/welcome',role:'public',element:'Arrival instructions',designBrief:{decision:'Where is reception?'}});
  assert.deepEqual(result.items.map(r=>[r.path,r.url]),[['/visit',url]]);
  assert.match(result.items[0].observation,/“Check-in time” above “Arrive at reception”/);
});

test('an industry gallery must document a treatment relevant to the decision',async t=>{
  const entries=[{name:'Clinic A',url:gallery+'clinic-a/'},{name:'Clinic B',url:gallery+'clinic-b/'}];
  t.mock.method(globalThis,'fetch',async url=>{
    if(url.endsWith('categories/medical/')) return html('<script type="application/ld+json">'+JSON.stringify({'@type':'ItemList',itemListElement:entries})+'</script>');
    const first=url===entries[0].url;
    return html('<title>'+entries[first?0:1].name+' — Framer Gallery</title><article>'+
      (first?'The waiting room photographs fill a project grid.':'The practice uses a two-column layout to explain treatment eligibility.')+'</article>');
  });
  const {items}=await layoutReferences({config:{siteType:'medical'}},{element:'Service introduction',
    designBrief:{decision:'Determine treatment eligibility.',improve:'Make the conditions easier to read.'}});
  assert.deepEqual(items.map(r=>r.url),[entries[1].url]);
  assert.match(items[0].observation,/two-column layout to explain treatment eligibility/);
});
