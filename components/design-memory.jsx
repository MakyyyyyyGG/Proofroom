"use client";

import {useEffect, useState} from "react";
import {Modal} from "./review-form";

const labels={approve:"Approved",redesign:"Redesign requested",keep:"Kept current"};

export function DesignMemory({api,close}) {
  const [data,setData]=useState(null);
  const [busy,setBusy]=useState(true);
  const [error,setError]=useState("");
  useEffect(()=>{
    let active=true;
    api("/api/design-memory").then(page=>{if(active)setData(page);})
      .catch(e=>{if(active)setError(e.message);}).finally(()=>{if(active)setBusy(false);});
    return ()=>{active=false;};
  },[api]);
  async function update(id) {
    setBusy(true);setError("");
    try {
      if(id) setData(await api("/api/design-memory",{method:"POST",body:JSON.stringify({action:"forget",id})}));
      else {
        const page=await api("/api/design-memory?before="+data.next);
        setData({...page,entries:[...data.entries,...page.entries]});
      }
    } catch(e){setError(e.message);} finally {setBusy(false);}
  }
  return <Modal title="Design memory" close={close}>
    <div className="modal-copy design-memory">
      <p>Future suggestions use your decisions on similar sections. Notes stay with their project unless you choose to share them. Forgetting a decision removes it from future suggestions.</p>
      {error && <p role="alert" className="form-error">{error}</p>}
      {!data && busy && <p role="status">Loading decisions…</p>}
      {data && <p className="small-muted" role="status">{data.decisions
        ? data.decisions+" saved decision"+(data.decisions===1?"":"s")+" across "+data.projects+" project"+(data.projects===1?"":"s")
        : "No decisions yet. Approve, redesign, or keep a recommendation to start."}</p>}
      {data?.outcomes.map((group,i)=><p className="small-muted" key={i}>
        {i?"Previous":"Latest"} {group.total} · {group.approve} approved · {group.redesign} requested redesign · {group.keep} kept
      </p>)}
      {data?.entries.map(row=><article key={row.id}>
        <div><strong>{row.element}</strong> · {labels[row.decision]}</div>
        <small>{row.project} · {row.page}</small>
        <p>{row.suggestion}</p>
        {row.note && <p><strong>{row.shared?"Shared note":"Project note"}</strong> · {row.note}</p>}
        <button type="button" className="text-button" aria-label={"Forget decision for "+row.element}
          onClick={()=>update(row.id)} disabled={busy}>Forget decision</button>
      </article>)}
      {data?.next && <button type="button" className="quiet-button" onClick={()=>update()} disabled={busy}>Show older decisions</button>}
    </div>
  </Modal>;
}
