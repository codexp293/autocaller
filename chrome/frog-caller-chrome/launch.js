// One long-lived native port keeps the local page available across all calls.
let tabsHost;
function helperStatus(ok) {
  chrome.action.setBadgeText?.({text:ok?"":"!"});
  chrome.action.setTitle?.({title:ok?"Speaking Frog - Local helper ready":"Run Install Speaking Frog.bat once, then click Frog again."});
}
function startTabs(){
  if(tabsHost || !chrome.runtime.connectNative)return;
  try {
    const host=tabsHost=chrome.runtime.connectNative("com.speakingfrog.tabs");
    let started=false;
    host.onMessage.addListener(msg=>{
      if(tabsHost!==host)return;
      started=msg.type==="ready" || msg.type==="existing";
      helperStatus(started);
    });
    host.onDisconnect.addListener(()=>{
      void chrome.runtime.lastError;
      if(tabsHost===host){
        tabsHost=null;
        if(!started)helperStatus(false);
      }
    });
    host.postMessage({type:"start"});
  } catch {
    tabsHost=null;
    helperStatus(false);
  }
}
﻿let queue=Promise.resolve();
chrome.action.onClicked.addListener(tab=>{
  startTabs();
  queue=queue.catch(()=>{}).then(()=>openPanel(tab));
  return queue;
});
async function openPanel(tab) {
  const url=new URL(tab.url || "about:blank");
  const chat=url.origin==="https://chatgpt.com" && /\/c\/(?:local-chatgpt(?:%3A|:))?[\w-]+\/?$/i.test(url.pathname);
  const meeting=url.protocol==="https:" && /(^|\.)begun\.com$/i.test(url.hostname);
  const page=chrome.runtime.getURL(meeting?"meeting.html":"caller.html");
  const windows=await chrome.windows.getAll({populate:true,windowTypes:["popup"]});
  const panels=windows.flatMap(w=>w.tabs.filter(t=>t.url?.startsWith(page+"?"))
    .map(t=>({win:w.id,id:t.id,params:new URL(t.url).searchParams})));
  const match=panels.find(p=>p.params.get("tab")===String(tab.id)) ||
    (chat && panels.find(p=>p.params.get("path")===url.pathname));
  if (match) {
    if (chat && match.params.get("tab")===String(tab.id))
      await chrome.runtime.sendMessage({type:"reconnect",controller:match.id,tab:tab.id,path:url.pathname}).catch(()=>{});
    return chrome.windows.update(match.win,{focused:true});
  }
  if (!chat && !meeting && panels.length===1 && url.protocol==="https:" && !/(^|\.)chatgpt\.com$/i.test(url.hostname)) {
    await chrome.runtime.sendMessage({type:"pair-audio",controller:panels[0].id,tab:tab.id,host:url.hostname}).catch(()=>{});
    return chrome.windows.update(panels[0].win,{focused:true});
  }
  const target=chat?page+"?tab="+tab.id+"&path="+encodeURIComponent(url.pathname):meeting?page+"?tab="+tab.id:page;
  await chrome.windows.create({type:"popup",width:440,height:meeting?520:750,focused:true,url:target});
}
