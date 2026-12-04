import type { TranscriptSegment } from '../../shared/contracts'
import { citedNotesSchema, notesResponseSchema, sectionResponseSchema, sectionPrompt } from './prompts'
import type { CitedNotes } from './prompts'
import type { NotesProvider, NotesGenerationResult } from '../../shared/meetings'
import { transcriptChunks } from './chunking'
import { transcriptPrompt, consolidationPrompt } from './prompts'
import { ProviderUnavailable } from './http'
import { InvalidProviderResponse } from './http'
import { z, ZodError } from 'zod'
import { groundClaims, claimContexts } from './grounding'
import { discussionNotes } from '../../shared/notes-format'
import type { IntelligenceSection } from '../../shared/intelligence'
import { createHash } from 'node:crypto'
import type { ProcessingProgress } from '../../shared/processing-progress'

export interface NotesCheckpoint { get(key: string): unknown; put(key: string, value: CitedNotes): void }
type TopicNote=NonNullable<CitedNotes['notes']>[number]

export async function generateNotes(provider: NotesProvider, transcript: TranscriptSegment[], chunkCharacters: number, signal?: AbortSignal, language: 'en'|'hi'|'original' = 'en',
  speakerNames:{mic:string;system:string;[id:string]:string}={mic:'You',system:'Remote'},section:IntelligenceSection|'all'='all', checkpoint?: NotesCheckpoint,
  progress?: (value: ProcessingProgress) => void): Promise<NotesGenerationResult> {
  const metrics: NotesGenerationResult['metrics'] = []
  try {
    signal?.throwIfAborted()
    // Short references keep prompts small even when stored segment IDs are UUIDs.
    const segments = new Map(transcript.map((segment, index) => [String(index + 1), segment]))
    const evidenceContexts = claimContexts(segments)
    // Remote adapters use a bounded working budget; local context is explicitly
    // configured by the adapter. Count UTF-8 bytes as an upper bound on tokens.
    const contextTokens = provider.contextTokens ?? 32768
    const outputTokens = provider.outputTokens ?? 4096
    const inputBudget = contextTokens - outputTokens - 1024
    const budget = Math.min(chunkCharacters, Math.max(1000,inputBudget-5000))
    const chunks = transcriptChunks(Array.from(segments, ([id, segment]) => ({ ...segment, id })), budget, speakerNames, Math.floor(budget/5))
    // A long Summary request needs detailed intermediate evidence, not a chain
    // of increasingly compressed summaries. Only the requested section is saved.
    if (section === 'summary' && chunks.length > 1) section = 'all'
    const people = [...new Set(transcript.map(s=>speakerNames[s.speakerId ?? ''] ?? speakerNames[s.source]).filter(Boolean))]
    const recordRules = '\nReport depth must reflect evidence density, topic count and complexity, without a fixed word limit. Cover beginning, middle and end. Short discussions should stay concise; technical discussions must retain specifics. Use meaningful Markdown headings and explanatory paragraphs in Summary, chronological topic headings and detailed bullets in Notes. Do not invent irrelevant sections. Write English.\nPARTICIPANT_NAMES_JSON\n'+JSON.stringify(people)
    if (!chunks.length) return { status: 'completed', insights: { summary: '', decisions: [], actionItems: [] },
      message: 'The transcript is empty.', metrics }
    progress?.({stage:'provider',completed:0,total:null,message:'Checking the selected AI provider…'})
    const availability = await provider.available(signal)
    signal?.throwIfAborted()
    if (!availability.available) return { status: 'pending', message: availability.message ?? 'Notes provider unavailable.', metrics }
    function sourceIds(notes: CitedNotes): string[] {
      return [notes.summarySourceId, ...notes.decisions.map(item => item.sourceId), ...notes.actionItems.map(item => item.sourceId), ...(notes.notes ?? []).flatMap(note => note.bullets.flatMap(b => b.sourceIds))]
        .filter((id): id is string => id !== null)
    }
    function requestFits(prompt:string, allowed:Set<string>):boolean {
      const ids=[...allowed]
      const schema=section==='all' ? notesResponseSchema(provider.name!=='openai',ids) : sectionResponseSchema(provider.name!=='openai',ids,section)
      return Buffer.byteLength(prompt+recordRules+JSON.stringify(ids)+JSON.stringify(z.toJSONSchema(schema)),'utf8')+512 <= inputBudget
    }
    function mergeRecords(pair:CitedNotes[]):CitedNotes {
      const unique=<T,>(items:T[])=>[...new Map(items.map(item=>[JSON.stringify(item),item])).values()]
      return {summary:unique(pair.map(item=>item.summary).filter(Boolean)).join('\n\n'),summarySourceId:pair.find(item=>item.summarySourceId)?.summarySourceId ?? null,
        notes:unique(pair.flatMap(item=>item.notes ?? [])), decisions:unique(pair.flatMap(item=>item.decisions)), actionItems:unique(pair.flatMap(item=>item.actionItems))}
    }
    async function validated(prompt: string, phase: string, allowed: Set<string>, requiredNotes: TopicNote[] = []): Promise<CitedNotes> {
      if (!allowed.size) throw new Error(phase + ': no supporting evidence is available for this notes request.')
      const allowedSourceIds = [...allowed]
      const key = createHash('sha256').update(JSON.stringify([4, provider.name, provider.model, transcript,
        speakerNames, language, section, recordRules, prompt, allowedSourceIds, requiredNotes])).digest('hex')
      const cached = citedNotesSchema.safeParse(checkpoint?.get(key))
      if (cached.success && sourceIds(cached.data).every(id => allowed.has(id))) {
        signal?.throwIfAborted()
        return cached.data
      }
      const referenceInstructions = '\nALLOWED_REFERENCE_IDS_JSON\n' + JSON.stringify(allowedSourceIds) +
        (section==='all'||section==='summary' ? '\nCopy reference strings exactly from this list. For a nonempty summary select one representative supporting reference. Do not output null for a nonempty summary.' : '\nCopy reference strings exactly from this list.')
      const responseSchema=section==='all' ? undefined : z.toJSONSchema(sectionResponseSchema(provider.name!=='openai',allowedSourceIds,section))
      const schema = responseSchema ?? z.toJSONSchema(notesResponseSchema(provider.name!=='openai',allowedSourceIds))
      if (Buffer.byteLength(prompt + recordRules + referenceInstructions + JSON.stringify(schema),'utf8') > inputBudget) throw new Error('This report exceeds the model’s safe input budget. Saved content is retained. Use a larger-context model or smaller transcript chunks.')
      let validationError = ''
      for (let attempt = 0; attempt < 2; attempt++) {
        signal?.throwIfAborted()
        const started = performance.now()
        let responded = false
        try {
          const response = await provider.generate({ allowedSourceIds, signal, ...(responseSchema ? {responseSchema} : {}),
            prompt: prompt + recordRules + referenceInstructions + (validationError ? '\nCorrect this validation error and return the complete JSON again: ' + validationError : '') })
          responded = true
          signal?.throwIfAborted()
          metrics.push({ phase, ...response.metrics, retries: attempt })
          const raw: unknown = JSON.parse(response.content)
          let parsed: unknown = raw
          if(section!=='all') {
            if(!raw || typeof raw!=='object')throw new Error('Return the requested section as a JSON object.')
            const fields=section==='summary' ? ['summary','summarySourceId'] : [section==='notes' ? 'notes' : section==='decisions' ? 'decisions' : 'actionItems']
            if(fields.some(field=>!(field in raw)))throw new Error('Return every field required for the requested '+section+' section.')
            parsed={summary:'',summarySourceId:null,notes:[],decisions:[],actionItems:[],
              ...Object.fromEntries(fields.map(field=>[field,(raw as Record<string,unknown>)[field]]))}
          }
          if (parsed && typeof parsed === 'object' && 'summary' in parsed &&
            typeof parsed.summary === 'string' && !parsed.summary.trim()) {
            Object.assign(parsed, { summarySourceId: null })
          }
          // Fill only absent timestamps, and only from an actual allowed
          // reference. Explicit invalid timestamps and unknown ids still fail.
          if (parsed && typeof parsed === 'object' && 'decisions' in parsed && Array.isArray(parsed.decisions)) {
            for (const decision of parsed.decisions) {
              if (decision && typeof decision === 'object' && !('atMs' in decision) &&
                typeof decision.sourceId === 'string' && allowed.has(decision.sourceId)) {
                const source = segments.get(decision.sourceId)
                if (source) decision.atMs = source.startMs
              }
            }
          }
          const value = citedNotesSchema.parse(parsed)
          if (value.summary.trim() && !value.summarySourceId) {
            throw new Error('summarySourceId: select a supporting ID from ALLOWED_REFERENCE_IDS_JSON for the nonempty summary.')
          }
          const references = [
            ...(value.notes ?? []).flatMap((note, ni) => note.bullets.flatMap((bullet, bi) => {
              if (!bullet.sourceIds.length) throw new Error(`notes.${ni}.bullets.${bi}: select supporting transcript references.`)
              return bullet.sourceIds.map(id => ({path: `notes.${ni}.bullets.${bi}.sourceIds`, id}))
            })),
            { path: 'summarySourceId', id: value.summarySourceId },
            ...value.decisions.map((item, index) => ({ path: `decisions.${index}.sourceId`, id: item.sourceId })),
            ...value.actionItems.map((item, index) => ({ path: `actionItems.${index}.sourceId`, id: item.sourceId }))
          ]
          const invalid = references.find(item => item.id !== null && !allowed.has(item.id))
          if (invalid) throw new Error(invalid.path + ': reference is outside this request. Select an ID from ALLOWED_REFERENCE_IDS_JSON.')
          for (const claim of [...value.decisions,...value.actionItems]) {
            const evidence=segments.get(claim.sourceId)!.text
            if (claim.evidence_quote && ![evidence,...evidenceContexts(claim.sourceId)].some(text=>text.includes(claim.evidence_quote!))) throw new Error('evidence_quote must appear verbatim in its cited transcript segment or contiguous same-speaker sentence.')
            // Older cached/provider responses used only sourceId. Retain their
            // exact supporting utterance as evidence; never invent a quotation.
            claim.evidence_quote ??= evidence
          }
          if (value.decisions.some(decision => {
            const segment = segments.get(decision.sourceId)!
            return decision.atMs < segment.startMs || decision.atMs > segment.endMs
          })) {
            throw new Error('Each decision timestamp must fall inside an original transcript segment.')
          }
          const grounded = groundClaims(value, segments, Object.values(speakerNames),speakerNames)
          grounded.notes = discussionNotes(grounded.notes ?? [],grounded.decisions.map(item=>item.text),grounded.actionItems)
          for(const topic of requiredNotes)for(const bullet of topic.bullets){
            // A single passage can support several distinct facts. Citation
            // coverage alone cannot prove that all of those facts survived.
            const words=bullet.text.toLocaleLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []
            const covered=grounded.notes.flatMap(note=>note.bullets).some(item=>{
              if(!bullet.sourceIds.every(id=>item.sourceIds.includes(id)))return false
              const retainedWords=new Set(item.text.toLocaleLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? [])
              return words.length>0 && words.filter(word=>retainedWords.has(word)).length/words.length>=0.8
            })
            if(covered)continue
            const same=grounded.notes.flatMap(note=>note.bullets).find(item=>item.text.trim().toLocaleLowerCase()===bullet.text.trim().toLocaleLowerCase())
            if(same && new Set([...same.sourceIds,...bullet.sourceIds]).size<=20) same.sourceIds=[...new Set([...same.sourceIds,...bullet.sourceIds])]
            else {
              let target=grounded.notes.find(note=>note.title.trim().toLocaleLowerCase()===topic.title.trim().toLocaleLowerCase() && note.bullets.length<100)
              if(!target && grounded.notes.length<100){target={title:topic.title,bullets:[]};grounded.notes.push(target)}
              if(!target)throw new Error('Consolidation has no room for all supported discussion points.')
              target.bullets.push({text:bullet.text,sourceIds:[...bullet.sourceIds]})
            }
          }
          const accepted = citedNotesSchema.parse(grounded)
          checkpoint?.put(key, accepted)
          return accepted
        } catch (error) {
          if (!responded) metrics.push({ phase, durationMs: performance.now() - started, retries: attempt })
          if (!responded && !(error instanceof ZodError) && !(error instanceof InvalidProviderResponse)) throw error
          validationError = error instanceof ZodError
            ? error.issues.slice(0, 4).map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; ')
            : error instanceof SyntaxError ? 'Return a single valid JSON object with no Markdown or commentary.'
              : error instanceof Error ? error.message.slice(0, 300) : 'Invalid notes JSON.'
        }
      }
      throw new Error('The notes response failed validation twice (' + phase + '). ' + validationError.slice(0, 500) + ' Recording and transcript are saved; export remains available.')
    }
    let notes: CitedNotes[] = []
    const pending=[...chunks]
    let chunkIndex=0
    while (pending.length) {
      const chunk=pending.shift()!
      const lines=chunk.split('\n')
      const allowed = new Set<string>(lines.map(line => JSON.parse(line).id))
      const prompt=section==='all' ? transcriptPrompt(chunk,language) : sectionPrompt(section,chunk,false,language)
      if (!requestFits(prompt,allowed)) {
        if (lines.length>1) {
          const middle=Math.ceil(lines.length/2)
          pending.unshift(lines.slice(0,middle).join('\n'),lines.slice(middle).join('\n'))
        } else {
          const entry=JSON.parse(lines[0])
          if(entry.text.length<100) throw new Error('The model context is too small for the report schema. Select a larger-context model.')
          const middle=Math.ceil(entry.text.length/2)
          pending.unshift(JSON.stringify({...entry,text:entry.text.slice(0,middle)}),JSON.stringify({...entry,text:entry.text.slice(Math.max(0,middle-40))}))
        }
        continue
      }
      progress?.({stage:'chunks',completed:chunkIndex,total:chunkIndex+pending.length+1,message:'Analyzing transcript chunks…'})
      notes.push(await validated(prompt,'chunk-'+(++chunkIndex),allowed))
      progress?.({stage:'chunks',completed:chunkIndex,total:chunkIndex+pending.length,message:'Transcript chunk analyzed.'})
    }
    // Pairwise consolidation bounds each request and retains odd final groups.
    let level = 0
    while (notes.length > 1) {
      const next: CitedNotes[] = []
      for (let index = 0; index < notes.length; index += 2) {
        progress?.({stage:'consolidating',completed:index,total:notes.length,message:`Combining notes: round ${level+1}, ${index}/${notes.length} results processed.`})
        if (!notes[index + 1]) next.push(notes[index])
        else {
          const pair = notes.slice(index, index + 2)
          const nonempty = pair.filter(item => item.summary.trim() || item.decisions.length || item.actionItems.length || item.notes?.length)
          if (!nonempty.length) next.push({ summary: '', summarySourceId: null, decisions: [], actionItems: [] })
          else if (nonempty.length === 1) next.push(nonempty[0])
          else {
            const sectionParts=pair.map(item=>section==='summary' ? {summary:item.summary,summarySourceId:item.summarySourceId}
              : section==='notes' ? {notes:item.notes ?? []} : section==='decisions' ? {decisions:item.decisions} : {actionItems:item.actionItems})
            const prompt=section==='all' ? consolidationPrompt(JSON.stringify(pair),language)
              : sectionPrompt(section,JSON.stringify(sectionParts),true,language)
            const required=discussionNotes(pair.flatMap(item=>item.notes ?? []),
              pair.flatMap(item=>item.decisions.map(decision=>decision.text)),pair.flatMap(item=>item.actionItems))
            const allowed=new Set(pair.flatMap(sourceIds))
            // Never send an oversized consolidation request or discard extracted
            // detail to make it fit. Retain chronological reports losslessly.
            if (!requestFits(prompt,allowed)) next.push(mergeRecords(pair))
            else {
              const merged=await validated(prompt,'consolidation-'+level,allowed,required)
              // Consolidation may rephrase outcomes, but cannot silently delete
              // an already grounded commitment or confirmed decision.
              for(const item of pair.flatMap(part=>part.decisions)) if(!merged.decisions.some(d=>d.sourceId===item.sourceId&&d.text===item.text)) merged.decisions.push(item)
              for(const item of pair.flatMap(part=>part.actionItems)) if(!merged.actionItems.some(a=>a.sourceId===item.sourceId&&a.task===item.task)) merged.actionItems.push(item)
              next.push(merged)
            }
          }
        }
      }
      notes = next
      level++
    }
    const insights = notes[0]
    insights.notes?.sort((a,b)=>Math.min(...a.bullets.flatMap(item=>item.sourceIds.map(id=>segments.get(id)!.startMs)))-Math.min(...b.bullets.flatMap(item=>item.sourceIds.map(id=>segments.get(id)!.startMs))))
    const decisionKeys = new Set<string>(), actionKeys = new Set<string>()
    insights.decisions = insights.decisions.filter(item => {
      const key = item.text.trim().toLocaleLowerCase()
      if (decisionKeys.has(key)) return false
      decisionKeys.add(key); return true
    })
    insights.actionItems = insights.actionItems.filter(item => {
      const key = JSON.stringify([item.task.trim().toLocaleLowerCase(), item.owner?.trim().toLocaleLowerCase() ?? null, item.due])
      if (actionKeys.has(key)) return false
      actionKeys.add(key); return true
    })
    if (insights.notes?.length) insights.notes=discussionNotes(insights.notes,insights.decisions.map(item=>item.text),insights.actionItems)
    return { status: 'completed', metrics, message: 'Notes generated.',
      sources: { summary: insights.summarySourceId ? segments.get(insights.summarySourceId)!.id : null,
        decisionQuotes: insights.decisions.map(item=>item.evidence_quote!), actionQuotes: insights.actionItems.map(item=>item.evidence_quote!),
        decisions: insights.decisions.map(item => segments.get(item.sourceId)!.id),
        actions: insights.actionItems.map(item => segments.get(item.sourceId)!.id) },
      insights: { summary: insights.summary, ...(insights.notes?.length ? {notes: insights.notes.map(note => ({title: note.title, bullets: note.bullets.map(b => ({text: b.text, sourceIds: [...new Set(b.sourceIds.map(id => segments.get(id)!.id))]}))}))} : {}), decisions: insights.decisions.map(({ sourceId, evidence_quote, ...item }) => item),
        actionItems: insights.actionItems.map(({ sourceId, evidence_quote, ...item }) => item) } }
  } catch (error) {
    return { status: signal?.aborted || error instanceof ProviderUnavailable ? 'pending' : 'failed',
      message: signal?.aborted ? 'Notes paused for recording; queued for retry.' : error instanceof Error ? error.message : 'Notes generation failed.', metrics }
  }
}
