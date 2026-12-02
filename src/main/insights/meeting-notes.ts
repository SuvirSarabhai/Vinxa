import type { MeetingStore } from '../db/repository'
import type { NotesSettingsStore } from './settings'
import type { NotesProvider } from '../../shared/meetings'
import { OllamaNotesProvider } from './ollama'
import { OpenAINotesProvider } from './openai'
import { generateNotes } from './service'

export class MeetingNotesService {
  private running = new Map<string, Promise<void>>()
  private controllers = new Map<string, AbortController>()
  private recordingReservations = 0
  private deferForRecording(id: string): void {
    this.store.notesStatus(id, 'pending', 'Notes paused for recording; generation will retry afterward. Saved notes and transcript are retained.')
    this.store.db.prepare('DELETE FROM notes_queue WHERE meetingId=?').run(id)
    this.changed()
  }
  constructor(private readonly store: MeetingStore, private readonly settings: NotesSettingsStore,
    private readonly changed: () => void,
    private readonly providerFactory?: () => NotesProvider) {}
  generate(id: string): Promise<void> {
    const current = this.running.get(id)
    if (current) return current
    if (this.recordingReservations) {
      this.deferForRecording(id)
      return Promise.resolve()
    }
    const controller = new AbortController()
    this.controllers.set(id, controller)
    const operation = this.run(id, controller.signal).finally(() => { this.running.delete(id); this.controllers.delete(id) })
    this.running.set(id, operation)
    return operation
  }
  async reserveRecording(): Promise<() => void> {
    this.recordingReservations++
    try {
      for (const controller of this.controllers.values()) controller.abort()
      await Promise.allSettled(this.running.values())
    } catch (error) { this.recordingReservations--; throw error }
    let released = false
    return () => { if (!released) { released = true; this.recordingReservations-- } }
  }
  async drain(): Promise<void> { await Promise.all(this.running.values()) }
  isRunning(id?: string): boolean { return id ? this.running.has(id) : this.running.size > 0 }
  private async run(id: string, signal: AbortSignal): Promise<void> {
    if (!['completed', 'processing'].includes(this.store.meeting(id).recordingStatus)) throw new Error('Finish saving the recording before generating notes.')
    if (this.store.db.prepare("SELECT 1 FROM meetings WHERE recordingStatus IN ('recording','paused','stopping')").get()) {
      throw new Error('Stop the active recording before generating notes. Local AI must not compete with live transcription.')
    }
    const hasSavedNotes = this.store.get(id).insights !== null
    const retainPrevious = (message: string): void => {
      this.store.notesStatus(id, hasSavedNotes ? 'completed' : 'failed',
        hasSavedNotes ? 'Previous notes retained. Regeneration failed: ' + message : message)
    }
    try {
      const settings = this.settings.get()
      const provider = this.providerFactory?.() ?? (settings.provider === 'openai'
        ? new OpenAINotesProvider(settings.openaiModel, () => this.settings.key(),
          () => { const latest = this.settings.get(); return latest.cloudEnabled && latest.provider === 'openai' },
          settings.timeoutSeconds * 1000)
        : new OllamaNotesProvider(settings.ollamaModel, settings.timeoutSeconds * 1000))
      this.store.notesStatus(id, 'processing', 'Generating meeting notes.')
      this.changed()
      const result = await generateNotes(provider, this.store.transcript(id), settings.chunkCharacters, signal)
      if (signal.aborted) {
        this.deferForRecording(id)
        return
      }
      if (result.status === 'completed' && result.insights) this.store.replaceInsights(id, result.insights, provider.name, provider.model, result.sources)
      else if (hasSavedNotes) retainPrevious(result.message)
      else this.store.notesStatus(id, result.status === 'completed' ? 'failed' : result.status, result.message)
    } catch {
      if (signal.aborted) this.deferForRecording(id)
      else retainPrevious('Notes could not be generated or saved. Check Settings and retry.')
    } finally { this.changed() }
  }
}
