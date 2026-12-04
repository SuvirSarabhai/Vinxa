import { z } from 'zod'
import type { NotesProvider, NotesRequest } from '../../shared/meetings'
import { notesResponseSchema, ollamaSystemPrompt } from './prompts'
import { requestJson, ProviderUnavailable, InvalidProviderResponse } from './http'
import type { Fetcher } from './http'
import { guardedFetch } from '../network-guard'
const responseSchema = z.object({
  message: z.object({ content: z.string() }), done: z.literal(true),
  done_reason: z.string().optional(),
  load_duration: z.number().nonnegative().optional(), prompt_eval_count: z.number().int().nonnegative().optional(),
  eval_count: z.number().int().nonnegative().optional()
})
// Ask the local model for topic paragraphs, then adapt to the shared report
// string. This prevents a valid JSON response containing only a report title.
const summarySections = z.array(z.object({
  heading: z.string().trim().min(1),
  paragraphs: z.array(z.string().trim().min(1)).min(1)
})).max(30).describe('Descriptive report sections in topic order. Each has explanatory paragraphs, not transcript dialogue, keywords or an agenda. Cover every substantive topic. Use [] only for an empty transcript.')
export class OllamaNotesProvider implements NotesProvider {
  readonly name = 'ollama'
  readonly contextTokens = 16384
  readonly outputTokens = 4096
  constructor(readonly model: string, private readonly timeoutMs: number, private readonly fetcher: Fetcher = guardedFetch) {}
  async available(signal?: AbortSignal) {
    if (!this.model.trim()) return { available: false, message: 'Choose an installed Ollama model in Settings.' }
    try {
      const value = await requestJson(this.fetcher, 'http://127.0.0.1:11434/api/tags', { signal }, 5000)
      const data = z.object({ models: z.array(z.object({ name: z.string(), remote_host: z.string().optional(), remote_model: z.string().optional() })) }).parse(value)
      const found = data.models.find(item => item.name === this.model || item.name === this.model + ':latest')
      if (found && (found.remote_host || found.remote_model || /:cloud(?:-|$)/i.test(found.name))) {
        return { available: false, message: 'Select a downloaded local Ollama model. Remote Ollama models are not allowed for local notes.' }
      }
      return { available: Boolean(found), message: found ? undefined : 'The configured Ollama model is missing. Install it in Ollama, then generate notes again.' }
    } catch (error) {
      if (signal?.aborted) throw error
      return { available: false, message: 'Ollama is unavailable. Start Ollama and select an installed local model in Settings.' }
    }
  }
  async generate(request: NotesRequest) {
    if (!this.model) throw new ProviderUnavailable('Choose an Ollama model in Settings.')
    const availability = await this.available(request.signal)
    if (!availability.available) throw new ProviderUnavailable(availability.message)
    const started = performance.now()
    const requestedFormat = request.responseSchema ?? z.toJSONSchema(notesResponseSchema(true, request.allowedSourceIds))
    const properties = requestedFormat.properties as Record<string,unknown> | undefined
    const structuredSummary = Boolean(properties && 'summary' in properties)
    const format = structuredSummary ? {...requestedFormat,properties:{...properties,summary:z.toJSONSchema(summarySections)}} : requestedFormat
    const result = responseSchema.parse(await requestJson(this.fetcher, 'http://127.0.0.1:11434/api/chat', {
      method: 'POST', signal: request.signal, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: this.model, stream: false, think: false, keep_alive: '5m',
        format, options: { temperature: 0, num_predict: this.outputTokens, num_ctx: this.contextTokens },
        messages: [{ role: 'system', content: ollamaSystemPrompt(format) + '\nRESPONSE SCHEMA\n' + JSON.stringify(format) },
          { role: 'user', content: request.prompt }] })
    }, this.timeoutMs))
    if (result.done_reason === 'length') throw new Error('The model reached its output limit. Saved content is retained; retry with a model that can complete the report.')
    let content = result.message.content
    if (structuredSummary) {
      let decoded
      try { decoded = JSON.parse(content) } catch { throw new InvalidProviderResponse('Return valid JSON for the requested report sections.') }
      // Legacy/custom local endpoints can still return the shared string form.
      if (decoded && Array.isArray(decoded.summary)) {
        const sections = summarySections.parse(decoded.summary)
        decoded.summary = sections.map(section=>'## '+section.heading+'\n\n'+section.paragraphs.join('\n\n')).join('\n\n')
        content = JSON.stringify(decoded)
      }
    }
    return { content, metrics: { durationMs: performance.now() - started,
      loadMs: result.load_duration === undefined ? undefined : result.load_duration / 1e6,
      inputTokens: result.prompt_eval_count, outputTokens: result.eval_count } }
  }
}
