import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { aiConfigurationCommandSchema, apiKeyPages } from '../../shared/ai-provider'
import type { AIConfigurationCommand, AIConfigurationResult, AIProviderId, AISelection, CloudProviderId } from '../../shared/ai-provider'
import type { AIProviderSettingsStore } from './ai-settings'
import type { Fetcher } from './http'
import { ProviderAuthenticationError, requestJson } from './http'
import { createAIProvider } from './ai-orchestrator'
import { claudeHeaders } from './cloud-providers'
import { networkGuard } from '../network-guard'

const lifetime = 5 * 60_000
export class AIProviderConfiguration {
  private drafts = new Map<CloudProviderId, { key: string; at: number; timer: ReturnType<typeof setTimeout> }>()
  private verified = new Map<AIProviderId, { fingerprint: string; at: number }>()
  private busy = false
  private controller = new AbortController()
  constructor(private readonly settings: AIProviderSettingsStore,
    private readonly promptKey: (signal: AbortSignal) => Promise<string | undefined>,
    private readonly openPage: (url: string) => Promise<unknown>,
    private readonly fetcher = (provider: AIProviderId) => networkGuard.aiFetcher(provider, true),
    private readonly timeoutMs = () => 60_000,
    private readonly apply?: (selection: AISelection, persist: () => void) => Promise<void>,
    private readonly remove?: (provider: CloudProviderId, persist: () => void) => Promise<void>) {}
  close(): void { this.controller.abort(); for (const provider of this.drafts.keys()) this.clearDraft(provider); this.verified.clear() }
  private clearDraft(provider: CloudProviderId): void { clearTimeout(this.drafts.get(provider)?.timer); this.drafts.delete(provider) }
  private draft(provider: CloudProviderId): string | undefined {
    const value = this.drafts.get(provider)
    if (value && Date.now() - value.at < lifetime) return value.key
    this.clearDraft(provider); return undefined
  }
  private key(provider: AIProviderId): string | undefined { return provider === 'ollama' ? undefined : this.draft(provider) ?? this.settings.key(provider) }
  private fingerprint(selection: AISelection): string {
    return createHash('sha256').update(JSON.stringify(selection)).update(this.key(selection.provider) ?? '').digest('hex')
  }
  private async models(provider: AIProviderId, fetcher: Fetcher): Promise<{ names: string[]; sizes?: Record<string, number> }> {
    const key = this.key(provider)
    if (provider !== 'ollama' && !key) throw new Error('Enter an API key in the secure dialog before loading models.')
    if (provider === 'ollama') {
      let value: unknown
      try { value = await requestJson(fetcher, 'http://127.0.0.1:11434/api/tags', { signal: this.controller.signal }, 5000) }
      catch {
        const installed = [join(process.env.LOCALAPPDATA || '', 'Programs', 'Ollama', 'ollama.exe'), join(process.env.ProgramFiles || '', 'Ollama', 'ollama.exe')].some(path => existsSync(path))
        throw new Error(installed ? 'Ollama is installed but is not responding. Start Ollama and reload models.' : 'Ollama is not responding. Install Ollama from ollama.com/download, start it, then reload models. Custom installations must also be running on port 11434.')
      }
      const data = z.object({ models: z.array(z.object({ name: z.string(), size: z.number().int().positive().safe().optional().catch(undefined), remote_host: z.string().optional(), remote_model: z.string().optional() })) }).parse(value)
      const local = data.models.filter(item => !item.remote_host && !item.remote_model && !/:cloud(?:-|$)/i.test(item.name))
      return { names: local.map(item => item.name).sort(), sizes: Object.fromEntries(local.filter(item => item.size !== undefined).map(item => [item.name, item.size!])) }
    }
    const urls = { groq: 'https://api.groq.com/openai/v1/models', claude: 'https://api.anthropic.com/v1/models', openai: 'https://api.openai.com/v1/models' }
    const headers = provider === 'claude' ? claudeHeaders(key!) : { Authorization: 'Bearer ' + key }
    const models: string[] = [], cursors = new Set<string>()
    let url: string = urls[provider]
    for (let page = 0; page < 20; page++) {
      const data = z.object({ data: z.array(z.object({ id: z.string().max(160) })), has_more: z.boolean().optional(), last_id: z.string().nullable().optional() })
        .parse(await requestJson(fetcher, url, { headers, signal: this.controller.signal }, 15_000))
      models.push(...data.data.map(item => item.id))
      if (provider !== 'claude' || !data.has_more) return { names: [...new Set(models)].sort() }
      if (!data.last_id || !/^[a-zA-Z0-9_.:-]{1,160}$/.test(data.last_id) || cursors.has(data.last_id)) throw new Error('The provider returned an invalid model catalog cursor. Retry loading models.')
      cursors.add(data.last_id); url = urls.claude + '?after_id=' + encodeURIComponent(data.last_id)
    }
    throw new Error('The model catalog exceeded its page limit. Retry loading models.')
  }
  async execute(input: AIConfigurationCommand): Promise<AIConfigurationResult> {
    const command = aiConfigurationCommandSchema.parse(input)
    if (command.type === 'view') return { view: this.settings.view(), message: '' }
    if (this.controller.signal.aborted) throw new Error('AI Provider settings are closed.')
    if (this.busy) throw new Error('Wait for the current AI Provider operation to finish.')
    this.busy = true
    try {
      if (command.type === 'open-key-page') {
        await this.openPage(apiKeyPages[command.provider]); return { view: this.settings.view(), message: 'Create an API key in your browser, then return to Vinxa and enter it securely.' }
      }
      if (command.type === 'enter-key') {
        if (!this.settings.view().secureStorageAvailable) throw new Error('Windows secure key storage is unavailable. A key cannot be saved safely.')
        const key = await this.promptKey(this.controller.signal)
        if (this.controller.signal.aborted) throw new Error('AI Provider settings are closed.')
        if (key) {
          if (key.length > 512 || /[\r\n\x00]/.test(key)) throw new Error('The API key is invalid. Paste only the key.')
          this.clearDraft(command.provider)
          const timer = setTimeout(() => this.clearDraft(command.provider), lifetime); timer.unref()
          this.drafts.set(command.provider, { key, at: Date.now(), timer }); this.verified.delete(command.provider)
        }
        return { view: this.settings.view(), draftKey: Boolean(this.draft(command.provider)), message: key ? 'Key entered securely. Test Connection, then Save Configuration within five minutes.' : 'Key entry cancelled.' }
      }
      if (command.type === 'remove-key') {
        const persist = () => this.settings.removeKey(command.provider)
        if (this.remove) await this.remove(command.provider, persist); else persist()
        this.clearDraft(command.provider); this.verified.delete(command.provider)
        return { view: this.settings.view(), draftKey: false, message: 'The meeting-insights API key was removed. Reconnect before generating with this provider.' }
      }
      if (command.type === 'models') {
        if (command.provider !== 'ollama' && !command.cloudConsent) throw new Error('Confirm cloud processing before contacting this provider.')
        const catalog = await this.models(command.provider, this.fetcher(command.provider))
        return { view: this.settings.view(), models: catalog.names, modelSizes: catalog.sizes, message: catalog.names.length ? (command.provider === 'ollama' ? 'Ollama is installed and running. Downloaded local models are listed.' : 'Available models loaded. Test your selection to confirm generation support.') : 'No models are available. For Ollama, run ollama pull <model-name>, then reload models.' }
      }
      const selection = command.selection
      if (selection.provider !== 'ollama' && !selection.cloudConsent) throw new Error('Confirm transcript sharing with this provider before testing or saving.')
      const fingerprint = this.fingerprint(selection)
      if (command.type === 'save') {
        const checked = this.verified.get(selection.provider)
        if (!checked || checked.fingerprint !== fingerprint || Date.now() - checked.at >= lifetime) throw new Error('Test Connection for this provider, model and key before saving. Tests expire after five minutes.')
        const key = selection.provider === 'ollama' ? undefined : this.draft(selection.provider)
        const persist = () => {
          if (Date.now() - checked.at >= lifetime) throw new Error('Connection check expired. Test Connection and save again.')
          this.settings.save(selection, key)
        }
        if (this.apply) await this.apply(selection, persist); else persist()
        const view = this.settings.view()
        if (selection.provider !== 'ollama') this.clearDraft(selection.provider)
        this.verified.delete(selection.provider)
        return { view, tested: true, draftKey: false, message: 'Configuration saved. Future generation and explicit regeneration use this provider for Summary, Notes, Decisions and Actions. Saved meetings have not been regenerated.' }
      }
      this.verified.delete(selection.provider)
      this.settings.recordConsent(selection,'structured-connection-test')
      const provider = createAIProvider(selection, this.key(selection.provider), this.timeoutMs(), this.fetcher(selection.provider), () => true)
      const availability = await provider.available(this.controller.signal)
      if (!availability.available) throw new Error(availability.message || 'The provider is unavailable.')
      const result = await provider.generate({ prompt: 'Connection test only. Return the object {"ok":true}. No meeting content is included.',
        allowedSourceIds: [], signal: this.controller.signal, responseSchema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false } })
      if (!z.object({ ok: z.literal(true) }).strict().safeParse(JSON.parse(result.content)).success) throw new Error('The selected model did not pass the structured-output connection test. Choose a model that supports structured meeting insights.')
      this.verified.set(selection.provider, { fingerprint, at: Date.now() })
      return { view: this.settings.view(), tested: true, message: 'Connection and structured generation verified. No meeting content was sent. Save Configuration to activate this selection.' }
    } catch (error) {
      if ('provider' in command && error instanceof ProviderAuthenticationError) this.settings.invalidate(command.provider)
      if ('selection' in command && error instanceof ProviderAuthenticationError) this.settings.invalidate(command.selection.provider)
      if (error instanceof z.ZodError || error instanceof SyntaxError) throw new Error('The provider returned an invalid structured response. Select a compatible text-generation model and test again.')
      throw error
    } finally { this.busy = false }
  }
}
