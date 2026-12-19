using System;
using System.IO;
using System.IO.Pipes;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Diagnostics;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Text.RegularExpressions;
using Microsoft.Win32;
using System.Web.Script.Serialization;

// Tests set SPEAKINGFROG_TEST_NAMESPACE so their route locks and profile pipes
// never collide with a live Frog session. Unset in normal use.
static class Isolation {
    public static readonly string Tag=Read();
    static string Read() {
        string value=Environment.GetEnvironmentVariable("SPEAKINGFROG_TEST_NAMESPACE");
        if (string.IsNullOrEmpty(value)) return "";
        return Regex.IsMatch(value,@"\A[A-Za-z0-9]{1,32}\z") ? value+"." : "";
    }
}

// One synchronous host process per caller. Different Windows playback names
// for the same VB-CABLE all feed the same recording device.
sealed class Routes : IDisposable {
    readonly List<Mutex> locks=new List<Mutex>();
    static readonly string Prefix=@"Local\SpeakingFrog."+Isolation.Tag+"Audio.";
    public static bool Occupied(string bus) {
        Mutex existing;
        if (!Mutex.TryOpenExisting(Prefix+bus,out existing)) return false;
        using(existing) {
            try { if (!existing.WaitOne(0)) return true; }
            catch(AbandonedMutexException) {}
            existing.ReleaseMutex();
            return false;
        }
    }
    public void Claim(string bus) {
        var mutex=new Mutex(false,Prefix+bus);
        bool held;
        try { held=mutex.WaitOne(0); } catch(AbandonedMutexException) { held=true; }
        if (!held) {
            mutex.Dispose();
            throw new IOException(bus+" is in use by another Frog session. Stop the other session first.");
        }
        locks.Add(mutex);
    }
    public void Dispose() {
        foreach(var mutex in locks) { mutex.ReleaseMutex(); mutex.Dispose(); }
    }
}

