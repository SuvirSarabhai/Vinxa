import type { NotesProvider } from '../../shared/meetings'
import type { AISelection } from '../../shared/ai-provider'
import type { AIProviderSettingsStore } from './ai-settings'
import type { Fetcher } from './http'
import { ProviderAuthenticationError, ProviderUnavailable } from './http'
import { OllamaNotesProvider } from './ollama'
import { OpenAINotesProvider } from './openai'
import { ClaudeProvider, GroqProvider } from './cloud-providers'
import { networkGuard } from '../network-guard'

export { OllamaNotesProvider as OllamaProvider } from './ollama'
export { OpenAINotesProvider as OpenAIProvider } from './openai'
export function createAIProvider(selection: AISelection, key: string | undefined, timeoutMs: number, fetcher: Fetcher, enabled: () => boolean): NotesProvider {
  switch (selection.provider) {
    case 'ollama': return new OllamaNotesProvider(selection.model, timeoutMs, fetcher)
    case 'groq': return new GroqProvider(selection.model, () => key, enabled, timeoutMs, fetcher)
    case 'claude': return new ClaudeProvider(selection.model, () => key, enabled, timeoutMs, fetcher)
    case 'openai': return new OpenAINotesProvider(selection.model, () => key, enabled, timeoutMs, fetcher)
  }
}
/** One immutable provider/model/credential snapshot for every section and chunk in a job. */
export class AIProcessingOrchestrator {
  constructor(private readonly settings: AIProviderSettingsStore, private readonly timeoutMs: number,
    private readonly fetcher = (provider: AISelection['provider'], consent: boolean) => networkGuard.aiFetcher(provider, false, consent)) {}
  resolve(): NotesProvider {
    const selection = this.settings.selection(), identity = this.settings.identity()
    const current = (): boolean => selection.provider === 'ollama' || selection.cloudConsent
    const key = selection.provider === 'ollama' ? undefined : this.settings.key(selection.provider)
    const target = createAIProvider(selection, key, this.timeoutMs, this.fetcher(selection.provider, selection.cloudConsent), current)
    const assertCurrent = (): void => { if (!current()) throw new ProviderUnavailable('AI provider configuration changed or cloud processing is disabled. Retry using the current AI Provider settings.') }
    return { name: target.name, model: target.model, contextTokens: target.contextTokens, outputTokens: target.outputTokens,
      available: async signal => { assertCurrent(); return target.available(signal) },
      generate: async request => {
        assertCurrent()
        if(selection.provider!=='ollama')this.settings.recordConsent(selection,'meeting-insights-request-authorized')
        try { const result = await target.generate(request); assertCurrent(); return result }
        catch (error) { if (error instanceof ProviderAuthenticationError && this.settings.identity() === identity) this.settings.invalidate(selection.provider); throw error }
      }
    }
  }
}
