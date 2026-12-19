import {cableMic,cableOutputs,cableProblem} from "./logic.js";
const send=location.pathname.endsWith('/send');
const $=q=>document.querySelector(q);
const start=$('#start'),stop=$('#stop'),show=msg=>$('pre').textContent=msg;
$('h1').textContent=send?'2. Play from regular Chrome':'1. Listen in separate Chrome';
$('p').textContent=send?'Wait for the other window to say Ready. Play the sample once, then read the result in the other window.':'Start the meter here. Then switch to the regular Chrome test window and play the sample. No sign-in needed.';
start.textContent=send?'Play test phrase':'Start meter';
let current;
function finish(c,msg){
  if(current!==c)return;
  current=null;
  clearInterval(c.timer);
  c.player?.pause();
  c.tracks.forEach(t=>t.stop());
  c.ctx?.close();
  start.disabled=false;stop.disabled=true;show(msg);
}
stop.onclick=()=>finish(current,'Stopped.');
window.onpagehide=()=>{if(current)finish(current,'Closed.')};
start.onclick=async()=>{
  if(current)return;
  if(send&&!confirm('Is the call disconnected and Speaking Frog paused? The sample will play through VB-CABLE.'))return;
  const c=current={tracks:[]};
  start.disabled=true;stop.disabled=false;show('Checking VB-CABLE...');
  const md=navigator.mediaDevices;
  try{
    let devices=await md.enumerateDevices();
    if(!devices.some(d=>d.kind==='audioinput'&&d.label)){
      if(current!==c)return;
      const permit=await md.getUserMedia({audio:true});
      try{devices=await md.enumerateDevices()}finally{permit.getTracks().forEach(t=>t.stop())}
    }
    if(current!==c)return;
    const mic=cableMic(devices);
    const speaker=cableOutputs(devices)[0];
    if(send&&!speaker)throw Error(cableProblem(devices));
    if(!mic)throw Error('Enable CABLE Output and allow Chrome microphone access.');
    const ctx=c.ctx=new AudioContext({sinkId:send?speaker.deviceId:{type:'none'}});
    await ctx.resume();
    if(current!==c)return;
    if(send){
      if(ctx.sinkId!==speaker.deviceId)throw Error('Cable routing failed. No sample played.');
      const player=c.player=new Audio('speech.wav');
      ctx.createMediaElementSource(player).connect(ctx.destination);
      player.onended=()=>finish(c,'Sample finished. Check the separate Chrome window.');
      player.onerror=()=>finish(c,'Could not play sample. Restart the check.');
      show('Playing through '+speaker.label+'...');
      await player.play();return;
    }
    const probes=[];
    for(const enabled of [false,true]){
      const stream=await md.getUserMedia({audio:{deviceId:{exact:mic.deviceId},echoCancellation:{exact:enabled},noiseSuppression:false,autoGainControl:false}});
      if(current!==c){stream.getTracks().forEach(t=>t.stop());return}
      c.tracks.push(...stream.getTracks());
      const settings=stream.getAudioTracks()[0].getSettings();
      if(settings.deviceId!==mic.deviceId||settings.echoCancellation!==enabled)throw Error('Chrome could not apply the requested input settings.');
      const meter=ctx.createAnalyser();meter.fftSize=8192;
      ctx.createMediaStreamSource(stream).connect(meter);
      probes.push({meter,buf:new Float32Array(meter.fftSize),sum:0});
    }
    show('Ready. Play the phrase from the regular Chrome window now.');
    const startTime=Date.now();let first=0,frames=0;
    c.timer=setInterval(()=>{
      const now=Date.now();
      const energy=probes.map(({meter,buf})=>{
        meter.getFloatTimeDomainData(buf);let ss=0;
        for(const x of buf)ss+=x*x;
        return ss/buf.length;
      });
      if(energy[0]>.000025&&!first)first=now;
      if(first&&now-first>1000){
        if(energy[0]>.000025)frames++;
        probes.forEach((p,i)=>p.sum+=energy[i]);
        show('Measuring speech... '+frames+' active samples');
      }
      if(first&&now-first>11500||now-startTime>120000){
        if(frames<12)return finish(c,'Too little speech detected. Keep this window visible and retry.');
        const delta=10*Math.log10(Math.max(1e-14,probes[1].sum)/probes[0].sum);
        finish(c,'Echo cancellation compared with raw cable audio: '+delta.toFixed(1)+' dB.\n'+(delta>=-6?'Speech level held. Use Begun Chrome.cmd for the separate browser.':delta<-20?'Speech was strongly suppressed. Separation did not fix it.':'Partial loss. Repeat before relying on this setup.')+'\nThis measures local levels only.');
      }
    },75);
  }catch(e){finish(c,e.message)}
};
