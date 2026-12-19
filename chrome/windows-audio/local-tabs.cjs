const http=require("node:http");
const fs=require("node:fs");
const path=require("node:path");
const {randomBytes}=require("node:crypto");
const {spawn}=require("node:child_process");
const assets=path.join(__dirname,"..","frog-caller-chrome");
function serve(exe,port=48937){
  const sessions=new Map();
  const files={"/":["meeting.html","text/html"],"/meeting.js":["meeting.js","text/javascript"],
    "/bridge.js":["local-bridge.js","text/javascript"],"/caller.css":["caller.css","text/css"],
    "/logic.js":["logic.js","text/javascript"],"/frog.png":["frog.png","image/png"]};
  const server=http.createServer(async (req,res)=>{
    const host="127.0.0.1:"+server.address().port;
    const deny=(code=403)=>{res.writeHead(code);res.end();};
    res.setHeader("Cache-Control","no-store");
    res.setHeader("Content-Security-Policy","default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'");
    res.setHeader("Cross-Origin-Resource-Policy","same-origin");
    res.setHeader("Referrer-Policy","no-referrer");
    if(req.headers.host!==host || (req.headers.origin && req.headers.origin!=="http://"+host))return deny();
    if(req.method==="GET" && Object.hasOwn(files,req.url)){
      const [name,type]=files[req.url];
      return fs.readFile(path.join(assets,name),(err,data)=>{
        if(err)return deny(404);
        res.writeHead(200,{"Content-Type":type+"; charset=utf-8"});res.end(data);
      });
    }
    if(req.headers["sec-fetch-site"]!=="same-origin")return deny();
    // One call at a time: a single meeting links to the single ChatGPT panel.
    const match=req.url==="/link";
    const number="call";
    if(req.method==="GET" && match && req.headers.accept==="text/event-stream"){
      if(sessions.has(number))return deny(409);
      const secret=randomBytes(24).toString("hex");
      const child=spawn(exe,["--dry-run"],{windowsHide:true,stdio:["pipe","pipe","ignore"]});
      res.writeHead(200,{"Content-Type":"text/event-stream"});
      res.write("data: "+JSON.stringify({type:"session",secret})+"\n\n");
      const send=body=>{
        const size=Buffer.alloc(4);
        size.writeUInt32LE(body.length);
        child.stdin.write(Buffer.concat([size,body]));
      };
      sessions.set(number,{secret,send});
      const heartbeat=setInterval(()=>res.write(": alive\n\n"),5000);
      function close(){
        if(sessions.get(number)?.secret!==secret)return;
        sessions.delete(number);
        clearInterval(heartbeat);
        child.kill();
        res.end();
      }
      res.once("close",close);
      child.once("close",close);
      child.on("error",close);
      child.stdin.on("error",close);
      let data=Buffer.alloc(0);
      child.stdout.on("data",chunk=>{
        data=Buffer.concat([data,chunk]);
        while(data.length>=4){
          const n=data.readUInt32LE();
          if(n>131072)return close();
          if(data.length<n+4)return;
          res.write("data: "+data.subarray(4,4+n).toString()+"\n\n");
          data=data.subarray(4+n);
        }
      });
      send(Buffer.from(JSON.stringify({type:"bridge",role:"meeting"})));
      return;
    }
    if(req.method!=="POST" || !match || req.headers.origin!=="http://"+host)return deny();
    const session=sessions.get(number);
    if(!session || req.headers["x-frog-session"]!==session.secret)return deny();
    try{
      let data=Buffer.alloc(0);
      for await(const chunk of req){
        if(data.length+chunk.length>16384)return deny(413);
        data=Buffer.concat([data,chunk]);
      }
      const msg=JSON.parse(data);
      if(!["hello","level","caption"].includes(msg.type))return deny(400);
      if(session!==sessions.get(number))return deny(410);
      session.send(data);
      res.writeHead(204);res.end();
    }catch{deny(400);}
  });
  return server.listen(port,"127.0.0.1");
}
module.exports={serve};
if(require.main===module){
  const dir=path.join(process.env.LOCALAPPDATA,"SpeakingFrog","AudioHost");
  const exe=JSON.parse(fs.readFileSync(path.join(dir,"com.speakingfrog.audio.json"),"utf8")).path;
  if(path.dirname(exe)!==dir || !/^FrogAudio-[a-f0-9]{16}\.exe$/.test(path.basename(exe)) || !fs.existsSync(exe))
    throw Error("Run Install Speaking Frog.bat first.");
  const managed=process.argv.includes("--managed");
  serve(exe).on("listening",()=>{
    if(managed){
      process.stdin.once("end",()=>process.exit(0));
      process.stdin.resume();
      console.log("ready");
      return;
    }
    console.log("Keep this window open. Press Ctrl+C to stop.\nOpen http://127.0.0.1:48937 in the Begun profile.\nClick Connect Begun in ChatGPT first, then click Share meeting tab on the local page.");
  }).on("error",async e=>{
    if(managed && e.code==="EADDRINUSE"){
      try {
        const response=await fetch("http://127.0.0.1:48937/",{signal:AbortSignal.timeout(1800),redirect:"error"});
        if(response.ok && Buffer.from(await response.arrayBuffer()).equals(fs.readFileSync(path.join(assets,"meeting.html")))){
          console.log("existing");
          return;
        }
      } catch {}
    }
    if(managed)console.log("error");
    else console.error(e.message);
    process.exitCode=1;
  });
}
