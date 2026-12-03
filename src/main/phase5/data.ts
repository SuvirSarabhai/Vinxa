import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { MeetingStore } from '../db/repository'
import { bookmarkSchema, passageSchema } from '../../shared/phase5'

export function bookmarks(store: MeetingStore, id: string) {
  const meeting=store.meeting(id),transcript=store.transcript(id)
  const rows=z.array(bookmarkSchema).parse(store.db.prepare('SELECT * FROM bookmarks WHERE meetingId=? ORDER BY atMs,id').all(id))
  return rows.map(bookmark=>{
    const segment=transcript.find(segment=>segment.startMs<=bookmark.atMs&&segment.endMs>=bookmark.atMs)
    // One source can be far ahead of the other. Its newest segment cannot prove
    // that a bookmarked moment has already been processed by both sources.
    const pending=!segment&&['recording','paused','stopping','processing'].includes(meeting.recordingStatus)
    return {...bookmark,status:segment?'attached' as const:pending?'pending' as const:'empty' as const,segmentId:segment?.id??null,preview:segment?.text??null}
  })
}
export function addBookmark(store: MeetingStore, id: string, atMs: number) {
  const meeting = store.meeting(id)
  if (meeting.recordingStatus !== 'recording') throw new Error('Bookmarks require an active, unpaused recording.')
  const value = bookmarkSchema.parse({ id: randomUUID(), meetingId: id, atMs, note: 'Bookmarked moment' })
  store.db.prepare('INSERT INTO bookmarks VALUES (@id,@meetingId,@atMs,@note)').run(value)
  return value
}
/** Extractive answers: every displayed word of evidence comes from saved text. */
export function askMeetings(store: MeetingStore, question: string, meetingId?: string) {
  const stop = new Set('a an the is are was were do does did i we you they it to of in on for and or what when who how where why please tell me about'.split(' '))
  const words = [...new Set(question.toLowerCase().match(/[\p{L}\p{N}\p{M}]+/gu) ?? [])].filter(w => !stop.has(w)).slice(0, 16)
  if (!words.length) return []
  for(const meeting of store.list().meetings)if(['completed','interrupted','error'].includes(meeting.recordingStatus))store.get(meeting.id)
  const query = words.map(w => '"' + w + '"*').join(' OR ')
  const transcript = z.array(passageSchema).parse(store.db.prepare(`
    SELECT t.meetingId,m.title,t.segmentId,t.speaker,t.startMs atMs,t.rawText text
    FROM workspace_transcript_fts t JOIN meetings m ON m.id=t.meetingId
    WHERE workspace_transcript_fts MATCH ? AND m.recordingStatus IN ('completed','interrupted','error')
      AND (? IS NULL OR m.id=?)
      AND m.id NOT IN (SELECT meetingId FROM deletion_jobs)
    ORDER BY bm25(workspace_transcript_fts),m.startedAt DESC,t.startMs LIMIT 8
  `).all(query, meetingId ?? null, meetingId ?? null)).map(p=>{
    const detail=store.get(p.meetingId), segment=detail.transcript.find(s=>s.id===p.segmentId)
    return {...p,speaker:segment ? detail.speakers[segment.speakerId ?? ''] ?? detail.speakers[segment.source] : p.speaker,
      startedAt:detail.meeting.startedAt,sourceType:'Transcript' as const,targetId:p.segmentId}
  })
  const generated=store.db.prepare(`SELECT f.meetingId,m.title,m.startedAt,f.targetId,f.category sourceType,f.text
    FROM notes_fts f JOIN meetings m ON m.id=f.meetingId WHERE notes_fts MATCH ?
    AND f.category IN ('Summary','Notes','Decision') AND m.recordingStatus IN ('completed','interrupted','error')
    AND (? IS NULL OR m.id=?) AND m.id NOT IN (SELECT meetingId FROM deletion_jobs)
    ORDER BY bm25(notes_fts),m.startedAt DESC LIMIT 8`).all(query,meetingId ?? null,meetingId ?? null) as
    {meetingId:string;title:string;startedAt:number;targetId:string;sourceType:'Summary'|'Notes'|'Decision'|'Action item';text:string}[]
  const actions=store.db.prepare(`SELECT f.meetingId,m.title,m.startedAt,f.targetId,'Action item' sourceType,f.text
    FROM workspace_action_fts f JOIN meetings m ON m.id=f.meetingId WHERE workspace_action_fts MATCH ?
    AND m.recordingStatus IN ('completed','interrupted','error') AND (? IS NULL OR m.id=?)
    AND m.id NOT IN (SELECT meetingId FROM deletion_jobs) ORDER BY bm25(workspace_action_fts),m.startedAt DESC LIMIT 8`).all(query,meetingId ?? null,meetingId ?? null) as typeof generated
  const passages=[...generated,...actions].slice(0,8).map(p=>({...p,segmentId:'',speaker:'',atMs:0}))
  // Interleave source types so one large transcript cannot crowd out notes.
  return z.array(passageSchema).parse(Array.from({length:8},(_,i)=>[transcript[i],passages[i]]).flat().filter(Boolean).slice(0,8))
}
