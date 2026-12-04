import type { MeetingStore } from './db/repository'
import { DiarizationStore } from './diarization/store'
import { refineSpeakers } from './diarization/refine'
import { alignRefinedTranscript } from './diarization/aligned-transcript'

/** Called inside the notes service's recording-priority reservation. */
export async function finishSpeakers(store: MeetingStore, id: string, root: string, signal: AbortSignal,
  changed: () => void): Promise<void> {
  const row = store.db.prepare("SELECT status FROM postprocess_stages WHERE meetingId=? AND stage='speakers'").get(id) as { status: string } | undefined
  if (!row || ['completed', 'skipped'].includes(row.status)) return
  signal.throwIfAborted()
  const meeting = store.meeting(id)
  const data = new DiarizationStore(store, id)
  if (!meeting.systemAudioPath && data.view().microphoneMode !== 'shared') {
    store.db.prepare("UPDATE postprocess_stages SET status='skipped',message='Personal microphone is You.' WHERE meetingId=? AND stage='speakers'").run(id)
    return
  }
  store.db.prepare("UPDATE postprocess_stages SET status='running',message='Refining speakers before notes.' WHERE meetingId=? AND stage='speakers'").run(id)
  store.notesStatus(id, 'processing', 'Small completed. Refining speaker labels before notes.')
  store.processingProgress(id,{stage:'speakers',completed:0,total:null,message:'Checking saved speaker labels before notes…'})
  changed()
  try {
    await refineSpeakers(store, id, root, signal, true)
    alignRefinedTranscript(store, id)
  } catch (error) {
    const message = signal.aborted ? 'Speaker refinement paused; completed windows are retained.' :
      'Speaker refinement unavailable or failed. Notes can use source labels. Use Refine speakers to retry after checking the local runtime.'
    store.db.prepare("UPDATE postprocess_stages SET status=?,message=? WHERE meetingId=? AND stage='speakers'")
      .run(signal.aborted ? 'pending' : 'failed', message, id)
    data.message(message)
    if (signal.aborted) throw error
  } finally { changed() }
}
