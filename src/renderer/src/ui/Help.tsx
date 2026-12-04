import { useState } from 'react'
import type { Phase2Snapshot } from '../../../shared/phase2'
import { WorkspaceSettings } from './WorkspaceSettings'
import { OnboardingWizard } from './OnboardingWizard'

type Destination = 'dashboard' | 'transcription' | 'ai' | 'settings' | 'tools' | 'library'
type HelpEntry = { title: string; category: string; text: string; destination?: Destination; action?: string }

const onboarding = [
  { title: 'Understand privacy and consent', text: 'Inform participants before recording. Offline speech stays on this laptop. Online Deepgram receives selected audio; a cloud notes provider receives transcript content separately. Confirm consent in the recording setup.', destination: 'dashboard', action: 'Open Home' },
  { title: 'Choose microphone and mute behaviour', text: 'Choose your microphone in recording setup. Meeting-app mute does not mute Vinxa: nearby voices can still be captured. Use the Vinxa Microphone mute control, Pause, or Stop. Headphones help prevent echo.', destination: 'dashboard', action: 'Open Home' },
  { title: 'Check microphone capture', text: 'Make a short microphone-only recording after consent. Speak, mute Vinxa, unmute, Pause/Resume, then Stop. Inspect the saved transcript and microphone WAV. This guide does not run an automated microphone test.', destination: 'dashboard', action: 'Open Home' },
  { title: 'Check meeting or system audio', text: 'Make a short system-audio recording with a meeting or known speech clip. Check the selected meeting target and output device. All system audio can include unrelated apps. Verify the saved system WAV and transcript before a real meeting.', destination: 'dashboard', action: 'Open Home' },
  { title: 'Choose speech models and check storage', text: 'In Settings → Transcription choose Online Deepgram or Offline. Offline models must already be downloaded. Multilingual Base supports English/Hindi; Small can refine saved audio after Stop. Save speech changes; changes apply while idle or after recording. Check the storage location and warnings in Settings.', destination: 'transcription', action: 'Open Transcription' },
  { title: 'Configure shortcuts and meeting notes', text: 'Review registered shortcuts in Settings. In Settings → AI & Notes select a provider/model, Test Connection, then Save Configuration. Ollama must be running for local notes. Cloud notes need separate permission and credentials. Finish with a short consent → record → Stop → Library → notes → export test.', destination: 'ai', action: 'Open AI Provider' }
] satisfies { title: string; text: string; destination: Destination; action: string }[]

