import {connectProfiles} from "./bridge.js";
import {transcript} from "./logic.js";
const $=id=>document.getElementById(id);
const id=Number(new URLSearchParams(location.search).get("tab"));
const local=location.hostname==="127.0.0.1";
const Recognition=window.SpeechRecognition || window.webkitSpeechRecognition;
let link,target,session,turn;
function show(phase,note) {
  $("phase").textContent=phase;
  $("status").textContent=note;
  $("connect").textContent=link?"Disconnect":local?"Share meeting tab":"Connect to ChatGPT";
  $("probe").disabled=!!session && !turn?.probe;
  $("probe").textContent=turn?.probe?"Cancel audio check":"Check Begun audio for 10 seconds";
  $("connect").disabled=!!turn?.probe;
}
function pause() {
  const t=turn;
  turn=null;
  if (local && session?.stream) session.stream.getAudioTracks()[0].enabled=false;
  if (!t) return;
  clearTimeout(t.retry);
  clearInterval(t.timer);
  clearTimeout(t.deadline);
  $("level").value=0;
  t.rec?.abort();
  t.track?.stop();
}
function stop() {
  pause();
  const s=session;
  session=null;
  if (!s) return;
  if (s.player) { s.player.pause(); s.player.srcObject=null; }
  s.stream?.getTracks().forEach(t=>t.stop());
  s.ctx?.close().catch(()=>{});
}
function disconnect(reason) {
  stop();
  link?.close();
  link=target=null;
  show("Offline",reason);
}
async function checkTab() {
  const tab=await chrome.tabs.get(id);
  const url=new URL(tab.url || "about:blank");
  if (url.protocol!=="https:" || !/(^|\.)begun\.com$/i.test(url.hostname) ||
      tab.pendingUrl || (target && tab.url!==target.url))
    throw Error("Click Frog again on the Begun meeting tab.");
  return tab;
}
async function selectMeeting(){
  const stream=await navigator.mediaDevices.getDisplayMedia({
    video:{displaySurface:"browser"},audio:{suppressLocalAudioPlayback:false},
    monitorTypeSurfaces:"exclude",systemAudio:"exclude",selfBrowserSurface:"exclude",surfaceSwitching:"exclude"
  });
  const screen=stream.getVideoTracks()[0], audio=stream.getAudioTracks()[0];
  if(screen?.getSettings().displaySurface!=="browser" || !audio || /chatgpt/i.test(audio.label)){
    stream.getTracks().forEach(track=>track.stop());
    throw Error("Select the meeting under Chrome Tab and enable tab audio.");
  }
  screen.enabled=false;
  audio.enabled=false;
  const s=session={stream};
  for(const track of stream.getTracks()){
    track.onended=()=>{if(session===s)disconnect("Tab sharing ended. Reconnect both panels.");};
  }
  try {
    s.ctx=new AudioContext({sinkId:{type:"none"}});
    s.meter=s.ctx.createAnalyser();
    s.meter.fftSize=4096;
    s.source=s.ctx.createMediaStreamSource(stream);
    s.source.connect(s.meter);
    await s.ctx.resume();
    if(session!==s || stream.getTracks().some(track=>track.readyState==="ended"))throw Error("Tab sharing ended.");
    return {title:"Shared tab"};
  }catch(e){stop();throw e;}
}
function recognize(t) {
  if (turn!==t) return;
  const rec=t.rec=new Recognition();
  rec.lang=t.lang;
  rec.continuous=rec.interimResults=true;
  const current=()=>turn===t && t.rec===rec;
  let final="",pending="";
  function send() {
    link.send({type:"caption",token:t.token,final:[t.previous,final].filter(Boolean).join(" "),pending});
  }
  rec.onresult=e=>{
    if (!current()) return;
    t.failures=0;
    const words=transcript(e.results);
    if (words.final || words.pending) {
      t.words=true;
      show("Listening","Speech recognized.");
    }
    ({final,pending}=words);
    send();
  };
  rec.onerror=e=>{
    if (!current() || e.error==="no-speech") return;
    if (e.error==="network" && ++t.failures<=2) return;
    disconnect("Chrome speech recognition failed ("+e.error+"). Check permissions and network.");
  };
  rec.onend=()=>{
    if (!current()) return;
    t.rec=null;
    // Words that were never finalized must not hold back the question already heard.
    const heard=final || pending;
    pending="";
    if (heard) send();
    t.previous=[t.previous,final].filter(Boolean).join(" ");
    t.retry=setTimeout(()=>recognize(t),t.failures?1200:250);
  };
  try {rec.start(t.track);} catch(e) {disconnect(e.message);}
}
async function listen(msg,probe=false) {
  pause();
  const t=turn={token:msg.token,lang:msg.lang,previous:"",failures:0,probe};
  show("Starting","Opening Begun tab audio…");
  t.deadline=setTimeout(()=>{
    if (turn===t) disconnect("Tab audio did not start. Click Frog on the Begun tab again.");
  },12000);
  try {
    if(local && !session) throw Error("Share your meeting tab first.");
    if(local) session.stream.getAudioTracks()[0].enabled=true;
    if (!session) {
      // Built locally and published only when complete: a pause during setup used to
      // leave a half-built session that crashed the next Resume and kept the tab muted.
      const s={};
      const abandon=()=>{
        if (s.player) { s.player.pause(); s.player.srcObject=null; }
        s.stream?.getTracks().forEach(track=>track.stop());
        s.ctx?.close().catch(()=>{});
      };
      try {
        await checkTab();
        if (turn!==t) return abandon();
        const streamId=await chrome.tabCapture.getMediaStreamId({targetTabId:id});
        if (turn!==t) return abandon();
        const stream=await navigator.mediaDevices.getUserMedia({video:false,audio:{mandatory:{
          chromeMediaSource:"tab",chromeMediaSourceId:streamId}}});
        s.stream=stream;
        if (turn!==t) return abandon();
        stream.getAudioTracks()[0].onended=()=>{if(session===s) disconnect("Meeting audio ended.");};
        await checkTab();
        if (turn!==t) return abandon();
        s.player=new Audio();
        s.player.srcObject=stream;
        await s.player.play();
        if (turn!==t) return abandon();
        s.ctx=new AudioContext({sinkId:{type:"none"}});
        s.meter=s.ctx.createAnalyser();
        s.meter.fftSize=4096;
        s.source=s.ctx.createMediaStreamSource(stream);
        s.source.connect(s.meter);
        await s.ctx.resume();
        if (turn!==t) return abandon();
      } catch(e) {abandon();throw e;}
      session=s;
    }
    clearTimeout(t.deadline);
    if (!probe) t.track=session.stream.getAudioTracks()[0].clone();
    if (probe) t.deadline=setTimeout(()=>{if(turn===t) finishProbe(t);},10000);
    const buffer=new Float32Array(4096);
    t.timer=setInterval(()=>{
      if (turn!==t) return;
      session.meter.getFloatTimeDomainData(buffer);
      let sum=0;
      for (const x of buffer) sum+=x*x;
      const value=Math.sqrt(sum/buffer.length);
      $("level").value=Math.min(1,value*12);
      if (value>.001 && !t.signal) {
        t.signal=true;
        if (!probe && !t.words) show("Listening","Begun audio detected. Waiting for recognized speech.");
      }
      if (!probe) link.send({type:"level",token:t.token,value});
    },100);
    if (probe) return show("Checking","Play the Begun intro now. Checking sound only.");
    show("Listening","Waiting for sound from this Begun tab.");
    recognize(t);
  } catch(e) {
    if (turn===t) disconnect("Could not capture this tab. "+e.message);
  }
}
function finishProbe(t) {
  stop();
  if (!link) target=null;
  show(t.signal?"Passed":"Silent",t.signal?
    "Begun audio detected. "+(link?"Click Start listening in ChatGPT.":"Connect to ChatGPT to start listening.") :
    "No sound detected. Play audio in this Begun tab and try again.");
}
$("probe").onclick=async()=>{
  if (turn?.probe) {
    stop();
    if (!link) target=null;
    return show(link?"Connected":"Ready","Audio check canceled.");
  }
  if (turn || session) return;
  if (!target) target=await checkTab().catch(()=>null);
  if (!target) return show("Offline","Click Frog on the Begun tab again.");
  if (!turn && !session) await listen({},true);
};
function receive(event,msg) {
  if (event==="linked") {
    show("Connected","Not listening yet. Click Start listening in the ChatGPT Frog panel.");
    link.send({type:"hello",host:local?"Local sharing":new URL(target.url).hostname,title:(target.title || "Begun").slice(0,100)});
  } else if (event==="data") {
    if (msg.type==="listen") {
      if (turn?.probe) stop();
      listen(msg);
    }
    if (msg.type==="pause" && (turn?.token===msg.token || (!turn && msg.failed))) {
      pause();
      show("Paused",msg.failed?"Audio paused. Check the ChatGPT panel before resuming.":"Waiting for the ChatGPT reply to finish.");
    }
    if (msg.type==="stop") {
      if(local)return disconnect("Sharing stopped. Connect again for a new call.");
      stop();
      show("Connected","Capture stopped. Start again in ChatGPT.");
    }
  }
}
if(local){
  document.body.classList.add("local-tab");
  $("probe").parentElement.hidden=true;
  $("chat").textContent="Meeting tab audio";
  show("Ready","Click Connect Begun in ChatGPT first, then select the Begun tab with tab audio on. Stop sharing before navigating away.");
}
$("connect").onclick=async()=>{
  if (link) return disconnect("Disconnected.");
  $("connect").disabled=true;
  try {
    if (!Recognition) throw Error("Speech recognition requires Google Chrome.");
    target=await (local?selectMeeting():checkTab());
    $("chat").textContent=target.title || "Begun";
    link=connectProfiles("meeting",receive,disconnect);
    show("Connecting","Finding the matching ChatGPT panel…");
  } catch(e) {disconnect(e.message);}
  finally {$("connect").disabled=false;}
};
if(!local) chrome.tabs.onRemoved.addListener(tab=>{if(tab===id) disconnect("Meeting closed.");});
if(!local) chrome.tabs.onUpdated.addListener((tab,change)=>{
  if(tab===id && target && (change.status==="loading" || (change.url && change.url!==target.url)))
    disconnect("Meeting changed. Click Frog again on Begun.");
});
window.addEventListener("pagehide",()=>disconnect("Closed."));