sealed class Speaker : IDisposable {
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    struct Caps {
        public ushort manufacturer, product;
        public uint version;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst=32)] public string name;
        public uint formats;
        public ushort channels, reserved;
        public uint support;
    }
    [StructLayout(LayoutKind.Sequential, Pack=2)]
    struct Format {
        public ushort tag, channels;
        public uint rate, bytes;
        public ushort align, bits, extra;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Header {
        public IntPtr data;
        public uint size, recorded;
        public UIntPtr user;
        public uint flags, loops;
        public IntPtr next, reserved;
    }
    [DllImport("winmm")] static extern uint waveOutGetNumDevs();
    [DllImport("winmm")] static extern uint waveOutGetDevCapsW(UIntPtr id, out Caps caps, int size);
    [DllImport("winmm")] static extern uint waveOutOpen(out IntPtr device, uint id, ref Format format, IntPtr cb, IntPtr instance, uint flags);
    [DllImport("winmm")] static extern uint waveOutPrepareHeader(IntPtr device, IntPtr hdr, int size);
    [DllImport("winmm")] static extern uint waveOutWrite(IntPtr device, IntPtr hdr, int size);
    [DllImport("winmm")] static extern uint waveOutUnprepareHeader(IntPtr device, IntPtr hdr, int size);
    [DllImport("winmm")] static extern uint waveOutReset(IntPtr device);
    [DllImport("winmm")] static extern uint waveOutClose(IntPtr device);
    static readonly int Size = Marshal.SizeOf(typeof(Header));
    readonly Queue<IntPtr> pending = new Queue<IntPtr>();
    IntPtr device;
    static void Check(uint result) {
        if (result != 0) throw new IOException("Windows playback failed (WinMM " + result + ").");
    }
    const RegexOptions IgnoreCase=RegexOptions.IgnoreCase | RegexOptions.CultureInvariant;
    public static string Bus(string label) {
        if(label==null) return null;
        return Regex.IsMatch(label,@"\A(?:CABLE Input|Speakers|CABLE In 16 ?Ch) \((?:[0-9]+- )?VB-Audio Virtual Cable\)\z",IgnoreCase)?"VB-CABLE":null;
    }
    public static bool IsCable(string label) {
        return Bus(label)!=null;
    }
    // Only used for diagnosis when Chrome has no matching endpoints. Never route
    // to stale registry entries. Live playback uses the current waveOut list.
    public static string Inspect() {
        string state="absent";
        try {
            using (var render=Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\MMDevices\Audio\Render")) {
                if (render==null) return "unknown";
                foreach (string key in render.GetSubKeyNames()) {
                    using (var device=render.OpenSubKey(key))
                    using (var properties=device==null ? null : device.OpenSubKey("Properties")) {
                        if (properties==null) continue;
                        string driver=properties.GetValue("{b3f8fa53-0004-438e-9003-51a46e139bfc},6") as string;
                        if (!Regex.IsMatch(driver??"", @"\A(?:[0-9]+- )?VB-Audio Virtual Cable\z",IgnoreCase)) continue;
                        if (state=="absent") state="inactive";
                        if (!Object.Equals(device.GetValue("DeviceState"),1)) continue;
                        string name=properties.GetValue("{a45c254e-df1c-4efd-8020-67d146a850e0},2") as string;
                        if (IsCable(name+" ("+driver+")")) return "active";
                        state="unsupported";
                    }
                }
            }
        } catch (Exception) { return "unknown"; }
        return state;
    }
    static Dictionary<uint,string> Outputs() {
        var names=new Dictionary<uint,string>();
        for (uint i=0; i<waveOutGetNumDevs(); i++) {
            Caps caps;
            if (waveOutGetDevCapsW(new UIntPtr(i), out caps, Marshal.SizeOf(typeof(Caps)))==0)
                names.Add(i,caps.name);
        }
        return names;
    }
    public static uint Match(string label, Dictionary<uint,string> names, bool monitor) {
        if (!monitor && !IsCable(label)) throw new IOException("Unsupported VB-CABLE playback name. Refresh devices.");
        // Validate the full Chrome label before comparing WinMM's 31 UTF-16 code units.
        string expected=label.Substring(0,Math.Min(31,label.Length));
        uint? id = null;
        foreach (var entry in names) {
            string name=entry.Value;
            if (String.IsNullOrEmpty(name)) continue;
            if (!String.Equals(expected,name,StringComparison.OrdinalIgnoreCase) &&
                !(monitor && label.StartsWith(name+" ",StringComparison.OrdinalIgnoreCase))) continue;
            if (id.HasValue) throw new IOException("Ambiguous Windows device " + label);
            id = entry.Key;
        }
        if (!id.HasValue) throw new IOException("Windows playback device disabled, disconnected or renamed. Refresh devices. "+label);
        return id.Value;
    }
    public Speaker(string label, bool query, bool monitor=false) {
        uint id=Match(label,Outputs(),monitor);
        Format pcm = new Format {tag=1, channels=1, rate=48000, bytes=96000, align=2, bits=16};
        IntPtr handle;
        Check(waveOutOpen(out handle, id, ref pcm, IntPtr.Zero, IntPtr.Zero, query ? 1u : 0u));
        if (!query) device=handle;
    }
    public void Wait(int limit) {
        var timer=System.Diagnostics.Stopwatch.StartNew();
        while (pending.Count>limit) {
            IntPtr p=pending.Peek();
            uint result=waveOutUnprepareHeader(device,p,Size);
            if (result==33) { // WAVERR_STILLPLAYING
                if (timer.ElapsedMilliseconds>2000) throw new IOException("Windows playback stalled.");
                Thread.Sleep(3);
                continue;
            }
            Check(result);
            Marshal.FreeHGlobal(pending.Dequeue());
        }
    }
    public void Play(byte[] samples) {
        Wait(5);
        IntPtr p=Marshal.AllocHGlobal(Size+samples.Length);
        var h=new Header {data=IntPtr.Add(p,Size),size=(uint)samples.Length};
        Marshal.Copy(samples,0,h.data,samples.Length);
        Marshal.StructureToPtr(h,p,false);
        uint result=waveOutPrepareHeader(device,p,Size);
        if (result!=0) { Marshal.FreeHGlobal(p); Check(result); }
        pending.Enqueue(p);
        Check(waveOutWrite(device,p,Size));
    }
    public void Dispose() {
        if (device==IntPtr.Zero) return;
        waveOutReset(device);
        while (pending.Count>0) {
            IntPtr p=pending.Dequeue();
            if (waveOutUnprepareHeader(device,p,Size)==0) Marshal.FreeHGlobal(p);
        }
        waveOutClose(device);
        device=IntPtr.Zero;
    }
}

