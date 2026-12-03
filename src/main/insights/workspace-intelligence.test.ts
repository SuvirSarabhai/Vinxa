import { it, expect } from 'vitest'
import { generateNotes } from './service'
import { transcriptChunks } from './chunking'
import { workspaceFixtures, timestampReview } from './workspace-fixtures'
import { actionSentence } from '../../shared/notes-format'
import type { NotesRequest } from '../../shared/meetings'

it('covers a 65-minute meeting from beginning through end with bounded overlapping requests and validated evidence',async()=>{
  const transcript=workspaceFixtures.long, seen=new Set<string>()
  const provider={name:'fixture',model:'fixture',available:async()=>({available:true}),generate:async(request:NotesRequest)=>{
    const ids=[...new Set(request.allowedSourceIds!)]
    ids.forEach(id=>seen.add(id))
    const final=ids.includes('66'), quote=transcript[65].text
    return {content:JSON.stringify({summary:'Context\nThe API compatibility concerns and database alternatives were reviewed.',summarySourceId:ids[0],
      notes:ids.map(id=>({title:'Topic '+(Number(id)-1),bullets:[{text:transcript[Number(id)-1].text,sourceIds:[id]}]})),
      decisions:final?[{text:'Use PostgreSQL 17',atMs:transcript[65].startMs,sourceId:'66',evidence_quote:quote}]:[],
      actionItems:final?[{task:'Deliver the concrete migration plan',owner:'Navya',due:'Friday',status:'pending',sourceId:'66',evidence_quote:quote}]:[]}),metrics:{durationMs:0}}
  }}
  const result=await generateNotes(provider,transcript,3000,undefined,'en',{mic:'Navya',system:'Remote',you:'Navya'})
  expect(result.status).toBe('completed')
  expect(seen.size).toBe(66)
  expect(result.insights?.notes?.length).toBe(66)
  expect(result.sources?.decisionQuotes?.every(quote=>transcript.some(s=>s.text.includes(quote)))).toBe(true)
  expect(result.sources?.actionQuotes?.every(quote=>transcript.some(s=>s.text.includes(quote)))).toBe(true)
  expect(actionSentence(result.insights!.actionItems[0])).toMatch(/^[^:\n]+: .+/)
  expect(timestampReview(result.insights!.summary)).toEqual([])
  const chunks=transcriptChunks(transcript,3000,{mic:'Navya',system:'Remote'},600)
  expect(chunks.every(c=>c.length<=3000)).toBe(true)
  expect(chunks[1].split('\n')[0]).toBe(chunks[0].split('\n').at(-1))
})
it('rejects a fabricated evidence quote and keeps an unresolved proposal out of decisions',async()=>{
  const transcript=workspaceFixtures.noDecisions
  const provider={name:'fixture',model:'fixture',available:async()=>({available:true}),generate:async()=>({content:JSON.stringify({summary:'',summarySourceId:null,
    decisions:[{text:'Use a cache',sourceId:'1',atMs:0,evidence_quote:'We agreed to use a cache.'}],actionItems:[]}),metrics:{durationMs:0}})}
  expect((await generateNotes(provider,transcript,6000)).status).toBe('failed')
  const grounded={...provider,generate:async()=>({content:JSON.stringify({summary:'The cache remains under consideration.',summarySourceId:'1',decisions:[],actionItems:[]}),metrics:{durationMs:0}})}
  expect((await generateNotes(grounded,transcript,6000)).insights?.decisions).toEqual([])
  expect(timestampReview('The meeting agreed on 14:30.')).toEqual(['14:30'])
  expect(actionSentence({task:'Review schema',owner:null,due:null})).toBe('Unassigned: Review schema')
})
it('attributes an explicit first-person commitment to the joined participant without inventing a named owner',async()=>{
  const transcript=[{...workspaceFixtures.short[0],text:'I will deliver the concrete migration plan by Friday.'}]
  const provider={name:'fixture',model:'fixture',available:async()=>({available:true}),generate:async()=>({content:JSON.stringify({summary:'',summarySourceId:null,decisions:[],actionItems:[{
    task:'Deliver the concrete migration plan',owner:'Navya',due:'Friday',status:'pending',sourceId:'1',evidence_quote:transcript[0].text}]}),metrics:{durationMs:0}})}
  const result=await generateNotes(provider,transcript,6000,undefined,'en',{mic:'Navya',system:'Remote',you:'Navya'})
  expect(result.insights?.actionItems[0]).toMatchObject({owner:'Navya',due:'Friday'})
})
