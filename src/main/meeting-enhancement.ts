import {randomUUID} from 'node:crypto'
import type {MeetingStore} from './db/repository'
import {enhancementState,ensureOriginal,reconcileSpeaker,selectTranscript,reconciliationIntervals} from './db/transcript-versions'
import {installedSpeechModel} from './sidecar-manager'
import {managedFiles} from './managed-files'
import type {TranscriptSegment} from '../shared/contracts'
import type {EnhancementRunner} from './enhancement-worker'
import {enhancementResultSchema} from './enhancement-worker'

export class MeetingEnhancement {
  private jobs=new Map<string,{controller:AbortController;work:Promise<void>}>()
  constructor(private readonly store:MeetingStore,private readonly runner:EnhancementRunner,
    private readonly background:<T>(operation:(signal:AbortSignal)=>Promise<T>)=>Promise<T>,private readonly changed:()=>void,
    private readonly refineSpeakers?:(id:string,signal:AbortSignal)=>Promise<unknown>){}
  recover():void{this.store.db.prepare("UPDATE transcript_versions SET status='failed',error='Enhancement was interrupted. Retry to create a new version.' WHERE status='processing'").run()}
  async cancel(id:string):Promise<void>{const job=this.jobs.get(id);job?.controller.abort();await job?.work.catch(()=>{})}
  start(id:string,model:'small.en'|'small'|'large-v3',onComplete?:()=>Promise<void>,language?:string|null):void {
    if(this.jobs.has(id))throw new Error('Enhancement is already running.')
    const state=enhancementState(this.store,id);if(!state.canStart)throw new Error(state.reason)
    const modelPath=installedSpeechModel(process.resourcesPath ?? '',model)
    if(!modelPath)throw new Error('Required '+model+' model is not installed. Install Systran/faster-whisper-'+model+' in the existing Vinxa local model cache; no model will be downloaded automatically.')
    ensureOriginal(this.store,id)
    const meeting=this.store.meeting(id),versionId=randomUUID(),now=Date.now(),controller=new AbortController()
    this.store.db.prepare("INSERT INTO transcript_versions(id,meetingId,kind,model,status,createdAt,updatedAt) VALUES (?,?,'enhanced',?,'processing',?,?)").run(versionId,id,model,now,now)
    const work=this.background(async backgroundSignal=>{
      const signal=AbortSignal.any([controller.signal,backgroundSignal])
      signal.throwIfAborted()
      await this.refineSpeakers?.(id,signal)
      const original=reconciliationIntervals(this.store,id,this.store.originalTranscript(id))
      const paths={mic:meeting.microphoneAudioPath,system:meeting.systemAudioPath},inputs:Partial<Record<'mic'|'system',string>>={}
      const files=await managedFiles(this.store.userData,id,Object.values(paths))
      const savedPaths=Object.values(paths).filter((p):p is string=>Boolean(p))
      const mixed=Boolean(paths.mic&&paths.mic===paths.system)||(savedPaths.length===1&&!/(?:microphone|system|_(?:local|remote)(?:_\d+)?)\.wav$/i.test(savedPaths[0]))
      for(const source of ['mic','system'] as const){const path=paths[source];if(path){if(!files.files.includes(path))throw new Error('audio file not found');if(!mixed)inputs[source]=path}}
      if(mixed)inputs.system=paths.system || paths.mic!
      signal.throwIfAborted()
      const result=enhancementResultSchema.parse(await this.runner({model,modelPath,inputs,language},signal,(processed,total)=>{
        if(signal.aborted)return
        this.store.db.prepare("UPDATE transcript_versions SET processedSeconds=MAX(processedSeconds,?),totalSeconds=?,updatedAt=? WHERE id=? AND status='processing'").run(processed,total,Date.now(),versionId);this.changed()
      }))
      signal.throwIfAborted()
      if(result.model!==model)throw new Error('The enhancement model did not match the requested model.')
      const segments:TranscriptSegment[]=[]
      for(const segment of result.segments){
        const words=segment.words?.length?segment.words:[{text:segment.text,startMs:segment.startMs,endMs:segment.endMs}]
        let group:TranscriptSegment|undefined
        for(const word of words){
          const speakerId=mixed?'unknown':reconcileSpeaker(segment.source,word.startMs,word.endMs,original)
          if(group&&group.speakerId===speakerId){group.text+=word.text;group.endMs=Math.max(group.endMs,word.endMs)}
          else {group={id:versionId+'-'+segments.length,meetingId:id,source:segment.source,speakerId,text:word.text,startMs:word.startMs,endMs:word.endMs,isFinal:true};segments.push(group)}
        }
      }
      segments.forEach(s=>{s.text=s.text.trim()});segments.sort((a,b)=>a.startMs-b.startMs||a.endMs-b.endMs)
      this.store.db.transaction(()=>{
        this.store.db.prepare("UPDATE transcript_versions SET status='completed',segments=?,sourceUnknown=?,updatedAt=?,processedSeconds=totalSeconds WHERE id=?").run(JSON.stringify(segments),Number(mixed),Date.now(),versionId)
        selectTranscript(this.store,id,versionId)
      })()
      this.changed()
    }).then(()=>{void Promise.resolve().then(()=>onComplete?.()).catch(()=>{})}).catch(error=>{
      const cancelled=controller.signal.aborted||error?.name==='AbortError'||/cancelled|aborted/i.test(error instanceof Error?error.message:'')
      // A confirmation-dialog failure after completion cannot downgrade a valid version.
      if(!this.store.db.open)return
      this.store.db.prepare("UPDATE transcript_versions SET status=?,error=?,updatedAt=? WHERE id=? AND status='processing'").run(cancelled?'cancelled':'failed',cancelled?'Enhancement cancelled. Original transcript retained.':error instanceof Error?error.message:'Enhancement failed. Retry is available.',Date.now(),versionId)
      this.changed()
    }).finally(()=>this.jobs.delete(id))
    this.jobs.set(id,{controller,work});this.changed()
  }
}
