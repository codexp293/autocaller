const prefix="frog.captions.";
export function transcriptName(record) {
  const date=new Date(record.started);
  const pad=n=>String(n).padStart(2,"0");
  const day=[date.getFullYear(),pad(date.getMonth()+1),pad(date.getDate())].join("-");
  const time=[date.getHours(),date.getMinutes(),date.getSeconds()].map(pad).join("-");
  const clean=record.title.replace(/[\/\\]/g,"／").replace(/[<>:"|?*\x00-\x1f]/g," ").replace(/\s+/g," ").trim();
  const title=clean.slice(0,170).replace(/[\uD800-\uDBFF]$/,"").replace(/[. ]+$/,"");
  return day+" "+time+" - "+(title || "Transcript");
}
export function formatCall(record) {
  return [record.title, new Date(record.started).toLocaleString(), ...record.entries.map(e=>
    "["+new Date(e.at).toLocaleTimeString()+"] "+e.speaker+(e.note?" ("+e.note+")":"")+"\n"+e.text)].join("\n\n");
}

// Save on every caption revision so closing the popup needs no asynchronous flush.
export function callHistory(storage, changed) {
  let current, draft, reply;
  const unsaved=new Map();
  function persist() {
    try {
      storage.setItem(prefix+current.id,JSON.stringify(current));
      unsaved.delete(current.id);
    } catch {
      unsaved.set(current.id,current);
    }
    changed(current,unsaved.size);
  }
  function get(id) {
    return unsaved.get(id) || JSON.parse(storage.getItem(prefix+id) || "null");
  }
  return {
    begin(title) {
      current ??= {id:crypto.randomUUID(),title,started:Date.now(),entries:[]};
    },
    heard(text,final=false) {
      if (!current || !text.trim()) return;
      if (!draft) {
        draft={speaker:"Other caller",at:Date.now()};
        current.entries.push(draft);
      }
      draft.text=text;
      draft.note=final?"":"Unsent caption";
      if (final) draft=null;
      persist();
    },
    answer(text,shown=false) {
      if (!current || !text.trim()) return;
      reply={speaker:"Speaking Frog",at:Date.now(),text,note:shown?"Shown, not spoken":"Playback unconfirmed"};
      current.entries.push(reply);
      if (shown) reply=null;
      persist();
    },
    played() {
      if (!reply) return;
      reply.note="";
      reply=null;
      persist();
    },
    stop(paused) {
      draft=reply=null;
      if (!paused) current=null;
      changed(current,unsaved.size);
    },
    get,
    rename(id,title) {
      const record=get(id);
      if (!record || id===current?.id || !title.trim()) return;
      record.title=title.trim();
      try {
        storage.setItem(prefix+id,JSON.stringify(record));
        unsaved.delete(id);
      } catch { unsaved.set(id,record); }
      changed(current,unsaved.size);
    },
    list() {
      const ids=new Set(unsaved.keys());
      for(let i=0;i<storage.length;i++){
        const key=storage.key(i);
        if(key?.startsWith(prefix)) ids.add(key.slice(prefix.length));
      }
      return [...ids].map(get).filter(Boolean).sort((a,b)=>b.started-a.started);
    },
    remove(id) {
      if (current?.id===id) return;
      storage.removeItem(prefix+id);
      unsaved.delete(id);
      changed(current,unsaved.size);
    }
  };
}

export function setupHistory($) {
  let active, selected;
  const log=callHistory(localStorage,(current,errors)=>{
    active=current?.id;
    $("logStatus").textContent=errors?"Storage full. Export unsaved calls before closing.":current?.entries.length?
      current.entries.length+" captions saved locally":"Text saved locally during calls";
    $("logStatus").classList.toggle("warning",!!errors);
    if ($("historyDialog").open) refresh();
  });
  function refresh() {
    const records=log.list();
    selected=records.find(r=>r.id===$("sessions").value) || records[0];
    $("sessions").replaceChildren(...records.map(r=>new Option(
      new Date(r.started).toLocaleString()+" · "+r.title,r.id)));
    $("sessions").hidden=!selected;
    if (selected) $("sessions").value=selected.id;
    const view=$("captions");
    const follow=view.scrollHeight-view.clientHeight-view.scrollTop<24;
    view.textContent=selected?formatCall(selected):"No saved captions yet. Start listening to create a transcript.";
    if (follow && selected && active===selected.id) view.scrollTop=view.scrollHeight;
    $("deleteCall").disabled=!selected || selected.id===active;
    $("renameCall").disabled=!selected || selected.id===active;
    $("exportText").disabled=$("exportJson").disabled=!selected;
  }
  $("history").onclick=()=>{refresh();$("historyDialog").showModal();};
  $("closeHistory").onclick=()=>$("historyDialog").close();
  $("sessions").onchange=refresh;
  $("renameCall").onclick=()=>{
    if (!selected || selected.id===active) return;
    const number=selected.title.match(/^Call \d+ - /)?.[0] || "";
    const name=window.prompt("Job title for this transcript",selected.title.slice(number.length))?.trim();
    if (name) log.rename(selected.id,number+name);
  };
  $("deleteCall").onclick=()=>{
    if (selected && window.confirm("Delete this transcript permanently from this Chrome profile?")) log.remove(selected.id);
  };
  function download(ext) {
    if (!selected) return;
    const json=ext==="json";
    const blob=new Blob([json?JSON.stringify(selected,null,2):formatCall(selected)],{type:json?"application/json":"text/plain;charset=utf-8"});
    const link=document.createElement("a");
    link.href=URL.createObjectURL(blob);
    link.download=transcriptName(selected)+"."+ext;
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),30000);
  }
  $("exportText").onclick=()=>download("txt");
  $("exportJson").onclick=()=>download("json");
  return log;
}
