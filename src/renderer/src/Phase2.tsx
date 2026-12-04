import { SpeechSettings } from './ui/SpeechSettings'
import { AISettings } from './ui/AISettings'
import { LoadingSpinner, useModuleLoading } from './ui/Loading'
import { Help } from './ui/Help'
import { FailureNotice } from './ui/FailureNotice'
import { useEffect, useState } from 'react'
import type { SearchResult } from '../../shared/phase4'
import type { Phase2Snapshot } from '../../shared/phase2'
import { useOverlayDrag } from './use-overlay-drag'
import { Icon } from './ui/Icon'
import { Transcript } from './ui/Transcript'
import { Setup } from './ui/Setup'
import { Settings, OpacitySetting } from './ui/Settings'
import { Library } from './ui/Library'
import { Phase5Tools } from './Phase5'
import { AudioCard, ModeBadge, SessionControls, ShortcutHints, StatusBadge } from './ui/SessionWidgets'
import { useDuration, useSession } from './ui/session'
import type { CommandHandler } from './ui/session'
import { MicrophoneControl } from './ui/MicrophoneControl'
import { AskVinxaPage } from './ui/AskVinxa'

function CopyLines({ snapshot, command }: { snapshot: Phase2Snapshot; command: CommandHandler }) {
  const [copied, setCopied] = useState(false)
  return (
    <button
      disabled={!snapshot.segments.some((segment) => segment.isFinal)}
      onClick={async () => {
        if (await command({ type: 'copy-lines' })) {
          setCopied(true)
          setTimeout(() => setCopied(false), 2000)
        }
      }}
    >
      <Icon name={copied ? 'check' : 'copy'} />
      {copied ? 'Copied' : 'Copy recent lines'}
    </button>
  )
}

function Overlay({
  snapshot,
  command,
  busy,
  error
}: {
  snapshot: Phase2Snapshot
  command: CommandHandler
  busy: boolean
  error: string
}) {
  const dragHandlers = useOverlayDrag(true)
  const duration = useDuration(snapshot)
  return (
    <main className={`overlay-shell ${snapshot.collapsed ? 'is-collapsed' : ''}`} {...dragHandlers}
      onKeyDown={event => { if (event.key === 'Escape' && snapshot.overlayFullscreen) void command({type:'overlay-window', action:'fullscreen'}) }}>
      <header className="overlay-drag">
        <span className="overlay-brand">
          <Icon name="wave" />
          <strong>Vinxa</strong>
        </span>
        <ModeBadge snapshot={snapshot} />
        <StatusBadge snapshot={snapshot} />
        <time className="duration-small">{duration}</time>
        <button
          className="icon-button"
          aria-label="Open main window"
          title="Open main window"
          onClick={() => void command({ type: 'open-library' })}
        >
          <Icon name="dashboard" />
        </button>
        {!snapshot.collapsed && (
          <button
            className="icon-button"
            aria-label="Collapse"
            title="Collapse"
            onClick={() => void command({ type: 'collapse' })}
          >
            <Icon name="collapse" />
          </button>
        )}
        <div className="overlay-window-controls" aria-label="Overlay window controls">
          <button className="icon-button" aria-label="Minimize overlay" title="Minimize overlay" onClick={() => void command({type:'overlay-window', action:'minimize'})}>−</button>
          <button className="icon-button" aria-label={snapshot.overlayFullscreen ? 'Exit full screen' : 'Full screen overlay'} title={snapshot.overlayFullscreen ? 'Exit full screen (Esc)' : 'Full screen overlay'} onClick={() => void command({type:'overlay-window', action:'fullscreen'})}>⛶</button>
          <button className="icon-button overlay-close" aria-label="Close overlay" title="Close overlay — recording continues" onClick={() => void command({type:'overlay-window', action:'close'})}>×</button>
        </div>
      </header>
      <div className="overlay-mic-row"><MicrophoneControl snapshot={snapshot} command={command} /></div>
      {snapshot.collapsed ? (
        <div className="collapsed-controls">
          <SessionControls snapshot={snapshot} command={command} busy={busy} compact />
          <button className="primary" onClick={() => void command({ type: 'collapse' })}>
            <Icon name="expand" />
            Expand
          </button>
          {error && (
            <span className="error collapsed-error" role="alert">
              {error}
            </span>
          )}
        </div>
      ) : (
        <div className="overlay-body">
          <div className="overlay-session-bar">
            <SessionControls snapshot={snapshot} command={command} busy={busy} compact />
            <span className="muted">
              {snapshot.mode === 'demo' ? 'Written sample · no audio captured' : snapshot.engine.provider === 'local' && snapshot.mode === 'online' ? 'Local Base fallback transcript' : snapshot.mode === 'online' ? 'Live Deepgram transcript' : 'Live local transcript'}
            </span>
          </div>
          {error && (
            <p className="error message" role="alert">
              {error}
            </p>
          )}
          <p className="overlay-notice">{snapshot.notice}</p>
          <Transcript snapshot={snapshot} />
          <footer className="overlay-footer">
            <CopyLines snapshot={snapshot} command={command} />
            <OpacitySetting snapshot={snapshot} command={command} />
          </footer>
        </div>
      )}
    </main>
  )
}

