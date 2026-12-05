import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';

const ignoreDirs = new Set(['.git', '.next', '.nuxt', '.output', 'node_modules', 'coverage', 'dist', 'build', 'vendor', 'test', 'tests', '__tests__', 'e2e', 'fixtures', '.storybook']);
const nonPage = /\.(?:xml|json|css|[cm]?js|map|png|jpe?g|gif|webp|avif|svg|ico|pdf|txt|zip|woff2?|ttf|mp[34]|webm|csv|gz|rss|atom)$/i;
const operational = /(?:^|\/)(?:api|_next|assets|node_modules|\.git|logout|signout|log-out|sign-out|unsubscribe|delete|remove-account)(?:\/|$)/i;
export const dynamicSegment = /\[+[^\]]+\]+|:[A-Za-z_]\w*|\*/;

// Enumerated sitemap, source, and operator URLs are always checked. The limit
// applies only to link-generated variants such as endless calendars or facets.
export function linkBudget(limit=1000) {
  const counts=new Map();
  return (source,relative,template)=>{
    if(source!=='link') return null;
    const url=new URL(relative,'http://localhost'), p=url.pathname;
    const pattern=dynamicSegment.test(template) ? template : p.replace(/[0-9]+/g,'#');
    let family;
    if(url.search) family='query '+pattern+'?'+[...new Set(url.searchParams.keys())].sort().join('&');
    else if(pattern!==p) family='route '+pattern;
    else if(p.split('/').length>32) family='deep route '+p.split('/').slice(0,4).join('/');
    else return null;
    const n=(counts.get(family) || 0)+1;counts.set(family,n);
    return n>limit ? 'Link expansion limit of '+limit+' variants for '+family+'. Provide the URL explicitly or include it in the sitemap to check it.' : null;
  };
}

export function sitePath(value, base) {
  try {
    const url = new URL(value, base);
    if (!/^https?:$/.test(url.protocol) || url.origin !== new URL(base).origin || url.username || url.password) return null;
    if (nonPage.test(url.pathname) || operational.test(url.pathname) || /[?&](?:action|do)=(?:delete|logout|unsubscribe)/i.test(url.search)) return null;
    for (const name of [...url.searchParams.keys()]) {
      if (/^(?:utm_|fbclid$|gclid$)/i.test(name)) url.searchParams.delete(name);
    }
    url.searchParams.sort();
    return url.pathname + url.search + (url.hash.startsWith('#/') ? url.hash : '');
  } catch { return null; }
}

