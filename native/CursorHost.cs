using System;
using System.IO;
using System.Text;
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

    public class Request { public int[] point {get;set;} public bool ping {get;set;} public bool background {get;set;} }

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
    static bool Move(IntPtr parent, int[] p) {
        if (p == null || p.Length != 4 || p[0] < 0 || p[1] < 0 ||
            p[0] >= p[2] || p[1] >= p[3] || p[2] > 32768 || p[3] > 32768) return false;
        IntPtr window = GetAncestor(parent, 2);
        if (window == IntPtr.Zero || window != GetForegroundWindow()) return false;
        Rect view = new Rect();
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
            }
            return true;
        }, IntPtr.Zero);
        Point start;
        if (matches != 1 || !GetCursorPos(out start)) return false;
        int x = Math.Min(view.Right-1, view.Left+p[0]), y = Math.Min(view.Bottom-1, view.Top+p[1]);
        int lastX = start.X, lastY = start.Y;
        for (int step = 1; step <= 16; step++) {
            Point current;
            if (window != GetForegroundWindow() || GetAsyncKeyState(1) < 0 || GetAsyncKeyState(2) < 0 ||
                GetAsyncKeyState(4) < 0 || GetAsyncKeyState(27) < 0 || !GetCursorPos(out current) ||
                Math.Abs(current.X-lastX) > 4 || Math.Abs(current.Y-lastY) > 4) return false;
            double t = step / 16.0;
            double fraction = t*t*(3-2*t);
            lastX = (int)Math.Round(start.X+(x-start.X)*fraction);
            lastY = (int)Math.Round(start.Y+(y-start.Y)*fraction);
            if (!SetCursorPos(lastX,lastY)) return false;
            if (step < 16) System.Threading.Thread.Sleep(12);
        }
        return true;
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
            long handle = 0;
            foreach (string arg in args) {
                if (arg.StartsWith("--parent-window=")) long.TryParse(arg.Substring(16), out handle);
            }
            SetProcessDpiAwarenessContext(new IntPtr(-4));
            IntPtr parent = handle == 0 && msg.background ? ActiveChrome() : new IntPtr(handle);
            bool ok = msg.ping || Move(parent, msg.point);
            var reply = Encoding.UTF8.GetBytes(json.Serialize(new {ok = ok}));
            using (var output = new BinaryWriter(Console.OpenStandardOutput())) {
                output.Write(reply.Length);
                output.Write(reply);
            }
            return 0;
        } catch { return 3; }
    }
}
