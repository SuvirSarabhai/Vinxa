import { SettingStatus, useAppliedSetting } from './SettingStatus'
import { useEffect, useState } from 'react'
import type { Phase5Result } from '../../../shared/phase5'
import { LoadingSpinner, useModuleLoading } from './Loading'

export function SpeechConnectionSettings({onModeChange}: {onModeChange?(mode:'online'|'offline'):void} = {}) {
  const [connection, setConnection] = useState<Phase5Result['speechConnection']>()
  const [key, setKey] = useState('')
  const [confirmCloud, setConfirmCloud] = useState(false)
  const [clearKey, setClearKey] = useState(false)
  const [editingKey, setEditingKey] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  useModuleLoading(!connection && !error, 'Loading transcription mode…')
  useAppliedSetting('speech-connection', async () => { const value=(await window.vinxaPhase5.request({ type: 'overview' })).speechConnection;setConnection(value);if(value)onModeChange?.(value.mode) })
  useEffect(() => {
    let mounted = true
    void window.vinxaPhase5.request({ type: 'overview' }).then(result => {
      if (mounted) {setConnection(result.speechConnection);if(result.speechConnection)onModeChange?.(result.speechConnection.mode)}
    }).catch(reason => { if (mounted) setError(String(reason)) })
    return () => { mounted = false }
  }, [])
  async function openKeyPage(): Promise<void> {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const result = await window.vinxaPhase5.request({ type: 'deepgram-key-page' })
      setMessage(result.message)
    } catch {
      setError('Could not open Deepgram. Visit console.deepgram.com in your browser.')
    } finally {
      setBusy(false)
    }
  }
  return <section className="panel"><h2>Online / Offline speech</h2><SettingStatus quiet name="speech-connection" />
    <p className="muted">Offline runs on this device. Online sends selected audio to Deepgram.</p>
    {connection && <p className="settings-readout">Active mode: <strong>{connection.activeMode === 'online' ? 'Online · Deepgram Nova-3' : 'Offline'}</strong></p>}
    {error && <p className="error" role="alert">{error}</p>}{message && <p className="notice" role="status">{message}</p>}
    <form onSubmit={async event => {
      event.preventDefault(); if (!connection || busy) return
      setBusy(true); setError(''); setMessage('')
      try {
        const result = await window.vinxaPhase5.request({ type: 'speech-connection', value: {
          mode: connection.mode, ...(key.trim() ? { apiKey: key.trim() } : {}), clearApiKey: clearKey, confirmCloud
        } })
        setConnection(result.speechConnection); setKey(''); setEditingKey(false); setClearKey(false); setConfirmCloud(false); setMessage(result.message)
        if(result.speechConnection)onModeChange?.(result.speechConnection.mode)
      } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not save speech mode.') }
      finally { setBusy(false) }
    }}><fieldset disabled={!connection || busy}>
      <label>Speech mode<select aria-label="Speech mode" value={connection?.mode ?? 'offline'} onChange={event => {const mode=event.target.value as 'offline'|'online';setConnection(value => value && ({ ...value, mode }));setConfirmCloud(false);setClearKey(false);setKey('');setEditingKey(false);onModeChange?.(mode)}}>
        <option value="offline">Offline — local models</option><option value="online">Online — Deepgram Nova-3</option>
      </select></label>
      {(connection?.mode==='online'||connection?.apiKeyConfigured)&&<div className="credential-card"><div><strong>Deepgram API key</strong><p className="field-help">{clearKey?'Removal pending — save to remove the key and use Offline mode.':connection?.apiKeyConfigured?'Configured · saved key hidden':'No key configured'}</p></div>
        <div className="form-actions">{connection?.apiKeyConfigured&&!editingKey&&!clearKey&&<><button type="button" onClick={()=>setEditingKey(true)}>Replace API key</button><button type="button" onClick={()=>{setClearKey(true);setKey('');setEditingKey(false);setConnection(value=>value&&({...value,mode:'offline'}));onModeChange?.('offline')}}>Remove API key</button></>}
        {connection?.mode==='online'&&<button type="button" onClick={()=>void openKeyPage()}>Get a Deepgram API key</button>}</div>
        {(editingKey||!connection?.apiKeyConfigured&&connection?.mode==='online')&&<><label>New Deepgram API key<input type="password" autoComplete="off" spellCheck={false} maxLength={512} value={key} placeholder="Paste a new API key" onChange={event=>setKey(event.target.value)}/></label>{editingKey&&<button type="button" onClick={()=>{setEditingKey(false);setKey('')}}>Cancel replacement</button>}</>}
        {clearKey&&<button type="button" onClick={()=>setClearKey(false)}>Keep saved key</button>}
      </div>}
      {connection?.mode==='online'&&<p className="field-help">Requires internet and Deepgram credit. Keys use Windows secure storage and are never loaded into this form.</p>}
      {connection?.mode === 'online' && <label className="check"><input type="checkbox" checked={confirmCloud} onChange={event => setConfirmCloud(event.target.checked)} />Allow a cloud connection check to Deepgram without meeting audio, and use Online speech for future recordings.</label>}
      <button type="submit" disabled={connection?.mode === 'online' && !confirmCloud} className="primary" aria-busy={busy}>{busy && <LoadingSpinner />}{busy ? 'Saving…' : 'Save speech mode'}</button>
      <details className="settings-details"><summary>Offline fallback and privacy</summary><p>If cloud speech fails, Vinxa attempts an installed multilingual Base model. Warming can leave caption gaps; original audio stays saved. Base must already be installed. Notes use their separately selected provider.</p></details>
    </fieldset></form>
  </section>
}
