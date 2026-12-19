const fs = require("node:fs");
const path = require("node:path");
const {execFileSync} = require("node:child_process");
const crypto = require("node:crypto");
const host = "com.speakingfrog.audio";
const folder = path.resolve(__dirname, "../frog-caller-chrome");
const id = crypto.createHash("sha256").update(folder, "utf16le").digest("hex")
  .slice(0,32).replace(/./g,c=>String.fromCharCode(97+parseInt(c,16)));
const build = process.argv.includes("--build");
const dir = build ? path.resolve(__dirname,"../.local") : path.join(process.env.LOCALAPPDATA,"SpeakingFrog","AudioHost");
fs.mkdirSync(dir,{recursive:true});
// Chrome can keep the previous helper locked until the current call finishes.
const source = path.join(__dirname,"AudioHost.cs");
const revision = crypto.createHash("sha256").update(fs.readFileSync(source)).digest("hex").slice(0,16);
const exe = path.join(dir,build ? "FrogAudio.exe" : "FrogAudio-"+revision+".exe");
const manifest = path.join(dir,host+".json");
const reg = path.join(process.env.SystemRoot,"System32","reg.exe");
const key = "HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\"+host;
if (build || !fs.existsSync(exe)) {
  execFileSync(path.join(process.env.SystemRoot,"Microsoft.NET","Framework64","v4.0.30319","csc.exe"),
    ["/nologo","/optimize+","/r:System.Web.Extensions.dll","/out:"+exe,source],{stdio:"inherit"});
}
const tabHost="com.speakingfrog.tabs";
const tabSource=path.join(__dirname,"TabHost.cs");
const tabConfig=JSON.stringify({node:process.execPath,script:path.join(__dirname,"local-tabs.cjs"),origin:"chrome-extension://"+id+"/"});
const tabRevision=crypto.createHash("sha256").update(fs.readFileSync(tabSource)).update(tabConfig).digest("hex").slice(0,16);
const tabExe=path.join(dir,"FrogTabs-"+tabRevision+".exe");
if (!fs.existsSync(tabExe)) {
  execFileSync(path.join(process.env.SystemRoot,"Microsoft.NET","Framework64","v4.0.30319","csc.exe"),
    ["/nologo","/optimize+","/r:System.Web.Extensions.dll","/out:"+tabExe,tabSource],{stdio:"inherit"});
}
fs.writeFileSync(tabExe+".json",tabConfig);
if (!build) {
  const tabManifest=path.join(dir,tabHost+".json");
  fs.writeFileSync(tabManifest,JSON.stringify({name:tabHost,description:"Speaking Frog local tabs",
    path:tabExe,type:"stdio",allowed_origins:["chrome-extension://"+id+"/"]},null,2));
  execFileSync(reg,["add","HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\"+tabHost,
    "/ve","/t","REG_SZ","/d",tabManifest,"/f"],{stdio:"inherit"});
  fs.writeFileSync(manifest, JSON.stringify({name:host,description:"Speaking Frog Windows playback",
    path:exe,type:"stdio",allowed_origins:["chrome-extension://"+id+"/"]},null,2));
  execFileSync(reg,["add",key,"/ve","/t","REG_SZ","/d",manifest,"/f"],{stdio:"inherit"});
  execFileSync(reg,["query",key,"/ve"],{stdio:"inherit"});
  console.log("Registered for Speaking Frog "+id+". Reload it in chrome://extensions.");
}
