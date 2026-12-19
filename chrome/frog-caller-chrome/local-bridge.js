export function connectProfiles(role,receive,closed){
  const url="/link";
  const events=new EventSource(url);
  let secret,active=true,queue=Promise.resolve();
  function close(reason){
    if(!active)return;
    active=false;
    events.close();
    if(reason)closed(reason);
  }
  events.onerror=()=>close("Connection lost or another meeting is already connected. Check the local helper and reconnect both panels.");
  events.onmessage=e=>{
    if(!active)return;
    const msg=JSON.parse(e.data);
    if(msg.type==="session")secret=msg.secret;
    if(msg.type==="error")close(msg.message);
    if(msg.type==="linked")receive("linked");
    if(msg.type==="relay")receive("data",JSON.parse(msg.data));
  };
  return {close,send(msg){
    queue=queue.then(async()=>{
      if(!active)return;
      const res=await fetch(url,{method:"POST",headers:{"X-Frog-Session":secret},body:JSON.stringify(msg),signal:AbortSignal.timeout(4000)});
      if(!res.ok)close("Could not relay captions. Reconnect both panels.");
    }).catch(()=>close("Local helper unavailable. Reconnect both panels."));
  }};
}
