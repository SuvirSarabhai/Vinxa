import { useEffect, useRef, useState } from 'react'
import type { MeetingDetail } from '../../../shared/meetings'
import { transcriptSpeaker } from '../../../shared/speaker-label'
import { timestamp } from './session'

export function SavedTranscript({detail, jump, seek, onSeek}: {
  detail:MeetingDetail; jump:string|null; seek:{atMs:number;serial:number}|null; onSeek:(atMs:number)=>void
}) {
  const [query,setQuery]=useState(''), [speaker,setSpeaker]=useState('')
  const [time,setTime]=useState(0), [speed,setSpeed]=useState(1), [error,setError]=useState('')
  const [duration,setDuration]=useState<number|null>(null), [volume,setVolume]=useState(1)
  const [source,setSource]=useState<'mic'|'system'>(detail.meeting.systemAudioPath ? 'system' : 'mic')
  const audio=useRef<HTMLAudioElement>(null)
  const desiredTime=useRef(0)
  const available=Boolean(source==='mic' ? detail.meeting.microphoneAudioPath : detail.meeting.systemAudioPath)
  function restorePosition() {
    if (!audio.current) return
    audio.current.playbackRate=speed
    if (Number.isFinite(audio.current.duration)) audio.current.currentTime=Math.min(desiredTime.current,audio.current.duration)
  }
  useEffect(() => {
    if (!seek) return
    desiredTime.current=seek.atMs/1000
    setQuery('');setSpeaker('');setTime(seek.atMs)
    restorePosition()
  },[seek])
  useEffect(() => { if (audio.current) audio.current.playbackRate=speed },[speed])
  useEffect(() => {setError('');setDuration(null)},[source])
  useEffect(() => {
    if (!jump) return
    setQuery('');setSpeaker('')
    const timer=setTimeout(()=>document.getElementById('passage-'+jump)?.scrollIntoView({block:'center'}),0)
    return ()=>clearTimeout(timer)
  },[jump,seek])
  const names=[...new Set(detail.transcript.map(s=>transcriptSpeaker(s,detail.speakers)))]
  const visible=detail.transcript.filter(s=>(!speaker || transcriptSpeaker(s,detail.speakers)===speaker) && (!query || s.text.toLocaleLowerCase().includes(query.toLocaleLowerCase())))
  return <>
    <header className="transcript-panel-heading"><h3>Transcript <small>{detail.transcript.length} passages</small></h3>
      <input type="search" aria-label="Search transcript" placeholder="Search transcript…" value={query} onChange={e=>setQuery(e.target.value)}/>
      <select aria-label="Filter transcript by speaker" value={speaker} onChange={e=>setSpeaker(e.target.value)}><option value="">All speakers</option>{names.map(name=><option key={name}>{name}</option>)}</select>
    </header>
    <div className="saved-transcript" tabIndex={0} aria-label="Transcript passages">
      {!visible.length && <p>{detail.transcript.length ? 'No matching passages.' : 'No finalized transcript was captured.'}</p>}
      {visible.map(segment=><article id={'passage-'+segment.id} key={segment.id} data-source={segment.source}
        className={'segment '+(jump===segment.id ? 'search-match ' : '')+(time>=segment.startMs && time<segment.endMs ? 'playing-segment' : '')}>
        <div className="passage-meta"><strong>{transcriptSpeaker(segment,detail.speakers)}</strong><button onClick={()=>onSeek(segment.startMs)} aria-label={'Seek to '+timestamp(segment.startMs)}><time>{timestamp(segment.startMs)}</time></button></div>
        <p>{segment.text}</p>
      </article>)}
    </div>
    <footer className="saved-audio-player" aria-label="Meeting audio player">
      <div className="player-options"><label>Audio<select aria-label="Audio track" value={source} onChange={e=>{desiredTime.current=audio.current?.currentTime ?? desiredTime.current;setSource(e.target.value as 'mic'|'system')}}>
        <option value="system" disabled={!detail.meeting.systemAudioPath}>Meeting audio</option><option value="mic" disabled={!detail.meeting.microphoneAudioPath}>Microphone</option></select></label>
        <label>Speed<select aria-label="Playback speed" value={speed} onChange={e=>setSpeed(Number(e.target.value))}>{[0.5,0.75,1,1.25,1.5,2].map(rate=><option key={rate} value={rate}>{rate}×</option>)}</select></label></div>
      {available ? <audio ref={audio} controls preload="metadata" src={'vinxa-audio://'+detail.meeting.id+'/'+source}
        onLoadedMetadata={()=>{restorePosition();setDuration(Number.isFinite(audio.current?.duration) ? audio.current!.duration*1000 : null)}} onTimeUpdate={()=>setTime((audio.current?.currentTime ?? 0)*1000)} onError={()=>setError('Saved audio is unavailable. Check that the recording file still exists.')}/> : <p>No saved audio is available.</p>}
      {available && <div className="player-readout"><output aria-label="Playback time">{timestamp(time)} / {duration===null ? '—' : timestamp(duration)}</output><label>Volume<input aria-label="Playback volume" type="range" min="0" max="1" step="0.05" value={volume} onChange={e=>{const value=Number(e.target.value);setVolume(value);if(audio.current)audio.current.volume=value}}/></label></div>}
      {error && <p role="alert">{error}</p>}
    </footer>
  </>
}
