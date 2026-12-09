using System;
using System.IO;
using System.IO.Pipes;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;
using System.Text;
using System.Threading;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;

// Ordinary-error scope only; not a sandbox against hostile same-user handle manipulation.
// The candidate uses only controller stdout, never the PTY or filesystem, for acknowledgements.
class JobControl {
    [StructLayout(LayoutKind.Sequential)] struct BasicLimits {
        public long processTime, jobTime; public uint flags;
        public UIntPtr minimum, maximum; public uint activeLimit;
        public UIntPtr affinity; public uint priority, scheduling;
    }
    [StructLayout(LayoutKind.Sequential)] struct IoCounters { public ulong a, b, c, d, e, f; }
    [StructLayout(LayoutKind.Sequential)] struct ExtendedLimits {
        public BasicLimits basic; public IoCounters io;
        public UIntPtr processMemory, jobMemory, peakProcessMemory, peakJobMemory;
    }
    [StructLayout(LayoutKind.Sequential)] struct Accounting {
        public long userTime, kernelTime, periodUserTime, periodKernelTime;
        public uint pageFaults, totalProcesses, activeProcesses, terminatedProcesses;
    }
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern IntPtr CreateJobObjectW(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool SetInformationJobObject(IntPtr job, int type, ref ExtendedLimits value, uint size);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool QueryInformationJobObject(IntPtr job, int type, out Accounting value, uint size, IntPtr returned);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool TerminateJobObject(IntPtr job, uint exitCode);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    static readonly object Output = new object();
    static void Emit(object value) { lock(Output) { Console.WriteLine(new JavaScriptSerializer().Serialize(value)); Console.Out.Flush(); } }
    static void Check(bool success, string operation) { if (!success) throw new Exception(operation + ":" + Marshal.GetLastWin32Error()); }
    static IntPtr Job() {
        IntPtr job = CreateJobObjectW(IntPtr.Zero, null); Check(job != IntPtr.Zero, "CreateJob");
        ExtendedLimits limits = new ExtendedLimits(); limits.basic.flags = 0x2000;
        try { Check(SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(typeof(ExtendedLimits))), "SetJobLimits"); return job; }
        catch { CloseHandle(job); throw; }
    }
    static uint Active(IntPtr job) {
        Accounting value;
        Check(QueryInformationJobObject(job, 1, out value, (uint)Marshal.SizeOf(typeof(Accounting)), IntPtr.Zero), "QueryJob");
        return value.activeProcesses;
    }
    static void Stop(IntPtr job) {
        Check(TerminateJobObject(job, 77), "TerminateJob");
        DateTime deadline = DateTime.UtcNow.AddSeconds(5);
        while (Active(job) != 0) { if (DateTime.UtcNow >= deadline) throw new Exception("JobNotEmpty"); Thread.Sleep(10); }
    }
    [StructLayout(LayoutKind.Sequential)] struct Startup {
        public uint cb; public IntPtr reserved, desktop, title;
        public uint x, y, xSize, ySize, xChars, yChars, fill, flags;
        public ushort show, reservedSize; public IntPtr reservedBytes, input, output, error;
    }
    [StructLayout(LayoutKind.Sequential)] struct ProcessInfo { public IntPtr process, thread; public uint pid, tid; }
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool inJob);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool CreateProcessW(string app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string cwd, ref Startup startup, out ProcessInfo child);
    [DllImport("kernel32.dll", SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool TerminateProcess(IntPtr process, uint code);
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll")] static extern uint GetCurrentProcessId();
    [DllImport("kernel32.dll")] static extern uint GetProcessId(IntPtr process);
    [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr OpenProcess(uint rights, bool inherit, uint pid);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool DuplicateHandle(IntPtr source, IntPtr value, IntPtr target, out IntPtr duplicate, uint access, bool inherit, uint options);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool QueryFullProcessImageNameW(IntPtr process, uint flags, StringBuilder text, ref uint length);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr CreateNamedPipeW(string name, uint mode, uint pipeMode, uint instances, uint outSize, uint inSize, uint timeout, IntPtr attributes);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool ConnectNamedPipe(IntPtr pipe, IntPtr overlapped);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool DisconnectNamedPipe(IntPtr pipe);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetNamedPipeClientProcessId(IntPtr pipe, out uint pid);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetNamedPipeServerProcessId(IntPtr pipe, out uint pid);
    static void Limits(IntPtr job, uint flags) {
        ExtendedLimits limits = new ExtendedLimits(); limits.basic.flags = flags;
        Check(SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(typeof(ExtendedLimits))), "SetJobLimits");
    }
    static string Image(IntPtr process) {
        uint length = 32768; var name = new StringBuilder((int)length);
        Check(QueryFullProcessImageNameW(process, 0, name, ref length), "ProcessImage"); return name.ToString();
    }
    static IntPtr Helper(uint pid, bool duplicate) {
        IntPtr process = OpenProcess(0x100000 | 0x1000U | (duplicate ? 0x40U : 0), false, pid);
        Check(process != IntPtr.Zero, "OpenHelper");
        try {
            Check(WaitForSingleObject(process, 0) == 258, "HelperExited");
            if (!String.Equals(Image(process), Image(GetCurrentProcess()), StringComparison.OrdinalIgnoreCase)) throw new Exception("WrongHelperImage");
            return process;
        } catch { CloseHandle(process); throw; }
    }
    static string Read(StreamReader reader, int milliseconds) {
        Task<string> read = reader.ReadLineAsync();
        if (!read.Wait(milliseconds)) throw new Exception("HandshakeTimeout");
        string line = read.Result; if (line == null || line.Length > 4096) throw new Exception("PeerLost"); return line;
    }
    static StreamReader Reader(Stream pipe) { return new StreamReader(pipe, new UTF8Encoding(false), false, 1024, true); }
    static StreamWriter Writer(Stream pipe) { return new StreamWriter(pipe, new UTF8Encoding(false), 1024, true) { AutoFlush = true }; }
    sealed class Control : IDisposable {
        public readonly object Sync = new object();
        public IntPtr job = Job(), wrapper = IntPtr.Zero, child = IntPtr.Zero;
        public uint wrapperPid;
        public bool bound, resumed, stopped, closing, accepted;
        readonly bool autoBind;
        public Control(bool autoBind) { this.autoBind = autoBind; }
        public readonly string pipeName = "canvastty-job-" + Guid.NewGuid().ToString("N");
        IntPtr listening = IntPtr.Zero;
        NamedPipeServerStream connection, listener;
        public void Start() {
            listening = CreateNamedPipeW(@"\\.\pipe\" + pipeName, 0x40080003, 8, 1, 4096, 4096, 0, IntPtr.Zero);
            Check(listening != new IntPtr(-1), "CreateFirstPipe");
            listener = new NamedPipeServerStream(PipeDirection.InOut, true, false, new SafePipeHandle(listening, true));
            var thread = new Thread(Serve); thread.IsBackground = true; thread.Start();
        }
        void Serve() {
            try {
                while (true) {
                    listener.WaitForConnection();
                    uint pid; Check(GetNamedPipeClientProcessId(listening, out pid), "ClientPid");
                    lock(Sync) {
                        if (closing) return;
                        if (autoBind && wrapper == IntPtr.Zero && !accepted && !stopped) {
                            // OS pipe peer plus retained same-image handle; register once before GO.
                            try { wrapper = Helper(pid, true); wrapperPid = pid; }
                            catch { Emit(new { type = "rejected", clientPid = pid }); listener.Disconnect(); continue; }
                        }
                        if (wrapper == IntPtr.Zero || pid != wrapperPid || accepted || stopped || WaitForSingleObject(wrapper, 0) != 258) {
                            Emit(new { type = "rejected", clientPid = pid });
                            listener.Disconnect(); continue;
                        }
                        // Retained service-bound process, not an arbitrary payload PID.
                        if (!String.Equals(Image(wrapper), Image(GetCurrentProcess()), StringComparison.OrdinalIgnoreCase)) throw new Exception("ClientImageChanged");
                        accepted = true;
                        connection = listener;
                        listening = IntPtr.Zero;
                    }
                    using (var reader = Reader(connection)) using (var writer = Writer(connection)) {
                        writer.WriteLine("GO");
                        string offer = Read(reader, 5000);
                        if (!offer.StartsWith("CHILD ", StringComparison.Ordinal)) throw new Exception("ChildOfferExpected");
                        long value;
                        if (!Int64.TryParse(offer.Substring(6), out value) || value <= 0) throw new Exception("BadChildHandle");
                        lock(Sync) {
                            if (closing || stopped) throw new Exception("LaunchCancelled");
                            Check(DuplicateHandle(wrapper, new IntPtr(value), GetCurrentProcess(), out child, 0, false, 2), "DuplicateChild");
                            Check(GetProcessId(child) != 0 && GetProcessId(child) != wrapperPid, "BadChildProcess");
                            Check(AssignProcessToJobObject(job, child), "AssignJob");
                            bool inJob; Check(IsProcessInJob(child, job, out inJob) && inJob, "VerifyAssignedJob"); bound = true;
                            writer.WriteLine("ASSIGNED");
                            if (Read(reader, 5000) != "RESUMED") throw new Exception("ResumeUnconfirmed");
                            resumed = true;
                            Emit(new { type = "started", wrapperPid = wrapperPid, workerPid = GetProcessId(child), bound = true, resumed = true });
                        }
                        bool exited = false;
                        Task<string> lost = reader.ReadLineAsync();
                        while (!lost.Wait(20)) {
                            lock(Sync) {
                                if (closing) return;
                                if (!exited && WaitForSingleObject(child, 0) == 0) {
                                    exited = true;
                                    Emit(new { type = "exited", workerPid = GetProcessId(child), activeProcesses = Active(job), bound = bound, resumed = resumed });
                                }
                            }
                        }
                        throw new Exception("WrapperLost");
                    }
                }
            } catch (Exception error) {
                lock(Sync) {
                    if (!closing) {
                        stopped = true;
                        try { Stop(job); } catch (Exception cleanup) { Emit(new { type = "error", reason = cleanup.Message, confirmed = false }); }
                        Emit(new { type = "error", reason = error.Message, confirmed = false, bound = bound, resumed = resumed });
                        if (connection != null) connection.Dispose();
                    }
                }
            }
        }
        public void Command(Dictionary<string, object> command) {
            string op = Convert.ToString(command["op"]);
            string reqId = command.ContainsKey("reqId") ? Convert.ToString(command["reqId"]) : "";
            lock(Sync) {
                try {
                    if (reqId.Length == 0 || reqId.Length > 128) throw new Exception("RequestIdRequired");
                    if (op == "bind") {
                        if (autoBind) throw new Exception("AutoBindingOnly");
                        if (wrapper != IntPtr.Zero || accepted || stopped || closing) throw new Exception("BindingClosed");
                        uint pid = Convert.ToUInt32(command["wrapperPid"]);
                        wrapper = Helper(pid, true); wrapperPid = pid;
                        Emit(new { type = "bound", reqId = reqId, wrapperPid = pid });
                    } else if (op == "stop") {
                        stopped = true; Stop(job);
                        Emit(new { type = "stopped", reqId = reqId, terminated = true, activeProcesses = 0, bound = bound, resumed = resumed });
                    } else throw new Exception("UnknownCommand");
                } catch (Exception error) { Emit(new { type = "error", reqId = reqId, reason = error.Message, confirmed = false, bound = bound, resumed = resumed }); }
            }
        }
        public void Dispose() {
            lock(Sync) {
                closing = true;
                try { Stop(job); } catch (Exception error) { Emit(new { type = "error", reason = error.Message, confirmed = false }); }
                if (connection != null) connection.Dispose();
                if (listener != null && listener != connection) listener.Dispose();
                if (child != IntPtr.Zero) CloseHandle(child);
                if (wrapper != IntPtr.Zero) CloseHandle(wrapper);
                if (job != IntPtr.Zero) CloseHandle(job);
            }
        }
    }
    static int Controller(bool autoBind) {
        using (var control = new Control(autoBind)) {
            control.Start(); Emit(new { type = "ready", controllerPid = GetCurrentProcessId(), pipe = control.pipeName });
            string line;
            while ((line = Console.ReadLine()) != null) {
                try {
                    var command = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(line);
                    if (Convert.ToString(command["op"]) == "close") break;
                    control.Command(command);
                } catch (Exception error) { Emit(new { type = "error", reason = error.Message, confirmed = false }); }
            }
        }
        return 0;
    }
    // Inverse of Windows CRT argv parsing; do not route command arguments through a shell.
    static string Quote(string value) {
        var text = new StringBuilder("\""); int slashes = 0;
        foreach (char ch in value) {
            if (ch == '\\') { slashes++; continue; }
            text.Append('\\', ch == '"' ? slashes * 2 + 1 : slashes); text.Append(ch); slashes = 0;
        }
        return text.Append('\\', slashes * 2).Append('"').ToString();
    }
    static int Wrap(string[] args) {
        IntPtr controller = IntPtr.Zero, guard = IntPtr.Zero;
        ProcessInfo child = new ProcessInfo(); bool resumed = false;
        NamedPipeClientStream pipe = null;
        try {
            uint expected;
            if (args.Length < 4 || !System.Text.RegularExpressions.Regex.IsMatch(args[1], "\\Acanvastty-job-[a-f0-9]{32}\\z") ||
                !UInt32.TryParse(args[2], out expected) || !Path.IsPathRooted(args[3])) throw new Exception("MalformedLaunch");
            controller = Helper(expected, false);
            DateTime deadline = DateTime.UtcNow.AddSeconds(10);
            while (true) {
                pipe = new NamedPipeClientStream(".", args[1], PipeDirection.InOut, PipeOptions.None, System.Security.Principal.TokenImpersonationLevel.Identification, HandleInheritability.None);
                pipe.Connect(1000);
                uint actual; Check(GetNamedPipeServerProcessId(pipe.SafePipeHandle.DangerousGetHandle(), out actual), "ServerPid");
                Check(actual == expected && WaitForSingleObject(controller, 0) == 258, "WrongController");
                var reader = Reader(pipe); var writer = Writer(pipe);
                string go;
                try { go = Read(reader, 5000); } catch (Exception) { if (DateTime.UtcNow >= deadline) throw; go = ""; }
                if (go != "GO") {
                    reader.Dispose(); pipe.Dispose(); pipe = null;
                    if (DateTime.UtcNow >= deadline) throw new Exception("BindTimeout"); Thread.Sleep(40); continue;
                }
                using (reader) {
                    // Covers wrapper death between suspended CreateProcess and controller assignment.
                    guard = Job(); Check(AssignProcessToJobObject(guard, GetCurrentProcess()), "AssignWrapperGuard");
                    var command = new StringBuilder(Quote(args[3]));
                    for (int i = 4; i < args.Length; i++) command.Append(' ').Append(Quote(args[i]));
                    Startup startup = new Startup(); startup.cb = (uint)Marshal.SizeOf(typeof(Startup));
                    // Inherit console/env/cwd, but no service, pipe, process, or Job HANDLEs.
                    Check(CreateProcessW(args[3], command, IntPtr.Zero, IntPtr.Zero, false, 4, IntPtr.Zero, null, ref startup, out child), "CreateProcess");
                    writer.WriteLine("CHILD " + child.process.ToInt64());
                    if (Read(reader, 5000) != "ASSIGNED") throw new Exception("AssignmentUnconfirmed");
                    Check(ResumeThread(child.thread) == 1, "ResumeThread"); resumed = true;
                    writer.WriteLine("RESUMED");
                    // Stop/natural exit leaves the original PTY alive until controller cleanup.
                    try { reader.ReadLine(); } catch (IOException) { }
                    return 0;
                }
            }
        } catch (Exception error) {
            Console.Error.WriteLine("JOB_CONTROL_FAILURE:" + error.Message + ":resumed=" + resumed); return 2;
        } finally {
            bool cleaned = true;
            if (child.process != IntPtr.Zero) {
                if (WaitForSingleObject(child.process, 0) != 0) {
                    bool terminated = TerminateProcess(child.process, 78);
                    uint waited = WaitForSingleObject(child.process, 5000);
                    cleaned = (terminated || waited == 0) && waited == 0;
                    Console.Error.WriteLine("CREATED_CHILD_CLEANUP:terminated=" + terminated + ":wait=" + waited + ":resumed=" + resumed);
                }
                CloseHandle(child.process);
            }
            if (child.thread != IntPtr.Zero) CloseHandle(child.thread);
            if (pipe != null) pipe.Dispose();
            if (controller != IntPtr.Zero) CloseHandle(controller);
            if (guard != IntPtr.Zero) {
                // On an unconfirmed cleanup keep KILL_ON_CLOSE armed; it also kills this wrapper.
                if (cleaned) Limits(guard, 0);
                CloseHandle(guard);
            }
        }
    }
    static int Main(string[] args) {
        try {
            if (args.Length == 1 && args[0] == "--controller") return Controller(false);
            if (args.Length == 2 && args[0] == "--controller" && args[1] == "--auto-bind") return Controller(true);
            if (args.Length >= 1 && args[0] == "--wrap") return Wrap(args);
            throw new Exception("MalformedLaunch");
        } catch (Exception error) { Console.Error.WriteLine("JOB_CONTROL_FATAL:" + error.Message); return 2; }
    }
}
