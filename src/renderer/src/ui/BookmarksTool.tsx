import { useState } from 'react'
import type { Phase2Snapshot } from '../../../shared/phase2'
import type { Phase5Request, Phase5Result } from '../../../shared/phase5'
import { timestamp } from './session'
import { Icon } from './Icon'
import { LoadingIndicator } from './Loading'
import { canBookmark, MeetingPicker, ToolHeading, useToolMeeting } from './ToolsShared'

export function BookmarksTool({snapshot,meetings,loading,listError,refresh}: {
  snapshot?:Phase2Snapshot; meetings:NonNullable<Phase5Result['meetings']>; loading:boolean; listError:string; refresh:()=>Promise<void>
}) {
  const [id,setId]=useState(''), [busy,setBusy]=useState(false), [message,setMessage]=useState(''), [error,setError]=useState('')
  const saved=useToolMeeting(id)
  // phase2 reserves this binding; it is not part of the configurable start/pause/stop shortcuts.
  const shortcut='Ctrl+Alt+B'
  const shortcutError=snapshot?.hotkeyErrors.find(value=>value.includes('Bookmark shortcut'))
  async function run(command:Phase5Request) {
    if(busy || command.type==='bookmark' && !canBookmark(snapshot))return
    setBusy(true);setError('');setMessage('')
    try { const value=await window.vinxaPhase5.request(command);setMessage(value.message);await saved.refresh() }
    catch(reason){setError((reason instanceof Error?reason.message:'Bookmark action failed.').replace(/^Error invoking remote method '[^']+': Error: /,''))}
    finally{setBusy(false)}
  }
  return <div className="tool-stack">
    <section className="panel tool-card" aria-label="Live bookmarks"><ToolHeading icon="bookmark" title="Live bookmarks" description="Mark important moments during a meeting recording."/>
      <p className="tool-help">Use <kbd>{shortcut}</kbd> while recording, or choose Bookmark moment in the tray menu.</p>
      {shortcutError&&<p className="error" role="status">{shortcutError}</p>}
      <div className="tool-centered-action"><button className="primary" disabled={busy||!canBookmark(snapshot)} onClick={()=>void run({type:'bookmark'})}><Icon name="bookmark"/>Bookmark current recording</button>
        <p className="tool-help">{snapshot?.state==='recording'?'Recording is active. Bookmarks use the current recording time.':snapshot?.state==='paused'?'Recording is paused. Resume it to add a bookmark.':'Start a recording to add bookmarks. Saved meetings remain available below.'}</p></div>
      {error&&<p role="alert" className="error">{error}</p>}{message&&<p role="status" className="tool-feedback">{message}</p>}
    </section>
    <section className="panel tool-card" aria-label="Saved meeting bookmarks"><h2>Bookmarks for a meeting</h2><p className="tool-help">Revisit and manage moments from a saved meeting.</p>
      <MeetingPicker label="Bookmark meeting" value={id} onChange={value=>{setId(value);setMessage('');setError('')}} meetings={meetings} loading={loading||saved.loading} error={listError} refresh={async()=>{await refresh();await saved.refresh()}}/>
      {saved.error&&<p role="alert" className="error">{saved.error}</p>}
      {saved.loading?<LoadingIndicator label="Loading bookmarks…"/>:!id?<div className="tool-empty"><Icon name="bookmark"/><h3>Choose a meeting</h3><p>Select a saved meeting to see its bookmarks.</p></div>:!saved.error&&!saved.detail?.bookmarks?.length?<div className="tool-empty"><Icon name="bookmark"/><h3>No bookmarks in this meeting</h3><p>Use <kbd>{shortcut}</kbd> during a recording to mark moments for later.</p></div>:null}
      {!saved.loading&&!!saved.detail?.bookmarks?.length&&<ul className="tool-bookmark-list">{saved.detail.bookmarks.map(bookmark=><li key={bookmark.id}>
        <div><button className="bookmark-link" disabled={busy} onClick={()=>void run({type:'open-passage',id:bookmark.meetingId,atMs:bookmark.atMs})}><time>{timestamp(bookmark.atMs)}</time>{bookmark.note}</button><p>{bookmark.status==='pending'?'Waiting for transcription of this moment…':bookmark.preview??'No speech at this exact moment.'}</p></div>
        <button disabled={busy} aria-label={'Remove bookmark at '+timestamp(bookmark.atMs)} onClick={()=>void run({type:'remove-bookmark',id:bookmark.id})}>Remove</button>
      </li>)}</ul>}
    </section>
  </div>
}
