import { z } from 'zod'
import { meetingInsightsSchema, transcriptSegmentSchema } from '../../shared/schemas'

const annotation = z.object({text:z.string().min(1), aliases:z.array(z.string()).default([]), sourceIds:z.array(z.string()).min(1)})
export const notesEvaluationSchema = z.object({
  meetings:z.array(z.object({
    id:z.string(), transcript:z.array(transcriptSegmentSchema),
    expected:z.object({decisions:z.array(annotation), actions:z.array(annotation.extend({owner:z.string().nullable(),due:z.string().nullable()}))}),
    actual:z.object({insights:meetingInsightsSchema, sources:z.object({summary:z.string().nullable(),decisions:z.array(z.string()),actions:z.array(z.string())})})
  })).min(5)
})
type Counts={predicted:number;expected:number;matched:number;citations:number;correctCitations:number;owners:number;correctOwners:number;dates:number;correctDates:number}
const counts=():Counts=>({predicted:0,expected:0,matched:0,citations:0,correctCitations:0,owners:0,correctOwners:0,dates:0,correctDates:0})
const normalize=(text:string)=>text.normalize('NFKC').toLocaleLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu,' ').trim()
const ratio=(n:number,d:number)=>d ? Math.round(n/d*10000)/10000 : null

/** Deterministic annotated-claim scoring. Paraphrases must be annotated as
 * aliases: this deliberately does not use another LLM to judge itself. */
export function evaluateNotes(input:unknown) {
  const data=notesEvaluationSchema.parse(input), total={decisions:counts(),actions:counts()}
  const meetings=data.meetings.map(meeting=>{
    const validIds=new Set(meeting.transcript.filter(s=>s.isFinal && s.meetingId===meeting.id).map(s=>s.id))
    for(const kind of ['decisions','actions'] as const)for(const gold of meeting.expected[kind])if(gold.sourceIds.some(id=>!validIds.has(id)))throw new Error('An annotation cites an unknown segment in '+meeting.id)
    const result={decisions:counts(),actions:counts()}
    for(const kind of ['decisions','actions'] as const){
      const actual=kind==='decisions' ? meeting.actual.insights.decisions.map(d=>({text:d.text,owner:null,due:null})) : meeting.actual.insights.actionItems.map(a=>({text:a.task,owner:a.owner,due:a.due}))
      const expected=meeting.expected[kind], used=new Set<number>(), c=result[kind]
      c.predicted=actual.length;c.expected=expected.length
      actual.forEach((claim,i)=>{
        const source=meeting.actual.sources[kind][i]
        const match=expected.findIndex((gold,j)=>!used.has(j)&&[gold.text,...gold.aliases].some(text=>normalize(text)===normalize(claim.text)))
        c.citations++
        if(match<0)return
        used.add(match);c.matched++
        const gold=expected[match]
        if(validIds.has(source)&&gold.sourceIds.includes(source))c.correctCitations++
        if(kind==='actions' && 'owner' in gold && 'due' in gold){
          c.owners++;if(claim.owner===gold.owner)c.correctOwners++
          c.dates++;if(claim.due===gold.due)c.correctDates++
        }
      })
      for(const key of Object.keys(c) as (keyof Counts)[])total[kind][key]+=c[key]
    }
    return {id:meeting.id,...result}
  })
  const metrics=(c:Counts)=>({...c,precision:ratio(c.matched,c.predicted),recall:ratio(c.matched,c.expected),citationCorrectness:ratio(c.correctCitations,c.citations),ownerAccuracy:ratio(c.correctOwners,c.owners),dateAccuracy:ratio(c.correctDates,c.dates)})
  return {meetingCount:meetings.length,method:'Exact normalized claim or annotated alias match; citation correctness requires the annotated supporting segment. Human review is required for unannotated paraphrases.',decisions:metrics(total.decisions),actions:metrics(total.actions),meetings}
}
