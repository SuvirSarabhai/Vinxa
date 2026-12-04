import { useEffect, useRef, useState, type CSSProperties } from 'react'
import type { MeetingCommand, MeetingDetail } from '../../../shared/meetings'
import type { IntelligenceEdit, IntelligenceSection } from '../../../shared/intelligence'
import type { SearchResult } from '../../../shared/phase4'
import { transcriptSpeaker } from '../../../shared/speaker-label'
import { ProcessingProgress, isMeetingProcessing } from './ProcessingProgress'
import { actionSentence, discussionNotes, notesText, recordText } from '../../../shared/notes-format'
import { timestamp } from './session'
import { Icon } from './Icon'
import { Participants } from './Participants'
import { EnhanceTranscript } from './EnhanceTranscript'
import { SavedTranscript } from './SavedTranscript'
import { SafeMarkdown } from './SafeMarkdown'
import { AIProviderSettings, ActiveAIProvider } from './AIProviderSettings'
import { ActionMenu } from './ActionMenu'
import { RefinementReview } from './RefinementReview'

const tabs = ['Summary', 'Notes', 'Decisions', 'Actions', 'Bookmarks']
export function MeetingDetailView({detail, command, busy, target, onBack, manage, refresh}: {
  detail:MeetingDetail; command:(value:MeetingCommand)=>Promise<boolean|void>; busy:boolean; target?:SearchResult|null
  onBack?:()=>void; manage?:(kind:'markdown'|'pdf'|'delete'|'recover')=>Promise<void>; refresh?:()=>void
}) {
  const [showSettings, setShowSettings] = useState(false)
  const [showRename, setShowRename] = useState(false)
  const [showTools, setShowTools] = useState(false)
  const [playerHost, setPlayerHost] = useState<HTMLDivElement|null>(null)
  const [paneWidth, setPaneWidth] = useState(40)
  const panes = useRef<HTMLDivElement>(null)
  function resizePane(value:number) {
    const width=panes.current?.clientWidth ?? 1000
    setPaneWidth(Math.max(25,280/width*100,Math.min(75,value,(width-326)/width*100)))
  }
  const [seek, setSeek] = useState<{atMs:number; serial:number}|null>(null)
  const [tab, setTab] = useState('Summary')
  const [title, setTitle] = useState(detail.meeting.title)
  const [showParticipants, setShowParticipants] = useState(false)
  const [editing, setEditing] = useState<IntelligenceEdit|null>(null)
  const [replaceEdits, setReplaceEdits] = useState(false)
  const [copyMessage, setCopyMessage] = useState('')
  const [jump, setJump] = useState<string|null>(null)
  const meeting = detail.meeting, meta = detail.intelligence
  const speakerNames=Object.values(detail.speakers)
  const visibleNotes=detail.intelligence?.origins.notes==='edited' ? detail.insights?.notes ?? [] : discussionNotes(detail.insights?.notes ?? [],detail.insights?.decisions.map(d=>d.text) ?? [],detail.actions,speakerNames)
  const processing = isMeetingProcessing(detail)
  const locked = busy || processing
  const editable = ['completed','interrupted','error'].includes(meeting.recordingStatus)
  useEffect(() => {setTitle(meeting.title)}, [meeting.id, meeting.title])
  useEffect(() => {setEditing(null); setJump(null); setCopyMessage('')}, [meeting.id])
  useEffect(() => {
    if (!target) return
    setEditing(null)
    setTab(target.segmentId ? 'Summary' : {Transcript:'Summary', Title:'Summary', Summary:'Summary', Notes:'Notes', Decision:'Decisions', 'Action item':'Actions'}[target.category])
    setJump(target.segmentId)
    const segment = detail.transcript.find(item => item.id === target.segmentId)
    if (segment) setSeek({atMs:segment.startMs, serial:Date.now()})
  }, [target])
  useEffect(() => {
    const id = jump ?? target?.segmentId ?? target?.targetId
    if (!id) return
    const timer = setTimeout(() => document.getElementById('passage-'+id)?.scrollIntoView({block:'center', behavior:'instant'}), 0)
    return () => clearTimeout(timer)
  }, [jump, tab, target])
  const citations = (ids: string[]) => <span className="note-citations">{ids.map(id => {
    const segment = detail.transcript.find(s => s.id === id)
    return segment ? <button type="button" key={id} onClick={() => {setJump(id); setSeek({atMs:segment.startMs, serial:Date.now()})}} aria-label={'Open transcript at '+timestamp(segment.startMs)}>
      {transcriptSpeaker(segment, detail.speakers)} · {timestamp(segment.startMs)}</button> : null
  })}</span>
  function startEditing(section: IntelligenceSection) {
    if (section === 'summary') setEditing({section, text:detail.insights?.summary ?? ''})
    if (section === 'notes') setEditing({section, notes:visibleNotes.map(note=>({...note,title:recordText(note.title,speakerNames),bullets:note.bullets.map(b=>({...b,text:recordText(b.text,speakerNames)}))}))})
    if (section === 'decisions') setEditing({section, decisions:(detail.insights?.decisions ?? []).map((item, i) => ({...item, text:recordText(item.text,speakerNames),sourceIds:meta?.sources.decisions[i] ?? []}))})
    if (section === 'actions') setEditing({section, actions:detail.actions.map((item, i) => ({...item, task:recordText(item.task,speakerNames),sourceIds:meta?.sources.actions[i] ?? []}))})
  }
  async function copy(markdown:boolean) {
    try {
      const text=notesText(detail, markdown)
      try { await navigator.clipboard.writeText(text) }
      catch {
        // The desktop's default permission policy can deny the async clipboard API.
        // A user-initiated selection copy needs no new bridge or clipboard permission.
        const previous=document.activeElement as HTMLElement|null
        const field=document.createElement('textarea')
        field.value=text; field.className='sr-only'; document.body.append(field); field.select()
        try { if(!document.execCommand('copy'))throw new Error('Copy unavailable') }
        finally {field.remove();previous?.focus()}
      }
      setCopyMessage(markdown ? 'Notes copied as Markdown.' : 'Notes copied as plain text.')
    }
    catch {setCopyMessage('Copy failed. Try exporting the notes instead.')}
  }
  const section = {Summary:'summary', Notes:'notes', Decisions:'decisions', Actions:'actions'}[tab] as IntelligenceSection|undefined
  const hasContent = tab==='Summary' ? !!detail.insights?.summary : tab==='Notes' ? !!visibleNotes.length : tab==='Decisions' ? !!detail.insights?.decisions.length : tab==='Actions' ? !!detail.actions.length : !!detail.bookmarks?.length
  const generationFailed = !processing && (meeting.notesStatus==='failed' || ['failed','paused'].includes(detail.progress?.stage ?? ''))
  const generationButton = section && <button className="primary" disabled={locked || meeting.recordingStatus!=='completed' || !!editing} onClick={() => void command({type:'notes', id:meeting.id, section, replaceEdits})}>{generationFailed ? 'Retry' : hasContent ? 'Regenerate' : 'Generate'} {tab.toLowerCase()}</button>
  const speakerCount = new Set(detail.transcript.filter(segment=>segment.speakerId && transcriptSpeaker(segment,detail.speakers)!=='Unknown').map(segment=>`${segment.source}:${segment.speakerId}`)).size
  return <section className="panel details-card">
    <header className="meeting-header">
      <div className="meeting-breadcrumb"><button onClick={onBack} aria-label="Back to library">Meetings</button><span aria-hidden="true">/</span><span>Meeting workspace</span></div>
      <div className="meeting-title-block">{showRename ? <form className="meeting-title-editor" onSubmit={async e=>{e.preventDefault();if(await command({type:'rename',id:meeting.id,title})!==false)setShowRename(false)}}>
        <label className="sr-only" htmlFor="saved-meeting-title">Saved meeting title</label><input id="saved-meeting-title" aria-label="Saved meeting title" autoFocus maxLength={160} required value={title} onChange={e=>setTitle(e.target.value)} onKeyDown={e=>{if(e.key==='Escape'){setTitle(meeting.title);setShowRename(false)}}}/>
        <button disabled={locked||!title.trim()}>Rename meeting</button><button type="button" onClick={()=>{setTitle(meeting.title);setShowRename(false)}}>Cancel</button>
      </form> : <h2><button className="meeting-title-button" title="Rename meeting" onClick={()=>setShowRename(true)}>{meeting.title}</button></h2>}
      <p className="muted">{new Date(meeting.startedAt).toLocaleString()} · {timestamp(meeting.duration)}{speakerCount>0 && ` · ${speakerCount} speaker${speakerCount===1?'':'s'}`}</p>
      {meeting.recordingStatus!=='completed' && <p className="meeting-status" role="status">Recording {meeting.recordingStatus} · Notes {meeting.notesStatus}</p>}</div>
      <div className="meeting-header-actions"><ActionMenu label="Export"><button disabled={busy} onClick={()=>void manage?.('markdown')}>Export Markdown</button><button disabled={busy} onClick={()=>void manage?.('pdf')}>Export PDF</button></ActionMenu>
        <ActionMenu label="Meeting options">
          <button onClick={()=>setShowRename(true)}>Rename meeting</button>
          <button aria-expanded={showParticipants} onClick={()=>{setShowParticipants(value=>!value);setShowTools(false)}}>Manage speakers</button>
          <button aria-expanded={showTools} onClick={()=>{setShowTools(value=>!value);setShowParticipants(false)}}>Meeting tools and review</button>
          <button disabled={busy} onClick={refresh}>Refresh meeting</button>
          {['interrupted','error'].includes(meeting.recordingStatus)&&<button disabled={busy} onClick={()=>void manage?.('recover')}>Recover meeting</button>}
          {meeting.recordingStatus==='completed'&&(meeting.microphoneAudioPath||meeting.systemAudioPath)&&<button className="danger-text" disabled={locked} onClick={()=>{
            void window.vinxaPhase5.request({type:'workspace',request:{action:'delete-audio',id:meeting.id}}).then(result=>setCopyMessage(result.message)).catch(()=>setCopyMessage('Audio was not fully removed. Check active processing and file permissions, then retry.'))
          }}>Delete audio only</button>}
          <button className="danger-text" disabled={busy} onClick={()=>void manage?.('delete')}>Delete meeting</button>
        </ActionMenu>
      </div></header>
    <div className="meeting-panes" ref={panes} style={{'--transcript-width':paneWidth+'%'} as CSSProperties}><aside className="transcript-pane" id="meeting-transcript" aria-label="Meeting transcript"><SavedTranscript key={meeting.id} detail={detail} jump={jump} seek={seek} playerHost={playerHost} onSeek={atMs => setSeek({atMs, serial:Date.now()})}/></aside>
    <div className="pane-resizer" role="separator" tabIndex={0} aria-label="Resize transcript pane" aria-orientation="vertical" aria-valuenow={Math.round(paneWidth)} aria-valuemin={25} aria-valuemax={75} aria-controls="meeting-transcript" title="Drag to resize. Use arrow keys, or Home to reset."
      onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);e.preventDefault()}}
      onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId)&&panes.current){const rect=panes.current.getBoundingClientRect();resizePane((e.clientX-rect.left)/rect.width*100)}}}
      onPointerUp={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))e.currentTarget.releasePointerCapture(e.pointerId)}}
      onKeyDown={e=>{if(['ArrowLeft','ArrowRight','Home'].includes(e.key)){e.preventDefault();resizePane(e.key==='Home'?40:paneWidth+(e.key==='ArrowRight'?2:-2))}}}/>
    <section className="meeting-content-pane" aria-label="Meeting content">
    <div className="detail-tabs" role="tablist" aria-label="Saved meeting details">{tabs.map(name => <button key={name} role="tab" id={'meeting-tab-'+name} aria-controls="meeting-document" aria-selected={tab===name} tabIndex={tab===name ? 0 : -1}
      onClick={() => {setTab(name); setEditing(null)}} onKeyDown={e => {
        if (!['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return
        e.preventDefault()
        const next = e.key==='Home' ? 0 : e.key==='End' ? tabs.length-1 : (tabs.indexOf(name)+(e.key==='ArrowRight' ? 1 : -1)+tabs.length)%tabs.length
        setTab(tabs[next]); setEditing(null); (e.currentTarget.parentElement?.children[next] as HTMLElement)?.focus()
      }}>{name}</button>)}</div>
    <div className="meeting-content-scroll">
    {showParticipants && <section className="workspace-management" aria-label="Manage speakers"><div className="management-heading"><h3>Speakers</h3><button onClick={()=>setShowParticipants(false)}>Close speakers</button></div><Participants key={meeting.id} detail={detail} command={command} busy={locked}/></section>}
    {showTools && <section className="workspace-management meeting-tools" aria-label="Meeting tools and review"><div className="management-heading"><h3>Meeting tools and review</h3><button onClick={()=>setShowTools(false)}>Close tools</button></div>
    <EnhanceTranscript detail={detail} command={command} busy={busy}/>
    <RefinementReview detail={detail} command={command} busy={locked}/>
    {detail.refinement && <div className="intelligence-toolbar"><p>{detail.refinement.message}</p>{['pending','failed'].includes(detail.refinement.status)&&<>
      <button disabled={locked||!editable} onClick={()=>void command({type:'refinement',id:meeting.id,action:detail.refinement?.status==='failed'?'retry':'start'})}>Refine transcription</button>
      <button disabled={locked||!editable} onClick={()=>void command({type:'refinement',id:meeting.id,action:'use-live'})}>Use live transcript</button></>}</div>}
    <div className="intelligence-toolbar">
      <button disabled={locked || !meta?.canUndo || !editable} onClick={() => {setEditing(null); void command({type:'undo', id:meeting.id})}}>Undo notes change</button>
      <button disabled={locked || !detail.insights || !editable} onClick={() => void command({type:'review', id:meeting.id, reviewed:!meeting.reviewedAt})}>{meeting.reviewedAt ? 'Mark unreviewed' : 'Mark as reviewed'}</button>
    </div>
    <p className="muted">{meeting.reviewedAt ? 'Reviewed '+new Date(meeting.reviewedAt).toLocaleString() : 'Not reviewed'} · Notes language: {meta?.language === 'hi' ? 'Hindi' : meta?.language === 'original' ? 'Original' : 'English'}</p>
    </section>}
    {copyMessage && <p role="status" className="notice">{copyMessage}</p>}
    {(processing || meeting.notesStatus==='failed' || meeting.notesStatus==='pending' || detail.progress && detail.progress.stage!=='completed') && <ProcessingProgress detail={detail} />}
    {generationFailed && detail.insights && <p className="muted">Previously saved notes are preserved below.</p>}
    {processing && detail.refinement?.status!=='running' && <button disabled={busy} onClick={()=>void command({type:'cancel-notes',id:meeting.id})}>Cancel generation</button>}
    {detail.refinement?.status==='running' && meeting.notesStatus!=='processing' && <button disabled={busy} onClick={()=>{
      void window.vinxaPhase5.request({type:'workspace',request:{action:'cancel-notes',id:meeting.id}}).then(result=>setCopyMessage(result.message)).catch(()=>setCopyMessage('Could not cancel processing. Retry after the current operation settles.'))
    }}>Cancel processing</button>}
    {meeting.error && meeting.error!==detail.progress?.message && meeting.error!==meeting.notesMessage && <p role="alert" className="error">{meeting.error}</p>}
    {meeting.notesMessage && !detail.progress && meeting.notesStatus!=='pending' && <p className={meeting.notesStatus==='failed'?'error':'notes-feedback'} role="status">{meeting.notesMessage}</p>}
    {section && <div className="generation-settings"><ActiveAIProvider/><button disabled={locked} onClick={()=>setShowSettings(value=>!value)} aria-expanded={showSettings}>AI model settings</button></div>}
    {showSettings && <AIProviderSettings/>}
    <div role="tabpanel" id="meeting-document" aria-labelledby={'meeting-tab-'+tab}>
      {section && <div className="intelligence-toolbar">
        {hasContent && <span className="provenance">{meta?.origins[section] === 'edited' ? 'Edited by you' : 'Saved'}</span>}
        <button disabled={locked || !editable || !!editing} onClick={() => startEditing(section)}>Edit {tab.toLowerCase()}</button>
        {(hasContent||processing||generationFailed||!!editing) && generationButton}
        {hasContent && <ActionMenu label="Copy"><button onClick={()=>void copy(false)}>Copy notes</button><button onClick={()=>void copy(true)}>Copy Markdown</button></ActionMenu>}
      </div>}
      {!hasContent && !editing && !processing && !generationFailed && <div className="document-empty"><Icon name={tab==='Bookmarks'?'clock':'transcript'}/><h3>{tab==='Bookmarks'?'No bookmarks yet':`No ${tab.toLowerCase()} saved yet`}</h3><p>{tab==='Bookmarks'?'Add bookmarks while recording or from Tools to return to important moments.':'Generate this section from the saved transcript, or use Edit to write your own.'}</p>{generationButton}</div>}
      {editing && <form className="intelligence-editor" onSubmit={async e => {e.preventDefault(); const saved = await command({type:'edit', id:meeting.id, patch:editing}); if (saved !== false) setEditing(null)}}>
        <fieldset disabled={locked}><legend>Edit {tab.toLowerCase()}</legend>
          {editing.section==='summary' && <label>Summary<textarea rows={8} maxLength={100000} value={editing.text} onChange={e => setEditing({...editing, text:e.target.value})}/></label>}
          {editing.section==='notes' && <>
            {editing.notes.map((note, ni) => <div className="topic-editor" key={ni}>
              <label>Topic title<input required maxLength={200} value={note.title} onChange={e => setEditing({...editing, notes:editing.notes.map((n, i) => i===ni ? {...n, title:e.target.value} : n)})}/></label>
              {note.bullets.map((bullet, bi) => <div className="bullet-editor" key={bi}>
                <label>Note bullet<textarea required maxLength={4000} rows={2} value={bullet.text} onChange={e => setEditing({...editing, notes:editing.notes.map((n, i) => i===ni ? {...n, bullets:n.bullets.map((b, j) => j===bi ? {...b, text:e.target.value, sourceIds:[]} : b)} : n)})}/></label>
                <button type="button" onClick={() => setEditing({...editing, notes:editing.notes.map((n, i) => i===ni ? {...n, bullets:n.bullets.filter((_, j) => j!==bi)} : n)})}>Remove bullet</button>
              </div>)}
              <button type="button" onClick={() => setEditing({...editing, notes:editing.notes.map((n, i) => i===ni ? {...n, bullets:[...n.bullets, {text:'', sourceIds:[]}]} : n)})}>Add bullet</button>
              <button type="button" onClick={() => setEditing({...editing, notes:editing.notes.filter((_, i) => i!==ni)})}>Remove topic</button>
            </div>)}
            <button type="button" onClick={() => setEditing({...editing, notes:[...editing.notes, {title:'', bullets:[{text:'', sourceIds:[]}]}]})}>Add topic</button>
          </>}
          {editing.section==='decisions' && <>
            {editing.decisions.map((item, i) => <div className="topic-editor" key={i}>
              <label>Decision<textarea required rows={2} value={item.text} onChange={e => setEditing({...editing, decisions:editing.decisions.map((d, j) => j===i ? {...d, text:e.target.value, sourceIds:[]} : d)})}/></label>
              <button type="button" onClick={() => setEditing({...editing, decisions:editing.decisions.filter((_, j) => j!==i)})}>Remove decision</button>
            </div>)}
            <button type="button" onClick={() => setEditing({...editing, decisions:[...editing.decisions, {text:'', atMs:0, sourceIds:[]}]})}>Add decision</button>
          </>}
          {editing.section==='actions' && <>
            {editing.actions.map((item, i) => <div className="topic-editor" key={item.id ?? i}>
              <label>Task<textarea required rows={2} value={item.task} onChange={e => setEditing({...editing, actions:editing.actions.map((a, j) => j===i ? {...a, task:e.target.value, sourceIds:[]} : a)})}/></label>
              <div className="action-fields"><label>Owner<input maxLength={200} value={item.owner ?? ''} onChange={e => setEditing({...editing, actions:editing.actions.map((a, j) => j===i ? {...a, owner:e.target.value || null, sourceIds:[]} : a)})}/></label>
              <label>Due date<input maxLength={200} placeholder="Stated deadline" value={item.due ?? ''} onChange={e => setEditing({...editing, actions:editing.actions.map((a, j) => j===i ? {...a, due:e.target.value || null, sourceIds:[]} : a)})}/></label></div>
              <button type="button" onClick={() => setEditing({...editing, actions:editing.actions.filter((_, j) => j!==i)})}>Remove action</button>
            </div>)}
            <button type="button" onClick={() => setEditing({...editing, actions:[...editing.actions, {task:'', owner:null, due:null, status:'pending', sourceIds:[]}]})}>Add action</button>
          </>}
          <div className="intelligence-toolbar"><button className="primary">Save edits</button><button type="button" onClick={() => setEditing(null)}>Cancel editing</button></div>
        </fieldset>
      </form>}
      {!editing && hasContent && tab==='Summary' && <>
        <h3>Summary</h3><div id={'passage-'+meeting.id} className={target?.category==='Summary' ? 'search-match' : ''}><SafeMarkdown text={detail.insights?.summary || 'No summary is saved yet.'} openLink={() => {}}/></div>
        {citations(meta?.sources.summary ?? [])}
      </>}
      {!editing && hasContent && tab==='Notes' && <>
        {visibleNotes.map((note, i) => <section className="topic-notes" key={i}><h3>{i+1}. {recordText(note.title,speakerNames)}</h3><ul>{note.bullets.map((bullet, j) => <li key={j}>{recordText(bullet.text,speakerNames)}</li>)}</ul></section>)}
      </>}
      {!editing && hasContent && tab==='Decisions' && <ul className="saved-items">{detail.insights?.decisions.map((item, i) => <li key={i}>{recordText(item.text,speakerNames)}</li>)}</ul>}
      {!editing && hasContent && tab==='Actions' && <ul className="saved-items">{detail.actions.map(item => <li id={'passage-'+item.id} className={target?.targetId===item.id ? 'search-match' : ''} key={item.id}>
        <label className="check"><input type="checkbox" disabled={locked} checked={item.status==='done'} onChange={e => void command({type:'action', id:meeting.id, actionId:item.id, status:e.target.checked ? 'done' : 'pending'})}/><span>{actionSentence({...item,task:recordText(item.task,speakerNames)})}</span></label></li>)}</ul>}
      {hasContent && tab==='Bookmarks' && <ul className="saved-items">{detail.bookmarks?.map(bookmark => <li key={bookmark.id}>
        <button onClick={() => {const segment=detail.transcript.find(s => s.startMs<=bookmark.atMs && s.endMs>=bookmark.atMs); if (segment) setJump(segment.id); setSeek({atMs:bookmark.atMs, serial:Date.now()})}}>{timestamp(bookmark.atMs)} · {bookmark.note}</button>
        {detail.transcript.filter(s => s.startMs<=bookmark.atMs && s.endMs>=bookmark.atMs).map(s => <p key={s.id}>{transcriptSpeaker(s,detail.speakers)}: {s.text}</p>)}
        {!detail.transcript.some(s => s.startMs<=bookmark.atMs && s.endMs>=bookmark.atMs) && <small>No transcript at this moment.</small>}</li>)}</ul>}
    </div>
    {section && <details className="regenerate-controls"><summary>Generation options</summary>
      <label className="check"><input type="checkbox" disabled={locked || !!editing} checked={replaceEdits} onChange={e => setReplaceEdits(e.target.checked)}/>Replace edited text on regeneration (asks for confirmation)</label>
      <button disabled={locked || meeting.recordingStatus!=='completed' || !!editing} onClick={() => void command({type:'notes', id:meeting.id, section:'all', replaceEdits})}>{meeting.notesStatus==='processing' ? 'Generating notes…' : detail.insights ? 'Regenerate all notes' : 'Generate notes'}</button>
    </details>}
    </div></section></div><div className="meeting-player-slot" ref={setPlayerHost}/>
  </section>
}
