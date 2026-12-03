import { SettingStatus, useAppliedSetting } from './SettingStatus'
import { useEffect, useState } from 'react'
import { aiProviderLabels, aiProviderSchema } from '../../../shared/ai-provider'
import { LoadingIndicator, useModuleLoading } from './Loading'
import type { AIConfigurationCommand, AIProviderId, AIProviderView } from '../../../shared/ai-provider'

export function AIProviderSettings() {
  const [view, setView] = useState<AIProviderView | null>(null)
  const [provider, setProvider] = useState<AIProviderId>('ollama')
  const [model, setModel] = useState(''), [models, setModels] = useState<string[]>([])
  const [consent, setConsent] = useState(false), [hasKey, setHasKey] = useState('yes')
  const [drafts, setDrafts] = useState<Partial<Record<AIProviderId, boolean>>>({})
  const [busy, setBusy] = useState(false), [tested, setTested] = useState(false)
  const [message, setMessage] = useState(''), [error, setError] = useState('')
  useModuleLoading(!view && !error, 'Loading AI provider settings…')
  const refresh = async () => { setView((await window.vinxaMeetings.aiProvider({ type: 'view' })).view) }
  useAppliedSetting('ai', refresh)
  useAppliedSetting('ai-key-removal', refresh)
  useEffect(() => {
    let active = true
    void window.vinxaMeetings.aiProvider({ type: 'view' }).then(result => {
      if (!active) return
      setView(result.view); setProvider(result.view.provider); setModel(result.view.model); setConsent(result.view.cloudConsent)
    }).catch(() => { if (active) setError('AI Provider settings could not be loaded. Reopen AI Provider and try again.') })
    return () => { active = false }
  }, [])
  async function run(command: AIConfigurationCommand): Promise<void> {
    setBusy(true); setError(''); setMessage('')
    if (command.type !== 'save') setTested(false)
    try {
      const result = await window.vinxaMeetings.aiProvider(command)
      setView(result.view); setMessage(result.message)
      if (result.models) setModels(result.models)
      if (result.tested !== undefined) setTested(command.type === 'save' ? false : result.tested)
      if (result.draftKey !== undefined) setDrafts(previous => ({ ...previous, [provider]: result.draftKey }))
    } catch (reason) {
      setTested(false); setError(reason instanceof Error ? reason.message : 'AI provider connection failed. Try again.')
      await window.vinxaMeetings.aiProvider({ type: 'view' }).then(result => setView(result.view)).catch(() => undefined)
    }
    finally { setBusy(false) }
  }
  const cloud = provider !== 'ollama', profile = view?.profiles[provider]
  const selection = { provider, model, cloudConsent: cloud && consent }
  const canTest = !!view && !!model && (!cloud || consent && (profile?.keyConfigured || drafts[provider]))
  return <section className="panel notes-settings" aria-labelledby="ai-provider-heading">
    <h2 id="ai-provider-heading">AI Provider</h2><SettingStatus name="ai" /><SettingStatus name="ai-key-removal" />
    {busy && <LoadingIndicator label="Working with the selected AI provider…" />}
    <p className="muted">One provider and model generate Summary, Notes, Decisions and Actions, including individual section regeneration.</p>
    {view && <p>Active for future generation: <strong>{aiProviderLabels[view.provider]}</strong> · {view.model || 'No model configured'}.</p>}
    <label className="field">AI provider<select aria-label="AI provider" value={provider} disabled={!view || busy} onChange={event => {
      const next = aiProviderSchema.parse(event.target.value)
      setProvider(next); setModel(view?.profiles[next].model || ''); setModels([]); setTested(false); setError(''); setMessage('')
      setConsent(next === view?.provider && view.cloudConsent); setHasKey('yes')
    }}>{aiProviderSchema.options.map(id => <option key={id} value={id}>{aiProviderLabels[id]}</option>)}</select></label>
    <p role="status">{tested ? 'Connection verified for this selection. Save to activate.' : profile?.connected && profile.model === model ? 'Previously verified and saved. Test Connection to check availability now.' : 'Not connected for this selection. Test Connection before saving.'}</p>
    {cloud ? <>
      <p>Cloud processing sends meeting transcript content and insight instructions to {aiProviderLabels[provider]} for generation.</p>
      <label className="check"><input type="checkbox" checked={consent} disabled={busy} onChange={event => { setConsent(event.target.checked); setTested(false) }}/>
        I allow meeting transcript content to be sent to this provider for Summary, Notes, Decisions and Actions.</label>
      <label className="field">Do you already have an API key?<select aria-label="Do you already have an API key?" value={hasKey} disabled={busy} onChange={event => setHasKey(event.target.value)}>
        <option value="yes">Yes</option><option value="no">No</option>
      </select></label>
      {hasKey === 'no' && <><p>Create an API key in the provider’s website, then return to Vinxa to enter and validate it.</p>
        <button disabled={busy} onClick={() => void run({ type: 'open-key-page', provider })}>Open official API key page</button></>}
      <p className="field-help">ChatGPT and Claude consumer subscriptions do not automatically provide API credits or API access. API usage may be billed separately by your provider.</p>
      <p>{drafts[provider] ? 'A replacement key is held temporarily in the trusted process. Test and save within five minutes.' : profile?.keyConfigured ? 'An encrypted key is saved on this device.' : 'No API key is saved.'}</p>
      <button disabled={busy || !view?.secureStorageAvailable} onClick={() => void run({ type: 'enter-key', provider })}>{profile?.keyConfigured || drafts[provider] ? 'Replace API key securely' : 'Enter API key securely'}</button>
      <p className="field-help">The Windows dialog masks the key and accepts paste. Raw keys stay outside the React interface. Keys are encrypted with Windows secure storage after validation.</p>
      {(profile?.keyConfigured || drafts[provider]) && <button disabled={busy} onClick={() => void run({ type: 'remove-key', provider })}>Remove API key</button>}
      {view && !view.secureStorageAvailable && <p className="error" role="alert">Windows secure key storage is unavailable. Reconnect when secure storage is available.</p>}
    </> : <><p>Local processing uses downloaded Ollama models at 127.0.0.1:11434. Meeting-insights generation stays on this computer.</p>
      <p className="field-help">Install Ollama from ollama.com/download and start it. To download a model, run <code>ollama pull &lt;model-name&gt;</code>, then reload models. Remote Ollama models are excluded.</p></>}
    {profile?.keyConfigured && <p aria-label="Saved API key masked">Saved API key: ••••••••</p>}
    <button disabled={!view || busy || cloud && (!consent || !(profile?.keyConfigured || drafts[provider]))} onClick={() => void run({ type: 'models', provider, cloudConsent: consent })}>{busy ? 'Working…' : 'Load available models'}</button>
    <label className="field">Model<select aria-label="AI model" value={model} disabled={!view || busy} onChange={event => { setModel(event.target.value); setTested(false); setError(''); setMessage('') }}>
      <option value="">Select a model</option>
      {[...new Set([...(model ? [model] : []), ...models])].map(name => <option key={name} value={name}>{name}</option>)}
    </select></label>
    <p className="field-help">Load models after connecting. Test Connection checks that the selected model supports structured generation; a cloud test may incur a small API charge.</p>
    <div className="form-actions"><button disabled={busy || !canTest} onClick={() => void run({ type: 'test', selection })}>Test Connection</button>
      <button className="primary" disabled={busy || !tested || !canTest} onClick={() => void run({ type: 'save', selection })}>Save Configuration</button></div>
    {error && <p className="error" role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    <p className="field-help">This setting controls meeting insights only. Transcription, diarization, recording, Ask Vinxa and other integrations keep their separate configuration. Changing providers affects future generation and explicit regeneration; saved insights remain until you regenerate them. Failed generation preserves saved insights. Vinxa never falls back to another provider.</p>
  </section>
}

export function ActiveAIProvider() {
  const [view, setView] = useState<AIProviderView | null>(null)
  useEffect(() => {
    let active = true
    const refresh = (): void => { void window.vinxaMeetings.aiProvider?.({ type: 'view' }).then(result => { if (active) setView(result.view) }).catch(() => { if (active) setView(null) }) }
    refresh(); const off = window.vinxaMeetings.onChange(refresh)
    return () => { active = false; off() }
  }, [])
  return <p className="field-help">{view ? <>Next generation: <strong>{aiProviderLabels[view.provider]}</strong> · {view.model || 'Select a model in AI Provider'}. {view.provider === 'ollama' ? 'Meeting insights stay local.' : 'Transcript content is sent to this cloud provider.'}</> : 'Configure AI Provider in the sidebar before generating meeting insights.'}</p>
}
