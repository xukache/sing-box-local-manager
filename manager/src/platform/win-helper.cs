using System;
using System.Collections;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

namespace SingBoxWinHelper
{
    internal static class NativeMethods
    {
        public const int INTERNET_OPTION_SETTINGS_CHANGED = 39;
        public const int INTERNET_OPTION_REFRESH = 37;

        [DllImport("wininet.dll", SetLastError = true)]
        public static extern bool InternetSetOption(IntPtr hInternet, int dwOption, IntPtr lpBuffer, int dwBufferLength);
    }

    internal static class Program
    {
        private const string RegistryPath = @"Software\Microsoft\Windows\CurrentVersion\Internet Settings";
        private static readonly string[] Names = new[] { "ProxyEnable", "ProxyServer", "ProxyOverride", "AutoConfigURL", "AutoDetect" };
        private static readonly Regex BypassPattern = new Regex(@"^(\*\.)?[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$", RegexOptions.Compiled);
        private static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 4 * 1024 * 1024 };
        private static bool IsDaemonMode = false;

        [STAThread]
        private static int Main(string[] args)
        {
            Console.OutputEncoding = new UTF8Encoding(false);
            try
            {
                if (args.Length == 0) throw new InvalidOperationException("Missing command.");
                string command = args[0].ToLowerInvariant();
                if (command == "--daemon" || command == "daemon")
                {
                    return RunDaemon();
                }
                Dictionary<string, string> opts = ParseArgs(args, 1);

                if (command == "proxy")
                {
                    object result = HandleProxy(opts);
                    Console.WriteLine(Json.Serialize(result));
                    return 0;
                }
                if (command == "startup")
                {
                    object result = HandleStartup(opts);
                    Console.WriteLine(Json.Serialize(result));
                    return 0;
                }
                if (command == "notify")
                {
                    object result = HandleNotify(opts);
                    Console.WriteLine(Json.Serialize(result));
                    return 0;
                }
                throw new InvalidOperationException("Unknown command: " + command);
            }
            catch (Exception ex)
            {
                Dictionary<string, object> err = new Dictionary<string, object>();
                err["error"] = ex.Message;
                Console.WriteLine(Json.Serialize(err));
                return 1;
            }
        }

        private static int RunDaemon()
        {
            IsDaemonMode = true;
            Console.InputEncoding = new UTF8Encoding(false);
            Console.OutputEncoding = new UTF8Encoding(false);
            string line;
            while ((line = Console.ReadLine()) != null)
            {
                if (line.Trim().Length == 0) continue;
                Dictionary<string, object> response = new Dictionary<string, object>();
                try
                {
                    Dictionary<string, object> req = Json.DeserializeObject(line) as Dictionary<string, object>;
                    if (req == null) throw new InvalidOperationException("Invalid request payload.");
                    if (req.ContainsKey("id")) response["id"] = req["id"];
                    string cmd = req.ContainsKey("command") ? Convert.ToString(req["command"]).ToLowerInvariant() : "";
                    if (cmd == "ping")
                    {
                        Dictionary<string, object> pong = new Dictionary<string, object>();
                        pong["ok"] = true;
                        response["ok"] = true;
                        response["result"] = pong;
                    }
                    else if (cmd == "quit")
                    {
                        response["ok"] = true;
                        Console.WriteLine(Json.Serialize(response));
                        Console.Out.Flush();
                        return 0;
                    }
                    else
                    {
                        Dictionary<string, string> opts = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                        object rawArgs;
                        if (req.TryGetValue("args", out rawArgs))
                        {
                            Dictionary<string, object> argDict = rawArgs as Dictionary<string, object>;
                            if (argDict != null)
                            {
                                foreach (KeyValuePair<string, object> kv in argDict)
                                {
                                    opts[kv.Key] = kv.Value == null ? "" : Convert.ToString(kv.Value);
                                }
                            }
                        }
                        object result;
                        if (cmd == "proxy") result = HandleProxy(opts);
                        else if (cmd == "startup") result = HandleStartup(opts);
                        else if (cmd == "notify") result = HandleNotify(opts);
                        else throw new InvalidOperationException("Unknown command: " + cmd);
                        response["ok"] = true;
                        response["result"] = result;
                    }
                }
                catch (Exception ex)
                {
                    response["ok"] = false;
                    response["error"] = ex.Message;
                }
                Console.WriteLine(Json.Serialize(response));
                Console.Out.Flush();
            }
            return 0;
        }

