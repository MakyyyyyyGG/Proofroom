export const techniques=['group related content','change reading order','compact repeated items','adjust type or contrast','rebalance spacing or scale','clarify an interaction','other'];

export function projectKey(config) {
  try {
    const url=new URL(config.sourceUrl || config.repoUrl || config.previewUrl);
    if(!['http:','https:'].includes(url.protocol) || url.username || url.password)return '';
    if(url.hostname==='github.com')return url.origin+url.pathname.replace(/\/$/,'').replace(/\.git$/i,'').toLowerCase();
    return url.origin+url.pathname.replace(/\/$/,'')+url.search;
  } catch {return '';}
}

export function rememberDecision(conn,run,item,decision,note='',share=false) {
  const project=projectKey(run.config);
  if(!project || !item.id || !item.version)return;
  // Replace a changed vote on the same version. A genuinely revised proposal keeps its own vote.
  const technique=techniques.includes(item.design?.technique)?item.design.technique:'other';
  const study=item.design?.exploration;
  const title=study?.directions?.find(direction=>direction.id===study.selected)?.title || item.design?.title;
  const suggestion=[item.fix,title,item.design?.rationale].filter(Boolean).map(text=>String(text).slice(0,240)).join(' · ');
  conn.prepare(`INSERT INTO design_feedback(run,item,version,project,page,kind,viewport,element,technique,suggestion,decision,note,shared)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(run,item,version) DO UPDATE SET
    decision=excluded.decision,note=excluded.note,shared=excluded.shared`).run(
    run.id,item.id,item.version,project,item.path || '/',item.kind || 'usability',item.viewport || 'both',
    String(item.element || '').slice(0,180),technique,suggestion,
    decision,note,Number(!!note && share===true));
}

export function initializeMemory(conn) {
  const exists=conn.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='design_feedback'");
  if(exists.get())return;
  conn.exec('BEGIN IMMEDIATE');
  try {
    if(!exists.get()) {
      conn.exec(`CREATE TABLE design_feedback(id INTEGER PRIMARY KEY AUTOINCREMENT,run TEXT NOT NULL,item TEXT NOT NULL,
        version TEXT NOT NULL,project TEXT NOT NULL,page TEXT NOT NULL,kind TEXT NOT NULL,viewport TEXT NOT NULL,
        element TEXT NOT NULL,technique TEXT NOT NULL,suggestion TEXT NOT NULL,decision TEXT NOT NULL,note TEXT NOT NULL,
        shared INTEGER NOT NULL,UNIQUE(run,item,version));
        CREATE INDEX design_feedback_project ON design_feedback(project,kind);
        CREATE INDEX design_feedback_kind ON design_feedback(kind,viewport);`);
      for(const row of conn.prepare("SELECT data FROM runs WHERE json_type(data,'$.recommendations')='array' ORDER BY updated").iterate()) {
        const run=JSON.parse(row.data);
        for(const item of run.recommendations) {
          if(item.status==='approved' || item.status==='kept')rememberDecision(conn,run,item,item.status==='approved'?'approve':'keep');
        }
      }
    }
    conn.exec('COMMIT');
  } catch(error){conn.exec('ROLLBACK');throw error;}
}

export function relevantMemory(conn,ctx,item) {
  const project=projectKey(ctx.config);
  if(!project)return null;
  const kind=item.kind || 'usability', viewport=item.viewport || 'both';
  const examples=conn.prepare(`SELECT element,technique,suggestion,decision,substr(note,1,700) AS note FROM design_feedback
    WHERE project=? AND (kind=? OR element=?)
    ORDER BY (element=?) DESC,(page=?) DESC,(viewport=?) DESC,id DESC LIMIT 4`)
    .all(project,kind,item.element,item.element,item.path,viewport);
  const sharedNotes=conn.prepare(`SELECT decision,substr(note,1,700) AS note FROM design_feedback
    WHERE project<>? AND shared=1 AND kind=? AND (viewport=? OR viewport='both' OR ?='both')
    ORDER BY id DESC LIMIT 3`).all(project,kind,viewport,viewport);
  // Share only a fixed technique name and vote counts across projects unless the reviewer shares a note.
  const patterns=conn.prepare(`SELECT technique,SUM(decision='approve') AS approved,SUM(decision='redesign') AS redesigned,
    SUM(decision='keep') AS kept,COUNT(DISTINCT project) AS projects FROM design_feedback
    WHERE project<>? AND kind=? AND technique<>'other' AND (viewport=? OR viewport='both' OR ?='both')
    GROUP BY technique HAVING COUNT(DISTINCT project)>=2 ORDER BY projects DESC,MAX(id) DESC LIMIT 3`).all(project,kind,viewport,viewport);
  return examples.length || sharedNotes.length || patterns.length?{examples,sharedNotes,patterns}:null;
}

export function memoryPage(conn,before=0) {
  const limit=25;
  const rows=conn.prepare(`SELECT id,project,page,element,technique,suggestion,decision,note,shared FROM design_feedback
    WHERE (?=0 OR id<?) ORDER BY id DESC LIMIT ?`).all(before,before,limit+1);
  const totals=conn.prepare("SELECT COUNT(*) AS decisions,COUNT(DISTINCT project) AS projects FROM design_feedback").get();
  const recent=conn.prepare('SELECT decision FROM design_feedback ORDER BY id DESC LIMIT 40').all();
  const outcomes=[recent.slice(0,20),recent.slice(20)].filter(group=>group.length).map(group=>{
    const counts={total:group.length,approve:0,redesign:0,keep:0};
    for(const row of group)counts[row.decision]++;
    return counts;
  });
  return {...totals,outcomes,entries:rows.slice(0,limit),next:rows.length>limit?rows[limit-1].id:null};
}
