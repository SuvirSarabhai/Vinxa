import { LoadingIndicator } from './Loading'
import { useEffect, useRef, useState } from 'react'
import { aiProviderLabels } from '../../../shared/ai-provider'
import type { AIProviderView } from '../../../shared/ai-provider'
import type { FormEvent } from 'react'
import type { RecordingConfig } from '../../../shared/contracts'
import type { Phase2Snapshot } from '../../../shared/phase2'
import { recordingConsentTitle, recordingConsentBody } from '../../../shared/phase2'
import { Icon } from './Icon'
import { ModeBadge } from './SessionWidgets'
import type { CommandHandler } from './session'
import { MeetingAudioPicker } from './MeetingAudioPicker'
import { MicrophoneControl, MicrophoneDisclosure } from './MicrophoneControl'
import { microphoneMuteDisclosure } from '../../../shared/microphone'

export function Setup({
  snapshot,
  command,
  busy,
  error
}: {
  snapshot: Phase2Snapshot
  command: CommandHandler
  busy: boolean
  error: string
}) {
  const [config, setConfig] = useState<RecordingConfig>({ ...snapshot.config, captureMode: snapshot.config.captureMode ?? 'system' })
  const [meetingReady, setMeetingReady] = useState(false)
  const [consent, setConsent] = useState(false)
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [discovering, setDiscovering] = useState(false)
  const refreshDevices = useRef<() => Promise<void>>(async () => {})
  const [deviceMessage, setDeviceMessage] = useState(
    'Checking available microphones…'
  )
  const [copied, setCopied] = useState(false)
  const dialog = useRef<HTMLElement>(null), cancelButton = useRef<HTMLButtonElement>(null)
  const [provider, setProvider] = useState<AIProviderView | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [consentError, setConsentError] = useState('')
  useEffect(() => {
    cancelButton.current?.focus({ preventScroll: true })
    let active = true
    void window.vinxaMeetings?.aiProvider?.({ type: 'view' }).then(result => { if (active) setProvider(result.view) }).catch(() => undefined)
    return () => { active = false }
  }, [])
  useEffect(() => {
    let cancelled = false
    const media = navigator.mediaDevices
    async function refresh(): Promise<void> {
      if (!cancelled) setDiscovering(true)
      if (!media?.enumerateDevices) {
        setDeviceMessage('Device discovery is unavailable. Use System default.')
        setDiscovering(false)
        return
      }
      try {
        const available = await media.enumerateDevices()
        if (!cancelled) {
          const microphones = available.filter(device => device.kind === 'audioinput' && device.deviceId && device.deviceId !== 'default')
          setDevices(microphones)
          setDeviceMessage(microphones.length ? 'Choose your laptop, headset, USB or other connected microphone. Discovery does not record audio.' : 'No other microphones found. Connect a microphone and refresh. Check Windows microphone access if it stays missing.')
        }
      } catch {
        if (!cancelled) setDeviceMessage('Device names are unavailable. Use System default.')
      } finally { if (!cancelled) setDiscovering(false) }
    }
    refreshDevices.current = refresh
    void refresh()
    media?.addEventListener('devicechange', refresh)
    return () => {
      cancelled = true
      media?.removeEventListener('devicechange', refresh)
    }
  }, [])
  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (submitting || !consent || !(snapshot.mode === 'demo' || !config.systemAudioEnabled || meetingReady)) return
    setConsentError(''); setSubmitting(true)
    try {
      const grant = await window.vinxaPhase2.acknowledgeConsent(config)
      if (!grant) { setConsent(false); return }
      await command({ type: 'confirm', config, consent: true, consentToken: grant.token })
    } catch { setConsentError('Consent could not be confirmed. Please try again.') }
    finally { setSubmitting(false) }
  }
  return (
    <div className="consent-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !busy) void command({ type: 'cancel' }) }}>
    <main className="setup-shell" role="dialog" aria-modal="true" aria-labelledby="consent-title" aria-describedby="consent-description" ref={dialog}
      onKeyDown={event => {
        if (event.key === 'Escape' && !busy) { event.preventDefault(); void command({ type: 'cancel' }); return }
        if (event.key !== 'Tab') return
        const controls = [...(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),a[href]') ?? [])]
        const first = controls[0], last = controls.at(-1)
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
      }}>
      <header className="setup-heading">
        <span className="brand-mark">
          <Icon name="wave" />
        </span>
        <span>Vinxa · Setup and consent</span>
        <ModeBadge snapshot={snapshot} />
        <button type="button" className="icon-button" aria-label="Close consent dialog" disabled={busy} onClick={() => void command({ type: 'cancel' })}>×</button>
      </header>
      <div className="setup-content">
        <p className="eyebrow">BEFORE YOU BEGIN</p>
        <h1 id="consent-title">{recordingConsentTitle}</h1>
        {provider && <p className="field-help">Audio sources: {[config.microphoneEnabled && 'microphone', config.systemAudioEnabled && (config.captureMode === 'tab' ? 'one browser tab' : config.captureMode === 'meeting' ? 'selected app audio' : 'all system audio')].filter(Boolean).join(' + ') || 'none'}. Notes: {provider.provider === 'ollama' ? 'processed locally (Ollama)' : 'Cloud: ' + aiProviderLabels[provider.provider]}. {snapshot.mode === 'online' && 'Speech: cloud (Deepgram).'}</p>}
        <p id="consent-description">{recordingConsentBody}</p>
        {snapshot.mode === 'demo' && (
          <p className="notice">
            This demo plays written sample text. No microphone or system audio is captured.
          </p>
        )}
        {error && (
          <p className="error message" role="alert">
            {error}
          </p>
        )}
        {consentError && <p className="error" role="alert">{consentError}</p>}
        <form id="recording-consent-form" onSubmit={event => void submit(event)}>
          {snapshot.microphoneDisclosure && <section className="privacy-notice" role="note"><div>
            <h2>Vinxa Microphone mute</h2><p>{microphoneMuteDisclosure}</p>
            <button type="button" onClick={() => void command({ type: 'ack-mic-disclosure' })}>I understand</button>
          </div></section>}
          <MicrophoneControl snapshot={snapshot} command={command} />
          <MicrophoneDisclosure />
          <label className="field">
            Meeting title
            <input
              required
              maxLength={160}
              value={config.title}
              disabled={busy}
              placeholder="Give this meeting a name"
              onChange={(event) => setConfig({ ...config, title: event.target.value })}
            />
          </label>
          <label className="field">
            Microphone
            <select
              aria-label="Recording microphone"
              value={config.microphoneDeviceId ?? ''}
              disabled={!config.microphoneEnabled || busy}
              onChange={(event) => setConfig({ ...config, microphoneDeviceId: event.target.value || null })}
            >
              <option value="">System default</option>
              {config.microphoneDeviceId && !devices.some(device => device.deviceId === config.microphoneDeviceId) && <option value={config.microphoneDeviceId} disabled>Selected microphone (not connected)</option>}
              {devices.map((device, index) => (
                <option key={device.deviceId} value={device.deviceId}>
                  {device.label || `Microphone ${index + 1}`}
                </option>
              ))}
            </select>
            <small className="field-help">{deviceMessage}</small>
          </label>
          <button type="button" disabled={busy || discovering} onClick={() => void refreshDevices.current()}>{discovering ? 'Checking microphones…' : 'Refresh microphones'}</button>
          <fieldset className="audio-options">
            <label className="field">Microphone use
              <select aria-label="Microphone use" value={config.microphoneMode ?? 'isolated'} disabled={busy || !config.microphoneEnabled}
                onChange={event => setConfig({...config, microphoneMode:event.target.value as 'isolated'|'shared'})}>
                <option value="isolated">{snapshot.mode === 'online' ? 'Only me — one numbered speaker' : 'Only me — label microphone as You'}</option>
                <option value="shared">Shared room — identify microphone speakers</option>
              </select>
            </label>
            <legend>Audio sources</legend>
            <label className="check">
              <input
                type="checkbox"
                checked={config.microphoneEnabled}
                disabled={busy}
                onChange={(event) => setConfig({ ...config, microphoneEnabled: event.target.checked })}
              />
              <Icon name="mic" />
              <span>Include microphone</span>
            <small>Inactive</small>
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={config.systemAudioEnabled}
                disabled={busy}
                onChange={(event) => setConfig({ ...config, systemAudioEnabled: event.target.checked })}
              />
              <Icon name="speaker" />
              <span>Include system audio</span>
              <small>Inactive</small>
            </label>
            <p className="field-help">
              Meters remain inactive until consent is confirmed. All system audio uses Windows default output.
            </p>
          </fieldset>
          {snapshot.mode !== 'demo' && <MeetingAudioPicker config={config} change={setConfig} busy={busy} ready={setMeetingReady} />}
          <div className="announcement-row">
            <div>
              <h2>Let participants know</h2>
              <p className="muted">Copy an announcement to share in your meeting chat.</p>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                if (await command({ type: 'copy-announcement' })) setCopied(true)
              }}
            >
              <Icon name={copied ? 'check' : 'copy'} />
              Copy meeting announcement
            </button>
          </div>
          {copied && (
            <p className="success" role="status">
              Copied. Review the announcement before sharing it.
            </p>
          )}
          <label className="check consent">
            <input
              type="checkbox"
              checked={consent}
              disabled={busy}
              onChange={(event) => setConsent(event.target.checked)}
            />
            <span>I understand and confirm that I have obtained the required consent from the meeting participants.</span>
          </label>
          {!config.microphoneEnabled && !config.systemAudioEnabled && (
            <p className="error" role="alert">
              Select at least one audio source.
            </p>
          )}

        </form>
      </div>
          {busy && <LoadingIndicator label={snapshot.engine.phase === 'warming' ? 'Warming local Base…' : 'Starting the recording…'} />}<div className="form-actions">
            <button ref={cancelButton} type="button" disabled={busy} onClick={() => void command({ type: 'cancel' })}>
              Cancel
            </button>
            <button
              className="primary"
              type="submit" form="recording-consent-form"
              disabled={
                busy || submitting ||
                (!snapshot.engine.ready && !snapshot.engine.captureWhilePreparing) ||
                !consent ||
                (snapshot.mode !== 'demo' && config.systemAudioEnabled && !meetingReady) ||
                !config.title.trim() ||
                (!config.microphoneEnabled && !config.systemAudioEnabled)
              }
            >
              <Icon name="play" />
              {busy ? 'Starting…' : 'Agree and Start Recording'}
            </button>
          </div>
    </main>
    </div>
  )
}
