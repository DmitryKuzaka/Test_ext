using System;
using System.IO;
using System.Text;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;

class CursorHost {
    const string Origin = "chrome-extension://bhhlhoabkoepfkfjkmnnmfdbjpeombkk/";
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] struct Point { public int X, Y; }
    delegate bool Callback(IntPtr window, IntPtr param);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flag);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr h, Callback cb, IntPtr param);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out Rect r);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out Point point);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int nStdHandle);
    [DllImport("kernel32.dll")] static extern bool PeekNamedPipe(IntPtr pipe, IntPtr buffer,
        uint size, IntPtr read, out uint available, IntPtr remaining);

    public class Request {
        public bool startOllama {get;set;}
        public int[] target {get;set;}
        public int durationMs {get;set;}
        public bool ping {get;set;}
        public bool background {get;set;}
    }

    // Chrome passes --parent-window=0 when invoked from its service worker.
    static IntPtr ActiveChrome() {
        IntPtr h = GetForegroundWindow();
        uint pid;
        if (h == IntPtr.Zero || GetWindowThreadProcessId(h, out pid) == 0) return IntPtr.Zero;
        using (var app = System.Diagnostics.Process.GetProcessById((int)pid)) {
            return app.ProcessName.Equals("chrome",StringComparison.OrdinalIgnoreCase) ? h : IntPtr.Zero;
        }
    }

    // Only move the pointer within the unique matching renderer of the calling Chrome window.
    static IntPtr FindRenderer(IntPtr window, int[] p, out Rect bounds) {
        Rect view = new Rect();
        IntPtr found = IntPtr.Zero;
        int matches = 0;
        EnumChildWindows(window, delegate(IntPtr child, IntPtr unused) {
            var name = new StringBuilder(128);
            Rect r;
            GetClassName(child, name, name.Capacity);
            if (name.ToString() == "Chrome_RenderWidgetHostHWND" && IsWindowVisible(child) &&
                GetWindowRect(child, out r) && Math.Abs(r.Right-r.Left-p[2]) <= 3 &&
                Math.Abs(r.Bottom-r.Top-p[3]) <= 3) {
                matches++;
                view = r;
                found = child;
            }
            return true;
        }, IntPtr.Zero);
        bounds = view;
        return matches == 1 ? found : IntPtr.Zero;
    }

    static string Move(IntPtr parent, int[] p, int durationMs) {
        if (p == null || p.Length != 4 || p[0] < 0 || p[1] < 0 || p[0] >= p[2] || p[1] >= p[3] ||
            p[2] > 32768 || p[3] > 32768 || durationMs < 400 || durationMs > 4000) return "outside";
        IntPtr foreground = GetForegroundWindow();
        if (parent == IntPtr.Zero || foreground != GetAncestor(parent, 2)) return "focus";
        Rect view;
        IntPtr renderer = FindRenderer(foreground, p, out view);
        // A toolbar popup can be foreground while its owner hosts the quiz tab.
        if (renderer == IntPtr.Zero) {
            IntPtr owner = GetAncestor(foreground, 3);
            uint ownerPid, foregroundPid;
            if (owner == IntPtr.Zero || owner == foreground ||
                GetWindowThreadProcessId(owner, out ownerPid) == 0 ||
                GetWindowThreadProcessId(foreground, out foregroundPid) == 0 ||
                ownerPid != foregroundPid) return "viewport";
            renderer = FindRenderer(owner, p, out view);
        }
        if (renderer == IntPtr.Zero) return "viewport";
        Point start;
        if (!GetCursorPos(out start)) return "cursor";
        int x = Math.Min(view.Right-1, view.Left+p[0]), y = Math.Min(view.Bottom-1, view.Top+p[1]);
        IntPtr pipe = GetStdHandle(-10);
        string failed = Glide(start.X, start.Y, x, y, durationMs, (lastX, lastY, newX, newY) => {
            Point current;
            Rect now;
            uint pending;
            if (foreground != GetForegroundWindow()) return "focus";
            if (!IsWindowVisible(renderer) || !GetWindowRect(renderer, out now) ||
                now.Left != view.Left || now.Top != view.Top ||
                now.Right != view.Right || now.Bottom != view.Bottom) return "moved";
            if (!PeekNamedPipe(pipe, IntPtr.Zero, 0, IntPtr.Zero, out pending, IntPtr.Zero) || pending != 0 ||
                GetAsyncKeyState(1) < 0 || GetAsyncKeyState(2) < 0 || GetAsyncKeyState(4) < 0 ||
                GetAsyncKeyState(27) < 0 || !GetCursorPos(out current) ||
                Math.Abs(current.X-lastX) > 2 || Math.Abs(current.Y-lastY) > 2) return "interrupted";
            if ((newX != current.X || newY != current.Y) && !SetCursorPos(newX,newY)) return "cursor";
            return null;
        });
        if (failed != null) return failed;
        Point end;
        return GetCursorPos(out end) && end.X == x && end.Y == y ? null : "cursor";
    }

    // Measure elapsed time rather than counting frames: Windows timer resolution varies.
    internal static string Glide(int startX, int startY, int x, int y, int durationMs,
            Func<int,int,int,int,string> step) {
        int lastX = startX, lastY = startY;
        Stopwatch timer = Stopwatch.StartNew();
        while (true) {
            double t = Math.Min(1.0, timer.Elapsed.TotalMilliseconds / durationMs);
            double fraction = t*t*(3-2*t);
            int newX = (int)Math.Round(startX+(x-startX)*fraction);
            int newY = (int)Math.Round(startY+(y-startY)*fraction);
            string failed = step(lastX,lastY,newX,newY);
            if (failed != null || t >= 1) return failed;
            lastX = newX;
            lastY = newY;
            System.Threading.Thread.Sleep(10);
        }
    }

    static void Reply(JavaScriptSerializer json, object message) {
        var reply = Encoding.UTF8.GetBytes(json.Serialize(message));
        using (var output = new BinaryWriter(Console.OpenStandardOutput(), Encoding.UTF8, true)) {
            output.Write(reply.Length);
            output.Write(reply);
            output.Flush();
        }
    }

    static int Serve(BinaryReader input, JavaScriptSerializer json) {
        string folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "Programs", "Ollama");
        string exe = Path.Combine(folder, "ollama.exe");
        if (!File.Exists(exe)) {
            Reply(json, new {started=false, reason="missing"});
            return 0;
        }
        var info = new ProcessStartInfo(exe, "serve") {
            WorkingDirectory=folder, UseShellExecute=false, CreateNoWindow=true,
            RedirectStandardInput=true, RedirectStandardOutput=true, RedirectStandardError=true
        };
        info.EnvironmentVariables["OLLAMA_HOST"] = "127.0.0.1:11434";
        info.EnvironmentVariables["OLLAMA_ORIGINS"] = Origin.TrimEnd('/');
        string models = Environment.GetEnvironmentVariable("OLLAMA_MODELS", EnvironmentVariableTarget.User);
        // The desktop app can use a separate library without setting OLLAMA_MODELS.
        string config = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "models.txt");
        if (File.Exists(config)) {
            string path = File.ReadAllText(config).Trim();
            if (path.Length > 3 && path[1] == ':' && path[2] == '\\' &&
                Directory.Exists(Path.Combine(path, "manifests"))) models = path;
        }
        if (!String.IsNullOrEmpty(models)) info.EnvironmentVariables["OLLAMA_MODELS"] = models;
        using (var server = Process.Start(info)) {
            try {
                server.StandardInput.Close();
                server.BeginOutputReadLine();
                server.BeginErrorReadLine();
                Reply(json, new {started=true});
                // EOF or an explicit disconnect ends only the process we started.
                try { input.ReadByte(); } catch (EndOfStreamException) {}
            } finally {
                if (!server.HasExited) server.Kill();
            }
        }
        return 0;
    }

    static int Main(string[] args) {
        if (args.Length < 1 || args[0] != Origin) return 1;
        try {
            var input = new BinaryReader(Console.OpenStandardInput());
            int size = input.ReadInt32();
            if (size <= 0 || size > 1024) return 2;
            var bytes = input.ReadBytes(size);
            if (bytes.Length != size) return 2;
            var json = new JavaScriptSerializer();
            var msg = json.Deserialize<Request>(Encoding.UTF8.GetString(bytes));
            if (msg.startOllama) return Serve(input, json);
            long handle = 0;
            foreach (string arg in args) {
                if (arg.StartsWith("--parent-window=")) long.TryParse(arg.Substring(16), out handle);
            }
            SetProcessDpiAwarenessContext(new IntPtr(-4));
            IntPtr parent = handle == 0 && msg.background ? ActiveChrome() : new IntPtr(handle);
            string reason = msg.ping ? null : Move(parent, msg.target, msg.durationMs);
            Reply(json, new {ok = reason == null, version = 2, reason = reason});
            return 0;
        } catch { return 3; }
    }
}
