import { useEffect, useState } from 'react'
import type { Meeting } from '../../../shared/meetings'

export function HomeRecentMeetings({open,openLibrary,openTools}:{open:(id:string)=>void;openLibrary:()=>void;openTools:()=>void}) {
  const [meetings,setMeetings]=useState<Meeting[]>([])
  const [loading,setLoading]=useState(true)
  const [error,setError]=useState(false)
  useEffect(()=>{
    let active=true,sequence=0
    const refresh=async()=>{const current=++sequence;try{const result=await window.vinxaMeetings.list();if(active&&current===sequence){setMeetings([...result.meetings].sort((a,b)=>b.startedAt-a.startedAt).slice(0,3));setError(false)}}catch{if(active&&current===sequence)setError(true)}finally{if(active&&current===sequence)setLoading(false)}}
    void refresh();const off=window.vinxaMeetings.onChange(()=>void refresh())
    return()=>{active=false;off()}
  },[])
  return <section className="panel home-recent" aria-label="Recent meetings"><header className="home-recent-heading"><h2>Recent meetings</h2><div><button onClick={openLibrary}>Meeting library</button><button onClick={openTools}>Import audio and tools</button></div></header>
    {loading?<p className="muted">Loading meetings…</p>:error?<p role="alert">Meetings could not be loaded.</p>:!meetings.length?<p className="muted">Your saved meetings will appear here.</p>:
      <ul>{meetings.map(meeting=><li key={meeting.id}><div><strong>{meeting.title}</strong><small>{new Date(meeting.startedAt).toLocaleString()} · Notes {meeting.notesStatus}</small></div><button onClick={()=>open(meeting.id)}>Open meeting</button></li>)}</ul>}
  </section>
}
