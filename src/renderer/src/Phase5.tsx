import { useCallback, useEffect, useRef, useState } from 'react'
import type { Phase2Snapshot } from '../../shared/phase2'
import type { Phase5Result } from '../../shared/phase5'
import { AudioToTranscript } from './ui/AudioToTranscript'
import { SalesforceSettings } from './ui/SalesforceSettings'
import { BookmarksTool } from './ui/BookmarksTool'
import { MeetingPicker } from './ui/ToolsShared'
import { Icon } from './ui/Icon'

const tabs = [
  { id: 'audio', label: 'Audio import', icon: 'upload' },
  { id: 'bookmarks', label: 'Bookmarks', icon: 'bookmark' },
  { id: 'integrations', label: 'Integrations', icon: 'layers' }
] as const
type ToolTab = typeof tabs[number]['id']

/** Inactive panels stay mounted after first use so drafts and ongoing imports survive tabs. */
export function Phase5Tools({ embedded = false, demo = false, snapshot }: {
  embedded?: boolean; demo?: boolean; snapshot?: Phase2Snapshot
}) {
  const [tab, setTab] = useState<ToolTab>('audio')
  const [visited, setVisited] = useState<Set<ToolTab>>(() => new Set(['audio']))
  const [meetings, setMeetings] = useState<NonNullable<Phase5Result['meetings']>>([])
  const [integrationId, setIntegrationId] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const request = useRef(0)
  const refresh = useCallback(async () => {
    const sequence = ++request.current
    setLoading(true)
    try {
      const value = await window.vinxaMeetings.list()
      if (sequence === request.current) { setMeetings(value.meetings); setError('') }
    } catch { if (sequence === request.current) setError('Saved meetings could not be loaded. Refresh to try again.') }
    finally { if (sequence === request.current) setLoading(false) }
  }, [])
  useEffect(() => {
    if (demo) return
    void refresh()
    const off = window.vinxaMeetings.onChange(() => void refresh())
    return () => { request.current++; off() }
  }, [demo, refresh])
  function selectTab(next: ToolTab) {
    setTab(next); setVisited(previous => new Set([...previous, next]))
  }
  if (demo) return <section className="panel empty-state"><h2>Tools need a local recording</h2>
    <p>Demo mode uses written sample text. Run Vinxa with the local backend to use saved bookmarks, Ask Vinxa and integrations.</p></section>
  return <section className={embedded ? 'tools-content' : 'workspace tools-content'} aria-label="Meeting tools">
    {!embedded && <div className="page-heading"><div><h1>Meeting tools</h1><p className="muted">Work with your meeting audio, bookmarks, and integrations.</p></div></div>}
    <div className="tools-tabs" role="tablist" aria-label="Meeting tools sections">
      {tabs.map((item, index) => <button key={item.id} id={'tool-tab-' + item.id} role="tab" aria-selected={tab === item.id}
        aria-controls={'tool-panel-' + item.id} tabIndex={tab === item.id ? 0 : -1} onClick={() => selectTab(item.id)}
        onKeyDown={event => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
          event.preventDefault()
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length
          selectTab(tabs[next].id)
          document.getElementById('tool-tab-' + tabs[next].id)?.focus()
        }}><Icon name={item.icon}/>{item.label}</button>)}
    </div>
    <div id="tool-panel-audio" role="tabpanel" aria-labelledby="tool-tab-audio" hidden={tab !== 'audio'}><AudioToTranscript/></div>
    <div id="tool-panel-bookmarks" role="tabpanel" aria-labelledby="tool-tab-bookmarks" hidden={tab !== 'bookmarks'}>
      {visited.has('bookmarks') && <BookmarksTool snapshot={snapshot} meetings={meetings} loading={loading} listError={error} refresh={refresh}/>}
    </div>
    <div id="tool-panel-integrations" role="tabpanel" aria-labelledby="tool-tab-integrations" hidden={tab !== 'integrations'}>
      {visited.has('integrations') && <SalesforceSettings meetingId={integrationId} meetingPicker={<MeetingPicker label="Meeting to send" value={integrationId} onChange={setIntegrationId} meetings={meetings} loading={loading} error={error} refresh={refresh}/>}/>}
    </div>
  </section>
}
