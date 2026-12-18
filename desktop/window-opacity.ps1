# Set or remove whole-window alpha without leaving Electron's irreversible layered_ flag set.
param([Parameter(Mandatory=$true)][long]$Handle, [Parameter(Mandatory=$true)][int]$Owner, [ValidateRange(89,255)][int]$Alpha)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;

public static class KhWindowOpacity {
    const int ExStyle = -20;
    const int Layered = 0x80000;
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint process);
    [DllImport("user32.dll", SetLastError = true)] static extern int GetWindowLong(IntPtr hwnd, int index);
    [DllImport("user32.dll", SetLastError = true)] static extern int SetWindowLong(IntPtr hwnd, int index, int value);
    [DllImport("kernel32.dll")] static extern void SetLastError(uint error);
    [DllImport("user32.dll", SetLastError = true)] static extern bool SetLayeredWindowAttributes(IntPtr hwnd, uint key, byte alpha, uint flags);

    public static void Set(long handle, uint owner, byte alpha) {
        var hwnd = new IntPtr(handle);
        uint pid;
        if (GetWindowThreadProcessId(hwnd, out pid) == 0 || pid != owner)
            throw new InvalidOperationException("Window no longer belongs to KHarness");
        SetLastError(0);
        int style = GetWindowLong(hwnd, ExStyle);
        if (style == 0 && Marshal.GetLastWin32Error() != 0) throw new Win32Exception();
        int next = alpha == 255 ? style & ~Layered : style | Layered;
        if (next != style) {
            SetLastError(0);
            if (SetWindowLong(hwnd, ExStyle, next) == 0 && Marshal.GetLastWin32Error() != 0) throw new Win32Exception();
        }
        if (alpha != 255 && !SetLayeredWindowAttributes(hwnd, 0, alpha, 2)) {
            var error = new Win32Exception();
            if (next != style) SetWindowLong(hwnd, ExStyle, style);
            throw error;
        }
    }
}
'@
[KhWindowOpacity]::Set($Handle, $Owner, $Alpha)
