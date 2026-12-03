import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'

export interface AudioWindow {source:'mic'|'system';startSample:number;pcm:Buffer;queuedAt:number}
export const evidenceSchema=z.object({type:z.literal('evidence'),requestId:z.number().int(),speechMs:z.number().min(0).max(2000),
  spans:z.array(z.tuple([z.number().int().min(0).max(32000),z.number().int().min(0).max(32000)])).max(64),
  embedding:z.array(z.number().finite()).min(16).max(1024).nullable(),inferenceMs:z.number().finite().nonnegative(),consistency:z.number().finite().optional(),
  rssMiB:z.number().finite().nonnegative().optional(),cpuSeconds:z.number().finite().nonnegative().optional()})
export type Evidence=z.infer<typeof evidenceSchema>
export interface WorkerPort {offer(window:AudioWindow):void; close():Promise<void>}
export interface Runtime {command:string;args:string[];cwd:string;env:NodeJS.ProcessEnv}
export function diarizationRuntime(root:string,resourcesPath?:string):Runtime {
  if(resourcesPath){
    const bundled=join(resourcesPath,'diarization')
    const command=join(bundled,process.platform==='win32'?'vinxa-diarization.exe':'vinxa-diarization')
    const model=join(bundled,'speaker.onnx'),vad=join(bundled,'vad.onnx')
    if(existsSync(command)&&existsSync(model)&&existsSync(vad))return {
      command,args:[],cwd:bundled,env:{...process.env,VINXA_LIVE_DIARIZATION_MODEL:model,VINXA_LIVE_DIARIZATION_VAD:vad,
        OMP_NUM_THREADS:'1',MKL_NUM_THREADS:'1',OPENBLAS_NUM_THREADS:'1',HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1'}
    }
  }
  const home=join(process.env.LOCALAPPDATA??root,'Vinxa','diarization')
  const config=z.object({python:z.string(),pythonPath:z.string(),model:z.string(),sourceRoot:z.string().optional(),vad:z.string().optional()}).parse(JSON.parse(readFileSync(join(home,'runtime.json'),'utf8')))
  root=config.sourceRoot??root
  const model=process.env.VINXA_LIVE_DIARIZATION_MODEL??config.model
  if(!existsSync(config.python)||!existsSync(config.pythonPath)||!existsSync(model)||(config.vad&&!existsSync(config.vad))||!existsSync(join(root,'sidecar/live_diarization.py')))throw new Error('Diarization runtime, speaker model, VAD or packages missing')
  return {command:config.python,args:['-u','-m','sidecar.live_diarization'],cwd:root,
    env:{...process.env,PYTHONPATH:config.pythonPath,PYTHONNOUSERSITE:'1',VINXA_LIVE_DIARIZATION_MODEL:model,...(config.vad?{VINXA_LIVE_DIARIZATION_VAD:config.vad}:{}),OMP_NUM_THREADS:'1',MKL_NUM_THREADS:'1',OPENBLAS_NUM_THREADS:'1',HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1'}}
}

/** At most one in-flight window and two queued copies. Capture never waits. */
export class DiarizationWorker implements WorkerPort {
  private child?:ChildProcessWithoutNullStreams
  private queue:AudioWindow[]=[]
  private current?:{window:AudioWindow;id:number}
  private serial=0
  private ready=false
  private stopped=false
  private failures=0
  private buffer=''
  private timer?:ReturnType<typeof setTimeout>
  private retry?:ReturnType<typeof setTimeout>
  readonly metrics={droppedWindows:0,maxQueue:0,restarts:0,windows:0,inferenceMs:0,maxLatencyMs:0,maxRssMiB:0,cpuSeconds:0}
  constructor(private runtime:()=>Runtime,private receive:(window:AudioWindow,evidence:Evidence)=>void,private status:(message:string)=>void,
    private maxQueueAgeMs=4000){this.launch()}
  offer(window:AudioWindow):void {
    if(this.stopped)return
    if(this.queue.length===2){this.queue.shift();this.metrics.droppedWindows++;this.status('Speaker attribution is behind. Some speech remains Unknown; audio and transcription continue.')}
    this.queue.push(window);this.metrics.maxQueue=Math.max(this.metrics.maxQueue,this.queue.length);this.pump()
  }
  private launch():void {
    if(this.stopped)return
    try{
      const r=this.runtime()
      const child=spawn(r.command,r.args,{cwd:r.cwd,env:r.env,windowsHide:true,stdio:'pipe'})
      this.child=child;this.ready=false;this.buffer=''
      child.stderr.on('data',()=>{}) // No audio, embeddings or paths in UI logs.
      child.stdin.on('error',()=>this.failed(child))
      child.on('error',()=>this.failed(child))
      child.on('close',()=>this.failed(child))
      this.timer=setTimeout(()=>this.failed(child),15000)
      child.stdout.on('data',(data:Buffer)=>{
        if(this.child!==child)return
        this.buffer+=data.toString('utf8')
        if(this.buffer.length>100000){this.failed(child);return}
        let end:number
        while((end=this.buffer.indexOf('\n'))>=0){
          const line=this.buffer.slice(0,end);this.buffer=this.buffer.slice(end+1)
          try{
            const value=JSON.parse(line)
            if(value.type==='ready'){
              if(this.ready)throw new Error('Duplicate ready')
              clearTimeout(this.timer);this.ready=true;this.status('Local CPU speaker attribution is active.');this.pump()
            }else{
              const e=evidenceSchema.parse(value), current=this.current
              if(!current || e.requestId!==current.id)throw new Error('Unexpected evidence')
              clearTimeout(this.timer);this.current=undefined
              this.metrics.windows++;this.metrics.inferenceMs+=e.inferenceMs
              this.metrics.maxRssMiB=Math.max(this.metrics.maxRssMiB,e.rssMiB??0);this.metrics.cpuSeconds=e.cpuSeconds??this.metrics.cpuSeconds
              this.metrics.maxLatencyMs=Math.max(this.metrics.maxLatencyMs,performance.now()-current.window.queuedAt+current.window.pcm.length/32)
              this.receive(current.window,e);this.pump()
            }
          }catch{this.failed(child);return}
        }
      })
    }catch{this.status('Speaker attribution is unavailable. Run the diarization setup; recording and transcription continue.');this.stopped=true;this.queue=[]}
  }
  private failed(child:ChildProcessWithoutNullStreams):void {
    if(this.child!==child)return
    clearTimeout(this.timer);this.child=undefined;this.ready=false;this.current=undefined;this.queue=[];child.kill()
    if(this.stopped)return
    this.status('Speaker worker stopped. Saved identities are retained; interrupted speech remains Unknown.')
    if(++this.failures<=2){this.metrics.restarts++;this.retry=setTimeout(()=>this.launch(),1000)}else this.stopped=true
  }
  private pump():void {
    if(!this.ready||this.current||!this.child||this.stopped)return
    // Expired attribution is discarded without touching saved capture audio.
    while(this.queue.length && performance.now()-this.queue[0].queuedAt>this.maxQueueAgeMs){this.queue.shift();this.metrics.droppedWindows++}
    const window=this.queue.shift()
    if(!window)return
    const id=++this.serial;this.current={window,id}
    const child=this.child
    this.timer=setTimeout(()=>this.failed(child),5000)
    child.stdin.write(JSON.stringify({requestId:id,source:window.source,startSample:window.startSample,pcm:window.pcm.toString('base64')})+'\n')
  }
  async close():Promise<void> {
    const deadline=Date.now()+2500
    while((this.current||this.queue.length)&&!this.stopped&&Date.now()<deadline)await new Promise(r=>setTimeout(r,25))
    this.stopped=true;clearTimeout(this.timer);clearTimeout(this.retry);this.queue=[]
    const child=this.child;this.child=undefined
    if(child){child.stdin.end();child.kill();await new Promise<void>(resolve=>{const timer=setTimeout(resolve,1000);child.once('close',()=>{clearTimeout(timer);resolve()})})}
  }
}
