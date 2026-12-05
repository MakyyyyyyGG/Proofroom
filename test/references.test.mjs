import test from 'node:test';
import assert from 'node:assert/strict';
import { layoutReferences } from '../lib/references.mjs';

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
  const missing=await layoutReferences({config:{}},{element:'Hero specimen'});
  assert.deepEqual(missing.items,[]);assert.match(missing.status,/could not be verified/);
});
