import * as logic from '../chrome/frog-caller-chrome/logic.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import launcher from '../tools/chrome-audio/launch.cjs';
test('only the receiver uses a dedicated data directory',()=>{
  const url='https://app.begun.com/';
  assert.deepEqual(launcher.options('dir',url,false),['--new-window',url]);
  const args=launcher.options('dir',url,true);
  assert.match(args[0],/^--user-data-dir=.*SpeakingFrog.*CallChrome$/);
  assert.equal(args.at(-1),'--app='+url);
  const probe=launcher.options('dir','http://127.0.0.1:1234/receive',true);
  assert.equal(probe[0],args[0]);
  assert.equal(probe.at(-2),'--new-window');
});
test('two local pages and sample are available, no arbitrary file serving',async t=>{
  const opened=[];
  const server=launcher.serve((url,isolated)=>opened.push({url,isolated}));
  t.after(()=>server.close());
  await new Promise(resolve=>server.once('listening',resolve));
  assert.deepEqual(opened.map(x=>x.isolated),[false,true]);
  for(const {url} of opened){
    assert.equal(new URL(url).hostname,'127.0.0.1');
    assert.match(await (await fetch(url)).text(),/test.js/);
    assert.equal((await fetch(new URL('logic.js',url))).status,200);
    assert.equal((await fetch(new URL('test.js',url))).status,200);
    assert.equal((await fetch(new URL('launch.cjs',url))).status,404);
    assert.equal((await fetch(new URL('/',url))).status,404);
    const wav=await (await fetch(new URL('speech.wav',url))).arrayBuffer();
    assert.equal(Buffer.from(wav).toString('ascii',0,4),'RIFF');
  }
});
const source=fs.readFileSync(new URL('../tools/chrome-audio/test.js',import.meta.url),'utf8');
for(const [ratio,message] of [[1,/Speech level held/],[.00032,/strongly suppressed/],[.25,/Partial loss/],[null,/Too little speech/]]){
  test('receiver measures '+ratio+' and closes both tracks',async()=>{
    let now=0,tick,stopped=0,idx=0,closed=false;
    const elements={};
    const document={querySelector:q=>elements[q]??={}};
    const mediaDevices={enumerateDevices:async()=>[{kind:'audioinput',label:'CABLE Output (VB-Audio Virtual Cable)',deviceId:'cable'}],
    getUserMedia:async({audio})=>{
      assert.equal(audio.deviceId.exact,'cable');
      const track={stop(){stopped++},getSettings:()=>({deviceId:'cable',echoCancellation:audio.echoCancellation.exact})};
      return {getTracks:()=>[track],getAudioTracks:()=>[track]};
    }};
    class AudioContext{
      async resume(){} close(){closed=true}
      createMediaStreamSource(){return {connect(){}}}
      createAnalyser(){const processed=idx++===1;return {getFloatTimeDomainData:b=>b.fill(ratio===null?0:processed?.1*ratio:.1)}}
    }
    vm.runInNewContext(source.replace(/^import .*?;/m,""),{...logic,window:{},location:{pathname:'/receive'},navigator:{mediaDevices},document,AudioContext,Date:{now:()=>now},setInterval:fn=>tick=fn,clearInterval(){}});
    await elements['#start'].onclick();
    for(now=75;now<125000&&!closed;now+=75)tick();
    assert.match(elements.pre.textContent,message);
    assert.equal(stopped,2);assert.ok(closed);
  });
}
