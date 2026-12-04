import type { MeetingStore } from '../db/repository'
import type { NotesSettingsStore } from './settings'
import type { NotesProvider } from '../../shared/meetings'
import { AIProcessingOrchestrator } from './ai-orchestrator'
import { generateNotes } from './service'
import type { RegenerationOptions } from '../../shared/intelligence'
import { discussionNotes } from '../../shared/notes-format'
import { RefinementError } from '../refinement'
import type { ProcessingProgress } from '../../shared/processing-progress'
import { localResourceAdmission } from './resource-admission'

export class MeetingNotesService {
  private running = new Map<string, Promise<void>>()
  private controllers = new Map<string, AbortController>()
  private background = new Map<AbortController, Promise<unknown>>()
  private recordingReservations = 0
  private tail: Promise<void> = Promise.resolve()
  private closing = false
  private deferForRecording(id: string): void {
    this.progress(id, {stage:'paused',completed:0,total:null,message:'Processing paused for recording; queued to resume afterward.'})
    this.store.notesStatus(id, 'pending', 'Background processing paused; it will retry after recording or on the next launch. Saved notes and transcript are retained.')
    this.store.db.prepare('DELETE FROM notes_queue WHERE meetingId=?').run(id)
    this.changed()
  }
  constructor(private readonly store: MeetingStore, private readonly settings: NotesSettingsStore,
    private readonly changed: () => void,
    private readonly providerFactory?: () => NotesProvider,
    private readonly refinement?: { ensure(id: string, signal: AbortSignal): Promise<void> }) {}
  generate(id: string, options: RegenerationOptions = {}): Promise<void> {
    return this.schedule(id, options, false)
  }
  /** Automatic jobs save each section independently and resume only missing work. */
  generateAutomatic(id: string): Promise<void> {
    return this.schedule(id, {}, true)
  }
  private schedule(id: string, options: RegenerationOptions, automatic: boolean): Promise<void> {
    if (this.closing) return Promise.resolve()
    if(this.store.setting('notes-enabled')==='false'&&!this.store.db.prepare("SELECT 1 FROM meeting_refinements WHERE meetingId=? AND status IN ('pending','running') UNION ALL SELECT 1 FROM postprocess_stages WHERE meetingId=? AND status IN ('pending','running')").get(id,id)){
      if(!this.store.get(id).insights)this.store.notesStatus(id,'pending','Transcription-only mode. Configure and save AI Provider to enable notes.')
      this.changed();return Promise.resolve()
    }
    const current = this.running.get(id)
    if (current) return current
    if (this.recordingReservations) {
      this.deferForRecording(id)
      return Promise.resolve()
    }
    const controller = new AbortController()
    this.controllers.set(id, controller)
    const operation = this.tail.catch(() => undefined).then(async () => {
      if (controller.signal.aborted) { this.deferForRecording(id); return }
      if (automatic) await this.runAutomatic(id, controller.signal)
      else await this.run(id, controller.signal, options)
    }).finally(() => { this.running.delete(id); this.controllers.delete(id) })
    this.tail = operation
    this.running.set(id, operation)
    return operation
  }
  private async runAutomatic(id: string, signal: AbortSignal): Promise<void> {
    // Decisions/actions first let Notes exclude already extracted outcomes.
    // A completed empty section counts as processed; never invent an outcome.
    const sections = ['summary', 'decisions', 'actions', 'notes'] as const
    for (const section of sections) {
      signal.throwIfAborted()
      if (this.store.db.prepare('SELECT 1 FROM insight_meta WHERE meetingId=? AND section=?').get(id, section)) continue
      await this.run(id, signal, { section })
      if (signal.aborted) return
      if (!this.store.db.prepare('SELECT 1 FROM insight_meta WHERE meetingId=? AND section=?').get(id, section)) {
        const progress = this.store.db.prepare('SELECT stage FROM meeting_progress WHERE meetingId=?').get(id) as {stage:string}|undefined
        const meeting = this.store.meeting(id)
        this.store.notesStatus(id, progress?.stage === 'paused' ? 'pending' : 'failed',
          `Automatic ${section} generation has not finished. ${meeting.notesMessage ?? ''}`)
        this.changed()
        return
      }
    }
    this.store.notesStatus(id, 'completed', 'Summary, notes, decisions and actions processed automatically. Sections without supporting evidence remain empty.')
    this.progress(id, {stage:'completed',completed:4,total:4,message:'Summary, notes, decisions and actions are ready.'})
  }
  runBackground<T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (this.closing || this.recordingReservations) return Promise.reject(new Error('Stop recording before using Ask Vinxa.'))
    const controller = new AbortController()
    const work = this.tail.catch(() => undefined).then(async () => {
      controller.signal.throwIfAborted()
      if (this.store.db.prepare("SELECT 1 FROM meetings WHERE recordingStatus IN ('recording','paused','stopping')").get()) {
        throw new Error('Stop recording before using Ask Vinxa so it does not slow live transcription.')
      }
      return operation(controller.signal)
    }).finally(() => { this.background.delete(controller) })
    this.background.set(controller, work)
    this.tail = work.then(() => undefined, () => undefined)
    return work
  }
  async reserveRecording(): Promise<() => void> {
    this.recordingReservations++
    try {
      for (const controller of this.controllers.values()) controller.abort()
      for (const controller of this.background.keys()) controller.abort()
      await Promise.allSettled([...this.running.values(), ...this.background.values()])
    } catch (error) { this.recordingReservations--; throw error }
    let released = false
    return () => { if (!released) { released = true; this.recordingReservations-- } }
  }
  async drain(): Promise<void> { await Promise.all([...this.running.values(), ...this.background.values()]) }
  async cancel(id: string, byUser=false): Promise<void> {
    this.controllers.get(id)?.abort()
    await this.running.get(id)?.catch(() => undefined)
    if(byUser) {
      this.store.notesStatus(id,this.store.get(id).insights ? 'completed' : 'failed','Generation cancelled. Saved meeting content is retained; generate again to retry.')
      this.store.db.prepare('DELETE FROM notes_queue WHERE meetingId=?').run(id)
      this.changed()
    }
  }
  async cancelForUser(id:string):Promise<void> {
    await this.cancel(id)
    const saved=this.store.get(id).insights!==null
    this.store.notesStatus(id,saved?'completed':'failed','Processing cancelled by you. Saved transcript and existing notes were retained. Generate notes to retry.')
    this.store.db.prepare('DELETE FROM notes_queue WHERE meetingId=?').run(id)
    this.progress(id,{stage:'paused',completed:0,total:null,message:'Processing cancelled. Generate notes when you are ready to retry.'})
  }
  async cancelAllForUser():Promise<void>{await Promise.all([...this.controllers.keys()].map(id=>this.cancelForUser(id)))}
  async close(): Promise<void> {
    this.closing = true
    for (const controller of this.controllers.values()) controller.abort()
    for (const controller of this.background.keys()) controller.abort()
    await Promise.allSettled([...this.running.values(), ...this.background.values()])
  }
  isRunning(id?: string): boolean { return id ? this.running.has(id) : this.running.size > 0 || this.background.size > 0 }
  private progress(id: string, value: ProcessingProgress): void {
    this.store.processingProgress(id,value)
    this.changed()
  }
  private async run(id: string, signal: AbortSignal, options: RegenerationOptions): Promise<void> {
    if (!['completed', 'processing'].includes(this.store.meeting(id).recordingStatus)) throw new Error('Finish saving the recording before generating notes.')
    if (this.store.db.prepare("SELECT 1 FROM meetings WHERE recordingStatus IN ('recording','paused','stopping')").get()) {
      throw new Error('Stop the active recording before generating notes. Local AI must not compete with live transcription.')
    }
    const detail=this.store.get(id)
    const hasSavedNotes = detail.insights !== null
    const retainPrevious = (message: string): void => {
      this.store.notesStatus(id, hasSavedNotes ? 'completed' : 'failed',
        hasSavedNotes ? 'Previous notes retained. Regeneration failed: ' + message : message)
    }
    try {
      const requested=options.section && options.section!=='all' ? [options.section] : ['summary','notes','decisions','actions'] as const
      if(!options.replaceEdits && requested.every(section=>detail.intelligence?.origins[section]==='edited')) {
        this.store.notesStatus(id,'completed','Edited sections kept. Choose Replace edited text to regenerate them.')
        this.changed()
        return
      }
      this.progress(id,{stage:'refinement',completed:0,total:null,message:'Preparing the saved transcript and any queued refinement…'})
      await this.refinement?.ensure(id, signal)
      signal.throwIfAborted()
      const sourceDetail = this.store.get(id)
      if(this.store.setting('notes-enabled')==='false'){
        this.store.notesStatus(id,'pending','Transcript processing finished. Automatic notes are disabled; configure AI Provider to enable them.')
        this.progress(id,{stage:'paused',completed:0,total:null,message:'Transcript ready. Notes are disabled in transcription-only mode.'})
        return
      }
      const settings = this.settings.get()
      const provider = this.providerFactory?.() ?? new AIProcessingOrchestrator(this.settings.ai, settings.timeoutSeconds * 1000).resolve()
      if(provider.name==='ollama'){
        // The cheap model-catalog check must precede the CPU/RAM guard. Otherwise
        // a busy machine disguises an absent provider as resource pressure.
        const availability=await provider.available(signal)
        signal.throwIfAborted()
        if(!availability.available){
          const message=availability.message??'Ollama is unavailable. Start Ollama and select an installed local model in AI Provider.'
          this.store.notesStatus(id,hasSavedNotes?'completed':'pending',hasSavedNotes?'Previous notes retained. Regeneration failed: '+message:message)
          this.progress(id,{stage:'paused',completed:0,total:null,message})
          return
        }
        const waiting=await localResourceAdmission(signal)
        if(waiting){
          this.store.notesStatus(id,hasSavedNotes?'completed':'pending',waiting)
          this.progress(id,{stage:'paused',completed:0,total:null,message:waiting})
          return
        }
      }
      this.store.notesStatus(id, 'processing', 'Generating meeting notes.')
      this.changed()
      const section=options.section??'all'
      const result = await generateNotes(provider, sourceDetail.transcript, settings.chunkCharacters, signal, settings.notesLanguage, sourceDetail.speakers, section, {
        get: key => {
          const row = this.store.db.prepare("SELECT value FROM postprocess_chunks WHERE meetingId=? AND stage='notes' AND key=?").get(id, key) as { value: string } | undefined
          return row ? JSON.parse(row.value) : undefined
        },
        put: (key, value) => {
          signal.throwIfAborted()
          this.store.db.prepare("INSERT OR REPLACE INTO postprocess_chunks VALUES(?,'notes',?,?)").run(id, key, JSON.stringify(value))
        }
      }, value => { if(!signal.aborted)this.progress(id,value) })
      if (signal.aborted) {
        this.deferForRecording(id)
        return
      }
      if (result.status === 'completed' && result.insights) {
        this.progress(id,{stage:'saving',completed:0,total:null,message:'Saving summary, notes, decisions and actions…'})
        if(section==='notes') result.insights.notes=discussionNotes(result.insights.notes ?? [],detail.insights?.decisions.map(item=>item.text) ?? [],detail.actions)
        this.store.replaceInsights(id, result.insights, provider.name, provider.model, result.sources, options, 'en')
        this.store.db.prepare("DELETE FROM postprocess_chunks WHERE meetingId=? AND stage='notes'").run(id)
        this.progress(id,{stage:'completed',completed:1,total:1,message:'Requested meeting notes sections saved.'})
      }
      else {
        this.progress(id,{stage:result.status==='pending'?'paused':'failed',completed:0,total:null,message:result.message.slice(0,1000)})
        if (hasSavedNotes) retainPrevious(result.message)
        else this.store.notesStatus(id, result.status === 'completed' ? 'failed' : result.status, result.message)
      }
    } catch (error) {
      if (signal.aborted) this.deferForRecording(id)
      else {
        const message=error instanceof RefinementError ? error.message : 'Notes could not be generated or saved. Check AI Provider and retry.'
        this.progress(id,{stage:'failed',completed:0,total:null,message:message.slice(0,1000)})
        retainPrevious(message)
      }
    } finally { this.changed() }
  }
}
