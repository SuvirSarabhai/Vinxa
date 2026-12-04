import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { MeetingDetail } from '../../../shared/meetings'
import { transcriptSpeaker } from '../../../shared/speaker-label'
import { timestamp } from './session'
import { Icon } from './Icon'

export function continuesPassage(previous:MeetingDetail['transcript'][number]|undefined, current:MeetingDetail['transcript'][number]):boolean {
  return !!previous && !!current.speakerId && previous.speakerId===current.speakerId && previous.source===current.source && previous.endMs===current.startMs
}

export function SavedTranscript({detail, jump, seek, onSeek, playerHost}: {
  detail:MeetingDetail; jump:string|null; seek:{atMs:number;serial:number}|null; onSeek:(atMs:number)=>void
  playerHost?:HTMLElement|null
}) {
  const [query,setQuery]=useState(''), [speaker,setSpeaker]=useState('')
  const [time,setTime]=useState(0), [speed,setSpeed]=useState(1), [error,setError]=useState('')
  const [duration,setDuration]=useState<number|null>(null), [volume,setVolume]=useState(1)
  const [playing,setPlaying]=useState(false)
  const [source,setSource]=useState<'mic'|'system'>(detail.meeting.systemAudioPath ? 'system' : 'mic')
  const audio=useRef<HTMLAudioElement>(null)
  const desiredTime=useRef(0)
  const available=Boolean(source==='mic' ? detail.meeting.microphoneAudioPath : detail.meeting.systemAudioPath)
  function seekAudio(atMs:number) {
    desiredTime.current=Math.max(0,Math.min(atMs,duration??atMs))/1000
    setTime(desiredTime.current*1000)
    restorePosition()
  }
  async function togglePlayback() {
    if (!audio.current) return
    if (!audio.current.paused) { audio.current.pause(); return }
    try { await audio.current.play(); setError('') }
    catch { setError('Audio could not be played. Check that the recording file is available, then try again.') }
  }
  function restorePosition() {
    if (!audio.current) return
    audio.current.playbackRate=speed
    audio.current.volume=volume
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
  const originalPrevious=new Map(detail.transcript.map((segment,index)=>[segment.id,detail.transcript[index-1]]))
  const continued=(segment:MeetingDetail['transcript'][number],index:number)=>continuesPassage(visible[index-1],segment)&&originalPrevious.get(segment.id)?.id===visible[index-1]?.id
  const player = <footer className="saved-audio-player" aria-label="Meeting audio player">
      <button className="primary player-play" disabled={!available||!!error} onClick={()=>void togglePlayback()} aria-label={playing?'Pause audio':'Play audio'} title={playing?'Pause audio':'Play audio'}><Icon name={playing?'pause':'play'}/></button>
      <button className="player-skip" disabled={!available||duration===null} onClick={()=>seekAudio(time-10000)} aria-label="Back 10 seconds" title="Back 10 seconds">−10</button>
      <button className="player-skip" disabled={!available||duration===null} onClick={()=>seekAudio(time+10000)} aria-label="Forward 10 seconds" title="Forward 10 seconds">+10</button>
      <output className="player-time" aria-label="Playback time">{timestamp(time)} / {duration===null ? '—' : timestamp(duration)}</output>
      <input className="player-seek" aria-label="Playback position" type="range" min={0} max={duration??0} step={100} value={Math.min(time,duration??0)} disabled={!available||duration===null} aria-valuetext={timestamp(time)} onChange={e=>seekAudio(Number(e.target.value))}/>
      <div className="player-options"><label>Audio<select aria-label="Audio track" value={source} onChange={e=>{desiredTime.current=audio.current?.currentTime ?? desiredTime.current;setSource(e.target.value as 'mic'|'system')}}>
        {detail.meeting.systemAudioPath && <option value="system">Meeting audio</option>}{detail.meeting.microphoneAudioPath && <option value="mic">Microphone</option>}{!available&&<option value={source}>Unavailable</option>}</select></label>
        <label>Speed<select aria-label="Playback speed" value={speed} onChange={e=>setSpeed(Number(e.target.value))}>{[0.5,0.75,1,1.25,1.5,2].map(rate=><option key={rate} value={rate}>{rate}×</option>)}</select></label></div>
      {available ? <audio ref={audio} hidden preload="metadata" src={'vinxa-audio://'+detail.meeting.id+'/'+source}
        onPlay={()=>setPlaying(true)} onPause={()=>setPlaying(false)} onEnded={()=>setPlaying(false)} onEmptied={()=>setPlaying(false)}
        onLoadedMetadata={()=>{restorePosition();setDuration(Number.isFinite(audio.current?.duration) ? audio.current!.duration*1000 : null)}} onTimeUpdate={()=>setTime((audio.current?.currentTime ?? 0)*1000)} onError={()=>{setPlaying(false);setError('Saved audio is unavailable. Check that the recording file still exists.')}}/> : <p>No saved audio is available.</p>}
      {available && <div className="player-readout"><label><Icon name="speaker"/><span className="sr-only">Volume</span><input aria-label="Playback volume" type="range" min="0" max="1" step="0.05" value={volume} onChange={e=>{const value=Number(e.target.value);setVolume(value);if(audio.current)audio.current.volume=value}}/></label></div>}
      {available && error && <button onClick={()=>{setError('');audio.current?.load()}}>Reload audio</button>}
      {error && <p role="alert">{error}</p>}
    </footer>
  return <>
    <header className="transcript-panel-heading"><h3>Transcript <small>{detail.transcript.length} passages</small></h3>
      <input type="search" aria-label="Search transcript" placeholder="Search transcript…" value={query} onChange={e=>setQuery(e.target.value)}/>
      <select aria-label="Filter transcript by speaker" value={speaker} onChange={e=>setSpeaker(e.target.value)}><option value="">All speakers</option>{names.map(name=><option key={name}>{name}</option>)}</select>
    </header>
    <div className="saved-transcript" tabIndex={0} aria-label="Transcript passages">
      {!visible.length && <p>{detail.transcript.length ? 'No matching passages.' : 'No finalized transcript was captured.'}</p>}
      {visible.map((segment,index)=><article id={'passage-'+segment.id} key={segment.id} data-source={segment.source}
        className={'segment '+(continued(segment,index)?'continued-passage ':'')+(jump===segment.id ? 'search-match ' : '')+(time>=segment.startMs && time<segment.endMs ? 'playing-segment' : '')}>
        <button className="passage-time" onClick={()=>onSeek(segment.startMs)} aria-label={'Seek to '+timestamp(segment.startMs)}><time>{timestamp(segment.startMs)}</time></button>
        <div className="passage-body"><strong className={continued(segment,index)?'sr-only':undefined}>{transcriptSpeaker(segment,detail.speakers)}</strong><p>{segment.text}</p></div>
      </article>)}
    </div>
    {playerHost ? createPortal(player,playerHost) : player}
  </>
}
