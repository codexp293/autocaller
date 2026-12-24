import * as logic from "../chrome/frog-caller-chrome/logic.js";
import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import {readFile} from "node:fs/promises";
import {callHistory,formatCall} from "../chrome/frog-caller-chrome/history.js";
import {cableName,routeError,transcript,playbackState} from "../chrome/frog-caller-chrome/logic.js";
const load = name=>readFile(new URL("../chrome/frog-caller-chrome/"+name,import.meta.url),"utf8");
const originalCaller=JSON.parse((await load("manifest.json")).replace(/^\uFEFF/,"")).version.match(/^2\.0\.9(?:\.|$)/)!==null;
test("standalone package limits persistent page access to ChatGPT",async()=>{
  const manifest=JSON.parse((await load("manifest.json")).replace(/^\uFEFF/,""));
  assert.deepEqual(manifest.permissions,["activeTab","scripting","tabCapture","nativeMessaging"]);
  assert.deepEqual(manifest.host_permissions,["https://chatgpt.com/*"]);
  for(const f of ["caller.js","chat.js","launch.js","logic.js","history.js"]) assert.doesNotMatch(await load(f),/127\.0\.0\.1|fetch\(|api\.openai\.com|API_KEY|navigator\.clipboard/);
});
test("clicking the same chat retries a denied injection and keeps a ready panel intact",async()=>{
  let click,receive,reloads=0;
  const page="chrome-extension://frog/caller.html",search="?tab=7&path=%2Fc%2F123";
  const panel={id:9,url:page+search};
  const runtime={id:"frog",getURL:()=>page,onMessage:{addListener:f=>receive=f},
    sendMessage:m=>receive(m,{id:"frog"})};
  const chrome={runtime,action:{onClicked:{addListener:f=>click=f}},
    windows:{getAll:async()=>[{id:1,tabs:[panel]}],update:async()=>{}},
    tabs:{getCurrent:async()=>panel},scripting:{executeScript:async()=>{throw Error("Cannot access contents of the page.");}}};
  vm.runInNewContext(await load("launch.js"),{chrome,URL});
  const elements={};
  const ctx=vm.createContext({...logic,chrome,URLSearchParams,setupHistory:()=>({}),localStorage:fakeStorage(),
    location:{search,reload(){reloads++;}},window:{addEventListener(){}},
    document:{getElementById:id=>elements[id]??={},body:{classList:{toggle(){}}}},
    navigator:{mediaDevices:{addEventListener(){},enumerateDevices:async()=>[]}}});
  vm.runInContext((await load("caller.js")).replace(/^.*?import .*?;/gm,""),ctx);
  await new Promise(r=>setImmediate(r));
  assert.match(elements.status.textContent,/Allow Speaking Frog on chatgpt.com/);
  assert.equal(elements.toggle.disabled,true);
  const tab={id:7,url:"https://chatgpt.com/c/123"};
  await click(tab);
  assert.equal(reloads,1);
  vm.runInContext("ready=true",ctx);
  await click(tab);
  assert.equal(reloads,1);
});
test("cable routing guards against feedback and disconnected devices",()=>{
  const devices=[{deviceId:"x",label:"CABLE Input (VB-Audio Virtual Cable)",groupId:"1"},{deviceId:"default",groupId:"1"}];
  assert.ok(cableName(devices[0].label));
  assert.ok(!cableName("CABLE Output (VB-Audio Virtual Cable)"));
  assert.match(routeError("CABLE Output","x",false,devices),/own replies/);
  assert.match(routeError("Microphone","x",true,devices),/same/);
  assert.match(routeError("Call tab","lost",false,devices),/choose/);
  assert.equal(routeError("Call tab","x",false,devices),"");
});
test("partial speech is kept separate from finalized phrases",()=>{
  const phrase=(text,isFinal)=>Object.assign([{transcript:text}],{isFinal});
  assert.deepEqual(transcript([phrase("Hello ",true),phrase("please",true),phrase("wait",false)]),{final:"Hello please",pending:"wait"});
});
test("read aloud must begin before silence can end the reply",()=>{
  const m={start:0};
  assert.equal(playbackState(m,6000,0),"playing");
  assert.equal(playbackState(m,26000,0),"silent");
  assert.equal(playbackState(m,27000,0.3),"playing");
  assert.equal(playbackState(m,28500,0),"playing");
  assert.equal(playbackState(m,30000,0),"ended");
  assert.equal(playbackState(m,350000,0.2),"timeout");
});
test("launcher preserves temporary branch paths and rejects other origins or nested IDs",async()=>{
  let click, popup;
  const chrome={action:{onClicked:{addListener:f=>click=f}},runtime:{getURL:f=>"chrome-extension://frog/"+f},
    windows:{getAll:async()=>[],create:w=>popup=w}};
  vm.runInNewContext(await load("launch.js"),{chrome,URL});
  for(const path of ["/c/123","/c/local-chatgpt%3Aabc-123","/c/local-chatgpt:abc"]){
    await click({id:7,url:"https://chatgpt.com"+path+"?test=1"});
    const params=new URL(popup.url).searchParams;
    assert.equal(params.get("path"),path);
    assert.equal(params.get("tab"),"7");
  }
  for(const url of ["https://example.org/c/123","https://chatgpt.com/c/a%2Fb"]){
    await click({id:7,url});
    assert.equal(new URL(popup.url).search,"");
  }
});
test("clicking the frog on a call tab pairs it without starting capture",async()=>{
  let click, request;
  const chrome={action:{onClicked:{addListener:f=>click=f}},runtime:{getURL:f=>"chrome-extension://frog/"+f,
    sendMessage:async m=>{request=m;}},windows:{getAll:async()=>[{id:8,tabs:[{id:9,url:"chrome-extension://frog/caller.html?tab=3"}]}],update:async()=>{}}};
  vm.runInNewContext(await load("launch.js"),{chrome,URL});
  await click({id:4,url:"https://call.example.org/meeting?private=1"});
  assert.deepEqual({...request},{controller:9,type:"pair-audio",tab:4,host:"call.example.org"});
});
for(const scenario of ["two turns","saved branch","slow stop","delayed voice","changed chat","draft","cancel","missing voice"]) test("ChatGPT tab: "+scenario,async()=>{
  let now=0;
  let connected, receive, disconnect, sends=0, plays=0;
  const replies=[], users=[], answers=[];
  const box={innerText:scenario==="draft"?"existing text":"",focus(){},dispatchEvent(e){this.innerText=e.clipboardData.text;return false;}};
  const button={getAttribute:()=>null,click(){plays++;}};
  const article={querySelector:q=>q.includes("copy-turn")?{}:scenario==="missing voice" || (scenario==="slow stop" && now<42000) || (scenario==="delayed voice" && now<19000)?null:button};
  const send={getAttribute:key=>key==="aria-label"?"Send":null,getClientRects:()=>[{}],closest:()=>null,
    click(){sends++;users.push({innerText:box.innerText,compareDocumentPosition:()=>4});box.innerText="";
    if(scenario==="saved branch")location.pathname="/c/permanent";
    answers.push({closest:()=>article,querySelector:q=>q.includes(".markdown")?{innerText:"Answer "+sends}:null});}};
  const path=scenario==="saved branch"?"/c/local-chatgpt%3Atemp":"/c/123",location={pathname:path};
  const document={title:"Practice",querySelector:q=>q==="#prompt-textarea"?box:scenario==="slow stop" && sends && now<41000 && q.includes('form button[aria-label="Stop"')?{}:null,
    querySelectorAll:q=>q.includes('aria-label="Send"')?[{...send,disabled:true},{...send,getClientRects:()=>[]},send]:q.includes("user")?users:answers};
  vm.runInNewContext(await load("chat.js"),{chrome:{runtime:{id:"id",onConnect:{addListener:f=>connected=f}}},
    location,document,Node:{DOCUMENT_POSITION_FOLLOWING:4},Date:{now:()=>now},setTimeout:(fn,ms)=>{now+=ms;queueMicrotask(fn);},
    DataTransfer:class{setData(_,text){this.text=text}},ClipboardEvent:class{constructor(_,opts){Object.assign(this,opts)}}});
  connected({name:"frog-caller",sender:{id:"id"},postMessage:r=>replies.push(r),onMessage:{addListener:f=>receive=f},onDisconnect:{addListener:f=>disconnect=f}});
  await receive({type:"check",path});
  if(scenario==="draft") { assert.match(replies.at(-1).reason,/Send detected.*draft/);assert.equal(box.innerText,"existing text");assert.equal(sends,0);return; }
  if(scenario==="changed chat") location.pathname="/c/other";
  for(let turn=1;turn<=2;turn++){
    const promise=receive({type:"question",turn,question:"Question "+turn});
    if(scenario==="cancel") disconnect();
    await promise;
    if(!["two turns","saved branch","slow stop","delayed voice"].includes(scenario)){
      assert.equal(plays,0);
      assert.equal(sends,scenario==="missing voice"?1:0);
      if(scenario!=="cancel")assert.equal(replies.at(-1).type,"error");
      return;
    }
    if(scenario==="saved branch")assert.equal(replies.find(m=>m.type==="saved-path")?.path,"/c/permanent");
    assert.equal(replies.at(-1).text,"Answer "+turn);
    if(scenario==="two turns") answers[answers.length-1]={...answers.at(-1)};
    await receive({type:"speak",turn});
    if(scenario==="two turns") await receive({type:"speak",turn});
    await receive({type:"done",turn});
    assert.equal(plays,turn);
    assert.equal(sends,turn);
  }
  disconnect();
});

test("controller directs captured playback to the cable, pauses speech input, resumes, and releases tracks",async()=>{
  const el={}, messages=[],tracks=[];
  const contexts=[];
  let deviceChanged;
  let msg, runTick, timer, rec, output, now=1000, volume=0, gate, shares=0, headphones,pair,player,changed,removed;
  const captures=[],pins=[];
  let pinError="";
  const element=id=>el[id]??={classList:{toggle(){}},selectedOptions:[{text:"Call tab"}],replaceChildren(...options){this.options=options;},append(node){(this.options??=[]).push(node);},value:"",checked:false};
  const stream=()=>{
    const track={label:"test",enabled:true,addEventListener(){},stop(){this.stopped=true;}};
    tracks.push(track);
    return {getAudioTracks:()=>[track],getVideoTracks:()=>[],getTracks:()=>[track],clone:stream};
  };
  const port={onMessage:{addListener:f=>msg=f},onDisconnect:{addListener(){}},postMessage:m=>{
    messages.push(m);if(m.type==="check")msg({type:"ready",title:"Test"});
  }};
  class Node { connect(n){return n;} disconnect(){} getFloatTimeDomainData(b){b.fill(volume);} }
  const storage=fakeStorage();
  if (originalCaller) storage.setItem("routing",JSON.stringify({input:"share",delay:5,monitor:true,output:"speaker"}));
  else storage.setItem("routing",'{"input":"tab","monitor":false}');
  storage.setItem("pairedAudio",'{"id":4,"origin":"https://call.example.org"}');
  const log=callHistory(storage,()=>{});
  const context={setupHistory:()=>log,URLSearchParams,location:{search:"?tab=55&path=/c/test"},localStorage:storage,
    Audio:class{async play(){player=this;}pause(){this.paused=true;}},
    Option:class{constructor(text,value){this.text=text;this.value=value;}},document:{getElementById:element,createElement:()=>({}),body:element("body")},Date:{now:()=>now},
    window:{addEventListener(){},SpeechRecognition:class{start(track){rec=this;this.track=track;}abort(){this.aborted=true;}}},
    URL,chrome:{runtime:{id:"frog",onMessage:{addListener:f=>pair=f}},tabs:{onRemoved:{addListener:f=>removed=f},onUpdated:{addListener:f=>changed=f},connect:()=>port,getCurrent:async()=>({id:9}),get:async()=>({url:"https://call.example.org/"})},scripting:{executeScript:async()=>{}},tabCapture:{getMediaStreamId:async({targetTabId})=>{captures.push(targetTabId);return "audio";}}},
    navigator:{mediaDevices:{addEventListener(name,fn){if(name==="devicechange")deviceChanged=fn;},enumerateDevices:async()=>[{label:"Headphones",deviceId:"phones",kind:"audiooutput"},{label:"CABLE Input (VB-Audio Virtual Cable)",deviceId:"speaker",kind:"audiooutput"}],
      getDisplayMedia:async options=>{
        shares++;
        assert.equal(options.video.displaySurface,"monitor");
        assert.equal(options.systemAudio,"include");
        return stream();
      },getUserMedia:async()=>stream()}},
    crypto,
    NativeAudio:class{
      static async pin(code,on){pins.push({code,on,title:context.document.title});if(pinError)throw Error(pinError);return true;}
      constructor(fail,lost){this.lost=lost;}
      write(frame){context.samples=(context.samples||0)+frame.length;}
      async request(m){assert.equal(m.type,"drain");}
      async open(sink,monitor){output=sink.deviceId;headphones=monitor?.deviceId;return !!monitor;}
      async attach(ctx,source){assert.ok(source instanceof Node);}
      start(){this.active=true;context.playing=true;}
      pause(){context.playing=false;}
      finishTurn(done){context.playing=false;context.drained=done;}
      dropMonitor(){headphones=null;this.lost();}
      close(){context.playing=false;}
    },
    AudioContext:class{
      constructor(options){this.sinkId=options.sinkId;this.rate=options.sampleRate;contexts.push(this);this.destination={};}
      addEventListener(name,fn){this[name]=fn;}
      async setSinkId(id){this.sinkId=id;if(id==="speaker")output=id;}
      async resume(){this.state="running";} async close(){this.state="closed";}
      createMediaStreamSource(stream){this.source=stream;return new Node();}
      createMediaStreamDestination(){return {stream:stream()};}
      createAnalyser(){return new Node();} createGain(){this.gate=new Node();this.gate.gain={};if(this.sinkId!=="phones")gate=this.gate;return this.gate;}},
    setInterval:f=>runTick=f,clearInterval(){},setTimeout:f=>timer=f,clearTimeout(){},
    ...logic};
  vm.runInNewContext((await load("turns.js")).replaceAll("export function","function")+(await load("caller.js")).replace(/^.*?import .*?;/gm,""),context);
  await new Promise(r=>setImmediate(r));
  // The window stays on top by default. Only its own title carries the one-time code.
  assert.deepEqual(pins.map(p=>p.on),[true]);
  assert.match(pins[0].code,/^[a-f0-9]{8}$/);
  assert.equal(pins[0].title,"["+pins[0].code+"] Speaking Frog - Test");
  assert.equal(context.document.title,"Speaking Frog - Test");
  assert.equal(el["top-note"].hidden,true);
  pinError="Unexpected audio command.";
  el.top.checked=false;el.top.onchange();
  await new Promise(r=>setImmediate(r));
  assert.equal(pins[1].on,false);
  assert.match(el["top-note"].textContent,/Install Speaking Frog\.bat/);
  assert.equal(JSON.parse(storage.getItem("routing")).top,false);
  pinError="";
  el.top.checked=true;el.top.onchange();
  await new Promise(r=>setImmediate(r));
  assert.equal(el["top-note"].hidden,true);
  assert.equal(el.monitor.checked,true);
  assert.equal(el.monitor.disabled,false);
  assert.equal(el.delay.value,"3");
  // Listening to the whole computer is the default and needs no pairing or sharing.
  assert.equal(el.input.value,"computer");
  assert.equal(el.pairing.hidden,true);
  assert.equal(el.toggle.disabled,false);
  let computerFailed,computerClosed=0;
  context.ComputerAudio=class{
    constructor(fail){computerFailed=fail;}
    async open(ctx){assert.equal(ctx,contexts.at(-1));return stream();}
    close(){computerClosed++;}
  };
  el.toggle.onclick();
  await new Promise(r=>setImmediate(r));
  assert.equal(el.phase.textContent,"Listening");
  assert.equal(shares,0);
  assert.deepEqual(captures,[55]);
  assert.equal(rec.track,tracks[0]);
  // Send now skips the silence, includes unfinished words and sends only once.
  assert.equal(el["send-now"].hidden,false);
  assert.equal(el["send-now"].disabled,true);
  el["send-now"].onclick();
  assert.equal(messages.some(m=>m.type==="question"),false);
  rec.onresult({results:[Object.assign([{transcript:"Tell me about"}],{isFinal:true}),Object.assign([{transcript:"yourself"}],{isFinal:false})]});
  runTick();
  assert.equal(el["send-now"].disabled,false);
  el["send-now"].onclick();
  el["send-now"].onclick();
  assert.deepEqual(messages.filter(m=>m.type==="question").map(m=>m.question),["Tell me about yourself"]);
  assert.equal(el.phase.textContent,"Thinking");
  assert.equal(el["send-now"].disabled,true);
  el.toggle.onclick();
  assert.equal(el["send-now"].hidden,true);
  assert.equal(log.list()[0].entries[0].text,"Tell me about yourself");
  log.remove(log.list()[0].id);
  assert.equal(computerClosed,1);
  assert.ok(tracks.every(t=>t.stopped));
  el.toggle.onclick();
  await new Promise(r=>setImmediate(r));
  computerFailed(Error("The Windows playback device was disconnected."));
  assert.match(el.status.textContent,/device was disconnected/);
  assert.equal(computerClosed,2);
  // A virtual default output would feed Frog its own replies.
  const usual=context.navigator.mediaDevices.enumerateDevices;
  context.navigator.mediaDevices.enumerateDevices=async()=>[...await usual(),{label:"Default - CABLE Input (VB-Audio Virtual Cable)",deviceId:"default",kind:"audiooutput"}];
  await deviceChanged();
  el.toggle.onclick();
  await new Promise(r=>setImmediate(r));
  assert.match(el.status.textContent,/default playback to headphones/);
  context.navigator.mediaDevices.enumerateDevices=usual;
  await deviceChanged();
  // Answering yourself: the answer is shown, nothing is read aloud and the real microphone reaches the cable.
  const mics=[],media0=context.navigator.mediaDevices,openAny=media0.getUserMedia;
  media0.enumerateDevices=async()=>[...await usual(),{label:"Default - CABLE Output (VB-Audio Virtual Cable)",deviceId:"default",kind:"audioinput"},
    {label:"CABLE Output (VB-Audio Virtual Cable)",deviceId:"loop",kind:"audioinput"},{label:"Microphone (USB)",deviceId:"usb",kind:"audioinput"}];
  media0.getUserMedia=async o=>{const s=await openAny(o);if(o.audio.deviceId){mics.push(o.audio.deviceId.exact);s.mic=true;}return s;};
  messages.length=0;
  el.speaker.value="me";await el.speaker.onchange();
  el.toggle.onclick();
  await new Promise(r=>setImmediate(r));
  assert.deepEqual(mics,["usb"]);
  assert.equal(context.playing,true);
  const say=t=>{rec.onresult({results:[Object.assign([{transcript:t}],{isFinal:true})]});el["send-now"].onclick();};
  say("Why us?");
  assert.equal(messages.at(-1).silent,true);
  const asked=messages.at(-1).turn;
  msg({type:"answer",turn:asked,text:"Because."});
  assert.equal(el.reply.textContent,"Because.");
  assert.equal(el.phase.textContent,"Listening");
  assert.equal(messages.some(m=>m.type==="speak"),false);
  assert.equal(log.list()[0].entries.at(-1).note,"Shown, not spoken");
  // The answer stays in place until someone speaks, then the finished turn moves up.
  const past=()=>Array.from(el.past.options,b=>b.textContent);
  rec.onresult({results:[]});
  assert.equal(el.reply.textContent,"Because.");
  assert.deepEqual(past(),[]);
  rec.onresult({results:[Object.assign([{transcript:"And"}],{isFinal:false})]});
  rec.onresult({results:[Object.assign([{transcript:"And then"}],{isFinal:false})]});
  assert.deepEqual(past(),["Why us?","Because."]);
  assert.equal(el.heard.textContent,"And then");
  assert.equal(el.reply.textContent,"");
  // Back to Frog during the call: the microphone closes and the next answer is read aloud.
  const micTrack=tracks.at(-1);
  el.speaker.value="frog";await el.speaker.onchange();
  assert.equal(micTrack.stopped,true);
  assert.equal(context.playing,false);
  say("And then?");
  assert.equal(messages.at(-1).silent,false);
  msg({type:"answer",turn:asked+1,text:"Next step."});
  assert.equal(messages.at(-1).type,"speak");
  // One failed reply keeps the call going and says why. A second in a row stops it.
  const heardAt=rec;
  msg({type:"error",turn:asked+1,reason:"A different reply appeared."});
  assert.equal(el.phase.textContent,"Listening");
  assert.notEqual(rec,heardAt);
  assert.match(past().at(-1),/different reply appeared.*listening again/);
  // Words Chrome had not finalized when recognition restarted are kept.
  rec.onresult({results:[Object.assign([{transcript:"Okay and"}],{isFinal:false})]});
  rec.onend();timer();
  rec.onresult({results:[Object.assign([{transcript:"who led it"}],{isFinal:true})]});
  assert.equal(el.heard.textContent,"Okay and who led it");
  // Constant noise cannot hold the question back forever.
  const quiet=volume;volume=.05;
  const sentBefore=messages.filter(m=>m.type==="question").length;
  for(let i=0;i<140;i++){now+=80;if(i%30===0)msg({type:"pong"});runTick();}
  volume=quiet;
  assert.equal(messages.filter(m=>m.type==="question").length,sentBefore+1);
  msg({type:"answer",turn:asked+2,text:"I did."});
  assert.equal(messages.at(-1).type,"speak");
  // Taking over in the middle of an answer stops it and opens the microphone.
  el.speaker.value="me";await el.speaker.onchange();
  assert.ok(messages.some(m=>m.type==="done" && m.turn===asked+2));
  assert.equal(gate.gain.value,0);
  assert.equal(el.phase.textContent,"Listening");
  assert.deepEqual(mics,["usb","usb"]);
  say("First failure");
  msg({type:"error",turn:asked+3,reason:"No reply."});
  assert.equal(el.phase.textContent,"Listening");
  say("Second failure");
  msg({type:"error",turn:asked+4,reason:"No reply."});
  assert.equal(el.phase.textContent,"Paused");
  el.toggle.onclick();
  await new Promise(r=>setImmediate(r));
  assert.equal(el.phase.textContent,"Listening");
  // A changed conversation cannot be recovered.
  say("Moved");
  msg({type:"error",turn:1,reason:"ChatGPT conversation changed.",fatal:true});
  assert.equal(el.phase.textContent,"Paused");
  assert.match(el.status.textContent,/conversation changed/);
  el.toggle.onclick();
  await new Promise(r=>setImmediate(r));
  el.toggle.onclick();
  assert.ok(tracks.every(t=>t.stopped));
  el.speaker.value="frog";await el.speaker.onchange();
  for (const record of log.list()) log.remove(record.id);
  media0.getUserMedia=openAny;media0.enumerateDevices=usual;
  await deviceChanged();
  tracks.length=contexts.length=captures.length=messages.length=0;
  el.input.value="direct"; el.input.onchange();
  assert.equal(el.pairing.hidden,false);
  assert.equal(el.toggle.disabled,true);
  el.input.value="share"; el.input.onchange();
  assert.equal(el.toggle.disabled,false);
  // Simulate the other computer with a stale saved output and reversed Windows list order.
  const md=context.navigator.mediaDevices,initialDevices=md.enumerateDevices;
  md.enumerateDevices=async()=>[
    {kind:"audiooutput",deviceId:"multi",label:"CABLE In 16 Ch (2- VB-Audio Virtual Cable)"},
    {kind:"audioinput",deviceId:"mic",label:"CABLE Output (VB-Audio Virtual Cable)"},
    {kind:"audiooutput",deviceId:"phones",label:"Headphones (2- High Definition Audio Device)"},
    {kind:"audiooutput",deviceId:"stereo",label:"Speakers (2- VB-Audio Virtual Cable)"}
  ];
  await deviceChanged();
  assert.deepEqual(Array.from(el.output.options,o=>o.value),["","stereo","multi"]);
  assert.equal(el.output.value,"");
  assert.equal(el.toggle.disabled,true);
  el.output.value="multi";el.output.onchange();
  assert.equal(JSON.parse(storage.getItem("routing:/c/test")).output,"multi");
  await deviceChanged();
  assert.equal(el.output.value,"multi");
  await el.test.onclick();
  assert.equal(output,"multi");
  assert.equal(context.samples,24000);
  md.enumerateDevices=initialDevices;
  await deviceChanged();
  assert.equal(el.output.value,"");
  assert.equal(el.toggle.disabled,true);
  el.output.value="speaker";el.output.onchange();
  assert.equal(el.output.value,"speaker");
  if (!originalCaller) {
  assert.equal(el["tab-note"].hidden,true);
  assert.equal(storage.getItem("pairedAudio"),undefined);
  el.input.value="tab";
  el.input.onchange();
  assert.equal(el.toggle.disabled,true);
  el.toggle.onclick();
  assert.equal(shares,0);
  assert.equal(tracks.length,0);
  el.input.value="share";
  el.input.onchange();
  }
  el.toggle.onclick();
  await new Promise(r=>setImmediate(r));
  assert.equal(output,"speaker");
  assert.equal(rec.track,tracks[0]);
  assert.equal(gate.gain.value,0);
  assert.equal(contexts[0].sinkId.type,"none");
  assert.equal(contexts[0].rate,48000);
  assert.equal(contexts.length,1);
  assert.equal(headphones,"phones");
  const phrase=(transcript,isFinal=true)=>Object.assign([{transcript}],{isFinal});
  rec.onresult({results:[phrase("Are you")]});
  now+=2100;runTick();
  assert.equal(messages.some(m=>m.type==="question"),false);
  rec.onend();
  timer();
  const old=rec;
  volume=.05;now+=800;runTick();volume=0;
  now+=200;runTick();
  assert.equal(messages.some(m=>m.type==="question"),false);
  rec.onresult({results:[phrase("ready",false)]});
  now+=5200;runTick();
  assert.equal(messages.some(m=>m.type==="question"),false);
  rec.onresult({results:[phrase("ready?")]});
  msg({type:"pong"});
  now+=2999;runTick();
  assert.equal(messages.some(m=>m.type==="question"),false);
  now++;runTick();
  assert.equal(messages.at(-1).question,"Are you ready?");
  assert.ok(old.aborted);
  assert.equal(tracks[0].enabled,false);
  msg({type:"answer",turn:1,text:"Yes"});
  assert.equal(messages.at(-1).type,"speak");
  assert.equal(gate.gain.value,1);
  assert.equal(context.playing,true);
  assert.match(el.status.textContent,/in the meeting and your headphones/);
  const media=context.navigator.mediaDevices,originalList=media.enumerateDevices;
  media.enumerateDevices=async()=>[...await originalList()].slice(1);
  await deviceChanged();
  assert.equal(headphones,null);
  assert.equal(gate.gain.value,1);
  assert.match(el.status.textContent,/Headphones disconnected/);
  media.enumerateDevices=originalList;
  volume=.2;runTick();volume=0;now+=2500;runTick();
  assert.equal(gate.gain.value,0);
  assert.equal(tracks[0].enabled,false);
  context.drained();
  assert.notEqual(rec,old);
  assert.equal(tracks[0].enabled,true);
  el.toggle.onclick();
  assert.equal(context.playing,false);
  assert.ok(contexts.every(ctx=>ctx.state==="closed"));
  assert.equal(el.toggle.textContent,"Resume listening");
  assert.equal(tracks[0].enabled,false);
  assert.ok(!tracks[0].stopped && tracks[1].stopped);
  assert.equal(JSON.parse(storage.getItem("routing:/c/test")).delay,3);
  el.delay.value="5";el.delay.onchange();
  assert.equal(JSON.parse(storage.getItem("routing:/c/test")).delayVersion,1);
  el.monitor.checked=false;el.monitor.onchange();
  el.toggle.onclick();
  await new Promise(r=>setImmediate(r));
  assert.equal(shares,1);
  assert.equal(rec.track,tracks[0]);
  assert.equal(tracks[0].enabled,true);
  rec.onresult({results:[phrase("Next")]});
  now+=4999;runTick();
  assert.equal(messages.filter(m=>m.type==="question").length,1);
  now++;runTick();
  assert.equal(messages.at(-1).question,"Next");
  assert.equal(el["send-now"].disabled,true);
  el["send-now"].onclick();
  assert.equal(messages.filter(m=>m.type==="question").length,2,"nothing is sent twice");
  if (!originalCaller) {
  el.finish.onclick();
  assert.equal(el.toggle.textContent,"Start next call");
  assert.equal(tracks[0].enabled,false);
  assert.equal(tracks[0].stopped,undefined);
  el.toggle.onclick();
  await new Promise(r=>setImmediate(r));
  assert.equal(shares,1);
  assert.equal(tracks[0].enabled,true);
  }
  el.release.onclick();
  assert.equal(el.toggle.textContent,"Start listening");
  assert.ok(tracks.every(t=>t.stopped));
  assert.equal(messages.at(-1).type,"stop");
  context.crypto={randomUUID:()=>"probe"};
  context.window.confirm=()=>false;
  el.loop.onclick();
  assert.equal(messages.at(-1).type,"stop");
  context.window.confirm=()=>true;
  await el.loop.onclick();
  assert.equal(messages.at(-1).type,"question");
  assert.equal(shares,1);
  msg({type:"answer",turn:"probe",text:"The green frog is sitting by the pond."});
  assert.equal(rec.track,tracks.at(-1));
  assert.equal(gate.gain.value,0);
  volume=.2;runTick();
  rec.onresult({results:[Object.assign([{transcript:"The green frog is sitting by the pond."}],{isFinal:true})]});
  volume=0;now+=2400;runTick();
  assert.match(el.status.textContent,/Passed.*recognized/);
  assert.equal(log.list().length,1);
  assert.deepEqual(log.list()[0].entries.map(e=>[e.speaker,e.text,e.note]),[
    ["Other caller","Are you ready?",""],["Speaking Frog","Yes",""],["Other caller","Next",""]]);
  assert.equal(messages.filter(m=>m.type==="question").length,3);
  assert.ok(tracks.every(t=>t.stopped));
  if (originalCaller) {
    el.toggle.onclick();
    await new Promise(r=>setImmediate(r));
    media.enumerateDevices=async()=>[...await originalList()].slice(0,1);
    await deviceChanged();
    assert.equal(el.output.value,"");
    assert.equal(el.toggle.disabled,true);
    assert.match(el.status.textContent,/Selected playback disconnected/);
    assert.ok(contexts.every(ctx=>ctx.state==="closed"));
    el.release.onclick();
  }
  media.enumerateDevices=async()=>[...await originalList(),
    {kind:"audiooutput",deviceId:"aux",label:"Voicemeeter AUX Input (VB-Audio Voicemeeter VAIO)"},
    {kind:"audiooutput",deviceId:"vm",label:"Voicemeeter Input (VB-Audio Voicemeeter VAIO)"}];
  await deviceChanged();
  // Single call: Voicemeeter outputs are never offered, VB-CABLE stays selected.
  assert.ok(!el.output.options.some(o=>["vm","aux"].includes(o.value)));
  const chosen=el.output.value;
  assert.ok(chosen);
  const shareCount=shares;
  const captureCount=captures.length;
  await pair({type:"pair-audio",controller:9,tab:4,host:"call.example.org"},{id:"frog"});
  assert.equal(el.input.value,"direct");
  assert.equal(captures.length,captureCount);
  assert.equal(el.toggle.disabled,false);
  const first=tracks.length;
  el.toggle.onclick();
  await new Promise(r=>setImmediate(r));
  assert.equal(shares,shareCount);
  assert.deepEqual(captures.slice(captureCount),[4,55]);
  assert.equal(output,chosen);
  assert.equal(rec.track,tracks[first+1]);
  assert.equal(player.srcObject.getAudioTracks()[0],tracks[first]);
  changed(4,{url:"https://call.example.org/new"});
  assert.equal(player.paused,true);
  assert.equal(el.toggle.disabled,true);
  assert.ok(tracks.every(t=>t.stopped));
  await pair({type:"pair-audio",controller:9,tab:4,host:"call.example.org"},{id:"frog"});
  removed(4);
  assert.equal(el.toggle.disabled,true);
  let remote,closed;
  const sent=[];
  context.crypto={randomUUID:()=>"token"};
  context.connectProfiles=(role,receive,disconnect)=>{
    assert.equal(role,"chat");
    remote=receive;closed=disconnect;
    return {send:m=>sent.push(m),close(){}};
  };
  el.connect.onclick();
  assert.equal(el.output.disabled,true);
  remote("data",{type:"hello",host:"app.begun.com",title:"Lobby"});
  assert.equal(el.toggle.disabled,false);
  const count=captures.length;
  el.toggle.onclick();
  await new Promise(r=>setImmediate(r));
  assert.deepEqual(captures.slice(count),[55]);
  assert.equal(sent[0].type,"listen");
  remote("data",{type:"caption",token:"old",final:"other",pending:""});
  assert.notEqual(el.heard.textContent,"other");
  remote("data",{type:"caption",token:"token",final:"hello",pending:""});
  now+=5500;
  remote("data",{type:"level",token:"token",value:0});
  runTick();
  assert.equal(sent.at(-1).type,"pause");
  assert.equal(messages.at(-1).question,"hello");
  const questionCount=messages.filter(m=>m.type==="question").length;
  msg({type:"answer",turn:1,text:"sample reply"});
  assert.equal(el.phase.textContent,"Speaking");
  msg({type:"error",turn:1,reason:"Read aloud unavailable"});
  assert.equal(sent.at(-1).type,"pause");
  assert.equal(sent.at(-1).failed,true);
  assert.match(el.status.textContent,/Read aloud unavailable/);
  assert.equal(el.toggle.textContent,"Resume listening");
  assert.equal(el.toggle.disabled,false);
  assert.ok(tracks.every(t=>t.stopped));
  el.toggle.onclick();
  await new Promise(r=>setImmediate(r));
  assert.equal(sent.at(-1).type,"listen");
  assert.equal(messages.filter(m=>m.type==="question").length,questionCount);
  closed("Begun disconnected.");
  assert.equal(el.toggle.disabled,true);
  assert.equal(el.output.disabled,false);
  assert.ok(tracks.every(t=>t.stopped));
  const tabStream=stream();
  tabStream.getVideoTracks=()=>[{getSettings:()=>({displaySurface:"browser"})}];
  md.getDisplayMedia=async opts=>{
    assert.equal(opts.systemAudio,"exclude");
    return tabStream;
  };
  await el["pick-tab"].onclick();
  assert.equal(el.input.value,"meeting");
  assert.equal(tabStream.getAudioTracks()[0].enabled,false);
  assert.equal(el.toggle.textContent,"Start listening");
  assert.equal(el.toggle.disabled,false);
  el.release.onclick();
  assert.equal(el.input.value,"direct");
  assert.ok(tracks.every(t=>t.stopped));
  let opened=0;
  context.NativeAudio=class {
    async open(){opened++;}
    connect(){}
    async request(){}
    write(){}
    close(){}
  };
  await el.test.onclick();
  assert.equal(opened,1);
  assert.match(el.status.textContent,/Output test finished/);
});

test("meeting mode refuses screen audio and accepts only a tab with audio",async()=>{
  const code=await load("caller.js");
  const source=code.slice(code.indexOf("function release(stream)"),code.indexOf('$("check-input").onclick'));
  for(const [surface,audio,valid] of [["monitor",true,false],["window",true,false],["browser",false,false],["browser",true,true]]){
    const video={enabled:true,stop(){this.stopped=true;},getSettings:()=>({displaySurface:surface})};
    const stream={getVideoTracks:()=>[video],getTracks:()=>[video],getAudioTracks:()=>audio?[{}]:[]};
    const ctx={navigator:{mediaDevices:{getDisplayMedia:async opts=>{
      assert.equal(opts.systemAudio,"exclude");
      assert.equal(opts.video.displaySurface,"browser");
      return stream;
    }}}};
    const p=vm.runInNewContext(source+"\nsystemAudio(true)",ctx);
    if(valid) assert.equal(await p,stream);
    else {await assert.rejects(p,/Chrome Tab/);assert.ok(video.stopped);}
  }
});
test("a screen without audio is released and shows the exact Chrome picker labels",async()=>{
  const code=await load("caller.js");
  const source=code.slice(code.indexOf("function release(stream)"),code.indexOf('$("check-input").onclick'));
  const video={enabled:true,stop(){this.stopped=true;},getSettings:()=>({displaySurface:"monitor"})};
  const stream={getVideoTracks:()=>[video],getTracks:()=>[video],getAudioTracks:()=>[]};
  const ctx={navigator:{mediaDevices:{getDisplayMedia:async()=>stream}}};
  await assert.rejects(vm.runInNewContext(source+"\nsystemAudio()",ctx),/Share with system audio.*Share with Audio/);
  assert.equal(video.enabled,false);
  assert.equal(video.stopped,true);
});

test("heading-only ChatGPT turns match the question and offer muted playback without a duplicate send",async()=>{
  const headings=[];
  let connect,receive,clicks=0,spoken=0;
  const output=[];
  const voice={getAttribute:()=>null, click(){spoken++;}};
  function add(role,text) {
    const index=headings.length;
    const root={innerText:text,index,compareDocumentPosition(other){return other.index>index?4:2;},
      matches:s=>s.startsWith("article"),closest:()=>root,
      querySelectorAll:()=>[],
      querySelector:q=>q.includes("read aloud") && role==="assistant"?voice:null};
    headings.push({index,compareDocumentPosition:root.compareDocumentPosition,textContent:role==="user"?"You said:":"ChatGPT said:",parentElement:root,querySelectorAll:()=>[],matches:()=>false});
  }
  add("user","Previous");add("assistant","Earlier");
  const box={innerText:"",focus(){},dispatchEvent(e){this.innerText=e.clipboardData.text;return false;}};
  const send={getAttribute:()=>"Send",getClientRects:()=>[{}],closest:()=>null,click(){
    clicks++;add("user",box.innerText);add("assistant","A fresh answer");box.innerText="";
  }};
  const path="/c/heading";
  const document={querySelector:s=>s==="#prompt-textarea"?box:null,querySelectorAll:s=>s.includes("heading")?headings:s.includes('aria-label="Send"')?[send]:[]};
  vm.runInNewContext(await load("chat.js"),{chrome:{runtime:{id:"test",onConnect:{addListener:f=>connect=f}}},
    document,location:{pathname:path},Node:{DOCUMENT_POSITION_FOLLOWING:4},setTimeout:queueMicrotask,
    DataTransfer:class{setData(_,text){this.text=text}},ClipboardEvent:class{constructor(_,opts){Object.assign(this,opts)}}});
  connect({name:"frog-caller",sender:{id:"test"},postMessage:r=>output.push(r),onDisconnect:{addListener(){}},onMessage:{addListener:f=>receive=f}});
  await receive({type:"check",path});
  assert.equal(output.at(-1).replyReady,true);
  await receive({type:"preview",turn:"probe"});
  assert.equal(output.at(-1).text,"Earlier");
  await receive({type:"speak",turn:"probe"});
  await receive({type:"done",turn:"probe"});
  assert.equal(clicks,0);
  await receive({type:"question",turn:1,question:"A new question"});
  assert.equal(output.at(-1).text,"A fresh answer");
  await receive({type:"speak",turn:1});
  assert.equal(clicks,1);
  assert.equal(spoken,2);
});

// ChatGPT (Dec 2026) has no "You said" headings or role attributes and hides
// the user message actions until hover, so the edit buttons report no client rects.
test("compact chat with separate edit and speaker buttons reads the new answer exactly once",async()=>{
  let connect,receive,clicks=0,played=0;
  const users=[],answers=[],output=[];
  function append(question,text) {
    const position=users.length*2;
    const user={index:position,compareDocumentPosition(other){return other.index>position?4:2;},
      getAttribute:key=>key==="aria-label"?"Edit message":null,getClientRects:()=>[],
      matches:s=>s.includes("Edit message"),querySelector:()=>null,parentElement:{innerText:question,querySelector:()=>null}};
    const answer={index:position+1,matches:s=>s.includes("read aloud"),querySelector:()=>null,innerText:"",
      getAttribute:()=>null,click(){played++;},text};
    users.push(user);answers.push(answer);
  }
  append("First","Old answer");
  const box={innerText:"",focus(){},dispatchEvent(e){this.innerText=e.clipboardData.text;return false;}};
  const send={getAttribute:()=>"Send",getClientRects:()=>[{}],closest:()=>null,click(){
    clicks++;append(box.innerText,"Correct reply");box.innerText="";
  }};
  // Chrome also rendered a trailing Copy message control after the last Read aloud.
  const extra={getAttribute:()=>"Copy message",compareDocumentPosition:()=>2};
  const document={querySelector:q=>q==="#prompt-textarea"?box:null,
    querySelectorAll:q=>q.includes('aria-label="Send"')?[send]:q.includes("Edit message")?[...users,extra]:q.includes("read aloud")?answers:[],
    createRange(){let start,finish;return {setStartAfter:n=>start=n,setEndBefore:n=>finish=n,cloneContents(){
      assert.equal(start.index+1,finish.index);
      return {querySelectorAll:()=>[],querySelector:()=>null,textContent:finish.text};
    }}}};
  const path="/c/action-only";
  vm.runInNewContext(await load("chat.js"),{chrome:{runtime:{id:"test",onConnect:{addListener:f=>connect=f}}},
    document,location:{pathname:path},Node:{DOCUMENT_POSITION_FOLLOWING:4},setTimeout:queueMicrotask,
    DataTransfer:class{setData(_,text){this.text=text}},ClipboardEvent:class{constructor(_,opts){Object.assign(this,opts)}}});
  connect({name:"frog-caller",sender:{id:"test"},postMessage:r=>output.push(r),onDisconnect:{addListener(){}},onMessage:{addListener:f=>receive=f}});
  await receive({type:"check",path});
  assert.equal(output.at(-1).lastQuestion,"First");
  await receive({type:"question",turn:1,question:"Next question"});
  assert.equal(output.at(-1).text,"Correct reply");
  await receive({type:"speak",turn:1});
  assert.equal(clicks,1);
  assert.equal(played,1);
});

function fakeStorage() {
  const data=new Map();
  return {get length(){return data.size;},key:i=>[...data.keys()][i],
    getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)};
}
test("history survives reopening, keeps interrupted turns and separates new calls",()=>{
  const store=fakeStorage();
  const log=callHistory(store,()=>{});
  log.begin("Session A");
  log.heard("hel");
  log.heard("hello",true);
  log.answer("Hi there");
  log.stop(true);
  log.begin("Session A");
  log.heard("one more");
  const reopened=callHistory(store,()=>{});
  const first=reopened.list()[0];
  assert.equal(first.entries.length,3);
  assert.match(formatCall(first),/Other caller\nhello[\s\S]*Speaking Frog \(Playback unconfirmed\)\nHi there[\s\S]*Unsent caption/);
  log.remove(first.id);
  assert.equal(store.length,1);
  log.stop(false);
  reopened.begin("Session B");
  reopened.heard("New call",true);
  assert.equal(reopened.list().length,2);
  reopened.remove(first.id);
  assert.equal(reopened.list()[0].title,"Session B");
});
test("full storage keeps the call exportable and signals a warning",()=>{
  let errors;
  const storage=fakeStorage();
  storage.setItem=()=>{throw Error("Full")};
  const log=callHistory(storage,(_,n)=>errors=n);
  log.begin("Test");
  log.heard("Keep me",true);
  log.stop(false);
  assert.equal(errors,1);
  assert.equal(log.list()[0].entries[0].text,"Keep me");
});
test("job heading comes from the latest user JD and survives subsequent interview turns",async()=>{
  const code=await load("chat.js");
  const messages=[];
  const ctx={document:{querySelectorAll:()=>messages},turns:()=>[],normalize:s=>s.trim().replace(/\s+/g," ")};
  vm.runInNewContext(code.slice(code.indexOf("function jobHeading"),code.indexOf("function latestPair")),ctx);
  assert.equal(ctx.findJobTitle(),"");
  messages.push({innerText:"Resume.pdf\nExpert Opportunity - Old role\nBegun"});
  assert.equal(ctx.findJobTitle(),"Expert Opportunity - Old role");
  const title="Expert Opportunity - Technology Journalist / Editor";
  messages.push({querySelectorAll:()=>[{textContent:title}],innerText:"Begun\nJob description"});
  messages.push({innerText:"Role: interview coach\nWhat is your experience?"});
  assert.equal(ctx.findJobTitle(),title);
});
test("transcript dialog exports the exact text and structured JSON",async()=>{
  const el={}, downloads=[],names=[];
  const title="Expert Opportunity - Technology Journalist / Editor";
  const get=id=>el[id]??={classList:{toggle(){}},replaceChildren(){},showModal(){this.open=true;}};
  const scope={crypto,localStorage:fakeStorage(),Option:class{},Blob,setTimeout:()=>{},
    URL:{createObjectURL:blob=>{downloads.push(blob);return "blob:test";}},
    document:{createElement:()=>({click(){names.push(this.download);}})},window:{confirm:()=>true,prompt:()=>title}};
  const log=vm.runInNewContext((await load("history.js")).replaceAll("export function","function")+"\nsetupHistory",scope)(get);
  log.begin("Call 2 - Interview Answer Preparation");log.heard("Hello?",true);log.answer("Hi.\nGood morning.");log.played();log.stop(false);
  el.history.onclick();
  el.renameCall.onclick();
  assert.equal(log.list()[0].title,"Call 2 - "+title);
  el.exportText.onclick();el.exportJson.onclick();
  assert.match(names[0],/^\d{4}-\d\d-\d\d \d\d-\d\d-\d\d - Call 2 - Expert Opportunity - Technology Journalist ／ Editor\.txt$/);
  assert.equal(names[1],names[0].replace(/txt$/,"json"));
  assert.equal(await downloads[0].text(),el.captions.textContent);
  assert.equal(JSON.parse(await downloads[1].text()).entries[1].text,"Hi.\nGood morning.");
  el.deleteCall.onclick();
  assert.equal(log.list().length,0);
});