class AudioHost {
    static readonly JavaScriptSerializer json = new JavaScriptSerializer {MaxJsonLength=16384, RecursionLimit=4};
    static readonly BinaryWriter output = new BinaryWriter(Console.OpenStandardOutput());
    static void Send(object message) {
        lock(output) {
            byte[] data=Encoding.UTF8.GetBytes(json.Serialize(message));
            output.Write(data.Length);
            output.Write(data);
            output.Flush();
        }
    }
    [DllImport("kernel32.dll")] static extern bool GetNamedPipeClientProcessId(IntPtr handle,out uint id);
    [DllImport("kernel32.dll")] static extern bool GetNamedPipeServerProcessId(IntPtr handle,out uint id);

    // Only sibling copies of this installed helper, inside the same user's
    // Windows session, may exchange caption and playback control messages.
    static void VerifyPeer(PipeStream pipe,bool server) {
        uint id;
        IntPtr handle=pipe.SafePipeHandle.DangerousGetHandle();
        if(!(server?GetNamedPipeClientProcessId(handle,out id):GetNamedPipeServerProcessId(handle,out id)))
            throw new IOException("Cannot verify the other profile.");
        using(var peer=Process.GetProcessById((int)id))
        using(var self=Process.GetCurrentProcess()) {
            if(peer.SessionId!=self.SessionId || !String.Equals(peer.MainModule.FileName,self.MainModule.FileName,StringComparison.OrdinalIgnoreCase))
                throw new IOException("Both profiles must use the same installed helper.");
        }
    }
    // One call at a time: a single ChatGPT panel links to a single meeting.
    static int Bridge(BinaryReader input,string role) {
        if(role!="chat" && role!="meeting")
            throw new IOException("Invalid profile link.");
        bool server=role=="chat";
        var user=WindowsIdentity.GetCurrent().User;
        string name="SpeakingFrog."+Isolation.Tag+user.Value+"."+Process.GetCurrentProcess().SessionId+".call";
        PipeStream pipe;
        if(server) {
            var acl=new PipeSecurity();
            acl.SetAccessRuleProtection(true,false);
            acl.AddAccessRule(new PipeAccessRule(user,PipeAccessRights.FullControl,AccessControlType.Allow));
            acl.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.NetworkSid,null),PipeAccessRights.FullControl,AccessControlType.Deny));
            try {pipe=new NamedPipeServerStream(name,PipeDirection.InOut,1,PipeTransmissionMode.Byte,PipeOptions.Asynchronous,32768,32768,acl);}
            catch(IOException){throw new IOException("Another ChatGPT panel is already waiting for a meeting. Close it first.");}
        } else {
            pipe=new NamedPipeClientStream(".",name,PipeDirection.InOut,PipeOptions.Asynchronous,TokenImpersonationLevel.Identification);
            try { ((NamedPipeClientStream)pipe).Connect(1800); }
            catch(TimeoutException) {pipe.Dispose();throw new IOException("Click Connect Begun in ChatGPT first. Check that another meeting is not already connected.");}
        }
        using(pipe) {
            if(server) Send(new {type="waiting"});
            // Chrome closing stdin must also stop a server waiting for a peer.
            var reader=new Thread(delegate(){
                try {
                    if(server)((NamedPipeServerStream)pipe).WaitForConnection();
                    VerifyPeer(pipe,server);
                    Send(new {type="linked"});
                    var source=new BinaryReader(pipe);
                    while(true) {
                        int size=source.ReadInt32();
                        if(size<1 || size>16384) break;
                        byte[] data=source.ReadBytes(size);
                        if(data.Length!=size) break;
                        Send(new {type="relay",data=Encoding.UTF8.GetString(data)});
                    }
                } catch(Exception) {}
                try {Send(new {type="error",message="Other profile disconnected. Connect the two panels again."});} catch(Exception) {}
                Environment.Exit(0);
            });
            reader.IsBackground=true;
            reader.Start();
            var dest=new BinaryWriter(pipe);
            while(true) {
                int size=input.ReadInt32();
                if(size<1 || size>16384)throw new IOException("Profile message too large.");
                byte[] data=input.ReadBytes(size);
                if(data.Length!=size)break;
                dest.Write(size);dest.Write(data);dest.Flush();
            }
        }
        return 0;
    }
    static int Main(string[] args) {
        bool dry=args.Length==1 && args[0]=="--dry-run";
        if (args.Length>=3 && args[0]=="--match") {
            var names=new Dictionary<uint,string>();
            for (int i=2;i<args.Length;i++) names.Add((uint)i-2,args[i]);
            try { Console.WriteLine(Speaker.Match(args[1],names,false)); return 0; }
            catch(IOException e) { Console.Error.WriteLine(e.Message); return 1; }
        }
        if (args.Length>0 && args[0]=="--probe") {
            Console.WriteLine("VB-CABLE playback status "+Speaker.Inspect());
            for (int i=1;i<args.Length;i++) {
                string label=args[i];
                try { using (new Speaker(label,true)) Console.WriteLine("48 kHz PCM supported on "+label); }
                catch(IOException e) { Console.Error.WriteLine(e.Message); return 1; }
            }
            return 0;
        }
        if (!dry && (args.Length==0 || !args[0].StartsWith("chrome-extension://"))) return 1;
        Speaker cable=null, monitor=null;
        var routes=new Routes();
        bool ready=false;
        var input=new BinaryReader(Console.OpenStandardInput());
        try {
            while (true) {
                int n=input.ReadInt32();
                if (n<1 || n>16384) throw new IOException("Invalid message length.");
                byte[] bytes=input.ReadBytes(n);
                if (bytes.Length!=n) break;
                var msg=json.Deserialize<Dictionary<string,string>>(Encoding.UTF8.GetString(bytes));
                string type=msg["type"];
                if (!ready && type=="bridge") {
                    return Bridge(input,msg["role"]);
                } else if (!ready && type=="inspect") {
                    Send(new {type="devices",state=Speaker.Inspect()});
                } else if (!ready && type=="availability") {
                    var busy=new List<string>();
                    if(Routes.Occupied("VB-CABLE")) busy.Add("VB-CABLE");
                    Send(new {type="availability",busy=busy});
                } else if (!ready && type=="open") {
                    string label=msg["cable"], phones=msg["monitor"];
                    if (!Speaker.IsCable(label))
                        throw new IOException("Unsupported VB-CABLE playback name. Refresh devices.");
                    routes.Claim("VB-CABLE");
                    if (!dry) cable=new Speaker(label,false);
                    if (!dry && phones.Length>0 && !Regex.IsMatch(phones,"cable|voicemeeter|virtual",RegexOptions.IgnoreCase)) {
                        try { monitor=new Speaker(phones,false,true); } catch(IOException) { }
                    }
                    ready=true;
                    Send(new {type="ready",monitor=monitor!=null,routing=1});
                } else if (ready && type=="pcm") {
                    byte[] data=Convert.FromBase64String(msg["data"]);
                    if (data.Length==0 || data.Length>4096 || data.Length%2!=0) throw new IOException("Invalid PCM frame.");
                    if (cable!=null) cable.Play(data);
                    if (monitor!=null) {
                        try { monitor.Play(data); } catch(IOException) { monitor.Dispose(); monitor=null; }
                    }
                    Send(new {type="queued",samples=data.Length/2,monitor=monitor!=null});
                } else if (ready && type=="drop") {
                    if (monitor!=null) monitor.Dispose();
                    monitor=null;
                } else if (ready && type=="drain") {
                    if (cable!=null) cable.Wait(0);
                    if (monitor!=null) monitor.Wait(0);
                    Send(new {type="drained"});
                } else throw new IOException("Unexpected audio command.");
            }
        } catch(EndOfStreamException) {
        } catch(Exception e) {
            try { Send(new {type="error",message=e.Message}); } catch(IOException) {}
            return 1;
        } finally {
            if (monitor!=null) monitor.Dispose();
            if (cable!=null) cable.Dispose();
            routes.Dispose();
        }
        return 0;
    }
}
