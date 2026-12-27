using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Windows.Forms;

internal static class Start
{
    [STAThread]
    private static int Main(string[] args)
    {
        try
        {
            string root = AppDomain.CurrentDomain.BaseDirectory;
            bool panel = args.Length == 1 && args[0] == "--panel";
            if (!panel && args.Length != 0) throw new ArgumentException("启动参数无效。");
            try {
                string state = Path.Combine(root, "state");
                Directory.CreateDirectory(state);
                File.AppendAllText(Path.Combine(state, "manager.log"),
                    DateTime.UtcNow.ToString("o") + (panel ? " 启动独立插件管理" : " 收到带插件的启动请求") + Environment.NewLine);
            } catch (IOException) {}
            string config = Path.Combine(root, "node-path.txt");
            string entry = Path.Combine(root, "manager.cjs");
            if (!File.Exists(config) || !File.Exists(entry))
                throw new FileNotFoundException("安装文件不完整，请重新安装模组管理器。");

            string node = File.ReadAllText(config, Encoding.UTF8).Trim();
            if (!Path.IsPathRooted(node) || !String.Equals(Path.GetFullPath(node), node, StringComparison.OrdinalIgnoreCase)
                || !String.Equals(Path.GetFileName(node), "node.exe", StringComparison.OrdinalIgnoreCase)
                || !File.Exists(node))
                throw new FileNotFoundException("找不到 Node.js，请检查 node-path.txt 中的绝对路径。");

            var info = new ProcessStartInfo
            {
                FileName = node,
                Arguments = "\"" + entry + "\"" + (panel ? " panel" : ""),
                WorkingDirectory = root,
                UseShellExecute = false,
                CreateNoWindow = true,
                WindowStyle = ProcessWindowStyle.Hidden
            };
            // Inherit the user's environment, including CODEX_HOME and the current Windows profile.
            using (Process manager = Process.Start(info))
            {
                if (manager == null)
                    throw new InvalidOperationException("无法创建管理器进程。");
                if (manager.WaitForExit(1500) && manager.ExitCode != 0)
                    throw new InvalidOperationException("管理器启动后异常退出，退出码为 " + manager.ExitCode + "。请检查管理器日志。");
            }
            return 0;
        }
        catch (Exception ex)
        {
            MessageBox.Show("无法启动 Codex 模组管理器。\r\n\r\n" + ex.Message,
                "Codex 模组管理器", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}
