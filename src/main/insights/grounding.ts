import type { TranscriptSegment } from '../../shared/contracts'
import type { CitedNotes } from './prompts'
import { recordText } from '../../shared/notes-format'
import {transcriptSpeaker} from '../../shared/speaker-label'

const uncertainty = /\b(?:maybe|perhaps|might|could|suggest|suggested|propose|proposed|consider|considering|what if|should we)\b/i
const commitment = /\b(?:i will|i'll|we will|we'll|will|shall|assigned|tasked|responsible|please|let's|action item|committed|commit to|(?:have |has )?(?:decided|agreed|committed) to)\b|करूँगा|करूंगी|करेंगे|भेजूँगा|भेजेगी|करना है/i
const confirmation = /\b(?:decided|agreed|approved|confirmed|accepted|resolved|finalized|finalised|signed off|go ahead|let's proceed|let's do|we will use|we'll use|we will ship|we'll ship|we will adopt|we'll adopt)\b|(?:^|[.!?]\s*)yes\s*[,!.]?\s*(?:proceed|approve|agreed|let's)|तय|सहमत|मंजूर|स्वीकृत|हाँ\s*[,!.]?\s*(?:ठीक|करें)/i
const negatedConfirmation = /\b(?:not|never|didn't|did not|wasn't|was not|isn't|is not|haven't|have not|cannot|can't)\s+(?:decided|agreed|approved|confirmed|accepted|resolved|finalized|finalised|signed off|go ahead)\b/gi
const wordsToIgnore = new Set(['about','after','again','agree','agreed','approved','before','complete','confirmed','decision','decided','during','follow','from','have','into','meeting','next','only','proceed','should','that','their','them','there','these','this','through','will','with'])

function plain(value:string):string {return value.toLocaleLowerCase().normalize('NFKC').replace(/[’‘]/g,"'").replace(/\s+/g,' ').trim()}
function words(value:string):string[] {return plain(value).match(/[\p{L}\p{N}]+/gu)??[]}
function stem(value:string):string {return value.replace(/(?:ing|ed|es|s)$/,'').replace(/e$/,'')}
function key(value:string):string {return words(value).join(' ')}
function numbers(value:string):string[] {return (value.match(/\d[\d,]*(?:\.\d+)?/g)??[]).map(n=>n.replaceAll(',',''))}
function numbersSupported(value:string,evidence:string):boolean {return numbers(value).every(n=>numbers(evidence).includes(n))}
function hasStrongOverlap(claim:string,evidence:string):boolean {
  if(!/[a-z]{4}/i.test(evidence))return true
  const source=new Set(words(evidence).map(stem))
  const salient=[...new Set(words(claim).filter(w=>w.length>=4&&!wordsToIgnore.has(w)))]
  const matches=salient.filter(w=>source.has(stem(w))).length
  return !salient.length || matches>=Math.ceil(salient.length*0.6) ||
    (matches>=1 && numbers(claim).length>0 && numbersSupported(claim,evidence))
}
function confirmed(text:string):boolean {return confirmation.test(text.replace(negatedConfirmation,''))}
function assignedOwner(owner:string,text:string):boolean {
  const escaped=owner.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')
  const person=`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`
  return new RegExp(`(?:${person}.{0,45}(?:\\b(?:will|shall|please|is assigned|is responsible|to (?:send|build|complete|review|prepare|deliver))\\b|करेंगे|करेगा|करेगी|भेजेंगे|भेजेगी)|\\b(?:assigned|tasked|responsible)\\b.{0,45}${person})`,'iu').test(text)
}
function explicitDue(due:string,text:string):boolean {
  const normalized=plain(text), deadline=plain(due)
  if(!deadline || !normalized.includes(deadline))return false
  const escaped=deadline.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')
  const date=`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`
  return new RegExp(`(?:\\b(?:due(?: on)?|deadline(?: is)?|by|before|on|in|no later than)\\b.{0,25}${date}|${date}\\s*(?:तक|को))`,'iu').test(normalized)
}
function clearTask(task:string,owner:string|null):string {
  let cleaned=task.trim()
  if(owner){
    const escaped=owner.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')
    cleaned=cleaned.replace(new RegExp(`^${escaped}\\s+(?:will|shall|must)\\s+`,'i'),'')
  }
  cleaned=cleaned.replace(/^(?:i|we)\s+(?:will|shall|must)\s+/i,'')
  return cleaned ? cleaned[0].toLocaleUpperCase()+cleaned.slice(1) : cleaned
}
function actionable(task:string):boolean {
  const normalized=key(task)
  return words(task).length>=2 && !/^(?:follow up|discuss|review|look into|check|handle|do it|take care of it)$/.test(normalized)
}

/** Exact sentence evidence reconstructed across contiguous ASR fragments. */
export function claimContexts(segments:Map<string,TranscriptSegment>):(id:string)=>string[] {
  // ASR entries are transport fragments, not complete sentences. Reconstruct
  // only contiguous speech from the same identified speaker/source, then keep
  // the sentences touching the citation. Never borrow another turn's approval.
  const ordered=[...segments.entries()].sort((a,b)=>a[1].startMs-b[1].startMs || a[1].endMs-b[1].endMs)
  return (id:string):string[]=>{
    const index=ordered.findIndex(([key])=>key===id), current=ordered[index]?.[1]
    if(!current)return []
    const continues=(left:TranscriptSegment,right:TranscriptSegment)=>
      !!left.speakerId && left.speakerId!=='unknown' && left.speakerId===right.speakerId && left.source===right.source &&
      right.startMs-left.endMs<=2500 && right.startMs>=left.startMs && right.endMs-left.startMs<=30000
    let first=index,last=index
    while(first>0 && index-first<8 && current.endMs-ordered[first-1][1].startMs<=30000 && continues(ordered[first-1][1],ordered[first][1]))first--
    while(last+1<ordered.length && last-index<8 && ordered[last+1][1].endMs-current.startMs<=30000 && continues(ordered[last][1],ordered[last+1][1]))last++
    let text='',start=0,end=0
    for(let i=first;i<=last;i++){
      if(text)text+=' '
      if(i===index)start=text.length
      text+=ordered[i][1].text
      if(i===index)end=text.length
    }
    const sentences=[...text.matchAll(/[^.!?।;]+(?:[.!?।;]+|$)/gu)]
    return sentences.filter(part=>part.index!<end && part.index!+part[0].length>start)
      .flatMap(part=>part[0].split(/\b(?:but|however)\b/i)).map(part=>part.trim()).filter(Boolean)
  }
}

/** Conservative post-generation checks. Evidence IDs remain internal metadata. */
export function groundClaims(value:CitedNotes,segments:Map<string,TranscriptSegment>,speakerNames:string[]=[],names?:{mic:string;system:string;[id:string]:string}):CitedNotes {
  const clean=(text:string)=>recordText(text,speakerNames)
  const prepared:CitedNotes={...value,summary:clean(value.summary),
    decisions:value.decisions.map(item=>({...item,text:clean(item.text)})).filter(item=>item.text),
    actionItems:value.actionItems.map(item=>({...item,task:clean(item.task)})).filter(item=>item.task),
    notes:value.notes?.map(note=>({...note,title:clean(note.title),bullets:note.bullets.map(b=>({...b,text:clean(b.text)})).filter(b=>b.text)}))
      .filter(note=>note.title&&note.bullets.length)}
  if(!prepared.summary)prepared.summarySourceId=null
  const context=claimContexts(segments)
  const decisions=prepared.decisions.flatMap(item=>{
    const evidence=context(item.sourceId).find(clause=>confirmed(clause) &&
      numbersSupported(item.text,clause) && hasStrongOverlap(item.text,clause))
    return evidence ? [{...item,evidence_quote:evidence}] : []
  })
  const actionItems=prepared.actionItems.flatMap(item=>{
    const task=clearTask(item.task,item.owner)
    if(!actionable(task))return []
    const evidence=context(item.sourceId).find(clause=>commitment.test(clause) &&
      !/\b(?:will not|won't|shall not|not assigned|no one will|(?:not|never) (?:decided|agreed|committed))\b/i.test(clause) &&
      !(uncertainty.test(clause) && !/\b(?:will|shall|assigned|please|committed)\b/i.test(clause)) &&
      numbersSupported(task,clause) && hasStrongOverlap(task,clause))
    if(!evidence)return []
    const source=segments.get(item.sourceId)!
    const speaker=names?transcriptSpeaker(source,names):null
    const selfCommitment=speaker&&speaker!=='Unknown'&&item.owner?.toLocaleLowerCase()===speaker.toLocaleLowerCase()&&
      /(?:^|[.!?]\s*)(?:(?:yes|okay|ok|sure)[,\s]+)?(?:i\s+(?:will|shall|(?:have )?(?:decided|agreed|committed) to)|i['’]ll|मैं\s)/i.test(evidence)
    const owner=item.owner&&(assignedOwner(item.owner,evidence)||selfCommitment)?item.owner:null
    const due=item.due&&explicitDue(item.due,evidence)?item.due:null
    return [{...item,task,owner,due,evidence_quote:evidence}]
  })
  const notes=prepared.notes?.map(note=>({...note,bullets:note.bullets.filter(bullet=>
    numbersSupported(bullet.text,bullet.sourceIds.map(id=>segments.get(id)?.text??'').join(' ')))})).filter(note=>note.bullets.length)
  return {...prepared,decisions,actionItems,...(notes?{notes}:{})}
}
