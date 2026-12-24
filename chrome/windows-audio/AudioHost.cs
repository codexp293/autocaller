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

// Captures everything Windows plays on the default playback device, including
// other browsers, apps and virtual machines, as 48 kHz mono PCM.
static class ComputerAudio {
    [StructLayout(LayoutKind.Sequential, Pack=2)]
    struct Format {
        public ushort tag, channels;
        public uint rate, bytes;
        public ushort align, bits, extra;
    }
    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class DeviceEnumerator {}
    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IDeviceEnumerator {
        [PreserveSig] int EnumAudioEndpoints(int flow,int states,out IntPtr devices);
        [PreserveSig] int GetDefaultAudioEndpoint(int flow,int role,out IDevice device);
    }
    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IDevice {
        [PreserveSig] int Activate(ref Guid id,int context,IntPtr parameters,[MarshalAs(UnmanagedType.IUnknown)] out object result);
        [PreserveSig] int OpenPropertyStore(int access,out IntPtr store);
        [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
    }
    [ComImport, Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IClient {
        [PreserveSig] int Initialize(int mode,uint flags,long buffer,long period,ref Format format,IntPtr session);
        [PreserveSig] int GetBufferSize(out uint frames);
        [PreserveSig] int GetStreamLatency(out long latency);
        [PreserveSig] int GetCurrentPadding(out uint frames);
        [PreserveSig] int IsFormatSupported(int mode,IntPtr format,out IntPtr closest);
        [PreserveSig] int GetMixFormat(out IntPtr format);
        [PreserveSig] int GetDevicePeriod(out long normal,out long minimum);
        [PreserveSig] int Start();
        [PreserveSig] int Stop();
        [PreserveSig] int Reset();
        [PreserveSig] int SetEventHandle(IntPtr handle);
        [PreserveSig] int GetService(ref Guid id,[MarshalAs(UnmanagedType.IUnknown)] out object service);
    }
    [ComImport, Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface ICapture {
        [PreserveSig] int GetBuffer(out IntPtr data,out uint frames,out uint flags,out long position,out long time);
        [PreserveSig] int ReleaseBuffer(uint frames);
        [PreserveSig] int GetNextPacketSize(out uint frames);
    }
    const int FrameBytes=4096;
    static void Check(int result) { Marshal.ThrowExceptionForHR(result); }
    static IDevice Default(IDeviceEnumerator devices,out string id) {
        IDevice device;
        Check(devices.GetDefaultAudioEndpoint(0,1,out device));
        Check(device.GetId(out id));
        return device;
    }
    // Returns when Windows switches to another default playback device.
    static void Capture(IDeviceEnumerator devices,Action opened,Action<byte[]> send) {
        string id;
        IDevice device=Default(devices,out id);
        object service;
        Guid clientId=typeof(IClient).GUID, captureId=typeof(ICapture).GUID;
        Check(device.Activate(ref clientId,23,IntPtr.Zero,out service));
        var client=(IClient)service;
        var format=new Format {tag=1, channels=1, rate=48000, bytes=96000, align=2, bits=16};
        // Shared loopback, with Windows converting to the format above.
        Check(client.Initialize(0,0x88020000,2000000,0,ref format,IntPtr.Zero));
        Check(client.GetService(ref captureId,out service));
        var capture=(ICapture)service;
        Check(client.Start());
        opened();
        try {
            var frame=new byte[FrameBytes];
            int used=0;
            var idle=Stopwatch.StartNew();
            var checkedDevice=Stopwatch.StartNew();
            while(true) {
                if(checkedDevice.ElapsedMilliseconds>1000) {
                    string current;
                    Default(devices,out current);
                    if(current!=id) return;
                    checkedDevice.Restart();
                }
                uint count;
                Check(capture.GetNextPacketSize(out count));
                if(count==0) {
                    // Windows sends nothing while no app is playing. Pass on the end of the last sound.
                    if(used>0 && idle.ElapsedMilliseconds>40) {
                        var tail=new byte[used];
                        Buffer.BlockCopy(frame,0,tail,0,used);
                        used=0;
                        send(tail);
                    }
                    Thread.Sleep(5);
                    continue;
                }
                IntPtr data;
                uint flags;
                long position, time;
                Check(capture.GetBuffer(out data,out count,out flags,out position,out time));
                var bytes=new byte[count*2];
                if((flags&2)==0) Marshal.Copy(data,bytes,0,bytes.Length);
                Check(capture.ReleaseBuffer(count));
                for(int offset=0;offset<bytes.Length;) {
                    int size=Math.Min(FrameBytes-used,bytes.Length-offset);
                    Buffer.BlockCopy(bytes,offset,frame,used,size);
                    used+=size;
                    offset+=size;
                    if(used==FrameBytes) { send(frame); used=0; }
                }
                idle.Restart();
            }
        } finally { client.Stop(); }
    }
    public static void Run(Action ready,Action<byte[]> send) {
        var devices=(IDeviceEnumerator)new DeviceEnumerator();
        bool announced=false;
        Stopwatch lost=null;
        while(true) {
            try {
                Capture(devices,delegate{
                    lost=null;
                    if(!announced) { announced=true; ready(); }
                },send);
            } catch(IOException) { throw; // Chrome closed the connection.
            } catch(Exception) {
                // Unplugging headphones removes the device shortly before Windows picks another one.
                if(!announced) throw new IOException("Windows could not capture the default playback device. Check your Windows sound output.");
                if(lost==null) lost=Stopwatch.StartNew();
                if(lost.ElapsedMilliseconds>6000) throw new IOException("The Windows playback device was disconnected. Check your sound output and start again.");
                Thread.Sleep(300);
            }
        }
    }
}

// Chrome cannot keep its own window above others. The panel puts a one-time code in its
// title so that only that window is changed.
static class Pin {
    delegate bool Visit(IntPtr window,IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumWindows(Visit visit,IntPtr data);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowTextW(IntPtr window,StringBuilder text,int size);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassNameW(IntPtr window,StringBuilder text,int size);
    [DllImport("user32.dll",SetLastError=true)] static extern bool SetWindowPos(IntPtr window,IntPtr after,int x,int y,int cx,int cy,uint flags);
    static IntPtr Find(string code) {
        IntPtr found=IntPtr.Zero;
        EnumWindows(delegate(IntPtr window,IntPtr data) {
            var text=new StringBuilder(512);
            GetClassNameW(window,text,512);
            if (!text.ToString().StartsWith("Chrome_WidgetWin")) return true;
            GetWindowTextW(window,text,512);
            if (!text.ToString().StartsWith("["+code+"] Speaking Frog")) return true;
            found=window;
            return false;
        },IntPtr.Zero);
        return found;
    }
    public static bool Set(string code,bool on) {
        if (!Regex.IsMatch(code,@"\A[a-f0-9]{8}\z")) throw new IOException("Invalid window code.");
        // Chrome updates the window title shortly after the page does.
        for (int i=0;i<30;i++) {
            IntPtr window=Find(code);
            // Keep the size, the position and the active window.
            if (window!=IntPtr.Zero) return SetWindowPos(window,new IntPtr(on?-1:-2),0,0,0,0,0x13);
            Thread.Sleep(100);
        }
        return false;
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
    static int Listen(BinaryReader input,bool dry) {
        // Chrome closing the port ends the capture.
        var closed=new Thread(delegate(){
            try { while(input.BaseStream.ReadByte()!=-1){} } catch(Exception) {}
            Environment.Exit(0);
        });
        closed.IsBackground=true;
        closed.Start();
        Action ready=delegate{Send(new {type="listening"});};
        if(dry) { ready(); Thread.Sleep(Timeout.Infinite); }
        ComputerAudio.Run(ready,delegate(byte[] data){Send(new {type="audio",data=Convert.ToBase64String(data)});});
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
                } else if (!ready && type=="listen") {
                    return Listen(input,dry);
                } else if (!ready && type=="inspect") {
                    Send(new {type="devices",state=Speaker.Inspect()});
                } else if (!ready && type=="pin") {
                    Send(new {type="pinned",done=Pin.Set(msg["code"],msg["on"]=="1")});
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
                    Send(new {type="ready",monitor=monitor!=null,routing=2});
                } else if (ready && type=="pcm") {
                    byte[] data=Convert.FromBase64String(msg["data"]);
                    if (data.Length==0 || data.Length>4096 || data.Length%2!=0) throw new IOException("Invalid PCM frame.");
                    if (cable!=null) cable.Play(data);
                    // The user's own voice goes to the meeting only, not back to their headphones.
                    if (monitor!=null && !msg.ContainsKey("solo")) {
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
