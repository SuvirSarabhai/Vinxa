import { it, expect } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { MeetingStore } from '../db/repository'
import { answerMeetings, archiveAskTurn, askConversation } from './ask'

it('answers four generated-source questions with title/date/type and retains conversations across reopening',async()=>{
  const folder=mkdtempSync(join(tmpdir(),'vinxa-ask-workspace-')),id=randomUUID()
  let store=new MeetingStore(folder)
  try {
    store.create(id,{title:'Source coverage',microphoneEnabled:true,systemAudioEnabled:false,microphoneDeviceId:null},1234)
    store.saveFinal({id:'line',meetingId:id,source:'mic',speakerId:'you',text:'We agreed to review the plan.',startMs:0,endMs:1000,isFinal:true})
    store.recording(id,'completed',2500)
    store.replaceInsights(id,{summary:'The purpose is observability.',notes:[{title:'Compatibility',bullets:[{text:'Schema constraints need review.',sourceIds:['line']}]}],decisions:[{text:'Approve PostgreSQL',atMs:0}],actionItems:[{task:'Deliver migration',owner:'Navya',due:'Friday',status:'pending'}]},'fixture','fixture')
    const provider={name:'fixture',model:'fixture',available:async()=>({available:true}),generate:async()=>({content:JSON.stringify({status:'answered',markdown:'See the saved meeting evidence.',citationIds:['1']}),metrics:{durationMs:0}})}
    for(const [question,sourceType] of [['What is observability?','Summary'],['Which schema constraints?','Notes'],['Which PostgreSQL choice was approved?','Decision'],['Who delivers migration?','Action item']] as const){
      const result=await answerMeetings(store,{type:'ask',question},provider)
      expect(result.answer?.citations[0]).toMatchObject({meetingId:id,title:'Source coverage',startedAt:1234,sourceType})
      archiveAskTurn(store,'',question,result)
    }
    store.close();store=new MeetingStore(folder)
    expect(askConversation(store,'')).toHaveLength(4)
    expect(askConversation(store,id)).toEqual([])
    expect(askConversation(store,'')[0].result.answer?.citations[0].sourceType).toBe('Summary')
  }finally{store.close();rmSync(folder,{recursive:true,force:true})}
})
