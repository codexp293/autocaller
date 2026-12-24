import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {readFile} from "node:fs/promises";
import vm from "node:vm";
import {once} from "node:events";
import {existsSync} from "node:fs";

// Keep profile pipes apart from a live Frog session on this machine.
process.env.SPEAKINGFROG_TEST_NAMESPACE="NodeTest";
// These tests drive the built audio host. Build it with: npm run build:audio
const noHost=process.platform!=="win32" || !existsSync("chrome/.local/FrogAudio.exe");

test("three saved conversations get separate panels and Begun gets a meeting panel",async()=>{
  let click;
  const windows=[];
  const chrome={runtime:{getURL:f=>"chrome-extension://frog/"+f,sendMessage:async()=>{}},
    windows:{getAll:async()=>windows,create:async w=>windows.push({id:windows.length,tabs:[w]}),update:async()=>{}},
    action:{onClicked:{addListener:f=>click=f}}};
  vm.runInNewContext(await readFile("chrome/frog-caller-chrome/launch.js","utf8"),{chrome,URL});
  const open=id=>click({id,url:"https://chatgpt.com/c/"+id});
  await Promise.all([open(1),open(2),open(3),open(2)]);
  await click({id:5,url:"https://app.begun.com/meeting"});
  assert.deepEqual(windows.map(w=>new URL(w.tabs[0].url).searchParams.get("tab")),["1","2","3","5"]);
  assert.match(windows[3].tabs[0].url,/meeting.html/);
});
test("one Windows profile pair links both directions, refuses a second pair and releases on disconnect",{skip:noHost,timeout:10000},async t=>{
  function host(role) {
    const child=spawn("chrome/.local/FrogAudio.exe",["--dry-run"],{windowsHide:true});
    t.after(()=>child.kill());
    const queue=[];
    let bytes=Buffer.alloc(0);
    child.stdout.on("data",b=>{
      bytes=Buffer.concat([bytes,b]);
      while(bytes.length>=4 && bytes.length>=4+bytes.readUInt32LE()) {
        const size=4+bytes.readUInt32LE();
        queue.push(JSON.parse(bytes.subarray(4,size)));
        bytes=bytes.subarray(size);
        child.emit("frame");
      }
    });
    function send(msg) {
      const body=Buffer.from(JSON.stringify(msg)),size=Buffer.alloc(4);
      size.writeUInt32LE(body.length);
      child.stdin.write(Buffer.concat([size,body]));
    }
    send({type:"bridge",role});
    return {send,close:()=>child.kill(),async read(type){
      if(!queue.length) await once(child,"frame",{signal:AbortSignal.timeout(3000)});
      const msg=queue.shift();
      assert.equal(msg.type,type,JSON.stringify(msg));
      return type==="relay"?JSON.parse(msg.data):msg;
    }};
  }
  const chat=host("chat");
  await chat.read("waiting");
  // Only one call: a second ChatGPT panel is refused while the first waits.
  await host("chat").read("error");
  const meeting=host("meeting");
  await Promise.all([chat.read("linked"),meeting.read("linked")]);
  // A second meeting cannot join the call that is already linked.
  await host("meeting").read("error");
  chat.send({type:"listen",token:1});
  assert.deepEqual(await meeting.read("relay"),{type:"listen",token:1});
  meeting.send({type:"caption",final:"test"});
  assert.equal((await chat.read("relay")).final,"test");
  chat.send({type:"stop"});
  assert.equal((await meeting.read("relay")).type,"stop");
  meeting.close();
  await chat.read("error");
});

