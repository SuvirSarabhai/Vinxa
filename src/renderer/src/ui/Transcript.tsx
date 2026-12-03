import { memo, useEffect, useRef } from 'react'
import type { Phase2Snapshot } from '../../../shared/phase2'
import { Icon } from './Icon'
import { timestamp } from './session'
import { transcriptSpeaker } from '../../../shared/speaker-label'

function TranscriptView({ snapshot }: { snapshot: Phase2Snapshot }) {
  const container = useRef<HTMLDivElement>(null)
  const end = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  const names={mic:'You',system:'Remote',...Object.fromEntries((snapshot.voiceSpeakers??[]).map(s=>[s.id,s.displayName]))}
  const partialText = snapshot.segments
    .filter((segment) => !segment.isFinal)
    .map((segment) => segment.text)
    .join('\n')
  useEffect(() => {
    if (following.current && (snapshot.segments.length || snapshot.pauses.length)) end.current?.scrollIntoView({ block: 'nearest' })
  }, [
    snapshot.segments.length,
    snapshot.segments.at(-1)?.text,
    partialText,
    snapshot.pauses.length,
    snapshot.pauses.at(-1)?.endMs
  ])

  const entries = [
    ...snapshot.segments.map((segment) => ({
      at: segment.startMs,
      key: `text-${segment.id}`,
      element: (
        <article className={segment.isFinal ? 'segment' : 'segment partial'}>
          <time>{timestamp(segment.startMs)}</time>
          <div>
            <div className="segment-meta">
              <span className={`speaker ${segment.source}`}>
                {transcriptSpeaker({...segment,speakerId:snapshot.speakerAssignments?.[segment.id]?.speakerId ?? (snapshot.mode === 'online' ? segment.speakerId : (segment.source==='mic' && snapshot.config.microphoneMode!=='shared'?'you':'unknown'))},names)}
              </span>
              {snapshot.speakerAssignments?.[segment.id]?.status==='tentative' && <span className="partial-label">Tentative speaker</span>}
              {!segment.isFinal && <span className="partial-label">Partial</span>}
            </div>
            <p>{segment.text}</p>
          </div>
        </article>
      )
    })),
    ...snapshot.pauses.map((gap, index) => ({
      at: gap.startMs,
      key: `pause-${index}`,
      element: (
        <div className="pause-gap">
          <span>
            Paused · {timestamp(gap.startMs)} – {gap.endMs === null ? 'in progress' : timestamp(gap.endMs)}
          </span>
        </div>
      )
    }))
  ].sort((left, right) => left.at - right.at)

  return (
    <div
      className="transcript"
      aria-label="Transcript"
      ref={container}
      onScroll={() => {
        const element = container.current
        if (element) following.current = element.scrollHeight - element.scrollTop - element.clientHeight < 60
      }}
    >
      {entries.length === 0 && (
        <div className="empty-state transcript-empty">
          <span className="empty-icon">
            <Icon name="transcript" />
          </span>
          <h3>
            {snapshot.state === 'recording'
              ? 'Listening for your first words'
              : snapshot.mode === 'online' && snapshot.engine.provider !== 'local' ? 'Ready for online transcription' : 'Ready to transcribe locally'}
          </h3>
          <p>
            {snapshot.state === 'recording'
              ? 'Speech will appear here as provisional text, then settle into finalized lines.'
              : 'Start a session, review your audio sources, and confirm participant consent.'}
          </p>
          <small>
            {snapshot.mode === 'demo'
              ? 'Written sample transcript. No audio is captured.'
              : snapshot.mode === 'online' && snapshot.engine.provider !== 'local' ? 'Selected audio is processed by Deepgram in the cloud.' : 'Your live transcript is processed on this laptop.'}
          </small>
        </div>
      )}
      {entries.map((entry) => (
        <div key={entry.key}>{entry.element}</div>
      ))}
      <div ref={end} />
    </div>
  )
}

// Audio meters/status publish frequently; unchanged transcript rows should not
// be rebuilt and reconciled on every level update in long recordings.
export const Transcript = memo(TranscriptView, ({ snapshot: previous }, { snapshot: next }) =>
  JSON.stringify(previous.speakerAssignments) === JSON.stringify(next.speakerAssignments) &&
  JSON.stringify(previous.voiceSpeakers) === JSON.stringify(next.voiceSpeakers) &&
  previous.state === next.state && previous.mode === next.mode &&
  previous.segments.length === next.segments.length && previous.pauses.length === next.pauses.length &&
  previous.segments.every((segment, index) => {
    const other = next.segments[index]
    return segment.id === other.id && segment.text === other.text && segment.isFinal === other.isFinal &&
      segment.source === other.source && segment.startMs === other.startMs && segment.endMs === other.endMs
  }) && previous.pauses.every((pause, index) => pause.startMs === next.pauses[index].startMs && pause.endMs === next.pauses[index].endMs)
)
