import {describe,expect,it} from 'vitest'
import {evaluateNotes} from './evaluation'
describe('annotated meeting quality evaluator',()=>{
  function dataset(){return {meetings:Array.from({length:5},(_,i)=>({
    id:'meeting-'+i,transcript:[{id:'s',meetingId:'meeting-'+i,source:'mic',speakerId:'you',text:'Ship Friday. Navya will send the plan.',startMs:0,endMs:1000,isFinal:true}],
    expected:{decisions:[{text:'Ship Friday',aliases:['Release on Friday'],sourceIds:['s']}],actions:[{text:'Send the plan',owner:'Navya',due:null,sourceIds:['s']}]},
    actual:{insights:{summary:'Release plan.',decisions:[{text:'Release on Friday',atMs:0}],actionItems:[{task:'Send the plan',owner:'Navya',due:null,status:'pending'}]},sources:{summary:'s',decisions:['s'],actions:['s']}}
  }))}}
  it('reports precision, recall and annotated citation correctness on five synthetic meetings',()=>{
    const report=evaluateNotes(dataset())
    expect(report.meetingCount).toBe(5)
    expect(report.decisions).toMatchObject({precision:1,recall:1,citationCorrectness:1})
    expect(report.actions).toMatchObject({precision:1,recall:1,citationCorrectness:1,ownerAccuracy:1,dateAccuracy:1})
  })
  it('penalizes invented claims, missing actions, wrong owners and invalid citations separately',()=>{
    const data=dataset()
    data.meetings[0].actual.insights.decisions.push({text:'Invented decision',atMs:0})
    data.meetings[1].actual.insights.actionItems=[]
    data.meetings[2].actual.insights.actionItems[0].owner='Wrong'
    data.meetings[3].actual.sources.decisions=['missing']
    const report=evaluateNotes(data)
    expect(report.decisions.precision).toBe(0.8333)
    expect(report.actions.recall).toBe(0.8)
    expect(report.decisions.citationCorrectness).toBe(0.6667)
    expect(report.actions.ownerAccuracy).toBe(0.75)
    expect(()=>evaluateNotes({meetings:data.meetings.slice(0,4)})).toThrow()
  })
})
