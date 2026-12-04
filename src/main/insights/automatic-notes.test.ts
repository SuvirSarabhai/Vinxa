import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { MeetingStore } from '../db/repository'
import { NotesSettingsStore } from './settings'
import { MeetingNotesService } from './meeting-notes'
import { NotesQueue } from './queue'
import { ProviderUnavailable } from './http'
import type { NotesRequest } from '../../shared/meetings'

const fixtures: {store:MeetingStore;folder:string;service:MeetingNotesService}[]=[]
afterEach(async()=>{for(const f of fixtures.splice(0)){await f.service.close();f.store.close();rmSync(f.folder,{recursive:true,force:true})}})
function fixture() {
  const folder=mkdtempSync(join(tmpdir(),'vinxa-automatic-notes-')),store=new MeetingStore(folder),id=randomUUID()
  const text='The export has a formatting risk. We decided to test the PDF export. Suvir will verify formatting by Friday.'
  store.create(id,{title:'Export review',microphoneEnabled:true,systemAudioEnabled:false,microphoneDeviceId:null},0)
  store.saveFinal({id:'source',meetingId:id,source:'mic',speakerId:'you',text,startMs:0,endMs:1000,isFinal:true})
  store.recording(id,'completed',1000);store.setSetting('notes-enabled','true')
  const settings=new NotesSettingsStore(store,{isEncryptionAvailable:()=>false,encryptString:()=>Buffer.alloc(0),decryptString:()=>''})
  const calls:string[]=[]
  const responses:Record<string,unknown>={
    summary:{summary:'The export formatting risk requires testing.',summarySourceId:'1'},
    decisions:{decisions:[{text:'Test the PDF export',sourceId:'1'}]},
    actionItems:{actionItems:[{task:'Verify formatting',owner:'Suvir',due:'Friday',status:'pending',sourceId:'1'}]},
    notes:{notes:[{title:'Export risk',bullets:[{text:'The export has a formatting risk.',sourceIds:['1']}]}]}
  }
  let failActions=false
  const generate=vi.fn(async(request:NotesRequest)=>{
    const key=Object.keys(request.responseSchema!.properties as object)[0];calls.push(key)
    if(key==='actionItems'&&failActions)throw new ProviderUnavailable('Notes generation timed out.')
    return {content:JSON.stringify(responses[key]),metrics:{durationMs:1}}
  })
  const service=new MeetingNotesService(store,settings,()=>{},()=>({name:'mock',model:'mock',available:async()=>({available:true}),generate}))
  fixtures.push({folder,store,service})
  return {store,id,service,calls,responses,setFailure:(value:boolean)=>{failActions=value}}
}

it('automatically generates and saves all four sections from a completed meeting',async()=>{
  const f=fixture()
  const queue=new NotesQueue(f.store,{generate:id=>f.service.generateAutomatic(id),isRunning:()=>f.service.isRunning()},()=>{})
  try {
    await queue.tick()
    expect(f.calls).toEqual(['summary','decisions','actionItems','notes'])
    const detail=f.store.get(f.id)
    expect(detail.insights?.summary).toContain('formatting risk')
    expect(detail.insights?.notes).toHaveLength(1)
    expect(detail.insights?.decisions).toHaveLength(1)
    expect(detail.actions).toHaveLength(1)
    const evidence=f.store.db.prepare('SELECT quote FROM claim_evidence WHERE meetingId=?').all(f.id) as {quote:string}[]
    expect(evidence).toHaveLength(2)
    expect(evidence.map(row=>row.quote).sort()).toEqual(['Suvir will verify formatting by Friday.','We decided to test the PDF export.'])
    expect(detail.meeting.notesStatus).toBe('completed')
    expect(f.store.db.prepare('SELECT * FROM notes_queue').all()).toEqual([])
  } finally {await queue.close()}
})

it('retains completed sections after a timeout and automatically retries only unfinished work',async()=>{
  const f=fixture();f.setFailure(true);let now=0
  const queue=new NotesQueue(f.store,{generate:id=>f.service.generateAutomatic(id),isRunning:()=>f.service.isRunning()},()=>{},()=>true,()=>now)
  try {
    await queue.tick()
    expect(f.store.meeting(f.id).notesStatus).toBe('pending')
    expect(f.store.get(f.id).insights?.decisions).toHaveLength(1)
    expect(f.calls).toEqual(['summary','decisions','actionItems'])
    f.setFailure(false);now=30000;await queue.tick()
    expect(f.calls).toEqual(['summary','decisions','actionItems','actionItems','notes'])
    expect(f.store.meeting(f.id).notesStatus).toBe('completed')
  } finally {await queue.close()}
})

it('continues a queued automatic job after a manual section completes, including empty outcomes',async()=>{
  const f=fixture()
  f.store.db.prepare('INSERT INTO notes_queue(meetingId) VALUES(?)').run(f.id)
  await f.service.generate(f.id,{section:'summary'})
  f.responses.decisions={decisions:[]};f.responses.actionItems={actionItems:[]}
  const queue=new NotesQueue(f.store,{generate:id=>f.service.generateAutomatic(id),isRunning:()=>f.service.isRunning()},()=>{})
  try {
    await queue.tick()
    expect(f.calls).toEqual(['summary','decisions','actionItems','notes'])
    expect(f.store.db.prepare('SELECT section FROM insight_meta WHERE meetingId=?').all(f.id)).toHaveLength(4)
    await queue.tick();expect(f.calls).toHaveLength(4)
  } finally {await queue.close()}
})

it('does not regenerate completed historical meetings or disabled automatic notes',async()=>{
  const f=fixture()
  await f.service.generate(f.id,{section:'summary'})
  const queue=new NotesQueue(f.store,{generate:id=>f.service.generateAutomatic(id),isRunning:()=>f.service.isRunning()},()=>{})
  try {
    await queue.tick();expect(f.calls).toEqual(['summary'])
    f.store.notesStatus(f.id,'pending');f.store.setSetting('notes-enabled','false')
    await queue.tick();expect(f.calls).toEqual(['summary'])
  } finally {await queue.close()}
})
