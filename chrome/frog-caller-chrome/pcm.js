// The output of this processor stays silent. Only the native host renders speech.
class FrogPCM extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frame=new Int16Array(2048);
    this.used=0;
    this.port.onmessage=({data})=>{
      this.active=data===true;
      // Pausing discards what is left. Finishing a reply sends it and reports the end.
      if (data==="pause") { this.used=0; return; }
      if (!data) {
        if (this.used) this.port.postMessage(this.frame.slice(0,this.used));
        this.used=0;
        this.port.postMessage(null);
      }
    };
  }
  process([channels]) {
    if (!this.active || !channels.length) return true;
    const mono=channels[0];
    for (let i=0;i<mono.length;i++) {
      this.frame[this.used++]=Math.round(Math.max(-1,Math.min(1,mono[i]))*32767);
      if (this.used===this.frame.length) {
        this.port.postMessage(this.frame);
        this.used=0;
      }
    }
    return true;
  }
}
registerProcessor("frog-pcm",FrogPCM);
