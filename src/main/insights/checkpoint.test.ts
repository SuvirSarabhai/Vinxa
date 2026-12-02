import { expect, it, vi } from 'vitest'
import { generateNotes } from './service'
import type { CitedNotes } from './prompts'
import type { TranscriptSegment } from '../../shared/contracts'

it('reuses validated notes only for identical evidence, language and model', async () => {
  const transcript: TranscriptSegment[] = [{ id: 'original', meetingId: 'meeting', source: 'mic', speakerId: 'you',
    text: 'Navya discussed the proposal.', startMs: 0, endMs: 1000, isFinal: true }]
  const generate = vi.fn(async () => ({ content: JSON.stringify({ summary: 'Navya discussed the proposal.',
    summarySourceId: '1', decisions: [], actionItems: [] }), metrics: { durationMs: 1 } }))
  const provider = { name: 'test', model: 'local', available: async () => ({ available: true }), generate }
  const saved = new Map<string, CitedNotes>()
  const checkpoint = { get: (key: string) => saved.get(key), put: (key: string, value: CitedNotes) => { saved.set(key, value) } }
  const first = await generateNotes(provider, transcript, 6000, undefined, 'en', undefined, 'all', checkpoint)
  expect(first.status).toBe('completed')
  await generateNotes(provider, transcript, 6000, undefined, 'en', undefined, 'all', checkpoint)
  expect(generate).toHaveBeenCalledOnce()
  await generateNotes({ ...provider, model: 'changed-model' }, transcript, 6000, undefined, 'en', undefined, 'all', checkpoint)
  expect(generate).toHaveBeenCalledTimes(2)
})
