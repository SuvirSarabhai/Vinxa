import type { TranscriptSegment } from '../../shared/contracts'
import { transcriptSegmentSchema } from '../../shared/schemas'
import { transcriptSpeaker } from '../../shared/speaker-label'
export function transcriptChunks(input: TranscriptSegment[], maximum: number,
  speakerNames:{mic:string;system:string;[id:string]:string}={mic:'You',system:'Remote'}, overlap = 0): string[] {
  if (!Number.isInteger(maximum) || maximum < 1) throw new Error('Invalid notes chunk size.')
  const segments = input.map(value => transcriptSegmentSchema.parse(value)).sort((a,b) => a.startMs-b.startMs || a.endMs-b.endMs || a.id.localeCompare(b.id))
  if (segments.some(segment => !segment.isFinal)) throw new Error('Notes require a fully finalized transcript.')
  const chunks: string[] = []
  let lines: string[] = [], size = 0
  for (const segment of segments) {
    if (!segment.text.trim()) continue
    const encode = (text:string) => JSON.stringify({ id: segment.id, startMs: segment.startMs, endMs: segment.endMs, source: segment.source,
      speaker: transcriptSpeaker(segment, speakerNames), text })
    // Very small limits are retained for legacy diagnostic callers. Real settings
    // have a 1000-character minimum; split long utterances without dropping text.
    const width = maximum >= 1000 && encode(segment.text).length>maximum ? Math.max(1,Math.floor((maximum-2*encode('').length-2)/3)) : segment.text.length
    for (let offset=0;offset<segment.text.length;offset+=width) {
      const line = encode(segment.text.slice(offset,offset+width))
      if (lines.length && size + line.length + 1 > maximum) {
        chunks.push(lines.join('\n'))
        const tail=lines.at(-1)!
        lines = overlap>0 && tail.length+line.length+2<=maximum ? [tail] : []
        size=lines.reduce((total,item)=>total+item.length+1,0)
      }
      lines.push(line); size += line.length + 1
    }
  }
  if (lines.length) chunks.push(lines.join('\n'))
  return chunks
}
