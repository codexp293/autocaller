import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {readFileSync,existsSync} from "node:fs";
import {spawn,spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {NativeAudio,ComputerAudio} from "../chrome/frog-caller-chrome/native-audio.js";
import {ownMic,cableName,cableMic,cableOutputs,preferredCable,cableProblem,routeError} from "../chrome/frog-caller-chrome/logic.js";

// Keep route locks apart from a live Frog session on this machine.
process.env.SPEAKINGFROG_TEST_NAMESPACE="NodeTest";
const cable="CABLE Input (VB-Audio Virtual Cable)";
const exe=fileURLToPath(new URL("../chrome/.local/FrogAudio.exe",import.meta.url));
const skip=process.platform!=="win32" || !existsSync(exe);
const open={type:"open",cable,monitor:""};
// Voicemeeter routes were only needed for simultaneous calls.
const b1="Voicemeeter Input (VB-Audio Voicemeeter VAIO)";
const b2="Voicemeeter AUX Input (VB-Audio Voicemeeter VAIO)";
const supported=[cable,"CABLE Input (2- VB-Audio Virtual Cable)",
  "Speakers (2- VB-Audio Virtual Cable)","CABLE In 16 Ch (2- VB-Audio Virtual Cable)",
  "CABLE In 16ch (VB-Audio Virtual Cable)","Speakers (123- VB-Audio Virtual Cable)",
  "cable in 16 ch (42- vb-audio virtual cable)"];
const rejected=["Speakers","CABLE Input","Speakers (2- High Definition Audio Device)",
  "Headphones (2- VB-Audio Virtual Cable)","CABLE Output (VB-Audio Virtual Cable)",
  "CABLE Input (VB-Audio Other)","Speakers (2- VB-Audio Virtual Cable A)",
  "CABLE Input (VB-Audio Virtual Cable) extra","Default - "+cable,"Communications - "+cable,
  "CABLE In 16 Ch (X- VB-Audio Virtual Cable)","Other (VB-Audio Virtual Cable)",
  "Voicemeeter Out B1 (VB-Audio Voicemeeter VAIO)","Voicemeeter Input (Other)","Voicemeeter VAIO3 Input (VB-Audio Voicemeeter VAIO)",
  b1,b2,"Voicemeeter Input (2- VB-Audio Voicemeeter VAIO)"];
test("only explicit VB-Audio playback endpoints are selectable and feedback is blocked",()=>{
  const output=(label,deviceId)=>({label,deviceId,kind:"audiooutput"});
  const mic={label:"CABLE Output (22- VB-Audio Virtual Cable)",kind:"audioinput",deviceId:"mic"};
  for(const label of supported){
    assert.ok(cableName(label),label);
    assert.match(routeError(mic.label,"id",false,[output(label,"id")]),/own replies/);
  }
  for(const label of rejected){
    assert.equal(cableName(label),false,label);
    assert.ok(routeError("share","id",false,[output(label,"id")]));
  }
  const standard=output(supported[2],"stereo"),multi=output(supported[3],"multi");
  const devices=[mic,multi,output(cable,"default"),output(cable,"communications"),
    {...output(cable,"input"),kind:"audioinput"},standard,output(rejected[2],"physical")];
  assert.equal(cableMic(devices),mic);
  const choices=cableOutputs(devices);
  assert.deepEqual(choices,[standard,multi]);
  assert.equal(preferredCable(choices,{output:"missing"}),undefined);
  assert.equal(preferredCable(choices,{output:"stereo",outputLabel:b1}),undefined);
  assert.equal(preferredCable(choices,{output:"multi"}),multi);
  assert.equal(preferredCable(choices,{output:"old",outputLabel:multi.label}),multi);
  assert.equal(preferredCable([multi]),multi);
  assert.equal(preferredCable([]),undefined);
  assert.match(cableProblem([]),/microphone access/);
  assert.match(cableProblem([mic]),/disabled or disconnected/);
  assert.match(cableProblem([output("Speakers","id")],"absent"),/not installed/);
  assert.match(cableProblem([output(rejected[6],"id")]),/Unsupported/);
});
test("native helper enforces full labels before resolving unique WinMM prefixes",{skip},()=>{
  const match=(label,...names)=>spawnSync(exe,["--match",label,...names],{encoding:"utf8",timeout:5000});
  for(const label of supported){
    assert.equal(run([{...open,cable:label}]).status,0,label);
    const name=label.slice(0,31);
    const result=match(label,"Speakers",name);
    assert.equal(result.status,0,result.stderr);
    assert.equal(result.stdout.trim(),"1");
  }
  for(const label of rejected) assert.equal(run([{...open,cable:label}]).status,1,label);
  const prefix=cable.slice(0,31);
  assert.match(match(cable,prefix,prefix).stderr,/Ambiguous/);
  assert.match(match(cable,prefix.slice(0,30)).stderr,/disconnected/);
  assert.match(match(cable+" unrelated",prefix).stderr,/Unsupported/);
  assert.match(match(supported[2],"Speakers").stderr,/disconnected/);
});
function run(messages) {
  const input=Buffer.concat(messages.flatMap(m=>{
    const data=Buffer.from(JSON.stringify(m)),size=Buffer.alloc(4);
    size.writeUInt32LE(data.length);
    return [size,data];
  }));
  const result=spawnSync(exe,["--dry-run"],{input,timeout:5000});
  assert.ifError(result.error);
  const replies=[];
  for(let b=result.stdout;b.length;){
    const end=b.readUInt32LE()+4;
    replies.push(JSON.parse(b.subarray(4,end)));
    b=b.subarray(end);
  }
  return {status:result.status,replies};
}

test("worklet and native port preserve samples and wait for the Windows drain",async t=>{
  let Processor,processor,receive,disconnect,finished=false,failed;
  const messages=[];
  vm.runInNewContext(readFileSync(new URL("../chrome/frog-caller-chrome/pcm.js",import.meta.url),"utf8"),{
    AudioWorkletProcessor:class{port={};},
    registerProcessor(name,cls){assert.equal(name,"frog-pcm");Processor=cls;}
  });
  globalThis.AudioWorkletNode=class {
    constructor(){
      processor=new Processor();
      this.port={postMessage:data=>processor.port.onmessage({data}),close(){}};
      processor.port.postMessage=data=>this.port.onmessage({data:structuredClone(data)});
    }
    connect(){}
    disconnect(){}
  };
  const port={
    onMessage:{addListener(fn){receive=fn;}},
    onDisconnect:{addListener(fn){disconnect=fn;}},
    postMessage(m){messages.push(m);}, disconnect(){}
  };
  globalThis.chrome={runtime:{connectNative(name){assert.equal(name,"com.speakingfrog.audio");return port;}}};
  t.after(()=>{delete globalThis.chrome;delete globalThis.AudioWorkletNode;});
  const audio=new NativeAudio(e=>failed=e);
  const ready=audio.open({label:cable});
  receive({type:"ready",monitor:false,routing:2});
  await ready;
  await audio.attach({audioWorklet:{async addModule(p){assert.equal(p,"pcm.js");}}},{connect:n=>n});
  const block=new Float32Array(128).fill(.5);
  processor.process([[block]]);
  assert.deepEqual(messages,[open]);
  audio.start();
  for(let i=0;i<17;i++)processor.process([[block]]);
  audio.finishTurn(()=>finished=true);
  assert.deepEqual(messages.map(m=>m.type),["open","pcm","pcm","drain"]);
  const data=Buffer.concat(messages.slice(1,3).map(m=>Buffer.from(m.data,"base64")));
  assert.equal(data.length,17*128*2);
  for(let i=0;i<data.length;i+=2)assert.equal(data.readInt16LE(i),16384);
  assert.equal(finished,false);
  if (!skip) {
    const {replies,status}=run(messages);
    assert.equal(status,0);
    assert.deepEqual(replies.slice(1,3).map(m=>m.samples),[2048,128]);
    replies.slice(1).forEach(receive);
  } else receive({type:"drained"});
  await Promise.resolve();
  assert.equal(finished,true);
  disconnect();
  assert.match(failed.message,/disconnected/);
});

test("computer audio plays captured frames in order, stays live and reports a lost helper",async t=>{
  let Processor,receive,disconnect,failed,sent=[];
  vm.runInNewContext(readFileSync(new URL("../chrome/frog-caller-chrome/listen.js",import.meta.url),"utf8"),{
    AudioWorkletProcessor:class{port={};},
    registerProcessor(name,cls){assert.equal(name,"frog-listen");Processor=cls;}
  });
  const processor=new Processor();
  globalThis.AudioWorkletNode=class {
    port={postMessage:data=>processor.port.onmessage({data})};
    connect(){} disconnect(){this.gone=true;}
  };
  const port={onMessage:{addListener:f=>receive=f},onDisconnect:{addListener:f=>disconnect=f},postMessage:m=>sent.push(m),disconnect(){}};
  globalThis.chrome={runtime:{connectNative:()=>port}};
  t.after(()=>{delete globalThis.chrome;delete globalThis.AudioWorkletNode;});
  const ctx={audioWorklet:{async addModule(p){assert.equal(p,"listen.js");}},createMediaStreamDestination:()=>({stream:"live"})};
  const audio=new ComputerAudio(e=>failed=e);
  const opened=audio.open(ctx);
  await new Promise(r=>setImmediate(r));
  assert.deepEqual(sent,[{type:"listen"}]);
  receive({type:"listening"});
  assert.equal(await opened,"live");
  const block=()=>{const out=new Float32Array(128);processor.process([],[[out]]);return out;};
  const frame=(value,length=2048)=>receive({type:"audio",data:Buffer.from(new Int16Array(length).fill(value).buffer).toString("base64")});
  assert.equal(block()[0],0);
  frame(8192);
  assert.equal(block()[0],0,"waits for a small reserve");
  frame(16384);
  const heard=Array.from({length:32},()=>[...block()]).flat();
  assert.ok(heard.slice(0,2048).every(v=>v===.25) && heard.slice(2048).every(v=>v===.5));
  assert.equal(block()[0],0);
  // The end of a short sound is not held back until the next one.
  frame(8192,100);
  assert.ok(Array.from({length:45},()=>block()[0]).includes(.25));
  for(let i=0;i<40;i++) frame(i);
  assert.ok(processor.total<=24000);
  disconnect();
  assert.match(failed.message,/disconnected/);
  const old=new ComputerAudio(()=>{});
  const rejected=assert.rejects(old.open(ctx),/Install Speaking Frog/);
  await new Promise(r=>setImmediate(r));
  receive({type:"error",message:"Unexpected audio command."});
  await rejected;
});

test("the user's own voice uses a real microphone, stays live and is marked for the meeting only",{skip},()=>{
  const mic=(label,deviceId,groupId)=>({kind:"audioinput",label,deviceId,groupId});
  const loop=mic("CABLE Output (VB-Audio Virtual Cable)","loop","v"),usb=mic("Microphone (USB)","usb","u"),built=mic("Microphone (Realtek)","in","b");
  assert.equal(ownMic([mic("Default - CABLE Output (VB-Audio Virtual Cable)","default","v"),loop,built,usb]),built);
  assert.equal(ownMic([mic("Default - Microphone (USB)","default","u"),loop,built,usb]),usb);
  assert.equal(ownMic([loop]),undefined);
  const sent=[],audio=new NativeAudio(()=>assert.fail());
  audio.port={postMessage:m=>sent.push(m)};
  audio.solo=true;
  for(let i=0;i<20;i++)audio.write(new Int16Array([1,2]));
  assert.equal(sent.length,9,"late frames are dropped instead of adding delay");
  audio.solo=false;
  audio.write(new Int16Array([3]));
  assert.deepEqual(sent.map(m=>m.solo),[...Array(9).fill("1"),undefined]);
  const {status,replies}=run([open,...sent,{type:"drain"}]);
  assert.equal(status,0);
  assert.equal(replies[0].routing,2);
  assert.equal(replies.filter(m=>m.type==="queued").length,10);
});

test("Windows host starts and ends computer audio capture with the Chrome connection",{skip},()=>{
  const {status,replies}=run([{type:"listen"}]);
  assert.equal(status,0);
  assert.ok(replies.length<=1 && replies.every(m=>m.type==="listening"));
});

test("a second host process cannot take VB-CABLE until the first disconnects",{skip,timeout:15000},async t=>{
  const hold=async label=>{
    const child=spawn(exe,["--dry-run"],{windowsHide:true});
    t.after(()=>child.stdin.end());
    const body=Buffer.from(JSON.stringify({...open,cable:label}));
    const header=Buffer.alloc(4);
    header.writeUInt32LE(body.length);
    child.stdin.write(Buffer.concat([header,body]));
    const message=await new Promise((resolve,reject)=>{
      let buf=Buffer.alloc(0);
      child.on("error",reject);
      child.once("exit",()=>reject(Error("Host exited before ready")));
      child.stdout.on("data",chunk=>{
        buf=Buffer.concat([buf,chunk]);
        if(buf.length>=4 && buf.length>=4+buf.readUInt32LE())resolve(JSON.parse(buf.subarray(4)));
      });
    });
    assert.equal(message.type,"ready",message.message);
    return ()=>new Promise(resolve=>{child.once("exit",resolve);child.stdin.end();});
  };
  assert.deepEqual(run([{type:"availability"}]).replies[0].busy,[]);
  const release=await hold(cable);
  assert.deepEqual(run([{type:"availability"}]).replies[0].busy,["VB-CABLE"]);
  assert.match(run([open]).replies[0].message,/in use/);
  assert.match(run([{...open,cable:supported[3]}]).replies[0].message,/in use/);
  await release();
  assert.deepEqual(run([{type:"availability"}]).replies[0].busy,[]);
  assert.equal(run([open]).status,0);
  assert.equal(run([{...open,cable:b1}]).status,1);
});

test("Windows host refuses a physical speech output, malformed frames and out-of-order playback",{skip},()=>{
  for(const messages of [[{...open,cable:"Speakers"}],[open,{type:"pcm",data:"AA=="}],[{type:"drain"}]]){
    const {status,replies}=run(messages);
    assert.equal(status,1);
    assert.equal(replies.at(-1).type,"error");
  }
});
