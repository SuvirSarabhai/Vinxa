import { describe, expect, it, vi } from 'vitest'
import { OllamaNotesProvider } from './ollama'
import { OpenAINotesProvider } from './openai'
import { generateNotes } from './service'
import { transcriptChunks } from './chunking'
import type { NotesProvider, NotesRequest } from '../../shared/meetings'
import type { TranscriptSegment } from '../../shared/contracts'
const insights = { summary: 'The plan was approved for review.', summarySourceId: '1', decisions: [{ sourceId: '1', text: 'Approve the plan for review', atMs: 2000 }],
  actionItems: [{ sourceId: '1', task: 'Review the plan', owner: null, due: null, status: 'pending' }] }
const segment: TranscriptSegment = { id: 'a', meetingId: 'meeting', source: 'mic', speakerId: 'you',
  text: 'We approved the plan. I will review the plan.', startMs: 2000, endMs: 3000, isFinal: true }
function provider(content = JSON.stringify(insights)) {
  return { name: 'mock', model: 'mock', available: vi.fn(async () => ({ available: true })),
    generate: vi.fn(async (_request: NotesRequest) => ({ content, metrics: { durationMs: 1 } })) } satisfies NotesProvider
}
function fetchJson(value: unknown, status = 200) {
  return vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(value), { status }))
}

