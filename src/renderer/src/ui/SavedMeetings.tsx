import { useCallback, useEffect, useRef, useState } from 'react'
import type { LibraryData, MeetingDetail, MeetingCommand } from '../../../shared/meetings'
import { timestamp } from './session'
import { Icon } from './Icon'
import type { SearchResult } from '../../../shared/phase4'
import { MeetingSearch } from './MeetingSearch'
import { MeetingDetailView } from './MeetingIntelligence'
export { MeetingDetailView } from './MeetingIntelligence'

function date(value: number): string { return new Date(value).toLocaleString() }
function message(error: unknown): string { return error instanceof Error ? error.message : 'Meeting data could not be loaded.' }


export function SavedMeetings({ openTarget }: { openTarget?: SearchResult | null }) {
  const [target,setTarget]=useState<SearchResult|null>(null)
  const [library, setLibrary] = useState<LibraryData | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const selection = useRef(selected)
  selection.current = selected
  useEffect(() => {
    if (!openTarget) return
    selection.current = openTarget.meetingId
    setTarget(openTarget); setSelected(openTarget.meetingId)
  }, [openTarget])
  const [detail, setDetail] = useState<MeetingDetail | null>(null)
  const [error, setError] = useState('')
  const [notice,setNotice]=useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [reviewFilter, setReviewFilter] = useState('all')
  const visibleMeetings = library?.meetings.filter(meeting => reviewFilter==='all' || (reviewFilter==='reviewed')===Boolean(meeting.reviewedAt)) ?? []
  const request = useRef(0)
  const refresh = useCallback(async () => {
    const selectedId = selection.current
    const sequence = ++request.current
    setLoading(true)
    try {
      const [data, saved] = await Promise.all([window.vinxaMeetings.list(), selectedId ? window.vinxaMeetings.get(selectedId) : Promise.resolve(null)])
      if (sequence !== request.current) return
      setLibrary(data); setDetail(saved); setError('')
    } catch (error) { if (sequence === request.current) setError(message(error)) }
    finally { if (sequence === request.current) setLoading(false) }
  }, [])
  useEffect(() => {
    void refresh()
    const off = window.vinxaMeetings.onChange(() => void refresh())
    return () => { request.current++; off() }
  }, [refresh, selected])
  async function command(value: MeetingCommand): Promise<boolean> {
    if (busy) return false
    setBusy(true); setError('')
    try { await window.vinxaMeetings.command(value); await refresh(); return true }
    catch (error) { setError(message(error)); return false }
    finally { setBusy(false) }
  }
  async function manage(kind:'markdown'|'pdf'|'delete'|'recover'):Promise<void>{
    if(!selected||busy)return
    setBusy(true);setError('');setNotice('')
    try{
      if(kind==='delete'){
        const result=await window.vinxaMeetings.deleteMeeting(selected)
        if(!result.cancelled){selection.current=null;setSelected(null);setDetail(null);setTarget(null);setNotice('Meeting permanently deleted.');await refresh()}
      }else if(kind==='recover'){await window.vinxaMeetings.recoverMeeting(selected);await refresh();setNotice('Committed meeting data recovered. Review any missing-data warnings.')}
      else{const result=await window.vinxaMeetings.exportMeeting({id:selected,format:kind});if(!result.cancelled)setNotice('Export saved: '+result.path)}
    }catch(error){await refresh();setError(message(error))}
    finally{setBusy(false)}
  }
  return <div className={selected ? "library-layout meeting-library-open" : "library-layout"}>
    {!selected&&<MeetingSearch open={result=>{setTarget(result);setSelected(result.meetingId);setDetail(null)}}/>}
    <div className="library-toolbar">
      {selected && <button onClick={() => { setSelected(null); setDetail(null) }}>Back to library</button>}
      <button onClick={() => void refresh()} disabled={loading || busy}>Refresh</button>
      {!selected && <label>Review status <select aria-label="Review status" value={reviewFilter} onChange={e => setReviewFilter(e.target.value)}>
        <option value="all">All meetings</option><option value="reviewed">Reviewed</option><option value="unreviewed">Not reviewed</option>
      </select></label>}
      {selected&&<>
        <button disabled={busy||loading} onClick={()=>void manage('markdown')}>Export Markdown</button>
        <button disabled={busy||loading} onClick={()=>void manage('pdf')}>Export PDF</button>
        <button disabled={busy||loading} onClick={()=>void manage('delete')}>Delete meeting</button>
        {detail&&['interrupted','error'].includes(detail.meeting.recordingStatus)&&<button disabled={busy} onClick={()=>void manage('recover')}>Recover meeting</button>}
      </>}
      {library && <p>{library.stats.totalMeetings} meetings · {library.stats.pendingActions} pending actions</p>}
    </div>
    {error && <p className="error message" role="alert">{error}</p>}
    {notice&&<p className="notice" role="status">{notice}</p>}
    {loading && <p role="status">Loading saved meetings…</p>}
    {selected ? detail && <MeetingDetailView key={detail.meeting.id} detail={detail} command={command} busy={busy} target={target} /> :
      library && (!library.meetings.length ? <section className="panel empty-state"><Icon name="library" />
        <h2>No saved meetings yet</h2><p>Start a local session to save its transcript and audio here.</p></section> :
        <div className="saved-meeting-list">{!visibleMeetings.length && <p>No meetings match this review status.</p>}{visibleMeetings.map(meeting => <article className="panel current-meeting" key={meeting.id}>
          <span className="icon-tile"><Icon name="transcript" /></span>
          <div><h2>{meeting.title}</h2><p>{date(meeting.startedAt)} · {timestamp(meeting.duration)}</p>
            <p className="muted">Recording {meeting.recordingStatus} · Notes {meeting.notesStatus} · {meeting.actionItemCount} actions · {meeting.reviewedAt ? 'Reviewed' : 'Not reviewed'}</p></div>
          <button onClick={() => { setTarget(null); setSelected(meeting.id); setDetail(null) }}>Open meeting</button>
        </article>)}</div>)}
  </div>
}
