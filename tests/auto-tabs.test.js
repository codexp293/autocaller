import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import fs from "node:fs";
import path from "node:path";
import {spawn} from "node:child_process";
import {once} from "node:events";
import net from "node:net";

test("one native connection across Frog clicks, retry after disconnect",async()=>{
  let click,disconnected,started=0;
  const chrome={action:{onClicked:{addListener:f=>click=f}},windows:{getAll:async()=>[],create:async()=>{}},
    runtime:{getURL:f=>"chrome-extension://frog/"+f,connectNative:name=>{
      assert.equal(name,"com.speakingfrog.tabs");
      return {onMessage:{addListener(){}},onDisconnect:{addListener:f=>disconnected=f},postMessage:m=>{assert.equal(m.type,"start");started++;}};
    }}};
  vm.runInNewContext(fs.readFileSync("chrome/frog-caller-chrome/launch.js","utf8"),{chrome,URL});
  const tab={id:5,url:"https://chatgpt.com/c/chat"};
  await Promise.all([click(tab),click(tab)]);
  assert.equal(started,1);
  disconnected();
  await click(tab);
  assert.equal(started,2);
});
test("managed launcher starts, reuses and releases an isolated local server",{skip:process.platform!=="win32",timeout:14000},async t=>{
  const built=fs.existsSync("chrome/.local")?fs.readdirSync("chrome/.local"):[];
  const exe=built.filter(f=>/^FrogTabs-.*\.exe$/.test(f)).map(f=>path.resolve("chrome/.local",f)).find(f=>JSON.parse(fs.readFileSync(f+".json")).script===path.resolve("chrome/windows-audio/local-tabs.cjs"));
  if(!exe)return t.skip("Build with npm run build:audio first");
  const dir=fs.mkdtempSync(path.resolve("chrome/.local","auto-test-"));
  const launcher=path.join(dir,"test.exe"),script=path.join(dir,"local-tabs.cjs");
  const origin="chrome-extension://test/";
  const socket=net.createServer().listen(0,"127.0.0.1");
  await once(socket,"listening");
  const port=socket.address().port;
  socket.close();
  fs.copyFileSync(exe,launcher);
  fs.writeFileSync(launcher+".json",JSON.stringify({node:process.execPath,script,origin}));
  fs.writeFileSync(script,fs.readFileSync("chrome/windows-audio/local-tabs.cjs","utf8").replaceAll("48937",String(port)).replace('path.join(__dirname,"..","frog-caller-chrome")',JSON.stringify(path.resolve("chrome/frog-caller-chrome"))));
  const audioDir=path.join(dir,"SpeakingFrog","AudioHost");
  fs.mkdirSync(audioDir,{recursive:true});
  const fake=path.join(audioDir,"FrogAudio-0123456789abcdef.exe");
  fs.writeFileSync(fake,"");
  fs.writeFileSync(path.join(audioDir,"com.speakingfrog.audio.json"),JSON.stringify({path:fake}));
  async function start(expected){
    const p=spawn(launcher,[origin],{env:{...process.env,LOCALAPPDATA:dir},windowsHide:true});
    t.after(()=>p.kill());
    const done=once(p,"exit");
    const h=Buffer.alloc(4),body=Buffer.from(JSON.stringify({type:"start"}));
    h.writeUInt32LE(body.length);
    p.stdin.write(Buffer.concat([h,body]));
    let data=Buffer.alloc(0);
    for await (const chunk of p.stdout.iterator({destroyOnReturn:false})){
      data=Buffer.concat([data,chunk]);
      if(data.length>=4 && data.length>=4+data.readUInt32LE())break;
    }
    assert.equal(JSON.parse(data.subarray(4)).type,expected);
    return {p,done};
  }
  const first=await start("ready");
  const second=await start("existing");
  await second.done;
  const url="http://127.0.0.1:"+port+"/";
  assert.equal((await fetch(url)).status,200);
  first.p.stdin.end();
  await first.done;
  await assert.rejects(fetch(url));
  // Both launchers have exited, so Windows has released test.exe.
  fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200});
});
