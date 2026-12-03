import { useEffect, useState } from 'react'
import type { Phase5Result } from '../../../shared/phase5'
import { LoadingSpinner, useModuleLoading } from './Loading'

export function SpeechConnectionSettings({onModeChange}: {onModeChange?(mode:'online'|'offline'):void} = {}) {
  const [connection, setConnection] = useState<Phase5Result['speechConnection']>()
  const [key, setKey] = useState('')
  const [clearKey, setClearKey] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  useModuleLoading(!connection && !error, 'Loading transcription mode…')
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
  return <section className="panel"><h2>Online / Offline speech</h2>
    <p>Offline uses your downloaded speech models. Online uses Deepgram and automatically falls back to multilingual Base if cloud speech fails. Base must already be installed; its warm-up is shown while audio stays saved locally. Notes have a separate provider.</p>
    {connection && <p>Active: {connection.activeMode === 'online' ? 'Online · Deepgram Nova-3' : 'Offline'} · Deepgram key: {connection.apiKeyConfigured ? 'Saved securely' : 'Not configured'}</p>}
    {error && <p className="error" role="alert">{error}</p>}{message && <p className="notice" role="status">{message}</p>}
    <form onSubmit={async event => {
      event.preventDefault(); if (!connection || busy) return
      setBusy(true); setError(''); setMessage('')
      try {
        const result = await window.vinxaPhase5.request({ type: 'speech-connection', value: {
          mode: connection.mode, ...(key.trim() ? { apiKey: key.trim() } : {}), clearApiKey: clearKey
        } })
        setConnection(result.speechConnection); setKey(''); setClearKey(false); setMessage(result.message)
      } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not save speech mode.') }
      finally { setBusy(false) }
    }}><fieldset disabled={!connection || busy}>
      <label>Speech mode<select value={connection?.mode ?? 'offline'} onChange={event => {const mode=event.target.value as 'offline'|'online';setConnection(value => value && ({ ...value, mode }));onModeChange?.(mode)}}>
        <option value="offline">Offline — local models</option><option value="online">Online — Deepgram Nova-3</option>
      </select></label>
      {connection?.mode === 'online' && <><label>Deepgram API key<input type="password" autoComplete="off" maxLength={512} value={key} disabled={clearKey} placeholder="Enter to replace; leave blank to keep saved key" onChange={event => setKey(event.target.value)} /></label>
      <button type="button" disabled={busy} onClick={() => void openKeyPage()}>Get a Deepgram API key</button></>}
      <label className="check"><input type="checkbox" checked={clearKey} onChange={event => { setClearKey(event.target.checked); setKey('') }} />Remove saved Deepgram key</label>
      <p>Requires an internet connection and Deepgram account credit. API keys are encrypted with Windows secure storage and never returned to this form. Save, then Quit from the tray and reopen to switch modes.</p>
      <button type="submit" className="primary" aria-busy={busy}>{busy && <LoadingSpinner />}{busy ? 'Working…' : 'Save speech mode'}</button>
    </fieldset></form>
  </section>
}
