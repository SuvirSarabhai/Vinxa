import type { MeetingStore } from '../db/repository'
import type { NotesSettingsStore } from './settings'
import type { NotesProvider } from '../../shared/meetings'
import { OllamaNotesProvider } from './ollama'
import { OpenAINotesProvider } from './openai'
import { generateNotes } from './service'
import type { RegenerationOptions } from '../../shared/intelligence'
import { discussionNotes } from '../../shared/notes-format'
import { RefinementError } from '../refinement'

export class MeetingNotesService {
  private running = new Map<string, Promise<void>>()
  private controllers = new Map<string, AbortController>()
  private background = new Map<AbortController, Promise<unknown>>()
  private recordingReservations = 0
  private tail: Promise<void> = Promise.resolve()
  private closing = false
  private deferForRecording(id: string): void {
    this.store.notesStatus(id, 'pending', 'Background processing paused; it will retry after recording or on the next launch. Saved notes and transcript are retained.')
    this.store.db.prepare('DELETE FROM notes_queue WHERE meetingId=?').run(id)
    this.changed()
  }
  constructor(private readonly store: MeetingStore, private readonly settings: NotesSettingsStore,
    private readonly changed: () => void,
    private readonly providerFactory?: () => NotesProvider,
    private readonly refinement?: { ensure(id: string, signal: AbortSignal): Promise<void> }) {}
  generate(id: string, options: RegenerationOptions = {}): Promise<void> {
    if (this.closing) return Promise.resolve()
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
      await this.run(id, controller.signal, options)
    }).finally(() => { this.running.delete(id); this.controllers.delete(id) })
    this.tail = operation
    this.running.set(id, operation)
    return operation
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
  async cancel(id: string): Promise<void> {
    this.controllers.get(id)?.abort()
    await this.running.get(id)?.catch(() => undefined)
  }
  async close(): Promise<void> {
    this.closing = true
    for (const controller of this.controllers.values()) controller.abort()
    for (const controller of this.background.keys()) controller.abort()
    await Promise.allSettled([...this.running.values(), ...this.background.values()])
  }
  isRunning(id?: string): boolean { return id ? this.running.has(id) : this.running.size > 0 || this.background.size > 0 }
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
      await this.refinement?.ensure(id, signal)
      signal.throwIfAborted()
      const sourceDetail = this.store.get(id)
      const settings = this.settings.get()
      const provider = this.providerFactory?.() ?? (settings.provider === 'openai'
        ? new OpenAINotesProvider(settings.openaiModel, () => this.settings.key(),
          () => { const latest = this.settings.get(); return latest.cloudEnabled && latest.provider === 'openai' },
          settings.timeoutSeconds * 1000)
        : new OllamaNotesProvider(settings.ollamaModel, settings.timeoutSeconds * 1000))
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
      })
      if (signal.aborted) {
        this.deferForRecording(id)
        return
      }
      if (result.status === 'completed' && result.insights) {
        if(section==='notes') result.insights.notes=discussionNotes(result.insights.notes ?? [],detail.insights?.decisions.map(item=>item.text) ?? [],detail.actions)
        this.store.replaceInsights(id, result.insights, provider.name, provider.model, result.sources, options, settings.notesLanguage)
        this.store.db.prepare("DELETE FROM postprocess_chunks WHERE meetingId=? AND stage='notes'").run(id)
      }
      else if (hasSavedNotes) retainPrevious(result.message)
      else this.store.notesStatus(id, result.status === 'completed' ? 'failed' : result.status, result.message)
    } catch (error) {
      if (signal.aborted) this.deferForRecording(id)
      else retainPrevious(error instanceof RefinementError ? error.message : 'Notes could not be generated or saved. Check Settings and retry.')
    } finally { this.changed() }
  }
}
