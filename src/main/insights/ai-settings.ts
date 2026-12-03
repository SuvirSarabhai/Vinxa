import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { MeetingStore } from '../db/repository'
import type { KeyEncryption } from './settings'
import { notesSettingsSchema } from '../../shared/meetings'
import { aiProviderSchema, aiProviderViewSchema, aiSelectionSchema } from '../../shared/ai-provider'
import type { AIProviderId, AISelection, CloudProviderId, AIProviderView } from '../../shared/ai-provider'

const modelsSchema = z.object({ ollama: z.string().default(''), groq: z.string().default(''), claude: z.string().default(''), openai: z.string().default('') })
const storedSchema = z.object({ provider: aiProviderSchema, models: modelsSchema, cloudConsent: z.boolean() }).strict()
export class AIProviderSettingsStore {
  constructor(private readonly store: MeetingStore, private readonly encryption: KeyEncryption) {}
  config(): z.infer<typeof storedSchema> {
    const saved = this.store.setting('ai-provider')
    if (saved) return storedSchema.parse(JSON.parse(saved))
    const legacy = notesSettingsSchema.parse(JSON.parse(this.store.setting('notes') ?? '{}'))
    return { provider: legacy.provider, models: { ollama: legacy.ollamaModel, openai: legacy.openaiModel, groq: '', claude: '' }, cloudConsent: legacy.provider === 'openai' && legacy.cloudEnabled }
  }
  selection(): AISelection { const value = this.config(); return { provider: value.provider, model: value.models[value.provider], cloudConsent: value.cloudConsent } }
  private cipher(provider: CloudProviderId): string | undefined {
    return this.store.setting(`ai-key-${provider}`) ?? (provider === 'openai' ? this.store.setting('openai-key') : undefined)
  }
  key(provider: CloudProviderId): string | undefined {
    const value = this.cipher(provider)
    if (!value) return undefined
    if (!this.encryption.isEncryptionAvailable()) throw new Error('Windows secure key storage is unavailable. Reconnect in AI Provider settings.')
    try { return this.encryption.decryptString(Buffer.from(value, 'base64')) }
    catch { throw new Error('The saved API key cannot be decrypted. Reconnect in AI Provider settings.') }
  }
  credentialRevision(provider: AIProviderId): string {
    return provider === 'ollama' ? '' : createHash('sha256').update(this.cipher(provider) ?? '').digest('hex')
  }
  identity(): string { return JSON.stringify(this.selection()) + this.credentialRevision(this.config().provider) }
  view(): AIProviderView {
    const config = this.config(), secure = this.encryption.isEncryptionAvailable()
    const profiles = Object.fromEntries(aiProviderSchema.options.map(provider => {
      const model = config.models[provider]
      let check: { model?: string; revision?: string; at?: number } = {}
      try { check = JSON.parse(this.store.setting(`ai-verified-${provider}`) ?? '{}') } catch { /* Unverified. */ }
      const keyConfigured = provider === 'ollama' || Boolean(this.cipher(provider))
      let keyReadable = provider === 'ollama'
      if (provider !== 'ollama' && secure && keyConfigured) { try { keyReadable = Boolean(this.key(provider)) } catch { /* Reconnection required. */ } }
      return [provider, { model, keyConfigured: provider !== 'ollama' && keyConfigured,
        connected: Boolean(model && keyReadable && check.model === model && check.revision === this.credentialRevision(provider)), checkedAt: check.at ?? null }]
    }))
    return aiProviderViewSchema.parse({ provider: config.provider, model: config.models[config.provider], cloudConsent: config.cloudConsent,
      secureStorageAvailable: secure, profiles })
  }
  save(input: AISelection, validatedKey?: string): AIProviderView {
    const selection = aiSelectionSchema.parse(input)
    if (selection.provider !== 'ollama' && !selection.cloudConsent) throw new Error('Confirm transcript sharing with the selected cloud provider before saving.')
    let encrypted: string | undefined
    if (validatedKey !== undefined) {
      if (selection.provider === 'ollama' || !this.encryption.isEncryptionAvailable()) throw new Error('Windows secure key storage is unavailable.')
      try { encrypted = this.encryption.encryptString(validatedKey).toString('base64') }
      catch { throw new Error('The API key could not be securely stored. Configuration was not saved.') }
    }
    const previous = this.config()
    this.store.db.transaction(() => {
      if (encrypted !== undefined) this.store.setSetting(`ai-key-${selection.provider}`, encrypted)
      if (selection.provider !== 'ollama' && !this.key(selection.provider)) throw new Error('Connect and validate an API key before saving.')
      this.store.setSetting('ai-provider', JSON.stringify({ provider: selection.provider, models: { ...previous.models, [selection.provider]: selection.model }, cloudConsent: selection.provider === 'ollama' ? false : selection.cloudConsent }))
      this.store.setSetting('notes-enabled','true')
      this.recordConsent(selection,'meeting-insights-transcript')
      this.store.setSetting(`ai-verified-${selection.provider}`, JSON.stringify({ model: selection.model, revision: this.credentialRevision(selection.provider), at: Date.now() }))
    })()
    return this.view()
  }
  recordConsent(selection:AISelection,scope:string):void{
    const events=JSON.parse(this.store.setting('ai-consent-events')??'[]') as unknown[]
    if(!Array.isArray(events))throw new Error('Consent audit is invalid. Restore it before using cloud AI.')
    events.push({at:Date.now(),provider:selection.provider,model:selection.model,allowed:selection.provider!=='ollama'&&selection.cloudConsent,scope,disclosureVersion:1})
    this.store.setSetting('ai-consent-events',JSON.stringify(events))
  }
  removeKey(provider: CloudProviderId): void {
    this.store.db.transaction(() => { this.store.setSetting(`ai-key-${provider}`, ''); this.store.setSetting(`ai-verified-${provider}`, '') })()
  }
  invalidate(provider: AIProviderId): void { this.store.setSetting(`ai-verified-${provider}`, '') }
}
