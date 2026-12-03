import { powershell } from './phase5/windows'

interface Callbacks {
  active():boolean
  stopAndMark():Promise<void>
  notice(message:string):void
  offerNewRecording():Promise<void>
}
export class PowerSafety {
  private pending?:Promise<void>
  private interrupted=false
  private closed=false
  private warned=false
  private checking=false
  private timer?:ReturnType<typeof setInterval>
  constructor(private power:Pick<Electron.PowerMonitor,'on'|'removeListener'|'isOnBatteryPower'>,private callbacks:Callbacks){}
  private suspend=()=>{
    if(this.closed||!this.callbacks.active())return
    this.interrupted=true
    this.pending=this.callbacks.stopAndMark().catch(()=>this.callbacks.notice('Sleep interrupted recording. Open Library to recover saved audio and committed text.'))
  }
  private resume=()=>{void (async()=>{await this.pending;if(!this.closed&&this.interrupted){this.interrupted=false;await this.callbacks.offerNewRecording()}})().catch(()=>this.callbacks.notice('Recording was interrupted by sleep. Open Library or start a new consented recording.'))}
  private ac=()=>{this.warned=false}
  private battery=()=>{void this.checkBattery()}
  private async checkBattery(){
    if(this.closed||this.checking||!this.power.isOnBatteryPower())return
    this.checking=true
    try{
      const raw=await powershell("$ErrorActionPreference='Stop'; $values=@(Get-CimInstance Win32_Battery | ForEach-Object {$_.EstimatedChargeRemaining}); if($values.Count){($values | Measure-Object -Minimum).Minimum}else{-1}",{},5000)
      if(this.closed)return
      const remaining=Number(raw)
      if(remaining>=0&&remaining<=20&&!this.warned){this.warned=true;this.callbacks.notice(`Battery is ${remaining}%. Plug into power; low power can slow speech and notes. Save the recording before the laptop sleeps.`)}
      if(remaining>25)this.warned=false
    }catch{/* Battery telemetry is optional and never a reason to stop capture. */}
    finally{this.checking=false}
  }
  start(){this.power.on('suspend',this.suspend);this.power.on('resume',this.resume);this.power.on('on-ac',this.ac);this.power.on('on-battery',this.battery);this.timer=setInterval(this.battery,60_000);this.timer.unref();this.battery()}
  close(){this.closed=true;clearInterval(this.timer);this.power.removeListener('suspend',this.suspend);this.power.removeListener('resume',this.resume);this.power.removeListener('on-ac',this.ac);this.power.removeListener('on-battery',this.battery)}
}
