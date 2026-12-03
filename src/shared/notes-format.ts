import type { MeetingDetail } from './meetings'

/** Presentation only: older saved records may contain transcript UI artifacts. */
export function recordText(value:string, speakerNames:string[] = []):string {
  let text=value.replace(/\[(?:\d{1,2}:)?\d{1,2}:\d{2}(?:\.\d+)?\]\s*/g,'')
    .replace(/\[[^\]]*\]\([^)]*transcript[^)]*\)/gi,'')
    .replace(/\[[^\]]*\]\(#passage-[^)]*\)/gi,'')
    .replace(/\b(?:view in transcript|see transcript)\b[.!]?/gi,'')
  const names=[...new Set([...speakerNames,'Speaker\\s+\\d+'])].filter(Boolean)
    .map(name=>name.startsWith('Speaker\\s+') ? name : name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'))
  if(names.length){
    const who='(?:'+names.join('|')+')'
    text=text.replace(new RegExp('^\\s*'+who+'\\s*:\\s*','gim'),'')
      .replace(new RegExp('\\b'+who+'\\s+(?:said|asked|noted|mentioned|reported|suggested|confirmed)\\s+(?:that\\s+)?','gi'),'')
  }
  text=text.replace(/\bSpeaker\s+\d+\b\s*(?:[:—–-]\s*)?/gi,'')
  return text.trim()
}

export function actionSentence(action: {task:string; owner:string|null; due:string|null}):string {
  const owner = (action.owner?.trim() || 'Unassigned').replace(/[:\r\n]+/g,' ')
  const task = action.task.trim().replace(/[\r\n]+/g,' ')
  return owner+': '+task+(action.due ? ' (Due: '+action.due.trim().replace(/[\r\n]+/g,' ')+')' : '')
}

type TopicWithBullets = {title:string; bullets:{text:string; sourceIds:string[]}[]}
const discussionSignals = /\b(?:background|update|status|ready|available|compared|comparison|evaluated|evidence|tested|measurement|observed|finding|gap|concern|risk|issue|problem|blocked|blocker|suggest(?:ed|ion)?|propos(?:ed|al)|possible|consider(?:ed)?|alternative|because|reason|impact|tradeoff|performance|latency|dependenc(?:y|ies)|depends|constraint|unclear|unresolved|needs?)\b/i
const overlapStopWords = new Set(['a','an','and','are','as','at','be','been','by','for','from','in','is','it','of','on','or','the','to','was','were','will','with'])
function overlapWords(value:string):Set<string> {
  return new Set((value.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu)??[])
    .filter(word=>!overlapStopWords.has(word))
    .map(word=>word.replace(/(?:ing|ed|es|s)$/,'').replace(/e$/,'')))
}
function repeatsOutcome(bullet:string, outcomes:readonly Set<string>[]):boolean {
  if(discussionSignals.test(bullet))return false
  const tokens=overlapWords(bullet)
  if(tokens.size<2)return false
  return outcomes.some(outcome=>{
    const common=[...tokens].filter(word=>outcome.has(word)).length
    return common>=2 && common/tokens.size>=2/3 && tokens.size-common<=2
  })
}

/** Keep distinct discussion context while removing outcome-only generated bullets. */
export function discussionNotes<T extends TopicWithBullets>(notes:readonly T[],decisions:readonly string[],
  actions:readonly {task:string;owner:string|null;due:string|null}[],speakerNames:readonly string[]=[]):T[] {
  const clean=(value:string)=>recordText(value,[...speakerNames])
  const outcomes=[...decisions,...actions.map(action=>[action.task,action.owner,action.due].filter(Boolean).join(' '))].map(value=>overlapWords(clean(value)))
  const seen=new Set<string>()
  return notes.map(note=>({...note,bullets:note.bullets.filter(bullet=>{
    const cleaned=clean(bullet.text)
    const normalized=cleaned.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim()
    if(seen.has(normalized) || repeatsOutcome(cleaned,outcomes))return false
    seen.add(normalized)
    return true
  })} as T)).filter(note=>note.bullets.length)
}

export function markdownText(value:string):string {
  return value.replace(/[\\`*_{}[\]()<>#+.!|~-]/g, '\\$&').replace(/\r?\n/g, '  \n')
}
/** Single source of content and order for copy, Markdown and PDF. */
export function notesText(detail: MeetingDetail, markdown = false): string {
  const speakers=Object.values(detail.speakers)
  const e = (s:string) => markdown ? markdownText(recordText(s,speakers)) : recordText(s,speakers)
  const heading = (title:string, depth = 2) => (markdown ? '#'.repeat(depth)+' ' : '')+title
  const notes=detail.intelligence?.origins.notes==='edited' ? detail.insights?.notes ?? [] : discussionNotes(detail.insights?.notes ?? [],detail.insights?.decisions.map(d=>d.text) ?? [],detail.actions,speakers)
  return [heading('Summary'), '', e(detail.insights?.summary ?? 'Notes are not available.'), '', heading('Notes'), '',
    ...(notes.length ? notes.flatMap(note => [heading(e(note.title), 3), ...note.bullets.map(b => '- '+e(b.text)), '']) : ['No separate discussion points were recorded.', '']),
    heading('Decisions'), '', ...(detail.insights?.decisions.length ? detail.insights.decisions.map(d => '- '+e(d.text)) : ['No confirmed decisions were recorded.']), '',
    heading('Actions'), '', ...(detail.actions.length ? detail.actions.map(a => '- ['+(a.status==='done' ? 'x' : ' ')+'] '+(markdown ? markdownText(actionSentence({...a,task:recordText(a.task,speakers)})) : actionSentence({...a,task:recordText(a.task,speakers)}))) : ['No action items were recorded.']), ''
  ].join('\n')
}
