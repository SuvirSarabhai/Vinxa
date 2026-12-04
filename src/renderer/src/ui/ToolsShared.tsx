import { useCallback, useEffect, useRef, useState } from 'react'
import type { Phase5Result } from '../../../shared/phase5'
import type { Phase2Snapshot } from '../../../shared/phase2'
import { Icon, type IconName } from './Icon'
import { LoadingSpinner } from './Loading'

export function ToolHeading({ icon, title, description }: { icon: IconName; title: string; description: string }) {
  return <header className="tool-card-heading"><span className="tool-icon"><Icon name={icon}/></span><div><h2>{title}</h2><p>{description}</p></div></header>
}

export function MeetingPicker({ label, value, onChange, meetings, loading, error, refresh }: {
  label: string; value: string; onChange: (id: string) => void; meetings: NonNullable<Phase5Result['meetings']>
  loading: boolean; error: string; refresh: () => Promise<void>
}) {
  return <div className="tool-meeting-picker"><label>{label}<select value={value} onChange={event => onChange(event.target.value)}>
    <option value="">Choose a meeting</option>{meetings.map(meeting => <option key={meeting.id} value={meeting.id}>{meeting.title}</option>)}
    {value && !meetings.some(meeting => meeting.id === value) && <option value={value}>Meeting unavailable — refresh or choose another</option>}
  </select></label><button disabled={loading} onClick={() => void refresh()}>{loading ? <LoadingSpinner/> : <Icon name="refresh"/>}Refresh meetings</button>
    {error && <p role="alert" className="error">{error}</p>}</div>
}

export function useToolMeeting(id: string) {
  const selected = useRef(id)
  selected.current = id
  const [detail, setDetail] = useState<Phase5Result|null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const request = useRef(0)
  const refresh = useCallback(async () => {
    if (selected.current !== id) return
    const sequence = ++request.current
    if (!id) { setDetail(null); setError(''); setLoading(false); return }
    setLoading(true)
    try {
      const result = await window.vinxaPhase5.request({ type: 'detail', id })
      if (request.current === sequence) { setDetail(result); setError('') }
    } catch { if (request.current === sequence) { setDetail(null); setError('Meeting details could not be loaded. Refresh or choose another meeting.') } }
    finally { if (request.current === sequence) setLoading(false) }
  }, [id])
  useEffect(() => {
    setDetail(null); void refresh()
    const off = window.vinxaMeetings.onChange(() => void refresh())
    return () => { request.current++; off() }
  }, [refresh])
  return { detail, loading, error, refresh }
}

export function canBookmark(snapshot?: Pick<Phase2Snapshot, 'state'|'sessionId'|'busy'>): boolean {
  return snapshot?.state === 'recording' && !!snapshot.sessionId && !snapshot.busy
}
