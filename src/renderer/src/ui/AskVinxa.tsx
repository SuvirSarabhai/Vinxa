import { LoadingIndicator } from './Loading'
import { useRef, useState } from 'react'
import type { Phase5Result } from '../../../shared/phase5'
import { SafeMarkdown } from './SafeMarkdown'
import { timestamp } from './session'

export function AskVinxa({meetings}: {meetings:{id:string;title:string}[]}) {
  const [question, setQuestion] = useState('')
  const [scope, setScope] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [turns, setTurns] = useState<{question:string; result:Phase5Result}[]>([])
  const inFlight = useRef(false)
  async function ask() {
    if (inFlight.current || !question.trim()) return
    inFlight.current = true; setBusy(true); setError(''); setNotice('')
    const submitted = question.trim()
    try {
      const result = await window.vinxaPhase5.request({type:'ask', question:submitted, ...(scope ? {meetingId:scope} : {}),
        history: turns.slice(-3).map(turn => ({question:turn.question, answer:turn.result.answer?.markdown ?? turn.result.message}))})
      setTurns(current => [...current.slice(-9), {question:submitted, result}]); setQuestion('')
    } catch (e) {setError(e instanceof Error ? e.message : 'Ask Vinxa could not answer. Try again.')}
    finally {inFlight.current = false; setBusy(false)}
  }
  async function openLink(url:string) {
    try {const result = await window.vinxaPhase5.request({type:'open-link', url}); setNotice(result.message)}
    catch (e) {setError(e instanceof Error ? e.message : 'Link could not be opened.')}
  }
  async function openCitation(meetingId:string, segmentId:string, atMs:number) {
    try {await window.vinxaPhase5.request({type:'open-passage', id:meetingId, segmentId, atMs})}
    catch (e) {setError(e instanceof Error ? e.message : 'Evidence could not be opened.')}
  }
  return <section className="panel" aria-label="Ask Vinxa"><h2>Ask Vinxa</h2>{busy && <LoadingIndicator label="Finding an answer in your meetings…" />}
    <p>Answers use saved transcript evidence and your notes provider. The last three turns help with follow-ups. OpenAI is used only when enabled in Settings.</p>
    <label>Search in <select aria-label="Ask meeting scope" value={scope} disabled={busy} onChange={e => {setScope(e.target.value); setTurns([]); setError(''); setNotice('')}}>
      <option value="">All saved meetings</option>{meetings.map(m => <option key={m.id} value={m.id}>{m.title}</option>)}</select></label>
    <div className="ask-conversation" aria-busy={busy}>{turns.map((turn, i) => <article key={i} className="ask-turn">
      <h3>{turn.question}</h3>
      <SafeMarkdown text={turn.result.answer?.markdown ?? turn.result.message} openLink={url => void openLink(url)}/>
      <button type="button" onClick={() => {void navigator.clipboard.writeText(turn.result.answer?.markdown ?? turn.result.message).then(() => setNotice('Answer copied.')).catch(() => setError('Copy failed.'))}}>Copy answer</button>
      {(turn.result.answer?.citations ?? turn.result.passages)?.map(p => <article className="segment" key={p.meetingId+p.segmentId}><div>
        <button type="button" onClick={() => void openCitation(p.meetingId, p.segmentId, p.atMs)}>{p.title} · {p.speaker} · {timestamp(p.atMs)}</button><p>{p.text}</p>
      </div></article>)}
    </article>)}</div>
    <form onSubmit={e => {e.preventDefault(); void ask()}}><label>Question<input aria-label="Ask question" required maxLength={500} disabled={busy} value={question} onChange={e => setQuestion(e.target.value)}/></label>
      <button disabled={busy || !question.trim()}>Ask Vinxa</button>
      <button type="button" disabled={busy || !turns.length} onClick={() => {setTurns([]); setError(''); setNotice('')}}>Clear conversation</button>
    </form>
    {error && <p role="alert" className="error">{error}</p>}{notice && <p role="status">{notice}</p>}
  </section>
}
