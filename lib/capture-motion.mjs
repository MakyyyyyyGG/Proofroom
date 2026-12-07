import { PNG } from 'pngjs';

export const overviewLimit = 10000;

// This function runs inside the captured page. Only observe content and move
// the root scroll position. Drawers, tabs and other controls stay as found.
async function settleViewport({top, budget, first, observed}) {
  window.scrollTo({top, behavior:'instant'});
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const start = performance.now();
  const selector = 'main,section,article,figure,header,footer,h1,h2,h3,h4,p,li,img,button,[data-aos],[data-animate],[style*="opacity"],[class*="reveal"]';
  let last = null, stableSince = start;
  for (;;) {
    const seen = [], signature = [];
    let waitingEntrance = false, markedEntrance = false, loadingImage = false;
    for (const el of document.querySelectorAll(selector)) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || r.bottom <= 0 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth) continue;
      if (el.closest('[hidden],[inert],[aria-hidden="true"],dialog:not([open])')) continue;
      const visible = el.checkVisibility({opacityProperty:true,visibilityProperty:true});
      if (!visible) {
        waitingEntrance = true;
        if (el.matches('[data-aos],[data-animate],[class*="reveal"]') && r.top >= 0 && r.top < innerHeight * 0.8) markedEntrance = true;
      }
      if (el.tagName === 'IMG' && visible && !el.complete) loadingImage = true;
      if (visible) seen.push(el);
      signature.push(Math.round(r.top), Math.round(r.left), Math.round(r.height), Math.round(r.width),
        visible ? getComputedStyle(el).opacity : '-');
    }
    const active = document.getAnimations().some(animation => {
      const target = animation.effect?.target;
      if (!target?.getBoundingClientRect || !['running','pending'].includes(animation.playState) ||
          !Number.isFinite(animation.effect.getComputedTiming().endTime)) return false;
      const r = target.getBoundingClientRect();
      return r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
    });
    const now = performance.now(), value = signature.join(',');
    if (value !== last) { last = value; stableSince = now; }
    const quiet = now - stableSince >= 130;
    // Give a mounted but still transparent block time to start deferred JS.
    // Permanently hidden elements and continuous effects must not stall a job.
    const grace = waitingEntrance ? 1200 : first ? 230 : 135;
    const settled = quiet && !active && !loadingImage && now - start >= grace;
    if (settled || now - start >= budget) {
      if (observed) for (const el of seen) {
        if (observed.has(el)) continue;
        let opacity = 1;
        for (let node = el; node; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
        observed.set(el, {top:el.getBoundingClientRect().top + scrollY,opacity});
      }
      return {top:scrollY, height:document.documentElement.scrollHeight, viewport:innerHeight,
        unsettled:(!settled && (active || loadingImage || !quiet)) || markedEntrance};
    }
    await sleep(65);
  }
}

export function settleCapturePosition(page,top) {
  return page.evaluate(settleViewport,{top,budget:4500,first:false});
}

export async function prepareCapture(page) {
  const observed = await page.evaluateHandle(() => new Map());
  const deadline = Date.now() + 16000;
  let limited = false;
  const settle = async (top, first=false) => {
    const budget = Math.max(180,Math.min(4500,deadline-Date.now()));
    // Pass the page-owned Map as a handle, without exposing it to site scripts.
    const frame = await page.evaluate(settleViewport, {top,budget,first,observed});
    limited ||= frame.unsettled;
    return frame;
  };
  try {
    let frame = await settle(0,true);
    while (frame.top + frame.viewport < Math.min(overviewLimit,frame.height)) {
      const next = await settle(frame.top + Math.floor(frame.viewport*0.72));
      if (next.top <= frame.top || Date.now() >= deadline) { limited = true; break; }
      frame = next;
    }
    await settle(0);
    const resets = await observed.evaluate((entries, limit) => {
      for (const [el,then] of entries) {
        if (then.top < innerHeight || then.top >= limit) continue;
        if (!el.isConnected || !el.checkVisibility({opacityProperty:true,visibilityProperty:true})) return true;
        if (Math.abs(el.getBoundingClientRect().top + scrollY - then.top) > 4) return true;
        let opacity = 1;
        for (let node = el; node; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
        if (opacity < then.opacity - 0.05) return true;
      }
      return false;
    }, overviewLimit);
    return {resets,limited};
  } finally { await observed.dispose(); }
}

// A viewport-triggered section that disappears on exit cannot be photographed
// from the top of the document. Collect overlapping views, using their middle
// bands so ordinary fixed headers and bottom bars are not repeated at seams.
export async function captureScrollingOverview(page, width, height) {
  const result = new PNG({width,height});
  const observed = await page.evaluateHandle(() => new Map());
  let y = 0, limited = false;
  const deadline = Date.now() + 16000;
  try {
    const viewport = page.viewportSize().height;
    while (y < height) {
      const target = Math.max(0, y - Math.floor(viewport * 0.28));
      const frame = await page.evaluate(settleViewport, {top:target,first:false,
        budget:Math.max(180,Math.min(4500,deadline-Date.now())),observed});
      limited ||= frame.unsettled;
      const localY = y - frame.top;
      const end = frame.top + viewport >= height ? height : Math.min(height,frame.top+Math.floor(viewport*0.76));
      if (localY < 0 || end <= y || localY + end - y > viewport) {
        // Scroll snapping or a shrinking page can leave an unreachable band.
        // Keep the browser's own overview rather than fabricating missing pixels.
        await page.evaluate(() => window.scrollTo({top:0,behavior:'instant'}));
        const bytes = await page.screenshot({fullPage:true,clip:{x:0,y:0,width,height},caret:'hide',timeout:10000});
        return {bytes,limited:true};
      }
      const bytes = await page.screenshot({clip:{x:0,y:localY,width,height:end-y},caret:'hide',timeout:10000});
      const band = PNG.sync.read(bytes);
      PNG.bitblt(band,result,0,0,width,end-y,0,y);
      y = end;
    }
    return {bytes:PNG.sync.write(result),limited,scrolled:true};
  } finally {
    await page.evaluate(() => window.scrollTo({top:0,behavior:'instant'}));
    await observed.dispose();
  }
}
