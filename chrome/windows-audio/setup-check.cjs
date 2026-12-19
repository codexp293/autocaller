const fs = require("node:fs");
const path = require("node:path");
const {execFileSync} = require("node:child_process");
const build = process.argv.includes("--build");
const folder = path.resolve(__dirname, "../frog-caller-chrome");
const manifest = JSON.parse(fs.readFileSync(path.join(folder,"manifest.json"),"utf8").replace(/^\uFEFF/,""));
console.log("Speaking Frog "+manifest.version);
const host = "com.speakingfrog.audio";
let exe = path.resolve(__dirname,"../.local/FrogAudio.exe");
if (!build) {
  const file = path.join(process.env.LOCALAPPDATA,"SpeakingFrog","AudioHost",host+".json");
  const config = JSON.parse(fs.readFileSync(file,"utf8"));
  const key = "HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\"+host;
  const registered = execFileSync(path.join(process.env.SystemRoot,"System32","reg.exe"),
    ["query",key,"/ve","/f",file,"/d","/e"],{encoding:"utf8"});
  if (!registered.trim() || config.name!==host) throw Error("Chrome helper registration failed.");
  const tabs="com.speakingfrog.tabs";
  const tabFile=path.join(path.dirname(file),tabs+".json");
  const manifestTabs=JSON.parse(fs.readFileSync(tabFile,"utf8"));
  const launch=JSON.parse(fs.readFileSync(manifestTabs.path+".json","utf8"));
  execFileSync(path.join(process.env.SystemRoot,"System32","reg.exe"),
    ["query","HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\"+tabs,"/ve","/f",tabFile,"/d","/e"]);
  if(manifestTabs.name!==tabs || launch.origin!==config.allowed_origins[0] ||
    !manifestTabs.allowed_origins.includes(launch.origin) ||
    ![launch.node,launch.script,manifestTabs.path].every(f=>fs.existsSync(f)))
    throw Error("Automatic tab helper setup failed.");
  console.log("Automatic tab helper registered for this Chrome extension.");
  exe=config.path;
}
const result=execFileSync(exe,["--probe"],{encoding:"utf8",timeout:10000}).trim();
console.log(result);
const status=result.split(" ").pop();
const advice={
  active:"VB-CABLE detected. No driver installation needed.",
  inactive:"Enable the existing VB-CABLE playback device in Windows Sound settings, then refresh Frog.",
  absent:"VB-CABLE was not detected. See START HERE.txt for the separate driver setup.",
  unsupported:"Check the VB-CABLE playback name in Windows. Use the standard device name.",
  unknown:"Check Windows Sound settings for VB-CABLE before starting a call."
};
console.log(advice[status] || advice.unknown);
