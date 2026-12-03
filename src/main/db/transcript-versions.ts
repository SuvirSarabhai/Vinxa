import {randomUUID} from 'node:crypto'
import {existsSync} from 'node:fs'
import {z} from 'zod'
import {transcriptSegmentSchema} from '../../shared/schemas'
import type {TranscriptSegment} from '../../shared/contracts'
import type {MeetingStore} from './repository'
import {installedSpeechModel} from '../sidecar-manager'

export function ensureOriginal(store:MeetingStore,id:string):void {
  if(!['completed','interrupted','error'].includes(store.meeting(id).recordingStatus))return
  if(store.db.prepare("SELECT 1 FROM transcript_versions WHERE meetingId=? AND kind='original'").get(id))return
  const versionId=randomUUID(),now=Date.now()
  store.db.transaction(()=>{
    store.db.prepare("INSERT INTO transcript_versions(id,meetingId,kind,model,status,createdAt,updatedAt,segments) VALUES (?,?,'original','base.en','completed',?,?,?)")
      .run(versionId,id,now,now,JSON.stringify(store.originalTranscript(id)))
    store.db.prepare('INSERT OR IGNORE INTO transcript_selection VALUES (?,?)').run(id,versionId)
  })()
}
export function selectedTranscript(store:MeetingStore,id:string):TranscriptSegment[] {
  ensureOriginal(store,id)
  const row=store.db.prepare(`SELECT v.kind,v.segments FROM transcript_selection s JOIN transcript_versions v ON v.id=s.versionId WHERE s.meetingId=? AND v.status='completed'`).get(id) as {kind:string;segments:string}|undefined
  return row?.kind==='enhanced'?z.array(transcriptSegmentSchema).parse(JSON.parse(row.segments)):store.originalTranscript(id)
}
export function enhancementLanguage(store:MeetingStore,id:string):'en'|'multi'|null {
  const row=store.db.prepare('SELECT config FROM meeting_refinements WHERE meetingId=?').get(id) as {config:string}|undefined
  try {const language=row?JSON.parse(row.config).language:null;return language==='en'?'en':language==='hi'||language==='en-hi'?'multi':null}catch{return null}
}
export function enhancementState(store:MeetingStore,id:string) {
  ensureOriginal(store,id)
  const meeting=store.meeting(id)
  const versions=(store.db.prepare('SELECT id,kind,model,status,createdAt,updatedAt,processedSeconds,totalSeconds,error,sourceUnknown FROM transcript_versions WHERE meetingId=? ORDER BY createdAt,id').all(id) as
    {id:string;kind:'original'|'enhanced';model:string;status:'processing'|'completed'|'failed'|'cancelled';createdAt:number;updatedAt:number;processedSeconds:number;totalSeconds:number;error:string|null;sourceUnknown:number}[]).map(v=>({...v,sourceUnknown:Boolean(v.sourceUnknown)}))
  const selected=store.db.prepare('SELECT versionId FROM transcript_selection WHERE meetingId=?').get(id) as {versionId:string}|undefined
  const paths=[meeting.microphoneAudioPath,meeting.systemAudioPath].filter((p):p is string=>Boolean(p))
  const language=enhancementLanguage(store,id),model=language==='en'?'small.en':'small'
  const installed=language?installedSpeechModel(process.resourcesPath ?? '',model):installedSpeechModel(process.resourcesPath ?? '','small')||installedSpeechModel(process.resourcesPath ?? '','small.en')
  const reason=store.db.prepare("SELECT 1 FROM meetings WHERE recordingStatus IN ('recording','paused','stopping','processing')").get()?'Finish recording before enhancing a transcript.':
    versions.some(v=>v.status==='processing')?'Transcript enhancement is already running.':
    !paths.length||paths.some(p=>!existsSync(p))?'audio file not found':
    !installed?'Required model '+(language?model:'small.en (English) or small (multilingual)')+' is not installed. Install the corresponding Systran faster-whisper model in the existing Vinxa local model cache. Models are never downloaded automatically.':''
  return {selectedVersionId:selected?.versionId ?? null,versions,canStart:!reason,reason}
}
export function selectTranscript(store:MeetingStore,id:string,versionId:string):void {
  if(!store.db.prepare("SELECT 1 FROM transcript_versions WHERE id=? AND meetingId=? AND status='completed'").get(versionId,id))throw new Error('Select a completed transcript version from this meeting.')
  store.db.prepare('INSERT INTO transcript_selection VALUES (?,?) ON CONFLICT(meetingId) DO UPDATE SET versionId=excluded.versionId').run(id,versionId)
}
export function reconciliationIntervals(store:MeetingStore,id:string,original:TranscriptSegment[]):TranscriptSegment[] {
  const turns=store.db.prepare('SELECT source,speakerId,startMs,endMs FROM speaker_turns WHERE meetingId=?').all(id) as Pick<TranscriptSegment,'source'|'speakerId'|'startMs'|'endMs'>[]
  const corrected=new Set((store.db.prepare("SELECT segmentId FROM speaker_assignments WHERE meetingId=? AND status='manual'").all(id) as {segmentId:string}[]).map(row=>row.segmentId))
  const manual=original.filter(s=>corrected.has(s.id)),output:TranscriptSegment[]=[]
  for(const source of ['mic','system'] as const){
    const candidates=turns.filter(t=>t.source===source)
    if(!candidates.length){output.push(...original.filter(s=>s.source===source));continue}
    for(const turn of candidates){
      let ranges:[[number,number]]|[number,number][]=[[turn.startMs,turn.endMs]]
      for(const correction of manual.filter(s=>s.source===source))ranges=ranges.flatMap(([start,end])=>{
        if(correction.endMs<=start||correction.startMs>=end)return [[start,end] as [number,number]]
        return [...(correction.startMs>start?[[start,correction.startMs] as [number,number]]:[]),...(correction.endMs<end?[[correction.endMs,end] as [number,number]]:[])]
      })
      for(const [startMs,endMs] of ranges)output.push({...turn,id:'interval-'+output.length,meetingId:id,text:'',startMs,endMs,isFinal:true})
    }
    output.push(...manual.filter(s=>s.source===source))
  }
  return output
}
/** Score the union of overlapping intervals per existing identity within a source. */
export function reconcileSpeaker(source:string,start:number,end:number,original:TranscriptSegment[],threshold=0.5):string {
  const groups=new Map<string,[number,number][]>()
  for(const s of original){
    if(s.source!==source || !s.speakerId || s.speakerId==='unknown' || s.endMs<=start || s.startMs>=end)continue
    const intervals=groups.get(s.speakerId) ?? [];intervals.push([Math.max(start,s.startMs),Math.min(end,s.endMs)]);groups.set(s.speakerId,intervals)
  }
  const scores=[...groups].map(([id,ranges])=>{
    ranges.sort((a,b)=>a[0]-b[0]);let total=0,left=-1,right=-1
    for(const [a,b] of ranges){if(a>right){total+=Math.max(0,right-left);left=a;right=b}else right=Math.max(right,b)}
    return {id,score:(total+Math.max(0,right-left))/Math.max(1,end-start)}
  }).sort((a,b)=>b.score-a.score)
  return !scores.length||scores[0].score<threshold||(scores[1]&&Math.abs(scores[0].score-scores[1].score)<0.000001)?'unknown':scores[0].id
}
