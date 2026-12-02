import { useEffect, useState } from 'react'
import { notesSettingsSchema } from '../../../shared/meetings'
import type { NotesSettings as Settings } from '../../../shared/meetings'
export function NotesSettings() {
  const [settings, setSettings] = useState<Settings>(notesSettingsSchema.parse({}))
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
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
    <h2>Meeting notes</h2>
    <p className="muted">Configure note language and generation limits. Provider selection is in AI Provider above.</p>
    <form onSubmit={event => {
      event.preventDefault(); setBusy(true); setError(''); setNotice('')
      void window.vinxaMeetings.saveSettings(settings).then(value => {
        const { apiKeyConfigured, ...saved } = value
        setSettings(saved); setNotice('Notes settings saved.')
      }).catch(error => setError(error instanceof Error ? error.message : 'Settings could not be saved.')).finally(() => setBusy(false))
    }}>
      <label className="field">Speech model size<select value={settings.speechModel} disabled={!loaded || busy}
        onChange={event => setSettings({ ...settings, speechModel: notesSettingsSchema.shape.speechModel.parse(event.target.value) })}>
        <option value="default">Startup default</option><option value="tiny.en">Tiny English</option>
        <option value="base.en">Base English</option><option value="base">Base multilingual (lighter)</option><option value="small">Small multilingual</option>
      </select></label>
      <p className="field-help">Select an installed speech model. Save, then quit Vinxa from the tray and reopen it to apply.</p>
      <label className="field">Notes language<select aria-label="Notes language" value={settings.notesLanguage} disabled={!loaded || busy}
        onChange={event => setSettings({...settings, notesLanguage: notesSettingsSchema.shape.notesLanguage.parse(event.target.value)})}>
        <option value="en">English</option><option value="hi">Hindi</option><option value="original">Original meeting language</option>
      </select></label>
      <p className="field-help">Names, technical terms and quoted phrases are kept as spoken.</p>
      <label className="field">Transcript characters per chunk<input type="number" min={1000} max={24000} value={settings.chunkCharacters}
        onChange={event => setSettings({ ...settings, chunkCharacters: Number(event.target.value) })} /></label>
      <label className="field">Provider timeout in seconds<input type="number" min={10} max={600} value={settings.timeoutSeconds}
        onChange={event => setSettings({ ...settings, timeoutSeconds: Number(event.target.value) })} /></label>
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="success" role="status">{notice}</p>}
      <button className="primary" disabled={!loaded || busy}>{busy ? 'Saving…' : 'Save notes settings'}</button>
    </form>
  </section>
}
