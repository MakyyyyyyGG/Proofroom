import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PNG } from 'pngjs';

// Runs inside the page, immediately around a viewport screenshot. Include open
// shadow roots (consent managers commonly install their banner there).
export function measureComparisonState() {
  const viewport = window.visualViewport;
  const width = Math.round(viewport.width), height = Math.round(viewport.height);
  const overlays = [];
  const add = (left, top, right, bottom) => {
    const x = Math.max(0, Math.floor(left)), y = Math.max(0, Math.floor(top));
    const w = Math.min(width, Math.ceil(right)) - x, h = Math.min(height, Math.ceil(bottom)) - y;
    if (w > 0 && h > 0 && !overlays.some(r => x >= r.x && y >= r.y && x+w <= r.x+r.width && y+h <= r.y+r.height)) {
      overlays.push({x,y,width:w,height:h});
    }
  };
  const roots = [document];
  for (const root of roots) {
    const consentPanels = new Set();
    // Concept HTML may reproduce a banner in normal flow with generic divs.
    // Locate the smallest surrounding panel containing consent copy and an
    // actual consent action, so a footer's cookie-policy link remains visible.
    for (const action of root.querySelectorAll('button,[role="button"],input[type="button"]')) {
      if (!/\b(?:accept|agree|allow|reject|decline|manage|preferences)\b/i.test(
        [action.textContent,action.getAttribute('aria-label'),action.getAttribute('value')].join(' '))) continue;
      for (let el=action.parentElement; el && !el.matches('body,html,main,footer'); el=el.parentElement) {
        const copy = el.textContent;
        if (copy.length>1400) break;
        if (/\b(?:(?:uses?|using|stores?|these|tracking|our)\s+(?:\w+\s+){0,2}cookies?|cookies?\s+(?:to|for|on|help|collect|policy)|your consent)\b/i.test(copy)) {
          consentPanels.add(el);break;
        }
      }
    }
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) roots.push(el.shadowRoot);
      const style = getComputedStyle(el);
      const modal = el.matches(':modal,[aria-modal="true"]');
      const floating = ['fixed','sticky'].includes(style.position) || el.matches('[role="dialog"],[role="alertdialog"],:popover-open');
      const consent = consentPanels.has(el) || /(?:cookie|consent)[-_ ]?(?:consent|banner|bar|notice|dialog|popup|overlay)|(?:onetrust|cookiebot)/i.test(
        [el.id,el.getAttribute('class'),el.getAttribute('aria-label')].join(' '));
      if ((!modal && !floating && !consent) || !el.checkVisibility({visibilityProperty:true,opacityProperty:true})) continue;
      if (modal) { add(0,0,width,height); continue; }
      const rect = el.getBoundingClientRect();
      let left = rect.left, top = rect.top, right = rect.right, bottom = rect.bottom;
      // A visible child is allowed to paint beyond its positioned ancestor.
      for (const child of el.querySelectorAll('*')) {
        if (!child.checkVisibility({visibilityProperty:true,opacityProperty:true})) continue;
        const r = child.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        left = Math.min(left,r.left); top = Math.min(top,r.top);
        right = Math.max(right,r.right); bottom = Math.max(bottom,r.bottom);
      }
      // Include the painted shadow fringe; offset and blur can exceed the box.
      let fringe = 0;
      for (const shadow of style.boxShadow.match(/(?:-?[\d.]+px\s*){2,4}/g) || []) {
        const [x,y,blur=0,spread=0] = [...shadow.matchAll(/(-?[\d.]+)px/g)].map(m => Number(m[1]));
        fringe = Math.max(fringe, Math.max(Math.abs(x),Math.abs(y)) + 2*blur + Math.max(0,spread));
      }
      add(left-fringe,top-fringe,right+fringe,bottom+fringe);
    }
  }
  return {width,height,pixelRatio:window.devicePixelRatio*viewport.scale,scrollY:window.scrollY,overlays};
}

const roles = ['original','minimal','redesign'];
const positiveInteger = n => Number.isSafeInteger(n) && n > 0;
const validRect = r => r && Number.isFinite(r.x) && Number.isFinite(r.y) && positiveInteger(r.width) && positiveInteger(r.height);

