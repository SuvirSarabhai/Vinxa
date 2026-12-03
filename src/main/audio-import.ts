import { dialog } from 'electron'
import type { BrowserWindow } from 'electron'
import { open,mkdtemp,copyFile,rm,writeFile } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { basename,join,resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID,createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { audioImportCommandSchema,transcriptExport } from '../shared/audio-import'
import type { AudioImportView } from '../shared/audio-import'
import type { MeetingStore } from './db/repository'
import type { RecordingStorage } from './recording-storage'
import { inspectImportAudio } from './audio-import-file'
import { runSavedAudioWorker } from './enhancement-worker'
import { installedSpeechModel } from './sidecar-manager'
import { SpeechConnection } from './speech-connection'
import { getAppSpeech } from './speech-service'
import { speechTuning } from './phase5/speech'
import { resolveSpeechLanguage } from './speech-language'
import { DeepgramStream,deepgramUrl } from './deepgram-stream'
import { networkGuard } from './network-guard'
import { inside } from './managed-files'

async function digest(path:string) {const hash=createHash('sha256');for await(const chunk of createReadStream(path))hash.update(chunk);return hash.digest('hex')}
export class AudioImport {
  private state:AudioImportView={status:'empty',file:null,message:'Choose an audio recording.',mode:'offline',model:'',processedSeconds:null,segments:[],savedMeetingId:null}
  private path=''; private hash='';private controller?:AbortController;private work?:Promise<void>;private busy=false
  private resultMetadata:{mode:string;model:string}|null=null
  constructor(private window:BrowserWindow,private store:MeetingStore,private storage:RecordingStorage,
    private background:<T>(operation:(signal:AbortSignal)=>Promise<T>)=>Promise<T>,private changed:()=>void,
    private runner=runSavedAudioWorker){}
  private configuration(){
    const connection=new SpeechConnection(this.store.userData),tuning=speechTuning(this.store.userData),active=getAppSpeech()
    const model=active?.selectedModel ?? process.env.VINXA_SPEECH_MODEL ?? (tuning.twoStage?'base':tuning.model)
    return {connection,mode:connection.mode,model,language:active ? active.selectedLanguage : resolveSpeechLanguage(model,tuning.language),hotwords:active?.configuration.hotwords ?? tuning.hotwords,tuning}
  }
  async command(input:unknown):Promise<AudioImportView>{
    const command=audioImportCommandSchema.parse(input)
    if(command.type==='view'){
      if(!this.work){const config=this.configuration();this.state.mode=config.mode;if(!this.state.segments.length)this.state.model=config.mode==='online'?'Deepgram (configured speech model)':config.model}
      return this.state
    }
    if(command.type==='cancel'){await this.cancel();return this.state}
    if(this.busy||this.work)throw new Error('Wait for processing to finish or cancel it first.')
    this.busy=true
    try{
      if(command.type==='choose'){
        const selected=await dialog.showOpenDialog(this.window,{title:'Upload Audio',properties:['openFile'],filters:[{name:'PCM WAV (mono, 16 kHz, 16-bit)',extensions:['wav']}]})
        if(!selected.canceled&&selected.filePaths[0]){
          const path=selected.filePaths[0],file=await inspectImportAudio(path)
          this.hash=await digest(path);this.path=path
          this.state={...this.state,file:{name:basename(path),size:file.size,durationMs:file.durationMs},segments:[],savedMeetingId:null,status:'ready',message:'Ready to transcribe.',processedSeconds:null}
        }
      }else if(command.type==='clear'){
        this.path='';this.hash='';this.state={...this.state,file:null,segments:[],savedMeetingId:null,status:'empty',message:'Choose an audio recording.',processedSeconds:null}
      }else if(command.type==='generate')this.start()
      else if(command.type==='export'){
        if(!this.state.segments.length)throw new Error('Generate a transcript first.')
        const result=await dialog.showSaveDialog(this.window,{title:'Export transcript',defaultPath:(this.state.file!.name.replace(/\.wav$/i,''))+'.'+command.format,filters:[{name:command.format.toUpperCase(),extensions:[command.format]}]})
        if(!result.canceled&&result.filePath){
          if(resolve(result.filePath).toLowerCase()===resolve(this.path).toLowerCase()||inside(this.store.userData,result.filePath)||inside(join(this.storage.root,'meetings'),result.filePath))throw new Error('Choose an export outside the source audio and managed meeting folders.')
          await writeFile(result.filePath,transcriptExport(this.state.segments,command.format),'utf8');this.state.message='Transcript exported.'
        }
      }else if(command.type==='save')await this.background(async signal=>{signal.throwIfAborted();await this.save(signal)})
      return this.state
    }finally{this.busy=false}
  }
  private start(){
    if(!this.path)throw new Error('Choose an audio file first.')
    const config=this.configuration(),controller=new AbortController(),id=randomUUID()
    this.controller=controller
    this.state={...this.state,status:'processing',message:config.mode==='online'?'Sending audio to Deepgram using Online speech settings.':'Transcribing locally using '+config.model+'.',processedSeconds:0,mode:config.mode,model:config.mode==='online'?'Deepgram (configured speech model)':config.model}
    this.work=this.background(async backgroundSignal=>{
      const signal=AbortSignal.any([controller.signal,backgroundSignal]);signal.throwIfAborted()
      const directory=await mkdtemp(join(tmpdir(),'vinxa-audio-import-'))
      try{
        const path=join(directory,'source.wav');await copyFile(this.path,path)
        if(await digest(path)!==this.hash)throw new Error('The selected file changed. Upload it again before processing.')
        const info=await inspectImportAudio(path);signal.throwIfAborted()
        let segments:AudioImportView['segments']
        if(config.mode==='offline'){
          const modelPath=installedSpeechModel(process.resourcesPath,config.model)
          if(!modelPath)throw new Error('The selected local model is missing. Install it in Speech settings and retry.')
          const result=await this.runner({model:config.model,modelPath,inputs:{system:path},importAudio:true,language:config.language,hotwords:config.hotwords},signal,processed=>{this.state.processedSeconds=processed})
          if(result.model!==config.model)throw new Error('The local model did not match the configured model.')
          segments=result.segments.map((s,i)=>({id:id+'-'+i,meetingId:id,source:'system' as const,speakerId:'unknown',text:s.text,startMs:s.startMs,endMs:s.endMs,isFinal:true}))
        }else{
          networkGuard.authorizeDeepgram(config.mode==='online')
          const collected=new Map<string,AudioImportView['segments'][number]>()
          let failure:Error|undefined
          const stream=new DeepgramStream({source:'system',meetingId:id,personalMic:false,key:config.connection.key(),url:deepgramUrl(config.tuning.language,config.hotwords),transcript:s=>{if(s.isFinal&&s.text)collected.set(s.id,s)},failure:message=>{failure=new Error(message)}})
          const abort=()=>stream.abort();signal.addEventListener('abort',abort,{once:true})
          const audio=await open(path,'r')
          try{
            signal.throwIfAborted();await stream.open()
            for(let offset=0;offset<info.dataSize;offset+=3200){
              signal.throwIfAborted();if(failure)throw failure
              const frame=Buffer.alloc(Math.min(3200,info.dataSize-offset));const read=await audio.read(frame,0,frame.length,info.dataOffset+offset)
              if(read.bytesRead!==frame.length)throw new Error('Audio file became unreadable.')
              stream.send(frame,{startSample:offset/2});this.state.processedSeconds=(offset+frame.length)/32000
              await delay(100,undefined,{signal})
            }
            this.state.message='Audio sent. Waiting for final Deepgram results.';await stream.close();if(failure)throw failure
            segments=[...collected.values()]
          }finally{signal.removeEventListener('abort',abort);stream.abort();await audio.close()}
        }
        signal.throwIfAborted()
        if(segments.some(s=>s.startMs<0||s.endMs<s.startMs||s.endMs>info.durationMs+1000))throw new Error('The engine returned invalid timestamps.')
        this.state.segments=segments.sort((a,b)=>a.startMs-b.startMs||a.endMs-b.endMs)
        this.resultMetadata={mode:config.mode,model:this.state.model}
        this.state.savedMeetingId=null;this.state.status='completed';this.state.message=segments.length?'Transcript ready. Save as Meeting is optional.':'Processing completed; no speech was recognized.'
        this.state.processedSeconds=info.durationMs/1000
      }finally{await rm(directory,{recursive:true,force:true})}
    }).catch(error=>{
      this.state.status=controller.signal.aborted||error?.name==='AbortError'||/cancelled|aborted/i.test(error instanceof Error?error.message:'')?'cancelled':'failed'
      this.state.message=this.state.status==='cancelled'?'Processing cancelled. The selected file and previous result are retained.':error instanceof Error?error.message:'Transcription failed. Retry is available.'
    }).finally(()=>{this.work=undefined;this.controller=undefined})
  }
  async cancel(){this.controller?.abort();await this.work}
  private async save(signal:AbortSignal){
    if(this.state.savedMeetingId){this.state.message='This result is already saved in Meetings.';return}
    if(!this.state.segments.length)throw new Error('Generate a transcript first.')
    if(await digest(this.path)!==this.hash)throw new Error('The source file changed. Upload and transcribe it again before saving.')
    const info=await inspectImportAudio(this.path),id=randomUUID(),now=Date.now(),config={title:this.state.file!.name.replace(/\.wav$/i,'').slice(0,160)||'Imported audio',microphoneEnabled:false,systemAudioEnabled:true,microphoneDeviceId:null}
    this.store.create(id,config,now)
    let spool:Awaited<ReturnType<RecordingStorage['spool']>>|undefined
    try{
      spool=await this.storage.spool(this.store.userData,id,config)
      const file=await open(this.path,'r')
      try{for(let offset=0;offset<info.dataSize;offset+=3200){signal.throwIfAborted();const frame=Buffer.alloc(3200),size=Math.min(3200,info.dataSize-offset);const read=await file.read(frame,0,size,info.dataOffset+offset);if(read.bytesRead!==size)throw new Error('Source audio became unreadable.');await spool.append('system',frame,{startSample:offset/2})}}finally{await file.close()}
      await spool.endSource('system',(3200-info.dataSize%3200)%3200/2)
      const paths=await spool.finalize()
      signal.throwIfAborted()
      if(await digest(this.path)!==this.hash)throw new Error('The source file changed during saving.')
      this.store.db.transaction(()=>{
        this.store.audio(id,paths)
        for(const segment of this.state.segments)this.store.saveFinal({...segment,id:randomUUID(),meetingId:id})
        this.store.recording(id,'completed',now+Math.round(info.durationMs))
        this.store.notesStatus(id,'completed','Imported transcript. Generate meeting insights when ready.')
        this.store.setSetting('audio-import-source:'+id,JSON.stringify({filename:this.state.file!.name,durationMs:info.durationMs,importedAt:now,...this.resultMetadata}))
      })()
      this.state.savedMeetingId=id;this.state.message='Saved in Meetings. Open it to generate meeting insights.';this.changed()
    }catch(error){
      await spool?.finalize().catch(()=>{})
      this.store.recording(id,'error',undefined,'Audio import could not be saved completely. Delete or recover this entry.');this.changed();throw error
    }
  }
}
