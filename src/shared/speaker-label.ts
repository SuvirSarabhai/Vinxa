import type { TranscriptSegment } from './contracts'
export function transcriptSpeaker(segment: TranscriptSegment, names: { mic: string; system: string }): string {
  if (segment.speakerId === 'unknown') return 'Unknown'
  const named = segment.speakerId ? (names as Record<string,string>)[segment.speakerId] : undefined
  if (named) return named
  if (segment.speakerId?.startsWith('spk-') || segment.speakerId?.startsWith('dg-')) return 'Unknown'
  return segment.source === 'system' && /^Remote [1-9][0-9]*$/.test(segment.speakerId ?? '') ? segment.speakerId! : names[segment.source]
}
