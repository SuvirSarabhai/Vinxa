import { useEffect, useRef, useState } from 'react'
import { phase5ResultSchema } from '../../../shared/phase5'
import type { Phase5Result } from '../../../shared/phase5'
import { SafeMarkdown } from './SafeMarkdown'
import { timestamp } from './session'

export function AskVinxaPage() {
  const [meetings,setMeetings]=useState<{id:string;title:string}[]>([]),[provider,setProvider]=useState('Checking provider…')
  useEffect(()=>{
    let alive=true
    const refresh=async()=>{try{const [library,status]=await Promise.all([window.vinxaMeetings.list(),window.vinxaMeetings.status()]);if(alive){setMeetings(library.meetings);setProvider(status.provider==='ollama'?'Local (Ollama)':'Cloud ('+status.provider+') — retrieved snippets are sent to this provider.')}}catch{if(alive)setProvider('Provider status unavailable. Check AI Provider in Settings.')}}
    void refresh();const off=window.vinxaMeetings.onChange(()=>void refresh());return()=>{alive=false;off()}
  },[])
  return <><p role="status">{provider}</p><AskVinxa meetings={meetings}/></>
}
export function AskVinxa({meetings}: {meetings:{id:string;title:string}[]}) {
  const [question, setQuestion] = useState('')
  const [scope, setScope] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [turns, setTurns] = useState<{question:string; result:Phase5Result}[]>([])
  const inFlight = useRef(false)
  const [loading,setLoading]=useState(true)
  useEffect(()=>{
    let current=true;setLoading(true)
    void window.vinxaPhase5.request({type:'ask-history',...(scope?{meetingId:scope}:{})}).then(value=>{
      if(current)setTurns((value.conversation ?? []).map(turn=>({question:turn.question,result:phase5ResultSchema.parse(turn.result)})))
    }).catch(()=>{if(current)setError('Saved conversations could not be loaded.')}).finally(()=>{if(current)setLoading(false)})
    return()=>{current=false}
  },[scope])
  async function ask() {
    if (inFlight.current || loading || !question.trim()) return
    inFlight.current = true; setBusy(true); setError(''); setNotice('')
    const submitted = question.trim()
    try {
      const result = await window.vinxaPhase5.request({type:'ask', question:submitted, ...(scope ? {meetingId:scope} : {}),
        history: turns.slice(-3).map(turn => ({question:turn.question, answer:turn.result.answer?.markdown ?? turn.result.message}))})
      setTurns(current => [...current, {question:submitted, result}]); setQuestion('')
    } catch (e) {setError(e instanceof Error ? e.message : 'Ask Vinxa could not answer. Try again.')}
    finally {inFlight.current = false; setBusy(false)}
  }
  async function openLink(url:string) {
    try {const result = await window.vinxaPhase5.request({type:'open-link', url}); setNotice(result.message)}
    catch (e) {setError(e instanceof Error ? e.message : 'Link could not be opened.')}
  }
  async function openCitation(p:NonNullable<Phase5Result['passages']>[number]) {
    try {await window.vinxaPhase5.request({type:'open-passage', id:p.meetingId, ...(p.segmentId ? {segmentId:p.segmentId}:{}), atMs:p.atMs,category:p.sourceType ?? 'Transcript',targetId:p.targetId})}
    catch (e) {setError(e instanceof Error ? e.message : 'Evidence could not be opened.')}
  }
  return <section className="panel" aria-label="Ask Vinxa"><h2>Ask Vinxa</h2>
    <p>Search transcripts, summaries, notes, decisions and actions across saved meetings using the global AI provider. The last three turns help with follow-ups.</p>
    <label>Search in <select aria-label="Ask meeting scope" value={scope} disabled={busy} onChange={e => {setScope(e.target.value); setTurns([]); setError(''); setNotice('')}}>
      <option value="">All saved meetings</option>{meetings.map(m => <option key={m.id} value={m.id}>{m.title}</option>)}</select></label>
    <div className="ask-conversation" aria-busy={busy}>{turns.map((turn, i) => <article key={i} className="ask-turn">
      <h3>{turn.question}</h3>
      <SafeMarkdown text={turn.result.answer?.markdown ?? turn.result.message} openLink={url => void openLink(url)}/>
      <button type="button" onClick={() => {void navigator.clipboard.writeText(turn.result.answer?.markdown ?? turn.result.message).then(() => setNotice('Answer copied.')).catch(() => setError('Copy failed.'))}}>Copy answer</button>
      {(turn.result.answer?.citations ?? turn.result.passages)?.map(p => <article className="segment" key={p.meetingId+(p.targetId ?? p.segmentId)+(p.sourceType ?? '')}><div>
        <button type="button" onClick={() => void openCitation(p)}>{p.title} · {p.startedAt===undefined ? 'Date unavailable' : new Date(p.startedAt).toLocaleDateString()} · {p.sourceType ?? 'Transcript'}{p.segmentId ? ' · '+p.speaker+' · '+timestamp(p.atMs) : ''}</button><p>{p.text}</p>
      </div></article>)}
    </article>)}</div>
    {busy && <p role="status"><span className="ask-progress"/>Finding evidence and generating a validated answer…</p>}
    <form onSubmit={e => {e.preventDefault(); void ask()}}><label>Question<input aria-label="Ask question" required maxLength={500} disabled={busy} value={question} onChange={e => setQuestion(e.target.value)}/></label>
      <button disabled={busy || loading || !question.trim()}>Ask Vinxa</button>
      <button type="button" disabled={busy || !turns.length} onClick={() => {void window.vinxaPhase5.request({type:'ask-clear',...(scope?{meetingId:scope}:{})}).then(()=>{setTurns([]);setError('');setNotice('')}).catch(()=>setError('Conversation could not be cleared.'))}}>Clear conversation</button>
    </form>
    {error && <p role="alert" className="error">{error}</p>}{notice && <p role="status">{notice}</p>}
  </section>
}