test("Begun captures only its own tab after Start, pauses recognition and releases on navigation",async()=>{
  const logic=await import("../chrome/frog-caller-chrome/logic.js");
  const ui={},sent=[];
  let update,receive,rec,captured,stopped=false,paused=false,closed=false,tick,finish;
  const track={clone:()=>({stop(){paused=true;}}),stop(){stopped=true;}};
  const stream={getAudioTracks:()=>[track],getTracks:()=>[track]};
  const ctx={...logic,URL,URLSearchParams,location:{search:"?tab=31"},
    localStorage:{getItem:()=>null,setItem(){}},
    document:{getElementById:id=>ui[id]??={}},
    window:{addEventListener(){},SpeechRecognition:class{start(){rec=this;}abort(){}}},
    chrome:{tabs:{onUpdated:{addListener:f=>update=f},onRemoved:{addListener(){}},get:async()=>({url:"https://app.begun.com/lobby"})},
      tabCapture:{getMediaStreamId:async opts=>{captured=opts.targetTabId;return "test";}}},
    navigator:{mediaDevices:{getUserMedia:async opts=>{assert.equal(opts.audio.mandatory.chromeMediaSource,"tab");return stream;}}},
    Audio:class{async play(){}pause(){}},
    AudioContext:class{createAnalyser(){return {getFloatTimeDomainData:b=>b.fill(.1)};}createMediaStreamSource(){return {connect(){}};}async resume(){}async close(){}},
    setInterval(fn){tick=fn;},setTimeout(fn){finish=fn;},clearInterval(){},clearTimeout(){},
    connectProfiles:(role,cb)=>{assert.equal(role,"meeting");receive=cb;return {send:m=>sent.push(m),close(){closed=true;}};}};
  vm.runInNewContext((await readFile("chrome/frog-caller-chrome/meeting.js","utf8")).replace(/^.*?import .*?;/gm,""),ctx);
  await ui.connect.onclick();
  receive("linked");
  assert.equal(captured,undefined);
  await ui.probe.onclick();
  tick();
  assert.ok(ui.level.value>0);
  finish();
  assert.equal(ui.phase.textContent,"Passed");
  assert.equal(rec,undefined);
  assert.equal(sent.length,1);
  assert.ok(stopped);
  stopped=false;
  receive("data",{type:"listen",token:"a",lang:"en-US"});
  await new Promise(r=>setImmediate(r));
  assert.equal(captured,31);
  tick();
  assert.equal(sent.at(-1).type,"level");
  rec.onresult({results:[{isFinal:true,0:{transcript:"words"}}]});
  assert.equal(sent.at(-1).final,"words");
  // Recognition can restart after hearing only part of a word. That must not hold the question back.
  rec.onend();
  finish();
  rec.onresult({results:[{isFinal:false,0:{transcript:"and"}}]});
  assert.equal(sent.at(-1).pending,"and");
  rec.onend();
  assert.equal(sent.at(-1).final,"words");
  assert.equal(sent.at(-1).pending,"");
  // A restart without any words is not reported: it would restart the silence countdown.
  finish();
  const before=sent.length;
  rec.onend();
  assert.equal(sent.length,before);
  receive("data",{type:"pause",token:"a"});
  assert.ok(paused && !stopped);
  update(31,{status:"loading"});
  assert.ok(stopped && closed);
});
import {serve} from "../chrome/windows-audio/local-tabs.cjs";
import http from "node:http";
import {createInterface} from "node:readline";
test("local tab page relays to the Windows panel, allows one call and rejects unrelated origins",{skip:noHost,timeout:10000},async t=>{
  const exe="chrome/.local/FrogAudio.exe";
  const server=serve(exe,0);
  await once(server,"listening");
  t.after(()=>{server.closeAllConnections();server.close();});
  const origin="http://127.0.0.1:"+server.address().port;
  const request=(path,headers={},body)=>new Promise((resolve,reject)=>{
    const req=http.request(origin+path,{method:body?"POST":"GET",headers:{"Sec-Fetch-Site":"same-origin",...headers}},resolve);
    req.on("error",reject);
    req.end(body);
  });
  assert.equal((await request("/link",{Origin:"https://example.org"})).statusCode,403);
  assert.equal((await request("/link",{Origin:origin},"{}")).statusCode,403);
  assert.equal((await request("/link/1",{Accept:"text/event-stream"})).statusCode,403);
  for(const asset of ["/","/bridge.js","/meeting.js","/logic.js","/caller.css"]){
    const response=await request(asset);
    response.resume();
    assert.equal(response.statusCode,200);
  }
  const exeChild=spawn(exe,["--dry-run"],{windowsHide:true});
  t.after(()=>exeChild.kill());
  const frames=exeChild.stdout[Symbol.asyncIterator]();
  let data=Buffer.alloc(0);
  async function read(){
    while(data.length<4 || data.length<data.readUInt32LE()+4)data=Buffer.concat([data,(await frames.next()).value]);
    const n=data.readUInt32LE()+4;
    const msg=JSON.parse(data.subarray(4,n));
    data=data.subarray(n);
    return msg;
  }
  function send(msg){
    const b=Buffer.from(JSON.stringify(msg)),h=Buffer.alloc(4);
    h.writeUInt32LE(b.length);
    exeChild.stdin.write(Buffer.concat([h,b]));
  }
  send({type:"bridge",role:"chat"});
  assert.equal((await read()).type,"waiting");
  const response=await request("/link",{Accept:"text/event-stream"});
  assert.equal(response.statusCode,200);
  const lines=createInterface({input:response})[Symbol.asyncIterator]();
  async function event(){for(;;){const {value}=await lines.next();if(value.startsWith("data: "))return JSON.parse(value.slice(6));}}
  const {secret}=await event();
  assert.equal((await event()).type,"linked");
  assert.equal((await read()).type,"linked");
  // One call at a time: a second local page is refused.
  const second=await request("/link",{Accept:"text/event-stream"});
  second.resume();
  assert.equal(second.statusCode,409);
  send({type:"listen",token:"one"});
  assert.equal(JSON.parse((await event()).data).token,"one");
  const post=key=>request("/link",{Origin:origin,"X-Frog-Session":key},JSON.stringify({type:"caption",final:"sample"}));
  assert.equal((await post("incorrect")).statusCode,403);
  assert.equal((await post(secret)).statusCode,204);
  assert.equal(JSON.parse((await read()).data).final,"sample");
  response.destroy();
  assert.equal((await read()).type,"error");
});

