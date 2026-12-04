import { LoadingIndicator, LoadingSpinner, useModuleLoading } from './Loading'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { LibraryData, MeetingDetail, MeetingCommand } from '../../../shared/meetings'
import { timestamp } from './session'
import { Icon } from './Icon'
import type { SearchResult } from '../../../shared/phase4'
import { MeetingSearch } from './MeetingSearch'
import { MeetingDetailView } from './MeetingIntelligence'
import { ActionMenu } from './ActionMenu'
import { FailureNotice } from './FailureNotice'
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
  const [busyLabel, setBusyLabel] = useState('')
  const moduleLoading = !error && (!library || !!selected && detail?.meeting.id !== selected)
  useModuleLoading(moduleLoading, selected ? 'Loading meeting…' : 'Loading saved meetings…')
  const [reviewFilter, setReviewFilter] = useState('all')
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState('newest')
  const visibleMeetings = (library?.meetings.filter(meeting => reviewFilter==='all' || (reviewFilter==='reviewed')===Boolean(meeting.reviewedAt)) ?? [])
    .sort((a,b)=>sort==='title' ? a.title.localeCompare(b.title) : sort==='oldest' ? a.startedAt-b.startedAt : b.startedAt-a.startedAt)
  const request = useRef(0)
  const refresh = useCallback(async (foreground = false) => {
    const selectedId = selection.current
    const sequence = ++request.current
    if (foreground) { setLoading(true); setError('') }
    try {
      const [data, saved] = await Promise.all([window.vinxaMeetings.list(), selectedId ? window.vinxaMeetings.get(selectedId) : Promise.resolve(null)])
      if (sequence !== request.current) return
      setLibrary(data); setDetail(saved); setError('')
    } catch (error) { if (sequence === request.current) setError(message(error)) }
    finally { if (sequence === request.current) setLoading(false) }
  }, [])
  useEffect(() => {
    void refresh(true)
    const off = window.vinxaMeetings.onChange(() => void refresh())
    return () => { request.current++; off() }
  }, [refresh, selected])
  async function command(value: MeetingCommand): Promise<boolean> {
    if (busy) return false
    setBusy(true); setError('')
    setBusyLabel(['notes', 'refinement'].includes(value.type) ? '' : 'Updating the meeting…')
    try { await window.vinxaMeetings.command(value); await refresh(); return true }
    catch (error) { setError(message(error)); return false }
    finally { setBusy(false) }
  }
  async function manage(kind:'markdown'|'pdf'|'delete'|'recover', id=selected):Promise<void>{
    if(!id||busy)return
    setBusy(true);setError('');setNotice('')
    setBusyLabel(kind === 'delete' ? 'Deleting the meeting…' : kind === 'recover' ? 'Recovering the meeting…' : 'Exporting the meeting…')
    try{
      if(kind==='delete'){
        const result=await window.vinxaMeetings.deleteMeeting(id)
        if(!result.cancelled){if(selection.current===id){selection.current=null;setSelected(null);setDetail(null);setTarget(null);setQuery('')}setNotice('Meeting permanently deleted.');await refresh()}
      }else if(kind==='recover'){await window.vinxaMeetings.recoverMeeting(id);await refresh();setNotice('Committed meeting data recovered. Review any missing-data warnings.')}
      else{const result=await window.vinxaMeetings.exportMeeting({id,format:kind});if(!result.cancelled)setNotice('Export saved: '+result.path)}
    }catch(error){await refresh();setError(message(error))}
    finally{setBusy(false)}
  }
  return <div className={selected ? "library-layout meeting-library-open" : "library-layout"}>
    {!selected&&<MeetingSearch onQueryChange={setQuery} meetingIds={new Set(visibleMeetings.map(meeting=>meeting.id))} open={result=>{selection.current=result.meetingId;setTarget(result);setSelected(result.meetingId);setDetail(null)}} toolbar={<>
      <select aria-label="Review status" value={reviewFilter} onChange={e => setReviewFilter(e.target.value)}>
        <option value="all">All meetings</option><option value="reviewed">Reviewed</option><option value="unreviewed">Not reviewed</option>
      </select>
      <select aria-label="Sort meetings" value={sort} onChange={e=>setSort(e.target.value)}><option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="title">Title A–Z</option></select>
      <button onClick={() => void refresh(true)} disabled={loading || busy} aria-busy={loading}>{loading && !moduleLoading && <LoadingSpinner />}Refresh</button>
    </>}/>}
    {!selected && library && <p className="library-count">{library.stats.totalMeetings} meetings · {library.stats.pendingActions} pending actions</p>}
    {error && <FailureNotice message={error}/>}
    {notice&&<p className="notice" role="status">{notice}</p>}{busy && busyLabel && <LoadingIndicator label={busyLabel} />}
    {selected ? detail?.meeting.id === selected && <MeetingDetailView key={detail.meeting.id} detail={detail} command={command} busy={busy} target={target}
      onBack={()=>{selection.current=null;setSelected(null);setDetail(null);setTarget(null);setQuery('')}} manage={manage} refresh={()=>void refresh(true)} /> :
      library && (!library.meetings.length ? <section className="panel empty-state"><Icon name="library" />
        <h2>No saved meetings yet</h2><p>Start a local session to save its transcript and audio here.</p></section> :
        !query.trim() && <div className="saved-meeting-list">{!visibleMeetings.length && <div className="empty-state"><h2>No meetings match this filter</h2><p>Choose All meetings to see your library.</p></div>}{visibleMeetings.map(meeting => <article className="meeting-row" key={meeting.id}>
          <Icon name="transcript" />
          <div className="meeting-row-title"><h2 id={'meeting-title-'+meeting.id}>{meeting.title}</h2><p>{date(meeting.startedAt)} · {timestamp(meeting.duration)}</p></div>
          <button className="meeting-row-open" aria-label="Open meeting" aria-describedby={'meeting-title-'+meeting.id} onClick={() => {selection.current=meeting.id; setTarget(null); setSelected(meeting.id); setDetail(null) }}><span className="sr-only">Open meeting</span></button>
          <div className="meeting-row-state"><span>{meeting.recordingStatus==='completed' ? meeting.reviewedAt ? 'Reviewed' : 'Not reviewed' : 'Recording '+meeting.recordingStatus}</span>
            <small className={meeting.notesStatus==='failed' ? 'error' : ''}>Notes {meeting.notesStatus} · {meeting.actionItemCount} actions</small></div>
          <ActionMenu label="Meeting actions"><button disabled={busy} onClick={()=>void manage('markdown',meeting.id)}>Export Markdown</button><button disabled={busy} onClick={()=>void manage('pdf',meeting.id)}>Export PDF</button><button className="danger-text" disabled={busy} onClick={()=>void manage('delete',meeting.id)}>Delete meeting</button></ActionMenu>
        </article>)}</div>)}
  </div>
}
