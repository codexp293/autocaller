using System;
using System.IO;
using System.Text;
using System.Diagnostics;
using System.Threading;
using System.Web.Script.Serialization;
using System.Collections.Generic;

// Chrome owns this host. Only launch the local helper selected by the installer.
class FrogTabs {
    static readonly JavaScriptSerializer json = new JavaScriptSerializer();
    static void Reply(string type) {
        var bytes=Encoding.UTF8.GetBytes(json.Serialize(new {type=type}));
        var output=new BinaryWriter(Console.OpenStandardOutput());
        output.Write(bytes.Length);
        output.Write(bytes);
        output.Flush();
    }
    static int Main(string[] args) {
        Process child=null;
        try {
            var file=System.Reflection.Assembly.GetExecutingAssembly().Location+".json";
            var config=json.Deserialize<Dictionary<string,string>>(File.ReadAllText(file));
            if(args.Length==0 || args[0]!=config["origin"])return 1;
            var input=new BinaryReader(Console.OpenStandardInput());
            int size=input.ReadInt32();
            if(size<1 || size>256)return 1;
            var command=json.Deserialize<Dictionary<string,string>>(Encoding.UTF8.GetString(input.ReadBytes(size)));
            if(command["type"]!="start")return 1;
            var info=new ProcessStartInfo(config["node"],"\""+config["script"]+"\" --managed");
            info.UseShellExecute=false;
            info.CreateNoWindow=true;
            info.RedirectStandardOutput=true;
            info.RedirectStandardInput=true;
            child=Process.Start(info);
            var watcher=new Thread(delegate(){
                try { while(input.BaseStream.ReadByte()!=-1){} } catch {}
                try {child.StandardInput.Close();} catch {}
            });
            watcher.IsBackground=true;
            watcher.Start();
            string state=child.StandardOutput.ReadLine();
            if(state!="ready" && state!="existing") {Reply("error");return 1;}
            Reply(state);
            child.WaitForExit();
            return 0;
        } catch {
            try {Reply("error");} catch {}
            return 1;
        } finally {
            if(child!=null) {
                try {if(!child.HasExited)child.Kill();} catch {}
                child.Dispose();
            }
        }
    }
}
