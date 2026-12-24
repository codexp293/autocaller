import {connectProfiles,disconnectPort} from "./bridge.js";
import {NativeAudio,ComputerAudio} from "./native-audio.js";
import {cableOutputs, preferredCable, cableProblem, routeError, transcript, playbackState, ownMic} from "./logic.js";
import {setupHistory} from "./history.js";
import {keepTurn,addNotice,clearTurns} from "./turns.js";
const $ = id => document.getElementById(id);
const captions=setupHistory($);
const params = new URLSearchParams(location.search);
const tabId = Number(params.get("tab"));
let path = params.get("path");
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
let call, port, ready = false, outputs = [], testContext, devicesAllowed = false;
let shared, checking=false, probeStream, replyReady=false;
let bridge;
let saved = JSON.parse(localStorage.getItem("routing:"+path) || localStorage.getItem("routing") || "{}");
let paired=null;
// The conversation stays on screen after a call. A call that failed continues it.
let review=false, resumed=false;
const audioControls = ["devices","input","output","language","monitor","delay","test","connect"];
// Every new panel starts by listening to the whole computer. Other sources require an explicit choice.
saved.input="computer";
function status(phase, note, error=false) {
  $("phase").textContent = phase;
  $("status").textContent = note;
  document.body.classList.toggle("error",error);
}
function controls(active) {
  $("loop").hidden=active;
  $("loop").disabled=checking || !ready || !Recognition || !!shared;
  $("preview").hidden=active;
  $("preview").disabled=checking || !replyReady;
  document.body.classList.toggle("running",active);
  for (const id of audioControls) $(id).disabled = active || checking;
  $("check-input").hidden = $("input").value !== "share" || !!shared;
  const direct=$("input").value==="direct";
  $("source-note").hidden=!!shared || direct;
  $("source-note").textContent=$("input").value==="computer"?
    "Hears everything playing on this computer, including virtual machines. Close music and videos first.":
    $("input").value==="meeting"?
    "Choose only this meeting under Chrome Tab. Turn on tab audio. Use a separate Chrome profile for the meeting.":
    $("input").value==="share"?"Choose Entire Screen and turn on system audio. All computer audio does the same without sharing.":
    "Listens to this device only.";
  setTitle();
  $("devices").classList?.toggle("attention",!devicesAllowed);
  $("pairing").hidden=!direct;
  $("pick-tab").disabled=active || checking || !ready || !devicesAllowed || !$("output").value || !!bridge || !!paired;
  if (bridge || paired) $("pair-option").open=false;
  $("pairing").classList?.toggle("connected",!!paired);
  $("connect").textContent=paired?"Disconnect":bridge?"Cancel":"Connect Begun";
  $("meeting-name").textContent=paired?"Connected · "+paired.host+" · "+paired.title:bridge?"On the local page in the Begun profile, click Share meeting tab.":"The local helper starts with Frog. Click Connect Begun here first.";
  $("check-input").disabled = checking;
  $("input").disabled = active || checking || !!shared;
  if (bridge) $("input").disabled=$("output").disabled=true;
  $("connect").disabled=active || checking || (!bridge && !paired && (!ready || !devicesAllowed || !$("output").value));
  $("release").hidden = !shared;
  $("toggle").textContent = call?.preview ? "Stop muted test" : shared ? (active ? "Pause listening" : shared.started ? "Resume listening" : "Start listening") : (active ? "Stop call" : paired?.paused?"Resume listening":"Start listening");
  $("toggle").disabled = checking || (!active && (!ready || !devicesAllowed || !$("output").value || (direct && !paired)));
  $("setup").hidden = active || review;
  $("turns").hidden = !active && !review;
  $("show-setup").hidden = active || !$("past").childElementCount;
  $("show-setup").textContent = review ? "Settings" : "Conversation";
  $("send-now").hidden = !active || !!call?.preview;
  $("send-now").disabled = !unsent(call);
  document.body.classList.toggle("me",$("speaker").value==="me" && !call?.preview);
  $("reply-label").textContent = $("speaker").value==="me" ? "Say this" : "Answer";
}
$("show-setup").onclick=()=>{ review=!review; controls(false); };
let titleCode="", topSet=false;
function setTitle() { document.title=(titleCode && "["+titleCode+"] ")+"Speaking Frog - "+$("chat").textContent; }
// The Windows helper finds this window by a one-time code in its title.
async function keepOnTop() {
  if (!NativeAudio.pin || titleCode) return;
  const on=$("top").checked;
  titleCode=crypto.randomUUID().slice(0,8);
  setTitle();
  let note="";
  try {
    if (!await NativeAudio.pin(titleCode,on)) note="Windows could not change this window. Switch Always on top off and on again.";
  } catch(e) {
    note=/unexpected audio command/i.test(e.message)?"To keep Frog on top, run Install Speaking Frog.bat from this package once.":e.message;
  }
  titleCode="";
  setTitle();
  $("top-note").textContent=note;
  $("top-note").hidden=!note;
  if (on!==$("top").checked) keepOnTop();
}
// Everything heard since the last question, including words Chrome has not finalized yet.
function unsent(c) {
  return c?.mode==="listen" ? [c.sendText,c.pendingText].filter(Boolean).join(" ") : "";
}
function save() {
  saved = {input:$("input").value,output:$("output").value || saved.output,
    outputLabel:outputs.find(d=>d.deviceId===$("output").value)?.label || saved.outputLabel,language:$("language").value,monitor:$("monitor").checked,speaker:$("speaker").value,top:$("top").checked,delay:Number($("delay").value),delayVersion:1};
  localStorage.setItem("routing:"+path,JSON.stringify(saved));
  // check.js tests the most recently chosen output.
  localStorage.setItem("routing",JSON.stringify(saved));
}
function errorText(e, stage) {
  if (stage && ["NotAllowedError","InvalidStateError","AbortError","NotReadableError","SecurityError"].includes(e.name)) {
    const reason = {
      share:"Chrome did not start sharing. Select the meeting under Chrome Tab and enable tab audio.",
      input:"Chrome could not open the listening device. Allow microphone access and refresh devices.",
      direct:"Click the frog on the meeting tab again to grant tab audio access.",
      output:"Windows could not open the selected output. Refresh devices and test output.",
      microphone:"Chrome could not open your microphone. Allow microphone access, or let Frog speak.",
      chat:"Chrome could not capture ChatGPT playback. Close the caller and reopen it from the ChatGPT tab using the frog icon.",
      monitor:"Headphone playback was blocked. Turn off monitoring and try again.",
      recognition:"Chrome speech recognition could not start. Check microphone access and language."
    }[stage];
    if (reason) return reason + " (" + e.name + ")";
  }
  if (e.name==="NotAllowedError") return "Chrome blocked access. Check audio permissions for this extension.";
  return e.message || String(e);
}
function release(stream) { stream?.getTracks().forEach(track=>track.stop()); }
async function systemAudio(tabOnly=false) {
  const stream=await navigator.mediaDevices.getDisplayMedia({
    video:{displaySurface:tabOnly?"browser":"monitor"},audio:{echoCancellation:false,noiseSuppression:false,autoGainControl:false},
    monitorTypeSurfaces:tabOnly?"exclude":"include",systemAudio:tabOnly?"exclude":"include",selfBrowserSurface:"exclude",surfaceSwitching:"exclude"
  });
  const [screen]=stream.getVideoTracks();
  for (const video of stream.getVideoTracks()) video.enabled=false;
  if (tabOnly && (screen?.getSettings?.().displaySurface!=="browser" || !stream.getAudioTracks().length)) {
    release(stream);
    throw Error("Choose the meeting under Chrome Tab and enable tab audio. Screen and window sharing cannot isolate calls.");
  }
  if (!stream.getAudioTracks().length) {
    const surface=screen?.getSettings?.().displaySurface;
    release(stream);
    throw Error(surface==="window" ? "Window sharing gave no audio. Choose Entire Screen instead and enable system audio." :
      surface==="browser" ? "No tab audio. Switch on Also share tab audio and click <b>Share with Audio</b>." :
      "Screen only — audio was off. Retry, select the screen, turn on Share with system audio at the bottom, then click Share with Audio.");
  }
  return stream;
}
$("check-input").onclick=async()=>{
  if (checking || call || shared || testContext) return;
  checking=true;
  controls(false);
  status("Checking","Choose Entire Screen and enable system audio. This check stops sharing automatically.");
  let ctx;
  try {
    ctx=new AudioContext();
    probeStream=await systemAudio();
    await ctx.resume();
    const analyser=ctx.createAnalyser();
    analyser.fftSize=2048;
    analyser.smoothingTimeConstant=0;
    const source=ctx.createMediaStreamSource(probeStream);
    source.connect(analyser);
    const buffer=new Float32Array(analyser.frequencyBinCount);
    const bin=Math.round(640*analyser.fftSize/ctx.sampleRate);
    const tone=ctx.createOscillator(), gain=ctx.createGain();
    tone.frequency.value=bin*ctx.sampleRate/analyser.fftSize;
    const t=ctx.currentTime;
    gain.gain.setValueAtTime(0,t);
    gain.gain.linearRampToValueAtTime(0.035,t+0.55);
    gain.gain.setValueAtTime(0.035,t+1.05);
    gain.gain.linearRampToValueAtTime(0,t+1.1);
    tone.connect(gain).connect(ctx.destination);
    tone.start(t+0.5);tone.stop(t+1.1);
    let hits=0;
    for(let i=0;i<42;i++){
      await new Promise(resolve=>setTimeout(resolve,50));
      if (probeStream.getAudioTracks()[0].readyState==="ended") throw Error("Sharing stopped before the check finished.");
      analyser.getFloatFrequencyData(buffer);
      $("level").value=Math.min(1,Math.pow(10,buffer[bin]/20)*60);
      if(i>=9 && buffer[bin]>-85 && buffer[bin]>Math.max(buffer[bin-3],buffer[bin+3])+10) hits++;
    }
    if(hits<2) throw Error("Audio track present but the tone was not detected. Check Windows default playback, volume and mute.");
    status("Passed","System audio detected. Test sharing ended. For your call, turn on Share with system audio and click Share with Audio.");
  } catch(e) { status("Check audio",errorText(e,"share"),true); }
  finally {
    release(probeStream);probeStream=null;
    await ctx?.close().catch(()=>{});
    $("level").value=0;
    checking=false;
    controls(false);
  }
};
$("pick-tab").onclick=async()=>{
  if (checking || call || shared || bridge || paired || testContext || !ready) return;
  checking=true;
  controls(false);
  status("Select tab","Choose Begun under Chrome Tab and enable tab audio.");
  let stream;
  try {
    stream=await systemAudio(true);
    const track=stream.getAudioTracks()[0];
    if (!ready || stream.getTracks().some(t=>t.readyState==="ended")) throw Error("Tab unavailable. Select it again.");
    if (/chatgpt/i.test(track.label)) throw Error("Select the meeting tab instead of ChatGPT.");
    track.enabled=false;
    for (const t of stream.getTracks()) t.addEventListener("ended",()=>{
      if (shared===stream) end("Tab sharing ended. Select the meeting tab again.");
    },{once:true});
    shared=stream;
    $("input").value=saved.input="meeting";
    status("Tab selected","Check the meeting microphone, then click Start listening.");
  } catch(e) {
    release(stream);
    status("Select tab",errorText(e,"share"),true);
  } finally {checking=false; controls(false);}
};
async function devices(ask) {
  if (call) return;
  if (ask) {
    const probe = await navigator.mediaDevices.getUserMedia({audio:true});
    release(probe);
  }
  const list = await navigator.mediaDevices.enumerateDevices();
  if (call) return;
  const inputs = list.filter(d=>d.kind==="audioinput" && d.label);
  outputs = list.filter(d=>d.kind==="audiooutput" && d.label && d.deviceId);
  const choices = cableOutputs(outputs);
  devicesAllowed = outputs.some(d=>!["default","communications"].includes(d.deviceId));
  $("input").replaceChildren(new Option("All computer audio","computer"),new Option("Connected meeting tab","direct"),new Option("Chrome sharing dialog · tab","meeting"),new Option("Chrome sharing dialog · screen","share"),...inputs.map(d=>new Option(d.label,d.deviceId)));
  $("output").replaceChildren(new Option(devicesAllowed ? "Choose an output" : "Allow audio to find outputs",""), ...choices.map(d=>new Option(d.label,d.deviceId)));
  $("input").value = ["direct","share","meeting"].includes(saved.input) || inputs.some(d=>d.deviceId===saved.input) ? saved.input : "computer";
  $("output").value = preferredCable(choices,saved)?.deviceId || "";
  if ($("output").value && !saved.outputLabel && ready) save();
  $("devices").textContent = devicesAllowed ? "Refresh devices" : "Allow audio";
  controls(false);
  if (!ready) return;
  if (choices.length || !devicesAllowed) return guide();
  status("Audio",cableProblem(list),true);
  if (!devicesAllowed) return;
  const snapshot=outputs;
  try {
    const state=await NativeAudio.inspect();
    if (!call && ready && outputs===snapshot) status("Audio",cableProblem(list,state),true);
  } catch(e) {
    if (!call && ready && outputs===snapshot) status("Audio",cableProblem(list)+" "+e.message,true);
  }
}
function guide() {
  if (!ready || call) return;
  if (paired?.paused) return status("Paused",paired.paused,true);
  if (bridge && !paired) return status("Waiting","In the Begun profile open the local address below and click Share meeting tab.");
  if (!devicesAllowed) return status("Audio","Click Allow audio so Frog can find your call devices.");
  if (!$("output").value) return status("Audio","Frog needs VB-CABLE. Enable it in Windows and refresh devices.",true);
  const direct=$("input").value==="direct";
  status(paired && direct?"Connected":"Ready",shared?"Sharing paused. Resume or end sharing.":
    $("input").value==="computer"?"Click Start listening. Frog hears everything playing on this computer.":
    !direct?"Another listening source is selected. Check it before starting.":
    !paired?"Click Connect Begun.":
    "Check the meeting microphone below, then click Start listening.");
  warnIfBusy();
}
function unlink(reason) {
  bridge?.close();
  bridge=paired=null;
  if (call?.remote) end(reason || "Begun disconnected.",true);
  else if (!call) {
    controls(false);
    if (reason) status("Disconnected",reason,true);
    else guide();
  }
}
function remoteEvent(event,msg) {
  if (event!=="data") return;
  if (msg.type==="hello" && !paired) {
    paired={remote:true,host:msg.host,title:msg.title};
    controls(!!call);
    guide();
    return;
  }
  const c=call;
  if (!c?.remote || c.mode!=="listen" || c.token!==msg.token) return;
  if (msg.type==="level") {
    c.level=msg.value;
    c.updated=Date.now();
  } else if (msg.type==="caption") {
    c.sendText=msg.final;
    c.pendingText=msg.pending;
    c.lastSpeech=Date.now();
    hear(c,[msg.final,msg.pending].filter(Boolean).join(" "));
  }
}
$("connect").onclick=()=>{
  if (bridge || paired) return unlink();
  try {
    save();
    bridge=connectProfiles("chat",remoteEvent,unlink);
    controls(false);
    guide();
  } catch(e) {unlink(e.message);}
};
async function warnIfBusy() {
  const id=$("output").value;
  if (!id || !NativeAudio.availability) return;
  try {
    const busy=await NativeAudio.availability();
    if (call || checking || testContext || id!==$("output").value) return;
    if (busy.includes("VB-CABLE")) status("In use","VB-CABLE is in use by another Frog session. Stop that session first.",true);
    else if ($("phase").textContent==="In use") status("Ready","Check the meeting microphone before starting.");
  } catch { /* Opening the route performs the authoritative check. */ }
}
function route() {
  const error = routeError($("input").selectedOptions[0].text,$("output").value,$("monitor").checked,outputs);
  if (error) throw Error(error);
}
function monitorDevice(sink) {
  const physical=outputs.filter(d=>d.deviceId!==sink.deviceId &&
    !["default","communications"].includes(d.deviceId) &&
    !(sink.groupId && d.groupId===sink.groupId) &&
    !/cable|voicemeeter|virtual/i.test(d.label));
  const primary=outputs.find(d=>d.deviceId==="default");
  return physical.find(d=>primary?.groupId && d.groupId===primary.groupId)
    || physical.find(d=>/headphone|headset|earbud/i.test(d.label));
}
function dropMonitor(c) {
  c.monitor=null;
  if (call===c && c.mode==="speak") status("Speaking", "Playing in the meeting"+". Headphones disconnected.");
}
function setPlayback(c,enabled) {
  const gain=enabled && !c.preview ? 1 : 0;
  c.gate.gain.value=gain;
  if (gain) c.audio.start();
}
$("devices").onclick = ()=>devices(true).catch(e=>status("Audio",errorText(e,"input"),true));
async function openOutput(owner,sink,device) {
  owner.audio=new NativeAudio(e=>owner===call?fail(owner,e):status("Audio",e.message,true),()=>dropMonitor(owner));
  return owner.audio.open(sink,device);
}
$("language").value = saved.language || "en-US";
// On until the user turns it off. Settings without a delay come from versions that forced it off.
$("monitor").checked = saved.delay == null || !!saved.monitor;
$("delay").value = String(saved.delayVersion===1 && [3,4,5].includes(saved.delay) ? saved.delay : 3);
$("speaker").value = saved.speaker==="me" ? "me" : "frog";
$("top").checked = saved.top !== false;
$("top").onchange=()=>{ save(); keepOnTop(); };
for (const id of ["input","output","language","monitor","delay"]) $(id).onchange=()=>{
  save();controls(false);
  if (id==="input" || id==="output") guide();
};
$("test").onclick = async () => {
  if (checking || call || testContext) return;
  try {
    route();
    checking=true; controls(false);
    testContext={};
    await openOutput(testContext,outputs.find(d=>d.deviceId===$("output").value),null);
    const audio=testContext.audio;
    status("Testing","Sending a half-second tone through Windows to "+$("output").selectedOptions[0].text+".");
    for(let offset=0; offset<24000; offset+=2000) {
      audio.write(Int16Array.from({length:2000},(_,i)=>1966*Math.sin(2*Math.PI*520*(offset+i)/48000)));
    }
    await audio.request({type:"drain"},"drained");
    if (!call) status("Ready","Output test finished. Check your calling app’s microphone meter.");
  } catch(e) { status("Audio",errorText(e,"output"),true); }
  finally { testContext?.audio?.close(); testContext=null; checking=false; controls(!!call); }
};
function end(reason="Call stopped.",failed=false,keepShare=false) {
  const c=call;
  call=null;
  if (c?.preview) clearTurns($);
  else if (c) {
    if (c.mode==="wait") $("reply").textContent="";
    keepTurn($);
    // A call that never started needs its settings, not the conversation.
    review=c.mode!=="setup" && !!$("past").childElementCount;
    resumed=failed || keepShare;
  }
  // Closing the local page produces another disconnect event. Keep the
  // pairing idle on recoverable errors so that event cannot hide the cause.
  if (c?.remote && c.remote===bridge && paired?.remote) {
    if (failed && ready && port) {
      const stage=({wait:"ChatGPT reply",speak:"Read aloud",drain:"Windows playback",listen:"Listening"})[c.mode] || "Setup";
      reason=stage+" — "+reason;
      paired.paused=reason;
      c.remote.send({type:"pause",token:c.token,failed:true});
    } else {
      c.remote.send({type:"stop"});
      if (paired.host==="Local sharing") {
        bridge?.close();
        bridge=paired=null;
      }
    }
  }
  if (shared && !keepShare) {
    if ($("input").value==="meeting") $("input").value=saved.input="direct";
    const previous=shared;
    shared=null;
    release(previous);
  }
  if (!c?.preview || !shared) captions.stop(!!shared);
  if (c) {
    c.finishCheck?.(false);
    clearInterval(c.tick); clearTimeout(c.retry);
    c.rec?.abort();
    if (c.gate) setPlayback(c,false);
    if (c.mic) closeMic(c);
    c.audio?.close();
    c.capture?.close();
    if(c.meetingPlayer){ c.meetingPlayer.pause(); c.meetingPlayer.srcObject=null; }
    release(c.meetingSource);
    try { port?.postMessage({type:"stop"}); } catch {}
    if (shared && c.listen===shared) c.track.enabled=false;
    else release(c.listen);
    release(c.speech);
    c.ctx.close().catch(()=>{});
  }
  $("level").value=0;
  // Without its meeting tab the next call needs the settings first.
  if ($("input").value==="direct" && !paired) {
    review=false;
    if (!failed) reason+=" Connect the meeting tab again for a new call.";
  }
  controls(false);
  status(shared || failed?"Paused":"Ready",reason,failed);
}
function fail(c,e) { if (call===c) end(errorText(e,c.stage),true,!!shared); }
function post(message) {
  if (!port) throw Error("ChatGPT disconnected. Close the caller and open it again from ChatGPT.");
  port.postMessage(message);
}
// Sends the user's real microphone to the meeting through the same cable Frog speaks into.
async function openMic(c) {
  if (c.mic) return;
  const device=ownMic(await navigator.mediaDevices.enumerateDevices());
  if (!device) throw Error("No real microphone found. Connect one, or let Frog speak.");
  const stream=await navigator.mediaDevices.getUserMedia({audio:{deviceId:{exact:device.deviceId},echoCancellation:true}});
  if (call!==c || c.mic || $("speaker").value!=="me") return release(stream);
  c.mic=stream;
  stream.getAudioTracks()[0].addEventListener("ended",()=>{
    if (c.mic===stream) fail(c,Error("Your microphone was disconnected."));
  });
  c.micNode=c.ctx.createMediaStreamSource(stream);
  c.micNode.connect(c.out);
  c.audio.solo=true;
  c.audio.start();
}
function closeMic(c) {
  const stream=c.mic;
  if (!stream) return;
  c.mic=null;
  c.micNode.disconnect();
  release(stream);
  c.audio.solo=false;
  c.audio.pause();
}
$("speaker").onchange=async()=>{
  save(); controls(!!call);
  const c=call;
  // While an answer drains, the microphone opens as soon as it has finished.
  if (!c || c.preview || c.mode==="setup" || c.mode==="drain") return;
  try {
    if ($("speaker").value!=="me") return closeMic(c);
    if (c.mode==="speak") {
      // Taking over in the middle of an answer stops Read aloud.
      c.skipped=0;
      setPlayback(c,false);
      c.audio.pause();
      post({type:"done",turn:c.turn});
      hearAgain(c);
    }
    await openMic(c);
  } catch(e) { c.stage="microphone"; fail(c,e); }
};
function hearAgain(c) {
  if (c.track) c.track.enabled=true;
  listen(c);
}
function listen(c) {
  if (call!==c) return;
  c.stage="recognition";
  c.mode="listen";
  c.question="";
  c.pendingText="";
  c.sendText="";
  c.lastSpeech=c.lastWords=0;
  c.quietSeconds=null;
  status("Listening","Waiting for someone to speak.");
  if (c.remote) {
    c.updated=Date.now();
    c.level=0;
    c.token=crypto.randomUUID();
    c.remote.send({type:"listen",token:c.token,lang:$("language").value});
  } else recognize(c);
}
// New words after an answer start the next question. Until then the last answer stays in place.
function hear(c,text) {
  if (c.answered) {
    if (!text.trim()) return;
    keepTurn($);
    c.answered=false;
  }
  $("heard").textContent=text;
  captions.heard(text);
  c.lastWords=Date.now();
}
// One reply that failed does not end the call. The question and the reason stay in the conversation.
function skipTurn(c,reason,reply="") {
  c.skipped=(c.skipped || 0)+1;
  if (c.preview || c.remote || c.skipped>1) return false;
  try {
    if (c.mode==="speak") {
      setPlayback(c,false);
      c.audio.pause();
    } else $("reply").textContent=reply;
    post({type:"done",turn:c.turn});
    keepTurn($);
    addNotice($,reason+" Frog is listening again.");
    c.answered=false;
    hearAgain(c);
  } catch(e) { fail(c,e); }
  return true;
}
function recognize(c) {
  if (call!==c || c.mode!=="listen") return;
  const rec = c.rec = new Recognition();
  rec.lang=$("language").value;
  rec.continuous=true;
  rec.interimResults=true;
  const same=()=>call===c && c.rec===rec && c.mode==="listen";
  let final="",pending="";
  rec.onresult = event=>{
    if (!same()) return;
    c.failures=0;
    ({final,pending}=transcript(event.results));
    hear(c,[c.question,final,pending].filter(Boolean).join(" "));
    c.lastSpeech=Date.now();
    c.pendingText=pending;
    c.sendText=[c.question,final].filter(Boolean).join(" ");
    $("send-now").disabled=!unsent(c);
  };
  rec.onerror = e=>{
    if (!same() || e.error==="no-speech") return;
    if (e.error==="network" && ++c.failures<=2) return;
    fail(c,Error("Chrome speech recognition: "+e.error+". Check microphone permissions, language and network."));
  };
  rec.onend=()=>{
    if (!same()) return;
    // Words that Chrome never finalized were still spoken.
    c.question=[c.question,final,pending].filter(Boolean).join(" ");
    c.sendText=c.question;
    c.pendingText="";
    c.rec=null;
    c.retry=setTimeout(()=>recognize(c),c.failures ? 1200:250);
  };
  try { rec.start(c.track); } catch(e) { fail(c,e); }
}
function submit(c,text) {
  if (!text || call!==c || c.mode!=="listen") return;
  c.mode="wait"; c.turn++; c.sent=Date.now();
  $("send-now").disabled=true;
  captions.heard(text,true);
  clearTimeout(c.retry);
  c.rec?.abort();
  if (c.remote) c.remote.send({type:"pause",token:c.token});
  else c.track.enabled=false;
  $("heard").textContent=text;
  $("reply").textContent="Waiting for ChatGPT…";
  status("Thinking","Question sent to the selected conversation.");
  c.silent=$("speaker").value==="me";
  try {post({type:"question",turn:c.turn,question:text,silent:c.silent});} catch(e){fail(c,e);}
}
$("send-now").onclick=()=>{ if (call) submit(call,unsent(call)); };
function meter(analyser,buffer) {
  analyser.getFloatTimeDomainData(buffer);
  let sum=0;
  for (const sample of buffer) sum+=sample*sample;
  return Math.sqrt(sum/buffer.length);
}
function tick(c) {
  if (call!==c) return;
  const now=Date.now(), secs=Math.floor((now-c.start)/1000);
  $("time").textContent=[Math.floor(secs/60),secs%60].map(n=>String(n).padStart(2,"0")).join(":");
  if (now-c.ping>3000) { c.ping=now; post({type:"ping"}); }
  if (now-c.pong>13000) throw Error("ChatGPT tab stopped responding. Check the tab.");
  if (c.mode==="wait" && now-c.sent>115000) throw Error("No completed ChatGPT answer received.");
  if (c.remote && c.mode==="listen" && now-c.updated>15000) throw Error("Begun stopped responding. Reconnect the meeting.");
  const rms = c.mode==="speak" ? meter(c.out,c.buffer) : c.mode==="listen" ? (c.remote?c.level:meter(c.input,c.buffer)) : 0;
  $("level").value=Math.min(1,rms*9);
  $("send-now").disabled=!unsent(c);
  if (c.mode==="listen") {
    if (c.remote && now-c.updated>1500) return;
    // A new phrase can be audible before Chrome reports any new words.
    const threshold=Math.max(.006,(c.floor || 0)*3);
    // Constant noise without any words must not hold the question back.
    if (rms>threshold && now-c.lastWords<6000) c.lastSpeech=now;
    else c.floor=(c.floor || 0)*.95+rms*.05;
    const remaining=c.sendText && !c.pendingText ? saved.delay*1000-(now-c.lastSpeech) : null;
    if (remaining!==null && remaining<=0) { submit(c,c.sendText); return; }
    const seconds=remaining===null?(c.pendingText?"words":null):Math.ceil(remaining/1000);
    if (seconds!==c.quietSeconds) {
      c.quietSeconds=seconds;
      status("Listening",seconds===null?"Waiting for someone to speak.":seconds==="words"?"Hearing a question…":"Sending in "+seconds+"s if silence continues.");
    }
  }
  if (c.mode!=="speak") return;
  const result=playbackState(c.playback,now,rms);
  if (c.remote && !c.playback.lastSound && !c.playback.warned && now-c.playback.start>6000) {
    c.playback.warned=true;
    status("Waiting for audio","No sound from Read aloud yet. Bring this call’s ChatGPT tab to the front.");
  } else if (c.playback.warned && c.playback.lastSound) {
    c.playback.warned=false;
    status("Speaking","Playing in the meeting.");
  }
  if (result==="silent") {
    const reason="Read aloud produced no audio. Check playback on the ChatGPT tab.";
    if (skipTurn(c,reason)) return;
    throw Error(reason);
  }
  if (result==="timeout") throw Error("Playback exceeded five minutes. Check ChatGPT.");
  if (result==="ended") {
    setPlayback(c,false);
    if (c.loop && !c.recognized && !c.recError && now-c.playback.lastSound<6500) return;
    post({type:"done",turn:c.turn});
    if (c.loop) {
      const passed=!!c.recognized;
      end(passed?"Passed. ChatGPT answered, Read aloud played and Chrome recognized the test phrase. Output stayed muted.":
        "ChatGPT audio detected. Recognition failed: "+(c.recError || "test phrase not recognized")+".",!passed);
      return;
    }
    if (c.preview) {
      end("Passed. Read aloud audio detected from the latest reply. Nothing was sent to the cable.",false,!!shared);
      return;
    }
    c.mode="drain";
    c.audio.finishTurn(()=>{
      if (call!==c) return;
      captions.played();
      c.skipped=0;
      hearAgain(c);
      if ($("speaker").value==="me") openMic(c).catch(e=>{ c.stage="microphone"; fail(c,e); });
    });
  }
}
function onMessage(msg) {
  const c=call;
  if (msg.type==="saved-path") {
    path=msg.path;
    params.set("path",path);
    history.replaceState(null,"","?"+params);
    return;
  }
  if (msg.type==="error") {
    if (c && !c.preview && c.mode==="wait" && msg.turn===c.turn && msg.reply) captions.answer(msg.reply);
    if (c && !msg.fatal && msg.turn===c.turn && ["wait","speak"].includes(c.mode) && skipTurn(c,msg.reason,msg.reply)) return;
    if (c) end(msg.reason,true,!!shared);
    else {
      status("Check tab",msg.reason,true); ready=false; controls(false);
      if (msg.recheck) setTimeout(()=>{ if (port && !call && !ready) post({type:"check",path}); },1200);
    }
    return;
  }
  if (msg.type==="ready") {
    ready=true;
    replyReady=msg.replyReady;
    $("preview").title=msg.lastQuestion || "";
    $("preview").textContent=replyReady?"Test last reply · muted":msg.detail || "No playable reply yet";
    $("chat").textContent=msg.jobTitle || msg.title || "ChatGPT";
    $("chat").title=$("chat").textContent;
    if (!topSet) { topSet=true; keepOnTop(); }
    if (c) { c.finishCheck?.(true); return; }
    devices(false).catch(e=>status("Audio",errorText(e),true));
    return;
  }
  if (!c) return;
  if (msg.type==="pong") { c.pong=Date.now(); return; }
  if (msg.type!=="answer" || c.mode!=="wait" || msg.turn!==c.turn) return;
  $("reply").textContent=msg.text;
  c.answered=!c.preview;
  const shown=!c.preview && (c.silent || $("speaker").value==="me");
  if (!c.preview) captions.answer(msg.text,shown);
  if (shown) {
    c.skipped=0;
    try { post({type:"done",turn:c.turn}); } catch(e) { fail(c,e); return; }
    hearAgain(c);
    return;
  }
  c.mode="speak";
  c.stage="playback";
  c.playback={start:Date.now(),lastSound:0};
  if (!c.preview && (c.ctx.sinkId?.type!=="none" || c.ctx.state!=="running")) {
    fail(c,Error("Speech output changed or stopped. Check the selected output before resuming."));
    return;
  }
  try { setPlayback(c,true); } catch(e) { fail(c,e); return; }
  replyReady=true;
  $("preview").textContent="Test last reply · muted";
  status(c.preview?"Testing":"Speaking",c.preview?"Checking Read aloud with output muted…":
     "Playing in the meeting"+(c.monitor?" and your headphones.":saved.monitor?". Headphones unavailable.":"."));
  if (c.loop) {
    const rec=c.rec=new Recognition();
    rec.lang="en-US";
    rec.continuous=true;
    rec.interimResults=true;
    rec.onresult=event=>{
      if (call!==c) return;
      const {final,pending}=transcript(event.results);
      $("heard").textContent=[final,pending].join(" ").trim();
      if (/green[ ,.-]+frog/i.test(final)) c.recognized=true;
    };
    rec.onerror=e=>{c.recError=e.error;};
    try {rec.start(c.speech.getAudioTracks()[0]);} catch(e) {c.recError=e.message;}
  }
  try {post({type:"speak",turn:c.turn});} catch(e){fail(c,e);}
}
async function tabAudio(id) {
  const streamId=await chrome.tabCapture.getMediaStreamId({targetTabId:id});
  return navigator.mediaDevices.getUserMedia({video:false,audio:{mandatory:{chromeMediaSource:"tab",chromeMediaSourceId:streamId}}});
}
async function meetingAudio(c) {
  const target=c.meeting=paired;
  if (!target) throw Error("Click Frog on your meeting tab first.");
  const playback=outputs.find(d=>d.deviceId==="default");
  if (/voicemeeter|cable|virtual/i.test(playback?.label || ""))
    throw Error("Set Windows default playback to headphones before connecting. A virtual output could send this meeting to another call.");
  let stream;
  try {
    const tab=await chrome.tabs.get(target.id);
    if (tab.url!==target.url || target.id===tabId || tab.pendingUrl) throw Error();
    stream=await tabAudio(target.id);
    if (call!==c) { release(stream); return; }
    const current=await chrome.tabs.get(target.id);
    if (current.url!==target.url || current.pendingUrl || paired!==target) throw Error();
  } catch {
    release(stream);
    if (paired===target) paired=null;
    throw Error("Meeting unavailable. Click the frog on the meeting tab again.");
  }
  if (call!==c) { release(stream); return; }
  // Capturing a tab silences its normal playback. Keep its original track
  // audible while recognition pauses independently on a clone.
  c.meetingSource=stream;
  c.meetingPlayer=new Audio();
  c.meetingPlayer.srcObject=stream;
  await c.meetingPlayer.play();
  if (call===c) return stream.clone();
}
function disconnectMeeting(id) {
  if (paired?.id!==id) return;
  paired=null;
  if (call?.meeting?.id===id) end("Meeting tab closed or changed. Connect it again.",true);
  else if (!call && $("input").value==="direct") { controls(false); guide(); }
}
chrome.tabs.onRemoved?.addListener(disconnectMeeting);
chrome.tabs.onUpdated?.addListener((id,change)=>{
  if (paired?.id===id && (change.status==="loading" || (change.url && change.url!==paired.url))) disconnectMeeting(id);
});
function checkChat(c) {
  return new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>reject(Error("ChatGPT did not confirm the conversation. Reopen the caller.")),8000);
    c.finishCheck=ok=>{clearTimeout(timeout);c.finishCheck=null;resolve(ok);};
    post({type:"check",path});
  });
}
const testPrompt="Audio check. Reply with exactly these words and nothing else: The green frog is sitting by the pond.";
$("preview").onclick=()=>preview(false);
$("loop").onclick=()=>{
  if (!call && !shared && ready && !checking && !testContext &&
    window.confirm("Send one message to this conversation?\n\n"+testPrompt+"\n\nChrome may process the spoken reply online for recognition. Output stays muted. No microphone or screen capture."))
    return preview(true);
};
async function preview(loop) {
  if (call || checking || (!loop && !replyReady) || testContext) return;
  const c=call={ctx:new AudioContext({sinkId:{type:"none"}}),mode:"setup",preview:true,loop,turn:crypto.randomUUID(),stage:"chat"};
  clearTurns($);
  resumed=review=false;
  controls(true);
  $("heard").textContent=loop?"Waiting for the test phrase…":"Testing the existing reply without sending a question.";
  status("Testing","Connecting to ChatGPT audio. Output muted.");
  try {
    if (!await checkChat(c) || call!==c) return;
    await c.ctx.resume();
    const stream=await tabAudio(tabId);
    if (call!==c) {release(stream);return;}
    c.speech=stream;
    c.out=c.ctx.createAnalyser(); c.out.fftSize=4096;
    c.buffer=new Float32Array(4096);
    c.gate=c.ctx.createGain(); c.gate.gain.value=0;
    c.voice=c.ctx.createMediaStreamSource(stream);
    c.voice.connect(c.out).connect(c.gate).connect(c.ctx.destination);
    c.start=c.ping=c.pong=c.sent=Date.now();
    c.mode="wait";
    c.tick=setInterval(()=>{try {tick(c);} catch(e){fail(c,e);}},80);
    if (loop) status("Testing","Waiting for ChatGPT to answer the test message…");
    post(loop?{type:"question",turn:c.turn,question:testPrompt}:{type:"preview",turn:c.turn});
  } catch(e) {fail(c,e);}
};
function computerAudio(c) {
  if (outputs.some(d=>d.deviceId==="default" && /voicemeeter|cable|virtual/i.test(d.label)))
    throw Error("Set Windows default playback to headphones before starting. Frog would hear its own replies.");
  c.capture=new ComputerAudio(e=>fail(c,e));
  return c.capture.open(c.ctx);
}
async function start() {
  if (call || checking || !ready) return;
  if ($("input").value==="direct" && !paired) return guide();
  route();
  if (!Recognition && !paired?.remote) throw Error("Chrome speech recognition is unavailable. Use the latest Google Chrome on Windows.");
  if (testContext) throw Error("Wait until the test tone finishes.");
  save();
  const c=call={ctx:new AudioContext({sampleRate:48000,sinkId:{type:"none"}}),mode:"setup",turn:0,failures:0};
  if (!resumed) clearTurns($);
  resumed=review=false;
  controls(true);
  $("time").textContent="00:00";
  status("Starting",saved.input==="meeting" && !shared?"Select the meeting under Chrome Tab and turn on tab audio.":"Connecting audio…");
  try {
    const share=saved.input==="share" || saved.input==="meeting";
    const direct=saved.input==="direct", computer=saved.input==="computer";
    c.stage=computer?"computer":direct?"direct":share?"share":"input";
    let input;
    if (direct && paired.remote) {
      delete paired.paused;
      if (outputs.some(d=>d.deviceId==="default" && /voicemeeter|cable|virtual/i.test(d.label)))
        throw Error("Set Windows default playback to headphones before starting.");
      c.remote=bridge;
    } else {
      input=await (computer ? computerAudio(c) : direct ? meetingAudio(c) : share ? shared || systemAudio(saved.input==="meeting") : navigator.mediaDevices.getUserMedia({audio:{deviceId:{exact:saved.input},echoCancellation:false}}));
      if (call!==c) {release(input);return;}
      c.listen=input;
      for (const video of input.getVideoTracks()) video.enabled=false;
      c.track=input.getAudioTracks()[0];
      if (!c.track) throw Error("No audio was shared. Choose the call tab with Share tab audio or Entire screen with Share system audio.");
      if (share && /chatgpt/i.test(c.track.label)) throw Error("Share the call audio, not the ChatGPT tab.");
      if (share && !shared) {
        shared=input;
        const lost=()=>{ if (shared===input) end("Chrome stopped sharing. Start listening to choose a screen again."); };
        for (const track of input.getTracks()) track.addEventListener("ended",lost,{once:true});
        controls(true);
      }
      if (share) shared.started=true;
      c.track.enabled=true;
    }
    if (!await checkChat(c) || call!==c) return;
    c.stage="output";
    c.sink=outputs.find(d=>d.deviceId===saved.output);
    if (!c.sink) throw Error("Speech output disconnected. Refresh devices.");
    await c.ctx.resume();
    if (call!==c) return;
    const device=saved.monitor && monitorDevice(c.sink);
    if (await openOutput(c,c.sink,device)) c.monitor={device};
    if (call!==c) return;
    c.stage="chat";
    const stream=await tabAudio(tabId);
    if (call!==c) {release(stream);return;}
    c.speech=stream;
    for (const track of [...(share || c.remote?[]:input.getTracks()),...stream.getTracks()]) {
      track.addEventListener("ended",()=>fail(c,Error("Audio sharing ended. Start again to reconnect.")));
      if (track.readyState==="ended") throw Error("Audio device disconnected.");
    }
    const ctx=c.ctx;
    c.input=ctx.createAnalyser(); c.out=ctx.createAnalyser();
    c.input.fftSize=c.out.fftSize=4096;
    c.buffer=new Float32Array(4096);
    if (input) {
      c.source=ctx.createMediaStreamSource(input);
      c.source.connect(c.input);
    }
    c.gate=ctx.createGain();
    c.gate.gain.value=0;
    c.voice=ctx.createMediaStreamSource(stream);
    c.voice.connect(c.gate).connect(c.out);
    await c.audio.attach(ctx,c.out);
    if (call!==c) return;
    if ($("speaker").value==="me") {
      c.stage="microphone";
      await openMic(c);
      if (call!==c) return;
    }
    c.start=c.ping=c.pong=Date.now();
    captions.begin($("chat").textContent);
    c.tick=setInterval(()=>{try {tick(c);} catch(e){fail(c,e);}},80);
    listen(c);
  } catch(e) {fail(c,e);}
}
$("toggle").onclick=()=>{
  if (call?.preview) end("Muted test stopped.",false,!!shared);
  else if (call && shared) end("Listening paused. Sharing stays connected with audio and video disabled.",false,true);
  else if (call) end();
  else start().catch(e=>status("Audio",errorText(e),true));
};
$("release").onclick=()=>end("Sharing ended.");
window.addEventListener("pagehide",()=>{
  release(probeStream);
  if (call || shared) end();
  testContext?.audio?.close();
  bridge?.close();
  disconnectPort(port);
},{once:true});
navigator.mediaDevices.addEventListener("devicechange",async()=>{
  if (!call) {
    if (ready && !checking && !testContext) await devices(false).catch(e=>status("Audio",errorText(e),true));
    return;
  }
  if (call.preview || !call.sink) return;
  const c=call;
  const list=await navigator.mediaDevices.enumerateDevices();
  if (call!==c) return;
  if ((c.meeting || c.remote || c.capture) && list.some(d=>d.kind==="audiooutput" && d.deviceId==="default" && /voicemeeter|cable|virtual/i.test(d.label))) {
    fail(c,Error("Windows playback switched to a virtual device. Set playback to headphones and reconnect."));
  } else if (!cableOutputs(list).some(d=>d.deviceId===saved.output && d.label===c.sink?.label)) {
    fail(c,Error("Selected playback disconnected. Refresh devices before resuming."));
    await devicesAfterLoss();
  } else if (c.monitor && !list.some(d=>d.kind==="audiooutput" && d.deviceId===c.monitor.device.deviceId)) c.audio.dropMonitor();
});
async function devicesAfterLoss() {
  await devices(false).catch(()=>{});
  if (!call) status("Paused","Selected playback disconnected. Refresh devices before resuming.",true);
}
chrome.runtime?.onMessage.addListener(async (message,sender)=>{
  if (sender.id!==chrome.runtime.id || !["reconnect","pair-audio"].includes(message.type)) return;
  const current=await chrome.tabs.getCurrent();
  if (current?.id!==message.controller || bridge || call || shared || checking || testContext) return;
  if (message.type==="pair-audio") {
    if (message.tab===tabId || !Number.isInteger(message.tab)) return;
    const target=await chrome.tabs.get(message.tab).catch(()=>null);
    if (!target?.url || bridge || call || shared || checking || testContext) return;
    const url=new URL(target.url);
    if (url.protocol!=="https:" || url.hostname!==message.host || /(^|\.)chatgpt\.com$/i.test(url.hostname)) return;
    paired={id:message.tab,host:url.hostname,title:target.title || "Meeting",url:target.url};
    $("input").value="direct";
    saved.input="direct";
    controls(false); guide();
    return;
  }
  if (message.tab===tabId && message.path===path) {
    if (!ready) location.reload();
    return;
  }
  if (Number.isInteger(message.tab) && message.path.startsWith("/"))
    location.replace("caller.html?tab="+message.tab+"&path="+encodeURIComponent(message.path));
});
async function init() {
  if (!tabId || !path) throw Error("Close this window, open an existing conversation at chatgpt.com and click the frog there.");
  try {
    await chrome.scripting.executeScript({target:{tabId},files:["chat.js"]});
  } catch(e) {
    if (/cannot access|host permission/i.test(e.message))
      throw Error("Allow Speaking Frog on chatgpt.com in Chrome’s extension settings. Then click the frog on this chat again.");
    throw e;
  }
  port=chrome.tabs.connect(tabId,{name:"frog-caller",frameId:0});
  port.onMessage.addListener(onMessage);
  port.onDisconnect.addListener(()=>{
    ready=false;
    port=null;
    bridge?.close();
    bridge=paired=null;
    end("ChatGPT disconnected. Close this window and click the extension on the chat again.",true);
  });
  post({type:"check",path});
}
init().catch(e=>{
  $("chat").textContent="ChatGPT unavailable";
  $("preview").textContent="Test last reply · muted";
  controls(false);
  status("Check tab",errorText(e),true);
});
