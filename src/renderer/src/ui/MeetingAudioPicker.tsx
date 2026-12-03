import { useCallback, useEffect, useState } from 'react'
import type { RecordingConfig } from '../../../shared/contracts'
import type { MeetingAudioDiscovery } from '../../../shared/meeting-audio'
import { LoadingIndicator } from './Loading'

export function MeetingAudioPicker({ config, change, busy, ready }: {
  config: RecordingConfig; change(value: RecordingConfig): void; busy: boolean; ready(value: boolean): void
}) {
  const [discovery, setDiscovery] = useState<MeetingAudioDiscovery>()
  const [message, setMessage] = useState('Checking meeting capture availability…')
  const [loading, setLoading] = useState(false)
  const [link, setLink] = useState('')
  const [browser, setBrowser] = useState<'chrome' | 'edge'>('chrome')
  const refresh = useCallback(async (): Promise<void> => {
    setLoading(true)
    try {
      const value = await window.vinxaPhase2.discoverMeetingAudio()
      setDiscovery(value); setMessage(value.reason)
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Meeting app detection failed. Refresh or choose All system audio.') }
    finally { setLoading(false) }
  }, [])
  useEffect(() => { void refresh() }, [refresh])
  useEffect(() => {
    if (!discovery) return
    if (!discovery.supported) {
      if (config.captureMode !== 'system') change({ ...config, captureMode: 'system', meetingTargetId: null })
      return
    }
    if (config.meetingTargetId && discovery.candidates.some(item => item.id === config.meetingTargetId)) return
    const active = discovery.candidates.filter(item => item.active)
    const selected = active.length === 1 ? active[0].id : null
    if (config.meetingTargetId !== selected) change({ ...config, meetingTargetId: selected })
  }, [discovery, config, change])
  const selected = discovery?.candidates.find(item => item.id === config.meetingTargetId)
  const valid = !config.systemAudioEnabled || config.captureMode === 'system' || !!selected
  useEffect(() => ready(valid && (!loading || config.captureMode === 'system')), [valid, loading, ready, config.captureMode])
  async function launch(): Promise<void> {
    setLoading(true)
    try {
      const target = await window.vinxaPhase2.launchMeetingBrowser(browser, link)
      setDiscovery(previous => ({ supported: true, reason: '', candidates: [...(previous?.candidates.filter(item => item.id !== target.id) ?? []), target] }))
      change({ ...config, captureMode: 'meeting', meetingTargetId: target.id })
      setMessage('A separate browser process was found. Join the call there, then confirm recording below.')
    } catch (error) { setMessage(error instanceof Error ? error.message : 'The meeting browser could not launch.') }
    finally { setLoading(false) }
  }
  return <fieldset className="audio-options">
    {loading && <LoadingIndicator label="Checking meeting audio sources…" />}
    <legend>Meeting audio</legend>
    <label className="field">Capture mode
      <select aria-label="Capture mode" value={config.captureMode ?? 'meeting'} disabled={busy || loading || !config.systemAudioEnabled}
        onChange={event => change({ ...config, captureMode: event.target.value as 'meeting' | 'system' })}>
        <option value="meeting" disabled={!discovery?.supported}>Meeting app only</option>
        <option value="system">All system audio</option>
      </select>
    </label>
    {message && <p className="field-help" role="status">{message}</p>}
    {config.captureMode !== 'system' && <>
      <label className="field">Capture audio from:
        <select aria-label="Capture audio from" value={config.meetingTargetId ?? ''} disabled={busy || loading || !config.systemAudioEnabled}
          onChange={event => change({ ...config, meetingTargetId: event.target.value || null })}>
          <option value="">Select a meeting app</option>
          {discovery?.candidates.map(item => <option key={item.id} value={item.id}>{item.label} · {item.title || `PID ${item.pid}`}{item.active ? ' · Audio session active' : ''}</option>)}
        </select>
      </label>
      <button type="button" disabled={busy || loading} onClick={() => void refresh()}>Refresh meeting apps</button>
      {!selected && <p className="field-help">Open Teams or Zoom, or a browser window titled Meet, Teams, or Zoom. Select an app before recording. An active audio session is a hint, not proof of a call.</p>}
      {selected?.name.match(/chrome|msedge/) && <p className="notice" role="alert">
        {selected.dedicated ? 'This Vinxa browser profile is separate from your normal browser. Every tab in this profile may be captured. Keep only the meeting open.'
          : 'Other tabs in your normal browser profile may be included in the recording. Use a Vinxa browser profile to separate the meeting from your normal tabs.'}
      </p>}
      <label className="field">Open meeting in a separate Vinxa browser profile
        <input aria-label="Meeting link" type="url" value={link} placeholder="https://meet.google.com/…" disabled={busy || loading}
          onChange={event => setLink(event.target.value)} />
      </label>
      <label className="field">Browser
        <select aria-label="Meeting browser" value={browser} disabled={busy || loading} onChange={event => setBrowser(event.target.value as 'chrome' | 'edge')}>
          <option value="chrome">Chrome</option><option value="edge">Edge</option>
        </select>
      </label>
      <button type="button" disabled={busy || loading || !link || !discovery?.supported} onClick={() => void launch()}>
        {loading ? 'Checking…' : 'Open meeting link'}
      </button>
      <p className="field-help">The meeting opens in your installed browser. No audio is captured until you confirm recording. A second tab opened in the same profile is also part of its process tree.</p>
    </>}
    {config.captureMode === 'system' && <p className="notice">All system audio includes other apps, music, and browser tabs. This is also the automatic fallback if meeting capture fails.</p>}
    <p className="field-help">Videos and other audio played inside the selected meeting app are included. If meeting capture fails after retries, Vinxa switches to all system audio and shows a warning.</p>
  </fieldset>
}
