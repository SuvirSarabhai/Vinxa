import type { MeetingStore } from './repository'
import { searchQuerySchema, searchResultsSchema } from '../../shared/phase4'
// Accept words rather than passing FTS operators from the UI. A trailing prefix
// is supported for every term. Quotes/operators/punctuation are harmless input.
export function searchMeetings(store: MeetingStore, input: string) {
  const words = searchQuerySchema.parse(input).match(/[\p{L}\p{N}\p{M}]+/gu)?.slice(0,20) ?? []
  if (!words.length) return []
  for (const meeting of store.list().meetings) store.get(meeting.id)
  const query = words.map(word => '"' + word + '"*').join(' AND ')
  return searchResultsSchema.parse(store.db.prepare(`
    SELECT * FROM (
      SELECT f.meetingId,m.title,'Transcript' category,f.segmentId targetId,f.segmentId,f.rawText text,
        snippet(workspace_transcript_fts,0,char(1),char(2),'…',24) snippet,f.source,f.speaker,f.startMs atMs
      FROM workspace_transcript_fts f JOIN meetings m ON m.id=f.meetingId
      WHERE workspace_transcript_fts MATCH ?
      UNION ALL
      SELECT f.meetingId,m.title,f.category,f.targetId,t.id,f.text,
        snippet(notes_fts,0,char(1),char(2),'…',24),t.source,COALESCE(a.label,r.label,s.displayName),COALESCE(f.atMs,t.startMs)
      FROM notes_fts f JOIN meetings m ON m.id=f.meetingId
      LEFT JOIN note_sources n ON n.meetingId=f.meetingId AND n.targetId=f.targetId
      LEFT JOIN transcript_segments t ON t.meetingId=n.meetingId AND t.id=n.segmentId
      LEFT JOIN speakers s ON s.meetingId=t.meetingId AND s.source=t.source
      LEFT JOIN remote_speakers r ON r.meetingId=t.meetingId AND r.segmentId=t.id
      LEFT JOIN diarization_labels a ON a.meetingId=t.meetingId AND a.segmentId=t.id WHERE notes_fts MATCH ? AND f.category<>'Action item'
      UNION ALL
      SELECT f.meetingId,m.title,'Action item',f.targetId,t.id,f.text,
        snippet(workspace_action_fts,0,char(1),char(2),'…',24),t.source,s.displayName,t.startMs
      FROM workspace_action_fts f JOIN meetings m ON m.id=f.meetingId
      LEFT JOIN note_sources n ON n.meetingId=f.meetingId AND n.targetId=f.targetId
      LEFT JOIN transcript_segments t ON t.meetingId=n.meetingId AND t.id=n.segmentId
      LEFT JOIN speakers s ON s.meetingId=t.meetingId AND s.source=t.source
      WHERE workspace_action_fts MATCH ?
    ) ORDER BY meetingId,COALESCE(atMs,-1),category,targetId LIMIT 200
  `).all(query,query,query)).map(result => {
    if (!result.segmentId) return result
    const detail = store.get(result.meetingId), segment = detail.transcript.find(s => s.id === result.segmentId)
    return segment ? {...result,speaker:detail.speakers[segment.speakerId ?? ''] ?? detail.speakers[segment.source]} : result
  })
}
