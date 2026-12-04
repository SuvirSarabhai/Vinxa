import { z } from 'zod'
import type { MeetingStore } from './db/repository'
import type { TranscriptSegment } from '../shared/contracts'
import { managedFiles } from './managed-files'
import { DiarizationStore } from './diarization/store'

export const refinementConfigSchema = z.object({ language: z.enum(['en', 'hi', 'en-hi']).nullable(),
  hotwords: z.string().max(200).refine(v => !v.includes('\0')) })
export type RefinementConfig = z.infer<typeof refinementConfigSchema>
export const refinementCheckpointSchema = z.object({ source: z.enum(['mic', 'system']), key: z.string().regex(/^[a-f0-9]{64}$/),
  value: z.object({ words: z.array(z.object({ text: z.string().max(1000), start: z.number().int().nonnegative(),
    end: z.number().int().positive().max(16000 * 3600) }).refine(v => v.end > v.start)).max(2000),
    inference_seconds: z.number().finite().nonnegative(), segments_filtered: z.number().int().nonnegative(),
    words_outside_window: z.number().int().nonnegative() }) })
export type RefinementCheckpoint = z.infer<typeof refinementCheckpointSchema>
export interface RefinementRequest extends RefinementConfig { inputs: Partial<Record<'mic' | 'system', string>>; checkpoints?: RefinementCheckpoint[] }
const timedWord = z.object({text:z.string().trim().min(1).max(1000),start_ms:z.number().int().nonnegative(),end_ms:z.number().int().positive()}).refine(w=>w.end_ms>w.start_ms)
const segment = z.object({ text: z.string().trim().min(1).max(10000), start_ms: z.number().int().nonnegative(),
  end_ms: z.number().int().positive(), words:z.array(timedWord).max(2000).optional() }).refine(v => v.end_ms > v.start_ms)
const source = z.object({ status: z.enum(['completed', 'needs_review', 'silent_or_empty']),
  sampleCount: z.number().int().min(0).max(16000 * 3600), segments: z.array(segment).max(50000),
  warnings: z.array(z.string().max(1000)).max(100) }).refine(v => v.segments.every(s => s.end_ms <= Math.floor(v.sampleCount / 16)))
export const refinementResultSchema = z.object({ version: z.literal(1), model: z.literal('small'),
  sources: z.object({ mic: source.optional(), system: source.optional() }),
  processingSeconds: z.number().nonnegative().finite() })
export interface RefinementProgress { source: 'mic' | 'system'; phase: 'preparing' | 'transcribing'; completed: number; total: number }
export type RefinementRunner = (request: RefinementRequest, signal: AbortSignal, progress?: (value: RefinementProgress) => void,
  checkpoint?: (value: RefinementCheckpoint) => void) => Promise<unknown>
type Job = { status: string; config: string; originalTranscript: string | null; message: string; result: string | null }
export class RefinementError extends Error {}

