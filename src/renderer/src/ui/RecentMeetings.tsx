import { useEffect, useState } from 'react'
import type { Meeting } from '../../../shared/meetings'
import type { SearchResult } from '../../../shared/phase4'

export function RecentMeetings({open}: {open:(target:SearchResult)=>void}) {
  const [meetings,setMeetings]=useState<Meeting[]>([])
  useEffect(()=>{
    let active=true, sequence=0
    const refresh=async()=>{
      const request=++sequence
      try {
        const library=await window.vinxaMeetings.list()
        if(active&&request===sequence)setMeetings([...library.meetings].sort((a,b)=>b.startedAt-a.startedAt).slice(0,4))
      } catch { if(active&&request===sequence)setMeetings([]) }
    }
    void refresh()
    const off=window.vinxaMeetings.onChange(()=>void refresh())
    return()=>{active=false;off()}
  },[])
  if(!meetings.length)return null
  return <nav className="recent-meetings" aria-label="Recent meetings"><h2>Recent meetings</h2>{meetings.map(meeting=><button key={meeting.id} title={meeting.title} onClick={()=>open({meetingId:meeting.id,title:meeting.title,category:'Title',targetId:meeting.id,text:meeting.title,snippet:meeting.title,segmentId:null,source:null,speaker:null,atMs:null})}>{meeting.title}</button>)}</nav>
}
