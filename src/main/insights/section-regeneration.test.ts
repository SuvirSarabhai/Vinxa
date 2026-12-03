import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { MeetingStore } from '../db/repository'
import { editIntelligence } from '../db/intelligence'
import { NotesSettingsStore } from './settings'
import { MeetingNotesService } from './meeting-notes'
import type { NotesProvider, NotesRequest } from '../../shared/meetings'

const stores:MeetingStore[]=[],folders:string[]=[]
afterEach(()=>{for(const store of stores.splice(0))if(store.db.open)store.close();for(const folder of folders.splice(0))rmSync(folder,{recursive:true,force:true})})
function fixture(content:unknown){
  const folder=mkdtempSync(join(tmpdir(),'vinxa-section-notes-'));folders.push(folder)
  const store=new MeetingStore(folder);stores.push(store)
  const id=randomUUID(),source=randomUUID()
  store.create(id,{title:'Backend review',microphoneEnabled:true,systemAudioEnabled:false,microphoneDeviceId:null},1000)
  store.saveFinal({id:source,meetingId:id,source:'mic',speakerId:'you',text:'We discussed a PostgreSQL 17 migration risk. We approved PostgreSQL 17 for the backend. Rahul will migrate the backend by Friday.',startMs:0,endMs:1000,isFinal:true})
  store.recording(id,'completed',2000)
  store.replaceInsights(id,{summary:'Old summary.',notes:[{title:'Risk',bullets:[{text:'The migration has a compatibility risk.',sourceIds:[source]}]}],
    decisions:[{text:'Use PostgreSQL 17 for the backend',atMs:0}],actionItems:[{task:'Migrate the backend',owner:'Rahul',due:'Friday',status:'pending'}]},'mock','mock',
    {summary:source,decisions:[source],actions:[source]})
  const settings=new NotesSettingsStore(store,{isEncryptionAvailable:()=>false,encryptString:()=>Buffer.alloc(0),decryptString:()=>''})
  const provider={name:'mock',model:'mock',available:vi.fn(async()=>({available:true})),generate:vi.fn(async(_request:NotesRequest)=>({content:JSON.stringify(content),metrics:{durationMs:1}}))} satisfies NotesProvider
  const service=new MeetingNotesService(store,settings,()=>{},()=>provider)
  return {store,id,source,provider,service,settings}
}

it('cancels a running generation without losing saved content or silently retrying',async()=>{
  const {store,id,provider,service}=fixture({})
  const before=store.get(id).insights
  provider.generate.mockImplementation(async request=>new Promise((_,reject)=>{
    request.signal!.addEventListener('abort',()=>reject(new Error('Cancelled')),{once:true})
  }))
  const work=service.generate(id)
  await vi.waitFor(()=>expect(provider.generate).toHaveBeenCalledOnce())
  await service.cancel(id,true);await work
  expect(store.get(id).insights).toEqual(before)
  expect(store.get(id).meeting.notesStatus).toBe('completed')
  expect(store.get(id).meeting.notesMessage).toContain('Generation cancelled')
})

it('generates notes from the transcript saved by refinement',async()=>{
  const {store,id,source,provider,settings}=fixture({summary:'The refined plan was discussed.',summarySourceId:'1'})
  const refinement={ensure:vi.fn(async()=>{
    store.db.prepare('UPDATE transcript_segments SET text=? WHERE meetingId=? AND id=?')
      .run('The refined plan uses PostgreSQL 17.',id,source)
  })}
  const service=new MeetingNotesService(store,settings,()=>{},()=>provider,refinement)
  await service.generate(id,{section:'summary'})
  expect(refinement.ensure).toHaveBeenCalledOnce()
  expect(JSON.stringify(provider.generate.mock.calls[0][0])).toContain('The refined plan uses PostgreSQL 17.')
  expect(store.get(id).insights?.summary).toBe('The refined plan was discussed.')
})

it('regenerates Summary with one section-only request and preserves other saved sections',async()=>{
  const {store,id,provider,service}=fixture({summary:'The backend migration risk was discussed.',summarySourceId:'1'})
  const before=store.get(id)
  await service.generate(id,{section:'summary'})
  const after=store.get(id)
  expect(after.insights?.summary).toBe('The backend migration risk was discussed.')
  expect(after.insights?.notes).toEqual(before.insights?.notes)
  expect(after.insights?.decisions).toEqual(before.insights?.decisions)
  expect(after.actions).toEqual(before.actions)
  expect(Object.keys(provider.generate.mock.calls[0][0].responseSchema!.properties as Record<string,unknown>)).toEqual(['summary','summarySourceId'])
  expect(provider.generate).toHaveBeenCalledOnce()
})

it('regenerates Notes only and removes overlap with previously saved decisions and actions',async()=>{
  const {store,id,provider,service}=fixture({notes:[{title:'Backend',bullets:[
    {text:'PostgreSQL 17 was selected for the backend.',sourceIds:['1']},
    {text:'The migration has a compatibility risk.',sourceIds:['1']}
  ]}]})
  const before=store.get(id)
  await service.generate(id,{section:'notes'})
  const after=store.get(id)
  expect(after.insights?.notes?.[0].bullets.map(b=>b.text)).toEqual(['The migration has a compatibility risk.'])
  expect(after.insights?.summary).toBe(before.insights?.summary)
  expect(after.insights?.decisions).toEqual(before.insights?.decisions)
  expect(after.actions).toEqual(before.actions)
  expect(Object.keys(provider.generate.mock.calls[0][0].responseSchema!.properties as Record<string,unknown>)).toEqual(['notes'])
})

it('skips model work when an edited section will not be replaced',async()=>{
  const {store,id,provider,service}=fixture({summary:'Unused',summarySourceId:'1'})
  editIntelligence(store,id,{section:'summary',text:'Reviewed by user.'})
  await service.generate(id,{section:'summary',replaceEdits:false})
  expect(provider.available).not.toHaveBeenCalled()
  expect(provider.generate).not.toHaveBeenCalled()
  expect(store.get(id).insights?.summary).toBe('Reviewed by user.')
  expect(store.meeting(id).notesMessage).toContain('Edited sections kept')
})
