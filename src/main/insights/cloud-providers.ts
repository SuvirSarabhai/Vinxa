import { z } from 'zod'
import type { NotesProvider, NotesRequest } from '../../shared/meetings'
import { notesResponseSchema } from './prompts'
import { ProviderUnavailable, requestJson } from './http'
import type { Fetcher } from './http'

export class GroqProvider implements NotesProvider {
  readonly name = 'groq'
  constructor(readonly model: string, private readonly key: () => string | undefined, private readonly enabled: () => boolean,
    private readonly timeoutMs: number, private readonly fetcher: Fetcher) {}
  async available() { const available = Boolean(this.enabled() && this.model && this.key()); return { available, message: available ? undefined : 'Connect Groq and allow cloud processing in AI Provider settings.' } }
  async generate(request: NotesRequest) {
    if (!this.enabled() || !this.key()) throw new ProviderUnavailable('Groq is not connected or cloud processing is disabled.')
    const format = request.responseSchema ?? z.toJSONSchema(notesResponseSchema(true, request.allowedSourceIds))
    const started = performance.now()
    const result = z.object({ choices: z.array(z.object({ finish_reason: z.string(), message: z.object({ content: z.string() }) })).min(1),
      usage: z.object({ prompt_tokens: z.number(), completion_tokens: z.number() }).optional() }).parse(await requestJson(this.fetcher,
      'https://api.groq.com/openai/v1/chat/completions', { method: 'POST', signal: request.signal,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.key()}` },
        body: JSON.stringify({ model: this.model, stream: false, response_format: { type: 'json_object' }, max_completion_tokens: 4096,
          messages: [{ role: 'system', content: 'Return only JSON matching this schema, grounded in the supplied transcript evidence.\n' + JSON.stringify(format) }, { role: 'user', content: request.prompt }] }) }, this.timeoutMs))
    if (result.choices[0].finish_reason !== 'stop') throw new ProviderUnavailable('Groq did not complete the response. Retry with a model that supports JSON generation.')
    return { content: result.choices[0].message.content, metrics: { durationMs: performance.now() - started, inputTokens: result.usage?.prompt_tokens, outputTokens: result.usage?.completion_tokens } }
  }
}
export const claudeHeaders = (key: string): Record<string, string> => ({ 'Content-Type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' })
export class ClaudeProvider implements NotesProvider {
  readonly name = 'claude'
  constructor(readonly model: string, private readonly key: () => string | undefined, private readonly enabled: () => boolean,
    private readonly timeoutMs: number, private readonly fetcher: Fetcher) {}
  async available() { const available = Boolean(this.enabled() && this.model && this.key()); return { available, message: available ? undefined : 'Connect Claude and allow cloud processing in AI Provider settings.' } }
  async generate(request: NotesRequest) {
    if (!this.enabled() || !this.key()) throw new ProviderUnavailable('Claude is not connected or cloud processing is disabled.')
    const format = request.responseSchema ?? z.toJSONSchema(notesResponseSchema(true, request.allowedSourceIds))
    const started = performance.now()
    const result = z.object({ stop_reason: z.string(), content: z.array(z.object({ type: z.string(), name: z.string().optional(), input: z.unknown().optional() })),
      usage: z.object({ input_tokens: z.number(), output_tokens: z.number() }).optional() }).parse(await requestJson(this.fetcher,
      'https://api.anthropic.com/v1/messages', { method: 'POST', signal: request.signal, headers: claudeHeaders(this.key()!),
        body: JSON.stringify({ model: this.model, max_tokens: 4096, messages: [{ role: 'user', content: request.prompt }],
          tools: [{ name: 'meeting_insights', description: 'Return validated meeting insights grounded only in the supplied evidence.', input_schema: format }],
          tool_choice: { type: 'tool', name: 'meeting_insights' } }) }, this.timeoutMs))
    const value = result.content.find(item => item.type === 'tool_use' && item.name === 'meeting_insights')
    if (result.stop_reason !== 'tool_use' || !value?.input || typeof value.input !== 'object') throw new ProviderUnavailable('Claude did not return a complete structured response. Retry with a compatible model.')
    return { content: JSON.stringify(value.input), metrics: { durationMs: performance.now() - started, inputTokens: result.usage?.input_tokens, outputTokens: result.usage?.output_tokens } }
  }
}
