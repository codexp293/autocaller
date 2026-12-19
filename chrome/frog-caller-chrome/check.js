import {cableMic,cableOutputs,preferredCable,cableProblem} from "./logic.js";

const md=navigator.mediaDevices, el=id=>document.getElementById(id), show=s=>el('msg').textContent=s;
let mic,speaker,streams=[],ctx,timer,a;
function stopAll(){
 clearInterval(timer);a?.pause();a=null;streams.forEach(s=>s.getTracks().forEach(t=>t.stop()));streams=[];ctx?.close();ctx=null;
 el('receive').disabled=!mic;el('play').disabled=!mic||!speaker;el('stop').disabled=true;el('prepare').disabled=false;
}
el('stop').onclick=stopAll;window.onpagehide=stopAll;
el('prepare').onclick=async()=>{
 try{
 let list=await md.enumerateDevices();
 if(!list.some(d=>d.kind==='audioinput'&&d.label)){
 const tmp=await md.getUserMedia({audio:true});try{list=await md.enumerateDevices()}finally{tmp.getTracks().forEach(t=>t.stop())}
 }
 mic=cableMic(list)?.deviceId;
 const selected=preferredCable(cableOutputs(list),JSON.parse(localStorage.getItem("routing")||"{}"));
 speaker=selected?.deviceId;
 stopAll();show(!speaker?cableProblem(list):!mic?'Enable CABLE Output in Windows.':'Playback via '+selected.label);
 }catch(e){show(e.message)}
};
async function run(send){
 try{
 for(const id of ['prepare','receive','play'])el(id).disabled=true;
 ctx=new AudioContext({sinkId:send?speaker:{type:'none'}});
 await ctx.resume();
 if(send && ctx.sinkId!==speaker)throw Error('Incorrect playback sink');
 let meters=[];
 for(const [name,echo,other] of [['Raw',false,false],['Echo only',true,false],['All processing',true,true]]){
 const s=await md.getUserMedia({audio:{deviceId:{exact:mic},echoCancellation:echo,autoGainControl:other,noiseSuppression:other}});
 streams.push(s);
 const settings=s.getAudioTracks()[0].getSettings();
 if(settings.deviceId!==mic||settings.echoCancellation!==echo)throw Error('Unexpected device or echo setting');
 const m=ctx.createAnalyser();m.fftSize=8192;ctx.createMediaStreamSource(s).connect(m);
 meters.push({m,name,buf:new Float32Array(m.fftSize),sum:0,tail:0});
 }
 el('stop').disabled=false;
 let frames=0,start=Date.now();
 function report(done){
 const db=(x,y)=> (10*Math.log10(Math.max(x,1e-14)/Math.max(y,1e-14))).toFixed(1);
 if (done && frames<11) {show('Too little cable audio to compare.');return;}
 show((done?'Finished':'Measuring')+' / speech frames '+frames+'\n'+meters.map(p=>p.name+': '+db(p.sum,frames||1)+' dBFS, after onset '+db(p.tail,meters[0].tail)+' dB vs raw').join('\n'));
 }
 timer=setInterval(()=>{
 const power=meters.map(p=>{p.m.getFloatTimeDomainData(p.buf);let total=0;for(const x of p.buf)total+=x*x;return total/p.buf.length});
 if(power[0]>.000025){
 frames++;meters.forEach((p,i)=>{p.sum+=power[i];if(frames>10)p.tail+=power[i]});
 }
 const finish=Date.now()-start>180000||send&&a?.ended;
 report(finish);if(finish)stopAll();
 },75);
 if(send){a=new Audio('speech.wav');ctx.createMediaElementSource(a).connect(ctx.destination);await a.play()}
 }catch(e){show(e.message);stopAll()}
}
el('play').onclick=()=>run(true);el('receive').onclick=()=>run(false);