function Dashboard({
  snapshot,
  command,
  busy
}: {
  snapshot: Phase2Snapshot
  command: CommandHandler
  busy: boolean
}) {
  const duration = useDuration(snapshot)
  return (
    <div className="dashboard-grid">
      <aside className="dashboard-sidebar">
        <section className="panel session-card">
          <div className="section-heading">
            <div>
              <p className="eyebrow">CURRENT SESSION</p>
              <h2>{snapshot.config.title}</h2>
            </div>
            <span className="icon-tile">
              <Icon name="wave" />
            </span>
          </div>
          <div className="duration-row">
            <time className="session-duration">{duration}</time>
            <StatusBadge snapshot={snapshot} />
          </div>
          <SessionControls snapshot={snapshot} command={command} busy={busy} />
          <button
            className="full-width"
            disabled={!snapshot.ready}
            onClick={() => void command({ type: 'show-overlay' })}
          >
            <Icon name="overlay" />
            Show overlay
          </button>
          <p className="session-caption">
            {snapshot.mode === 'demo'
              ? 'Try the controls with a written sample.'
              : 'Start with consent. Pause whenever you need.'}
          </p>
        </section>
        <AudioCard source="mic" snapshot={snapshot} />
        <AudioCard source="system" snapshot={snapshot} />
        <ShortcutHints snapshot={snapshot} />
      </aside>
      <section className="panel transcript-panel">
        <header className="transcript-heading">
          <div>
            <h2>Live transcript</h2>
            <p className="muted">
              {snapshot.mode === 'demo'
                ? 'Written sample · no audio is captured'
                : snapshot.engine.provider === 'local' && snapshot.mode === 'online' ? 'Local Base fallback · cloud connection unavailable' : snapshot.mode === 'online' ? 'Cloud speech recognition · Deepgram' : 'On-device speech recognition · no cloud processing'}
            </p>
          </div>
          <span className="entry-count">{snapshot.segments.length} entries</span>
        </header>
        <Transcript snapshot={snapshot} />
        <footer className="transcript-footer">
          <span>
            <Icon name="shield" />
            {snapshot.mode === 'demo' ? 'Sample transcript' : snapshot.mode === 'online' && snapshot.engine.provider !== 'local' ? 'Processed by Deepgram' : 'Processed on this device'}
          </span>
          <CopyLines snapshot={snapshot} command={command} />
        </footer>
      </section>
    </div>
  )
}