        private static Dictionary<string, string> ParseArgs(string[] args, int startIndex)
        {
            Dictionary<string, string> map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            for (int i = startIndex; i < args.Length; i++)
            {
                string key = args[i];
                if (key.StartsWith("-") && key.Length > 1)
                {
                    string name = key.Substring(1);
                    string val = (i + 1 < args.Length) ? args[++i] : "";
                    map[name] = val;
                }
            }
            return map;
        }

        private static string GetOpt(Dictionary<string, string> opts, string key, string fallback)
        {
            string val;
            return opts.TryGetValue(key, out val) ? val : fallback;
        }

        // --- Proxy management (schema 1 identical to windows-proxy.ps1) ---

        private static Dictionary<string, object> MakeEntry(bool exists, string kind, object value)
        {
            Dictionary<string, object> entry = new Dictionary<string, object>();
            entry["exists"] = exists;
            entry["kind"] = kind;
            entry["value"] = value;
            return entry;
        }

        private static Dictionary<string, Dictionary<string, object>> ReadValues()
        {
            using (RegistryKey key = Registry.CurrentUser.OpenSubKey(RegistryPath, false))
            {
                if (key == null) throw new InvalidOperationException("Windows Internet Settings is unavailable.");
                HashSet<string> existing = new HashSet<string>(key.GetValueNames(), StringComparer.OrdinalIgnoreCase);
                Dictionary<string, Dictionary<string, object>> values = new Dictionary<string, Dictionary<string, object>>();
                foreach (string name in Names)
                {
                    bool found = existing.Contains(name);
                    if (found)
                    {
                        string kind = key.GetValueKind(name).ToString();
                        object val = key.GetValue(name, null, RegistryValueOptions.DoNotExpandEnvironmentNames);
                        if (kind == "DWord" && val != null) val = Convert.ToInt32(val);
                        values[name] = MakeEntry(true, kind, val);
                    }
                    else
                    {
                        values[name] = MakeEntry(false, "String", null);
                    }
                }
                return values;
            }
        }

        private static void WriteValues(Dictionary<string, Dictionary<string, object>> values)
        {
            using (RegistryKey key = Registry.CurrentUser.OpenSubKey(
                RegistryPath,
                RegistryKeyPermissionCheck.ReadWriteSubTree,
                System.Security.AccessControl.RegistryRights.SetValue))
            {
                if (key == null) throw new InvalidOperationException("Current-user proxy settings cannot be changed.");
                foreach (string name in Names)
                {
                    Dictionary<string, object> entry = values[name];
                    bool exists = Convert.ToBoolean(entry["exists"]);
                    if (exists)
                    {
                        string kindName = Convert.ToString(entry["kind"]);
                        RegistryValueKind kind = (RegistryValueKind)Enum.Parse(typeof(RegistryValueKind), kindName);
                        object raw = entry["value"];
                        object val = (kindName == "DWord") ? (object)Convert.ToInt32(raw) : (raw == null ? "" : Convert.ToString(raw));
                        key.SetValue(name, val, kind);
                    }
                    else
                    {
                        key.DeleteValue(name, false);
                    }
                }
            }
        }

        private static void NotifyWindowsProxy()
        {
            bool changed = NativeMethods.InternetSetOption(IntPtr.Zero, NativeMethods.INTERNET_OPTION_SETTINGS_CHANGED, IntPtr.Zero, 0);
            bool refreshed = NativeMethods.InternetSetOption(IntPtr.Zero, NativeMethods.INTERNET_OPTION_REFRESH, IntPtr.Zero, 0);
            if (!changed || !refreshed) throw new InvalidOperationException("Windows could not refresh proxy settings.");
        }

