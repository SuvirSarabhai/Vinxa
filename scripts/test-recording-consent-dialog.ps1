param(
  [Parameter(Mandatory=$true)][int]$TargetProcessId,
  [ValidateSet('Cancel','Agree and Start Recording')][string]$Button='Cancel',
  [int]$HoldMs=500
)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$titleCondition=New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty,'Before You Start Recording')
$deadline=[DateTime]::UtcNow.AddSeconds(20)
$popup=$null
while ($null -eq $popup -and [DateTime]::UtcNow -lt $deadline) {
  $owned=@($TargetProcessId)
  $processes=Get-CimInstance Win32_Process
  for ($depth=0;$depth -lt 3;$depth++) { $owned+=@($processes | Where-Object { $_.ParentProcessId -in $owned } | ForEach-Object { [int]$_.ProcessId }); $owned=@($owned | Select-Object -Unique) }
  $windows=[System.Windows.Automation.AutomationElement]::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children,[System.Windows.Automation.Condition]::TrueCondition)
  foreach ($window in $windows) {
    if ($window.Current.ProcessId -notin $owned -or $window.Current.ClassName -eq 'Chrome_WidgetWin_1') { continue }
    if ($window.Current.Name -eq 'Before You Start Recording' -or $null -ne $window.FindFirst([System.Windows.Automation.TreeScope]::Descendants,$titleCondition)) { $popup=$window; break }
  }
  if ($null -eq $popup) { Start-Sleep -Milliseconds 100 }
}
if ($null -eq $popup) {
  foreach ($window in $windows) { if ($window.Current.ProcessId -in $owned) { Write-Output ($window.Current.ClassName + ': ' + $window.Current.Name) } }
  throw 'The native recording consent popup did not appear for this test process.'
}
$buttonCondition=New-Object System.Windows.Automation.AndCondition(
  (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Button)),
  (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty,$Button))
)
$target=$popup.FindFirst([System.Windows.Automation.TreeScope]::Descendants,$buttonCondition)
if ($null -eq $target) { throw 'The requested consent button was not found.' }
Start-Sleep -Milliseconds $HoldMs
$pattern=$target.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
$pattern.Invoke()
Write-Output ('{"nativePopupFound":true,"button":"' + $Button + '"}')
