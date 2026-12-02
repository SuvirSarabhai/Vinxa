import { describe, expect, it } from 'vitest'
import type { TranscriptSegment } from '../../shared/contracts'
import type { CitedNotes } from './prompts'
import { groundClaims } from './grounding'

const segment = (id:string, text:string, startMs:number):TranscriptSegment => ({
  id, meetingId:'meeting', source:'mic', speakerId:'speaker', text, startMs, endMs:startMs+1000, isFinal:true
})
const base:CitedNotes = {summary:'', summarySourceId:null, decisions:[], actionItems:[]}

describe('generated claims are grounded in transcript evidence', () => {
  it('keeps confirmed decisions and assigned actions while dropping unapproved proposals', () => {
    const evidence = new Map([
      ['1',segment('1','Maybe we could migrate to PostgreSQL 17.',0)],
      ['2',segment('2','We approved PostgreSQL 17 for the backend.',2000)],
      ['3',segment('3','Rahul will complete the backend migration by Friday.',4000)]
    ])
    const result=groundClaims({...base,
      decisions:[
        {text:'Migrate to PostgreSQL 17',sourceId:'1',atMs:0},
        {text:'Use PostgreSQL 17 for the backend',sourceId:'2',atMs:2000},
        {text:'Use PostgreSQL 18 for the backend',sourceId:'2',atMs:2000}
      ],
      actionItems:[
        {task:'Complete the backend migration',owner:'Rahul',due:'Friday',status:'pending',sourceId:'3'},
        {task:'Follow up',owner:null,due:null,status:'pending',sourceId:'3'}
      ]},evidence)
    expect(result.decisions.map(d=>d.text)).toEqual(['Use PostgreSQL 17 for the backend'])
    expect(result.actionItems).toMatchObject([{task:'Complete the backend migration',owner:'Rahul',due:'Friday'}])
  })

  it('omits owners and deadlines that were not explicitly assigned', () => {
    const evidence=new Map([['1',segment('1','We will send the API schema to the customer.',0)]])
    const result=groundClaims({...base,actionItems:[{task:'Send the API schema to the customer',owner:'Maya',due:'Tuesday',status:'pending',sourceId:'1'}]},evidence)
    expect(result.actionItems).toMatchObject([{owner:null,due:null}])
  })

  it('does not treat a rejected option or an unrelated date as confirmed', () => {
    const evidence=new Map([
      ['1',segment('1','We did not approve PostgreSQL 17, but approved MySQL for the backend.',0)],
      ['2',segment('2','Friday we discussed the API. Maya will send the API schema by Tuesday.',2000)]
    ])
    const result=groundClaims({...base,decisions:[
      {text:'Use PostgreSQL 17 for the backend',sourceId:'1',atMs:0},
      {text:'Use MySQL for the backend',sourceId:'1',atMs:0}
    ],actionItems:[{task:'Send the API schema',owner:'Maya',due:'Friday',status:'pending',sourceId:'2'}]},evidence)
    expect(result.decisions.map(d=>d.text)).toEqual(['Use MySQL for the backend'])
    expect(result.actionItems).toMatchObject([{owner:'Maya',due:null}])
  })

  it('keeps several confirmed decisions and distinct assigned owners',()=>{
    const evidence=new Map([
      ['1',segment('1','We approved PostgreSQL 17 for the backend.',0)],
      ['2',segment('2','We agreed to use Redis for the cache.',40000)],
      ['3',segment('3','Rahul will migrate the backend by Friday.',80000)],
      ['4',segment('4','Maya will publish the API schema by Monday.',120000)]
    ])
    const result=groundClaims({...base,
      decisions:[{text:'Use PostgreSQL 17 for the backend',sourceId:'1',atMs:0},{text:'Use Redis for the cache',sourceId:'2',atMs:40000}],
      actionItems:[{task:'Migrate the backend',owner:'Rahul',due:'Friday',status:'pending',sourceId:'3'},
        {task:'Publish the API schema',owner:'Maya',due:'Monday',status:'pending',sourceId:'4'}]},evidence)
    expect(result.decisions).toHaveLength(2)
    expect(result.actionItems.map(a=>[a.owner,a.due])).toEqual([['Rahul','Friday'],['Maya','Monday']])
  })

  it('leaves meetings without confirmed decisions empty and rejects invented figures in notes', () => {
    const evidence=new Map([['1',segment('1','We could consider a cache for the API.',0)]])
    const result=groundClaims({...base,notes:[{title:'API',bullets:[{text:'Consider a cache for the API.',sourceIds:['1']},{text:'Deploy 20 cache nodes.',sourceIds:['1']}]}],decisions:[{text:'Use a cache for the API',sourceId:'1',atMs:0}]},evidence)
    expect(result.decisions).toEqual([])
    expect(result.notes?.[0].bullets.map(b=>b.text)).toEqual(['Consider a cache for the API.'])
  })

  it('preserves an explicitly assigned Hindi name with a technical task and deadline',()=>{
    const evidence=new Map([['1',segment('1','राहुल PostgreSQL 17 माइग्रेशन शुक्रवार तक करेंगे।',0)]])
    const result=groundClaims({...base,actionItems:[{task:'Complete PostgreSQL 17 migration',owner:'राहुल',due:'शुक्रवार',status:'pending',sourceId:'1'}]},evidence)
    expect(result.actionItems).toMatchObject([{owner:'राहुल',due:'शुक्रवार'}])
  })
})
