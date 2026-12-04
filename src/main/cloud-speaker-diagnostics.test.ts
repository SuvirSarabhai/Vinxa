import { expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { CloudSpeakerObserver } from './cloud-speaker-diagnostics'
import { cloudSpeakerDiagnosticsSchema } from '../shared/cloud-speaker-diagnostics'

it('keeps missing diarizer metadata unknown and counts words without a speaker separately', () => {
  const observer = new CloudSpeakerObserver(randomUUID(), 'mic', false, 'wss://api.deepgram.com/v1/listen?language=multi&diarize_model=v1&keyterm=private-name')
  observer.result({ start: 0, duration: 1, is_final: true,
    channel: { alternatives: [{ words: [{ start: 0, end: .5 }, { start: .5, end: 1 }] }] } })
  observer.metadata({ metadata: { diarize_info: { arch: 'unexpected-private-text', model_uuid: 'private-uuid' }, model_info: { x: { name: 'private sentence with spaces' } } } })
  expect(observer.snapshot()).toMatchObject({ diarizer: null, modelNames: [], finalWords: 2,
    finalWordsWithoutSpeaker: 2, providerFinalSpeakerIds: [], requestedDiarizer: 'v1' })
  expect(cloudSpeakerDiagnosticsSchema.safeParse(observer.snapshot()).success).toBe(true)
  expect(JSON.stringify(observer.snapshot())).not.toContain('private')
})
it('does not expose mutable observer state to diagnostic consumers', () => {
  const observer = new CloudSpeakerObserver(randomUUID(), 'system', false, 'wss://api.deepgram.com/v1/listen?language=en&diarize_model=v1')
  const report = observer.snapshot()
  report.providerFinalSpeakerIds.push(5); report.state = 'failed'
  expect(observer.snapshot()).toMatchObject({ state: 'opening', providerFinalSpeakerIds: [] })
})
