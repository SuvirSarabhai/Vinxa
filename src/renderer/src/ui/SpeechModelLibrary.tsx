import { useEffect, useRef, useState } from 'react'
import type { Phase5Result } from '../../../shared/phase5'
import { LoadingSpinner } from './Loading'

const models = [
  { id: 'tiny.en', name: 'Tiny English', detail: 'English only · smallest download' },
  { id: 'base.en', name: 'Base English', detail: 'English only · lightweight' },
  { id: 'base', name: 'Base multilingual', detail: 'English, Hindi and other supported languages · live captions' },
  { id: 'small', name: 'Small multilingual', detail: 'More processing required · used for post-recording refinement' },
  { id: 'large-v3', name: 'Whisper large-v3', detail: 'Higher accuracy multilingual transcription · about 3 GB · slower on CPU' },
  { id: 'speaker-diarization', name: 'Speaker diarization', detail: 'Pyannote 3.0 segmentation + CAMPPlus · identifies multiple voices in saved audio locally' }
] as const

export function SpeechModelLibrary({ onModelsChange }: { onModelsChange(models: NonNullable<Phase5Result['speechModels']>): void }) {
  const [state, setState] = useState<Phase5Result | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const callback = useRef(onModelsChange); callback.current = onModelsChange
  useEffect(() => {
    let active = true, timer: ReturnType<typeof setTimeout>
    async function poll() {
      try {
        const result = await window.vinxaPhase5.request({ type: 'speech-model-status' })
        if (active) { setState(result); if (result.speechModels) callback.current(result.speechModels) }
      } catch { if (active) setError('Model availability could not be refreshed. Reopen Settings to retry.') }
      finally { if (active) timer = setTimeout(() => void poll(), 1200) }
    }
    void poll()
    return () => { active = false; clearTimeout(timer) }
  }, [])
  const downloading = state?.modelInstallation?.status === 'downloading'
  async function run(model?: typeof models[number]['id']) {
    setBusy(true); setError('')
    try {
      const result = await window.vinxaPhase5.request(model ? { type: 'speech-model-install', model } : { type: 'speech-model-cancel' })
      setState(previous => ({ ...previous, ...result }))
    } catch (reason) { setError(reason instanceof Error ? reason.message.replace(/^Error invoking remote method '[^']+': Error: /, '') : 'Model installation could not start.') }
    finally { setBusy(false) }
  }
  return <section className="panel" aria-labelledby="speech-model-library-heading">
    <h2 id="speech-model-library-heading">Local model library</h2>
    <p className="muted">Download once, then transcribe offline. Downloads connect to Hugging Face or GitHub; no meeting audio or transcript is sent.</p>
    <div className="model-download-list">{models.map(model => {
      const installed = state?.speechModels?.some(item => item.id === model.id && item.installed)
      const current = state?.modelInstallation?.model === model.id ? state.modelInstallation : undefined
      return <div className="model-download-row" key={model.id}>
        <div><strong>{model.name}</strong><p className="field-help">{model.detail}</p>
          {current && <p className={current.status === 'failed' ? 'error' : 'field-help'} role={current.status === 'failed' ? 'alert' : 'status'}>{current.status === 'downloading' && <LoadingSpinner />}{current.message}</p>}</div>
        {current?.status === 'downloading' ? <button type="button" disabled={busy} onClick={() => void run()}>Cancel download</button>
          : installed ? <span className="model-state is-installed">Installed</span>
          : <button type="button" aria-label={'Download '+model.name} disabled={!state || busy || downloading} onClick={() => void run(model.id)}>{current?.status === 'failed' || current?.status === 'cancelled' ? 'Retry download' : 'Download'}</button>}
      </div>
    })}</div>
    <p className="field-help">Speaker diarization is used automatically after recording. Use Enhance Transcript with large-v3 for word-aligned speaker changes. Downloading does not change your selected speech model. After installation, choose a model below and save. Cancelled downloads can reuse cached files on retry.</p>
    {error && <p className="error" role="alert">{error}</p>}
  </section>
}
