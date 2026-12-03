import { open, stat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { managedFiles } from '../managed-files'
import { assertMeetingIdle } from '../delete-meeting'
import type { MeetingStore } from '../db/repository'
import type { SpeakerTurn } from '../../shared/diarization'
import { DiarizationStore } from './store'
import { unknown } from './registry'
import { diarizationRuntime, DiarizationWorker, evidenceSchema, type AudioWindow, type Evidence } from './worker'

/** Saved PCM is read in 2s copies, through the exact live engine, CPU only. */
export async function refineSpeakers(store:MeetingStore,id:string,root:string,signal?:AbortSignal, background=false):Promise<number> {
  signal?.throwIfAborted()
  if (!background) assertMeetingIdle(store,id)
  else if (store.meeting(id).recordingStatus !== 'completed') throw new Error('Finish saving audio before speaker refinement.')
  if(store.db.prepare("SELECT 1 FROM meetings WHERE recordingStatus IN ('recording','paused','stopping','processing')").get())throw new Error('Stop recording before refining speakers.')
  const data=new DiarizationStore(store,id),view=data.view(),meeting=store.meeting(id)
  if(!view.microphoneMode)throw new Error('Refinement requires a meeting recorded with live speaker attribution.')
  const sources=([['system',meeting.systemAudioPath],['mic',view.microphoneMode==='shared'?meeting.microphoneAudioPath:null]] as const).filter((v):v is ['system'|'mic',string]=>!!v[1])
  if(!sources.length)throw new Error('No diarized audio source was saved.')
  const files=await managedFiles(store.userData,id,sources.map(s=>s[1]))
  if(sources.some(s=>!files.files.includes(s[1])))throw new Error('Saved audio is missing.')
  const registry=data.registry(),turns:SpeakerTurn[]=[]
  const cloudTurns=store.db.prepare("SELECT source,startMs,endMs,speakerId,confidence,status FROM speaker_turns WHERE meetingId=? AND speakerId LIKE 'dg-%'").all(id) as SpeakerTurn[]
  const cloudEnds={mic:0,system:0};for(const turn of cloudTurns)cloudEnds[turn.source]=Math.max(cloudEnds[turn.source],turn.endMs)
  const cloudEnd=(source:'mic'|'system')=>cloudEnds[source]
  const manualTurns=store.db.prepare("SELECT source,startMs,endMs,speakerId,confidence,status FROM speaker_turns WHERE meetingId=? AND status='manual'").all(id) as SpeakerTurn[]
  turns.push(...cloudTurns,...manualTurns)
  let pending:((e:Evidence)=>void)|undefined, reject:((e:Error)=>void)|undefined, failure:string|undefined
  // Resolve the runtime before constructing the worker so unavailable setups
  // fail immediately without leaving a pending inference promise.
  const runtime=diarizationRuntime(root,process.resourcesPath)
  const modelIdentity = await Promise.all([runtime.env.VINXA_LIVE_DIARIZATION_MODEL, runtime.env.VINXA_LIVE_DIARIZATION_VAD].map(async path => {
    if (!path) return null
    const info = await stat(path)
    return [path, info.size, info.mtimeMs]
  }))
  const worker=new DiarizationWorker(()=>runtime,(_window,e)=>{pending?.(e);pending=undefined;reject=undefined},message=>{
    if(/unavailable|stopped|behind/.test(message)){failure=message;reject?.(new Error(message))}
  },Number.POSITIVE_INFINITY)
  async function analyze(window:AudioWindow):Promise<Evidence> {
    signal?.throwIfAborted()
    if(failure)throw new Error(failure)
    return new Promise((resolve,rejectPromise)=>{
      const abort=()=>reject?.(new Error('Speaker refinement cancelled.'))
      const cleanup=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort)}
      const timer=setTimeout(()=>{cleanup();rejectPromise(new Error('Speaker refinement timed out.'))},20000)
      pending=e=>{cleanup();resolve(e)};reject=e=>{cleanup();rejectPromise(e)}
      signal?.addEventListener('abort',abort,{once:true})
      worker.offer(window)
    })
  }
  try{
    for(const [source,path] of sources){
      const file=await open(path,'r')
      try{
        const header=Buffer.alloc(44);await file.read(header,0,44,0)
        if(header.toString('ascii',0,4)!=='RIFF'||header.toString('ascii',8,12)!=='WAVE'||header.toString('ascii',12,16)!=='fmt '||header.readUInt32LE(16)!==16||header.readUInt16LE(20)!==1||header.readUInt16LE(22)!==1||header.readUInt32LE(24)!==16000||header.readUInt16LE(34)!==16||header.toString('ascii',36,40)!=='data')throw new Error('Refinement expects Vinxa mono 16 kHz PCM WAV.')
        const bytes=header.readUInt32LE(40)
        if(bytes>16000*2*3600)throw new Error('Refinement is limited to one hour per source; live labels remain available.')
        for(let offset=0;offset<bytes;offset+=64000){
          if((offset+Math.min(64000,bytes-offset))/32<=cloudEnd(source))continue
          const pcm=Buffer.alloc(Math.min(64000,bytes-offset));const {bytesRead}=await file.read(pcm,0,pcm.length,44+offset)
          if(bytesRead!==pcm.length)throw new Error('Saved WAV is incomplete.')
          const key=createHash('sha256').update(JSON.stringify([1,source,offset,modelIdentity])).update(pcm).digest('hex')
          const saved=store.db.prepare("SELECT value FROM postprocess_chunks WHERE meetingId=? AND stage='speakers' AND key=?").get(id,key) as {value:string}|undefined
          const cached=evidenceSchema.safeParse(saved ? JSON.parse(saved.value) : undefined)
          const e=cached.success ? cached.data : await analyze({source,startSample:offset/2,pcm,queuedAt:performance.now()})
          signal?.throwIfAborted()
          if(!cached.success)store.db.prepare("INSERT OR REPLACE INTO postprocess_chunks VALUES(?,'speakers',?,?)").run(id,key,JSON.stringify(e))
          const attribution=e.embedding?registry.assign(e.embedding,source,e.speechMs):{...unknown}
          for(const [a,b] of e.spans)if(b>a&&b<=pcm.length/2){
            const startMs=Math.max(cloudEnd(source),Math.floor((offset/2+a)/16)),endMs=Math.floor((offset/2+b)/16)
            if(endMs>startMs)turns.push({...attribution,source,startMs,endMs})
          }
          if(turns.length>20000)throw new Error('Too many speech boundaries; live labels retained.')
        }
      }finally{await file.close()}
    }
    const db=store.db
    signal?.throwIfAborted()
    let changes=0
    db.transaction(()=>{
      const assignments=db.prepare('SELECT segmentId,speakerId,confidence,status FROM speaker_assignments WHERE meetingId=?').all(id)
      const priorTurns=db.prepare('SELECT * FROM speaker_turns WHERE meetingId=?').all(id)
      const snapshot={speakers:data.registry().speakers,assignments,turns:priorTurns,refinement:true}
      db.prepare('INSERT INTO speaker_edits(meetingId,snapshot) VALUES (?,?)').run(id,JSON.stringify(snapshot))
      db.prepare('DELETE FROM speaker_edits WHERE meetingId=? AND id NOT IN (SELECT id FROM speaker_edits WHERE meetingId=? ORDER BY id DESC LIMIT 10)').run(id,id)
      db.prepare('DELETE FROM speaker_turns WHERE meetingId=?').run(id)
      data.evidence(turns,registry)
      for(const segment of store.transcript(id)){
        const before=view.assignments[segment.id]?.speakerId
        if(data.assign(segment).speakerId!==before)changes++
      }
      data.message(`Refined ${changes} speaker assignments. Review Transcript; Undo restores the previous labels. Manual corrections and names were retained.`)
      if(background)store.db.prepare("UPDATE postprocess_stages SET status='completed',message='Speaker refinement completed.' WHERE meetingId=? AND stage='speakers'").run(id)
      store.db.prepare("DELETE FROM postprocess_chunks WHERE meetingId=? AND stage='speakers'").run(id)
    })()
    return changes
  }finally{await worker.close()}
}
