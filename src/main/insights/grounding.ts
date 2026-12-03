import type { TranscriptSegment } from '../../shared/contracts'
import type { CitedNotes } from './prompts'
import { recordText } from '../../shared/notes-format'
import {transcriptSpeaker} from '../../shared/speaker-label'

const uncertainty = /\b(?:maybe|perhaps|might|could|suggest|suggested|propose|proposed|consider|considering|what if|should we)\b/i
const commitment = /\b(?:i will|i'll|we will|we'll|will|shall|assigned|tasked|responsible|please|let's|action item|committed|commit to)\b|करूँगा|करूंगी|करेंगे|भेजूँगा|भेजेगी|करना है/i
const confirmation = /\b(?:decided|agreed|approved|confirmed|accepted|resolved|finalized|finalised|signed off|go ahead|let's proceed|let's do|we will use|we'll use|we will ship|we'll ship|we will adopt|we'll adopt)\b|(?:^|[.!?]\s*)yes\s*[,!.]?\s*(?:proceed|approve|agreed|let's)|तय|सहमत|मंजूर|स्वीकृत|हाँ\s*[,!.]?\s*(?:ठीक|करें)/i
const negatedConfirmation = /\b(?:not|never|didn't|did not|wasn't|was not|isn't|is not|haven't|have not|cannot|can't)\s+(?:decided|agreed|approved|confirmed|accepted|resolved|finalized|finalised|signed off|go ahead)\b/gi
const wordsToIgnore = new Set(['about','after','again','agree','agreed','approved','before','complete','confirmed','decision','decided','during','follow','from','have','into','meeting','next','only','proceed','should','that','their','them','there','these','this','through','will','with'])

function plain(value:string):string {return value.toLocaleLowerCase().normalize('NFKC').replace(/[’‘]/g,"'").replace(/\s+/g,' ').trim()}
function words(value:string):string[] {return plain(value).match(/[\p{L}\p{N}]+/gu)??[]}
function stem(value:string):string {return value.replace(/(?:ing|ed|es|s)$/,'').replace(/e$/,'')}
function key(value:string):string {return words(value).join(' ')}
function numbers(value:string):string[] {return (value.match(/\d[\d,]*(?:\.\d+)?/g)??[]).map(n=>n.replaceAll(',',''))}
function numbersSupported(value:string,evidence:string):boolean {return numbers(value).every(n=>numbers(evidence).includes(n))}
function hasContentOverlap(claim:string,evidence:string):boolean {
  // Translation from Hindi to English cannot be checked lexically here.
  if(!/[a-z]{4}/i.test(evidence))return true
  const source=new Set(words(evidence).map(stem))
  const salient=words(claim).filter(w=>w.length>=4&&!wordsToIgnore.has(w))
  return !salient.length || salient.some(w=>source.has(stem(w)))
}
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
  return new RegExp(`(?:\\b(?:due(?: on)?|deadline(?: is)?|by|before|on|no later than)\\b.{0,25}${date}|${date}\\s*(?:तक|को))`,'iu').test(normalized)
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

/** Conservative post-generation checks. Evidence IDs remain internal metadata. */
export function groundClaims(value:CitedNotes,segments:Map<string,TranscriptSegment>,speakerNames:string[]=[],names?:{mic:string;system:string;[id:string]:string}):CitedNotes {
  const clean=(text:string)=>recordText(text,speakerNames)
  const prepared:CitedNotes={...value,summary:clean(value.summary),
    decisions:value.decisions.map(item=>({...item,text:clean(item.text)})).filter(item=>item.text),
    actionItems:value.actionItems.map(item=>({...item,task:clean(item.task)})).filter(item=>item.task),
    notes:value.notes?.map(note=>({...note,title:clean(note.title),bullets:note.bullets.map(b=>({...b,text:clean(b.text)})).filter(b=>b.text)}))
      .filter(note=>note.title&&note.bullets.length)}
  if(!prepared.summary)prepared.summarySourceId=null
  const ordered=[...segments.entries()]
  const context=(id:string)=>{
    const index=ordered.findIndex(([key])=>key===id)
    const current=ordered[index]?.[1]
    if(!current)return {current:'',nearby:''}
    const adjacent=[ordered[index-1]?.[1],current,ordered[index+1]?.[1]].filter((s):s is TranscriptSegment=>
      !!s && s.startMs<=current.endMs+30000 && s.endMs>=current.startMs-30000)
    return {current:current.text,nearby:adjacent.map(s=>s.text).join(' ')}
  }
  const decisions=prepared.decisions.filter(item=>{
    const {current,nearby}=context(item.sourceId)
    if(!current || !numbersSupported(item.text,nearby) || !hasContentOverlap(item.text,nearby))return false
    // The cited utterance must confirm this choice, rather than another
    // option in the same utterance or a nearby approval of an earlier proposal.
    return current.split(/\b(?:but|however)\b|[.;]/i).some(clause => confirmed(clause) &&
      (hasStrongOverlap(item.text,clause) ||
        (!words(clause).some(w=>w.length>=4&&!wordsToIgnore.has(w)) && hasContentOverlap(item.text,nearby))))
  })
  const actionItems=prepared.actionItems.flatMap(item=>{
    const {current,nearby}=context(item.sourceId)
    if(!current || !commitment.test(current) || /\b(?:will not|won't|shall not|not assigned|no one will)\b/i.test(current) ||
      (uncertainty.test(current) && !/\b(?:will|shall|assigned|please|committed)\b/i.test(current)))return []
    const task=clearTask(item.task,item.owner)
    if(!actionable(task) || !numbersSupported(task,nearby) || !hasContentOverlap(task,nearby))return []
    const source=segments.get(item.sourceId)!
    const speaker=names?transcriptSpeaker(source,names):null
    const selfCommitment=speaker&&speaker!=='Unknown'&&item.owner?.toLocaleLowerCase()===speaker.toLocaleLowerCase()&&
      /(?:^|[.!?]\s*)(?:(?:yes|okay|ok|sure)[,\s]+)?(?:i\s+(?:will|shall)|i['’]ll|मैं\s)/i.test(current)
    const owner=item.owner&&(assignedOwner(item.owner,current)||selfCommitment)?item.owner:null
    const due=item.due&&explicitDue(item.due,current)?item.due:null
    return [{...item,task,owner,due}]
  })
  const notes=prepared.notes?.map(note=>({...note,bullets:note.bullets.filter(bullet=>
    numbersSupported(bullet.text,bullet.sourceIds.map(id=>segments.get(id)?.text??'').join(' ')))})).filter(note=>note.bullets.length)
  return {...prepared,decisions,actionItems,...(notes?{notes}:{})}
}
