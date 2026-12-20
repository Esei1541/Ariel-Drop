# Runs programs as another account, reads message boxes and answers file dialogs, for run.mjs.
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public static class Smoke {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct StartupInfo {
    public int cb; public string reserved, desktop, title;
    public int x, y, width, height, columns, rows, fill, flags;
    public short show, reserved2; public IntPtr reserved3, input, output, error;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct ProcessInfo { public IntPtr process, thread; public int processId, threadId; }
  delegate bool EnumProc(IntPtr window, IntPtr data);

  [DllImport("advapi32", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CreateProcessWithLogonW(string user, string domain, string password, int logon, string program,
    StringBuilder commandLine, int flags, IntPtr environment, string folder, ref StartupInfo startup, out ProcessInfo info);
  [DllImport("kernel32")] static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
  [DllImport("kernel32")] static extern bool GetExitCodeProcess(IntPtr process, out int code);
  [DllImport("user32")] static extern bool EnumWindows(EnumProc callback, IntPtr data);
  [DllImport("user32")] static extern bool EnumChildWindows(IntPtr parent, EnumProc callback, IntPtr data);
  [DllImport("user32")] static extern int GetWindowThreadProcessId(IntPtr window, out int process);
  [DllImport("user32")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32")] static extern int GetDlgCtrlID(IntPtr window);
  [DllImport("user32")] static extern IntPtr GetDlgItem(IntPtr window, int id);
  [DllImport("user32", CharSet = CharSet.Unicode)] static extern int GetWindowTextW(IntPtr window, StringBuilder text, int size);
  [DllImport("user32", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr window, StringBuilder name, int size);
  [DllImport("user32", CharSet = CharSet.Unicode)]
  static extern IntPtr SendMessageTimeoutW(IntPtr window, int message, IntPtr size, StringBuilder text, int flags, int timeout, out IntPtr result);
  [DllImport("user32")] static extern bool PostMessageW(IntPtr window, int message, IntPtr w, IntPtr l);

  // A null environment gives the program the one of its account. Returns the exit code, or 0 without waiting.
  public static int Run(string user, string password, string commandLine, bool wait) {
    var startup = new StartupInfo();
    startup.cb = Marshal.SizeOf(startup);
    ProcessInfo info;
    if (!CreateProcessWithLogonW(user, ".", password, 1, null, new StringBuilder(commandLine), 0, IntPtr.Zero, "C:\\", ref startup, out info))
      throw new Win32Exception(Marshal.GetLastWin32Error());
    if (!wait) return 0;
    if (WaitForSingleObject(info.process, 120000) != 0) throw new Exception("still running: " + commandLine);
    int code;
    GetExitCodeProcess(info.process, out code);
    return code;
  }

  // Answers the file dialog of the process: types `path`, unless it is empty, and presses OK, or Cancel.
  // Returns the title of the dialog, or nothing if there is none yet.
  public static string AnswerDialog(int process, string path, bool accept) {
    string title = "";
    EnumWindows((window, _) => {
      int owner;
      GetWindowThreadProcessId(window, out owner);
      var name = new StringBuilder(256);
      GetClassNameW(window, name, name.Capacity);
      if (owner != process || name.ToString() != "#32770" || !IsWindowVisible(window)) return true;
      var edit = IntPtr.Zero;
      EnumChildWindows(window, (child, __) => {
        GetClassNameW(child, name, name.Capacity);
        if (name.ToString() != "Edit" || !IsWindowVisible(child)) return true;
        if (edit == IntPtr.Zero) edit = child;
        int id = GetDlgCtrlID(child);
        if (id != 1001 && id != 1148 && id != 1152) return true; // Names of files and of folders
        edit = child;
        return false;
      }, IntPtr.Zero);
      if (edit == IntPtr.Zero) return true;
      GetWindowTextW(window, name, name.Capacity);
      title = name.ToString();
      IntPtr result;
      if (path != "") SendMessageTimeoutW(edit, 0x000C, IntPtr.Zero, new StringBuilder(path), 2, 5000, out result); // WM_SETTEXT
      int button = accept ? 1 : 2;
      PostMessageW(window, 0x0111, (IntPtr)button, GetDlgItem(window, button)); // WM_COMMAND
      return false;
    }, IntPtr.Zero);
    return title;
  }

  // Closes the message box that contains `part` and returns its text, or nothing if there is none.
  public static string CloseMessage(string part) {
    string found = "";
    EnumWindows((window, _) => {
      var name = new StringBuilder(64);
      GetClassNameW(window, name, name.Capacity);
      if (name.ToString() != "#32770") return true;
      string text = "";
      EnumChildWindows(window, (child, __) => {
        var buffer = new StringBuilder(1024);
        IntPtr result;
        SendMessageTimeoutW(child, 0x000D, (IntPtr)buffer.Capacity, buffer, 2, 1000, out result); // WM_GETTEXT
        if (buffer.ToString().Contains(part)) text = buffer.ToString();
        return true;
      }, IntPtr.Zero);
      if (text == "") return true;
      found = text;
      PostMessageW(window, 0x0010, IntPtr.Zero, IntPtr.Zero); // WM_CLOSE
      return false;
    }, IntPtr.Zero);
    return found;
  }
}
'@
