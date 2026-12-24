import test from "node:test";
import assert from "node:assert/strict";
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {tmpdir} from "node:os";
import path from "node:path";
import {pathToFileURL} from "node:url";

// Runs the real page reader in headless Chrome against a copy of ChatGPT's December 2026 layout:
// no headings or role attributes, Edit buttons hidden until hover, the message box outside <main>.
const chromeExe=["ProgramFiles","ProgramFiles(x86)","LOCALAPPDATA"].map(k=>process.env[k] && path.join(process.env[k],"Google/Chrome/Application/chrome.exe")).find(f=>f && existsSync(f));
const reader=process.env.FROG_CHAT_JS || new URL("../chrome/frog-caller-chrome/chat.js",import.meta.url);

function page(scenario) {
  const main=document.querySelector("main"),box=document.querySelector("#prompt-textarea"),send=document.querySelector("#send");
  const played=[],out=[];
  let receive,turn=0;
  const div=(html,parent=main)=>{const d=document.createElement("div");d.innerHTML=html;parent.append(d);return d;};
  const user=(text,edit=true)=>div("<div class=bubble><p></p></div><div style='visibility:hidden'><button aria-label='Copy message'></button>"+
    (edit?"<button aria-label='Edit message' style='display:none'></button>":"")+"</div>").querySelector("p").textContent=text;
  function answer(html,name) {
    const d=div("<div class=text>"+html+"</div><div><button aria-label='Copy response'>c</button><button aria-label='Read aloud'>r</button></div>");
    d.querySelector("[aria-label='Read aloud']").onclick=()=>played.push(name);
    return d;
  }
  const question=scenario==="repeated"?"Welcome back Michael":"Tell me about C++ (briefly)?";
  user("Welcome back Michael");
  let old=answer("<p>Old reply.</p>","old");
  const later={slow:25000}[scenario] || 500;
  send.onclick=()=>{
    if (scenario==="not sent") return;
    setTimeout(()=>{
      const text=box.innerText;
      box.innerText="";
      if (scenario==="wrong") return user("Something else");
      user(text,scenario==="normal" || scenario==="slow");
      if (["no edit","repeated","redrawn"].includes(scenario)) main.lastElementChild.querySelectorAll("button").forEach(b=>b.remove());
      if (scenario==="redrawn") { const copy=old.cloneNode(true);copy.querySelector("[aria-label='Read aloud']").onclick=()=>played.push("old");old.replaceWith(copy); }
      setTimeout(()=>answer("<p>First part.</p><p>Second part.</p>","new"),4000);
    },later);
  };
  const finish=()=>{document.querySelector("#result").textContent=JSON.stringify({out:out.at(-1),played});};
  window.chrome={runtime:{id:"frog",onConnect:{addListener(connect){
    setTimeout(async()=>{
      connect({name:"frog-caller",sender:{id:"frog"},onDisconnect:{addListener(){}},onMessage:{addListener:f=>receive=f},postMessage:m=>out.push(m)});
      await receive({type:"check",path:location.pathname});
      await receive({type:"question",turn:++turn,question,silent:scenario==="silent"});
      if (out.at(-1).type==="answer") {
        const reply=out.at(-1);
        await receive({type:"speak",turn});
        if (out.at(-1)!==reply) return finish();
      }
      finish();
    },0);
  }}}};
}

async function run(scenario) {
  const dir=mkdtempSync(path.join(tmpdir(),"frog-layout-"));
  try {
    const file=path.join(dir,"page.html");
    writeFileSync(file,`<!doctype html><meta charset="utf-8"><title>Test</title><main></main><form><div id="prompt-textarea" contenteditable="true"></div>
      <button type="button" id="send" aria-label="Send prompt">s</button></form><pre id="result"></pre>
      <script>(${page})(${JSON.stringify(scenario)})</script><script>${readFileSync(reader,"utf8").replace(/^\uFEFF/,"")}</script>`);
    const {stdout}=await promisify(execFile)(chromeExe,["--headless","--disable-gpu","--no-first-run","--user-data-dir="+path.join(dir,"profile"),
      "--virtual-time-budget=120000","--dump-dom",pathToFileURL(file).href],{timeout:40000,maxBuffer:1e7});
    const text=/<pre id="result">([^]*?)<\/pre>/.exec(stdout)?.[1];
    assert.ok(text,"no result from the page");
    return JSON.parse(text.replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/&amp;/g,"&"));
  } finally { rmSync(dir,{recursive:true,force:true,maxRetries:10,retryDelay:200}); }
}

for (const scenario of ["normal","no edit","repeated","redrawn","slow"])
  test("ChatGPT layout: "+scenario+" question is confirmed and only its reply is read",{skip:!chromeExe,concurrency:true},async()=>{
    const {out,played}=await run(scenario);
    assert.equal(out.type,"answer",out.reason);
    assert.equal(out.text.replace(/\s+/g," "),"First part. Second part.");
    assert.deepEqual(played,["new"]);
  });
test("ChatGPT layout: an answer the user speaks is returned without playing it",{skip:!chromeExe},async()=>{
  const {out,played}=await run("silent");
  assert.equal(out.type,"answer",out.reason);
  assert.equal(out.text.replace(/\s+/g," "),"First part. Second part.");
  assert.deepEqual(played,[]);
});
test("ChatGPT layout: an unsent or different message is reported and nothing is read",{skip:!chromeExe},async()=>{
  const [unsent,wrong]=await Promise.all([run("not sent"),run("wrong")]);
  assert.match(unsent.out.reason,/Could not confirm.*box full/);
  assert.match(wrong.out.reason,/different message/);
  assert.deepEqual([unsent.played,wrong.played],[[],[]]);
});
