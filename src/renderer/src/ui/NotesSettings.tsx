import { LoadingSpinner, useModuleLoading } from './Loading'
import { SettingStatus } from './SettingStatus'
import { useEffect, useState } from 'react'
import { notesSettingsSchema } from '../../../shared/meetings'
import type { NotesSettings as Settings } from '../../../shared/meetings'
export function NotesSettings() {
  const [settings, setSettings] = useState<Settings>(notesSettingsSchema.parse({}))
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  useModuleLoading(!loaded && !error, 'Loading notes settings…')
  useEffect(() => {
    let active = true
    void window.vinxaMeetings.settings().then(value => {
      if (active) {
        const { apiKeyConfigured, ...saved } = value
        setSettings(saved); setLoaded(true)
      }
    }).catch(() => { if (active) setError('Notes settings could not be loaded.') })
    return () => { active = false }
  }, [])
  return <section className="panel notes-settings">
    <h2>Meeting notes</h2><SettingStatus quiet name="notes" />
    <p className="muted">Configure generation limits. Uses the provider selected above.</p>
    <form onSubmit={event => {
      event.preventDefault(); setBusy(true); setError(''); setNotice('')
      void window.vinxaMeetings.saveSettings(settings).then(value => {
        const { apiKeyConfigured, ...saved } = value
        setSettings(saved); setNotice('Notes settings saved.')
      }).catch(error => setError(error instanceof Error ? error.message : 'Settings could not be saved.')).finally(() => setBusy(false))
    }}>
      <p className="field-help">Meeting records are generated in English. Names, figures and technical terms retain their spoken wording. Transcription language is configured in the Transcription tab.</p>
      <details className="settings-details"><summary>Advanced generation limits</summary><div className="settings-field-grid">
      <label className="field">Transcript characters per chunk<input type="number" min={1000} max={24000} value={settings.chunkCharacters}
        onChange={event => setSettings({ ...settings, chunkCharacters: Number(event.target.value) })} /></label>
      <label className="field">Provider timeout in seconds<input type="number" min={10} max={600} value={settings.timeoutSeconds}
        onChange={event => setSettings({ ...settings, timeoutSeconds: Number(event.target.value) })} /></label>
      </div></details>
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="success" role="status">{notice}</p>}
      <button className="primary" disabled={!loaded || busy} aria-busy={busy}>{busy && <LoadingSpinner />}{busy ? 'Saving…' : 'Save notes settings'}</button>
    </form>
  </section>
}
