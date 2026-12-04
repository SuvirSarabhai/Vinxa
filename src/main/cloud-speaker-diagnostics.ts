import type { CloudSpeakerDiagnostics } from '../shared/cloud-speaker-diagnostics'
import { createHash } from 'node:crypto'

type Result = { start: number; duration: number; is_final: boolean;
  channel: { alternatives: { words: { start: number; end: number; speaker?: number }[] }[] } }

/** Explicit allowlist: never retain words, transcript text, audio, URLs or keys. */
export class CloudSpeakerObserver {
  private value: CloudSpeakerDiagnostics
  private finalSignatures = new Map<number, string>()
  constructor(connectionId: string, source: 'mic' | 'system', personalMic: boolean, url: string) {
    const params = new URL(url).searchParams
    this.value = { version: 1, connectionId, source, personalMic,
      language: params.get('language') === 'multi' ? 'multi' : params.get('language') === 'hi' ? 'hi' : 'en',
      requestedDiarizer: ['v1', 'v2', 'latest'].includes(params.get('diarize_model') ?? '') ? params.get('diarize_model')! : 'unspecified',
      state: 'opening', diarizer: null, modelNames: [], providerFinalResults: 0, providerInterimResults: 0,
      providerFinalSpeakerIds: [], providerInterimSpeakerIds: [], finalWords: 0, finalWordsWithoutSpeaker: 0,
      duplicateFinalResults: 0, revisedFinalSpeakerResults: 0, emittedFinalSegments: 0, emittedFinalSpeakerIds: [], recentResults: [] }
  }
  state(state: CloudSpeakerDiagnostics['state']): void { this.value.state = state }
  metadata(value: unknown): void {
    if (!value || typeof value !== 'object') return
    const raw = value as Record<string, unknown>
    const metadata = raw.metadata && typeof raw.metadata === 'object' ? raw.metadata as Record<string, unknown> : raw
    const info = metadata.diarize_info as Record<string, unknown> | undefined
    if (info && (info.arch === 'v1' || info.arch === 'v2')) {
      const uuid = typeof info.model_uuid === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(info.model_uuid) ? info.model_uuid : undefined
      this.value.diarizer = { arch: info.arch, ...(uuid ? { modelUuid: uuid } : {}) }
    }
    if (metadata.model_info && typeof metadata.model_info === 'object') {
      const names = Object.values(metadata.model_info).flatMap(model => {
        const name = model && typeof model === 'object' ? (model as Record<string, unknown>).name : undefined
        return typeof name === 'string' && /^[a-zA-Z0-9_.-]{1,100}$/.test(name) ? [name] : []
      })
      this.value.modelNames = [...new Set([...this.value.modelNames, ...names])].slice(0, 8)
    }
  }
  result(result: Result): void {
    const words = result.channel.alternatives[0].words
    const speakers = [...new Set(words.flatMap(word => word.speaker === undefined ? [] : [word.speaker]))].sort((a, b) => a - b)
    const missing = words.filter(word => word.speaker === undefined).length
    const start = Math.round(result.start * 16000), prior = this.finalSignatures.get(start)
    if (result.is_final) {
      this.value.providerFinalResults++
      this.value.providerFinalSpeakerIds = [...new Set([...this.value.providerFinalSpeakerIds, ...speakers])].sort((a, b) => a - b)
      // Include each word's timing and speaker, but never the word itself.
      const signature = createHash('sha256').update(JSON.stringify(words.map(word => [word.start, word.end, word.speaker ?? null]))).digest('hex')
      if (prior !== undefined) {
        this.value.duplicateFinalResults++
        if (prior !== signature) this.value.revisedFinalSpeakerResults++
      } else {
        this.value.finalWords += words.length
        this.value.finalWordsWithoutSpeaker += missing
        if (this.finalSignatures.size < 20000) this.finalSignatures.set(start, signature)
      }
    } else {
      this.value.providerInterimResults++
      this.value.providerInterimSpeakerIds = [...new Set([...this.value.providerInterimSpeakerIds, ...speakers])].sort((a, b) => a - b)
    }
    this.value.recentResults.push({ startMs: Math.round(result.start * 1000), durationMs: Math.round(result.duration * 1000),
      final: result.is_final, words: words.length, speakers, wordsWithoutSpeaker: missing,
      duplicateFinal: result.is_final && prior !== undefined })
    if (this.value.recentResults.length > 32) this.value.recentResults.shift()
  }
  emitted(speakerId: string | null): void {
    this.value.emittedFinalSegments++
    const id = speakerId?.startsWith('dg-') ? speakerId.split('-').at(-1)! : speakerId === 'you' ? 'you' : 'unknown'
    if (!this.value.emittedFinalSpeakerIds.includes(id)) this.value.emittedFinalSpeakerIds.push(id)
  }
  snapshot(): CloudSpeakerDiagnostics { return structuredClone(this.value) }
}