test("CABLE Output check uses the exact virtual mic, no audio processing or feedback",{skip:originalCaller && "Feature introduced after 2.0.9"},async()=>{
  const code=await load("caller.js");
  const source=code.slice(code.indexOf("async function openReturn"),code.indexOf("async function speechProbe"));
  let settings,connected,stopped=false;
  const stream={getTracks:()=>[{stop(){stopped=true;}}]};
  const analyser={};
  const call={ctx:{createAnalyser:()=>analyser,createMediaStreamSource:s=>{
    assert.equal(s,stream);return {connect:node=>connected=node};
  }}};
  const ctx={call,testContext:null,cableMic:{deviceId:"virtual-mic"},navigator:{mediaDevices:{getUserMedia:async s=>{settings=s;return stream;}}},
    release:s=>s.getTracks().forEach(t=>t.stop())};
  const api=vm.runInNewContext(source+"\n({openReturn,cableReport})",ctx);
  await api.openReturn(call);
  assert.equal(settings.audio.deviceId.exact,"virtual-mic");
  assert.equal(settings.audio.echoCancellation,false);
  assert.equal(settings.audio.noiseSuppression,false);
  assert.equal(settings.audio.autoGainControl,false);
  await api.openReturn(call,true);
  assert.equal(settings.audio.echoCancellation,true);
  assert.equal(settings.audio.noiseSuppression,true);
  assert.equal(settings.audio.deviceId.exact,"virtual-mic");
  assert.equal(connected,analyser);
  assert.match(api.cableReport(.04),/detected audio/);
  assert.match(api.cableReport(0),/No signal/);
  ctx.call=null;
  await api.openReturn(call);
  assert.equal(stopped,true);
  ctx.cableMic=null;
  await assert.rejects(api.openReturn(call),/unavailable/);
});

