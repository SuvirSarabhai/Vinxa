import { z } from 'zod'
import type { MeetingStore } from './db/repository'
import type { TranscriptSegment } from '../shared/contracts'
import { managedFiles } from './managed-files'
import { DiarizationStore } from './diarization/store'

export const refinementConfigSchema = z.object({ language: z.enum(['en', 'hi', 'en-hi']).nullable(),
  hotwords: z.string().max(200).refine(v => !v.includes('\0')) })
export type RefinementConfig = z.infer<typeof refinementConfigSchema>
export interface RefinementRequest extends RefinementConfig { inputs: Partial<Record<'mic' | 'system', string>> }
const segment = z.object({ text: z.string().trim().min(1).max(10000), start_ms: z.number().int().nonnegative(),
  end_ms: z.number().int().positive() }).refine(v => v.end_ms > v.start_ms)
const source = z.object({ status: z.enum(['completed', 'needs_review', 'silent_or_empty']),
  sampleCount: z.number().int().min(0).max(16000 * 3600), segments: z.array(segment).max(50000),
  warnings: z.array(z.string().max(1000)).max(100) }).refine(v => v.segments.every(s => s.end_ms <= Math.floor(v.sampleCount / 16)))
export const refinementResultSchema = z.object({ version: z.literal(1), model: z.literal('small'),
  sources: z.object({ mic: source.optional(), system: source.optional() }),
  processingSeconds: z.number().nonnegative().finite() })
export type RefinementRunner = (request: RefinementRequest, signal: AbortSignal) => Promise<unknown>
type Job = { status: string; config: string; originalTranscript: string | null; message: string }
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
  useLive(id: string): void {
    const job = this.job(id)
    if (!job || ['completed', 'skipped'].includes(job.status)) throw new Error('Refinement has already finished.')
    this.state(id, 'skipped', 'Small refinement skipped by you. Notes use the saved live transcript.')
    this.store.db.prepare('DELETE FROM notes_queue WHERE meetingId=?').run(id)
    this.store.notesStatus(id, 'pending', 'Generating notes from the saved live transcript.')
  }
  async ensure(id: string, signal: AbortSignal): Promise<void> {
    const job = this.job(id)
    if (!job || ['completed', 'skipped'].includes(job.status)) return
    if (job.status === 'failed') throw new RefinementError(job.message)
    signal.throwIfAborted()
    const baseline = this.store.transcript(id)
    const fingerprint = JSON.stringify(baseline)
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
      const result = refinementResultSchema.parse(await this.runner({ ...refinementConfigSchema.parse(JSON.parse(job.config)), inputs }, signal))
      signal.throwIfAborted()
      this.store.db.prepare('UPDATE meeting_refinements SET result=? WHERE meetingId=?').run(JSON.stringify(result), id)
      const replacement: TranscriptSegment[] = []
      for (const name of ['mic', 'system'] as const) {
        if (!inputs[name] && baseline.some(s => s.source === name)) throw new Error('A live transcript source has no saved audio to refine.')
        const output = result.sources[name]
        if (Boolean(inputs[name]) !== Boolean(output)) throw new Error('Refinement returned different audio sources.')
        if (!output) continue
        if (output.status === 'needs_review' || output.warnings.length) {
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
      })()
    } catch (error) {
      if (signal.aborted) {
        this.state(id, 'pending', 'Refinement paused; it will restart after recording or on the next launch.')
        throw error
      }
      const message = 'Small refinement did not replace the live transcript. ' +
        (error instanceof Error && !(error instanceof z.ZodError) ? error.message : 'Invalid refinement output.') +
        ' Retry refinement, or choose Use live transcript to generate notes.'
      this.state(id, 'failed', message)
      throw new RefinementError(message)
    }
  }
}
