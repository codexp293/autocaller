// Keep the full label check in sync with Speaker.IsCable in AudioHost.cs.
const endpoint=/^(CABLE Input|Speakers|CABLE In 16 ?Ch|CABLE Output) \((?:[0-9]+- )?VB-Audio Virtual Cable\)$/i;
const explicit=d=>d.deviceId && !["default","communications"].includes(d.deviceId);
function rank(label) {
  const name=endpoint.exec(label)?.[1].toLowerCase();
  if (!name || name==="cable output") return -1;
  return name==="cable input" ? 0 : name==="speakers" ? 1 : 2;
}
export function cableName(label) { return rank(label)>=0; }
export function cableMic(devices) {
  return devices.find(d=>d.kind==="audioinput" && explicit(d) &&
    endpoint.exec(d.label)?.[1].toLowerCase()==="cable output");
}
// The user's real microphone. Windows may use CABLE Output as its default for a virtual machine.
export function ownMic(devices) {
  const real=devices.filter(d=>d.kind==="audioinput" && explicit(d) && !/cable|voicemeeter|virtual|stereo mix/i.test(d.label));
  const usual=devices.find(d=>d.kind==="audioinput" && d.deviceId==="default");
  return real.find(d=>usual?.groupId && d.groupId===usual.groupId) || real[0];
}
export function cableOutputs(devices) {
  return devices.filter(d=>d.kind==="audiooutput" && explicit(d) && cableName(d.label))
    .sort((a,b)=>rank(a.label)-rank(b.label));
}
export function preferredCable(choices,saved={}) {
  const exact=choices.find(d=>d.deviceId===saved.output);
  if (exact && (!saved.outputLabel || saved.outputLabel===exact.label)) return exact;
  const same=choices.filter(d=>d.label===saved.outputLabel);
  if (saved.output || saved.outputLabel) return same.length===1 ? same[0] : undefined;
  return choices[0];
}
export function cableProblem(devices,state) {
  if (!devices.some(d=>d.label && d.kind.startsWith("audio"))) return "Allow microphone access so Chrome can list audio devices, then refresh.";
  if (state==="unsupported" || devices.some(d=>d.kind==="audiooutput" && explicit(d) &&
      /VB-Audio Virtual Cable/i.test(d.label) && !cableName(d.label)))
    return "Unsupported VB-CABLE playback name. Check the Windows device name and refresh devices.";
  if (state==="active") return "Windows sees VB-CABLE. Allow Chrome audio access and refresh devices.";
  if (state==="inactive" || cableMic(devices))
    return "VB-CABLE playback is disabled or disconnected. Enable it in Windows and refresh devices.";
  if (state==="absent") return "VB-CABLE appears not installed. Check the Windows playback device list.";
  return "No VB-CABLE playback device detected. Check installation and enable the device in Windows.";
}

export function routeError(input, output, monitor, outputs) {
  if (!output || !outputs.some(o => o.deviceId === output)) return "Allow audio and choose a playback device first.";
  const speaker = outputs.find(o=>o.deviceId===output);
  if (!explicit(speaker) || !cableName(speaker.label)) return "Select a VB-CABLE playback device.";
  if (/\bcable\s+output\b|voicemeeter out/i.test(input))
    return "That microphone may carry your own replies. Choose Chrome Tab to hear the meeting.";
  if (monitor && (output === "default" || outputs.some(o=>o.deviceId==="default" && o.groupId && o.groupId===speaker.groupId)))
    return "Your monitor and speech output are the same. Choose headphones as Windows default or disable monitoring.";
  return "";
}

export function transcript(results) {
  const final = [], pending = [];
  for (const part of Array.from(results)) {
    const text = part[0]?.transcript?.trim();
    if (text) (part.isFinal ? final : pending).push(text);
  }
  return { final:final.join(" "), pending:pending.join(" ") };
}

export function playbackState(meter, now, rms) {
  if (rms > 0.001) meter.lastSound = now;
  if (!meter.lastSound && now - meter.start > 25000) return "silent";
  if (now - meter.start > 300000) return "timeout";
  if (meter.lastSound && now - meter.lastSound > 2100) return "ended";
  return "playing";
}
