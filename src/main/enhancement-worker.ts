import {spawn} from 'node:child_process'
import {StringDecoder} from 'node:string_decoder'
import {app} from 'electron'
import {z} from 'zod'
import {resolveSidecarRuntime} from './sidecar-manager'
const time=z.number().finite().nonnegative()
const word=z.object({text:z.string(),startMs:time,endMs:time}).refine(v=>v.endMs>=v.startMs)
const workerResultSchema=z.object({model:z.enum(['small.en','small','tiny.en','base.en','base','medium', 'large-v3']),segments:z.array(z.object({source:z.enum(['mic','system']),startMs:time,endMs:time,text:z.string().min(1).max(10000),words:z.array(word).optional()})).max(100000)})
  .refine(v=>v.segments.every(s=>s.endMs>=s.startMs),'Enhancement returned invalid timestamps.')
export const enhancementResultSchema=workerResultSchema.refine(v=>['small.en','small','large-v3'].includes(v.model),'Invalid enhancement model')
export type EnhancementResult=z.infer<typeof enhancementResultSchema>
export type EnhancementRunner=(request:{model:'small.en'|'small'|'large-v3';language?:string|null;modelPath:string;inputs:Partial<Record<'mic'|'system',string>>},signal:AbortSignal,progress:(processed:number,total:number)=>void)=>Promise<EnhancementResult>
export const runEnhancementWorker:EnhancementRunner=(request,signal,progress)=>runSavedAudioWorker(request,signal,progress)
export async function runSavedAudioWorker(request:{model:string;modelPath:string;inputs:Partial<Record<'mic'|'system',string>>;importAudio?:boolean;language?:string|null;hotwords?:string},signal:AbortSignal,progress:(processed:number,total:number)=>void):Promise<EnhancementResult>{
  signal.throwIfAborted()
  const runtime=resolveSidecarRuntime({appPath:process.env.VINXA_SIDECAR_SOURCE || app.getAppPath(),resourcesPath:process.resourcesPath,packaged:app.isPackaged&&!process.env.VINXA_SIDECAR_SOURCE},process.env.VINXA_SIDECAR_PYTHON,request.model)
  return new Promise((resolve,reject)=>{
    const child=spawn(runtime.command,runtime.args.map(a=>a==='sidecar.server'?'sidecar.entrypoint':a).concat('--enhance'),{cwd:runtime.cwd,windowsHide:true,stdio:['pipe','pipe','pipe'],
      env:{...process.env,...runtime.env,HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1',PYTHONIOENCODING:'utf-8'}})
    const decoder=new StringDecoder('utf8');let buffer='',result:EnhancementResult|undefined,failure:Error|undefined,bytes=0
    const stop=(error:Error)=>{failure??=error;child.kill('SIGKILL')},abort=()=>stop(new Error('Transcript enhancement cancelled.'))
    signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort()
    const timer=setTimeout(()=>stop(new Error('Transcript enhancement exceeded its time limit.')),6*60*60*1000)
    child.stdout.on('data',(data:Buffer)=>{
      bytes+=data.length;if(bytes>64*1024*1024)return stop(new Error('Enhancement output exceeded its limit.'))
      buffer+=decoder.write(data)
      let end:number
      while((end=buffer.indexOf('\n'))>=0&&!failure){
        const line=buffer.slice(0,end);buffer=buffer.slice(end+1)
        try{
          const event=JSON.parse(line)
          if(result)throw new Error('Unexpected output')
          if(event.type==='progress'){
            const p=z.object({processedSeconds:time,totalSeconds:time}).refine(v=>v.processedSeconds<=v.totalSeconds).parse(event);progress(p.processedSeconds,p.totalSeconds)
          }else if(event.type==='result')result=workerResultSchema.parse(event.result)
          else throw new Error('Unexpected output')
        }catch{stop(new Error('Invalid enhancement result or progress.'))}
      }
    })
    child.stderr.resume();child.stdin.on('error',()=>stop(new Error('Could not send enhancement request.')))
    child.on('error',error=>{failure??=error})
    child.on('close',code=>{
      clearTimeout(timer);signal.removeEventListener('abort',abort);buffer+=decoder.end()
      if(failure||signal.aborted||code!==0||!result||buffer.trim())reject(failure??new Error('Enhancement failed. Check the saved audio and installed model, then Retry.'))
      else resolve(result)
    })
    child.stdin.write(JSON.stringify(request)+'\n')
  })
}
