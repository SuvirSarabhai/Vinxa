import { SettingStatus, useAppliedSetting } from './SettingStatus'
import { SpeechConnectionSettings } from './SpeechConnectionSettings'
import { SpeechModelLibrary } from './SpeechModelLibrary'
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
  const installed = (id:string) => overview?.speechModels?.some(model=>model.id===id&&model.installed) ?? false
  const models = [
    {id:'tiny.en',name:'Tiny English',description:'English only · lighter local model'},
    {id:'base.en',name:'Base English',description:'English only'},
    {id:'base',name:'Base multilingual',description:'English, Hindi and other supported languages'},
    {id:'small',name:'Small multilingual',description:'More local processing than Base'},
    {id:'large-v3',name:'Large v3',description:'Substantially heavier on a CPU laptop'}
  ] as const
  return <div className="speech-settings">
    <SpeechConnectionSettings onModeChange={setMode} />
    <SpeechModelLibrary onModelsChange={speechModels=>setOverview(previous=>previous?{...previous,speechModels}:previous)}/>
    <section className="panel"><h2>Recognition preferences</h2>
      <p className="muted">Changes apply while idle or after the current recording.</p><SettingStatus quiet name="speech" />
      {error && <p role="alert" className="error">{error}</p>}
      {message && <p role="status" className="notice">{message}</p>}
      <form onSubmit={save}><fieldset disabled={!loaded || busy}>
        {mode==='offline' && <>
          <label className="settings-toggle-row"><span><strong>Refine after recording</strong><small>Use Base for live captions and Small for a reviewable refinement after Stop.</small></span>
            <input type="checkbox" role="switch" aria-label="Use base live and small after Stop" checked={speech.twoStage} onChange={e=>setSpeech({...speech,twoStage:e.target.checked})}/></label>
          {speech.twoStage ? <div className="model-pipeline"><span>Base · live captions <small>{installed('base')?'Installed':'Not installed'}</small></span><span aria-hidden="true">→</span><span>Small · refinement <small>{installed('small')?'Installed':'Not installed'}</small></span></div> :
            <fieldset className="model-choices"><legend>Local transcription model</legend>{models.map(model=><label key={model.id} className={'model-choice '+(speech.model===model.id?'is-selected':'')}>
              <input type="radio" name="local-speech-model" value={model.id} checked={speech.model===model.id} disabled={!installed(model.id)} onChange={()=>setSpeech(current=>selectSpeechModel(current,model.id))}/>
              <span><strong>{model.name}</strong><small>{model.description}</small></span><span className={'model-state '+(installed(model.id)?'is-installed':'')}>{installed(model.id)?'Installed':'Not installed'}</span>
            </label>)}</fieldset>}
          <p className="field-help">Download missing models from the Local model library above, then select one here. Two-stage mode requires both Base multilingual and Small.</p>
        </>}
        <div className="settings-field-grid">
          <label>Language<select value={speech.language} onChange={e=>setSpeech(current=>selectSpeechLanguage(current,e.target.value as typeof current.language))}><option value="hinglish">Hinglish (English + Hindi)</option><option value="auto">Auto</option><option value="en">English</option><option value="hi">Hindi</option></select></label>
          <label>Hotwords<input type="text" maxLength={200} value={speech.hotwords} placeholder="Navya, Devansh, Aniket" onChange={e=>setSpeech({...speech,hotwords:e.target.value})}/></label>
        </div>
        <p className="field-help">Hotwords hint at spelling; recognition is not guaranteed. Hinglish uses English/Hindi language hints. English-only models cannot transcribe Hindi reliably.</p>
        <details className="settings-details"><summary>Advanced speech settings</summary>
          {mode==='offline'&&<div className="settings-field-grid"><label>VAD onset<input type="number" min="0.1" max="0.95" step="0.05" value={speech.vadThreshold} onChange={e=>setSpeech({...speech,vadThreshold:Number(e.target.value)})}/></label>
          <label>VAD release<input type="number" min="0.05" max="0.9" step="0.05" value={speech.vadRelease} onChange={e=>setSpeech({...speech,vadRelease:Number(e.target.value)})}/></label></div>}
          <p className="field-help">VAD determines when speech starts and ends. Larger models and battery power can increase delay. Online mode uses Deepgram; local model and VAD choices apply only to Offline mode.</p>
          {overview?.speechRuntime&&<div className="settings-readout"><h3>Active speech settings</h3><p>{overview.speechRuntime.model} · {overview.speechRuntime.language} · {overview.speechRuntime.ready?'Ready':'Not ready'}</p>
            <p>CPU threads: {overview.speechRuntime.cpuThreads} · Beam: {overview.speechRuntime.beamSize} · Update: {overview.speechRuntime.intervalSeconds}s · Window: {overview.speechRuntime.windowSeconds}s</p>
            <p className="field-help">The current recording keeps its active settings. Launch-time PowerShell overrides may differ from saved preferences.</p></div>}
        </details>
        <div className="form-actions"><button className="primary" type="submit" aria-busy={busy}>{busy&&<LoadingSpinner/>}{busy?'Saving…':'Save speech configuration'}</button></div>
      </fieldset></form>
    </section>
  </div>
}