it('reports completed validated chunks while provider calls remain indeterminate',async()=>{
  const progress=vi.fn()
  const result=await generateNotes(provider(),[segment],6000,undefined,'en',undefined,'all',undefined,progress)
  expect(result.status).toBe('completed')
  expect(progress.mock.calls.map(([value])=>[value.stage,value.completed,value.total])).toEqual([
    ['provider',0,null],['chunks',0,1],['chunks',1,1]
  ])
})
describe('notes providers (mock HTTP)', () => {
  it('checks an installed Ollama model and uses structured offline JSON output', async () => {
    const fetcher = fetchJson({ models: [{ name: 'local:latest' }] })
    const target = new OllamaNotesProvider('local', 1000, fetcher)
    expect((await target.available()).available).toBe(true)
    fetcher.mockResolvedValueOnce(new Response(JSON.stringify({ models: [{ name: 'local:latest' }] })))
    fetcher.mockResolvedValueOnce(new Response(JSON.stringify({ message: { content: JSON.stringify(insights) }, done: true, load_duration: 2e6 })))
    expect((await target.generate({ prompt: 'transcript text' })).metrics.loadMs).toBe(2)
    const body = JSON.parse(String(fetcher.mock.calls.at(-1)![1]!.body))
    expect(body.format.type).toBe('object')
    expect(body.stream).toBe(false)
    expect(body.messages[0].content).toContain('SUMMARY: The summary field must contain the report itself')
    expect(body.messages[0].content).toContain('Do not omit an action because its owner or deadline is unknown')
    expect(body.options.num_predict).toBe(4096)
    expect(body.format.properties.decisions.items.required).not.toContain('atMs')
    expect(body.format.properties.decisions.items.properties).not.toHaveProperty('evidence_quote')
    expect(body.format.properties.actionItems.items.properties).not.toHaveProperty('evidence_quote')
    expect(fetcher.mock.calls.every(call => String(call[0]).startsWith('http://127.0.0.1:11434/'))).toBe(true)
  })
  it('reports unavailable service and missing local model without cloud fallback', async () => {
    const fetcher = fetchJson({ models: [] })
    expect((await new OllamaNotesProvider('missing', 1000, fetcher).available()).available).toBe(false)
    fetcher.mockRejectedValueOnce(new Error('connection refused'))
    expect((await new OllamaNotesProvider('local', 1000, fetcher).available()).message).toContain('unavailable')
  })
  it('restricts Ollama citations to this request and grounds the prompt with its schema', async () => {
    const fetcher = fetchJson({ models: [{ name: 'local:latest' }] })
    fetcher.mockResolvedValueOnce(Response.json({ models: [{ name: 'local:latest' }] }))
    fetcher.mockResolvedValueOnce(Response.json({ message: { content: JSON.stringify(insights) }, done: true }))
    await new OllamaNotesProvider('local', 1000, fetcher).generate({ prompt: 'evidence', allowedSourceIds: ['1', '3'] })
    const body = JSON.parse(String(fetcher.mock.calls.at(-1)![1]!.body))
    expect(body.format.properties.summarySourceId).toMatchObject({ type: 'string', enum: ['1', '3'] })
    expect(body.format.properties.decisions.items.properties.sourceId.enum).toEqual(['1', '3'])
    expect(body.format.properties.actionItems.items.properties.sourceId.enum).toEqual(['1', '3'])
    expect(body.messages[0].content).toContain(JSON.stringify(body.format))
  })
  it('never calls OpenAI when cloud notes are disabled, including direct generate', async () => {
    const fetcher = fetchJson({})
    const target = new OpenAINotesProvider('model', () => 'test-key', () => false, 1000, fetcher)
    expect((await target.available()).available).toBe(false)
    await expect(target.generate({ prompt: 'private transcript' })).rejects.toThrow('disabled')
    expect(fetcher).not.toHaveBeenCalled()
  })
  it('rejects remote Ollama aliases before sending transcript text', async () => {
    const fetcher = fetchJson({ models: [{ name: 'alias', remote_host: 'https://ollama.com', remote_model: 'remote' }] })
    const target = new OllamaNotesProvider('alias', 1000, fetcher)
    await expect(target.generate({ prompt: 'private text' })).rejects.toThrow('Remote Ollama')
    expect(fetcher.mock.calls.every(call => call[1]?.body === undefined)).toBe(true)
  })
  it('sends text only with structured output and cloud opt-in', async () => {
    const fetcher = fetchJson({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(insights) }] }] })
    const target = new OpenAINotesProvider('configured-model', () => 'test-key', () => true, 1000, fetcher)
    expect((await target.generate({ prompt: 'approved transcript text' })).content).toBe(JSON.stringify(insights))
    const body = JSON.parse(String(fetcher.mock.calls[0][1]!.body))
    expect(body).toMatchObject({ store: false, input: 'approved transcript text', text: { format: { type: 'json_schema', strict: true } } })
    expect(Object.keys(body).sort()).toEqual(['input', 'model', 'store', 'text'])
  })
  it.each([401,429,500])('handles provider HTTP %s', async status => {
    const target = new OpenAINotesProvider('model', () => 'test-key', () => true, 1000, fetchJson({}, status))
    await expect(target.generate({ prompt: 'text' })).rejects.toThrow('provider')
  })
  it('restricts opted-in OpenAI citations to the supplied evidence IDs', async () => {
    const fetcher = fetchJson({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(insights) }] }] })
    await new OpenAINotesProvider('model', () => 'test-key', () => true, 1000, fetcher)
      .generate({ prompt: 'evidence', allowedSourceIds: ['1', '3'] })
    const schema = JSON.parse(String(fetcher.mock.calls[0][1]!.body)).text.format.schema
    expect(schema.properties.summarySourceId.enum).toEqual(['1', '3'])
    expect(schema.properties.decisions.items.properties.sourceId.enum).toEqual(['1', '3'])
    expect(schema.properties.actionItems.items.properties.sourceId.enum).toEqual(['1', '3'])
  })
  it('handles timeouts and malformed provider envelopes', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new DOMException('deadline', 'TimeoutError'))
    const target = new OpenAINotesProvider('model', () => 'test-key', () => true, 1000, fetcher)
    await expect(target.generate({ prompt: 'text' })).rejects.toThrow('timed out')
    await expect(new OllamaNotesProvider('local', 1000, fetchJson({})).generate({ prompt: 'text' })).rejects.toThrow()
  })
})
describe('notes pipeline (mock model)', () => {
  it('generates only the requested summary with a smaller response schema',async()=>{
    const model=provider(JSON.stringify({summary:'The plan was approved for review.',summarySourceId:'1'}))
    const result=await generateNotes(model,[segment],6000,undefined,'en',undefined,'summary')
    expect(result.status).toBe('completed')
    expect(result.insights).toEqual({summary:'The plan was approved for review.',decisions:[],actionItems:[]})
    expect(result.sources?.summary).toBe(segment.id)
    expect(Object.keys(model.generate.mock.calls[0][0].responseSchema!.properties as Record<string,unknown>)).toEqual(['summary','summarySourceId'])
    expect(model.generate.mock.calls[0][0].prompt).toContain('complete report, never just its title')
  })
  it('generates only detailed discussion notes without requesting decisions or actions',async()=>{
    const transcript=[{...segment,text:'The plan has two unresolved API issues. We approved the plan. I will review the plan.'}]
    const model=provider(JSON.stringify({notes:[{title:'API issues',bullets:[{text:'The plan has two unresolved API issues.',sourceIds:['1']}]}]}))
    const result=await generateNotes(model,transcript,6000,undefined,'en',undefined,'notes')
    expect(result.status).toBe('completed')
    expect(result.insights?.notes?.[0].bullets[0].text).toBe('The plan has two unresolved API issues.')
    expect(result.insights?.decisions).toEqual([])
    expect(result.insights?.actionItems).toEqual([])
    expect(Object.keys(model.generate.mock.calls[0][0].responseSchema!.properties as Record<string,unknown>)).toEqual(['notes'])
  })
  it('limits decision and action regeneration to the selected field',async()=>{
    for(const [section,content,field] of [
      ['decisions',{decisions:[{text:'Approve the plan for review',sourceId:'1'}]},'decisions'],
      ['actions',{actionItems:[{task:'Review the plan',owner:null,due:null,status:'pending',sourceId:'1'}]},'actionItems']
    ] as const){
      const model=provider(JSON.stringify(content))
      const result=await generateNotes(model,[segment],6000,undefined,'en',undefined,section)
      expect(result.status).toBe('completed')
      expect(Object.keys(model.generate.mock.calls[0][0].responseSchema!.properties as Record<string,unknown>)).toEqual([field])
      expect(result.insights?.[field]).toHaveLength(1)
    }
  })
  it('uses one model call when the complete short meeting fits a larger chunk',async()=>{
    const transcript=[{...segment,text:'API latency was discussed. '+'a'.repeat(1400)},
      {...segment,id:'b',startMs:40000,endMs:41000,text:'The release plan was discussed. '+'b'.repeat(1400)}]
    const makeModel=()=>{const model=provider();model.generate.mockImplementation(async request=>({content:JSON.stringify({summary:'The API and release plan were discussed.',summarySourceId:request.allowedSourceIds![0],notes:[],decisions:[],actionItems:[]}),metrics:{durationMs:1}}));return model}
    const small=makeModel(),large=makeModel()
    expect((await generateNotes(small,transcript,3000,undefined,'en',undefined,'summary')).status).toBe('completed')
    expect((await generateNotes(large,transcript,6000,undefined,'en',undefined,'summary')).status).toBe('completed')
    expect(small.generate).toHaveBeenCalledTimes(3)
    expect(large.generate).toHaveBeenCalledOnce()
  })
  it('returns pending when no provider is available', async () => {
    const model = provider(); model.available.mockResolvedValue({ available: false })
    expect((await generateNotes(model, [segment], 6000)).status).toBe('pending')
    expect(model.generate).not.toHaveBeenCalled()
  })
  it('handles empty transcripts explicitly without a provider request', async () => {
    const model = provider()
    expect((await generateNotes(model, [], 6000)).insights).toEqual({ summary: '', decisions: [], actionItems: [] })
    expect(model.generate).not.toHaveBeenCalled()
  })
  it('retries validation exactly once with the validation error', async () => {
    const model = provider()
    model.generate.mockResolvedValueOnce({ content: '{"summary":4}', metrics: { durationMs: 1 } })
    const result = await generateNotes(model, [segment], 6000)
    expect(result.status).toBe('completed')
    expect(model.generate).toHaveBeenCalledTimes(2)
    expect(model.generate.mock.calls[1][0].prompt).toContain('Correct this validation error')
  })
  it('returns controlled failure after two invalid responses', async () => {
    const model = provider('{"summary":"unsupported"}')
    const result = await generateNotes(model, [segment], 6000)
    expect(result.status).toBe('failed'); expect(result.insights).toBeUndefined()
    expect(model.generate).toHaveBeenCalledTimes(2)
  })
  it('derives missing local decision timestamps from verified evidence without an extra model call', async () => {
    const model = provider(JSON.stringify({ ...insights, decisions: [{ text: 'Approve the plan for review', sourceId: '1' }] }))
    const result = await generateNotes(model, [segment], 6000)
    expect(result.status).toBe('completed')
    expect(result.insights?.decisions[0].atMs).toBe(segment.startMs)
    expect(result.sources?.decisions).toEqual([segment.id])
    expect(model.generate).toHaveBeenCalledOnce()
  })
  it('cleans transcript artifacts before returning generated content for storage', async () => {
    const content={...insights,notes:[{title:'[00:00:02] Plan',bullets:[{text:'Speaker 1 said the plan had two open issues. View in transcript.',sourceIds:['1']}]}],
      decisions:[{text:'[00:00:02] Speaker 1 said approve the plan.',sourceId:'1',atMs:2000}],
      actionItems:[{task:'Speaker 1 said review the plan. View in transcript.',owner:null,due:null,status:'pending',sourceId:'1'}]}
    const result=await generateNotes(provider(JSON.stringify(content)),[{...segment,text:'The plan had two open issues. We approved the plan. I will review the plan.'}],6000)
    expect(result.status).toBe('completed')
    expect(result.insights?.notes?.[0]).toMatchObject({title:'Plan',bullets:[{text:'the plan had two open issues.'}]})
    expect(result.insights?.decisions[0].text).toBe('approve the plan.')
    expect(result.insights?.actionItems[0].task).toBe('Review the plan.')
  })
  it('rejects missing timestamps attached to unknown evidence references', async () => {
    const model = provider(JSON.stringify({ ...insights, decisions: [{ text: 'Unsupported', sourceId: 'unknown' }] }))
    const result = await generateNotes(model, [segment], 6000)
    expect(result.status).toBe('failed')
    expect(result.insights).toBeUndefined()
  })
  it.each([
    { ...insights, summarySourceId: null },
    { ...insights, summarySourceId: 'unknown' }
  ])('identifies a missing or invalid summary reference and its generation stage', async value => {
    const model = provider(JSON.stringify(value))
    const result = await generateNotes(model, [segment], 6000)
    expect(result.status).toBe('failed')
    expect(result.message).toContain('chunk-1')
    expect(result.message).toContain('summarySourceId')
    expect(model.generate).toHaveBeenCalledTimes(2)
    expect(model.generate.mock.calls[1][0].prompt).toContain('ALLOWED_REFERENCE_IDS_JSON\n["1"]')
  })
  it.each(['decisions', 'actionItems'] as const)('identifies an invalid %s citation without accepting unsupported notes', async field => {
    const value = { ...insights, [field]: insights[field].map(item => ({ ...item, sourceId: 'unknown' })) }
    const result = await generateNotes(provider(JSON.stringify(value)), [segment], 6000)
    expect(result.status).toBe('failed')
    expect(result.message).toContain(`${field}.0.sourceId`)
    expect(result.insights).toBeUndefined()
  })
  it('discards an unused empty-summary reference while preserving supported actions', async () => {
    const result = await generateNotes(provider(JSON.stringify({ ...insights, summary: '', summarySourceId: 'unused' })), [segment], 6000)
    expect(result.status).toBe('completed')
    expect(result.sources?.summary).toBeNull()
    expect(result.sources?.actions).toEqual([segment.id])
  })
  it('skips consolidation of empty notes instead of requesting notes without evidence', async () => {
    const model = provider(JSON.stringify({ summary: '', summarySourceId: null, decisions: [], actionItems: [] }))
    const result = await generateNotes(model, [segment, { ...segment, id: 'b' }, { ...segment, id: 'c' }], 50)
    expect(result.status).toBe('completed')
    expect(result.insights).toEqual({ summary: '', decisions: [], actionItems: [] })
    expect(model.generate).toHaveBeenCalledTimes(3)
  })
  it('retains supported notes without consolidating an empty partner', async () => {
    const model = provider(JSON.stringify({ ...insights, summarySourceId: '2',
      decisions: insights.decisions.map(item => ({ ...item, sourceId: '2' })),
      actionItems: insights.actionItems.map(item => ({ ...item, sourceId: '2' })) }))
    model.generate.mockResolvedValueOnce({ content: JSON.stringify({ summary: '', summarySourceId: null, decisions: [], actionItems: [] }), metrics: { durationMs: 1 } })
    const result = await generateNotes(model, [segment, { ...segment, id: 'b' }], 50)
    expect(result.status).toBe('completed')
    expect(result.sources?.summary).toBe('b')
    expect(model.generate).toHaveBeenCalledTimes(2)
  })
  it('retries malformed response envelopes once and does not retry network failures', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({broken:true}))
    const model = new OpenAINotesProvider('model',()=> 'fake-key',()=>true,1000,fetcher)
    const result = await generateNotes(model,[segment],6000)
    expect(result.status).toBe('failed')
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(result.metrics).toHaveLength(2)
    fetcher.mockClear().mockRejectedValue(new Error('network'))
    expect((await generateNotes(model,[segment],6000)).status).toBe('pending')
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
  it('rejects unsupported decision timestamps and incomplete transcripts', async () => {
    const model = provider(JSON.stringify({ ...insights, decisions: [{ text: 'Decision', sourceId: '1', atMs: 999999 }] }))
    expect((await generateNotes(model, [segment], 6000)).status).toBe('failed')
    expect((await generateNotes(provider(JSON.stringify({ ...insights, summarySourceId: '999' })), [segment], 6000)).status).toBe('failed')
    const pending = provider()
    expect((await generateNotes(pending, [{ ...segment, isFinal: false }], 6000)).status).toBe('failed')
    expect(pending.generate).not.toHaveBeenCalled()
  })
  it('retains speaker, source and original timestamps without splitting a segment', () => {
    const chunks = transcriptChunks([{ ...segment, id: 'b', source: 'system', startMs: 6000, endMs: 7000 }, segment], 50)
    expect(chunks).toHaveLength(2)
    expect(JSON.parse(chunks[0])).toMatchObject({ startMs: 2000, source: 'mic', speaker: 'You' })
    expect(JSON.parse(chunks[1])).toMatchObject({ startMs: 6000, speaker: 'Remote' })
  })
  it('uses saved diarization names in notes evidence', () => {
    const named={...segment,speakerId:'spk-person',source:'system' as const}
    const chunks=transcriptChunks([named],6000,{mic:'You',system:'Remote','spk-person':'Navya'})
    expect(JSON.parse(chunks[0])).toMatchObject({speaker:'Navya',source:'system'})
  })
  it('keeps the final chunk and consolidates long transcripts with deduplication', async () => {
    const model = provider()
    for (const id of ['1', '2', '3']) model.generate.mockResolvedValueOnce({
      content: JSON.stringify(insights).replaceAll('"1"', JSON.stringify(id)), metrics: { durationMs: 1 }
    })
    const result = await generateNotes(model, [segment, { ...segment, id: 'b' }, { ...segment, id: 'c' }], 50)
    expect(result.status).toBe('completed')
    expect(model.generate).toHaveBeenCalledTimes(5)
    expect(model.generate.mock.calls.map(([request]) => request.allowedSourceIds)).toEqual([
      ['1'], ['2'], ['3'], ['1', '2'], ['1', '2', '3']
    ])
    expect(result.metrics.filter(m => m.phase.startsWith('chunk'))).toHaveLength(3)
    expect(result.insights?.actionItems[0].owner).toBeNull()
  })
  it('retains beginning, middle and ending topics with decisions and assigned actions', async () => {
    const transcript=[
      {...segment,id:'begin',text:'The API latency is 240 ms. Maybe we could add a cache.',startMs:0,endMs:1000},
      {...segment,id:'middle',text:'We compared PostgreSQL 17 with MySQL because query plans were unstable. We approved PostgreSQL 17 for the backend.',startMs:40000,endMs:41000},
      {...segment,id:'end',text:'Rahul will complete the backend migration by Friday. Existing schema compatibility needs review.',startMs:80000,endMs:81000}
    ]
    const note=(id:string,title:string,text:string)=>({title,bullets:[{text,sourceIds:[id]}]})
    const begin={summary:'API latency was discussed.',summarySourceId:'1',notes:[note('1','API performance','API latency is 240 ms; a cache was suggested but not approved.')],decisions:[],actionItems:[]}
    const middle={summary:'The backend database was selected.',summarySourceId:'2',notes:[note('2','Backend','The PostgreSQL 17 and MySQL comparison focused on unstable query plans.')],decisions:[{text:'Use PostgreSQL 17 for the backend',sourceId:'2',atMs:40000}],actionItems:[]}
    const end={summary:'The migration work was assigned.',summarySourceId:'3',notes:[note('3','Migration','Existing schema compatibility needs review before the backend migration.')],decisions:[],actionItems:[{task:'Complete the backend migration',owner:'Rahul',due:'Friday',status:'pending',sourceId:'3'}]}
    const first={...middle,summary:'The API and backend were discussed.',summarySourceId:'1',notes:[...begin.notes,...middle.notes]}
    const final={...first,notes:[...first.notes,...end.notes],actionItems:end.actionItems}
    const model=provider()
    for(const value of [begin,middle,end,first,final]) model.generate.mockResolvedValueOnce({content:JSON.stringify(value),metrics:{durationMs:1}})
    const original=structuredClone(transcript)
    const result=await generateNotes(model,transcript,50)
    expect(result.status).toBe('completed')
    expect(result.insights?.notes?.map(n=>n.title)).toEqual(['API performance','Backend','Migration'])
    expect(result.insights?.decisions).toHaveLength(1)
    expect(result.insights?.actionItems).toMatchObject([{owner:'Rahul',due:'Friday'}])
    expect(transcript).toEqual(original)
    expect(model.generate).toHaveBeenCalledTimes(5)
  })
  it('consolidates discussion after removing a decision-only note from an earlier chunk',async()=>{
    const transcript=[segment,{...segment,id:'b',text:'The API schema has two unresolved compatibility issues.',startMs:40000,endMs:41000}]
    const decision={text:'Approve the plan for review',sourceId:'1',atMs:2000}
    const context={title:'API compatibility',bullets:[{text:'Two API schema compatibility issues remain unresolved.',sourceIds:['2']}]}
    const first={summary:'The plan was approved.',summarySourceId:'1',notes:[{title:'Plan',bullets:[{text:'The plan was approved.',sourceIds:['1']}]}],decisions:[decision],actionItems:[]}
    const second={summary:'API compatibility was discussed.',summarySourceId:'2',notes:[context],decisions:[],actionItems:[]}
    const consolidated={...first,notes:[context]}
    const model=provider()
    for(const value of [first,second,consolidated])model.generate.mockResolvedValueOnce({content:JSON.stringify(value),metrics:{durationMs:1}})
    const result=await generateNotes(model,transcript,50)
    expect(result.status).toBe('completed')
    expect(result.insights?.notes?.map(note=>note.title)).toEqual(['API compatibility'])
    expect(result.insights?.decisions).toHaveLength(1)
    expect(model.generate).toHaveBeenCalledTimes(3)
  })
  it('restores an omitted validated discussion point without another model request', async () => {
    const model=provider()
    const note=(sourceId:string,text:string)=>({...insights,summarySourceId:sourceId,decisions:[],actionItems:[],notes:[{title:'Topic',bullets:[{text,sourceIds:[sourceId]}]}]})
    for(const value of [note('1','The plan was approved.'),note('2','The plan will be reviewed.'),note('1','The plan was approved.')]) model.generate.mockResolvedValueOnce({content:JSON.stringify(value),metrics:{durationMs:1}})
    const result=await generateNotes(model,[segment,{...segment,id:'b',startMs:40000,endMs:41000}],50)
    expect(result.status).toBe('completed')
    expect(result.insights?.notes?.[0].bullets.map(b=>b.text)).toEqual(['The plan was approved.','The plan will be reviewed.'])
    expect(model.generate).toHaveBeenCalledTimes(3)
  })
})

