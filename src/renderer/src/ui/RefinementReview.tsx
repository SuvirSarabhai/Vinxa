import { useEffect, useState } from 'react'
import type { MeetingCommand, MeetingDetail } from '../../../shared/meetings'
import { timestamp } from './session'

export function RefinementReview({ detail, busy, command }: { detail: MeetingDetail; busy: boolean;
  command(value: MeetingCommand): Promise<unknown> }) {
  const [reviewed, setReviewed] = useState(false)
  const candidate = detail.refinement?.candidate
  const signature = JSON.stringify(candidate)
  useEffect(() => setReviewed(false), [detail.meeting.id, signature])
  if (!candidate || detail.insights || detail.meeting.recordingStatus !== 'completed') return null
  return <section aria-label="Review refined transcript">
    <h3>Refinement result ready for review</h3>
    <p>Small produced text with warnings. Compare it with the saved transcript and audio before applying. Applying replaces the Library transcript and future exports; the original live text is retained locally. The old overlay does not change. Speaker labels may become Unknown where a refined line spans multiple voices.</p>
    <details><summary>Compare original and refined text</summary>
      {(['mic', 'system'] as const).map(source => candidate[source] && <section key={source}>
        <h4>{source === 'mic' ? 'Microphone' : 'System audio'}</h4>
        {candidate[source]!.warnings.map((warning, i) => <p className="notice" key={i}>{warning}</p>)}
        <h4>Saved transcript</h4>
        {detail.transcript.filter(segment => segment.source === source).map(segment => <p key={segment.id}><time>{timestamp(segment.startMs)}</time> {segment.text}</p>)}
        <h4>Refined candidate</h4>
        {candidate[source]!.segments.length ? candidate[source]!.segments.map((segment, i) => <p key={i}><time>{timestamp(segment.start_ms)}</time> {segment.text}</p>) : <p>No accepted words for this source. A source containing live speech cannot be replaced by empty output.</p>}
      </section>)}
    </details>
    <label className="check"><input type="checkbox" checked={reviewed} disabled={busy} onChange={event => setReviewed(event.target.checked)} />I reviewed the candidate and want to use this transcript.</label>
    <button disabled={busy || !reviewed} onClick={() => void command({ type: 'refinement', action: 'apply-reviewed', id: detail.meeting.id })}>Apply reviewed refinement</button>
  </section>
}