// All inputs use the same verified semantic landmark. anchorY is its row in
// the PNG. overlayOffsetY maps viewport measurements into a clipped PNG.
// Only rows observed by all three cameras remain visible. All excluded pixels
// receive identical hatching so padding cannot be mistaken for site whitespace.
export async function buildComparisonFrames({directory,viewport,original,minimal,redesign}) {
  const {width,height} = viewport;
  const unavailable = reason => ({status:'incomparable',width,height,files:{},reason});
  if (!positiveInteger(width) || !positiveInteger(height)) return unavailable('Invalid comparison viewport.');
  const inputs = {original,minimal,redesign};
  const captures = [];
  for (const role of roles) {
    const input = inputs[role], state = input?.state, offset = input?.overlayOffsetY ?? 0;
    if (!state || state.width !== width || state.height !== height || state.pixelRatio !== 1 ||
      !Array.isArray(state.overlays) || !state.overlays.every(validRect)) {
      return unavailable('The exact viewport scale or overlay state is unavailable for '+role+'.');
    }
    if (!input.file || !Number.isInteger(input.anchorY) || !Number.isInteger(offset)) {
      return unavailable('The shared landmark is unavailable for '+role+'.');
    }
    let png;
    try { png = PNG.sync.read(await readFile(input.file)); }
    catch { return unavailable('The captured PNG is unavailable for '+role+'.'); }
    if (png.width !== width || input.anchorY < 0 || input.anchorY >= png.height ||
        offset + input.anchorY < 0 || offset + input.anchorY >= height) {
      return unavailable('The landmark or physical width falls outside the measured viewport for '+role+'.');
    }
    captures.push({role,png,state,offset,anchor:input.anchorY});
  }

  const anchorY = original.anchorY + (original.overlayOffsetY ?? 0);
  const topOf = c => anchorY - c.anchor;
  const top = Math.max(0,...captures.map(c => topOf(c) + Math.max(0,-c.offset)));
  const bottom = Math.min(height,...captures.map(c => topOf(c) + Math.min(c.png.height,height-c.offset)));
  if (bottom <= top) return unavailable('No aligned captured rows overlap.');
  const mask = new Uint8Array(width * height);
  function exclude(x,y,right,end) {
    x = Math.max(0,Math.floor(x)); right = Math.min(width,Math.ceil(right));
    if (right <= x) return;
    for (let row = Math.max(0,Math.floor(y)); row < Math.min(height,Math.ceil(end)); row++) {
      mask.fill(1,row*width+x,row*width+right);
    }
  }
  exclude(0,0,width,top);
  exclude(0,bottom,width,height);
  for (const c of captures) {
    for (const r of c.state.overlays) {
      const y = r.y + topOf(c) - c.offset;
      exclude(r.x,y,r.x+r.width,y+r.height);
    }
  }
  const visiblePixels = mask.length - mask.reduce((sum,n) => sum+n,0);
  if (!visiblePixels) return unavailable('All shared pixels are obscured by overlays.');
  const files = Object.fromEntries(roles.map(role=>[role,path.resolve(directory,'matched-'+role+'.png')]));
  const inputPaths = new Set(roles.map(role=>path.resolve(inputs[role].file)));
  if (Object.values(files).some(file=>inputPaths.has(file))) return unavailable('A comparison output would overwrite its source capture.');
  await mkdir(directory,{recursive:true});
  for (const c of captures) {
    const png = new PNG({width,height});
    PNG.bitblt(c.png,png,0,top-topOf(c),width,bottom-top,0,top);
    for (let i=0;i<mask.length;i++) {
      if (!mask[i]) continue;
      const shade = ((i%width + Math.floor(i/width)) % 12 < 2) ? 172 : 213;
      png.data.fill(shade,i*4,i*4+3);
      png.data[i*4+3]=255;
    }
    await writeFile(files[c.role],PNG.sync.write(png));
  }
  return {status:'matched',files,width,height,anchorY,visiblePixels,totalPixels:width*height,
    commonRows:{top,bottom},overlayCounts:Object.fromEntries(captures.map(c => [c.role,c.state.overlays.length])),
    maskMeaning:'Identical gray hatching excludes overlay pixels and areas outside any captured viewport. Compare only exposed pixels.'};
}
