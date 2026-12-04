import { SettingStatus, useAppliedSetting } from './SettingStatus'
import { useEffect, useState } from 'react'
import { aiProviderLabels, aiProviderSchema } from '../../../shared/ai-provider'
import { LoadingIndicator, useModuleLoading } from './Loading'
import { formatModelSize } from '../../../shared/model-sizes'
import type { AIConfigurationCommand, AIProviderId, AIProviderView } from '../../../shared/ai-provider'

export function AIProviderSettings() {
  const [view, setView] = useState<AIProviderView | null>(null)
  const [provider, setProvider] = useState<AIProviderId>('ollama')
  const [model, setModel] = useState(''), [models, setModels] = useState<string[]>([])
  const [modelSizes, setModelSizes] = useState<Record<string, number>>({})
  const [consent, setConsent] = useState(false)
  const [drafts, setDrafts] = useState<Partial<Record<AIProviderId, boolean>>>({})
  const [busy, setBusy] = useState(false), [tested, setTested] = useState(false)
  const [keyDialogOpen, setKeyDialogOpen] = useState(false)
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
    setKeyDialogOpen(command.type === 'enter-key')
    setBusy(true); setError(''); setMessage('')
    if (command.type !== 'save') setTested(false)
    try {
      const result = await window.vinxaMeetings.aiProvider(command)
      setView(result.view); setMessage(result.message)
      if (result.models) { setModels(result.models); setModelSizes(result.modelSizes ?? {}) }
      if (result.tested !== undefined) setTested(command.type === 'save' ? false : result.tested)
      if (result.draftKey !== undefined) setDrafts(previous => ({ ...previous, [provider]: result.draftKey }))
    } catch (reason) {
      setTested(false); setError(reason instanceof Error ? reason.message : 'AI provider connection failed. Try again.')
      await window.vinxaMeetings.aiProvider({ type: 'view' }).then(result => setView(result.view)).catch(() => undefined)
    }
    finally { setBusy(false); setKeyDialogOpen(false) }
  }
  const cloud = provider !== 'ollama', profile = view?.profiles[provider]
  const selection = { provider, model, cloudConsent: cloud && consent }
  const canTest = !!view && !!model && (!cloud || consent && (profile?.keyConfigured || drafts[provider]))
  return <section className="panel notes-settings" aria-labelledby="ai-provider-heading">
    <h2 id="ai-provider-heading">AI Provider</h2>
    <p className="muted">One provider generates your summary, notes, decisions and actions.</p>
    <SettingStatus quiet name="ai" /><SettingStatus quiet name="ai-key-removal" />
    {view && <p className="settings-readout">Active provider: <strong>{aiProviderLabels[view.provider]}</strong> · {view.model || 'No model configured'}</p>}
    <label>AI provider<select aria-label="AI provider" value={provider} disabled={!view||busy} onChange={event=>{
      const next=aiProviderSchema.parse(event.target.value)
      setProvider(next);setModel(view?.profiles[next].model||'');setModels([]);setModelSizes({});setTested(false);setError('');setMessage('')
      setConsent(next===view?.provider&&view.cloudConsent)
    }}><optgroup label="Local"><option value="ollama">Ollama · Offline</option></optgroup><optgroup label="Cloud">{aiProviderSchema.options.filter(id=>id!=='ollama').map(id=><option key={id} value={id}>{aiProviderLabels[id]}</option>)}</optgroup></select></label>
    <p className="field-help">Choose a provider, load its available models, then test and save your selection. Local models use Ollama; cloud providers require their own API key.</p>
    {cloud ? <>
      <div className="credential-card"><div><strong>API key</strong><p aria-label="Saved API key masked" className="field-help">{drafts[provider]?'Replacement entered securely; test and save within five minutes.':profile?.keyConfigured?'Configured · saved key hidden':'No key configured'}</p></div>
        <div className="form-actions"><button disabled={busy||!view?.secureStorageAvailable} onClick={()=>void run({type:'enter-key',provider})}>{profile?.keyConfigured||drafts[provider]?'Replace API key securely':'Enter API key securely'}</button>
        {(profile?.keyConfigured||drafts[provider])&&<button disabled={busy} onClick={()=>void run({type:'remove-key',provider})}>Remove API key</button>}
        <button disabled={busy} onClick={()=>void run({type:'open-key-page',provider})}>Get an API key</button></div>
        <p className="field-help">Keys are masked in the secure Windows dialog. Saved values are never shown here.</p>
      </div>
      <label className="check"><input type="checkbox" checked={consent} disabled={busy} onChange={event=>{setConsent(event.target.checked);setTested(false)}}/>I allow meeting transcript content to be sent to {aiProviderLabels[provider]} for generation.</label>
      {view&&!view.secureStorageAvailable&&<p className="error" role="alert">Windows secure key storage is unavailable. Reconnect when secure storage is available.</p>}
    </> : <p className="field-help">Runs through local Ollama. Start Ollama and install a model before loading the list.</p>}
    <div className="settings-model-field"><label>Model<select aria-label="AI model" value={model} disabled={!view||busy} onChange={event=>{setModel(event.target.value);setTested(false);setError('');setMessage('')}}>
      <option value="">Select a model</option>{[...new Set([...(model?[model]:[]),...models])].map(name=><option key={name} value={name}>{name}{!cloud ? ' · '+formatModelSize(modelSizes[name]) : ''}</option>)}
    </select></label><button disabled={!view||busy||cloud&&(!consent||!(profile?.keyConfigured||drafts[provider]))} onClick={()=>void run({type:'models',provider,cloudConsent:consent})}>Load available models</button></div>
    {!cloud&&<p className="field-help">{model&&modelSizes[model] ? `Model size: ${formatModelSize(modelSizes[model])} on disk, reported by Ollama.` : 'Load available models to see their installed sizes.'} Disk size is different from memory required to run the model.</p>}
    <p role="status" className="field-help">{tested?'Connection verified for this selection. Save to activate.':profile?.connected&&profile.model===model?'Previously verified and saved. Test to check availability now.':'Test the selected provider and model before saving.'}</p>
    {keyDialogOpen?<p role="status" className="notice">The secure Windows API key dialog is open. Paste your key there, then choose Use key or Cancel.</p>:
      busy&&<LoadingIndicator label="Working with the selected AI provider…"/>}
    <div className="form-actions"><button disabled={busy||!canTest} onClick={()=>void run({type:'test',selection})}>Test Connection</button><button className="primary" disabled={busy||!tested||!canTest} onClick={()=>void run({type:'save',selection})}>Save Configuration</button></div>
    {error&&<p className="error" role="alert">{error.replace(/^Error invoking remote method '[^']+': Error: /,'')}</p>}
    {message&&<p role="status" className="notice">{message}</p>}
    <details className="settings-details"><summary>Provider setup and data sharing</summary>
      {cloud?<p>API access and credit may be billed separately from ChatGPT or Claude subscriptions. A connection test sends a small test request, without meeting content, and may incur a charge.</p>:<p>Ollama must be running on this computer. Download a local model with <code>ollama pull &lt;model-name&gt;</code>, then reload models. Remote Ollama models are excluded.</p>}
      <p>Changes apply to future generation and explicit regeneration. Saved insights remain until regeneration succeeds. Vinxa never falls back to a different notes provider. Transcription and CRM credentials are configured separately; Ask Vinxa uses the global AI provider.</p>
    </details>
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
  return <p className="field-help">{view ? <>Next generation: <strong>{aiProviderLabels[view.provider]}</strong> · {view.model || 'Select a model in AI Provider'}. {view.provider === 'ollama' ? 'Meeting insights stay local.' : 'Transcript content is sent to this cloud provider.'}</> : 'Configure Settings → AI & Notes before generating meeting insights.'}</p>
}
