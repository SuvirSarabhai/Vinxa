import type { RecordingBackend } from '../../shared/phase2'
import type { MeetingNotesService } from './meeting-notes'

/** Reserve CPU priority before creating/opening a new recording. */
export function withRecordingPriority(backend: RecordingBackend, notes: Pick<MeetingNotesService, 'reserveRecording'>,
  operationBusy: () => boolean, retryNotes: () => void) {
  let starting = false
  let release: (() => void) | undefined
  function finishReservation(): void {
    release?.()
    release = undefined
    retryNotes()
  }
  return {
    get reserved(): boolean { return starting || release !== undefined },
    backend: {
      ...backend,
      get mode() { return backend.mode },
      async start(...args: Parameters<RecordingBackend['start']>) {
        if (starting || release) throw new Error('A recording is already starting or active.')
        if (operationBusy()) throw new Error('Finish the current export, deletion, recovery or speaker operation before recording.')
        starting = true
        try {
          release = await notes.reserveRecording()
          await backend.start(...args)
        } catch (error) {
          finishReservation()
          throw error
        } finally { starting = false }
      },
      async stop() {
        try { await backend.stop() }
        finally { finishReservation() }
      }
    } satisfies RecordingBackend
  }
}
