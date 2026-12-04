import { randomUUID } from 'node:crypto'
import type { MeetingStore } from '../db/repository'
import type { TranscriptSegment } from '../../shared/contracts'
import { ensureOriginal, reconcileSpeaker, reconciliationIntervals, selectTranscript } from '../db/transcript-versions'
import { refinementResultSchema } from '../refinement'

/** Reuse saved Small word timestamps: no second transcription or paid request. */
export function alignRefinedTranscript(store: MeetingStore, id: string): boolean {
  if (store.db.prepare("SELECT 1 FROM transcript_selection s JOIN transcript_versions v ON v.id=s.versionId WHERE s.meetingId=? AND v.kind='enhanced'").get(id)) return false
  const row = store.db.prepare("SELECT result FROM meeting_refinements WHERE meetingId=? AND status='completed'").get(id) as {result:string|null}|undefined
  if (!row?.result) return false
  const result = refinementResultSchema.parse(JSON.parse(row.result))
  const intervals = reconciliationIntervals(store,id,store.originalTranscript(id))
  const versionId=randomUUID(), segments:TranscriptSegment[]=[]
  for (const source of ['mic','system'] as const) for (const segment of result.sources[source]?.segments ?? []) {
    if (!segment.words?.length || segment.words.map(w=>w.text).join(' ') !== segment.text ||
      segment.words.some(w=>w.start_ms<segment.start_ms || w.end_ms>segment.end_ms)) return false
    let group:TranscriptSegment|undefined
    for (const word of segment.words) {
      const speakerId=reconcileSpeaker(source,word.start_ms,word.end_ms,intervals)
      if (group?.speakerId===speakerId) { group.text+=' '+word.text; group.endMs=word.end_ms }
      else {group={id:versionId+'-'+segments.length,meetingId:id,source,speakerId,text:word.text,
        startMs:word.start_ms,endMs:word.end_ms,isFinal:true};segments.push(group)}
    }
  }
  if (!segments.length) return false
  segments.sort((a,b)=>a.startMs-b.startMs||a.endMs-b.endMs)
  store.db.transaction(()=>{
    ensureOriginal(store,id)
    const now=Date.now()
    store.db.prepare("INSERT INTO transcript_versions(id,meetingId,kind,model,status,createdAt,updatedAt,segments) VALUES (?,?,'enhanced','small','completed',?,?,?)")
      .run(versionId,id,now,now,JSON.stringify(segments))
    selectTranscript(store,id,versionId)
  })()
  return true
}
