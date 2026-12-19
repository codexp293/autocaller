const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {spawn}=require('node:child_process');
const {randomBytes}=require('node:crypto');
function options(local, url, isolated) {
  if(!isolated) return ['--new-window',url];
  const args=['--user-data-dir='+path.join(local,'SpeakingFrog','CallChrome'),'--no-first-run','--no-default-browser-check'];
  // Give the call its own recognizable window. Keep ordinary tabs for local diagnostics.
  return url==='https://app.begun.com/' ? [...args,'--app='+url] : [...args,'--new-window',url];
}
function launch(url,isolated) {
  const exe=[process.env.ProgramFiles,process.env['ProgramFiles(x86)'],process.env.LOCALAPPDATA]
    .filter(Boolean).map(root=>path.join(root,'Google','Chrome','Application','chrome.exe')).find(p=>fs.existsSync(p));
  if(!exe) throw Error('Google Chrome not found.');
  const child=spawn(exe,options(process.env.LOCALAPPDATA,url,isolated),{detached:true,stdio:'ignore',shell:false});
  child.unref();
}
function serve(open) {
  const key='/'+randomBytes(16).toString('hex')+'/';
  const routes=new Map([
    ['receive',['index.html','text/html']],['send',['index.html','text/html']],
    ['logic.js',['../../chrome/frog-caller-chrome/logic.js','text/javascript']],
    ['test.js',['test.js','text/javascript']],['speech.wav',['../../chrome/frog-caller-chrome/speech.wav','audio/wav']]
  ]);
  const server=http.createServer((req,res)=>{
    const item=req.url.startsWith(key)&&routes.get(req.url.slice(key.length));
    if(req.headers.host!=='127.0.0.1:'+server.address().port||req.method!=='GET'||!item){res.writeHead(404);return res.end()}
    res.writeHead(200,{'Content-Type':item[1],'Referrer-Policy':'no-referrer','Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; media-src 'self'; frame-ancestors 'none'"});
    res.end(fs.readFileSync(path.join(__dirname,item[0])));
  });
  server.listen(0,'127.0.0.1',()=>{
    const base='http://127.0.0.1:'+server.address().port+key;
    open(base+'send',false);
    open(base+'receive',true);
  });
  setTimeout(()=>server.close(),600000).unref();
  return server;
}
module.exports={serve,options};
if(require.main===module){
  if(process.argv[2]==='begun') launch('https://app.begun.com/',true);
  else if(process.argv[2]==='test'){
    console.log('Chrome cable check. Keep this window open until finished. Close it to stop the local server.');
    serve(launch);
  }
}