        private static bool EntryEquals(Dictionary<string, object> left, Dictionary<string, object> right)
        {
            bool lExists = Convert.ToBoolean(left["exists"]);
            bool rExists = Convert.ToBoolean(right["exists"]);
            if (lExists != rExists) return false;
            if (!lExists) return true;
            string lKind = Convert.ToString(left["kind"]);
            string rKind = Convert.ToString(right["kind"]);
            if (!string.Equals(lKind, rKind, StringComparison.Ordinal)) return false;
            string lVal = left["value"] == null ? "" : Convert.ToString(left["value"]);
            string rVal = right["value"] == null ? "" : Convert.ToString(right["value"]);
            return string.Equals(lVal, rVal, StringComparison.Ordinal);
        }

        private static bool ValuesMatch(
            Dictionary<string, Dictionary<string, object>> actual,
            Dictionary<string, Dictionary<string, object>> expected)
        {
            foreach (string name in Names)
            {
                Dictionary<string, object> a = actual[name];
                Dictionary<string, object> e = expected[name];
                if (name == "AutoDetect")
                {
                    bool actualOff = !Convert.ToBoolean(a["exists"]) ||
                        (string.Equals(Convert.ToString(a["kind"]), "DWord", StringComparison.Ordinal) && Convert.ToInt32(a["value"]) == 0);
                    bool expectedOff = !Convert.ToBoolean(e["exists"]) ||
                        (string.Equals(Convert.ToString(e["kind"]), "DWord", StringComparison.Ordinal) && Convert.ToInt32(e["value"]) == 0);
                    if (actualOff && expectedOff) continue;
                }
                if (!EntryEquals(a, e)) return false;
            }
            return true;
        }

        private static Dictionary<string, Dictionary<string, object>> ParseGroup(object rawGroup)
        {
            Dictionary<string, object> dict = rawGroup as Dictionary<string, object>;
            if (dict == null) throw new InvalidOperationException("Invalid proxy recovery record.");
            Dictionary<string, Dictionary<string, object>> parsed = new Dictionary<string, Dictionary<string, object>>();
            foreach (string name in Names)
            {
                object rawEntry;
                if (!dict.TryGetValue(name, out rawEntry)) throw new InvalidOperationException("Invalid proxy recovery record.");
                Dictionary<string, object> entry = rawEntry as Dictionary<string, object>;
                if (entry == null) throw new InvalidOperationException("Invalid proxy recovery record.");
                string kind = entry.ContainsKey("kind") ? Convert.ToString(entry["kind"]) : "";
                if (kind != "String" && kind != "ExpandString" && kind != "DWord")
                {
                    throw new InvalidOperationException("Invalid proxy recovery record.");
                }
                bool exists = entry.ContainsKey("exists") && Convert.ToBoolean(entry["exists"]);
                object val = entry.ContainsKey("value") ? entry["value"] : null;
                if (exists && kind == "DWord" && val != null) val = Convert.ToInt32(val);
                parsed[name] = MakeEntry(exists, kind, val);
            }
            return parsed;
        }

        private class JournalRecord
        {
            public string Phase;
            public Dictionary<string, Dictionary<string, object>> Before;
            public Dictionary<string, Dictionary<string, object>> Expected;
            public Dictionary<string, Dictionary<string, object>> PreviousExpected;
        }

        private static JournalRecord ReadJournal(string journalPath)
        {
            if (!File.Exists(journalPath)) return null;
            string text = File.ReadAllText(journalPath, new UTF8Encoding(false));
            Dictionary<string, object> raw = Json.DeserializeObject(text) as Dictionary<string, object>;
            if (raw == null || !raw.ContainsKey("schema") || Convert.ToInt32(raw["schema"]) != 1)
            {
                throw new InvalidOperationException("Unrecognized proxy recovery record.");
            }
            JournalRecord rec = new JournalRecord();
            string phase = raw.ContainsKey("phase") ? Convert.ToString(raw["phase"]) : "active";
            rec.Phase = (phase == "applying") ? "applying" : "active";
            rec.Before = ParseGroup(raw.ContainsKey("before") ? raw["before"] : null);
            rec.Expected = ParseGroup(raw.ContainsKey("expected") ? raw["expected"] : null);
            if (raw.ContainsKey("previousExpected") && raw["previousExpected"] != null)
            {
                rec.PreviousExpected = ParseGroup(raw["previousExpected"]);
            }
            return rec;
        }

