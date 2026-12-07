import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import AxeBuilder from '@axe-core/playwright';
import { PNG } from 'pngjs';
import { dynamicSegment, linkBudget, matchesTemplate, repositoryRoutes, sitemapRoutes, sitePath } from './site-routes.mjs';
import { primaryNavigation } from './navigation.mjs';
import { captureScrollingOverview, overviewLimit, prepareCapture, settleCapturePosition } from './capture-motion.mjs';
import { measureComparisonState } from './comparison-frames.mjs';

const viewports = {desktop:{width:1440,height:900}, mobile:{width:390,height:844}};
const publicRole = { name:'Public', urls:[] };
const noop = () => {};
const reason = error => String(error?.message || error).split('\n')[0].slice(0,350);
const origin = value => new URL(value).origin;
const sourceRoles = ctx => [publicRole, ...(ctx.config.roles || []).filter(r => r.name && r.name.toLowerCase() !== 'public')];
function captureSources(ctx,canonical) {
  const local=ctx.localUrl, supplied=ctx.config.previewUrl;
  if(!local && !supplied)throw Error('A website URL or running repository preview is required.');
  if(!supplied || (local && ctx.config.repoUrl && new URL(local).href===new URL(supplied).href))return [['local',local]];
  return [['supplied',canonical || supplied],...(local?[['local',local]]:[])];
}
async function canonicalSeed(browser,supplied) {
  const context=await browser.newContext();
  try {
    let current=new URL(supplied);
    for(let i=0;i<10;i++) {
      const response=await context.request.get(current.href,{maxRedirects:0,timeout:12000});
      const status=response.status(), location=response.headers().location;
      await response.dispose();
      if(status<300 || status>=400 || !location)return current.href;
      const next=new URL(location,current);
      if(!['http:','https:'].includes(next.protocol) || next.username || next.password || !sitePath(next.href,next.href))return supplied;
      if(next.origin!==current.origin && /(?:^|\/)(?:login|signin|oauth2?|authorize|sso)(?:\/|$)/i.test(next.pathname))return supplied;
      current=next;
    }
    return supplied;
  } catch {return supplied;}
  finally {await context.close();}
}

export async function launchBrowser() {
  try { return await chromium.launch(); }
  catch (error) {
    if (!/executable doesn't exist|executable doesn't|missing|not found/i.test(error.message)) throw error;
    for (const candidate of [process.env.PROOFROOM_CHROME,
      'C:/Program Files/Google/Chrome/Application/chrome.exe',
      'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe']) {
      if (candidate && existsSync(candidate)) return chromium.launch({executablePath:candidate});
    }
    throw new Error('Browser unavailable. Run npx playwright install chromium or set PROOFROOM_CHROME to Chrome/Edge.');
  }
}

async function storageFor(role, supplied, target) {
  if (!role.storageState) return undefined;
  const state = typeof role.storageState === 'string' ? JSON.parse(await readFile(role.storageState, 'utf8')) : role.storageState;
  const from = new URL(supplied), to = new URL(target);
  if (!Array.isArray(state.cookies) || !Array.isArray(state.origins)) throw new Error('Invalid Playwright storage state for ' + role.name);
  const cookies = state.cookies.filter(cookie => {
    const domain = cookie.domain.replace(/^\./,'').toLowerCase();
    return from.hostname === domain || from.hostname.endsWith('.' + domain);
  }).map(cookie => from.hostname === to.hostname ? cookie : {...cookie,domain:to.hostname,secure:to.protocol === 'https:',sameSite:to.protocol === 'https:' ? cookie.sameSite : 'Lax'});
  return {cookies,origins:state.origins.filter(item => item.origin === from.origin).map(item => ({...item,origin:to.origin}))};
}