export function Phase2App() {
  const { snapshot, command, busy, error } = useSession()
  useModuleLoading(!snapshot && !error, 'Preparing your workspace…')
  const [view, setView] = useState<'dashboard' | 'library' | 'transcription' | 'ai' | 'tools' | 'settings' | 'help' | 'ask'>('dashboard')
  const [passage, setPassage] = useState<SearchResult | null>(null)
  useEffect(()=>{
    const navigate=(event:Event)=>{const target=(event as CustomEvent).detail;if(['dashboard','library','transcription','ai','tools','settings','help'].includes(target))setView(target)}
    window.addEventListener('vinxa:navigate',navigate);return()=>window.removeEventListener('vinxa:navigate',navigate)
  },[])
  useEffect(()=>{
    if(!snapshot||snapshot.mode==='demo'||window.location.hash)return
    let active=true
    void window.vinxaPhase5.request({type:'onboarding-status'}).then(result=>{if(active&&result.onboardingSuggested)setView(current=>current==='dashboard'?'help':current)}).catch(()=>undefined)
    return()=>{active=false}
  },[snapshot?.mode])
  useEffect(() => {
    const offPassage = window.vinxaPhase5.onPassage(target => { setPassage(target); setView('library') })
    const offTools = window.vinxaPhase5.onOpenTools(() => setView('tools'))
    return () => { offPassage(); offTools() }
  }, [])
  const theme = snapshot?.runtimeSettings?.theme ?? 'light'
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => { document.documentElement.dataset.theme = theme === 'system' ? media.matches ? 'dark' : 'light' : theme }
    apply(); media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [theme])
  const route = window.location.hash.slice(1)
  if (!snapshot)
    return (
      <main className="loading-shell">
        <span className="brand-mark">
          <Icon name="wave" />
        </span>
        <h1>Vinxa</h1>
        {error && <p role="alert">{error}</p>}
      </main>
    )
  if (route === 'setup')
    return (
      <Setup key={snapshot.consentRequest} snapshot={snapshot} command={command} busy={busy} error={error} />
    )
  if (route === 'overlay') return <Overlay snapshot={snapshot} command={command} busy={busy} error={error} />
  return (
    <div className={`app-shell ${view === 'dashboard' ? 'is-home' : ''}`}>
      <aside className="app-sidebar" aria-label="Workspace sidebar">
        <div className="brand">
          <span className="brand-mark">
            <Icon name="wave" />
          </span>
          <strong>Vinxa</strong>
        </div>
        <div className="sidebar-mode"><ModeBadge snapshot={snapshot} /></div>
        <nav className="sidebar-nav" aria-label="Main navigation">
          {([
            { name: 'dashboard', label: 'Home', icon: 'dashboard' },
            { name: 'library', label: 'Meetings', icon: 'library' },
            { name: 'transcription', label: 'Transcription', icon: 'transcript' },
            { name: 'ai', label: 'AI Provider', icon: 'settings' },
            { name: 'ask', label: 'Ask Vinxa', icon: 'search' },
            { name: 'tools', label: 'Tools', icon: 'tools' },
            { name: 'settings', label: 'Settings', icon: 'settings' },
            { name: 'help', label: 'Help', icon: 'info' }
          ] as const).map(({ name, label, icon }) => (
            <button
              key={name}
              title={label}
              aria-current={view === name ? 'page' : undefined}
              onClick={() => setView(name)}
            >
              <Icon name={icon} />
              <span className="sidebar-label">{label}</span>
            </button>
          ))}
        </nav>
        <div className="sidebar-footer">
          <span className={`engine-indicator ${snapshot.engine.ready ? 'engine-ready' : ''}`} role="status">
            <span className="status-dot" />
            {!snapshot.engine.ready && snapshot.engine.phase !== 'error' && <LoadingSpinner />}{snapshot.engine.ready ? snapshot.mode === 'demo' ? 'Demo ready' : snapshot.engine.provider === 'local' ? 'Local engine ready' : snapshot.mode === 'online' ? 'Online mode ready' : 'Local engine ready' : snapshot.engine.phase === 'error' ? 'Speech unavailable' : snapshot.engine.phase === 'connecting' ? 'Connecting to Deepgram…' : 'Warming local speech…'}
          </span>
          <p className="sidebar-help">{snapshot.mode === 'demo' ? 'Sample text only' : 'Your local meeting workspace'}</p>
        </div>
      </aside>
      <main className={`workspace app-content ${view === 'dashboard' ? 'home-content' : ''}`}>
        <div className="page-heading">
          <div>
            <p className="eyebrow">YOUR LOCAL MEETING WORKSPACE</p>
            <h1>
              {view === 'dashboard'
                ? 'Your meetings, remembered.'
                : view === 'transcription' ? 'Transcription mode'
                : view === 'ai' ? 'AI provider and notes'
                : view === 'help' ? 'Help and onboarding'
                : view === 'settings'
                  ? 'Settings'
                  : view === 'ask' ? 'Ask Vinxa' : view === 'tools'
                    ? 'Meeting tools'
                  : 'Meeting library'}
            </h1>
            <p className="muted">
              {view === 'dashboard'
                ? 'Stay in the conversation. Keep the words that matter.'
                : view === 'transcription' ? 'Choose online Deepgram or a local speech model.'
                : view === 'ai' ? 'Choose how summaries, notes, decisions and actions are generated.'
                : view === 'help' ? 'Set up Vinxa, find answers and troubleshoot your meetings.'
                : view === 'settings'
                  ? 'Make Vinxa work the way you do.'
                  : view === 'ask' ? 'Answers from your saved meetings, with sources.' : view === 'tools'
                    ? 'Bookmarks, integrations, and speech configuration.'
                  : 'A home for your meeting memory.'}
            </p>
          </div>
          {view === 'dashboard' && (
            <span className="privacy-tag">
              <Icon name="shield" />
              {snapshot.mode === 'demo' ? 'No audio captured' : snapshot.mode === 'online' && snapshot.engine.provider !== 'local' ? 'Cloud transcription' : 'On-device transcription'}
            </span>
          )}
        </div>
        {error && (
          <FailureNotice message={error}/>
        )}
        {view === 'dashboard' && (
          <div className="engine-message">
            {snapshot.engine.ready || snapshot.engine.phase === 'error' ? <span className="status-dot" /> : <LoadingSpinner />}
            <span role="status">{snapshot.engine.message}</span>
            <span className="session-notice">{snapshot.notice}</span>
          </div>
        )}
        {view === 'dashboard' ? (
          <Dashboard snapshot={snapshot} command={command} busy={busy} />
        ) : view === 'transcription' ? (
          snapshot.mode === 'demo' ? <p className="notice">Transcription settings are available in a real recording profile.</p> : <SpeechSettings />
        ) : view === 'ai' ? (
          <AISettings demo={snapshot.mode === 'demo'} />
        ) : view === 'help' ? (
          <Help onNavigate={setView} snapshot={snapshot} />
        ) : view === 'settings' ? (
          <Settings snapshot={snapshot} command={command} busy={busy} />
        ) : view === 'tools' ? (
          <Phase5Tools embedded demo={snapshot.mode === 'demo'} />
        ) : view === 'ask' ? null : (
          <Library snapshot={snapshot} target={passage} />
        )}
        <div hidden={view!=='ask'}><AskVinxaPage/></div>
        <footer className="app-footer">
          <span>
            <Icon name="shield" />
            {snapshot.mode === 'demo'
              ? 'Demo mode uses sample text and does not open audio devices.'
              : 'Meeting-app mute does not mute Vinxa. Use Pause or Stop to end capture.'}
          </span>
          <span>Vinxa Desktop · Local meeting memory</span>
        </footer>
      </main>
    </div>
  )
}