const faq: HelpEntry[] = [
  { category: 'Recording and audio', title: 'Does muting Teams, Zoom or Meet also mute Vinxa?', text: 'No. Meeting-app mute only controls that meeting app. Use Vinxa Microphone mute to prevent Vinxa from saving or transcribing microphone audio. System audio can continue. Pause stops capture from both sources; Stop saves the session. Closing the overlay only hides it.', destination: 'settings', action: 'Open Settings' },
  { category: 'Recording and audio', title: 'What happens if a microphone disconnects or meeting capture fails?', text: 'When possible, remote audio continues after a microphone disconnect. Reconnect the mic, then Pause/Resume, or select another mic in Settings while paused. Meeting-app audio retries can fall back to ALL system audio with a warning; this includes other apps, music and browser tabs. Check the capture indicator.' },
  { category: 'AI models and language', title: 'Which model should I use for English and Hindi names?', text: 'Choose Hinglish and a multilingual offline model such as Base or Small. The .en models are English-only. Hotwords can help names such as Navya, Devansh and Aniket, but recognition is not guaranteed. Two-model mode uses Base live and Small after Stop. A heavier local model can fall behind on a CPU laptop.', destination: 'transcription', action: 'Open Transcription' },
  { category: 'AI models and language', title: 'What happens when Deepgram loses its connection?', text: 'Vinxa attempts cached multilingual Base, shows a warning and warms the local engine while captured audio remains saved. Base and its Python runtime must already be available. Warm-up can leave gaps in live captions. Small refinement is queued only if Small is installed. Vinxa does not switch back to Deepgram during that session.', destination: 'transcription', action: 'Open Transcription' },
  { category: 'AI models and troubleshooting', title: 'Why are notes pending, slow, timing out or not generated?', text: 'Open the meeting in Library and read its processing status. Refinement may need review: compare and apply its candidate, retry it, or choose Use live transcript for notes. In Settings → AI & Notes test and save the intended provider. Local Ollama must be running (ollama serve); an 8B CPU model can take minutes and exceed the configured timeout. Notes jobs are serialized and wait during recording. Failed generation preserves saved notes. Notes never silently switch providers.', destination: 'ai', action: 'Open AI Provider' },
  { category: 'Recording and audio', title: 'Why do speaker labels say Unknown or group people together?', text: 'Microphone/system source labels are not proof of distinct people. Deepgram can supply remote speaker labels; local labels are estimates and overlapping voices can be ambiguous. Review and rename labels in Library. Local Base fallback does not identify individual remote voices.', destination: 'library', action: 'Open Library' },
  { category: 'Shortcuts and bookmarks', title: 'Where are my shortcuts and bookmarks?', text: 'Settings shows shortcut bindings, registration failures and reset controls. The tray remains available if a shortcut conflicts. Ctrl+Alt+B bookmarks an exact moment while recording; Tools shows saved bookmarks. A lagging moment can show pending, then fill with matching speech. A moment without matching speech never substitutes a nearby line.', destination: 'tools', action: 'Open Tools' },
  { category: 'Privacy and security', title: 'Where is my meeting saved and is it encrypted?', text: 'The default profile is %APPDATA%\\vinxa-desktop; Settings shows the actual meeting storage location. Transcripts and notes use SQLite, with separate microphone/system WAVs under managed meeting folders. API keys use Windows secure storage. Optional profile encryption uses Windows EFS, requires a supported Windows edition and NTFS, and must be enabled in Settings → Storage & Privacy and verified after restart. It is not SQLCipher or per-meeting AES encryption. Exports are outside profile encryption.', destination: 'settings', action: 'Open Settings' },
  { category: 'Privacy and security', title: 'How do I export, delete a meeting or free storage?', text: 'Open a saved meeting in Library to export Markdown/PDF, delete audio only, or delete the meeting after confirmation. Settings provides real storage totals, export-all text, previewed retention and typed profile reset. Copies you exported, backed up or sent elsewhere remain unless separately removed. SSDs and synced storage prevent a guarantee of forensic erasure.', destination: 'settings', action: 'Open Settings' },
  { category: 'Tools and integrations', title: 'Can Vinxa detect a meeting, encrypt data or send decisions to a CRM?', text: 'Settings → General offers meeting detection hints; Storage & Privacy offers Windows EFS. Tools contains the local mock CRM and opt-in Salesforce upserts. Detection never bypasses consent and can miss inaccessible calls. EFS is applied and checked on restart. Salesforce needs your API instance, a securely entered access token, verified object/lookup/text/external-ID mapping and explicit send confirmation. No CRM credentials or org are supplied by Vinxa.', destination: 'tools', action: 'Open Tools' },
  { category: 'Troubleshooting', title: 'What should I do after a crash, device error or export failure?', text: 'Review the visible app error. Open interrupted sessions in Library and recover committed transcript/audio before notes. For device errors check permissions and reconnect/reselect the device. For export failure choose a writable destination. Help has a redacted Copy diagnostics action. Help has six-step guided setup checks using real consented recordings; a demo cannot pass them.', destination: 'settings', action: 'Open Settings' }
]

export function Help({ onNavigate, snapshot }: { onNavigate(destination: Destination): void; snapshot?:Phase2Snapshot }) {
  const [query, setQuery] = useState('')
  const search = query.trim().toLocaleLowerCase()
  const matches = (text: string) => !search || text.toLocaleLowerCase().includes(search)
  const showGuide = matches('Getting started onboarding guide ' + onboarding.map(step => step.title + ' ' + step.text).join(' '))
  const results = faq.filter(entry => matches(entry.category + ' ' + entry.title + ' ' + entry.text))
  return <div className="help-center">
    {snapshot&&<details className="panel" open={snapshot.mode!=='demo'}><summary>Run guided setup checks</summary><OnboardingWizard snapshot={snapshot} onNavigate={onNavigate}/></details>}
    <section className="panel"><label className="field">Search help<input type="search" aria-label="Search help" placeholder="Try consent, Hindi, notes, mute or encryption" value={query} onChange={event => setQuery(event.target.value)} /></label>
      <p className="muted">Use Guided setup checks for real consented recordings and readiness checks, or search the manual onboarding guide and FAQ below.</p>
      {search && <p role="status">{results.length + Number(showGuide)} matching help topics</p>}
    </section>
    {showGuide && <section className="panel" aria-labelledby="onboarding-guide"><h2 id="onboarding-guide">Getting started: onboarding guide</h2>
      <ol className="help-steps">{onboarding.map(step => <li key={step.title}><h3>{step.title}</h3><p>{step.text}</p><button type="button" onClick={() => onNavigate(step.destination)}>{step.action}</button></li>)}</ol>
    </section>}
    {!!results.length && <section className="panel" aria-labelledby="help-faq"><h2 id="help-faq">Frequently asked questions</h2>
      {results.map(entry => <details className="help-question" key={entry.title} open={search ? true : undefined}><summary>{entry.title}</summary><p className="eyebrow">{entry.category}</p><p>{entry.text}</p>
        {entry.destination && <button type="button" onClick={() => onNavigate(entry.destination!)}>{entry.action}</button>}
      </details>)}
    </section>}
    {snapshot&&snapshot.mode!=='demo'&&!search&&<WorkspaceSettings section="diagnostics"/>}
    {!showGuide && !results.length && <p className="panel" role="status">No matching help topics. Try a shorter search.</p>}
  </div>
}
