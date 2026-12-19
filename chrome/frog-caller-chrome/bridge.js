// Chrome can invalidate ports before the old panel receives pagehide.
export function disconnectPort(port) {
  try { port?.disconnect(); }
  catch (error) {
    if (!/extension context invalidated|disconnected port/i.test(error.message)) throw error;
  }
}
export function connectProfiles(role,receive,closed) {
  const port=chrome.runtime.connectNative("com.speakingfrog.audio");
  let active=true,linked=false;
  function close(reason) {
    if (!active) return;
    active=false;
    disconnectPort(port);
    if (reason) closed(reason);
  }
  port.onDisconnect.addListener(()=>{
    if (!active) return;
    const error=chrome.runtime.lastError?.message;
    close(error || "Helper disconnected. Run Install Speaking Frog.bat and reconnect.");
  });
  port.onMessage.addListener(msg=>{
    if (!active) return;
    if (msg.type==="error") return close(msg.message || "Connection failed.");
    if (msg.type==="linked") linked=true;
    try {
      if (msg.type==="relay" && linked) receive("data",JSON.parse(msg.data));
      else if (msg.type==="waiting" || msg.type==="linked") receive(msg.type);
    } catch(e) { close(e.message); }
  });
  port.postMessage({type:"bridge",role});
  return {close,send(message) {
    if (!active || !linked) return;
    try {
      if (new TextEncoder().encode(JSON.stringify(message)).length>16384)
        return close("Caption too long. Reconnect and use shorter turns.");
      port.postMessage(message);
    } catch(e) { close(e.message); }
  }};
}