export async function repositoryRoutes(root) {
  const routes = new Set();
  async function visit(folder) {
    for (const item of await readdir(folder, { withFileTypes: true })) {
      if (item.isSymbolicLink() || item.name.startsWith('.') || ignoreDirs.has(item.name)) continue;
      const absolute = path.join(folder, item.name);
      if (item.isDirectory()) { await visit(absolute); continue; }
      const rel = path.relative(root, absolute).split(path.sep).join('/');
      const app = /^(?:src\/)?app\/(.*?)\bpage\.[cm]?[jt]sx?$/.exec(rel);
      const pages = /^(?:src\/)?pages\/(.+?)\.[cm]?[jt]sx?$/.exec(rel);
      if (app && !/(^|\/)(?:@|_|\(\.\.?\))/.test(app[1])) {
        routes.add('/' + app[1].split('/').filter(x => x && !/^\(.+\)$/.test(x)).join('/'));
      } else if (pages && !/(?:^|\/)(api|_app|_document|_error)(?:\/|$)/.test(pages[1])) {
        routes.add('/' + pages[1].replace(/(?:^|\/)index$/, ''));
      } else if (/\.html?$/i.test(rel) && !rel.startsWith('src/')) {
        routes.add('/' + rel.replace(/^public\//, '').replace(/(?:^|\/)index\.html?$/i, match => match.startsWith('/') ? '/' : ''));
      } else if (/\.[cm]?[jt]sx?$/.test(rel) && /(?:^|\/)(?:src\/|routes?\.|router\.|app\.)/i.test(rel)) {
        const source = await readFile(absolute, 'utf8');
        for (const match of source.matchAll(/(?:<Route\b[^>]*?\bpath\s*=\s*["']|\bpath\s*:\s*["'])(\/[^"'<>]*)["']/g)) routes.add(match[1]);
      }
    }
  }
  await visit(root);
  return [...routes].filter(x => !operational.test(x));
}

export function matchesTemplate(template, concrete) {
  const escaped = template.split('/').map(part => {
    if (/^\[\[\.\.\./.test(part) || part === '*') return '.*';
    if (/^\[\.\.\./.test(part)) return '.+';
    if (dynamicSegment.test(part)) return '[^/]+';
    return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }).join('/');
  return new RegExp('^' + escaped.replace(/\/$/, '') + '/?$').test(concrete.split(/[?#]/)[0]);
}

export async function sitemapRoutes(base, context) {
  const paths = new Set(), seen = new Set();
  const queue = [{value:new URL('/sitemap.xml', base).href,depth:0}];
  const warnings = [];
  async function load(url) {
    const home=new URL(base).origin;
    for(let i=0;i<5;i++){
      if (new URL(url).origin!==home) throw new Error('Sitemap redirect left the project origin.');
      const response=await context.request.get(url,{timeout:9000,maxRedirects:0});
      try {
        if(response.status()>=300 && response.status()<400 && response.headers().location) {url=new URL(response.headers().location,url).href;continue;}
        if(!response.ok()) return '';
        const data=await response.body();
        if(data.length>52_428_800) throw new Error('Sitemap exceeds the 50 MiB size limit.');
        return (data[0]===0x1f && data[1]===0x8b ? gunzipSync(data,{maxOutputLength:52_428_800}) : data).toString('utf8');
      } finally {await response.dispose();}
    }
    throw new Error('Sitemap redirect chain exceeded five requests.');
  }
  try {
    const robots = await load(new URL('/robots.txt', base).href);
    for (const match of robots.matchAll(/^\s*Sitemap:\s*(\S+)/gim)) queue.push({value:match[1],depth:0});
  } catch { /* Sites need not publish robots.txt. */ }
  const parser=await context.newPage();
  for(let index=0;index<queue.length;index++) {
    const {value,depth}=queue[index];
    let url; try { url = new URL(value, base); } catch { continue; }
    if (url.origin !== new URL(base).origin || seen.has(url.href)) continue;
    seen.add(url.href);
    if(depth>16) {warnings.push({page:url.pathname,reason:'Sitemap index nesting exceeds 16 levels.'});continue;}
    try {
      const xml = await load(url.href);
      if(!xml || /<!DOCTYPE\s/i.test(xml)) continue;
      const map=await parser.evaluate(input=>{
        const document=new DOMParser().parseFromString(input,'application/xml');
        const root=document.documentElement, index=root.localName==='sitemapindex';
        if((!index && root.localName!=='urlset') || document.querySelector('parsererror')) return null;
        if(root.namespaceURI && !/^https?:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9\/?$/.test(root.namespaceURI)) return null;
        // A nested image or video location is not a page to audit.
        const values=[];
        for(const item of root.children) {
          if(item.namespaceURI!==root.namespaceURI || item.localName!==(index?'sitemap':'url')) continue;
          const loc=[...item.children].find(child=>child.namespaceURI===root.namespaceURI && child.localName==='loc');
          if(loc?.textContent.trim()) values.push(loc.textContent.trim());
        }
        return {index,values};
      },xml);
      if(!map) continue;
      for (const value of map.values) {
        if (map.index) queue.push({value:new URL(value,url).href,depth:depth+1});
        else { const p = sitePath(value, base); if (p) paths.add(p); }
      }
    } catch (error) { warnings.push({page:url.pathname,reason:'Sitemap could not be read: ' + error.message.split('\n')[0]}); }
  }
  await parser.close();
  return {paths:[...paths],warnings};
}
