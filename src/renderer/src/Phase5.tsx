import { AudioToTranscript } from './ui/AudioToTranscript'
import { SettingStatus, useAppliedSetting } from './ui/SettingStatus'
import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import type { Phase5Request, Phase5Result } from '../../shared/phase5'
import { timestamp } from './ui/session'
import { useModuleLoading } from './ui/Loading'
import { SalesforceSettings } from './ui/SalesforceSettings'

/** Shared tools content, embedded in the main workspace sidebar navigation. */
export function Phase5Tools({ embedded = false, demo = false }: { embedded?: boolean; demo?: boolean }) {
  const [overview, setOverview] = useState<Phase5Result | null>(null)
  useAppliedSetting('meeting-detection', async () => { setOverview(await window.vinxaPhase5.request({ type:'overview' })) })
  const [detail, setDetail] = useState<Phase5Result | null>(null)
  const [id, setId] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  useModuleLoading(!demo && !overview && !error, 'Loading meeting tools…')
  const [endpoint, setEndpoint] = useState('http://127.0.0.1:4319/vinxa/decisions')
  const [recordId, setRecordId] = useState('demo-client')
  async function refresh() {
    const value = await window.vinxaPhase5.request({ type: 'overview' })
    setOverview(value)
  }
  async function run(input: Phase5Request) {
    if (busy) return
    setBusy(true); setError(''); setMessage('')
    try {
      const value = await window.vinxaPhase5.request(input)
      setMessage(value.message)
      if (input.type === 'detail') setDetail(value)
      if (['detect','speech','encryption'].includes(input.type)) await refresh()
      if (id && ['crm','remove-bookmark','bookmark','cluster'].includes(input.type)) setDetail(await window.vinxaPhase5.request({ type: 'detail', id }))
    } catch (error) {
      const reason=error instanceof Error ? error.message : 'Operation failed.'
      setError(reason.replace(/^Error invoking remote method '[^']+': Error: /,''))
    }
    finally { setBusy(false) }
  }
  useEffect(() => { if (!demo) void refresh().catch(e => setError(String(e))) }, [demo])
  useEffect(() => { if (id) void run({ type: 'detail', id }); else setDetail(null) }, [id])
  useEffect(()=>{
    if(demo||!id)return
    let active=true,pending=false
    const off=window.vinxaMeetings.onChange(()=>{
      if(pending)return
      pending=true
      void window.vinxaPhase5.request({type:'detail',id}).then(value=>{if(active)setDetail(value)}).catch(()=>undefined).finally(()=>{pending=false})
    })
    return()=>{active=false;off()}
  },[id,demo])
  function submit(event: FormEvent, input: Phase5Request) { event.preventDefault(); void run(input) }
  if (demo) return <section className="panel empty-state"><h2>Tools need a local recording</h2>
    <p>Demo mode uses written sample text. Run Vinxa with the local backend to use saved bookmarks, Ask Vinxa and integrations.</p></section>
  return <section className={embedded ? 'tools-content' : 'workspace'} aria-label="Meeting tools">
    {!embedded &&
    <div className="page-heading"><div><p className="eyebrow">VINXA OPTIONAL TOOLS</p><h1>Meeting tools</h1>
      <p className="muted">Bookmarks, transcript evidence, and optional meeting features.</p></div></div>}
    {error && <p className="error message" role="alert">{error}</p>}
    <p role="status">{busy ? 'Working…' : message}</p>
    <p className="muted">Use Transcription and AI Provider in the sidebar to configure processing.</p>
    <AudioToTranscript />
    <fieldset disabled={busy}>
      <legend>Saved session tools</legend>
      <label>Meeting <select value={id} onChange={e => setId(e.target.value)}><option value="">Choose a meeting</option>
        {overview?.meetings?.map(m => <option key={m.id} value={m.id}>{m.title}</option>)}</select></label>
      <button onClick={() => { void refresh().catch(e => setError(String(e))); if (id) void run({ type: 'detail', id }) }}>Refresh sessions</button>
      <section className="panel"><h2>Live bookmarks</h2>
        <p>Press Ctrl+Alt+B during recording, or use the tray menu. Paused and stopped sessions cannot add moments.</p>
        <button onClick={() => void run({ type: 'bookmark' })}>Bookmark current recording</button>
        {!detail?.bookmarks?.length && <p>No bookmarks for the selected meeting.</p>}
        <ul>{detail?.bookmarks?.map(b => <li key={b.id}>
          <button onClick={() => void run({ type: 'open-passage', id: b.meetingId, atMs: b.atMs })}>{timestamp(b.atMs)} · {b.note}</button>{' '}
          <button aria-label={'Remove bookmark at ' + timestamp(b.atMs)} onClick={() => void run({ type: 'remove-bookmark', id: b.id })}>Remove</button>
          <p>{b.status==='pending'?'Waiting for transcription of this moment…':b.preview??'No speech at this exact moment.'}</p>
        </li>)}</ul>
      </section>
      <section className="panel"><h2>Mock CRM</h2><p>Local demo only. Review the generated notes before sending. Audio and transcript are excluded.</p>
        <form onSubmit={e => submit(e, { type: 'crm', id, endpoint, recordId })}>
          <label>Local endpoint<input type="url" required value={endpoint} onChange={e => setEndpoint(e.target.value)} /></label>
          <label>CRM record<input required maxLength={120} value={recordId} onChange={e => setRecordId(e.target.value)} /></label>
          <button disabled={!id}>Review and send</button>
        </form>
        <p>Last attempt per record and endpoint. Stale means saved notes changed after sending.</p>
        <ul>{detail?.crm?.map((c,i) => <li key={i}>{c.recordId} · {c.status}{c.sentAt ? ' · ' + new Date(c.sentAt).toLocaleString() : ''}</li>)}</ul>
      </section>
      <section className="panel"><h2>Remote speaker clustering</h2>
        <p>Runs locally on saved system audio using optional Sherpa ONNX models. Labels are estimates, not identities. Mixed passages retain Remote.</p>
        <button disabled={!id} onClick={() => void run({ type: 'cluster', id })}>Cluster selected meeting</button>
      </section>
      <SalesforceSettings meetingId={id}/>
      <section className="panel"><h2>Meeting detection</h2><SettingStatus name="meeting-detection" />
        <label className="check"><input type="checkbox" checked={overview?.detecting ?? false} onChange={e => void run({ type: 'detect', enabled: e.target.checked })} />Offer recording when a meeting is detected</label>
        <p>Zoom/Teams use call-window hints. Chrome, Edge and Firefox meeting tabs require accessible Leave and microphone controls. Inaccessible, localized or background browser calls may be missed. Manual Start remains available; consent is always required.</p>
      </section>
      <section className="panel"><h2>Encrypted local storage</h2><SettingStatus name="encryption" /><p>{overview?.encryption ?? 'Checking Windows EFS…'}</p>
        <p>EFS requires a supported Windows edition and NTFS volume. Back up your encryption certificate with cipher /x. Custom recording folders and exports are outside the profile’s protection.</p>
        <button onClick={() => void run({ type: 'encryption' })}>Enable EFS on next launch</button>
      </section>

    </fieldset>
  </section>
}
