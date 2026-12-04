import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { MeetingStore } from '../db/repository'
import { NotesSettingsStore } from './settings'
import { AIProviderSettingsStore } from './ai-settings'
import { AIProviderConfiguration } from './ai-configuration'
import { AIProcessingOrchestrator } from './ai-orchestrator'
import { MeetingNotesService } from './meeting-notes'
import { generateNotes } from './service'
import { aiConfigurationCommandSchema, aiProviderSchema, apiKeyPages } from '../../shared/ai-provider'
import type { AIProviderId } from '../../shared/ai-provider'
import { networkGuard } from '../network-guard'

const stores: MeetingStore[] = [], folders: string[] = []
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); networkGuard.detach(); for (const s of stores.splice(0)) if (s.db.open) s.close(); for (const f of folders.splice(0)) rmSync(f, { recursive: true, force: true }) })
function fixture() {
  const folder = mkdtempSync(join(tmpdir(), 'vinxa-ai-')); folders.push(folder)
  const store = new MeetingStore(folder); stores.push(store)
  const encryption = { isEncryptionAvailable: () => true, encryptString: (key: string) => Buffer.from(key.split('').reverse().join('')), decryptString: (key: Buffer) => key.toString().split('').reverse().join('') }
  const settings = new NotesSettingsStore(store, encryption)
  const prompt = vi.fn(async () => 'fake-secret-key'), open = vi.fn(async (_url: string) => undefined)
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input)
    if (url.endsWith('/tags')) return Response.json({ models: [{ name: 'local', size: 4_700_000_000 }, { name: 'remote:cloud', size: 9_000_000_000 }, { name: 'alias', remote_host: 'https://ollama.com' }] })
    if (url.endsWith('/models')) return Response.json({ data: [{ id: 'model' }] })
    const body = JSON.parse(String(init?.body))
    const format = body.format ?? body.text?.format.schema ?? body.tools?.[0].input_schema ?? JSON.parse(body.messages[0].content.slice(body.messages[0].content.indexOf('{')))
    const all = { ok: true, summary: 'We approved PostgreSQL 17 for the backend.', summarySourceId: '1',
      notes: [{ title: 'Migration risk', bullets: [{ text: 'We discussed a PostgreSQL 17 migration risk.', sourceIds: ['1'] }] }],
      decisions: [{ text: 'We approved PostgreSQL 17 for the backend.', sourceId: '1' }],
      actionItems: [{ task: 'Migrate the backend', owner: 'Rahul', due: 'Friday', status: 'pending', sourceId: '1' }] }
    const content = Object.fromEntries(Object.keys(format.properties).map(key => [key, all[key as keyof typeof all]]))
    if (url.endsWith('/chat')) return Response.json({ message: { content: JSON.stringify(content) }, done: true })
    if (url.endsWith('/responses')) return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(content) }] }] })
    if (url.endsWith('/messages')) return Response.json({ stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'meeting_insights', input: content }] })
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(content) } }] })
  })
  const config = new AIProviderConfiguration(settings.ai, prompt, open, () => fetcher)
  const select = async (provider: AIProviderId) => {
    if (provider !== 'ollama') await config.execute({ type: 'enter-key', provider })
    const selection = { provider, model: provider === 'ollama' ? 'local' : 'model', cloudConsent: provider !== 'ollama' }
    await config.execute({ type: 'test', selection }); await config.execute({ type: 'save', selection })
    return selection
  }
  const id = randomUUID(), source = randomUUID()
  store.create(id, { title: 'Backend review', microphoneEnabled: true, systemAudioEnabled: false, microphoneDeviceId: null }, 1000)
  store.saveFinal({ id: source, meetingId: id, source: 'mic', speakerId: 'you', text: 'We discussed a PostgreSQL 17 migration risk. We approved PostgreSQL 17 for the backend. Rahul will migrate the backend by Friday.', startMs: 0, endMs: 1000, isFinal: true })
  store.recording(id, 'completed', 2000)
  return { store, settings, encryption, prompt, open, fetcher, config, select, id }
}
describe('global provider configuration and secure boundary', () => {
  it('defaults local, rejects raw credentials over IPC, and opens only fixed official key pages', async () => {
    const f = fixture()
    expect(f.settings.ai.view()).toMatchObject({ provider: 'ollama', cloudConsent: false })
    expect(aiConfigurationCommandSchema.safeParse({ type: 'enter-key', provider: 'groq', apiKey: 'secret' }).success).toBe(false)
    for (const provider of ['groq', 'claude', 'openai'] as const) { await f.config.execute({ type: 'open-key-page', provider }); expect(f.open).toHaveBeenLastCalledWith(apiKeyPages[provider]) }
    expect(f.fetcher).not.toHaveBeenCalled()
  })
  it('requires an exact successful generation test before saving and never returns or stores plaintext keys', async () => {
    const f = fixture(), selection = { provider: 'groq' as const, model: 'model', cloudConsent: true }
    const result = await f.config.execute({ type: 'enter-key', provider: 'groq' })
    expect(JSON.stringify(result)).not.toContain('fake-secret-key')
    expect(f.store.setting('ai-key-groq')).toBeUndefined()
    await expect(f.config.execute({ type: 'save', selection })).rejects.toThrow('Test Connection')
    await f.config.execute({ type: 'test', selection })
    await expect(f.config.execute({ type: 'save', selection: { ...selection, model: 'other' } })).rejects.toThrow('Test Connection')
    await f.config.execute({ type: 'save', selection })
    expect(f.settings.ai.key('groq')).toBe('fake-secret-key')
    expect(f.settings.ai.view().profiles.groq.connected).toBe(true)
    expect(JSON.stringify(f.store.db.prepare('SELECT * FROM settings').all())).not.toContain('fake-secret-key')
    expect(f.fetcher.mock.calls.every(call => !String(call[1]?.body).includes('PostgreSQL'))).toBe(true)
  })
  it('persists selection, per-provider models and encrypted keys through a real database reopen', async () => {
    const f = fixture(); await f.select('groq'); await f.select('claude'); await f.select('ollama')
    const folder = f.store.userData; f.store.close()
    const reopened = new MeetingStore(folder); stores.push(reopened)
    const vault = new AIProviderSettingsStore(reopened, f.encryption)
    expect(vault.selection()).toEqual({ provider: 'ollama', model: 'local', cloudConsent: false })
    expect(vault.view().profiles.claude.model).toBe('model')
    expect(vault.key('groq')).toBe('fake-secret-key')
  })
  it('preserves the saved configuration when encryption fails and reports unavailable/decrypt failure safely', async () => {
    const f = fixture(); await f.select('ollama')
    const selection = { provider: 'groq' as const, model: 'model', cloudConsent: true }
    await f.config.execute({ type: 'enter-key', provider: 'groq' }); await f.config.execute({ type: 'test', selection })
    f.encryption.encryptString = () => { throw new Error('fake-secret-key') }
    await expect(f.config.execute({ type: 'save', selection })).rejects.toThrow('could not be securely stored')
    expect(f.settings.ai.selection().provider).toBe('ollama'); expect(f.store.setting('ai-key-groq')).toBeUndefined()
    f.encryption.isEncryptionAvailable = () => false
    await expect(f.config.execute({ type: 'enter-key', provider: 'claude' })).rejects.toThrow('unavailable')
    f.encryption.isEncryptionAvailable = () => true
    f.encryption.encryptString = value => Buffer.from(value)
    await f.select('groq'); f.encryption.decryptString = () => { throw new Error('sensitive DPAPI error') }
    expect(f.settings.ai.view().profiles.groq.connected).toBe(false)
    expect(() => f.settings.ai.key('groq')).toThrow('cannot be decrypted')
  })
  it('rejects failed auth without saving a draft; replacing and removing keys invalidate verification', async () => {
    const f = fixture(); await f.select('groq')
    f.prompt.mockResolvedValue('replacement-key'); await f.config.execute({ type: 'enter-key', provider: 'groq' })
    f.fetcher.mockResolvedValueOnce(Response.json({ error: 'replacement-key' }, { status: 401 }))
    await expect(f.config.execute({ type: 'test', selection: f.settings.ai.selection() })).rejects.toThrow('Reconnect')
    expect(f.settings.ai.key('groq')).toBe('fake-secret-key'); expect(f.settings.ai.view().profiles.groq.connected).toBe(false)
    await expect(f.config.execute({ type: 'save', selection: f.settings.ai.selection() })).rejects.toThrow('Test Connection')
    await f.config.execute({ type: 'test', selection: f.settings.ai.selection() }); await f.config.execute({ type: 'save', selection: f.settings.ai.selection() })
    expect(f.settings.ai.key('groq')).toBe('replacement-key')
    await f.config.execute({ type: 'remove-key', provider: 'groq' }); expect(f.settings.ai.key('groq')).toBeUndefined()
    expect(f.settings.ai.view().profiles.groq.connected).toBe(false)
  })
  it('expires draft credentials and successful tests; cancellation makes no changes', async () => {
    const f = fixture(); f.prompt.mockResolvedValueOnce(undefined as unknown as string)
    expect((await f.config.execute({ type: 'enter-key', provider: 'groq' })).draftKey).toBe(false)
    await f.config.execute({ type: 'enter-key', provider: 'groq' })
    const selection = { provider: 'groq' as const, model: 'model', cloudConsent: true }
    await f.config.execute({ type: 'test', selection })
    vi.useFakeTimers(); vi.setSystemTime(Date.now() + 301_000)
    await expect(f.config.execute({ type: 'save', selection })).rejects.toThrow('Test Connection')
    expect(f.store.setting('ai-key-groq')).toBeUndefined()
  })
  it('filters remote Ollama models and distinguishes missing local models from service failures', async () => {
    const f = fixture()
    const catalog = await f.config.execute({ type: 'models', provider: 'ollama' })
    expect(catalog.models).toEqual(['local'])
    expect(catalog.modelSizes).toEqual({ local: 4_700_000_000 })
    await expect(f.config.execute({ type: 'test', selection: { provider: 'ollama', model: 'missing', cloudConsent: false } })).rejects.toThrow('missing')
    f.fetcher.mockRejectedValue(new Error('private network detail'))
    await expect(f.config.execute({ type: 'models', provider: 'ollama' })).rejects.toThrow(/Start Ollama|Install Ollama/)
    expect(f.fetcher.mock.calls.every(call => String(call[0]).startsWith('http://127.0.0.1:11434/'))).toBe(true)
  })
  it('loads cloud catalogs with authenticated pagination and rejects repeated cursors', async () => {
    const f = fixture(); await f.config.execute({ type: 'enter-key', provider: 'claude' })
    f.fetcher.mockResolvedValueOnce(Response.json({ data: [{ id: 'model-a' }], has_more: true, last_id: 'model-a' }))
      .mockResolvedValueOnce(Response.json({ data: [{ id: 'model-b' }], has_more: false }))
    await expect(f.config.execute({ type: 'models', provider: 'claude' })).rejects.toThrow('Confirm cloud')
    expect((await f.config.execute({ type: 'models', provider: 'claude', cloudConsent: true })).models).toEqual(['model-a', 'model-b'])
    expect(f.fetcher.mock.calls.at(-1)?.[0]).toBe('https://api.anthropic.com/v1/models?after_id=model-a')
    expect(new Headers(f.fetcher.mock.calls.at(-1)?.[1]?.headers).get('x-api-key')).toBe('fake-secret-key')
    f.fetcher.mockImplementation(async () => Response.json({ data: [{ id: 'model-a' }], has_more: true, last_id: 'model-a' }))
    await expect(f.config.execute({ type: 'models', provider: 'claude', cloudConsent: true })).rejects.toThrow('invalid model catalog cursor')
  })
})
describe('one orchestrator for all insight sections', () => {
  it.each(aiProviderSchema.options)('%s generates all sections and each section regeneration with its single model and credential', async provider => {
    const f = fixture(); await f.select(provider); f.fetcher.mockClear()
    const orchestrator = new AIProcessingOrchestrator(f.settings.ai, 5000, () => f.fetcher)
    for (const section of ['all', 'summary', 'notes', 'decisions', 'actions'] as const) {
      const result = await generateNotes(orchestrator.resolve(), f.store.transcript(f.id), 6000, undefined, 'en', undefined, section)
      expect(result.status, result.message).toBe('completed')
      if (section === 'all') {
        expect(result.insights?.summary).toContain('PostgreSQL')
        expect(result.insights?.notes?.[0].bullets).toHaveLength(1)
        expect(result.insights?.decisions).toHaveLength(1)
        expect(result.insights?.actionItems).toMatchObject([{ owner: 'Rahul', due: 'Friday' }])
      }
    }
    const hosts = { ollama: 'http://127.0.0.1:11434', groq: 'https://api.groq.com', claude: 'https://api.anthropic.com', openai: 'https://api.openai.com' }
    for (const [url, init] of f.fetcher.mock.calls) {
      expect(String(url).startsWith(hosts[provider])).toBe(true)
      if (!init?.body) continue
      expect(JSON.parse(String(init.body)).model).toBe(provider === 'ollama' ? 'local' : 'model')
      const headers = new Headers(init.headers)
      if (provider === 'claude') expect(headers.get('x-api-key')).toBe('fake-secret-key')
      else if (provider !== 'ollama') expect(headers.get('authorization')).toBe('Bearer fake-secret-key')
    }
  })
  it.each([401, 429, 503, 'network', 'timeout', 'invalid'] as const)('preserves saved insights, transcript and actions after %s; uses no fallback', async failure => {
    const f = fixture(); await f.select('groq')
    vi.stubGlobal('fetch', f.fetcher); networkGuard.configureAI(() => f.settings.ai.selection())
    const changed = vi.fn(), service = new MeetingNotesService(f.store, f.settings, changed)
    await service.generate(f.id)
    const before = f.store.get(f.id)
    expect(before.insights?.summary).toContain('PostgreSQL')
    f.fetcher.mockClear()
    if (typeof failure === 'number') f.fetcher.mockImplementation(async () => Response.json({ error: 'secret not exposed' }, { status: failure }))
    else if (failure === 'invalid') f.fetcher.mockImplementation(async () => Response.json({ choices: [{ finish_reason: 'stop', message: { content: '{}' } }] }))
    else f.fetcher.mockRejectedValue(failure === 'timeout' ? new DOMException('secret', 'TimeoutError') : new Error('secret'))
    await service.generate(f.id)
    const after = f.store.get(f.id)
    expect(after.insights).toEqual(before.insights); expect(after.actions).toEqual(before.actions); expect(after.transcript).toEqual(before.transcript)
    expect(after.meeting.notesMessage).toContain('Previous notes retained')
    expect(after.meeting.notesMessage).not.toContain('secret')
    expect(f.fetcher.mock.calls.every(call => String(call[0]).startsWith('https://api.groq.com/'))).toBe(true)
    if (failure === 401) expect(f.settings.ai.view().profiles.groq.connected).toBe(false)
    await service.close()
  })
  it('provider changes leave saved meetings untouched and route only future requests to the new selection', async () => {
    const f = fixture(); await f.select('groq')
    vi.stubGlobal('fetch', f.fetcher); networkGuard.configureAI(() => f.settings.ai.selection())
    const service = new MeetingNotesService(f.store, f.settings, vi.fn())
    await service.generate(f.id); const before = f.store.get(f.id)
    const old = new AIProcessingOrchestrator(f.settings.ai, 1000, () => f.fetcher).resolve()
    await f.select('claude'); expect(f.store.get(f.id)).toEqual(before)
    f.fetcher.mockClear()
    await expect(old.generate({ prompt: 'private transcript' })).resolves.toHaveProperty('content')
    expect(f.fetcher.mock.calls.every(call => String(call[0]).startsWith('https://api.groq.com/'))).toBe(true)
    f.fetcher.mockClear()
    await service.generate(f.id, { section: 'summary' })
    expect(f.fetcher.mock.calls.every(call => String(call[0]).startsWith('https://api.anthropic.com/'))).toBe(true)
    await service.close()
  })
})
