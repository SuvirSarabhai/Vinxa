import { powershell } from './windows'

export interface CallWindow { process: string; title: string; inCall?:boolean }
/** Browser hints require in-call UI controls as well as a meeting title. */
export function callCandidates(windows: CallWindow[]): string[] {
  return [...new Set(windows.filter(w =>
    (/^(zoom|teams|ms-teams)$/i.test(w.process) && /\b(meeting|in a call|call with|call in progress)\b/i.test(w.title))||
    (/^(chrome|msedge|firefox)$/i.test(w.process)&&w.inCall===true&&/google meet|\bmeet\s*[-–]|teams|zoom/i.test(w.title)))
    .map(w => w.process.toLowerCase()))]
}
export class MeetingDetector {
  private timer?: ReturnType<typeof setInterval>
  private running = false
  private previous = new Set<string>()
  private closed = false
  constructor(private readonly offer: () => void, private readonly idle: () => boolean) {}
  start(): void {
    if (this.timer || this.closed) return
    this.timer = setInterval(() => void this.poll(), 10000)
    this.timer.unref()
    void this.poll()
  }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = undefined; this.previous.clear() }
  close(): void { this.closed = true; this.stop() }
  private async poll(): Promise<void> {
    if (this.running || !this.timer || this.closed) return
    this.running = true
    try {
      const output = await powershell(`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$items=@(Get-Process -Name Zoom,Teams,ms-teams,chrome,msedge,firefox -ErrorAction SilentlyContinue | Where-Object {$_.MainWindowTitle} | ForEach-Object {
  $inCall=$false
  if($_.ProcessName -match '^(chrome|msedge|firefox)$' -and $_.MainWindowTitle -match 'Google Meet|Meet\\s*[-–]|Teams|Zoom'){
    try{
      $element=[System.Windows.Automation.AutomationElement]::FromHandle($_.MainWindowHandle)
      $condition=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Button)
      $buttons=$element.FindAll([System.Windows.Automation.TreeScope]::Descendants,$condition)
      $leave=$false;$mic=$false
      for($i=0;$i -lt [Math]::Min($buttons.Count,1000);$i++){
        $name=$buttons[$i].Current.Name
        if($name -match 'leave call|leave meeting|hang up|end call'){$leave=$true}
        if($name -match 'microphone|mute|unmute'){$mic=$true}
      }
      $inCall=$leave -and $mic
    }catch{}
  }
  @{process=$_.ProcessName;title=$_.MainWindowTitle;inCall=$inCall}
})
ConvertTo-Json -InputObject $items -Compress
`)
      if (!this.timer || this.closed) return
      const parsed: unknown = JSON.parse(output || '[]')
      if (!Array.isArray(parsed)) return
      const windows = parsed.filter((v): v is CallWindow => v && typeof v.process === 'string' && typeof v.title === 'string')
      const candidates = new Set(callCandidates(windows))
      if (this.idle() && [...candidates].some(candidate => !this.previous.has(candidate))) this.offer()
      this.previous = candidates
    } catch { /* Missing or restricted process access never starts recording. */ }
    finally { this.running = false }
  }
}
