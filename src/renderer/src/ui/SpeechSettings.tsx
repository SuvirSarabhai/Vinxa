import { SettingStatus, useAppliedSetting } from './SettingStatus'
import { SpeechConnectionSettings } from './SpeechConnectionSettings'
import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import type { Phase5Result } from '../../../shared/phase5'
import { selectSpeechLanguage, selectSpeechModel } from './speech-selection'
import { LoadingSpinner, useModuleLoading } from './Loading'

/** Transcription page; notes language is configured independently. */
export function SpeechSettings() {
  const [overview, setOverview] = useState<Phase5Result | null>(null)
  const [mode,setMode] = useState<'online'|'offline'>('offline')
  const [speech, setSpeech] = useState({ twoStage: true, language: 'en' as 'hinglish'|'auto'|'en'|'hi', model: 'base.en' as 'tiny.en'|'base.en'|'base'|'small'|'large-v3', hotwords: '', vadThreshold: .5, vadRelease: .35 })
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  useModuleLoading(!loaded && !error, 'Loading speech configuration…')
  const refreshRuntime = async () => { setOverview(await window.vinxaPhase5.request({ type: 'overview' })) }
  useAppliedSetting('speech', refreshRuntime)
  useAppliedSetting('speech-connection', refreshRuntime)
  useEffect(() => {
    let active = true
    void window.vinxaPhase5.request({ type: 'overview' }).then(value => {
      if (!active) return
      if (!value.speech) throw new Error('Speech settings were not returned.')
      setOverview(value); setSpeech(value.speech); setLoaded(true)
    }).catch(reason => { if (active) setError(String(reason)) })
    return () => { active = false }
  }, [])
  async function save(event: FormEvent) {
    event.preventDefault()
    if (!loaded || busy) return
    setBusy(true); setError(''); setMessage('')
    try {
      const result = await window.vinxaPhase5.request({ type: 'speech', value: speech })
      setMessage(result.message)
      if (result.speech) setSpeech(result.speech)
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Speech settings could not be saved.') }
    finally { setBusy(false) }
  }
  return <div className="speech-settings">
    <SpeechConnectionSettings onModeChange={setMode} />
    {error && <p role="alert" className="error">{error}</p>}
    {message && <p role="status" className="notice">{message}</p>}
    <section className="panel"><h2>Speech configuration</h2><SettingStatus name="speech" /><p>Language and hotwords also apply to Deepgram; model, VAD and two-model choices apply only to Offline mode.</p><p>Applies now while idle, or after this recording. For English/Hindi speech, choose Hinglish with a multilingual model. Large-v3 needs substantially more CPU time for live captions. Offline Hinglish limits language detection to English and Hindi. Online Hinglish provides English/Hindi hints to Deepgram; these bias detection but do not strictly exclude other languages. Auto considers all supported languages. Recognition and script can still be imperfect. Battery power can reduce CPU throughput.</p>
        {overview?.speechRuntime && <details><summary>Active speech settings</summary>
          <p>{overview.speechRuntime.model} · {overview.speechRuntime.language} · {overview.speechRuntime.ready ? 'Ready' : 'Not ready'}</p>
          {overview.speechRuntime.twoStage && <p>Two-model mode: base live → small after Stop → notes. Follow refinement in Library.</p>}
          {overview.speechRuntime.twoStage && <p>Live chunks are normally 1–2 seconds. Waiting adjacent chunks may share a decode of up to 4 seconds to retain more speech.</p>}
          {!overview.speechRuntime.twoStage && <p>Automatic small refinement is off. The selected model runs live; choose two-model mode below to enable refinement for future recordings.</p>}
          <p>Hotwords: {overview.speechRuntime.hotwords || 'None'}</p>
          {overview.speechRuntime.encoderContextSeconds && <p>Live encoder context: {overview.speechRuntime.encoderContextSeconds}s minimum; expands to retain all audio.</p>}
          <p>CPU threads: {overview.speechRuntime.cpuThreads} · Beam size: {overview.speechRuntime.beamSize} · Update interval: {overview.speechRuntime.intervalSeconds}s · Window: {overview.speechRuntime.windowSeconds}s · VAD: {overview.speechRuntime.vadThreshold}/{overview.speechRuntime.vadRelease}</p>
          <p>These are the current engine settings. Changes are prepared between recordings. The current recording keeps its active settings. PowerShell overrides apply at launch.</p>
        </details>}
        <form onSubmit={save}><fieldset disabled={!loaded || busy}>
          {mode === 'offline' && <><label className="check"><input type="checkbox" checked={speech.twoStage} onChange={e => setSpeech({ ...speech, twoStage: e.target.checked })} />Use base live and small after Stop</label>
          <p>Small refines saved audio before notes. Language and hotwords apply to both stages. When this is off, automatic refinement is disabled.</p>
          <label>Single-model choice<select disabled={speech.twoStage} value={speech.model} onChange={e => setSpeech(current=>selectSpeechModel(current,e.target.value as typeof current.model))}>
            <option value="tiny.en">tiny.en (English only)</option><option value="base.en">base.en (English only)</option><option value="base">base (multilingual, lighter)</option><option value="small">small (multilingual, heavier)</option><option value="large-v3">large-v3 (multilingual, slowest on CPU)</option></select></label></>}
          <label>Language<select value={speech.language} onChange={e => setSpeech(current=>selectSpeechLanguage(current,e.target.value as typeof current.language))}><option value="hinglish">Hinglish (English + Hindi only)</option><option value="auto">Auto (all supported languages)</option><option value="en">English (fixed)</option><option value="hi">Hindi (fixed)</option></select></label>
          <label>Hotwords<input type="text" maxLength={200} value={speech.hotwords} placeholder="Navya, Devansh, Aniket" onChange={e => setSpeech({ ...speech, hotwords: e.target.value })} /></label>
          <p>Optional names or terms, up to 200 characters. Hints can help spelling but do not guarantee recognition or lower delay.</p>
          {mode === 'offline' && <><label>VAD onset<input type="number" min="0.1" max="0.95" step="0.05" value={speech.vadThreshold} onChange={e => setSpeech({ ...speech, vadThreshold: Number(e.target.value) })} /></label>
          <label>VAD release<input type="number" min="0.05" max="0.9" step="0.05" value={speech.vadRelease} onChange={e => setSpeech({ ...speech, vadRelease: Number(e.target.value) })} /></label></>}
          <button className="primary" type="submit" aria-busy={busy}>{busy && <LoadingSpinner />}{busy ? 'Saving…' : 'Save speech configuration'}</button>
        </fieldset></form>
      </section>
  </div>
}
