// Turns the PCM frames from the Windows helper back into live audio.
const START=4096, LIMIT=24000;
class FrogListen extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frames=[];
    this.offset=this.total=this.waited=0;
    this.port.onmessage=({data})=>{
      this.frames.push(data);
      this.total+=data.length;
      // Stay close to live after a stall.
      while (this.total>LIMIT && this.frames.length>1) {
        this.total-=this.frames.shift().length-this.offset;
        this.offset=0;
      }
    };
  }
  process(inputs,[[out]]) {
    if (!this.playing) {
      // A small reserve hides delivery jitter. A short last sound does not wait for more.
      this.waited=this.total?this.waited+1:0;
      if (this.total<START && this.waited<40) return true;
      this.playing=true;
    }
    for (let i=0;i<out.length;i++) {
      const frame=this.frames[0];
      if (!frame) { this.playing=false; this.waited=0; break; }
      out[i]=frame[this.offset++]/32768;
      this.total--;
      if (this.offset===frame.length) { this.frames.shift(); this.offset=0; }
    }
    return true;
  }
}
registerProcessor("frog-listen",FrogListen);
