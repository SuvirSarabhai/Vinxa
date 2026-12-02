import { describe, expect, it } from 'vitest'
import { discussionNotes } from './notes-format'

describe('discussion notes stay distinct from outcomes',()=>{
  it('removes restated decisions and assigned tasks but preserves their discussion context',()=>{
    const notes=[
      {title:'Database',bullets:[
        {text:'[00:00:05] Speaker 1 said PostgreSQL 17 was selected for the backend.',sourceIds:['a']},
        {text:'The comparison with MySQL focused on unstable query plans and rollback risk.',sourceIds:['a']}
      ]},
      {title:'Migration',bullets:[
        {text:'The backend migration was assigned to Rahul for Friday.',sourceIds:['b']},
        {text:'Existing schema compatibility needs review before the migration.',sourceIds:['b']}
      ]}
    ]
    const result=discussionNotes(notes,['Use PostgreSQL 17 for the backend'],[{task:'Complete the backend migration',owner:'Rahul',due:'Friday'}])
    expect(result.map(note=>note.bullets.map(b=>b.text))).toEqual([
      ['The comparison with MySQL focused on unstable query plans and rollback risk.'],
      ['Existing schema compatibility needs review before the migration.']
    ])
    expect(notes[0].bullets).toHaveLength(2)
  })

  it('retains detailed concerns and suggestions even when they mention the chosen technology',()=>{
    const result=discussionNotes([{title:'Performance',bullets:[
      {text:'PostgreSQL 17 showed 240 ms latency, and a cache was suggested as an alternative.',sourceIds:['a']}
    ]}],['Use PostgreSQL 17'],[])
    expect(result[0].bullets).toHaveLength(1)
  })
})
