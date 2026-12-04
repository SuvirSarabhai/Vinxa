import { useEffect, useState } from 'react'
import type { RecordingConfig } from '../../../shared/contracts'
import type { MeetingAudioDiscovery } from '../../../shared/meeting-audio'

export function BrowserTabConnection() {
  const [browser, setBrowser] = useState<'chrome'|'brave'|'edge'>('chrome')
  const [busy, setBusy] = useState(false), [message, setMessage] = useState('')
  async function open() {
    setBusy(true); setMessage('')
    try { await window.vinxaPhase2.openTabBrowser(browser); setMessage('Browser opened. Start recording in Vinxa, then choose your tab in the browser.') }
    catch (error) { setMessage(error instanceof Error ? error.message : 'The browser could not open. Try again.') }
    finally { setBusy(false) }
  }
  return <section className="panel"><h3>One browser tab</h3>
    <label>Browser<select aria-label="Tab recording browser" value={browser} disabled={busy} onChange={event => setBrowser(event.target.value as typeof browser)}>
      <option value="chrome">Chrome</option><option value="brave">Brave</option><option value="edge">Microsoft Edge</option>
    </select></label>
    <button type="button" disabled={busy} onClick={() => void open()}>{busy ? 'Opening...' : 'Open browser'}</button>
    <p>Choose a tab in your browser and enable Share tab audio. Connection is automatic.</p>
    {message && <p role="status">{message}</p>}
  </section>
}

export function MeetingAudioPicker({ config, change, busy, ready }: {
  config: RecordingConfig; change(value: RecordingConfig): void; busy: boolean; ready(value: boolean): void
}) {
  const [discovery, setDiscovery] = useState<MeetingAudioDiscovery>(), [loading, setLoading] = useState(false), [message, setMessage] = useState('')
  async function refresh() {
    setLoading(true)
    try { const value = await window.vinxaPhase2.discoverMeetingAudio(); setDiscovery(value); setMessage(value.reason) }
    catch { setMessage('App discovery failed. All system audio and One browser tab are still available.') }
    finally { setLoading(false) }
  }
  useEffect(() => { void refresh() }, [])
  const mode = config.captureMode ?? 'system'
  const selected = discovery?.candidates.find(item => item.id === config.meetingTargetId)
  useEffect(() => { ready(!config.systemAudioEnabled || mode !== 'meeting' || !!selected && !loading) }, [config.systemAudioEnabled, mode, selected, loading, ready])
  return <fieldset className="audio-options"><legend>Audio to record</legend>
    <label className="field">Capture mode<select aria-label="Capture mode" value={mode} disabled={busy || !config.systemAudioEnabled}
      onChange={event => change({ ...config, captureMode: event.target.value as RecordingConfig['captureMode'], meetingTargetId: null })}>
      <option value="system">All system audio</option><option value="meeting">Selected app</option><option value="tab">One browser tab</option>
    </select></label>
    {mode === 'system' && <p className="notice">Record Windows output, including apps, music and browser tabs. No meeting or browser link is required. You can start while nothing is playing.</p>}
    {mode === 'meeting' && <>
      <label className="field">Capture audio from<select aria-label="Capture audio from" value={config.meetingTargetId ?? ''} disabled={busy || loading || !config.systemAudioEnabled}
        onChange={event => change({ ...config, meetingTargetId: event.target.value || null })}>
        <option value="">Select an open app</option>
        {discovery?.candidates.map(item => <option key={item.id} value={item.id}>{item.label} · {item.title || `PID ${item.pid}`}{item.active ? ' · Playing audio' : ''}</option>)}
      </select></label>
      <button type="button" disabled={busy || loading} onClick={() => void refresh()}>{loading ? 'Refreshing…' : 'Refresh apps'}</button>
      <p>Open Chrome, Brave, Edge, Zoom or Teams normally, then select it here. No call or playing audio is required.</p>
      {selected?.name.match(/chrome|msedge|brave/) && <p className="notice">Selected app captures its process tree, which may include multiple windows and tabs. Choose One browser tab to isolate a tab.</p>}
      {message && <p role="status">{message}</p>}
      <p>If app capture fails, Vinxa can fall back to all system audio and shows a warning.</p>
    </>}
    {mode === 'tab' && <BrowserTabConnection/>}
  </fieldset>
}
