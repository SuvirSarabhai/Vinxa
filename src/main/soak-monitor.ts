import { appendFileSync, mkdirSync, writeFileSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { speechDiagnostics } from './speech-diagnostics'

/** Opt-in numeric telemetry, not a simulated recording or an automatic pass. */
export class SoakMonitor {
  private timer?:ReturnType<typeof setInterval>
  private samples=0
  private bytes=0
  private start=performance.now()
  private file=''
  private truncated=false
  constructor(private root:string,private state:()=>{recording:string;engineReady:boolean;segments:number},private notice:(message:string)=>void){}
  startIfRequested(){
    const minutes=Number(process.env.VINXA_SOAK_MINUTES)
    if(!Number.isInteger(minutes)||minutes<1||minutes>180)return
    const directory=join(this.root,'logs');mkdirSync(directory,{recursive:true})
    if(lstatSync(directory).isSymbolicLink())throw new Error('Linked soak log directory refused.')
    this.file=join(directory,'soak-'+randomUUID()+'.jsonl')
    writeFileSync(this.file,JSON.stringify({type:'header',minutes,intervalMs:5000,containsSpeech:false,measurement:'Electron main RSS and numeric acquisition/queue counters; not Python RSS or word accuracy'})+'\n',{flag:'wx',mode:0o600})
    this.start=performance.now()
    this.timer=setInterval(()=>{
      const elapsedMs=performance.now()-this.start,row=JSON.stringify({type:'sample',elapsedMs,rssBytes:process.memoryUsage().rss,...this.state(),counters:speechDiagnostics.counters()})+'\n'
      if(this.bytes+Buffer.byteLength(row)>8*1024*1024){this.truncated=true;this.close();this.notice('Soak telemetry reached its size limit. Recording continues; this run does not establish a complete soak result.');return}
      try{appendFileSync(this.file,row);this.bytes+=Buffer.byteLength(row);this.samples++}catch{this.truncated=true;this.close();this.notice('Soak telemetry could not be written. Recording continues; check profile storage and permissions.');return}
      if(elapsedMs>=minutes*60_000){this.close();this.notice('Soak telemetry duration reached. Stop recording to finalize audio, then run the soak report. No quality pass is claimed.')}
    },5000);this.timer.unref()
    this.notice('Numeric soak telemetry enabled. Record real audio for the requested duration; telemetry alone does not prove accuracy or gap targets.')
  }
  close(){if(!this.timer)return;clearInterval(this.timer);this.timer=undefined;try{appendFileSync(this.file,JSON.stringify({type:'end',samples:this.samples,truncated:this.truncated,elapsedMs:performance.now()-this.start})+'\n')}catch{}}
}