async function guardedContext(browser, ctx, role, target, viewport=viewports.desktop, retainedState) {
  const context = await browser.newContext({
    viewport, deviceScaleFactor:1, reducedMotion:'reduce', serviceWorkers:'block', acceptDownloads:false,
    storageState:retainedState || await storageFor(role,ctx.config.previewUrl,target),
    ...(viewport.width < 600 ? {isMobile:true,hasTouch:true} : {}),
  });
  context.setDefaultTimeout(5500);
  context.setDefaultNavigationTimeout(18000);
  const guard = {fixture:null,requests:[],mocks:[],formSmoke:false,interacting:false,submitUrl:null};
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (!['http:','https:'].includes(url.protocol)) return route.continue();
    const same = url.origin === origin(target);
    const write = !['GET','HEAD','OPTIONS'].includes(request.method());
    const readAPI=['fetch','xhr'].includes(request.resourceType());
    const frameworkRead=same && (url.pathname.startsWith('/_next/') || request.headers().rsc==='1');
    const mock = guard.mocks.find(m => m.path === url.pathname && (!m.method || m.method.toUpperCase() === request.method()));
    const nativeSubmission=request.isNavigationRequest() && guard.submitUrl===url.origin+url.pathname;
    if (guard.fixture && (mock || write || nativeSubmission || (guard.interacting && readAPI && !frameworkRead) || (guard.formSmoke && readAPI))) {
      guard.requests.push({method:request.method(),path:url.pathname});
      if (mock) {
        if (mock.delayMs || guard.fixture === 'loading') await new Promise(resolve=>setTimeout(resolve, Math.min(2000,Number(mock.delayMs)||700)));
        return route.fulfill({status:mock.status || 200,contentType:'application/json',body:JSON.stringify(mock.body ?? {})});
      }
      const error = guard.fixture === 'error';
      if (request.isNavigationRequest()) return route.fulfill({status:error ? 422 : 200,contentType:'text/html',body:'<!doctype html><title>Simulated submission response</title><main>Simulated frontend test response</main>'});
      return route.fulfill({status:error ? 422 : 200,contentType:'application/json',body:JSON.stringify(error ? {success:false,error:'Simulated validation error',message:'Simulated validation error'} : {success:true,ok:true,id:'qa-fixture',data:{},message:'Simulated success'})});
    }
    if (guard.interacting && !same) return route.abort();
    if (write || (request.isNavigationRequest() && (!same || /\/(?:log[-_]?out|sign[-_]?out|unsubscribe|delete|remove-account)(?:\/|[?#]|$)/i.test(url.pathname)))) return route.abort();
    if (request.isNavigationRequest() && request.method() === 'GET' && /[?&](?:action|do)=(?:delete|logout|unsubscribe)/i.test(url.search)) return route.abort();
    return route.continue();
  });
  if (context.routeWebSocket) await context.routeWebSocket('**/*', socket => socket.close());
  return {context,guard};
}

const visitorUrlHint = 'Enter the visitor-facing website URL or its GitHub repository root.';
async function openPage(page, url) {
  const res = await page.goto(url,{waitUntil:'domcontentloaded'});
  const status = res?.status() || 0;
  if (status >= 400 || status === 0) throw Object.assign(new Error('HTTP ' + status + ' at ' + new URL(url).pathname),{httpStatus:status});
  const type = res.headers()['content-type'] || '';
  if (type && !/html/i.test(type)) throw Object.assign(new Error('The response is a ' + type.split(';')[0] + ' document.'),{excluded:true});
  await page.locator('body').waitFor({state:'attached'});
  await page.waitForLoadState('load',{timeout:6000}).catch(noop);
  const redirected = new URL(page.url());
  if (origin(url) !== redirected.origin) throw new Error('Navigation left the project origin');
  const loginPath = /(?:^|\/)(?:log[-_]?in|sign[-_]?in|auth)(?:\/|$)/i;
  if (loginPath.test(redirected.pathname) && !loginPath.test(new URL(url).pathname)) throw new Error('Redirected to sign-in. Supply a valid test role.');
  return status;
}

export async function discover(ctx,targets) {
  const renderedOnly=Boolean(ctx.config.mode);
  const fileRoutes = !renderedOnly && ctx.localUrl ? await repositoryRoutes(path.resolve(ctx.sourceDir, ctx.config.appDir || '.')) : [];
  const templates = fileRoutes.filter(x => dynamicSegment.test(x)).sort((a,b) => b.length-a.length);
  const browser = await launchBrowser(), pages = [], gaps = [];
  try {
    const supplied=captureSources(ctx).some(([kind])=>kind==='supplied');
    if(renderedOnly && supplied && !sitePath(ctx.config.previewUrl,ctx.config.previewUrl))
      throw Error('This URL points to a file or operational endpoint. '+visitorUrlHint);
    const canonical=supplied ? (targets && ctx.nodes?.discover?.result?.canonicalPreviewUrl || await canonicalSeed(browser,ctx.config.previewUrl)) : '';
    const variants=captureSources(ctx,canonical);
    const base=canonical || ctx.localUrl;
    if(renderedOnly && !sitePath(base,base)) throw Error('This URL points to a file or operational endpoint. '+visitorUrlHint);
    const originalBase=ctx.config.previewUrl;
    ctx={...ctx,config:{...ctx.config,previewUrl:base}};
    const bases = [...new Set(targets || variants.map(([,value])=>value))];
    const maps = [];
    for (const url of bases) {
      const requestContext = await browser.newContext();
      try { const map = await sitemapRoutes(url,requestContext); maps.push(...map.paths); gaps.push(...map.warnings); }
      finally { await requestContext.close(); }
    }
    for (const role of sourceRoles(ctx)) {
      const known = new Map(), queue = [], budget=linkBudget();
      const primary=new Set(), children=new Set(), observedNavigation=new Set();
      function seed(value, source, relativeTo=base) {
        const p = sitePath(value,relativeTo);
        if (!p || known.has(p) || dynamicSegment.test(p.split('?')[0].replace(/%5B/gi,'[').replace(/%5D/gi,']'))) return;
        const entry = {url:new URL(p,base).href,path:p,role:role.name,template:templates.find(t=>matchesTemplate(t,p)) || p.split('?')[0],source,status:'pending'};
        const limit=budget(source,p,entry.template);
        known.set(p,entry);pages.push(entry);
        if(limit) {entry.status='blocked';entry.crawlLimited=true;entry.reason=limit;}
        else queue.push(entry);
      }
      seed(base,'preview');
      for (const value of [...(ctx.config.extraUrls || []),...(role.urls || [])]) {
        if (sitePath(value,base)) seed(value,'provided');
        else if(originalBase && sitePath(value,originalBase))seed(sitePath(value,originalBase),'provided');
        else gaps.push({role:role.name,page:String(value).split('?')[0],reason:'Provided URL falls outside the same-origin page inventory.'});
      }
      for (const p of fileRoutes.filter(x=>!dynamicSegment.test(x))) seed(p,'source');
      for (const p of maps) seed(p,'sitemap');
      const sessions=[];
      try {
        for (const target of bases) {
          try { const {context}=await guardedContext(browser,ctx,role,target); sessions.push({target,context,page:await context.newPage()}); }
          catch (error) { gaps.push({role:role.name,page:target,reason:reason(error)}); }
        }
        for (let index=0;index<queue.length;index++) {
          const entry = queue[index];
          if(index && index%20===0) await ctx.log?.('Inventory: visited '+index+' of '+queue.length+' known URLs for '+role.name);
          let reachable = false; const errors=[], exclusions=[];
          for (const {target,page} of sessions) {
            try {
              await openPage(page,new URL(entry.path,target).href);
              let links;
              if(renderedOnly) {
                links=[];
                const skipped=[];
                for(const viewport of Object.values(viewports)) {
                  await page.setViewportSize(viewport);
                  const observed=await page.evaluate(pageSynopsis,'links');
                  if(observed.excluded) skipped.push(observed.excluded);
                  else {
                    links.push(...observed.links);
                    if(ctx.config.pipelineVersion===1 && !observedNavigation.has(target)) {
                      const nav=await primaryNavigation(page);
                      for(const [urls,collection] of [[nav.primary,primary],[nav.children,children]])for(const href of urls) {
                        const route=sitePath(href,target);
                        if(route){collection.add(route);links.push(href);}
                      }
                    }
                  }
                }
                if(skipped.length===Object.keys(viewports).length) {exclusions.push(...skipped);continue;}
                observedNavigation.add(target);
              } else links=await page.locator('a[href],area[href]').evaluateAll(items=>items.map(x=>x.href));
              for (const href of links) seed(href,'link',target);
              reachable=true;
            } catch (error) { (renderedOnly && error.excluded ? exclusions : errors).push(reason(error)); }
          }
          entry.status = reachable ? 'checked' : exclusions.length && !errors.length ? 'excluded' : 'blocked';
          if (!reachable) entry.reason=[...new Set([...exclusions,...errors])].join(' / ') || 'Browser session unavailable for this role';
          if(entry.status==='excluded' && entry.source==='preview' && !ctx.config.roles?.length && !ctx.config.extraUrls?.length)
            throw Error(entry.path+' — '+entry.reason+' '+visitorUrlHint);
        }
      } finally { await Promise.all(sessions.map(s=>s.context.close())); }
      const ordered=ctx.config.pipelineVersion===1 ? [...new Set([...(known.has('/')?['/']:[]),...primary,...children])] : [];
      for(const [index,route] of ordered.entries())if(known.has(route))known.get(route).navigationOrder=index;
      await ctx.log?.('Discovered ' + known.size + ' URLs for ' + role.name);
    }
    for (const template of templates) if (!pages.some(entry=>matchesTemplate(template,entry.path))) gaps.push({page:template,reason:'Dynamic route has no concrete URL. Add a representative URL to the project.'});
    const inventory=pages.filter(p=>p.status!=='excluded');
    return {pages:inventory,canonicalPreviewUrl:canonical || null,excluded:pages.filter(p=>p.status==='excluded').map(p=>({page:p.path,role:p.role,reason:p.reason})),blocked:[...gaps,...inventory.filter(p=>p.status==='blocked').map(p=>({page:p.path,role:p.role,reason:p.reason}))],templates:[...new Set(inventory.map(p=>p.template))]};
  } finally { await browser.close(); }
}

function pageSynopsis(mode) {
  const ignored='script,style,template,noscript,pre,code,[hidden],[inert],[aria-hidden="true"]';
  const privateCopy='textarea,select,[role="textbox"],[role="searchbox"],[role="combobox"],[contenteditable]:not([contenteditable="false"])';
  const visible = el => !el.closest(ignored) && el.checkVisibility({opacityProperty:true,visibilityProperty:true});
  function copy(el,limit) {
    const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
    const range=document.createRange();
    let result='',node;
    while(result.length<limit && (node=walker.nextNode())) {
      const parent=node.parentElement;
      if(parent.closest(ignored+','+privateCopy)) continue;
      const value=node.textContent.trim();
      if(!value) continue;
      let box=parent;
      while(box && getComputedStyle(box).display==='contents') box=box.parentElement;
      if(!box?.checkVisibility({opacityProperty:true,visibilityProperty:true})) continue;
      range.selectNodeContents(node);
      if([...range.getClientRects()].some(rect=>rect.width && rect.height)) result+=' '+value.replace(/\s+/g,' ');
    }
    return result.trim().slice(0,limit);
  }
  if(mode==='specimens') {
    const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT), markers=[];
    let node;
    while((node=walker.nextNode())) {
      const el=node.parentElement;
      if(el.childElementCount || el.closest(ignored+',a,button,nav')) continue;
      if(/^\s*live example(?:\s*[—–-]\s*.+)?\s*$/i.test(node.textContent) && el.checkVisibility({visibilityProperty:true})) markers.push(el);
    }
    if(markers.length<2) return [];
    const headings=[...document.querySelectorAll('h2,h3,h4')].filter(visible).reverse();
    const specimens=[], seen=new Set();
    for(const marker of markers) {
      let branch=marker;
      for(let panel=branch.parentElement; panel && !panel.matches('body,main,html'); branch=panel,panel=panel.parentElement) {
        if([...panel.querySelectorAll('pre,code')].some(el=>el.checkVisibility({opacityProperty:true,visibilityProperty:true}) && (el.matches('pre') || getComputedStyle(el).display==='block'))) break;
        // A compact caption can wrap onto several lines on a phone. Look for the sibling containing the actual demo.
        const content=[...panel.children].some(el=>el!==branch && el.checkVisibility() &&
          (el.childElementCount || !el.matches('span,small,label,b,strong,i,em')) && el.getBoundingClientRect().height>0);
        if(!content) continue;
        const heading=headings.find(h=>h.compareDocumentPosition(panel)&Node.DOCUMENT_POSITION_FOLLOWING);
        const title=heading && copy(heading,180).replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,'').trim();
        if(title && !seen.has(panel) && !markers.some(other=>other!==marker && panel.contains(other))) {
          seen.add(panel);specimens.push({panel,marker,title});
        }
        break;
      }
    }
    return specimens.length>=2 ? specimens : [];
  }
  const completeCopy=mode==='pipeline-capture' ? copy(document.body,Infinity) : null;
  const text=completeCopy===null ? copy(document.body,1900) : completeCopy.slice(0,1900);
  if(mode) {
    const heading=[...document.querySelectorAll('h1')].find(visible), headingText=heading && copy(heading,180);
    const identity=[document.title,headingText,document.querySelector('meta[name="description"]')?.content].filter(Boolean);
    const machinePurpose=/(?:^|[|:—–-]\s*)(?:instructions (?:for|to) (?:(?:AI|LLM|coding|software|automation) )+agents\b|(?:AI|LLM|coding|software|automation) agent instructions\b|machine-readable (?:instructions|specification)\b|AGENTS\.md(?:$|\s*[|:—–-]))/i;
    if(identity.some(value=>machinePurpose.test(value)) || /\/(?:AGENTS\.md|llms(?:-full)?\.txt)\/?$/i.test(location.pathname))
      return {excluded:'This document provides instructions for software agents.'};
    const visibleCode=[...document.querySelectorAll('pre,code')].some(el=>el.checkVisibility({opacityProperty:true,visibilityProperty:true}));
    const sourceHost=/^(?:raw|gist)\.githubusercontent\.com$/i.test(location.hostname)
      || (location.hostname==='github.com' && /^\/[^/]+\/[^/]+\/(?:blob|tree|raw)\//.test(location.pathname));
    const sourceText=/^(?:<!doctype\s+html|<html\b|(?:import|export)\s+(?:\{|\*|default\s)|(?:const|let|var)\s+[\w$]+\s*=|\{\s*"[^"]+"\s*:)/i;
    const sourceTitle=/^(?:view (?:page )?source|source code|file contents|[\w./-]+\.(?:[cm]?[jt]sx?|css|py|rb|php|ya?ml|toml))(?:$|\s*[|—–-])/i;
    const sourceWrapper=visibleCode && [headingText,document.title].some(name=>name && sourceTitle.test(name))
      && ![...document.querySelectorAll('main p,article p,body > p')].some(el=>visible(el) && copy(el,1));
    if(sourceHost || sourceWrapper || (visibleCode && !text) || (!heading && sourceText.test(text)))
      return {excluded:'This is a raw text or source-code view.'};
  }
  if(mode==='links') {
    const links=[...document.querySelectorAll('a[href],area[href]')].filter(visible).map(el=>el.href);
    return {links};
  }
  const label=el=>(copy(el,180) || el.getAttribute('aria-label') || el.getAttribute('placeholder') || (el.tagName==='INPUT' && ['button','submit'].includes(el.type) ? el.value : '') || (el.labels?.[0] && copy(el.labels[0],180)) || '').trim().slice(0,180);
  let semantics;
  if(completeCopy!==null){
    const destination=(el,attr)=>{
      const value=el.getAttribute(attr);
      if(value===null)return null;
      if(value==='' || value.startsWith('#'))return value;
      try{return new URL(value,document.baseURI).href;}catch{return value;}
    };
    const referenceText=(el,attr)=>(el.getAttribute(attr) || '').split(/\s+/).filter(Boolean)
      .map(id=>document.getElementById(id)?.textContent?.trim() || '');
    semantics={copy:completeCopy,controls:[...document.querySelectorAll('a[href],area[href],button,summary,input,select,textarea,form,audio[controls],video[controls],[role],[tabindex]')]
      .filter(visible).map(el=>[el.tagName,el.getAttribute('role'),el.matches('button,a,input,summary,select,textarea,[tabindex],[role="button"]')?label(el):'',
        destination(el,'href'),destination(el,'action'),destination(el,'formaction'),el.getAttribute('method'),el.getAttribute('type'),el.getAttribute('target'),
        el.matches(':disabled'),el.hasAttribute('required'),el.getAttribute('name'),el.getAttribute('tabindex'),el.getAttribute('title'),
        el.getAttribute('aria-label'),referenceText(el,'aria-labelledby'),referenceText(el,'aria-describedby'),el.getAttribute('aria-expanded'),
        el.getAttribute('aria-checked'),el.getAttribute('aria-disabled'),el.getAttribute('aria-current'),
        el.matches('select')?[...el.options].map(option=>[option.label,option.disabled]):null])};
  }
  const visualAnchors=[];
  const plainCaptions='div,span,small,label';
  for(const selector of ['h1,h2,h3,h4,h5,h6,[role="heading"],section[aria-label],figure[aria-label]','figcaption,p',plainCaptions]) {
    for(const el of document.querySelectorAll(selector)) {
      if(visualAnchors.length>=65) break;
      if(selector===plainCaptions && (el.childElementCount || el.closest(privateCopy))) continue;
      if(!visible(el)) continue;
      const rect=el.getBoundingClientRect(), top=Math.round(rect.top+window.scrollY);
      if(!rect.width || !rect.height || rect.right<=0 || rect.left>=document.documentElement.clientWidth || top<0 || top>=10000) continue;
      const name=(el.getAttribute('aria-label') || copy(el,121)).trim();
      if(selector===plainCaptions && name.split(/\s+/).length<3) continue;
      if(name.length<2 || name.length>120 || visualAnchors.some(a=>a.label===name && Math.abs(a.top-top)<4)) continue;
      const heading = 'h1,h2,h3,h4,h5,h6,[role="heading"]';
      const section = el.closest('section,article,header,nav,main,form,aside,[role="region"],[role="main"]');
      // Only use a heading as the section start when it actually opens that
      // section. Interior paragraphs and secondary headings keep their own row.
      const opens = section && (el===section || (el.matches(heading) &&
        [...section.querySelectorAll(heading)].find(visible)===el));
      const sectionTop = opens ? Math.round(section.getBoundingClientRect().top+window.scrollY) : -1;
      visualAnchors.push({label:name,top,...(sectionTop>=0 && sectionTop<=top?{sectionTop}:{})});
    }
  }
  return {
    ...(semantics?{semantics}:{}),title:document.title, visualAnchors:visualAnchors.sort((a,b)=>a.top-b.top), headings:[...document.querySelectorAll('h1,h2,h3')].filter(visible).map(label).filter(Boolean).slice(0,30),
    controls:[...document.querySelectorAll('button,a[href],summary,input,select,textarea,audio[controls],video[controls],[role="button"],[role="switch"],[role="tab"],[contenteditable="true"],[tabindex]')].filter(el=>visible(el) && !el.disabled).slice(0,60).map(el=>({kind:el.getAttribute('role') || el.tagName.toLowerCase(),label:label(el)})),
    landmarks:[...document.querySelectorAll('main,nav,header,footer,aside,[role="main"]')].filter(visible).map(el=>el.getAttribute('role') || el.tagName.toLowerCase()),
    text,
    overflow:Math.max(0,document.documentElement.scrollWidth-document.documentElement.clientWidth),
    layoutWidth:document.documentElement.clientWidth,forms:[...document.forms].filter(visible).length,
  };
}

// Coordinates are CSS pixels in the initial visual viewport, including independently scrolled panes.
async function measureLayout() {
  const viewport={width:Math.round(visualViewport.width),height:Math.round(visualViewport.height)};
  const heading='h1,h2,h3,h4,h5,h6,[role="heading"]';
  const control='a[href],button,input,select,textarea,summary,[contenteditable]:not([contenteditable="false"]),[role="button"],[role="link"],[role="switch"],[role="tab"],[role="slider"],[role="checkbox"],[role="combobox"],[role="textbox"]';
  const landmark='main,nav,header,footer,aside,form,section,article,[role="main"],[role="navigation"],[role="banner"],[role="complementary"],[role="contentinfo"],[role="region"],[role="search"]';
  const media='img,video,canvas,svg';
  const ignored='script,style,template,noscript,pre,code,[hidden],[inert],[aria-hidden="true"]';
  const privateText='textarea,select,[role="textbox"],[role="searchbox"],[role="combobox"],[contenteditable]:not([contenteditable="false"])';
  const caps={landmark:12,panel:8,heading:12,control:20,text:20,media:4};
  const elements=new Map(), textParents=new Map(), observed=new Set();
  const inFrame=r=>r.width>1 && r.height>1 && r.right>0 && r.bottom>0 && r.left<viewport.width && r.top<viewport.height;
  for(const el of document.body.querySelectorAll('*')) {
    if(el.closest(ignored) || el.parentElement?.closest(privateText+',svg')) continue;
    const rect=el.getBoundingClientRect();
    if(!inFrame(rect) || !el.checkVisibility({visibilityProperty:true,opacityProperty:true})) continue;
    let kind;
    if(el.matches(heading)) kind='heading';
    else if(el.matches(control)) kind='control';
    else if(el.matches(landmark)) kind='landmark';
    else if(el.matches(media)) kind='media';
    else if(el.childElementCount && rect.width>=24 && rect.height>=20) {
      const style=getComputedStyle(el);
      if(['fixed','sticky'].includes(style.position) || (/(scroll|auto)/.test(style.overflowY) && el.scrollHeight>el.clientHeight)) kind='panel';
    }
    if(kind) { elements.set(el,kind);observed.add(el); }
    if(textParents.size>=450 || el.matches(privateText+',input,svg')) continue;
    const nodes=[...el.childNodes].filter(n=>n.nodeType===Node.TEXT_NODE);
    if(nodes.length) { textParents.set(el,nodes);observed.add(el); }
  }
  const regions=[], groups=new Map();
  if(!observed.size) return {viewport,regions};
  // The browser resolves scrollports, transforms and ancestor clipping together.
  const bounds=await new Promise(resolve=>{
    const observer=new IntersectionObserver(entries=>{
      observer.disconnect();
      resolve(new Map(entries.filter(e=>e.isIntersecting && inFrame(e.intersectionRect)).map(e=>[e.target,e.intersectionRect])));
    });
    for(const el of observed) observer.observe(el);
  });
  const box=r=>Object.fromEntries(['x','y','width','height'].map(k=>[k,Math.round(r[k]*10)/10]));
  const clip=(a,b)=>new DOMRect(Math.max(a.left,b.left),Math.max(a.top,b.top),
    Math.max(0,Math.min(a.right,b.right)-Math.max(a.left,b.left)),Math.max(0,Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)));
  function exposed(el,r) {
    for(const x of [0.5,0.07,0.93]) for(const y of [0.5,0.07,0.93]) {
      const hit=document.elementFromPoint(r.x+r.width*x,r.y+r.height*y);
      if(hit && (el.contains(hit) || hit.contains(el))) return true;
    }
    return false;
  }
  const names=new Map(), textRows=[], range=document.createRange();
  for(const [el,nodes] of textParents) {
    const boundary=bounds.get(el);
    if(!boundary) continue;
    for(const node of nodes) {
      range.selectNodeContents(node);
      const rect=range.getBoundingClientRect(), shown=clip(rect,boundary);
      if(!inFrame(shown) || !exposed(el,shown)) continue;
      const source=node.textContent;
      if(!/[\p{L}\p{N}]/u.test(source) || /[<>{}`]|=>|(?:^|\s)(?:function|const|let|import|export)\s+\w+/.test(source)) continue;
      let value=source;
      // Overflowing text can paint outside its element. Keep only characters hit in the viewport.
      if(shown.width+1<rect.width || shown.height+1<rect.height) {
        value='';
        for(let i=0;i<Math.min(160,source.length) && value.length<80;i++) {
          range.setStart(node,i);range.setEnd(node,i+1);
          const glyph=range.getBoundingClientRect(), x=glyph.x+glyph.width/2, y=glyph.y+glyph.height/2;
          const hit=document.elementFromPoint(x,y);
          if(hit && el.contains(hit)) value+=source[i];
        }
      }
      value=value.trim().replace(/\s+/g,' ').slice(0,80);
      const owner=el.closest(heading+','+control);
      const field=el.closest('label')?.control;
      if(value) for(const target of [owner,field]) {
        if(target) names.set(target,((names.get(target)||'')+' '+value).trim().slice(0,80));
      }
      if(!owner) textRows.push({el,label:value || 'text',rect,shown});
    }
  }
  const owners=[],seen=new Set(),counts={};
  function add(el,kind,label,rect,shown) {
    if((counts[kind]||0)>=caps[kind]) return;
    const original=box(rect), clipped=box(shown);
    const key=[kind,label,original.x,original.y,original.width,original.height].join('|');
    if(seen.has(key)) return;
    seen.add(key);
    counts[kind]=(counts[kind]||0)+1;
    const row={kind,label,...original};
    // Describe painted cues around visible content without collecting CSS selectors or text.
    if(['heading','control','text'].includes(kind)) {
      const cues=[];
      for(let node=el,depth=0;node && node!==document.body && depth<4;node=node.parentElement,depth++) {
        const style=getComputedStyle(node), box=node.getBoundingClientRect(), marks=[];
        const border=parseFloat(style.borderLeftWidth);
        if(border>=3 && border>parseFloat(style.borderRightWidth)) marks.push('left rail');
        if(style.backgroundImage.includes('gradient(')) marks.push('gradient');
        const fill=!['transparent','rgba(0, 0, 0, 0)'].includes(style.backgroundColor);
        if((fill || border>0 || style.backgroundImage.includes('gradient(')) && parseFloat(style.borderTopLeftRadius)>=6)
          marks.push(box.height<=52 && parseFloat(style.borderTopLeftRadius)>=box.height/2?'pill shape':'rounded surface');
        if(marks.length)cues.push({depth,marks});
      }
      if(cues.length)row.visualCues=cues;
    }
    if(kind==='landmark' || kind==='panel') {
      groups.set(el,regions.length);
      const style=getComputedStyle(el);
      if(['fixed','sticky'].includes(style.position)) row.position=style.position;
      if(/scroll|auto/.test(style.overflowY) && el.scrollHeight>el.clientHeight)
        row.scroll={top:Math.round(el.scrollTop),clientHeight:el.clientHeight,scrollHeight:el.scrollHeight};
    }
    if(Object.keys(original).some(k=>original[k]!==clipped[k])) row.visibleBox=clipped;
    regions.push(row);owners.push(el);
  }
  for(const [el,kind] of elements) {
    const shown=bounds.get(el);
    if(!shown || !exposed(el,shown)) continue;
    add(el,kind,names.get(el) || el.localName,el.getBoundingClientRect(),shown);
  }
  for(const {el,label,rect,shown} of textRows) add(el,'text',label,rect,shown);
  for(const [index,el] of owners.entries()) {
    for(let parent=regions[index].kind==='text'?el:el.parentElement;parent;parent=parent.parentElement) if(groups.has(parent)) {
      regions[index].parent=groups.get(parent);break;
    }
  }
  return {viewport,regions};
}

function visualDifference(first, second) {
  const a = PNG.sync.read(first), b = PNG.sync.read(second);
  if (a.width!==b.width || a.height!==b.height) return 1;
  let different=0, samples=0;
  for (let y=1;y<a.height;y+=4) for (let x=1;x<a.width;x+=4) {
    const i=(y*a.width+x)*4;
    if (colorChanged(a.data,b.data,i)) different++;
    samples++;
  }
  return different/Math.max(1,samples);
}

function colorChanged(first,second,i) {
  return Math.abs(first[i]-second[i])>32 || Math.abs(first[i+1]-second[i+1])>32 || Math.abs(first[i+2]-second[i+2])>32;
}

function pageSample(buffer) {
  const png=PNG.sync.read(buffer), sample=Buffer.alloc(32*128*3);
  for(let row=0;row<128;row++) for(let column=0;column<32;column++) {
    const x=Math.floor((column+0.5)*png.width/32), y=Math.floor((row+0.5)*png.height/128);
    const offset=4*(x+y*png.width);
    png.data.copy(sample,3*(column+row*32),offset,offset+3);
  }
  return sample;
}
function sampleDifference(a,b) {
  if (!a || !b) return a || b ? 1 : 0;
  let changed=0;
  for(let i=0;i<a.length;i+=3) if(colorChanged(a,b,i)) changed++;
  return changed/(a.length/3);
}

async function focusCheck(page,ctx,relative) {
  const selectors='button,a[href],summary,input,select,textarea,audio[controls],video[controls],[contenteditable="true"],[tabindex]';
  const keys=['outlineStyle','outlineWidth','outlineColor','outlineOffset','boxShadow','borderColor','borderWidth','backgroundColor','color','textDecorationLine'];
  const baseline=await page.evaluateHandle(({selectors,keys})=>new Map([...document.querySelectorAll(selectors)].filter(e=>!e.disabled && e.getClientRects().length && !e.closest('[inert]') && (!e.hasAttribute('tabindex') || e.tabIndex>=0)).map(el=>{
    const style=getComputedStyle(el);
    return [el,Object.fromEntries(keys.map(key=>[key,style[key]]))];
  })),{selectors,keys});
  try {
    await page.keyboard.press('Tab');
    const result=await page.evaluate(({baseline,keys})=>{
      const el=document.activeElement;
      if(!baseline.size) return {status:'not_applicable',detail:'Page has no visible interactive controls'};
      if(!el || [document.body,document.documentElement].includes(el)) return {status:'failed',detail:'Tab did not move focus to an interactive element'};
      const before=baseline.get(el),style=getComputedStyle(el),computedStyle=Object.fromEntries(keys.map(key=>[key,style[key]]));
      const changed=before?keys.filter(key=>before[key]!==computedStyle[key]):[];
      const {x,y,width,height}=el.getBoundingClientRect();
      const label=el.getAttribute('aria-label') || el.labels?.[0]?.innerText || el.textContent?.trim().slice(0,100) || el.tagName.toLowerCase();
      const outline=style.outlineStyle!=='none' && parseFloat(style.outlineWidth)>0 && !['transparent','rgba(0, 0, 0, 0)'].includes(style.outlineColor);
      const evidence=outline ? style.outlineWidth+' '+style.outlineStyle+' outline ('+style.outlineColor+')' : changed.length ? 'visual styles changed: '+changed.join(', ') : 'inspect screenshot for a custom indicator';
      return {status:'checked',label,tag:el.tagName.toLowerCase(),focusVisible:el.matches(':focus-visible'),computedStyle,changed,rect:{x,y,width,height},detail:'First Tab focused '+label+'; '+evidence+'.'};
    },{baseline,keys});
    if(result.status==='checked') {
      const shot=relative.replace('.png','-focus.png');
      await page.screenshot({path:path.join(ctx.artifactDir,shot),animations:'disabled',caret:'hide'});
      result.screenshot=ctx.artifactUrl(shot);
    }
    return result;
  } finally {await baseline.dispose();}
}

async function checkDisclosures(page) {
  const results=[];
  for (const summary of await page.locator('details > summary:visible').all()) {
    const label=await summary.innerText();
    try {
      const current=()=>summary.evaluate(s=>s.parentElement.open);
      const before=await current();
      await summary.focus();
      await summary.press('Enter');
      const afterEnter=await current();
      const expandedText=afterEnter ? await summary.evaluate(s=>s.parentElement.innerText.slice(0,260)) : '';
      await summary.press('Space');
      const restored=await current();
      const ok=afterEnter!==before && restored===before;
      results.push({name:label,status:ok?'checked':'failed',detail:ok?'Enter toggled the disclosure and Space restored it.':'Disclosure failed to toggle and restore with the keyboard.',expandedText});
    } catch(error) {results.push({name:label,status:'failed',detail:reason(error)});}
  }
  return results;
}

const axeTags = ['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa'];
const motionNote = 'Some regions did not settle within the capture window. Treat apparent omissions in these captures as unverified.';
async function captureSpecimens(page,ctx,relative,result) {
  result.specimens=[];
  const examples=await page.evaluateHandle(pageSynopsis,'specimens');
  for(const [index,example] of await examples.getProperties()) {
    const title=await example.evaluate(e=>e.title);
    try {
      const position=await example.evaluate(async({panel})=>{
        const frame=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        const step=Math.max(1,Math.floor(innerHeight*0.75));
        const scroll=offset=>scrollTo({top:panel.getBoundingClientRect().top+scrollY-innerHeight*0.25+offset,behavior:'instant'});
        for(let offset=0;offset<panel.getBoundingClientRect().height;offset+=step) {
          scroll(offset);await frame();
        }
        return panel.getBoundingClientRect().top+scrollY-innerHeight*0.25;
      });
      const frame=await settleCapturePosition(page,position);
      if(frame.unsettled)result.motionNote=motionNote;
      const clip=await example.evaluate(async({panel,marker})=>{
        if(!panel.isConnected || !marker.checkVisibility({opacityProperty:true,visibilityProperty:true})) return null;
        const loading=[...panel.querySelectorAll('img')].filter(img=>!img.complete);
        if(loading.length) await Promise.race([Promise.all(loading.map(img=>img.decode().catch(()=>{}))),new Promise(resolve=>setTimeout(resolve,1500))]);
        const r=panel.getBoundingClientRect();
        return {x:Math.round(r.x+scrollX),y:Math.round(r.y+scrollY),width:Math.round(r.width),height:Math.round(r.height)};
      });
      if(!clip) continue;
      const shot=relative.replace(/\.png$/,'-example-'+(Number(index)+1)+'.png');
      const png=await page.screenshot({path:path.join(ctx.artifactDir,shot),fullPage:true,clip,caret:'hide',timeout:10000});
      result.specimens.push({title,screenshot:ctx.artifactUrl(shot),width:png.readUInt32BE(16),height:png.readUInt32BE(20)});
    } catch(error) { (result.specimenGaps ??=[]).push({title,reason:reason(error)}); }
  }
}

async function capture(ctx, browserContext, entry, stage, device, target, bucket, qa=false, checkNarrow=false) {
  if (!browserContext) return {result:{status:'blocked',reason:'Role storage could not be loaded'}};
  const page=await browserContext.newPage();
  try {
    const suppressed=[];
    page.on('requestfailed',r=>{
      if(!['GET','HEAD','OPTIONS'].includes(r.method())) {
        try { suppressed.push({method:r.method(),path:new URL(r.url()).pathname}); } catch {}
      }
    });
    await page.emulateMedia({reducedMotion:'no-preference'});
    const httpStatus=await openPage(page,new URL(entry.path,target).href);
    await page.evaluate(async()=>{if(document.fonts) await Promise.race([document.fonts.ready,new Promise(resolve=>setTimeout(resolve,1700))]);});
    const motion=await prepareCapture(page);
    const fingerprint=ctx.config.pipelineVersion===1 && !qa ? createHash('sha256') : null;
    const synopsis=await page.evaluate(pageSynopsis,fingerprint?'pipeline-capture':ctx.config.mode?'capture':null);
    if(synopsis.excluded) throw Error(synopsis.excluded+' '+visitorUrlHint);
    synopsis.layoutEvidence=await page.evaluate(measureLayout);
    if(fingerprint) {
      fingerprint.update(JSON.stringify([httpStatus,synopsis]));
      delete synopsis.semantics;
    }
    const slug=createHash('sha256').update(entry.role+'\n'+entry.path).digest('hex').slice(0,16);
    const relative=path.posix.join(bucket,slug+'-'+stage+'-'+device+'.png');
    const file=path.join(ctx.artifactDir,relative);
    const comparisonState=!qa && await page.evaluate(measureComparisonState);
    const pixels=await page.screenshot({path:file,caret:'hide',timeout:10000});
    fingerprint?.update(pixels);
    const result={status:'checked',httpStatus,screenshot:ctx.artifactUrl(relative),...synopsis};
    if(comparisonState && JSON.stringify(comparisonState)===JSON.stringify(await page.evaluate(measureComparisonState)))
      result.comparisonState=comparisonState;
    if(suppressed.length) result.preventedRequests=suppressed.slice(0,20);
    const height=await page.evaluate(()=>document.documentElement.scrollHeight);
    let overviewSample;
    if (height>viewports[device].height) {
      const overview=relative.replace('.png','-page.png');
      const clip={x:0,y:0,width:viewports[device].width,height:Math.min(overviewLimit,height)};
      const stitched=motion.resets && await captureScrollingOverview(page,clip.width,clip.height);
      const bytes=stitched ? stitched.bytes : await page.screenshot({fullPage:true,clip,caret:'hide',timeout:10000});
      if(stitched?.scrolled) result.overviewMethod='scrolled';
      await writeFile(path.join(ctx.artifactDir,overview),bytes);
      motion.limited ||= !!stitched?.limited;
      fingerprint?.update(bytes);
      if(!qa) overviewSample=pageSample(bytes);
      result.fullPage=ctx.artifactUrl(overview);
      if (height>clip.height) result.overviewNote='Overview covers the first 10,000 CSS pixels.';
    }
    if(motion.limited) result.motionNote=motionNote;
    if(ctx.config.mode && !qa) await captureSpecimens(page,ctx,relative,result);
    if(fingerprint && !result.specimens?.length && !result.specimenGaps?.length && !result.overviewNote && !result.motionNote)
      result.auditFingerprint=fingerprint.update(JSON.stringify(suppressed)).digest('hex');
    if (qa) {
      const scan=await new AxeBuilder({page}).withTags(axeTags).analyze();
      result.violations=scan.violations.map(x=>({rule:x.id,impact:x.impact,detail:x.help,count:x.nodes.length,targets:x.nodes.slice(0,5).map(n=>n.target.join(' '))}));
      result.focus=await focusCheck(page,ctx,relative);
      result.disclosures=await checkDisclosures(page);
      if(checkNarrow) {
        await page.setViewportSize({width:320,height:844});
        await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
        const width=await page.evaluate(()=>Math.max(document.documentElement.scrollWidth,document.documentElement.clientWidth));
        const shot=relative.replace('.png','-320.png');
        await page.screenshot({path:path.join(ctx.artifactDir,shot),animations:'disabled',caret:'hide'});
        result.reflow={viewportWidth:320,contentWidth:width,status:width<=321?'checked':'failed',screenshot:ctx.artifactUrl(shot)};
      }
    }
    return {result,pixels,overviewSample};
  } catch(error) { return {result:{status:'blocked',reason:reason(error),...(error.httpStatus?{httpStatus:error.httpStatus}:{})}}; }
  finally { await page.close(); }
}

function discovered(ctx) {
  const result=ctx.nodes?.discover?.result || ctx.nodes?.discover;
  if (!Array.isArray(result?.pages)) throw new Error('Page inventory is missing. Run discovery first.');
  return result;
}

// Reopen the selected baseline source for a true viewport shot when an overview
// has ambiguous overlay positions. Match the archived label and document row
// before accepting the fresh frame. Never change a consent choice to obtain it.
export async function captureComparisonAnchor(ctx,browser,{entry,variant,device,anchor,file}) {
  if (!anchor?.label || !Number.isInteger(anchor.top) || !viewports[device]) return null;
  const role = sourceRoles(ctx).find(r=>r.name===entry.role);
  const discover = ctx.nodes?.discover?.result || ctx.nodes?.discover;
  const target = variant==='local' ? ctx.localUrl : variant==='supplied' ? discover?.canonicalPreviewUrl || ctx.config.previewUrl : null;
  if (!role || !target) return null;
  const viewport = viewports[device];
  let context;
  try {
    ({context} = await guardedContext(browser,ctx,role,target,viewport));
    const page = await context.newPage();
    await page.emulateMedia({reducedMotion:'no-preference'});
    await openPage(page,new URL(entry.path,target).href);
    await page.evaluate(()=>Promise.race([document.fonts.ready,new Promise(resolve=>setTimeout(resolve,1700))]));
    const settled = await settleCapturePosition(page,Math.max(0,(anchor.sectionTop ?? anchor.top)-Math.round(viewport.height*.15)));
    if (settled.unsettled) return null;
    const match = async () => {
      const info = await page.evaluate(pageSynopsis,null);
      const found = info.visualAnchors.filter(a=>a.label===anchor.label && Math.abs(a.top-anchor.top)<=1);
      return found.length===1 ? found[0] : null;
    };
    let found = await match();
    if (!found) return null;
    if (Number.isInteger(anchor.sectionTop) && Math.abs((found.sectionTop ?? -99999)-anchor.sectionTop)>1) return null;
    const start = found.sectionTop ?? found.top;
    // Legacy anchors sometimes gain a verified section boundary above the
    // viewport used to find their text. Capture that boundary from scroll.
    if (start < settled.top || start >= settled.top+viewport.height) {
      if ((await settleCapturePosition(page,Math.max(0,start-Math.round(viewport.height*.15)))).unsettled) return null;
      found = await match();
      if (!found || (found.sectionTop ?? found.top)!==start) return null;
    }
    const state = await page.evaluate(measureComparisonState), anchorY = start-state.scrollY;
    if (!Number.isInteger(anchorY) || anchorY<0 || anchorY>=viewport.height || state.width!==viewport.width ||
      state.height!==viewport.height || state.pixelRatio!==1) return null;
    const bytes = await page.screenshot({caret:'hide',timeout:10000});
    if (JSON.stringify(state)!==JSON.stringify(await page.evaluate(measureComparisonState))) return null;
    await mkdir(path.dirname(file),{recursive:true});
    await writeFile(file,bytes);
    return {file,anchorY,state,anchorKind:Number.isInteger(found.sectionTop)?'section':'label'};
  } catch { return null; }
  finally { await context?.close(); }
}

export async function captureBaseline(ctx) {
  const inventory=discovered(ctx), browser=await launchBrowser(), pages=[];
  const variants=captureSources(ctx,inventory.canonicalPreviewUrl);
  ctx={...ctx,config:{...ctx.config,previewUrl:inventory.canonicalPreviewUrl || ctx.config.previewUrl || ctx.localUrl}};
  const bucket='baseline-'+randomUUID().slice(0,10);
  await mkdir(path.join(ctx.artifactDir,bucket),{recursive:true});
  try {
    for(const role of sourceRoles(ctx)){
      const entries=inventory.pages.filter(p=>p.role===role.name);
      if(ctx.config.pipelineVersion===1)entries.sort((a,b)=>(a.navigationOrder??Infinity)-(b.navigationOrder??Infinity));
      const results=entries.map(p=>({...p,...Object.fromEntries(variants.map(([kind])=>[kind,{}])),mismatch:false,changedPixels:{}}));
      for (const [device,viewport] of Object.entries(viewports)) {
        const contexts=[];
        try {
          for(const [variant,target] of variants){
            try { const {context}=await guardedContext(browser,ctx,role,target,viewport); contexts.push({variant,target,context}); }
            catch (error) { contexts.push({variant,target,error:reason(error)}); }
          }
          for (const [index,row] of results.entries()) {
            if(index && index%20===0) await ctx.log?.('Baseline '+device+': '+index+'/'+results.length+' for '+role.name);
            const captures=[];
            for (const {variant,target,context,error} of contexts) {
              const c=(error || row.crawlLimited) ? {result:{status:'blocked',reason:error || row.reason}} : await capture(ctx,context,row,variant,device,target,bucket);
              captures.push(c);row[variant][device]=c.result;
            }
            if(captures.length<2)continue;
            const [a,b]=captures, statusMismatch=a.result.status!==b.result.status;
            const ratio=a.pixels && b.pixels ? Math.max(visualDifference(a.pixels,b.pixels),sampleDifference(a.overviewSample,b.overviewSample)) : null;
            row.changedPixels[device]=ratio===null ? null : Number(ratio.toFixed(3));
            const headingChange=a.result.headings && b.result.headings && (a.result.headings[0] || '')!==(b.result.headings[0] || '');
            if (statusMismatch || ratio>0.08 || headingChange) row.mismatch=true;
          }
        } finally {await Promise.all(contexts.filter(s=>s.context).map(s=>s.context.close()));}
      }
      for(const row of results) {
        row.status=variants.some(([kind])=>Object.values(row[kind]).every(x=>x.status==='checked')) ? 'checked' : 'blocked';
        if(row.status==='blocked') row.reason=variants.flatMap(([kind])=>Object.values(row[kind])).find(x=>x.reason)?.reason || 'Viewport capture unavailable';
      }
      pages.push(...results);
      await ctx.log?.('Captured mobile and desktop baselines for ' + role.name);
    }
    return {pages,variants:variants.map(([kind])=>kind),mismatch:pages.some(p=>p.mismatch),blocked:pages.filter(p=>p.status==='blocked').map(p=>({page:p.path,role:p.role,reason:p.reason})),comparison:variants.length===1 ? 'Captured one site at desktop and mobile widths.' : 'Matching device screenshots. A changed primary heading, different reachability, or over 8% visibly changed pixels requests a baseline choice.'};
  } finally { await browser.close(); }
}

async function smokeForms(context,guard,url) {
  const page=await context.newPage(), results=[];
  try {
    await openPage(page,url);
    const forms=page.locator('form');
    const count=await forms.count();
    if (!count) return [];
    // The approved journeys cover custom controls and multi-step flows. This smoke check
    // exercises native forms only, without sending input or delivering a submission.
    for(let i=0;i<Math.min(3,count);i++) {
      const name='Form ' + (i+1);
      for (const mode of ['success','error']) {
        guard.fixture=null;guard.interacting=false;guard.submitUrl=null;
        await openPage(page,url);
        const form=page.locator('form').nth(i);
        if (await form.locator('input[type=file],input[type=password],input[autocomplete^="cc-"]').count()) {
          results.push({name,status:'unverified',detail:'Sensitive or file input requires a project-specific simulated journey'});
          break;
        }
        const submit=form.locator('button:not([type]),button[type=submit],input[type=submit]').first();
        if (!await submit.isVisible()) {results.push({name,status:'unverified',detail:'No visible native submit control'});break;}
        guard.fixture=mode;guard.formSmoke=true;guard.interacting=true;guard.requests.length=0;
        guard.submitUrl=await form.evaluate(el=>{const u=new URL(el.action || location.href);return u.origin+u.pathname;});
        try {
          for (const field of await form.locator('input:not([type=hidden]),textarea,select').all()) {
            if (!await field.isVisible() || !await field.isEnabled()) continue;
            const {tag,type,required,readOnly}=await field.evaluate(e=>({tag:e.tagName,type:e.type,required:e.required,readOnly:e.readOnly}));
            if (readOnly) continue;
            if (tag==='SELECT') {
              const opt=await field.locator('option:not([disabled])').evaluateAll(items=>items.find(x=>x.value)?.value || '');
              if(opt) await field.selectOption(opt);
            } else if (['checkbox','radio'].includes(type)) { if(required) await field.check(); }
            else if (['text','email','tel','url','number','search','textarea','date'].includes(type)) {
              const samples={email:'qa@example.invalid',tel:'2025550101',url:'https://example.invalid/',number:'1',date:'2026-01-15'};
              await field.fill(samples[type] || 'Frontend QA sample');
            }
          }
          if (!(await form.evaluate(el=>el.checkValidity()))) {
            results.push({name,status:'unverified',detail:'Project-specific input constraints require a tailored flow'});break;
          }
          const before=await page.locator('body').innerText();
          await submit.click({timeout:3000});
          const changed=await page.waitForFunction(prev=>document.body.innerText!==prev,before,{timeout:1500}).then(()=>true,()=>false);
          results.push({name:name+' · '+mode,status:changed?'observed':'unverified',detail:changed?'Visible content changed after simulated submission; inspect goal assertions for intended outcome.':'No visible response after simulated submission.',mockedRequests:guard.requests.slice(0,8)});
        } catch(error) { results.push({name,status:'unverified',detail:reason(error)}); }
        finally { guard.formSmoke=false;guard.fixture=null;guard.interacting=false;guard.submitUrl=null; }
      }
    }
    if(count>3) results.push({name:'Additional forms',status:'unverified',detail:'Generic smoke covers three forms per template. Use tailored journeys for the remaining forms.'});
    return results;
  } finally {guard.formSmoke=false;guard.fixture=null;await page.close();}
}

async function approvedJourney(ctx,browser,role,entry,journey,bucket,device) {
  const {context,guard}=await guardedContext(browser,ctx,role,ctx.localUrl,viewports[device]);
  const deviceEvidence={viewport:device,width:viewports[device].width,height:viewports[device].height,pointer:device==='mobile'?'touch':'mouse'};
  const page=await context.newPage(), stepResults=[]; let at=0;
  function record(step,status,detail) {
    const current=new URL(page.url());
    return {action:step.action,selector:step.selector,status,observedPath:current.pathname,...(step.action==='expect' && step.value?{expected:step.value}:{}),...(detail?{detail}:{})};
  }
  try {
    if (!Array.isArray(journey.steps) || !journey.steps.length || !journey.steps.some(s=>s.action==='expect')) throw new Error('Journey needs a visible outcome assertion');
    guard.mocks=Array.isArray(journey.mocks) ? journey.mocks : [];
    guard.fixture=journey.fixture || 'success';
    await openPage(page,new URL(entry.path,ctx.localUrl).href);
    guard.interacting=true;
    for (const step of journey.steps) {
      at++;
      if (typeof step.selector !== 'string' || !step.selector.trim()) throw new Error('Missing element selector');
      const el=page.locator(step.selector);
      if(step.action==='click') {
        guard.submitUrl=await el.evaluate(e=>{
          const button=e.closest('button,input[type="submit"],input[type="image"]');
          if (!button?.form || !['submit','image'].includes(button.type)) return null;
          const u=new URL(button.getAttribute('formaction') || button.form.action || location.href,location.href);return u.origin+u.pathname;
        }).catch(()=>null);
        if(device==='mobile') await el.tap();
        else await el.click();
      }
      else if(step.action==='fill') await el.fill(String(step.value ?? ''));
      else if(step.action==='press') {
        if(step.value==='Enter') guard.submitUrl=await el.evaluate(e=>{
          const form=e.form || e.closest('form');if(!form) return null;
          const u=new URL(form.action || location.href);return u.origin+u.pathname;
        });
        await el.press(String(step.value || 'Tab'));
      }
      else if(step.action==='expect') {
        await el.waitFor({state:'visible'});
        if (step.value) {
          await page.waitForFunction(
            ({node,wanted})=>[node.innerText,node.textContent,node.value,node.getAttribute('aria-label')].some(v=>String(v || '').includes(wanted)),
            {node:await el.elementHandle(),wanted:String(step.value)},{timeout:4500});
        }
      } else throw new Error('Unsupported action: ' + step.action);
      stepResults.push(record(step,'checked'));
    }
    const rel=path.posix.join(bucket,'journey-'+randomUUID().slice(0,12)+'.png');
    await page.screenshot({path:path.join(ctx.artifactDir,rel),animations:'disabled',caret:'hide'});
    return {name:journey.name,...deviceEvidence,status:'checked',detail:'Completed '+at+' approved steps.',screenshot:ctx.artifactUrl(rel),mockedRequests:guard.requests,stepResults};
  } catch(error) {
    if (at>stepResults.length) stepResults.push(record(journey.steps[at-1],'failed',reason(error)));
    const rel=path.posix.join(bucket,'failed-journey-'+randomUUID().slice(0,12)+'.png');
    const saved=await page.screenshot({path:path.join(ctx.artifactDir,rel),animations:'disabled',caret:'hide',timeout:3000}).then(()=>true,()=>false);
    return {name:journey.name,...deviceEvidence,status:'failed',detail:'Step '+Math.max(1,at)+': '+reason(error),stepResults,...(saved?{screenshot:ctx.artifactUrl(rel)}:{})};
  } finally { await context.close(); }
}

export async function measureQA(ctx) {
  const baselineInventory=discovered(ctx);
  // Preserve original routes and also exercise links or routes introduced by the redesign.
  const updated=await discover(ctx,[ctx.localUrl]);
  const byRolePath=new Map();
  for(const entry of [...baselineInventory.pages,...updated.pages]) byRolePath.set(JSON.stringify([entry.role,entry.path]),entry);
  const inventory={pages:[...byRolePath.values()],blocked:updated.blocked};
  const localBaseline=new Map((ctx.nodes.baseline?.result?.pages || []).map(p=>[JSON.stringify([p.role,p.path]),p.local]));
  const browser=await launchBrowser(), pages=[], issues=[];
  const blocked=(inventory.blocked || []).filter(issue=>!inventory.pages.some(p=>p.path===issue.page && p.role===issue.role));
  const bucket='qa-'+randomUUID().slice(0,10), visitedTemplates=new Set(), narrowTemplates=new Set(), ran=new Set();
  const design=ctx.nodes?.design?.result || {}, journeys=design.journeys || [];
  await mkdir(path.join(ctx.artifactDir,bucket),{recursive:true});
  try {
    for (const role of sourceRoles(ctx)) {
      const entries=inventory.pages.filter(p=>p.role===role.name).map(p=>({...p,journeys:[]}));
      for (const [device,viewport] of Object.entries(viewports)) {
        let session;try { session=await guardedContext(browser,ctx,role,ctx.localUrl,viewport); }
        catch (error) { blocked.push({role:role.name,page:'Role session',reason:reason(error)}); }
        try {
          for (const [index,entry] of entries.entries()) {
            if(index && index%20===0) await ctx.log?.('QA '+device+': '+index+'/'+entries.length+' for '+role.name);
            const fail=entry.crawlLimited;
            const template=role.name+'\n'+entry.template;
            const checkNarrow=device==='mobile' && !narrowTemplates.has(template);
            const {result}=fail ? {result:{status:'blocked',reason:entry.reason}} : await capture(ctx,session?.context,entry,'local',device,ctx.localUrl,bucket,true,checkNarrow);
            entry[device]=result;
            const location={page:entry.path,role:role.name,viewport:device};
            if (result.status==='blocked') {
              const original=localBaseline.get(JSON.stringify([role.name,entry.path]))?.[device];
              if(original?.status==='checked' && ([404,410].includes(result.httpStatus) || result.httpStatus>=500)) {
                result.status='failed';
                issues.push({...location,rule:'route-regression',impact:'critical',detail:'Previously checked route returned HTTP '+original.httpStatus+' before redesign and now returns HTTP '+result.httpStatus+'.'});
              } else blocked.push({...location,reason:result.reason});
              continue;
            }
            for(const finding of result.violations) issues.push({...location,...finding});
            if(result.overflow>1) issues.push({...location,rule:'horizontal-overflow',detail:result.overflow+' CSS pixels of horizontal overflow',impact:'serious'});
            if(device==='mobile' && result.layoutWidth>viewports.mobile.width+1) issues.push({...location,rule:'mobile-viewport',detail:'Mobile layout uses '+result.layoutWidth+' CSS pixels on a '+viewports.mobile.width+'-pixel device',impact:'serious'});
            if(result.reflow) {
              narrowTemplates.add(template);
              if(result.reflow.status==='failed') issues.push({...location,rule:'reflow-320',impact:'serious',detail:'Layout requires '+result.reflow.contentWidth+' CSS pixels at a 320-pixel viewport.'});
            }
            if(result.focus.status==='failed') issues.push({...location,rule:'keyboard-entry',detail:result.focus.detail,impact:'serious'});
            for(const d of result.disclosures) if(d.status==='failed') issues.push({...location,rule:'keyboard-disclosure',detail:d.name+' — '+d.detail,impact:'serious'});
            if(device==='desktop' && result.forms && !visitedTemplates.has(template)){
              visitedTemplates.add(template);
              const sandbox=await guardedContext(browser,ctx,role,ctx.localUrl);
              try {
                const checks=await smokeForms(sandbox.context,sandbox.guard,new URL(entry.path,ctx.localUrl).href).catch(error=>[{name:'Native forms',status:'unverified',detail:reason(error)}]);
                entry.journeys.push(...checks);
              } finally {await sandbox.context.close();}
            }
          }
        } finally { await session?.context.close(); }
      }
      for(const entry of entries) {
        const measured=[entry.desktop,entry.mobile];
        entry.status=measured.some(x=>x?.status==='failed') ? 'failed' : measured.every(x=>x?.status==='checked') ? 'checked' : 'blocked';
        if(entry.status==='checked') delete entry.reason;
        else entry.reason=entry.desktop?.reason || entry.mobile?.reason;
        for (const [index,journey] of journeys.entries()){
          if ((journey.role || 'Public').toLowerCase() !== role.name.toLowerCase() || sitePath(journey.path || '/',ctx.config.previewUrl)!==entry.path) continue;
          for(const device of Object.keys(viewports)) {
            if(entry[device]?.status!=='checked') continue;
            ran.add(index+'-'+device);
            const check=await approvedJourney(ctx,browser,role,entry,journey,bucket,device);
            entry.journeys.push(check);
            if (check.status==='failed') issues.push({page:entry.path,role:role.name,viewport:device,rule:'critical-journey',impact:'serious',detail:check.name+' — '+check.detail});
          }
        }
      }
      pages.push(...entries);
      await ctx.log?.('Checked desktop and mobile for '+entries.length+' pages as '+role.name);
    }
    for(const [index,j] of journeys.entries()) for(const device of Object.keys(viewports)) {
      if(!ran.has(index+'-'+device)) blocked.push({page:j.path,role:j.role || 'Public',viewport:device,reason:'Approved journey "'+j.name+'" has no reachable '+device+' page in this role.'});
    }
    return {pages,issues,blocked,limitations:['Accessibility results combine axe and keyboard-entry checks. Other assistive technology behavior requires manual assessment.','Form responses are simulated locally. External delivery and backend behavior are outside this frontend review.']};
  } finally {await browser.close();}
}
