import { useEffect, useState } from 'react'
import type { MeetingCommand, MeetingDetail } from '../../../shared/meetings'
import type { IntelligenceEdit, IntelligenceSection } from '../../../shared/intelligence'
import type { SearchResult } from '../../../shared/phase4'
import { transcriptSpeaker } from '../../../shared/speaker-label'
import { RefinementReview } from './RefinementReview'
import { ProcessingProgress } from './ProcessingProgress'
import { actionSentence, discussionNotes, notesText, recordText } from '../../../shared/notes-format'
import { timestamp } from './session'
import { Icon } from './Icon'
import { SpeakerManagement, SpeakerCorrection } from './SpeakerManagement'
import { ActiveAIProvider } from './AIProviderSettings'

const tabs = ['Summary', 'Notes', 'Transcript', 'Decisions', 'Actions', 'Bookmarks']
export function MeetingDetailView({detail, command, busy, target}: {
  detail:MeetingDetail; command:(value:MeetingCommand)=>Promise<boolean|void>; busy:boolean; target?:SearchResult|null
}) {
  const [tab, setTab] = useState('Summary')
  const [title, setTitle] = useState(detail.meeting.title)
  const [names, setNames] = useState(detail.speakers)
  const [editing, setEditing] = useState<IntelligenceEdit|null>(null)
  const [replaceEdits, setReplaceEdits] = useState(false)
  const [copyMessage, setCopyMessage] = useState('')
  const [jump, setJump] = useState<string|null>(null)
  const meeting = detail.meeting, meta = detail.intelligence
  const speakerNames=Object.values(detail.speakers)
  const visibleNotes=detail.intelligence?.origins.notes==='edited' ? detail.insights?.notes ?? [] : discussionNotes(detail.insights?.notes ?? [],detail.insights?.decisions.map(d=>d.text) ?? [],detail.actions,speakerNames)
  const locked = busy || meeting.notesStatus === 'processing'
  const editable = ['completed','interrupted','error'].includes(meeting.recordingStatus)
  useEffect(() => {setTitle(meeting.title); setNames(detail.speakers)}, [meeting.id, meeting.title, detail.speakers.mic, detail.speakers.system])
  useEffect(() => {setEditing(null); setJump(null); setCopyMessage('')}, [meeting.id])
  useEffect(() => {
    if (!target) return
    setEditing(null)
    setTab(target.segmentId ? 'Transcript' : {Transcript:'Transcript', Title:'Summary', Summary:'Summary', Notes:'Notes', Decision:'Decisions', 'Action item':'Actions'}[target.category])
    setJump(target.segmentId)
  }, [target])
  useEffect(() => {
    const id = jump ?? target?.segmentId ?? target?.targetId
    if (!id) return
    const timer = setTimeout(() => document.getElementById('passage-'+id)?.scrollIntoView({block:'center', behavior:'instant'}), 0)
    return () => clearTimeout(timer)
  }, [jump, tab, target])
  const citations = (ids: string[]) => <span className="note-citations">{ids.map(id => {
    const segment = detail.transcript.find(s => s.id === id)
    return segment ? <button type="button" key={id} onClick={() => {setTab('Transcript'); setJump(id)}} aria-label={'Open transcript at '+timestamp(segment.startMs)}>
      {transcriptSpeaker(segment, detail.speakers)} · {timestamp(segment.startMs)}</button> : null
  })}</span>
  function startEditing(section: IntelligenceSection) {
    if (section === 'summary') setEditing({section, text:detail.insights?.summary ?? ''})
    if (section === 'notes') setEditing({section, notes:visibleNotes.map(note=>({...note,title:recordText(note.title,speakerNames),bullets:note.bullets.map(b=>({...b,text:recordText(b.text,speakerNames)}))}))})
    if (section === 'decisions') setEditing({section, decisions:(detail.insights?.decisions ?? []).map((item, i) => ({...item, text:recordText(item.text,speakerNames),sourceIds:meta?.sources.decisions[i] ?? []}))})
    if (section === 'actions') setEditing({section, actions:detail.actions.map((item, i) => ({...item, task:recordText(item.task,speakerNames),sourceIds:meta?.sources.actions[i] ?? []}))})
  }
  async function copy(markdown:boolean) {
    try {await navigator.clipboard.writeText(notesText(detail, markdown)); setCopyMessage(markdown ? 'Notes copied as Markdown.' : 'Notes copied as plain text.')}
    catch {setCopyMessage('Copy failed. Try exporting the notes instead.')}
  }
  const section = {Summary:'summary', Notes:'notes', Decisions:'decisions', Actions:'actions'}[tab] as IntelligenceSection|undefined
  return <section className="panel details-card">
    <div className="section-heading"><span className="icon-tile"><Icon name="transcript"/></span><div><h2>{meeting.title}</h2>
      <p className="muted">{new Date(meeting.startedAt).toLocaleString()} · {timestamp(meeting.duration)}</p></div></div>
    <p role="status">Recording {meeting.recordingStatus} · Notes {meeting.notesStatus}</p>
    <ProcessingProgress detail={detail} />
    {(meeting.notesStatus==='processing'||detail.refinement?.status==='running')&&<button disabled={busy} onClick={()=>{
      void window.vinxaPhase5.request({type:'workspace',request:{action:'cancel-notes',id:meeting.id}}).then(result=>setCopyMessage(result.message)).catch(()=>setCopyMessage('Could not cancel processing. Retry after the current operation settles.'))
    }}>Cancel processing</button>}
    {meeting.recordingStatus==='completed'&&(meeting.microphoneAudioPath||meeting.systemAudioPath)&&<button disabled={locked} onClick={()=>{
      void window.vinxaPhase5.request({type:'workspace',request:{action:'delete-audio',id:meeting.id}}).then(result=>setCopyMessage(result.message)).catch(()=>setCopyMessage('Audio was not fully removed. Check active processing and file permissions, then retry.'))
    }}>Delete audio only</button>}
    {meeting.error && <p role="alert" className="error">{meeting.error}</p>}
    {meeting.notesMessage && <p className="notice">{meeting.notesMessage}</p>}
    {!detail.refinement && <div className="notice" role="status">
      <p>Transcript refinement was not enabled for this recording. The text shown is the saved live transcript.</p>
      {meeting.recordingStatus === 'completed' && !detail.insights && <>
        <p>Refine the saved audio with small using the current speech language and hotwords. Notes use the separately configured AI Provider; refinement runs locally.</p>
        <button disabled={busy} onClick={() => void command({ type: 'refinement', action: 'start', id: meeting.id })}>Refine saved audio with small</button>
      </>}
    </div>}
    {detail.refinement && <div className="notice" role="status">
      <p>Transcript refinement: {detail.refinement.candidate ? 'ready for review' : detail.refinement.status}. {detail.refinement.message}</p>
      <RefinementReview detail={detail} busy={busy} command={command} />
      {meeting.recordingStatus === 'completed' && ['pending', 'skipped'].includes(detail.refinement.status) && !detail.insights &&
        <button disabled={busy} onClick={() => void command({ type: 'refinement', action: 'start', id: meeting.id })}>
          {detail.refinement.status === 'pending' ? 'Start queued refinement' : 'Refine saved audio with small'}
        </button>}
      {meeting.recordingStatus === 'completed' && ['pending', 'running', 'failed'].includes(detail.refinement.status) && <>
        {detail.refinement.status === 'failed' && <button disabled={busy}
          onClick={() => void command({ type: 'refinement', action: 'retry', id: meeting.id })}>Retry refinement</button>}
        <button disabled={busy} onClick={() => void command({ type: 'refinement', action: 'use-live', id: meeting.id })}>
          {detail.refinement.status === 'running' ? 'Cancel refinement and use live transcript' : 'Use live transcript for notes'}
        </button>
      </>}
    </div>}
    <div className="intelligence-toolbar">
      <button disabled={!detail.insights} onClick={() => void copy(false)}>Copy notes</button>
      <button disabled={!detail.insights} onClick={() => void copy(true)}>Copy Markdown</button>
      <button disabled={locked || !meta?.canUndo || !editable} onClick={() => {setEditing(null); void command({type:'undo', id:meeting.id})}}>Undo notes change</button>
      <button disabled={locked || !detail.insights || !editable} onClick={() => void command({type:'review', id:meeting.id, reviewed:!meeting.reviewedAt})}>{meeting.reviewedAt ? 'Mark unreviewed' : 'Mark as reviewed'}</button>
    </div>
    {copyMessage && <p role="status">{copyMessage}</p>}
    <p className="muted">{meeting.reviewedAt ? 'Reviewed '+new Date(meeting.reviewedAt).toLocaleString() : 'Not reviewed'} · Notes language: {meta?.language === 'hi' ? 'Hindi' : meta?.language === 'original' ? 'Original' : 'English'}</p>
    <div className="detail-tabs" role="tablist" aria-label="Saved meeting details">{tabs.map(name => <button key={name} role="tab" aria-selected={tab===name} tabIndex={tab===name ? 0 : -1}
      onClick={() => {setTab(name); setEditing(null)}} onKeyDown={e => {
        if (!['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return
        e.preventDefault()
        const next = e.key==='Home' ? 0 : e.key==='End' ? tabs.length-1 : (tabs.indexOf(name)+(e.key==='ArrowRight' ? 1 : -1)+tabs.length)%tabs.length
        setTab(tabs[next]); setEditing(null); (e.currentTarget.parentElement?.children[next] as HTMLElement)?.focus()
      }}>{name}</button>)}</div>
    <div role="tabpanel" aria-label={tab}>
      {section && <div className="intelligence-toolbar">
        <span className="provenance">{meta?.origins[section] === 'edited' ? 'Edited by you' : 'Generated'}</span>
        <button disabled={locked || !editable || !!editing} onClick={() => startEditing(section)}>Edit {tab.toLowerCase()}</button>
        <button disabled={locked || meeting.recordingStatus!=='completed' || !!editing} onClick={() => void command({type:'notes', id:meeting.id, section, replaceEdits})}>Regenerate {tab.toLowerCase()}</button>
      </div>}
      {editing && <form className="intelligence-editor" onSubmit={async e => {e.preventDefault(); const saved = await command({type:'edit', id:meeting.id, patch:editing}); if (saved !== false) setEditing(null)}}>
        <fieldset disabled={locked}><legend>Edit {tab.toLowerCase()}</legend>
          {editing.section==='summary' && <label>Summary<textarea rows={8} maxLength={16000} value={editing.text} onChange={e => setEditing({...editing, text:e.target.value})}/></label>}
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
      {!editing && tab==='Summary' && <>
        <form className="meeting-edit" onSubmit={e => {e.preventDefault(); void command({type:'rename', id:meeting.id, title})}}>
          <label>Meeting title<input aria-label="Saved meeting title" maxLength={160} required value={title} onChange={e => setTitle(e.target.value)}/></label><button disabled={locked || !title.trim()}>Rename meeting</button>
        </form>
        <small className="muted">Title: {meeting.titleOrigin === 'edited' ? 'Edited by you' : 'Original'}</small>
        <h3>Summary</h3><p id={'passage-'+meeting.id} className={'notes-text '+(target?.category==='Summary' ? 'search-match' : '')}>{detail.insights?.summary || 'No summary is saved yet.'}</p>
        {citations(meta?.sources.summary ?? [])}
        <h3>Speaker names</h3>{(['mic','system'] as const).map(source => <form className="meeting-edit" key={source} onSubmit={e => {e.preventDefault(); void command({type:'speaker', id:meeting.id, source, name:names[source]})}}>
          <label>{source==='mic' ? 'Microphone speaker' : 'System audio speaker'}<input aria-label={source==='mic' ? 'Microphone speaker name' : 'Remote speaker name'} required maxLength={160} value={names[source]} onChange={e => setNames({...names, [source]:e.target.value})}/></label><button disabled={locked || !names[source].trim()}>Save name</button>
        </form>)}
      </>}
      {!editing && tab==='Notes' && <>{!visibleNotes.length && <p>{detail.insights ? 'No separate discussion points were recorded.' : 'No discussion notes are saved yet. Generate notes or add your own topics.'}</p>}
        {visibleNotes.map((note, i) => <section className="topic-notes" key={i}><h3>{recordText(note.title,speakerNames)}</h3><ul>{note.bullets.map((bullet, j) => <li key={j}>{recordText(bullet.text,speakerNames)}</li>)}</ul></section>)}
      </>}
      {tab==='Transcript' && <><SpeakerManagement detail={detail} command={command} busy={locked}/><div className="saved-transcript">{!detail.transcript.length && <p>No finalized transcript was captured.</p>}{detail.transcript.map(segment => <article id={'passage-'+segment.id} className={'segment '+((jump ?? target?.segmentId)===segment.id ? 'search-match' : '')} key={segment.id}>
        <time>{timestamp(segment.startMs)}</time><div><strong>{transcriptSpeaker(segment, detail.speakers)}</strong><p>{segment.text}</p><SpeakerCorrection detail={detail} segmentId={segment.id} command={command} busy={locked}/></div></article>)}</div></>}
      {!editing && tab==='Decisions' && (detail.insights?.decisions.length ? <ul className="saved-items">{detail.insights.decisions.map((item, i) => <li key={i}>{recordText(item.text,speakerNames)}</li>)}</ul> : <p>No confirmed decisions were recorded.</p>)}
      {!editing && tab==='Actions' && (detail.actions.length ? <ul className="saved-items">{detail.actions.map(item => <li id={'passage-'+item.id} className={target?.targetId===item.id ? 'search-match' : ''} key={item.id}>
        <label className="check"><input type="checkbox" disabled={locked} checked={item.status==='done'} onChange={e => void command({type:'action', id:meeting.id, actionId:item.id, status:e.target.checked ? 'done' : 'pending'})}/><span>{recordText(actionSentence(item),speakerNames)}</span></label></li>)}</ul> : <p>No action items were recorded.</p>)}
      {tab==='Bookmarks' && <ul className="saved-items">{!detail.bookmarks?.length && <li>No bookmarks are saved.</li>}{detail.bookmarks?.map(bookmark => <li key={bookmark.id}>
        <button onClick={() => {const segment=detail.transcript.find(s => s.startMs<=bookmark.atMs && s.endMs>=bookmark.atMs); if (segment) {setJump(segment.id); setTab('Transcript')}}}>{timestamp(bookmark.atMs)} · {bookmark.note}</button>
        {!detail.transcript.some(s => s.startMs<=bookmark.atMs && s.endMs>=bookmark.atMs) && <small>No transcript at this moment.</small>}</li>)}</ul>}
    </div>
    <div className="regenerate-controls">
      <ActiveAIProvider />
      <label className="check"><input type="checkbox" disabled={locked || !!editing} checked={replaceEdits} onChange={e => setReplaceEdits(e.target.checked)}/>Replace edited text on regeneration (asks for confirmation)</label>
      <button disabled={locked || meeting.recordingStatus!=='completed' || !!editing} onClick={() => void command({type:'notes', id:meeting.id, section:'all', replaceEdits})}>{meeting.notesStatus==='processing' ? 'Generating notes…' : detail.insights ? 'Regenerate all notes' : 'Generate notes'}</button>
    </div>
  </section>
}
