import { useState } from 'react'
import type { MeetingCommand, MeetingDetail } from '../../../shared/meetings'

export function Participants({detail,command,busy}:{detail:MeetingDetail;command:(value:MeetingCommand)=>Promise<unknown>;busy:boolean}) {
  const [drafts,setDrafts] = useState<Record<string,string>>({})
  return <section className="speaker-management" aria-label="Participants"><h3>Participants</h3>
    {!detail.participants?.length && <p>No identified participants in this transcript.</p>}
    {detail.participants?.map(person => <form key={person.speakerId} className="meeting-edit" onSubmit={event => {
      event.preventDefault(); void command({type:'speaker',id:detail.meeting.id,source:person.source,speakerId:person.speakerId,name:drafts[person.speakerId] ?? person.name})
    }}><label>{person.source === 'mic' ? 'Local' : 'Remote'}<input aria-label={'Name for '+person.name} required maxLength={160} disabled={busy}
      value={drafts[person.speakerId] ?? person.name} onChange={event => setDrafts({...drafts,[person.speakerId]:event.target.value})}/></label>
      <button disabled={busy || !(drafts[person.speakerId] ?? person.name).trim()}>Save name</button></form>)}
  </section>
}
