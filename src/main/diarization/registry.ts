import { randomUUID } from 'node:crypto'
import type { Attribution, SpeakerTurn } from '../../shared/diarization'

export interface Speaker {
  id: string; displayName: string; source: 'mic'|'system'; status: 'tentative'|'confirmed';
  centroid: number[]; observations: number; mergedInto: string|null
}
export const unknown: Attribution = { speakerId: 'unknown', confidence: 0, status: 'unknown' }
export function cosine(a: number[], b: number[]): number {
  if (a.length !== b.length || !a.length) return -1
  let dot=0, aa=0, bb=0
  for (let i=0;i<a.length;i++) { dot+=a[i]*b[i]; aa+=a[i]*a[i]; bb+=b[i]*b[i] }
  return aa && bb ? dot / Math.sqrt(aa*bb) : -1
}
export class SpeakerRegistry {
  constructor(readonly speakers: Speaker[] = [], readonly threshold = 0.65) {}
  assign(vector: number[], source: 'mic'|'system', speechMs: number): Attribution {
    if (speechMs < 1200 || vector.length < 16 || vector.length > 1024 || !vector.every(Number.isFinite) || cosine(vector, vector) < 0.99) return {...unknown}
    const ranked = this.speakers.filter(s=>s.source===source && s.centroid.length)
      .map(s=>({s, score: cosine(s.centroid,vector)})).sort((a,b)=>b.score-a.score)
    const first = ranked[0], second = ranked.find(r=>r.s.id !== first?.s.id && (r.s.mergedInto ?? r.s.id) !== (first?.s.mergedInto ?? first?.s.id))
    if (first && first.score >= this.threshold) {
      if (second && first.score-second.score < 0.10) return {...unknown}
      const s=first.s
      s.observations++
      // Only strong matches can alter an existing voice prototype.
      if (first.score >= this.threshold+0.08) s.centroid=s.centroid.map((v,i)=>v*0.9+vector[i]*0.1)
      s.status='confirmed'
      const target=this.speakers.find(t=>t.id===(s.mergedInto ?? s.id)) ?? s
      target.status='confirmed'
      return {speakerId:target.id, confidence:Math.max(0,Math.min(1,first.score)), status:'confirmed'}
    }
    // A near miss is not enough evidence to invent another speaker.
    if ((first && first.score > this.threshold-0.15) || this.speakers.length >= 64) return {...unknown}
    const s:Speaker={id:'spk-'+randomUUID(),displayName:'Speaker '+(this.speakers.length+1),source,
      status:'tentative',centroid:[...vector],observations:1,mergedInto:null}
    this.speakers.push(s)
    return {speakerId:s.id,confidence:0.5,status:'tentative'}
  }
}
/** Union intervals prevents overlapping windows from double counting evidence. */
function covered(intervals: [number,number][]): number {
  let total=0, end=-1
  for(const [a,b] of intervals.sort((x,y)=>x[0]-y[0])) {total+=Math.max(0,b-Math.max(a,end)); end=Math.max(end,b)}
  return total
}
export function alignSpeaker(segment: {source:'mic'|'system';startMs:number;endMs:number}, turns:SpeakerTurn[]):Attribution {
  const duration=segment.endMs-segment.startMs
  if(duration<=0)return {...unknown}
  const groups=new Map<string,{intervals:[number,number][];confidence:number;status:Attribution['status']}>()
  for(const t of turns){
    if(t.source!==segment.source || t.speakerId==='unknown')continue
    const a=Math.max(t.startMs,segment.startMs), b=Math.min(t.endMs,segment.endMs)
    if(b<=a)continue
    const g=groups.get(t.speakerId) ?? {intervals:[],confidence:1,status:'confirmed'}
    g.intervals.push([a,b]);g.confidence=Math.min(g.confidence,t.confidence)
    if(t.status==='manual')g.status='manual'
    else if(t.status==='tentative'&&g.status!=='manual')g.status='tentative'
    groups.set(t.speakerId,g)
  }
  const ranked=[...groups].map(([speakerId,g])=>({speakerId,...g,coverage:covered(g.intervals)})).sort((a,b)=>b.coverage-a.coverage)
  const best=ranked[0]
  if(!best || best.coverage<duration*0.65 || (ranked[1]?.coverage??0)>duration*0.2)return {...unknown}
  return {speakerId:best.speakerId,status:best.status,confidence:best.confidence*(best.coverage/duration)}
}
