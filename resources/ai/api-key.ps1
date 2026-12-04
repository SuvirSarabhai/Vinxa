$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class VinxaConsoleWindow {
  [DllImport("kernel32.dll")] public static extern IntPtr GetConsoleWindow();
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr handle, int command);
}
'@
$console = [VinxaConsoleWindow]::GetConsoleWindow()
if ($console -ne [IntPtr]::Zero) { [VinxaConsoleWindow]::ShowWindow($console, 0) | Out-Null }
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
$form = New-Object System.Windows.Forms.Form
$form.Text = 'Vinxa - Secure API key'
$form.ClientSize = New-Object System.Drawing.Size(480, 170)
$form.StartPosition = 'CenterScreen'
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.MinimizeBox = $false
$form.TopMost = $true
$form.Add_Shown({ $form.Activate(); $inputBox.Focus() | Out-Null })
$label = New-Object System.Windows.Forms.Label
$label.Text = 'Paste your API key. Vinxa validates it before secure storage.'
$label.SetBounds(16, 16, 448, 32)
$inputBox = New-Object System.Windows.Forms.TextBox
$inputBox.UseSystemPasswordChar = $true
$inputBox.MaxLength = 512
$inputBox.SetBounds(16, 56, 448, 28)
$accept = New-Object System.Windows.Forms.Button
$accept.Text = 'Use key'
$accept.DialogResult = [System.Windows.Forms.DialogResult]::OK
$accept.SetBounds(254, 112, 100, 32)
$cancel = New-Object System.Windows.Forms.Button
$cancel.Text = 'Cancel'
$cancel.DialogResult = [System.Windows.Forms.DialogResult]::Cancel
$cancel.SetBounds(364, 112, 100, 32)
$form.Controls.AddRange(@($label, $inputBox, $accept, $cancel))
$form.AcceptButton = $accept
$form.CancelButton = $cancel
$result = $form.ShowDialog()
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
if ($result -eq [System.Windows.Forms.DialogResult]::OK) {
  [Console]::Write((@{ key = $inputBox.Text.Trim() } | ConvertTo-Json -Compress))
} else {
  [Console]::Write('{}')
}
$inputBox.Clear()
$form.Dispose()
