import { ensureOriginal } from '../db/transcript-versions'
import { stat } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { managedFiles } from '../managed-files'
import { assertMeetingIdle } from '../delete-meeting'
import type { MeetingStore } from '../db/repository'
import type { SpeakerTurn } from '../../shared/diarization'
import { DiarizationStore } from './store'
import { cosine, type SpeakerRegistry } from './registry'
import { offlineRuntime, offlineTurnsSchema, runOfflineDiarization, type OfflineTurn } from './offline'


/** Match recording-level clusters to existing names without collapsing distinct voices. */
export function clusterTurns(registry: SpeakerRegistry, source: 'mic'|'system', turns: OfflineTurn[]): SpeakerTurn[] {
  const used = new Set<string>(), mapping = new Map<number, string>()
  for (const turn of [...turns].sort((a,b) => a.startMs-b.startMs)) {
    if (mapping.has(turn.speaker)) continue
    const vector = turns.find(t => t.speaker === turn.speaker && t.embedding)?.embedding ?? []
    const ranked = registry.speakers.filter(s => s.source === source && (!used.has(s.mergedInto ?? s.id) || s.mergedInto))
      .map(s => ({s, score: cosine(s.centroid, vector)})).sort((a,b) => b.score-a.score)
    const first = ranked[0]
    let speakerId: string
    if (first && first.score >= .75 && first.score-(ranked[1]?.score ?? -1) >= .1) {
      speakerId = first.s.mergedInto ?? first.s.id
    } else {
      speakerId = 'spk-'+randomUUID()
      registry.speakers.push({id:speakerId,displayName:'Speaker '+(registry.speakers.length+1),source,
        status:'confirmed',centroid:vector,observations:1,mergedInto:null})
    }
    mapping.set(turn.speaker,speakerId);used.add(speakerId)
  }
  return turns.map(t => ({source,startMs:t.startMs,endMs:t.endMs,speakerId:mapping.get(t.speaker)!,
    // Coverage evidence, not a calibrated probability of a correct identity.
    confidence:.8,status:'confirmed'}))
}

/** Full-recording segmentation and clustering, independent of live capture. */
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
  const runtime=offlineRuntime(root,process.resourcesPath)
  const modelIdentity=await Promise.all([runtime.env.VINXA_DIARIZATION_SEGMENTATION!,runtime.env.VINXA_DIARIZATION_EMBEDDING!].map(async path=>{
    const info=await stat(path);return [path,info.size,info.mtimeMs]
  }))
  for(const [source,path] of sources){
    signal?.throwIfAborted()
    const info=await stat(path)
    const key=createHash('sha256').update(JSON.stringify(['full-recording-v1',source,path,info.size,info.mtimeMs,modelIdentity])).digest('hex')
    const saved=store.db.prepare("SELECT value FROM postprocess_chunks WHERE meetingId=? AND stage='speakers' AND key=?").get(id,key) as {value:string}|undefined
    const cached=offlineTurnsSchema.safeParse(saved?JSON.parse(saved.value):undefined)
    const output=cached.success?cached.data:await runOfflineDiarization(runtime,path,signal)
    signal?.throwIfAborted()
    if(!cached.success)store.db.prepare("INSERT OR REPLACE INTO postprocess_chunks VALUES(?,'speakers',?,?)").run(id,key,JSON.stringify(output))
    const remaining=output.filter(t=>t.endMs>cloudEnd(source)).map(t=>({...t,startMs:Math.max(t.startMs,cloudEnd(source))}))
    turns.push(...clusterTurns(registry,source,remaining))
  }
  const db=store.db
  signal?.throwIfAborted()
  let changes=0
  db.transaction(()=>{
    ensureOriginal(store,id)
    const selectedVersionId=(db.prepare('SELECT versionId FROM transcript_selection WHERE meetingId=?').get(id) as {versionId:string}).versionId
    const assignments=db.prepare('SELECT segmentId,speakerId,confidence,status FROM speaker_assignments WHERE meetingId=?').all(id)
    const priorTurns=db.prepare('SELECT * FROM speaker_turns WHERE meetingId=?').all(id)
    const snapshot={speakers:data.registry().speakers,assignments,turns:priorTurns,refinement:true,selectedVersionId}
    db.prepare('INSERT INTO speaker_edits(meetingId,snapshot) VALUES (?,?)').run(id,JSON.stringify(snapshot))
    db.prepare('DELETE FROM speaker_edits WHERE meetingId=? AND id NOT IN (SELECT id FROM speaker_edits WHERE meetingId=? ORDER BY id DESC LIMIT 10)').run(id,id)
    db.prepare('DELETE FROM speaker_turns WHERE meetingId=?').run(id)
    data.evidence(turns,registry)
    for(const segment of store.originalTranscript(id)){
      const before=view.assignments[segment.id]?.speakerId
      if(data.assign(segment).speakerId!==before)changes++
    }
    data.message(`Refined ${changes} speaker assignments. Review Transcript; Undo restores the previous labels. Full-recording speaker analysis completed. Manual corrections and matched names were retained. Use Enhance Transcript to split words at speaker changes.`)
    if(background)store.db.prepare("UPDATE postprocess_stages SET status='completed',message='Speaker refinement completed.' WHERE meetingId=? AND stage='speakers'").run(id)
    store.db.prepare("DELETE FROM postprocess_chunks WHERE meetingId=? AND stage='speakers'").run(id)
  })()
  return changes
}