        private static void WriteJournal(string journalPath, JournalRecord record)
        {
            string dir = Path.GetDirectoryName(journalPath);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            Dictionary<string, object> obj = new Dictionary<string, object>();
            obj["schema"] = 1;
            obj["phase"] = record.Phase;
            obj["before"] = record.Before;
            obj["expected"] = record.Expected;
            if (record.PreviousExpected != null) obj["previousExpected"] = record.PreviousExpected;

            string temp = journalPath + ".tmp";
            File.WriteAllText(temp, Json.Serialize(obj), new UTF8Encoding(false));
            if (File.Exists(journalPath)) File.Replace(temp, journalPath, null);
            else File.Move(temp, journalPath);
        }

        private static bool IsPartialApplication(Dictionary<string, Dictionary<string, object>> actual, JournalRecord record)
        {
            if (record.Phase != "applying") return false;
            Dictionary<string, Dictionary<string, object>> oldGroup = record.PreviousExpected != null ? record.PreviousExpected : record.Before;
            foreach (string name in Names)
            {
                Dictionary<string, object> a = actual[name];
                if (!EntryEquals(a, oldGroup[name]) && !EntryEquals(a, record.Expected[name])) return false;
            }
            return true;
        }

        private static Dictionary<string, object> RestoreProxy(string journalPath)
        {
            Dictionary<string, object> res = new Dictionary<string, object>();
            JournalRecord record = ReadJournal(journalPath);
            if (record == null)
            {
                res["restored"] = false;
                res["conflict"] = false;
                return res;
            }
            Dictionary<string, Dictionary<string, object>> actual = ReadValues();
            if (ValuesMatch(actual, record.Before))
            {
                File.Delete(journalPath);
                res["restored"] = false;
                res["conflict"] = false;
                return res;
            }
            if (!ValuesMatch(actual, record.Expected) && !IsPartialApplication(actual, record))
            {
                File.Delete(journalPath);
                res["restored"] = false;
                res["conflict"] = true;
                return res;
            }
            WriteValues(record.Before);
            NotifyWindowsProxy();
            File.Delete(journalPath);
            res["restored"] = true;
            res["conflict"] = false;
            return res;
        }

        private static Dictionary<string, object> HandleProxy(Dictionary<string, string> opts)
        {
            string action = GetOpt(opts, "Action", "status").ToLowerInvariant();
            string journal = GetOpt(opts, "Journal", "");
            if (string.IsNullOrEmpty(journal)) throw new InvalidOperationException("Missing -Journal parameter.");

            Dictionary<string, object> result = new Dictionary<string, object>();
            if (action == "restore")
            {
                result = RestoreProxy(journal);
            }
            else if (action == "enable")
            {
                int port;
                if (!int.TryParse(GetOpt(opts, "Port", "2334"), out port) || port < 1 || port > 65535)
                {
                    throw new InvalidOperationException("Invalid proxy port.");
                }
                string bypass = GetOpt(opts, "Bypass", "");
                if (!string.IsNullOrEmpty(bypass))
                {
                    string[] parts = bypass.Split(';');
                    foreach (string part in parts)
                    {
                        if (part.Length > 255 || !BypassPattern.IsMatch(part))
                        {
                            throw new InvalidOperationException("Invalid bypass domains.");
                        }
                    }
                }
                JournalRecord record = ReadJournal(journal);
                if (record != null && !ValuesMatch(ReadValues(), record.Expected))
                {
                    throw new InvalidOperationException("Proxy settings were changed externally. Restore the recovery record before enabling again.");
                }
                Dictionary<string, Dictionary<string, object>> before = (record == null) ? ReadValues() : record.Before;
                Dictionary<string, Dictionary<string, object>> previousExpected = (record == null) ? null : record.Expected;

                Dictionary<string, Dictionary<string, object>> expected = new Dictionary<string, Dictionary<string, object>>();
                expected["ProxyEnable"] = MakeEntry(true, "DWord", 1);
                expected["ProxyServer"] = MakeEntry(true, "String", "http=127.0.0.1:" + port + ";https=127.0.0.1:" + port);
                expected["ProxyOverride"] = MakeEntry(true, "String", "<local>;localhost;127.*;[::1]" + (string.IsNullOrEmpty(bypass) ? "" : ";" + bypass));
                expected["AutoConfigURL"] = MakeEntry(false, "String", null);
                expected["AutoDetect"] = MakeEntry(true, "DWord", 0);

                if (record == null || !ValuesMatch(ReadValues(), expected))
                {
                    JournalRecord next = new JournalRecord
                    {
                        Phase = "applying",
                        Before = before,
                        Expected = expected,
                        PreviousExpected = previousExpected
                    };
                    WriteJournal(journal, next);
                    try
                    {
                        WriteValues(expected);
                        NotifyWindowsProxy();
                        if (!ValuesMatch(ReadValues(), expected))
                        {
                            throw new InvalidOperationException("Windows proxy settings could not be verified after applying.");
                        }
                        next.Phase = "active";
                        next.PreviousExpected = null;
                        WriteJournal(journal, next);
                    }
                    catch (Exception applyError)
                    {
                        try
                        {
                            RestoreProxy(journal);
                        }
                        catch (Exception recoveryError)
                        {
                            throw new InvalidOperationException(applyError.Message + "; Proxy recovery failed: " + recoveryError.Message);
                        }
                        throw;
                    }
                }
            }
            else if (action != "status")
            {
                throw new InvalidOperationException("Unknown proxy action: " + action);
            }

            Dictionary<string, Dictionary<string, object>> current = ReadValues();
            JournalRecord finalRecord = ReadJournal(journal);
            result["enabled"] = Convert.ToBoolean(current["ProxyEnable"]["exists"]) && Convert.ToInt32(current["ProxyEnable"]["value"]) == 1;
            result["server"] = Convert.ToBoolean(current["ProxyServer"]["exists"]) ? Convert.ToString(current["ProxyServer"]["value"]) : "";
            result["owned"] = finalRecord != null && ValuesMatch(current, finalRecord.Expected);
            result["recoveryPending"] = finalRecord != null;
            return result;
        }