/** Runs within the notes service's serialized, abortable recording-priority queue. */
export class MeetingRefinement {
  constructor(private readonly store: MeetingStore, private readonly runner: RefinementRunner,
    private readonly changed: () => void) {}
  register(id: string, config: RefinementConfig): void {
    this.store.db.prepare(`INSERT INTO meeting_refinements(meetingId,status,config,message)
      VALUES (?,'pending',?,'Base captures the live transcript; small refinement will run after Stop.')`)
      .run(id, JSON.stringify(refinementConfigSchema.parse(config)))
  }
  recover(): void {
    this.store.db.prepare("UPDATE meeting_refinements SET status='pending',message='Refinement interrupted; queued for retry.' WHERE status='running'").run()
  }
  private job(id: string): Job | undefined {
    return this.store.db.prepare('SELECT * FROM meeting_refinements WHERE meetingId=?').get(id) as Job | undefined
  }
  private state(id: string, status: string, message: string): void {
    this.store.db.prepare('UPDATE meeting_refinements SET status=?,message=? WHERE meetingId=?').run(status, message, id)
    this.changed()
  }
  retry(id: string): void {
    const job = this.job(id)
    if (!job || job.status !== 'failed') throw new Error('Only failed refinement can be retried.')
    if (this.store.get(id).insights) throw new Error('Existing notes are retained. Refinement cannot replace their transcript.')
    this.state(id, 'pending', 'Small refinement queued for retry.')
    this.store.db.prepare('DELETE FROM notes_queue WHERE meetingId=?').run(id)
    this.store.notesStatus(id, 'pending', 'Waiting for small refinement before notes.')
  }
  request(id: string, config: RefinementConfig): void {
    if (this.store.meeting(id).recordingStatus !== 'completed') throw new Error('Finish saving or recover the recording first.')
    if (this.store.get(id).insights) throw new Error('Existing notes reference this transcript and are retained. Refinement cannot replace their source text.')
    const job = this.job(id)
    if (job && ['running', 'completed'].includes(job.status)) throw new Error('Refinement is already running or completed.')
    if (!job) this.register(id, config)
    this.state(id, 'pending', 'Small refinement queued for the saved audio. Progress will appear here; Ollama is not required for transcription.')
    this.store.processingProgress(id,{stage:'queued',completed:0,total:null,message:'Small refinement queued before notes.'})
    this.store.db.prepare('DELETE FROM notes_queue WHERE meetingId=?').run(id)
    this.store.notesStatus(id, 'pending', 'Waiting for small refinement before notes.')
  }
  useLive(id: string): void {
    const job = this.job(id)
    if (!job || ['completed', 'skipped'].includes(job.status)) throw new Error('Refinement has already finished.')
    this.state(id, 'skipped', 'Small refinement skipped by you. Notes use the saved live transcript.')
    this.store.db.prepare('DELETE FROM notes_queue WHERE meetingId=?').run(id)
    this.store.notesStatus(id, 'pending', 'Generating notes from the saved live transcript.')
  }
  async applyReviewed(id: string): Promise<void> {
    await this.ensure(id, new AbortController().signal, true)
    this.store.db.prepare('DELETE FROM notes_queue WHERE meetingId=?').run(id)
    this.store.notesStatus(id, 'pending', this.store.setting('notes-enabled')==='false'?'Reviewed refinement saved. Automatic notes are disabled.':'Reviewed refinement saved. Notes are queued.')
    this.store.processingProgress(id,{stage:'queued',completed:0,total:null,message:'Reviewed transcript saved. Notes are queued.'})
    this.changed()
  }
  async ensure(id: string, signal: AbortSignal, reviewed = false): Promise<void> {
    const job = this.job(id)
    if (reviewed && (!job || job.status !== 'failed' || !job.result)) throw new RefinementError('No completed refinement candidate is available to review.')
    if (!job || ['completed', 'skipped'].includes(job.status)) return
    if (job.status === 'failed' && !reviewed) throw new RefinementError(job.message)
    signal.throwIfAborted()
    const baseline = this.store.transcript(id)
    const fingerprint = JSON.stringify(baseline)
    if (reviewed && (JSON.parse(job.result!).baselineFingerprint ?? job.originalTranscript) !== fingerprint) throw new RefinementError('The transcript or speaker labels changed. Run refinement again before applying its candidate.')
    this.store.db.prepare('UPDATE meeting_refinements SET originalTranscript=COALESCE(originalTranscript,?) WHERE meetingId=?')
      .run(fingerprint, id)
    this.state(id, 'running', 'Small is refining the saved audio. Live transcript export remains available.')
    this.store.notesStatus(id, 'processing', 'Refining with small before generating notes. The saved live transcript is available.')
    try {
      const meeting = this.store.meeting(id)
      if (meeting.recordingStatus !== 'completed') throw new Error('Finish saving the recording first.')
      if (this.store.get(id).insights) throw new Error('Existing notes are retained; their source transcript cannot be replaced.')
      const paths = { mic: meeting.microphoneAudioPath, system: meeting.systemAudioPath }
      const files = await managedFiles(this.store.userData, id, Object.values(paths))
      const inputs: RefinementRequest['inputs'] = {}
      for (const name of ['mic', 'system'] as const) {
        const path = paths[name]
        if (path) {
          if (!files.files.includes(path)) throw new Error('Saved audio is missing.')
          inputs[name] = path
        }
      }
      if (!Object.keys(inputs).length) throw new Error('No saved audio is available.')
      signal.throwIfAborted()
      const checkpoints = (this.store.db.prepare('SELECT source,key,value FROM refinement_chunks WHERE meetingId=?').all(id) as
        { source: string; key: string; value: string }[]).map(row => refinementCheckpointSchema.parse({ ...row, value: JSON.parse(row.value) }))
      const result = refinementResultSchema.parse(reviewed ? JSON.parse(job.result!) : await this.runner({ ...refinementConfigSchema.parse(JSON.parse(job.config)), inputs, checkpoints }, signal, progress => {
        if (signal.aborted) return
        const source = progress.source === 'mic' ? 'microphone' : 'system audio'
        const message = progress.phase === 'preparing' ? `Preparing saved ${source} for small refinement.` :
          progress.total === 0 ? `No speech windows detected in ${source}; checking the remaining sources.` :
          progress.completed === 0 ? `Starting small on ${source}: 0/${progress.total} windows. Notes will follow.` :
            `Small refinement: ${source}, ${progress.completed}/${progress.total} windows. Notes will follow.`
        this.state(id, 'running', message)
        this.store.processingProgress(id, { stage: 'refinement', completed: progress.completed, total: progress.total || null, message })
        this.store.notesStatus(id, 'processing', message)
      }, value => {
        signal.throwIfAborted()
        const saved = refinementCheckpointSchema.parse(value)
        if (!inputs[saved.source]) throw new Error('Unexpected checkpoint source.')
        this.store.db.prepare('INSERT OR REPLACE INTO refinement_chunks(meetingId,source,key,value) VALUES(?,?,?,?)')
          .run(id, saved.source, saved.key, JSON.stringify(saved.value))
      }))
      signal.throwIfAborted()
      this.store.db.prepare('UPDATE meeting_refinements SET result=? WHERE meetingId=?').run(JSON.stringify({ ...result, baselineFingerprint: fingerprint }), id)
      const replacement: TranscriptSegment[] = []
      for (const name of ['mic', 'system'] as const) {
        if (!inputs[name] && baseline.some(s => s.source === name)) throw new Error('A live transcript source has no saved audio to refine.')
        const output = result.sources[name]
        if (Boolean(inputs[name]) !== Boolean(output)) throw new Error('Refinement returned different audio sources.')
        if (!output) continue
        if (!reviewed && (output.status === 'needs_review' || output.warnings.length)) {
          throw new Error(`${name === 'mic' ? 'Microphone' : 'System audio'} refinement needs review. ${output.warnings.join(' ')}`)
        }
        const previous = baseline.filter(s => s.source === name)
        if (previous.length && !output.segments.length) throw new Error('Refinement omitted a source with saved speech.')
        // A conservative omission check, not an accuracy score or a substitute for listening.
        if (previous.map(s => s.text).join(' ').length > 100 &&
            output.segments.map(s => s.text).join(' ').length < previous.map(s => s.text).join(' ').length / 2) {
          throw new Error('Refinement omitted too much of the saved transcript; review the original audio.')
        }
        output.segments.forEach((s, index) => replacement.push({ id: `refined-${name}-${index}`, meetingId: id,
          source: name, speakerId: name === 'mic' ? 'you' : 'remote', text: s.text,
          startMs: s.start_ms, endMs: s.end_ms, isFinal: true }))
      }
      this.store.db.transaction(() => {
        signal.throwIfAborted()
        if (JSON.stringify(this.store.transcript(id)) !== fingerprint || this.store.get(id).insights) {
          throw new Error('The saved meeting changed during refinement. Its current transcript was retained.')
        }
        // Preserve reviewed voice evidence by time before old segment IDs are replaced.
        const manual=this.store.db.prepare("SELECT t.source,t.startMs,t.endMs,a.speakerId FROM transcript_segments t JOIN speaker_assignments a ON a.meetingId=t.meetingId AND a.segmentId=t.id WHERE t.meetingId=? AND a.status='manual'").all(id) as {source:string;startMs:number;endMs:number;speakerId:string}[]
        for(const turn of manual){
          if(!this.store.db.prepare("SELECT 1 FROM speaker_turns WHERE meetingId=? AND source=? AND startMs=? AND endMs=? AND speakerId=? AND status='manual'").get(id,turn.source,turn.startMs,turn.endMs,turn.speakerId))
            this.store.db.prepare("INSERT INTO speaker_turns(meetingId,source,startMs,endMs,speakerId,confidence,status) VALUES (?,?,?,?,?,1,'manual')").run(id,turn.source,turn.startMs,turn.endMs,turn.speakerId)
        }
        this.store.db.prepare('DELETE FROM transcript_segments WHERE meetingId=?').run(id)
        const insert = this.store.db.prepare(`INSERT INTO transcript_segments
          (id,meetingId,source,speakerId,text,startMs,endMs,isFinal) VALUES (@id,@meetingId,@source,@speakerId,@text,@startMs,@endMs,1)`)
        const diarization = new DiarizationStore(this.store, id)
        this.store.db.prepare('DELETE FROM speaker_edits WHERE meetingId=?').run(id)
        for (const row of replacement) {
          insert.run({ ...row, isFinal: 1 })
          diarization.assign(row)
        }
        this.store.db.prepare('UPDATE meetings SET updatedAt=? WHERE id=?').run(Date.now(), id)
        this.state(id, 'completed', 'Small refinement saved. Notes and exports use the refined transcript; the original live transcript is retained locally.')
        this.store.db.prepare('DELETE FROM refinement_chunks WHERE meetingId=?').run(id)
      })()
    } catch (error) {
      if (signal.aborted) {
        this.store.processingProgress(id,{stage:'paused',completed:0,total:null,message:'Refinement paused for recording; queued to resume afterward.'})
        this.state(id, 'pending', 'Refinement paused; it will restart after recording or on the next launch.')
        throw error
      }
      const message = 'Small refinement did not replace the live transcript. ' +
        (error instanceof Error && !(error instanceof z.ZodError) ? error.message : 'Invalid refinement output.') +
        ' Review the candidate if available, retry refinement, or choose Use live transcript to generate notes.'
      this.store.processingProgress(id,{stage:'failed',completed:0,total:null,message:message.slice(0,1000)})
      this.state(id, 'failed', message)
      throw new RefinementError(message)
    }
  }
}
