const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {setTimeout:wait}=require('node:timers/promises');
const query=String.raw`
$ErrorActionPreference='Stop'
$profilePath=Join-Path $env:LOCALAPPDATA 'SpeakingFrog\CallChrome'
$pattern='(?:^|\s)"?--user-data-dir="?' + [regex]::Escape($profilePath) + '\\?"?(?:\s|$)'
Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" -Property ProcessId,CommandLine |
  Where-Object { $_.CommandLine -and $_.CommandLine -notmatch '(?:^|\s)--type=' -and $_.CommandLine -match $pattern } |
  ForEach-Object {
    $p=Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue
    if ($p -and $p.MainWindowHandle -ne 0) {
      if ($p.MainWindowTitle -match 'Begun') { 'begun' } else { 'window' }
    }
  }
`;
async function readState(){
  const {stdout}=await promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-Command',query],{windowsHide:true,timeout:12000});
  return stdout.includes('begun')?'begun':stdout.includes('window')?'window':'absent';
}
async function monitor(){
  let previous='',lastSeen=Date.now(),seen=false;
  for(;;){
    const state=await readState();
    if(state!=='absent'){lastSeen=Date.now();seen=true;}
    if(state!==previous){
      console.log({
        absent:'Waiting for a dedicated Chrome window...',
        window:'Dedicated Chrome open. Begun is not confirmed in its main window.',
        begun:'Begun detected in dedicated Chrome. Verify CABLE Output in its microphone menu. This does not verify audio delivery.'
      }[state]);
      previous=state;
    }
    if(Date.now()-lastSeen>(seen?6000:25000))throw Error('Dedicated Chrome window not detected. Do not use the old tab for this test.');
    await wait(3000);
  }
}
module.exports={readState,monitor,query};
if(require.main===module)monitor().catch(e=>{console.error(e.message);process.exitCode=1});