        // --- Startup shortcut management (compatible with SingBoxLocalManager.lnk) ---

        private static object GetProp(object comObj, string name)
        {
            return comObj.GetType().InvokeMember(name, BindingFlags.GetProperty, null, comObj, null);
        }

        private static void SetProp(object comObj, string name, object value)
        {
            comObj.GetType().InvokeMember(name, BindingFlags.SetProperty, null, comObj, new[] { value });
        }

        private static object CallMethod(object comObj, string name, params object[] args)
        {
            return comObj.GetType().InvokeMember(name, BindingFlags.InvokeMethod, null, comObj, args);
        }

        private static Dictionary<string, object> HandleStartup(Dictionary<string, string> opts)
        {
            string action = GetOpt(opts, "Action", "status").ToLowerInvariant();
            string nodePath = GetOpt(opts, "NodePath", "");
            string launchPath = GetOpt(opts, "LaunchPath", "");
            string scriptPath = GetOpt(opts, "ScriptPath", "");
            if (string.IsNullOrEmpty(nodePath) || string.IsNullOrEmpty(launchPath) || string.IsNullOrEmpty(scriptPath))
            {
                throw new InvalidOperationException("Missing startup parameters.");
            }

            string folder = Environment.GetFolderPath(Environment.SpecialFolder.Startup);
            if (string.IsNullOrEmpty(folder)) throw new InvalidOperationException("Current-user Startup folder is unavailable.");

            string shortcutPath = Path.Combine(folder, "SingBoxLocalManager.lnk");
            string psExe = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), @"WindowsPowerShell\v1.0\powershell.exe");
            string arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File \"" + scriptPath + "\" -Action run -NodePath \"" + nodePath + "\" -LaunchPath \"" + launchPath + "\"";

            Type shellType = Type.GetTypeFromProgID("WScript.Shell");
            if (shellType == null) throw new InvalidOperationException("WScript.Shell is unavailable.");
            object shell = Activator.CreateInstance(shellType);
            try
            {
                bool exists = File.Exists(shortcutPath);
                bool owned = false;
                string sameLaunchSuffix = " -LaunchPath \"" + launchPath + "\"";
                if (exists)
                {
                    object sc = CallMethod(shell, "CreateShortcut", shortcutPath);
                    try
                    {
                        string existingTarget = Convert.ToString(GetProp(sc, "TargetPath"));
                        string existingArgs = Convert.ToString(GetProp(sc, "Arguments"));
                        bool exactMatch = string.Equals(existingTarget, psExe, StringComparison.OrdinalIgnoreCase) &&
                                          string.Equals(existingArgs, arguments, StringComparison.Ordinal);
                        bool legacySameInstall = string.Equals(existingTarget, psExe, StringComparison.OrdinalIgnoreCase) &&
                                                 existingArgs.IndexOf("windows-startup.ps1\"", StringComparison.OrdinalIgnoreCase) >= 0 &&
                                                 existingArgs.EndsWith(sameLaunchSuffix, StringComparison.OrdinalIgnoreCase);
                        owned = exactMatch || legacySameInstall;
                    }
                    finally { Marshal.FinalReleaseComObject(sc); }
                }

                if (action != "status" && exists && !owned)
                {
                    throw new InvalidOperationException("Startup shortcut belongs to another installation.");
                }

                if (action == "enable")
                {
                    if (!File.Exists(nodePath) || !File.Exists(launchPath))
                    {
                        throw new InvalidOperationException("Startup executable or launcher is missing.");
                    }
                    Directory.CreateDirectory(folder);
                    object sc = CallMethod(shell, "CreateShortcut", shortcutPath);
                    try
                    {
                        SetProp(sc, "TargetPath", psExe);
                        SetProp(sc, "Arguments", arguments);
                        SetProp(sc, "WorkingDirectory", Path.GetDirectoryName(launchPath));
                        SetProp(sc, "WindowStyle", 7);
                        SetProp(sc, "Description", "sing-box local manager");
                        CallMethod(sc, "Save");
                    }
                    finally { Marshal.FinalReleaseComObject(sc); }
                }
                else if (action == "disable" && owned)
                {
                    File.Delete(shortcutPath);
                }
                else if (action != "status" && action != "disable")
                {
                    throw new InvalidOperationException("Unknown startup action: " + action);
                }

                bool enabled = false;
                if (File.Exists(shortcutPath))
                {
                    object sc = CallMethod(shell, "CreateShortcut", shortcutPath);
                    try
                    {
                        string t = Convert.ToString(GetProp(sc, "TargetPath"));
                        string a = Convert.ToString(GetProp(sc, "Arguments"));
                        enabled = string.Equals(t, psExe, StringComparison.OrdinalIgnoreCase) &&
                                  string.Equals(a, arguments, StringComparison.Ordinal);
                    }
                    finally { Marshal.FinalReleaseComObject(sc); }
                }

                if (action == "enable" && !enabled) throw new InvalidOperationException("Startup shortcut could not be verified.");
                if (action == "disable" && enabled) throw new InvalidOperationException("Startup shortcut was not removed.");

                Dictionary<string, object> res = new Dictionary<string, object>();
                res["enabled"] = enabled;
                res["path"] = shortcutPath;
                return res;
            }
            finally
            {
                Marshal.FinalReleaseComObject(shell);
            }
        }

        // --- Desktop notification fallback when tray is not active ---

        private static Dictionary<string, object> HandleNotify(Dictionary<string, string> opts)
        {
            string title = GetOpt(opts, "Title", "sing-box 管理器");
            string message = GetOpt(opts, "Message", "");
            if (string.IsNullOrEmpty(message)) throw new InvalidOperationException("Missing -Message parameter.");

            ThreadStart show = delegate
            {
                try
                {
                    using (NotifyIcon icon = new NotifyIcon())
                    {
                        icon.Icon = SystemIcons.Information;
                        icon.BalloonTipIcon = ToolTipIcon.Info;
                        icon.BalloonTipTitle = title;
                        icon.BalloonTipText = message;
                        icon.Visible = true;
                        icon.ShowBalloonTip(5000);
                        Thread.Sleep(IsDaemonMode ? 1800 : 600);
                        icon.Visible = false;
                    }
                }
                catch { }
            };

            if (IsDaemonMode)
            {
                Thread t = new Thread(show);
                t.IsBackground = true;
                t.SetApartmentState(ApartmentState.STA);
                t.Start();
            }
            else
            {
                show();
            }

            Dictionary<string, object> res = new Dictionary<string, object>();
            res["ok"] = true;
            res["channel"] = "native-balloon";
            return res;
        }
    }
}
