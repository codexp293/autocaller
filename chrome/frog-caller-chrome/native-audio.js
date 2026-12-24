import {disconnectPort} from "./bridge.js";
// Everything playing on this computer, as a stream that speech recognition can use.
export class ComputerAudio {
  constructor(onError) { this.onError=onError; }
  async open(ctx) {
    await ctx.audioWorklet.addModule("listen.js");
    if (this.closed) throw Error("Listening stopped.");
    const node=this.node=new AudioWorkletNode(ctx,"frog-listen",{numberOfInputs:0,outputChannelCount:[1]});
    const output=ctx.createMediaStreamDestination();
    node.connect(output);
    await new Promise((resolve,reject)=>{
      this.reject=reject;
      this.timer=setTimeout(()=>this.fail(Error("Windows did not start capturing computer audio.")),8000);
      const port=this.port=chrome.runtime.connectNative("com.speakingfrog.audio");
      port.onDisconnect.addListener(()=>{
        const reason=chrome.runtime.lastError?.message;
        this.fail(Error("Windows audio helper unavailable or disconnected. Run Install Speaking Frog.bat from this package and reload Frog. "+(reason||"")));
      });
      port.onMessage.addListener(m=>{
        if (this.closed) return;
        if (m.type==="audio") {
          const bytes=Uint8Array.from(atob(m.data),c=>c.charCodeAt(0));
          node.port.postMessage(new Int16Array(bytes.buffer));
        } else if (m.type==="listening") {
          clearTimeout(this.timer);
          this.reject=null;
          resolve();
        } else if (m.type==="error") {
          this.fail(Error(/unexpected audio command/i.test(m.message)?
            "Update the Windows helper with Install Speaking Frog.bat from this package.":m.message));
        }
      });
      port.postMessage({type:"listen"});
    });
    return output.stream;
  }
  fail(error) {
    if (this.closed) return;
    const reject=this.reject;
    this.reject=null;
    this.close();
    if (reject) reject(error);
    else this.onError(error);
  }
  close() {
    if (this.closed) return;
    this.closed=true;
    clearTimeout(this.timer);
    this.reject?.(Error("Listening stopped."));
    this.node?.disconnect();
    disconnectPort(this.port);
  }
}
export class NativeAudio {
  constructor(onError,onMonitorLost) {
    this.onError=onError;
    this.onMonitorLost=onMonitorLost;
    this.pending=0;
  }
  static async inspect() {
    const audio=new NativeAudio(()=>{});
    try {
      audio.connect();
      return (await audio.request({type:"inspect"},"devices")).state;
    } finally { audio.close(); }
  }
  static async pin(code,on) {
    const audio=new NativeAudio(()=>{});
    try {
      audio.connect();
      return (await audio.request({type:"pin",code,on:on?"1":"0"},"pinned")).done;
    } finally { audio.close(); }
  }
  static async availability() {
    const audio=new NativeAudio(()=>{});
    try {
      audio.connect();
      return (await audio.request({type:"availability"},"availability")).busy;
    } finally { audio.close(); }
  }
  connect() {
    const port=this.port=chrome.runtime.connectNative("com.speakingfrog.audio");
    port.onDisconnect.addListener(()=>{
      const reason=chrome.runtime.lastError?.message;
      this.fail(Error("Windows audio helper unavailable or disconnected. Run Install Speaking Frog Audio.cmd from this package and reload Frog. "+(reason||"")));
    });
    port.onMessage.addListener(m=>{
      if (this.closed) return;
      if (m.type==="error") return this.fail(Error(m.message));
      if (m.type==="queued") {
        this.pending--;
        if (this.monitor && !m.monitor) this.dropMonitor();
      } else if (m.type===this.expected) {
        clearTimeout(this.timer);
        this.expected=null;
        this.resolve(m);
      }
    });
  }
  async open(sink,monitor) {
    this.connect();
    const response=await this.request({type:"open",cable:sink.label,monitor:monitor?.label||""},"ready");
    if (response.routing!==2) {
      this.close();
      throw Error("Update the Windows helper with Install Speaking Frog.bat from this package.");
    }
    this.monitor=response.monitor;
    return this.monitor;
  }
  request(message,expected) {
    return new Promise((resolve,reject)=>{
      this.expected=expected;
      this.resolve=resolve;
      this.reject=reject;
      this.timer=setTimeout(()=>this.fail(Error("Windows audio timed out.")),5000);
      this.port.postMessage(message);
    });
  }
  async attach(ctx,source) {
    await ctx.audioWorklet.addModule("pcm.js");
    if (this.closed) return;
    const node=this.node=new AudioWorkletNode(ctx,"frog-pcm",{channelCount:1,channelCountMode:"explicit"});
    node.onprocessorerror=()=>this.fail(Error("Speech conversion stopped."));
    node.port.onmessage=({data})=>{
      if (this.closed) return;
      if (data===null) {
        clearTimeout(this.timer);
        if (!this.sent) return this.fail(Error("No speech frames reached Windows."));
        this.request({type:"drain"},"drained").then(this.finish,e=>this.onError(e));
      } else this.write(data);
    };
    source.connect(node).connect(ctx.destination);
  }
  start() {
    this.sent=false;
    this.node.port.postMessage(true);
  }
  pause() { this.node?.port.postMessage("pause"); }
  finishTurn(callback) {
    this.finish=()=>{if (!this.closed) callback();};
    this.timer=setTimeout(()=>this.fail(Error("Speech conversion stalled.")),3000);
    this.node.port.postMessage(false);
  }
  write(frame) {
    if (this.closed) return;
    // A live voice drops a late frame rather than building up delay.
    if (this.solo && this.pending>8) return;
    if (++this.pending>32) return this.fail(Error("Windows audio fell behind."));
    this.sent=true;
    const data=btoa(String.fromCharCode(...new Uint8Array(frame.buffer,frame.byteOffset,frame.byteLength)));
    try { this.port.postMessage(this.solo?{type:"pcm",data,solo:"1"}:{type:"pcm",data}); }
    catch(e) { this.fail(e); }
  }
  dropMonitor() {
    this.monitor=false;
    this.port.postMessage({type:"drop"});
    this.onMonitorLost?.();
  }
  fail(error) {
    if (this.closed) return;
    const waiting=this.expected;
    this.close(error);
    if (!waiting) this.onError(error);
  }
  close(error=Error("Playback stopped.")) {
    if (this.closed) return;
    this.closed=true;
    clearTimeout(this.timer);
    if (this.expected) this.reject(error);
    this.node?.port.close();
    this.node?.disconnect();
    disconnectPort(this.port);
  }
}