test("speech comparison measures attenuation and releases both virtual microphone streams",{skip:originalCaller && "Feature introduced after 2.0.9"},async()=>{
  const code=await load("caller.js");
  const probe=code.slice(code.indexOf("async function speechProbe"),code.indexOf('$("speech-test").onclick'));
  let released=[],passes=0;
  const scope={
    Audio:class {async play(){} pause(){} get ended(){return ++passes>12;}},
    openReturn:async(owner,processed)=>{owner.returnStream=processed?"processed":"raw";owner.returnMeter=processed?.01:.1;},
    release:s=>{if(s)released.push(s);},meter:v=>v,setTimeout:queueMicrotask};
  const run=vm.runInNewContext(probe+"\nspeechProbe",scope);
  const ctx={createMediaElementSource:()=>({connect(){}}),createMediaStreamDestination:()=>({stream:"monitor"})};
  assert.equal(await run(ctx,true),-20);
  assert.deepEqual(released,["monitor","raw","processed"]);
  passes=0;released=[];scope.meter=()=>0;
  await assert.rejects(run(ctx,false),/Too little speech/);
  assert.deepEqual(released,["raw","processed"]);
});

test("reload releases audio and closes stale panel ports after Chrome invalidates the extension",async()=>{
  const {disconnectPort,connectProfiles}=await import("../chrome/frog-caller-chrome/bridge.js");
  const {NativeAudio}=await import("../chrome/frog-caller-chrome/native-audio.js");
  let hide,closed=0,released=0;
  const stale={disconnect(){closed++;throw Error("Extension context invalidated.");},
    postMessage(){},onMessage:{addListener(){}},onDisconnect:{addListener(){}}};
  const audio=new NativeAudio(()=>{});
  audio.port=stale;
  globalThis.chrome={runtime:{connectNative:()=>stale}};
  try {
    const bridge=connectProfiles("chat","1",()=>{},()=>{});
    const code=await load("caller.js");
    vm.runInNewContext(code.slice(code.indexOf('window.addEventListener("pagehide"'),code.indexOf('navigator.mediaDevices.addEventListener("devicechange"')),{
      window:{addEventListener:(name,fn)=>hide=fn},probeStream:{},release(){released++;},
      call:true,shared:null,end(){audio.close();released++;},testContext:null,bridge,port:stale,disconnectPort
    });
    assert.doesNotThrow(hide);
    assert.equal(closed,3);
    assert.equal(released,2);
    assert.throws(()=>disconnectPort({disconnect(){throw Error("unexpected");}}),/unexpected/);
  } finally {delete globalThis.chrome;}
});