it('validates a cloud quotation spanning fragments and retains the original source ID',async()=>{
  const transcript=[{...segment,id:'first',text:'I have decided to complete the integration',startMs:0,endMs:1000},
    {...segment,id:'second',text:'testing by Friday.',startMs:1200,endMs:2200}]
  const response={actionItems:[{task:'Complete integration testing',owner:null,due:'Friday',status:'pending',sourceId:'1',
    evidence_quote:'I have decided to complete the integration testing by Friday.'}]}
  const model=provider(JSON.stringify(response));model.name='openai'
  const result=await generateNotes(model,transcript,6000,undefined,'en',undefined,'actions')
  expect(result.status).toBe('completed')
  expect(result.insights?.actionItems).toHaveLength(1)
  expect(result.sources?.actions).toEqual(['first'])
  expect(result.sources?.actionQuotes).toEqual([response.actionItems[0].evidence_quote])
})

it('adapts Ollama topic paragraphs into the shared summary without losing other sections',async()=>{
  const fetcher=fetchJson({models:[{name:'local:latest'}]})
  fetcher.mockResolvedValueOnce(Response.json({models:[{name:'local:latest'}]}))
  fetcher.mockResolvedValueOnce(Response.json({done:true,message:{content:JSON.stringify({...insights,summary:[
    {heading:'Release progress',paragraphs:['The API is ready, while integration testing remains incomplete.','The release depends on resolving the test failures.']},
    {heading:'Customer rollout',paragraphs:['The team approved a phased rollout after testing.']}
  ]})}}))
  const result=await new OllamaNotesProvider('local',1000,fetcher).generate({prompt:'evidence',allowedSourceIds:['1']})
  const sent=JSON.parse(String(fetcher.mock.calls.at(-1)![1]!.body))
  expect(sent.format.properties.summary.type).toBe('array')
  expect(sent.format.properties.summary.items.required).toEqual(['heading','paragraphs'])
  const saved=JSON.parse(result.content)
  expect(saved.summary).toBe('## Release progress\n\nThe API is ready, while integration testing remains incomplete.\n\nThe release depends on resolving the test failures.\n\n## Customer rollout\n\nThe team approved a phased rollout after testing.')
  expect(saved.actionItems).toEqual(insights.actionItems)
  expect(saved.summarySourceId).toBe('1')
})
