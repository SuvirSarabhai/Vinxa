import type { MeetingDetail } from '../../../shared/meetings'
import { LoadingSpinner } from './Loading'

export function isMeetingProcessing(detail: MeetingDetail): boolean {
  return detail.meeting.notesStatus === 'processing' || detail.refinement?.status === 'running' ||
    !!detail.progress && !['queued','paused','failed','completed'].includes(detail.progress.stage)
}

export function ProcessingProgress({ detail }: { detail: MeetingDetail }) {
  const value = detail.progress
  const active = isMeetingProcessing(detail)
  if (!value && !active && detail.meeting.notesStatus !== 'pending') return null
  const label = value?.message ?? (active ? 'Preparing meeting notes…' : detail.meeting.notesMessage || 'Notes are queued.')
  const determinate = value?.total != null && !['failed','paused','queued'].includes(value.stage)
  const complete = value?.stage === 'completed' && detail.meeting.notesStatus === 'completed'
  return <section className="processing-progress" aria-label="Meeting processing progress" aria-busy={active}>
    <div className="processing-progress-label" role="status">{active && <LoadingSpinner />}<span>{label}</span>
      {determinate && <strong>{complete ? '100%' : `${value!.completed}/${value!.total}`}</strong>}</div>
    {determinate ? <progress max={value!.total!} value={value!.completed} aria-label={label} />
      : active ? <progress aria-label={label} /> : null}
    {active && <small>Progress counts completed work in the current stage. Model response time is not predictable.</small>}
  </section>
}
