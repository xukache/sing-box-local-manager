using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace SingBoxWinTray
{
    internal static class NativeWin32
    {
        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool DestroyIcon(IntPtr hIcon);

        [DllImport("user32.dll")]
        public static extern bool SetProcessDPIAware();
    }

    internal sealed class TrayApp : ApplicationContext
    {
        private readonly JavaScriptSerializer _json = new JavaScriptSerializer { MaxJsonLength = 8 * 1024 * 1024 };
        private readonly NotifyIcon _tray;
        private readonly ContextMenuStrip _menu;
        private readonly System.Windows.Forms.Timer _pollTimer;
        private readonly Control _invoker;

        private readonly Icon _iconActive;
        private readonly Icon _iconLocal;
        private readonly Icon _iconStopped;
        private readonly Icon _iconError;
        private readonly Font _boldMenuFont;

        private readonly object _stateLock = new object();
        private Dictionary<string, object> _state;
        private DateTime _lastFetchAt = DateTime.MinValue;
        private DateTime _lastOpenAt = DateTime.MinValue;
        private volatile bool _fetching;
        private volatile bool _exiting;

        private volatile int _port;
        private volatile string _token = "";
        private volatile int _parentPid;

        public TrayApp()
        {
            _invoker = new Control();
            IntPtr handle = _invoker.Handle; // Force handle creation on UI thread

            _iconActive = CreateBadgeIcon(Color.FromArgb(16, 185, 129), true);   // Emerald green
            _iconLocal = CreateBadgeIcon(Color.FromArgb(59, 130, 246), true);    // Sky blue
            _iconStopped = CreateBadgeIcon(Color.FromArgb(113, 113, 122), false);// Neutral zinc
            _iconError = CreateBadgeIcon(Color.FromArgb(239, 68, 68), false);    // Red

            _menu = new ContextMenuStrip();
            _menu.ShowImageMargin = true;
            _menu.Opening += OnMenuOpening;
            _boldMenuFont = new Font(_menu.Font, FontStyle.Bold);

            _tray = new NotifyIcon();
            _tray.Icon = _iconStopped;
            _tray.Text = "sing-box 管理器 · 启动中";
            _tray.ContextMenuStrip = _menu;
            _tray.Visible = true;
            _tray.MouseUp += OnTrayMouseUp;

            _pollTimer = new System.Windows.Forms.Timer();
            _pollTimer.Interval = 6000;
            _pollTimer.Tick += OnPollTick;
            _pollTimer.Start();

            Thread stdinThread = new Thread(ReadStdinLoop);
            stdinThread.IsBackground = true;
            stdinThread.Start();
        }

        private static Icon CreateBadgeIcon(Color fillColor, bool running)
        {
            using (Bitmap bmp = new Bitmap(32, 32))
            {
                using (Graphics g = Graphics.FromImage(bmp))
                {
                    g.SmoothingMode = SmoothingMode.AntiAlias;
                    g.Clear(Color.Transparent);

                    using (SolidBrush bg = new SolidBrush(fillColor))
                    {
                        g.FillEllipse(bg, 2, 2, 28, 28);
                    }
                    using (Pen ring = new Pen(Color.FromArgb(65, 255, 255, 255), 1.5f))
                    {
                        g.DrawEllipse(ring, 3, 3, 26, 26);
                    }
                    using (SolidBrush fg = new SolidBrush(Color.White))
                    {
                        if (running)
                        {
                            // Crisp stylized lightning / tunnel chevron
                            PointF[] bolt = new PointF[]
                            {
                                new PointF(18.5f, 6.5f),
                                new PointF(10.0f, 17.5f),
                                new PointF(15.5f, 17.5f),
                                new PointF(13.5f, 25.5f),
                                new PointF(22.0f, 14.5f),
                                new PointF(16.5f, 14.5f)
                            };
                            g.FillPolygon(fg, bolt);
                        }
                        else
                        {
                            // Minimal pause / idle center dot
                            g.FillEllipse(fg, 11.5f, 11.5f, 9f, 9f);
                        }
                    }
                }
                IntPtr hIcon = bmp.GetHicon();
                try
                {
                    using (Icon tmp = Icon.FromHandle(hIcon))
                    {
                        return (Icon)tmp.Clone();
                    }
                }
                finally
                {
                    NativeWin32.DestroyIcon(hIcon);
                }
            }
        }

        private void OnUi(Action action)
        {
            if (_exiting) return;
            try
            {
                if (_invoker.IsDisposed || !_invoker.IsHandleCreated) return;
                if (_invoker.InvokeRequired) _invoker.BeginInvoke(action);
                else action();
            }
            catch { }
        }

        private void ReadStdinLoop()
        {
            try
            {
                using (StreamReader reader = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false)))
                {
                    string line;
                    while ((line = reader.ReadLine()) != null)
                    {
                        string trimmed = line.Trim();
                        if (trimmed.Length == 0) continue;
                        HandleCommand(trimmed);
                    }
                }
            }
            catch { }
            // Parent closed stdin or crashed -> exit cleanly without leaving ghost icon
            OnUi(Shutdown);
        }

        private void HandleCommand(string rawJson)
        {
            Dictionary<string, object> msg;
            try
            {
                msg = _json.DeserializeObject(rawJson) as Dictionary<string, object>;
            }
            catch { return; }
            if (msg == null) return;

            string type = GetString(msg, "type", "");
            if (type == "init")
            {
                _port = GetInt(msg, "port", 0);
                _token = GetString(msg, "token", "");
                _parentPid = GetInt(msg, "parentPid", 0);
                TriggerRefresh(true);
            }
            else if (type == "notify")
            {
                string title = GetString(msg, "title", "sing-box 管理器");
                string body = GetString(msg, "message", "");
                if (!string.IsNullOrEmpty(body))
                {
                    OnUi(delegate { ShowBalloon(title, body, ToolTipIcon.Info); });
                }
            }
            else if (type == "refresh")
            {
                TriggerRefresh(true);
            }
            else if (type == "quit")
            {
                OnUi(Shutdown);
            }
        }

        private void OnPollTick(object sender, EventArgs e)
        {
            if (_exiting) return;
            if (_parentPid > 0 && !IsProcessAlive(_parentPid))
            {
                Shutdown();
                return;
            }
            TriggerRefresh(false);
        }

        private static bool IsProcessAlive(int pid)
        {
            try
            {
                using (Process p = Process.GetProcessById(pid))
                {
                    return !p.HasExited;
                }
            }
            catch { return false; }
        }

        private void OnTrayMouseUp(object sender, MouseEventArgs e)
        {
            if (e.Button == MouseButtons.Left)
            {
                DateTime now = DateTime.UtcNow;
                if ((now - _lastOpenAt).TotalMilliseconds < 700) return;
                _lastOpenAt = now;
                OpenDashboard();
            }
        }

        private void OpenDashboard()
        {
            if (_port <= 0) return;
            string url = "http://127.0.0.1:" + _port + "/";
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo(url);
                psi.UseShellExecute = true;
                Process.Start(psi);
            }
            catch { }
        }

        private void TriggerRefresh(bool force)
        {
            if (_exiting || _port <= 0 || string.IsNullOrEmpty(_token)) return;
            if (_fetching) return;
            if (!force && (DateTime.UtcNow - _lastFetchAt).TotalSeconds < 2.0) return;
            _fetching = true;

            ThreadPool.QueueUserWorkItem(delegate
            {
                try
                {
                    Dictionary<string, object> next = RequestJson("GET", "/api/state", null, 5000);
                    if (next != null)
                    {
                        lock (_stateLock)
                        {
                            _state = next;
                            _lastFetchAt = DateTime.UtcNow;
                        }
                        OnUi(UpdateIconAndTooltip);
                    }
                }
                catch { }
                finally
                {
                    _fetching = false;
                }
            });
        }

        private Dictionary<string, object> GetCachedState()
        {
            lock (_stateLock) { return _state; }
        }

        private void UpdateIconAndTooltip()
        {
            if (_exiting) return;
            Dictionary<string, object> st = GetCachedState();
            if (st == null) return;

            string phase = GetString(st, "phase", "stopped");
            Dictionary<string, object> proxy = GetDict(st, "proxy");
            bool proxyOn = proxy != null && GetBool(proxy, "enabled", false);
            string mode = GetString(st, "mode", "rule");
            string currentNode = GetString(st, "currentNode", "");

            Icon nextIcon = _iconStopped;
            string statusText = "已停止";
            if (phase == "running")
            {
                nextIcon = proxyOn ? _iconActive : _iconLocal;
                statusText = proxyOn ? "运行中" : "仅本地";
            }
            else if (phase == "starting")
            {
                nextIcon = _iconLocal;
                statusText = "启动中";
            }
            else if (phase == "error")
            {
                nextIcon = _iconError;
                statusText = "异常";
            }

            if (_tray.Icon != nextIcon) _tray.Icon = nextIcon;

            string modeLabel = mode == "global" ? "全局" : (mode == "direct" ? "直连" : "规则");
            string tip = "sing-box · " + statusText + " · " + modeLabel;
            if (phase == "running" && !string.IsNullOrEmpty(currentNode))
            {
                tip = tip + "\n" + currentNode;
            }
            _tray.Text = TruncateTooltip(tip);
        }

        private static string TruncateTooltip(string text)
        {
            if (string.IsNullOrEmpty(text)) return "sing-box 管理器";
            // Windows NotifyIcon.Text limit is 63 characters
            if (text.Length <= 63) return text;
            return text.Substring(0, 60) + "...";
        }

        private void OnMenuOpening(object sender, System.ComponentModel.CancelEventArgs e)
        {
            TriggerRefresh(false);
            RebuildMenu();
        }

        private void RebuildMenu()
        {
            _menu.Items.Clear();
            Dictionary<string, object> st = GetCachedState();
            string phase = st != null ? GetString(st, "phase", "stopped") : "stopped";
            bool running = phase == "running";
            Dictionary<string, object> proxy = st != null ? GetDict(st, "proxy") : null;
            bool proxyOn = proxy != null && GetBool(proxy, "enabled", false);
            string mode = st != null ? GetString(st, "mode", "rule") : "rule";
            string currentNode = st != null ? GetString(st, "currentNode", "") : "";
            Dictionary<string, object> policy = st != null ? GetDict(st, "policy") : null;
            bool policyEnabled = policy != null && GetBool(policy, "enabled", false);

            // Status header
            string headerText = running
                ? ("运行中" + (string.IsNullOrEmpty(currentNode) ? "" : " · " + Shorten(currentNode, 26)))
                : (phase == "error" ? "状态：异常（请打开面板查看）" : "状态：代理已停止");
            ToolStripMenuItem headerItem = new ToolStripMenuItem(headerText);
            headerItem.Enabled = false;
            _menu.Items.Add(headerItem);

            // Open Dashboard (bold)
            ToolStripMenuItem openItem = new ToolStripMenuItem("打开管理面板");
            openItem.Font = _boldMenuFont;
            openItem.Click += delegate { OpenDashboard(); };
            _menu.Items.Add(openItem);

            _menu.Items.Add(new ToolStripSeparator());

            // Start / Stop proxy
            ToolStripMenuItem powerItem = new ToolStripMenuItem(running ? "停止代理" : "启动代理");
            powerItem.Click += delegate
            {
                PostAction(running ? "/api/stop" : "/api/start", "{}", running ? "已停止代理" : "已启动代理", 30000);
            };
            _menu.Items.Add(powerItem);

            // System proxy toggle
            ToolStripMenuItem sysProxyItem = new ToolStripMenuItem("系统代理");
            sysProxyItem.Checked = proxyOn;
            sysProxyItem.Click += delegate
            {
                bool nextEnabled = !proxyOn;
                PostAction("/api/proxy", "{\"enabled\":" + (nextEnabled ? "true" : "false") + "}",
                    nextEnabled ? "系统代理已开启" : "系统代理已关闭", 20000);
            };
            _menu.Items.Add(sysProxyItem);

            // Mode submenu
            ToolStripMenuItem modeMenu = new ToolStripMenuItem("代理模式");
            AddModeItem(modeMenu, "规则模式（推荐）", "rule", mode);
            AddModeItem(modeMenu, "全局代理", "global", mode);
            AddModeItem(modeMenu, "全部直连", "direct", mode);
            _menu.Items.Add(modeMenu);

            // Node group switching submenu
            if (running && st != null)
            {
                if (policyEnabled)
                {
                    ArrayList customGroups = GetList(st, "customGroups");
                    if (customGroups != null && customGroups.Count > 0)
                    {
                        ToolStripMenuItem groupsMenu = new ToolStripMenuItem("切换节点");
                        foreach (object rawGrp in customGroups)
                        {
                            Dictionary<string, object> grp = rawGrp as Dictionary<string, object>;
                            if (grp == null) continue;
                            string gid = GetString(grp, "id", "");
                            string gname = GetString(grp, "name", gid);
                            string currentTag = GetString(grp, "currentTag", "");
                            ToolStripMenuItem sub = new ToolStripMenuItem(
                                string.IsNullOrEmpty(currentTag) ? gname : (gname + "  [" + Shorten(currentTag, 18) + "]")
                            );
                            ArrayList members = GetList(grp, "members");
                            if (members != null)
                            {
                                List<Dictionary<string, object>> sorted = new List<Dictionary<string, object>>();
                                foreach (object rawM in members)
                                {
                                    Dictionary<string, object> m = rawM as Dictionary<string, object>;
                                    if (m != null) sorted.Add(m);
                                }
                                sorted.Sort(delegate(Dictionary<string, object> a, Dictionary<string, object> b)
                                {
                                    int da = GetInt(a, "delay", int.MaxValue);
                                    int db = GetInt(b, "delay", int.MaxValue);
                                    if (da <= 0) da = int.MaxValue;
                                    if (db <= 0) db = int.MaxValue;
                                    return da.CompareTo(db);
                                });

                                int limit = Math.Min(sorted.Count, 24);
                                for (int i = 0; i < limit; i++)
                                {
                                    Dictionary<string, object> m = sorted[i];
                                    string outTag = GetString(m, "outboundTag", "");
                                    string label = GetString(m, "label", outTag);
                                    int delay = GetInt(m, "delay", 0);
                                    string text = delay > 0 ? (label + "  (" + delay + " ms)") : label;
                                    ToolStripMenuItem mi = new ToolStripMenuItem(text);
                                    mi.Checked = !string.IsNullOrEmpty(currentTag) && string.Equals(outTag, currentTag, StringComparison.Ordinal);
                                    string capturedGid = gid;
                                    string capturedTag = outTag;
                                    string capturedLabel = label;
                                    string capturedGname = gname;
                                    mi.Click += delegate
                                    {
                                        Dictionary<string, object> payload = new Dictionary<string, object>();
                                        payload["groupId"] = capturedGid;
                                        payload["member"] = capturedTag;
                                        PostAction("/api/groups/select", _json.Serialize(payload),
                                            capturedGname + " 已切至 " + capturedLabel, 15000);
                                    };
                                    sub.DropDownItems.Add(mi);
                                }
                                if (sorted.Count > limit)
                                {
                                    ToolStripMenuItem more = new ToolStripMenuItem("更多节点请在管理面板查看…");
                                    more.Click += delegate { OpenDashboard(); };
                                    sub.DropDownItems.Add(new ToolStripSeparator());
                                    sub.DropDownItems.Add(more);
                                }
                            }
                            groupsMenu.DropDownItems.Add(sub);
                        }
                        _menu.Items.Add(groupsMenu);
                    }

                    ToolStripMenuItem checkItem = new ToolStripMenuItem("立即巡检节点组");
                    checkItem.Click += delegate
                    {
                        ShowBalloon("sing-box 管理器", "正在巡检节点组延迟…", ToolTipIcon.Info);
                        PostAction("/api/groups/check", "{}", "节点组巡检已完成", 60000);
                    };
                    _menu.Items.Add(checkItem);
                }
                else
                {
                    ArrayList nodes = GetList(st, "nodes");
                    if (nodes != null && nodes.Count > 0)
                    {
                        ToolStripMenuItem nodesMenu = new ToolStripMenuItem("切换节点");
                        int limit = Math.Min(nodes.Count, 24);
                        for (int i = 0; i < limit; i++)
                        {
                            Dictionary<string, object> n = nodes[i] as Dictionary<string, object>;
                            if (n == null) continue;
                            string nName = GetString(n, "name", "");
                            int delay = GetInt(n, "delay", 0);
                            string text = delay > 0 ? (nName + "  (" + delay + " ms)") : nName;
                            ToolStripMenuItem mi = new ToolStripMenuItem(text);
                            mi.Checked = !string.IsNullOrEmpty(currentNode) && string.Equals(nName, currentNode, StringComparison.Ordinal);
                            string capturedName = nName;
                            mi.Click += delegate
                            {
                                Dictionary<string, object> payload = new Dictionary<string, object>();
                                payload["name"] = capturedName;
                                PostAction("/api/select", _json.Serialize(payload), "已切换至 " + capturedName, 15000);
                            };
                            nodesMenu.DropDownItems.Add(mi);
                        }
                        _menu.Items.Add(nodesMenu);
                    }
                }
            }

            if (running)
            {
                ToolStripMenuItem restartItem = new ToolStripMenuItem("重启内核");
                restartItem.Click += delegate
                {
                    PostAction("/api/restart", "{}", "sing-box 内核已重启", 30000);
                };
                _menu.Items.Add(restartItem);
            }

            _menu.Items.Add(new ToolStripSeparator());

            ToolStripMenuItem exitItem = new ToolStripMenuItem("退出管理器");
            exitItem.Click += delegate
            {
                RequestExitManager();
            };
            _menu.Items.Add(exitItem);
        }

        private void AddModeItem(ToolStripMenuItem parent, string label, string value, string currentMode)
        {
            ToolStripMenuItem item = new ToolStripMenuItem(label);
            item.Checked = string.Equals(value, currentMode, StringComparison.OrdinalIgnoreCase);
            item.Click += delegate
            {
                PostAction("/api/mode", "{\"mode\":\"" + value + "\"}", "已切换至" + label, 15000);
            };
            parent.DropDownItems.Add(item);
        }

        private void PostAction(string route, string jsonBody, string successMessage, int timeoutMs)
        {
            if (_exiting || _port <= 0 || string.IsNullOrEmpty(_token)) return;
            ThreadPool.QueueUserWorkItem(delegate
            {
                try
                {
                    RequestJson("POST", route, jsonBody, timeoutMs);
                    TriggerRefresh(true);
                    if (!string.IsNullOrEmpty(successMessage))
                    {
                        OnUi(delegate { ShowBalloon("sing-box 管理器", successMessage, ToolTipIcon.Info); });
                    }
                }
                catch (Exception ex)
                {
                    string err = ex.Message;
                    OnUi(delegate { ShowBalloon("sing-box 操作失败", err, ToolTipIcon.Warning); });
                    TriggerRefresh(true);
                }
            });
        }

        private void RequestExitManager()
        {
            if (_exiting) return;
            ThreadPool.QueueUserWorkItem(delegate
            {
                try
                {
                    RequestJson("POST", "/api/exit", "{}", 15000);
                    OnUi(Shutdown);
                }
                catch (Exception ex)
                {
                    string err = ex.Message;
                    OnUi(delegate { ShowBalloon("无法退出管理器", err, ToolTipIcon.Warning); });
                }
            });
        }

        private Dictionary<string, object> RequestJson(string method, string route, string jsonBody, int timeoutMs)
        {
            string url = "http://127.0.0.1:" + _port + route;
            HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
            req.Method = method;
            req.Proxy = null; // Critical: never route localhost control calls through system proxy
            req.Timeout = timeoutMs;
            req.ReadWriteTimeout = timeoutMs;
            req.Headers["X-Manager-Token"] = _token;

            if (method == "POST")
            {
                req.ContentType = "application/json; charset=utf-8";
                byte[] bytes = Encoding.UTF8.GetBytes(string.IsNullOrEmpty(jsonBody) ? "{}" : jsonBody);
                req.ContentLength = bytes.Length;
                using (Stream s = req.GetRequestStream())
                {
                    s.Write(bytes, 0, bytes.Length);
                }
            }

            try
            {
                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                using (StreamReader sr = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
                {
                    string body = sr.ReadToEnd();
                    return string.IsNullOrEmpty(body) ? null : (_json.DeserializeObject(body) as Dictionary<string, object>);
                }
            }
            catch (WebException wex)
            {
                string errText = wex.Message;
                if (wex.Response != null)
                {
                    try
                    {
                        using (StreamReader sr = new StreamReader(wex.Response.GetResponseStream(), Encoding.UTF8))
                        {
                            Dictionary<string, object> errObj = _json.DeserializeObject(sr.ReadToEnd()) as Dictionary<string, object>;
                            if (errObj != null && errObj.ContainsKey("error"))
                            {
                                errText = Convert.ToString(errObj["error"]);
                            }
                        }
                    }
                    catch { }
                }
                throw new InvalidOperationException(errText);
            }
        }

        private void ShowBalloon(string title, string message, ToolTipIcon icon)
        {
            if (_exiting) return;
            try
            {
                _tray.BalloonTipIcon = icon;
                _tray.BalloonTipTitle = string.IsNullOrEmpty(title) ? "sing-box 管理器" : title;
                _tray.BalloonTipText = message;
                _tray.ShowBalloonTip(4000);
            }
            catch { }
        }

        private void Shutdown()
        {
            if (_exiting) return;
            _exiting = true;
            try { _pollTimer.Stop(); _pollTimer.Dispose(); } catch { }
            try { _tray.Visible = false; _tray.Dispose(); } catch { }
            try { _menu.Dispose(); } catch { }
            try { _iconActive.Dispose(); _iconLocal.Dispose(); _iconStopped.Dispose(); _iconError.Dispose(); } catch { }
            try { _boldMenuFont.Dispose(); } catch { }
            try { _invoker.Dispose(); } catch { }
            ExitThread();
        }

        private static string Shorten(string text, int max)
        {
            if (string.IsNullOrEmpty(text) || text.Length <= max) return text;
            return text.Substring(0, max - 1) + "…";
        }

        private static string GetString(Dictionary<string, object> dict, string key, string fallback)
        {
            object val;
            if (dict != null && dict.TryGetValue(key, out val) && val != null) return Convert.ToString(val);
            return fallback;
        }

        private static int GetInt(Dictionary<string, object> dict, string key, int fallback)
        {
            object val;
            if (dict != null && dict.TryGetValue(key, out val) && val != null)
            {
                try { return Convert.ToInt32(val); } catch { }
            }
            return fallback;
        }

        private static bool GetBool(Dictionary<string, object> dict, string key, bool fallback)
        {
            object val;
            if (dict != null && dict.TryGetValue(key, out val) && val != null)
            {
                try { return Convert.ToBoolean(val); } catch { }
            }
            return fallback;
        }

        private static Dictionary<string, object> GetDict(Dictionary<string, object> dict, string key)
        {
            object val;
            return (dict != null && dict.TryGetValue(key, out val)) ? (val as Dictionary<string, object>) : null;
        }

        private static ArrayList GetList(Dictionary<string, object> dict, string key)
        {
            object val;
            if (dict == null || !dict.TryGetValue(key, out val) || val == null) return null;
            ArrayList list = val as ArrayList;
            if (list != null) return list;
            object[] arr = val as object[];
            return arr != null ? new ArrayList(arr) : null;
        }
    }

    internal static class Program
    {
        [STAThread]
        private static void Main()
        {
            try { NativeWin32.SetProcessDPIAware(); } catch { }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new TrayApp());
        }
    }
}
