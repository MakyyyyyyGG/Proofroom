// Runs in the rendered page. Hidden dropdown links belong to a visible parent item.
function readNavigation() {
  const scope='nav,[role="navigation"]';
  const banner='header,[role="banner"]';
  const visible=el=>el && !el.closest('[hidden],[inert],[aria-hidden="true"]') && el.checkVisibility({opacityProperty:true,visibilityProperty:true});
  const usable=el=>{
    const href=el?.getAttribute('href')?.trim();
    if(!href || (href.startsWith('#') && !href.startsWith('#/')))return false;
    try {const url=new URL(href,document.baseURI);return url.origin===location.origin && /^https?:$/.test(url.protocol);}
    catch{return false;}
  };
  const name=el=>(el.getAttribute('aria-label') || el.textContent || '').trim();
  const nameFromLabel=el=>el.getAttribute('aria-label') || document.getElementById(el.getAttribute('aria-labelledby'))?.textContent || '';
  const navs=[...document.querySelectorAll(scope)].filter(el=>visible(el) && !el.closest('footer,aside,[role="contentinfo"]') &&
    !/breadcrumb|pagination|on this page/i.test(nameFromLabel(el)));
  const nav=navs.find(el=>/primary|main|global/i.test(nameFromLabel(el))) || navs.find(el=>el.closest(banner)) || navs[0] || [...document.querySelectorAll(banner)].find(visible);
  if(!nav)return {home:null,items:[]};
  const header=nav.closest(banner) || document.querySelector(banner);
  const home=[...(header || nav).querySelectorAll('a[href]')].find(el=>visible(el) && usable(el) &&
    (el.relList.contains('home') || /^home(?:page)?$/i.test(name(el)) || new URL(el.href).pathname==='/'));
  const controls=[...nav.querySelectorAll('a[href],button,summary,[role="button"]')];
  const groups=[], seen=new Set();
  const navToggle=nav.matches(banner)?controls.find(el=>visible(el) && el.matches('button:not([type="submit"]),[role="button"]') &&
    !el.closest('form') && el.getAttribute('aria-expanded')==='false' && (/menu|navigation/i.test(name(el)) ||
      document.getElementById(el.getAttribute('aria-controls'))?.matches(scope))):null;
  for(const [index,el] of controls.entries()) {
    if(!visible(el) || seen.has(el))continue;
    // The outermost list item owns its child lists. Unlisted menus commonly use
    // a button with an aria-controls target or a sibling panel in its wrapper.
    let owner=el.closest('li,details');
    if(owner && !nav.contains(owner))owner=null;
    for(let parent=owner?.parentElement?.closest('li,details');parent && nav.contains(parent);parent=parent.parentElement?.closest('li,details'))owner=parent;
    const members=owner ? [...owner.querySelectorAll('a[href],button,summary,[role="button"]')] : [el];
    const panels=members.flatMap(control=>(control.getAttribute('aria-controls') || '').split(/\s+/).filter(Boolean).map(id=>document.getElementById(id))).filter(Boolean);
    if(!owner && !panels.length && el.nextElementSibling?.matches('ul,[role="menu"],[role="group"],[hidden]'))panels.push(el.nextElementSibling);
    for(const panel of panels)members.push(...panel.querySelectorAll('a[href]'));
    for(const member of members)seen.add(member);
    const links=members.filter(usable);
    const top=el.matches('a[href]') && usable(el) ? el : links.find(link=>/^(?:.*\s)?overview$/i.test(name(link))) || links[0];
    const trigger=members.find(member=>visible(member) && member.matches('button:not([type="submit"]),summary,[role="button"]') &&
      !member.closest('form') && (member.hasAttribute('aria-expanded') || member.hasAttribute('aria-haspopup') || member.matches('summary')));
    if(top || trigger)groups.push({top:top?.href,links:links.map(link=>link.href),trigger:trigger?controls.indexOf(trigger):null,index});
  }
  return {home:home?.href,items:groups,navToggle:navToggle?controls.indexOf(navToggle):null,
    navIndex:[...document.querySelectorAll('nav,[role="navigation"],header,[role="banner"]')].indexOf(nav)};
}

export async function primaryNavigation(page) {
  let snapshot=await page.evaluate(readNavigation);
  const control=(snapshot,index)=>page.locator('nav,[role="navigation"],header,[role="banner"]').nth(snapshot.navIndex)
    .locator('a[href],button,summary,[role="button"]').nth(index);
  let menu;
  if(Number.isInteger(snapshot.navToggle)) {
    menu=control(snapshot,snapshot.navToggle);
    try {
      await menu.click({timeout:900});
      snapshot=await page.evaluate(readNavigation);
    } catch {menu=null;}
  }
  // Some disclosure menus mount their links only after opening. Limit this to
  // explicit nav disclosure controls; other buttons can perform site actions.
  for(const item of snapshot.items.filter(item=>!item.top && item.trigger!==null)) {
    const trigger=control(snapshot,item.trigger);
    try {
      await trigger.click({timeout:900});
      const updated=await page.evaluate(readNavigation);
      const expanded=updated.items.find(group=>group.index===item.index);
      if(expanded?.top)Object.assign(item,expanded);
      if(await trigger.getAttribute('aria-expanded')==='true' || await trigger.evaluate(el=>el.matches('summary') && el.parentElement.open))
        await trigger.click({timeout:900});
    } catch { /* The inventory still includes links from other discovery sources. */ }
  }
  if(menu && await menu.getAttribute('aria-expanded',{timeout:900}).catch(()=>null)==='true')await menu.click({timeout:900}).catch(()=>{});
  return {primary:[snapshot.home,...snapshot.items.map(item=>item.top)].filter(Boolean),children:snapshot.items.flatMap(item=>item.links)};
}