test("local picker requires tab audio and keeps capture disabled until Start",async()=>{
  const code=await readFile("chrome/frog-caller-chrome/meeting.js","utf8");
  for(const surface of ["window","monitor","silent","browser"]){
    const video={enabled:true,getSettings:()=>({displaySurface:surface==="silent"?"browser":surface}),stop(){this.stopped=true;}};
    const audio={enabled:true,stop(){this.stopped=true;}};
    const stream={getTracks:()=>[audio,video],getVideoTracks:()=>[video],getAudioTracks:()=>surface==="silent"?[]:[audio]};
    const ctx={navigator:{mediaDevices:{getDisplayMedia:async opts=>{
      assert.equal(opts.systemAudio,"exclude");assert.equal(opts.surfaceSwitching,"exclude");return stream;
    }}},AudioContext:class{createAnalyser(){return {};}createMediaStreamSource(){return {connect(){}};}async resume(){}async close(){}},
      $:()=>({value:"1"}),session:null,turn:null,local:true};
    vm.runInNewContext(code.slice(code.indexOf("function pause()"),code.indexOf("function recognize(t)")),ctx);
    if(surface!=="browser")await assert.rejects(ctx.selectMeeting(),/Chrome Tab/);
    else {
      await ctx.selectMeeting();
      assert.ok(!audio.enabled && !video.enabled);
      audio.enabled=true;
      ctx.pause();
      assert.ok(!audio.enabled && !audio.stopped);
      ctx.stop();
    }
    assert.ok(audio.stopped && video.stopped);
  }
});
