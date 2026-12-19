import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { createTabBridge } from "../helper/lib/tab-bridge.js";

test("pairing is single use, isolates turns and never sends the full prompt", () => {
  let time = 100;
  const bridge = createTabBridge(() => time);
  const { owner, code } = bridge.start();
  assert.equal(bridge.exchange({action:"pair",code:"wrong"}), null);
  const {tab} = bridge.exchange({action:"pair",code});
  assert.equal(bridge.exchange({action:"pair",code}), null);
  assert.equal(bridge.sync({owner:tab}), null);
  bridge.sync({owner,id:"first",question:"Hi",prompt:"PRIVATE"});
  assert.equal(bridge.exchange({tab:owner}), null);
  assert.deepEqual(bridge.exchange({tab}), {id:"first",question:"Hi"});
  assert.deepEqual(bridge.exchange({tab}), {active:"first"});
  bridge.sync({owner,id:"second",question:"Next"});
  assert.equal(bridge.exchange({tab,action:"reply",id:"first",text:"stale"}),null);
  assert.equal(bridge.exchange({tab}).question,"Next");
  bridge.exchange({tab,action:"reply",id:"second",text:"Good"});
  assert.equal(bridge.sync({owner,id:"second"}).text,"Good");
  time += 16000;
  assert.equal(bridge.exchange({tab}),null);
});

test("disconnect and code expiration revoke access", () => {
  let time = 100;
  const bridge = createTabBridge(() => time);
  const first = bridge.start();
  time += 130000;
  assert.equal(bridge.exchange({action:"pair",code:first.code}),null);
  const {owner,code} = bridge.start();
  const {tab} = bridge.exchange({action:"pair",code});
  bridge.sync({owner,stop:true});
  assert.equal(bridge.exchange({tab}), null);
});

const script = await readFile(new URL("../frog-extension/tab.js",import.meta.url),"utf8");
for (const scenario of ["normal","draft","wrong turn","navigation","old resume","pending upload","hidden editor","delayed paste"]) {
  test("browser tab simulation: "+scenario, async () => {
    const bridge = createTabBridge();
    const {owner,code} = bridge.start();
    let listener, clicks = 0, polls = 0;
    const location = {pathname:"/c/test"};
    const users = [], answers = [];
    const form = {querySelector:q=>q.includes("composer-attachment") && scenario==="pending upload" ? {} : null};
    const box = {innerText:scenario==="draft"?"Unsent draft":"",focus(){},closest:q=>q==="form"?form:null,
      getClientRects:()=>[{}],dispatchEvent(e){
        if (scenario==="delayed paste") queueMicrotask(()=>{this.innerText=e.clipboardData.text;});
        else this.innerText=e.clipboardData.text;
        return false;
      }};
    const send = {click(){
      clicks++;
      users.push({innerText:scenario==="wrong turn"?"Unrelated":box.innerText,compareDocumentPosition:()=>4});
      answers.push({innerText:"Answer",closest:()=>null,querySelector:q=>q===".markdown"?null:{}});
    }};
    const runtime = {onMessage:{addListener:f=>listener=f},async sendMessage(body) {
      if (body.action === "poll" && ++polls > 9) return null;
      const result=bridge.exchange(body);
      if(body.action==="pair") bridge.sync({owner,id:"q1",question:"Hello"});
      if(scenario==="navigation" && polls===2) location.pathname="/c/other";
      return result;
    }};
    vm.runInNewContext(script,{chrome:{runtime},location,Node:{DOCUMENT_POSITION_FOLLOWING:4},
      document:{querySelector:q=>q==="#prompt-textarea"?(scenario==="hidden editor"?{hidden:true}:box):
        q.includes("send-button")?send:q.includes("file-thumbnail") && scenario==="old resume"?{}:null,
      querySelectorAll:q=>q.includes("ProseMirror")?[box]:q.includes("user")?users:answers},
      DataTransfer:class {setData(_,text){this.text=text;}},
      ClipboardEvent:class {constructor(_,data){Object.assign(this,data);}},setTimeout:queueMicrotask});
    await new Promise(resolve=>listener({code},{},resolve));
    await new Promise(resolve=>setImmediate(resolve));
    const status=bridge.sync({owner,id:"q1"});
    const success = ["normal","old resume","hidden editor","delayed paste"].includes(scenario);
    assert.equal(status.text, success?"Answer":undefined);
    assert.equal(clicks, success || scenario==="wrong turn"?1:0);
    if(scenario==="pending upload") assert.match(status.reason,/attachment/);
    if(scenario==="draft") assert.match(status.reason,/unsent draft/);
    if(scenario==="draft") assert.equal(box.innerText,"Unsent draft");
  });
}
