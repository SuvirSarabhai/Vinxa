import Database from 'better-sqlite3'
import { DiarizationStore } from '../diarization/store'
import { mkdirSync, existsSync, lstatSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { z } from 'zod'
import { processingProgressSchema, type ProcessingProgress } from '../../shared/processing-progress'
import { migrate, migrations } from './migrations'
import { meetingSchema, meetingDetailSchema, librarySchema, meetingIdSchema, meetingCommandSchema, refinementCandidateSchema } from '../../shared/meetings'
import type { Meeting, MeetingRepository, NoteSources, TranscriptRepository } from '../../shared/meetings'
import { meetingInsightsSchema, recordingConfigSchema, transcriptSegmentSchema } from '../../shared/schemas'
import type { MeetingInsights, RecordingConfig, TranscriptSegment } from '../../shared/contracts'
import { bookmarks } from '../phase5/data'
import { intelligenceMeta, topicNotes, saveGenerated } from './intelligence'
import type { RegenerationOptions } from '../../shared/intelligence'
import { participants, resolveActionOwners, renameParticipant } from './participants'
import { selectedTranscript, enhancementState } from './transcript-versions'
import {actionSentence} from '../../shared/notes-format'

const selectMeeting = `SELECT m.*,
  (SELECT COUNT(*) FROM action_items a WHERE a.meetingId=m.id) AS actionItemCount,
  (SELECT COUNT(*) FROM action_items a WHERE a.meetingId=m.id AND a.status='pending') AS pendingActionCount
  FROM meetings m`
const storedSegment = z.object({ ...transcriptSegmentSchema.shape,
  isFinal: z.literal(1).transform(() => true) }).pipe(transcriptSegmentSchema)
export class MeetingStore implements MeetingRepository, TranscriptRepository {
  readonly db: Database.Database
  constructor(readonly userData: string) {
    mkdirSync(userData, { recursive: true })
    this.db = new Database(join(userData, 'meetings.sqlite3'))
    try {
      const hasSchema=this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_migrations'").get()
      const version=hasSchema?(this.db.prepare('SELECT MAX(version) version FROM schema_migrations').get() as {version:number|null}).version??0:0
      if(hasSchema&&version<migrations.at(-1)!.version){
        const folder=join(userData,'backups');mkdirSync(folder,{recursive:true})
        if(lstatSync(folder).isSymbolicLink())throw new Error('Linked migration backup directory refused.')
        const target=join(folder,`before-schema-${version}-${randomUUID()}.sqlite3`)
        if(existsSync(target))throw new Error('Backup target already exists.')
        this.db.prepare('VACUUM main INTO ?').run(target)
      }
      migrate(this.db)
    } catch (error) { this.db.close(); throw error }
  }
  close(): void { this.db.close() }
  processingProgress(id: string, input: ProcessingProgress): void {
    const value = processingProgressSchema.parse(input)
    this.db.prepare(`INSERT INTO meeting_progress(meetingId,stage,completed,total,message) VALUES (@meetingId,@stage,@completed,@total,@message)
      ON CONFLICT(meetingId) DO UPDATE SET stage=excluded.stage,completed=excluded.completed,total=excluded.total,message=excluded.message`)
      .run({ meetingId: id, ...value })
  }
  create(id: string, config: RecordingConfig, startedAt: number): Meeting {
    meetingIdSchema.parse(id)
    const value = recordingConfigSchema.parse(config)
    z.number().int().nonnegative().parse(startedAt)
    const now = Date.now()
    this.db.transaction(() => {
      this.db.prepare(`INSERT INTO meetings(id,title,startedAt,recordingStatus,createdAt,updatedAt)
        VALUES (?,?,?,'recording',?,?)`).run(id, value.title, startedAt, now, now)
      const insert = this.db.prepare('INSERT INTO speakers VALUES (?,?,?)')
      insert.run(id, 'mic', 'You')
      insert.run(id, 'system', 'Remote')
    })()
    return this.meeting(id)
  }
  meeting(id: string): Meeting {
    const row = this.db.prepare(selectMeeting + ' WHERE m.id = ?').get(meetingIdSchema.parse(id))
    if (!row) throw new Error('Meeting was not found.')
    return meetingSchema.parse(row)
  }
  list() {
    const meetings = this.db.prepare(selectMeeting + ' ORDER BY m.startedAt DESC,m.id').all()
    const stats = this.db.prepare(`SELECT (SELECT COUNT(*) FROM meetings) AS totalMeetings,
      (SELECT COUNT(*) FROM action_items WHERE status='pending') AS pendingActions`).get()
    return librarySchema.parse({ meetings, stats })
  }
  originalTranscript(id: string): TranscriptSegment[] {
    return this.db.prepare(`SELECT t.id,t.meetingId,t.source,COALESCE(a.speakerId,r.label,t.speakerId) speakerId,t.text,t.startMs,t.endMs,t.isFinal
      FROM transcript_segments t LEFT JOIN remote_speakers r ON r.meetingId=t.meetingId AND r.segmentId=t.id
      LEFT JOIN speaker_assignments a ON a.meetingId=t.meetingId AND a.segmentId=t.id
      WHERE t.meetingId=? ORDER BY t.startMs,t.endMs,t.id`)
      .all(meetingIdSchema.parse(id)).map(row => storedSegment.parse(row))
  }
  transcript(id:string):TranscriptSegment[] { return selectedTranscript(this,id) }
  get(id: string) {
    const meeting = this.meeting(id)
    const notes = z.object({ summary: z.string() }).optional().parse(this.db.prepare('SELECT summary FROM meeting_notes WHERE meetingId=?').get(id))
    const decisions = this.db.prepare('SELECT text,atMs FROM decisions WHERE meetingId=? ORDER BY atMs,id').all(id)
    const actions = this.db.prepare('SELECT id,task,owner,due,status FROM action_items WHERE meetingId=? ORDER BY rowid').all(id) as {id:string;task:string;owner:string|null;due:string|null;status:'pending'|'done'}[]
    const speakers = z.array(z.object({ source: z.enum(['mic', 'system']), displayName: z.string() }))
      .parse(this.db.prepare('SELECT source,displayName FROM speakers WHERE meetingId=?').all(id))
    const names: {mic:string;system:string;[key:string]:string} = { mic: 'You', system: 'Remote' }
    for (const speaker of speakers) names[speaker.source] = speaker.displayName
    const diarization = new DiarizationStore(this,id).view()
    for (const speaker of diarization.speakers) if (!speaker.mergedInto) names[speaker.id] = speaker.displayName
    names.unknown = 'Unknown'
    const transcript = this.transcript(id)
    const people = participants(this,id,transcript,names)
    resolveActionOwners(this,id,people,actions)
    for (const person of people) names[person.speakerId] = person.name
    {
      this.db.transaction(() => {
        this.db.prepare('DELETE FROM participant_fts WHERE meetingId=?').run(id)
        this.db.prepare('DELETE FROM workspace_transcript_fts WHERE meetingId=?').run(id)
        this.db.prepare('DELETE FROM workspace_action_fts WHERE meetingId=?').run(id)
        for(const action of actions)this.db.prepare('INSERT INTO workspace_action_fts VALUES (?,?,?)').run(actionSentence(action),id,action.id)
        const index = this.db.prepare('INSERT INTO participant_fts VALUES (?,?,?)')
        const activeIndex=this.db.prepare('INSERT INTO workspace_transcript_fts VALUES (?,?,?,?,?,?,?,?)')
        for (const segment of transcript) {
          const name=names[segment.speakerId ?? ''] ?? names[segment.source]
          index.run(name + ': ' + segment.text,id,segment.id)
          activeIndex.run(name+': '+segment.text,id,segment.id,segment.source,name,segment.startMs,segment.endMs,segment.text)
        }
      })()
    }
    const topics = topicNotes(this, id)
    const job = this.db.prepare('SELECT status,message,result FROM meeting_refinements WHERE meetingId=?').get(id) as
      {status:string;message:string;result:string|null} | undefined
    let candidate: z.infer<typeof refinementCandidateSchema> | undefined
    if (job?.status === 'failed' && job.result) {
      try { candidate = refinementCandidateSchema.parse(JSON.parse(job.result).sources) }
      catch { /* Invalid worker output is never offered for acceptance. */ }
    }
    const refinement = job ? { status: job.status, message: job.message, ...(candidate ? { candidate } : {}) } : undefined
    const progress = this.db.prepare('SELECT stage,completed,total,message FROM meeting_progress WHERE meetingId=?').get(id)
    return meetingDetailSchema.parse({ meeting, transcript, participants: people, enhancement:enhancementState(this,id),actions, speakers: names, diarization, bookmarks: bookmarks(this, id), intelligence: intelligenceMeta(this, id), refinement, progress,
      insights: notes ? { summary: notes.summary, ...(topics.length ? {notes: topics} : {}), decisions,
        actionItems: actions.map(row => { const { id: _id, ...action } = z.object({
          id: z.string(), task: z.string(), owner: z.string().nullable(), due: z.string().nullable(), status: z.enum(['pending', 'done'])
        }).parse(row); return action }) } : null })
  }
  saveFinal(input: TranscriptSegment): void {
    const value = transcriptSegmentSchema.parse(input)
    if (!value.isFinal || !value.text.trim()) return
    meetingIdSchema.parse(value.meetingId)
    const segment = { id: value.id, meetingId: value.meetingId, source: value.source,
      speakerId: value.source === 'mic' ? 'you' : 'remote', text: value.text, startMs: value.startMs, endMs: value.endMs, isFinal: 1 as const }
    this.db.transaction(() => {
      const previous = this.db.prepare('SELECT * FROM transcript_segments WHERE meetingId=? AND id=?').get(value.meetingId, value.id)
      if (previous) {
        const old = storedSegment.parse(previous)
        if (old.text !== value.text || old.source !== value.source || old.startMs !== value.startMs || old.endMs !== value.endMs) {
          throw new Error('Conflicting finalized transcript segment.')
        }
        return
      }
      const meeting = this.meeting(value.meetingId)
      if (!['recording', 'paused', 'stopping'].includes(meeting.recordingStatus)) throw new Error('The saved transcript is finalized.')
      this.db.prepare(`INSERT INTO transcript_segments(id,meetingId,source,speakerId,text,startMs,endMs,isFinal)
        VALUES (@id,@meetingId,@source,@speakerId,@text,@startMs,@endMs,@isFinal)`).run(segment)
      this.db.prepare('UPDATE meetings SET updatedAt=? WHERE id=?').run(Date.now(), value.meetingId)
    })()
  }
  renameParticipant(id:string, speakerId:string, name:string): void { renameParticipant(this,id,speakerId,name) }
  rename(id: string, title: string): void {
    const value = meetingCommandSchema.parse({ type: 'rename', id, title })
    if (value.type !== 'rename') return
    this.meeting(id)
    this.db.prepare("UPDATE meetings SET title=?,titleOrigin='edited',reviewedAt=NULL,updatedAt=? WHERE id=?").run(value.title, Date.now(), id)
  }
  recording(id: string, status: Meeting['recordingStatus'], endedAt?: number, error?: string): void {
    const meeting = this.meeting(id)
    meetingSchema.shape.recordingStatus.parse(status)
    if (endedAt !== undefined) z.number().int().min(meeting.startedAt).parse(endedAt)
    this.db.prepare(`UPDATE meetings SET recordingStatus=?,endedAt=?,duration=?,error=?,updatedAt=? WHERE id=?`)
      .run(status, endedAt ?? meeting.endedAt, endedAt === undefined ? meeting.duration : endedAt - meeting.startedAt,
        error ?? meeting.error, Date.now(), id)
  }
  audio(id: string, paths: { microphoneAudioPath: string | null; systemAudioPath: string | null }): void {
    this.meeting(id)
    this.db.prepare('UPDATE meetings SET microphoneAudioPath=?,systemAudioPath=?,updatedAt=? WHERE id=?')
      .run(paths.microphoneAudioPath, paths.systemAudioPath, Date.now(), id)
  }
  notesStatus(id: string, status: Meeting['notesStatus'], message?: string): void {
    this.meeting(id)
    meetingSchema.shape.notesStatus.parse(status)
    this.db.prepare('UPDATE meetings SET notesStatus=?,notesMessage=?,updatedAt=? WHERE id=?')
      .run(status, message ?? null, Date.now(), id)
  }
  replaceInsights(id: string, input: MeetingInsights, provider: string, model: string, sources?: NoteSources, options?: RegenerationOptions, language?: string): void {
    const insights = meetingInsightsSchema.parse(input)
    if (!['completed', 'processing'].includes(this.meeting(id).recordingStatus)) throw new Error('Finish recording before generating notes.')
    saveGenerated(this, id, insights, provider, model, sources, options, language)
  }
  renameSpeaker(id: string, source: 'mic' | 'system', name: string): void {
    const value = meetingCommandSchema.parse({ type: 'speaker', id, source, name })
    if (value.type !== 'speaker') return
    this.meeting(id)
    this.db.prepare('UPDATE speakers SET displayName=? WHERE meetingId=? AND source=?').run(value.name, id, source)
  }
  actionStatus(id: string, actionId: string, status: 'pending' | 'done'): void {
    meetingCommandSchema.parse({ type: 'action', id, actionId, status })
    if (!this.db.prepare('UPDATE action_items SET status=? WHERE id=? AND meetingId=?').run(status, actionId, id).changes) {
      throw new Error('Action item was not found.')
    }
    this.db.prepare("UPDATE crm_deliveries SET status='stale' WHERE meetingId=? AND status='sent'").run(id)
    this.db.prepare('UPDATE meetings SET reviewedAt=NULL,updatedAt=? WHERE id=?').run(Date.now(), id)
    this.db.prepare("INSERT INTO insight_meta VALUES (?,'actions','edited','en') ON CONFLICT(meetingId,section) DO UPDATE SET origin='edited'").run(id)
  }
  setting(key: string): string | undefined {
    return z.object({ value: z.string() }).optional().parse(this.db.prepare('SELECT value FROM settings WHERE key=?').get(key))?.value
  }
  setSetting(key: string, value: string): void {
    this.db.prepare('INSERT INTO settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, value)
  }
}
