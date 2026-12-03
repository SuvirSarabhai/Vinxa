import { z } from 'zod'
import { transcriptSegmentSchema } from './schemas'
export const audioImportChannel='audio-import:command'
export const audioImportCommandSchema=z.discriminatedUnion('type',[
  z.object({type:z.enum(['view','choose','generate','cancel','clear','save'])}).strict(),
  z.object({type:z.literal('export'),format:z.enum(['txt','srt','vtt'])}).strict()
])
export type AudioImportCommand=z.infer<typeof audioImportCommandSchema>
export const audioImportViewSchema=z.object({
  status:z.enum(['empty','ready','processing','completed','failed','cancelled']),
  file:z.object({name:z.string(),size:z.number(),durationMs:z.number()}).nullable(),
  message:z.string(),mode:z.enum(['offline','online']),model:z.string(),
  processedSeconds:z.number().nullable(),segments:z.array(transcriptSegmentSchema),savedMeetingId:z.string().nullable()
})
export type AudioImportView=z.infer<typeof audioImportViewSchema>
export interface AudioImportApi { command(value:AudioImportCommand):Promise<AudioImportView> }
function cueTime(ms:number,separator:string):string {
  const n=Math.round(ms)
  return `${String(Math.floor(n/3600000)).padStart(2,'0')}:${String(Math.floor(n/60000)%60).padStart(2,'0')}:${String(Math.floor(n/1000)%60).padStart(2,'0')}${separator}${String(n%1000).padStart(3,'0')}`
}
export function transcriptExport(segments:AudioImportView['segments'],format:'txt'|'srt'|'vtt'):string {
  if(format==='txt')return segments.map(s=>s.text).join('\n')+'\n'
  if(segments.some(s=>s.endMs<=s.startMs))throw new Error('This transcript does not contain usable cue timestamps. Export TXT instead.')
  return (format==='vtt'?'WEBVTT\n\n':'')+segments.map((s,i)=>`${i+1}\n${cueTime(s.startMs,format==='srt'?',':'.')} --> ${cueTime(s.endMs,format==='srt'?',':'.')}\n${format==='vtt'?s.text.replaceAll('&','&amp;').replaceAll('<','&lt;'):s.text}\n`).join('\n')
}
