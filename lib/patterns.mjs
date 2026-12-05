// A self-described anti-pattern gallery teaches conventions that ordinary product pages may use unintentionally.
export function gallerySpecimens(views) {
  const identity=[views.desktop?.title,views.mobile?.title,...(views.desktop?.headings || []).slice(0,2)].join(' ');
  if(!/\b(?:slopstrap|design anti[- ]?patterns?|AI (?:slop|design patterns?))\b/i.test(identity))return [];
  const byTitle=new Map();
  for(const size of ['desktop','mobile']) {
    for(const capture of views[size]?.specimens || []) {
      if(!capture.title || !capture.screenshot)continue;
      const entry=byTitle.get(capture.title) || {title:capture.title};
      entry[size]=capture.screenshot;
      entry[size+'Width']=capture.width;
      byTitle.set(entry.title,entry);
    }
  }
  return byTitle.size>1?[...byTitle.values()]:[];
}

export function patternFinding(pattern,page) {
  return {kind:'pattern',patternTitle:pattern.title,element:pattern.title,path:page.path,role:page.role,template:page.template,
    screenshot:pattern.desktop || pattern.mobile,evidence:pattern.signal,impact:pattern.risk,fix:pattern.alternative,
    criterion:pattern.criterion,referencePattern:pattern.referencePattern};
}
