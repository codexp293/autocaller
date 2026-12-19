import {connectProfiles,disconnectPort} from "./bridge.js";
import {NativeAudio} from "./native-audio.js";
import {cableOutputs, preferredCable, cableProblem, routeError, transcript, playbackState} from "./logic.js";
import {setupHistory} from "./history.js";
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
const audioControls = ["devices","input","output","language","monitor","delay","test","connect"];
// Every new panel starts with direct tab capture. Older screen shares require an explicit choice.
saved.input="direct";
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
  $("source-note").textContent=$("input").value==="meeting"?
    "Choose only this meeting under Chrome Tab. Turn on tab audio. Use a separate Chrome profile for each call.":
    "System audio captures everything Windows plays. Prefer Connected meeting tab.";
  document.title="Speaking Frog - "+$("chat").textContent;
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
  $("setup").hidden = active;
  $("turns").hidden = !active;
}
function save() {
  saved = {input:$("input").value,output:$("output").value || saved.output,
    outputLabel:outputs.find(d=>d.deviceId===$("output").value)?.label || saved.outputLabel,language:$("language").value,monitor:$("monitor").checked,delay:Number($("delay").value),delayVersion:1};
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
  $("input").replaceChildren(new Option("Connected meeting tab","direct"),new Option("Chrome sharing dialog · tab","meeting"),new Option("System audio","share"),...inputs.map(d=>new Option(d.label,d.deviceId)));
  $("output").replaceChildren(new Option(devicesAllowed ? "Choose an output" : "Allow audio to find outputs",""), ...choices.map(d=>new Option(d.label,d.deviceId)));
  $("input").value = ["share","meeting"].includes(saved.input) || inputs.some(d=>d.deviceId===saved.input) ? saved.input : "direct";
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
    !direct?"Advanced listening source selected. Check it before starting.":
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
    $("heard").textContent=[msg.final,msg.pending].filter(Boolean).join(" ");
    captions.heard($("heard").textContent);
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
  if (call===c && c.mode==="speak") status("Speaking", "Windows → "+c.sink.label+" · Monitor disconnected");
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
// Earlier versions forced monitoring off for screen shares. Migrate that setting once.
$("monitor").checked = saved.delay == null && (!saved.input || saved.input==="share") ? true : !!saved.monitor;
$("delay").value = String(saved.delayVersion===1 && [3,4,5].includes(saved.delay) ? saved.delay : 3);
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
    c.audio?.close();
    if(c.meetingPlayer){ c.meetingPlayer.pause(); c.meetingPlayer.srcObject=null; }
    release(c.meetingSource);
    try { port?.postMessage({type:"stop"}); } catch {}
    if (shared && c.listen===shared) c.track.enabled=false;
    else release(c.listen);
    release(c.speech);
    c.ctx.close().catch(()=>{});
  }
  $("level").value=0;
  controls(false);
  status(shared || failed?"Paused":"Ready",reason,failed);
}
function fail(c,e) { if (call===c) end(errorText(e,c.stage),true,!!shared); }
function post(message) {
  if (!port) throw Error("ChatGPT disconnected. Close the caller and open it again from ChatGPT.");
  port.postMessage(message);
}
function listen(c) {
  if (call!==c) return;
  c.stage="recognition";
  c.mode="listen";
  c.question="";
  c.pendingText="";
  c.sendText="";
  c.lastSpeech=0;
  c.quietSeconds=null;
  status("Listening","Waiting for "+saved.delay+" seconds of silence before sending.");
  if (c.remote) {
    c.updated=Date.now();
    c.level=0;
    c.token=crypto.randomUUID();
    c.remote.send({type:"listen",token:c.token,lang:$("language").value});
  } else recognize(c);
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
    $("heard").textContent=[c.question,final,pending].filter(Boolean).join(" ");
    captions.heard($("heard").textContent);
    c.lastSpeech=Date.now();
    c.pendingText=pending;
    c.sendText=[c.question,final].filter(Boolean).join(" ");
  };
  rec.onerror = e=>{
    if (!same() || e.error==="no-speech") return;
    if (e.error==="network" && ++c.failures<=2) return;
    fail(c,Error("Chrome speech recognition: "+e.error+". Check microphone permissions, language and network."));
  };
  rec.onend=()=>{
    if (!same()) return;
    c.question=[c.question,final].filter(Boolean).join(" ");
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
  captions.heard(text,true);
  clearTimeout(c.retry);
  c.rec?.abort();
  if (c.remote) c.remote.send({type:"pause",token:c.token});
  else c.track.enabled=false;
  $("heard").textContent=text;
  $("reply").textContent="Waiting for ChatGPT…";
  status("Thinking","Question sent to the selected conversation.");
  try {post({type:"question",turn:c.turn,question:text});} catch(e){fail(c,e);}
}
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
  if (c.mode==="listen") {
    if (c.remote && now-c.updated>1500) return;
    // A new phrase can be audible before Chrome reports any new words.
    const threshold=Math.max(.006,(c.floor || 0)*3);
    if (rms>threshold) c.lastSpeech=now;
    else c.floor=(c.floor || 0)*.95+rms*.05;
    const remaining=c.sendText && !c.pendingText ? saved.delay*1000-(now-c.lastSpeech) : null;
    if (remaining!==null && remaining<=0) { submit(c,c.sendText); return; }
    const seconds=remaining===null?null:Math.ceil(remaining/1000);
    if (seconds!==c.quietSeconds) {
      c.quietSeconds=seconds;
      status("Listening",seconds===null?"Listening for more speech…":"Sending in "+seconds+"s if silence continues.");
    }
  }
  if (c.mode!=="speak") return;
  const result=playbackState(c.playback,now,rms);
  if (c.remote && !c.playback.lastSound && !c.playback.warned && now-c.playback.start>6000) {
    c.playback.warned=true;
    status("Waiting for audio","No sound from Read aloud yet. Bring this call’s ChatGPT tab to the front.");
  } else if (c.playback.warned && c.playback.lastSound) {
    c.playback.warned=false;
    status("Speaking","Windows → "+c.sink.label);
  }
  if (result==="silent") throw Error("Read aloud produced no audio. Check playback on the ChatGPT tab.");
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
      if (c.track) c.track.enabled=true;
      listen(c);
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
    if (c) { c.finishCheck?.(true); return; }
    devices(false).catch(e=>status("Audio",errorText(e),true));
    return;
  }
  if (!c) return;
  if (msg.type==="pong") { c.pong=Date.now(); return; }
  if (msg.type!=="answer" || c.mode!=="wait" || msg.turn!==c.turn) return;
  $("reply").textContent=msg.text;
  if (!c.preview) captions.answer(msg.text);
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
     "Windows → "+c.sink.label+(c.monitor?" · Monitor → "+c.monitor.device.label:saved.monitor?" · Monitor unavailable":""));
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
  controls(true);
  $("heard").textContent=loop?"Waiting for the test phrase…":"Testing the existing reply without sending a question.";
  $("reply").textContent="";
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
async function start() {
  if (call || checking || !ready) return;
  if ($("input").value==="direct" && !paired) return guide();
  route();
  if (!Recognition && !paired?.remote) throw Error("Chrome speech recognition is unavailable. Use the latest Google Chrome on Windows.");
  if (testContext) throw Error("Wait until the test tone finishes.");
  save();
  const c=call={ctx:new AudioContext({sampleRate:48000,sinkId:{type:"none"}}),mode:"setup",turn:0,failures:0};
  controls(true);
  $("time").textContent="00:00";
  $("heard").textContent="No question yet.";
  $("reply").textContent="—";
  status("Starting",saved.input==="meeting" && !shared?"Select the meeting under Chrome Tab and turn on tab audio.":"Connecting audio…");
  try {
    const share=saved.input==="share" || saved.input==="meeting";
    const direct=saved.input==="direct";
    c.stage=direct?"direct":share?"share":"input";
    let input;
    if (direct && paired.remote) {
      delete paired.paused;
      if (outputs.some(d=>d.deviceId==="default" && /voicemeeter|cable|virtual/i.test(d.label)))
        throw Error("Set Windows default playback to headphones before starting.");
      c.remote=bridge;
    } else {
      input=await (direct ? meetingAudio(c) : share ? shared || systemAudio(saved.input==="meeting") : navigator.mediaDevices.getUserMedia({audio:{deviceId:{exact:saved.input},echoCancellation:false}}));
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
  if ((c.meeting || c.remote) && list.some(d=>d.kind==="audiooutput" && d.deviceId==="default" && /voicemeeter|cable|virtual/i.test(d.label))) {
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
