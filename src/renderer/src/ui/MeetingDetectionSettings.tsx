import { useEffect, useRef, useState } from 'react'
import { LoadingSpinner } from './Loading'
import { SettingStatus, useAppliedSetting } from './SettingStatus'

export function MeetingDetectionSettings({ demo = false }: { demo?: boolean }) {
  const [enabled, setEnabled] = useState(false), [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const version = useRef(0), applying = useRef(false)
  useAppliedSetting('meeting-detection', async () => {
    if (demo || applying.current) return
    const revision = version.current
    const value = await window.vinxaPhase5.request({ type: 'overview' })
    if (revision === version.current && !applying.current) setEnabled(Boolean(value.detecting))
  })
  useEffect(() => {
    let active = true
    if (!demo) void window.vinxaPhase5.request({ type: 'overview' }).then(value => {
      if (active) { setEnabled(Boolean(value.detecting)); setLoaded(true) }
    }).catch(() => { if (active) setError('Meeting detection settings could not be loaded. Reopen Settings to retry.') })
    return () => { active = false }
  }, [demo])
  return <section className="panel" aria-labelledby="meeting-detection-heading">
    <h2 id="meeting-detection-heading">Meeting detection hints</h2>
    <p className="muted">Get a reminder to record when Vinxa notices a possible meeting.</p>
    <label className="settings-toggle-row"><span><strong>Offer to record</strong><small>A reminder opens the consent flow. Recording never starts automatically.</small></span>
      <input type="checkbox" role="switch" aria-label="Offer to record when a meeting is detected" checked={enabled} disabled={demo || !loaded || busy}
        onChange={async event => {
          if(applying.current)return
          applying.current=true; version.current++
          const next = event.target.checked
          const previous=enabled
          setEnabled(next); setBusy(true); setError('')
          try { const value = await window.vinxaPhase5.request({ type: 'detect', enabled: next }); setEnabled(Boolean(value.detecting)) }
          catch { setEnabled(previous);setError('The setting could not be applied. Your previous preference is unchanged.') }
          finally { applying.current=false; setBusy(false) }
        }} /></label>
    {busy && <p className="loading-indicator" role="status"><LoadingSpinner />Applying preference…</p>}
    {demo ? <p className="field-help">Meeting detection is available in a real recording profile.</p> : <SettingStatus quiet name="meeting-detection" />}
    {error && <p className="error" role="alert">{error}</p>}
    <details className="settings-details"><summary>How hints work</summary><p>Zoom and Teams use call-window hints. Browser meetings need accessible in-call controls. Inaccessible, localized or background windows may be missed. You can always start a recording manually.</p></details>
  </section>
}
