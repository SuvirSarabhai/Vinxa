# Test-only Windows dialog driver. The value below is synthetic, never a real credential.
$ErrorActionPreference = 'Stop'
Write-Output 'Compiling native dialog test driver'
Add-Type @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class VinxaKeyDialogTest {
  public delegate bool Callback(IntPtr hwnd, IntPtr param);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string cls, string title);
  public static IntPtr FindByTitle(string title) { return FindWindow(null, title); }
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr parent, Callback callback, IntPtr param);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr hwnd, StringBuilder text, int size);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int size);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr hwnd, int message, IntPtr wparam, IntPtr lparam);
  [DllImport("user32.dll", CharSet=CharSet.Unicode, EntryPoint="SendMessageW")] public static extern IntPtr SetText(IntPtr hwnd, int message, IntPtr wparam, string text);
}
'@
Write-Output 'Waiting for secure key dialog'
$deadline = [DateTime]::UtcNow.AddSeconds(90)
$handle = [IntPtr]::Zero
while ($handle -eq [IntPtr]::Zero -and [DateTime]::UtcNow -lt $deadline) {
  $handle = [VinxaKeyDialogTest]::FindByTitle('Vinxa - Secure API key')
  if ($handle -eq [IntPtr]::Zero) { Start-Sleep -Milliseconds 100 }
}
if ($handle -eq [IntPtr]::Zero) { throw 'The packaged secure key dialog did not appear.' }
Write-Output 'Found secure key dialog'
$script:inputHandle = [IntPtr]::Zero
$script:acceptHandle = [IntPtr]::Zero
$callback = [VinxaKeyDialogTest+Callback] {
  param($child, $unused)
  $class = New-Object System.Text.StringBuilder 256
  $text = New-Object System.Text.StringBuilder 256
  [void][VinxaKeyDialogTest]::GetClassName($child, $class, 256)
  [void][VinxaKeyDialogTest]::GetWindowText($child, $text, 256)
  if ($class.ToString() -match '\.EDIT\.') { $script:inputHandle = $child }
  if ($text.ToString() -eq 'Use key') { $script:acceptHandle = $child }
  return $true
}
[void][VinxaKeyDialogTest]::EnumChildWindows($handle, $callback, [IntPtr]::Zero)
Write-Output 'Found secure dialog controls'
if ($script:inputHandle -eq [IntPtr]::Zero -or $script:acceptHandle -eq [IntPtr]::Zero) { throw 'Secure dialog controls were not found.' }
$masked = [VinxaKeyDialogTest]::SendMessage($script:inputHandle, 0x00D2, [IntPtr]::Zero, [IntPtr]::Zero) -ne [IntPtr]::Zero
Write-Output 'Checked secure input masking'
if (-not $masked) { throw 'The API key field is not masked.' }
[void][VinxaKeyDialogTest]::SetText($script:inputHandle, 0x000C, [IntPtr]::Zero, 'vinxa-acceptance-not-real-key')
[void][VinxaKeyDialogTest]::SendMessage($script:acceptHandle, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero)
Write-Output '{"masked":true,"syntheticKeyEntered":true}'
