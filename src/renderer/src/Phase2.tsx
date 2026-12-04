import { DemoWorkspace, DemoBell, DemoPreferences } from './ui/action-demo/Workspace'
import { useActionDemo } from './ui/action-demo/model'
import { settingsTabs } from './ui/settings-navigation'
import { LoadingSpinner, useModuleLoading } from './ui/Loading'
import { Help } from './ui/Help'
import { FailureNotice } from './ui/FailureNotice'
import { useEffect, useReducer, useState } from 'react'
import { initialNavigation, workspaceNavigation } from './ui/workspace-navigation'
import type { Phase2Snapshot } from '../../shared/phase2'
import type { Meeting } from '../../shared/meetings'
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
  busy,
  transcriptSnapshot,
  resetTranscript,
  openMeeting
}: {
  snapshot: Phase2Snapshot
  command: CommandHandler
  busy: boolean
  transcriptSnapshot: Phase2Snapshot
  resetTranscript: () => void
  openMeeting: (id:string) => void
}) {
  const duration = useDuration(snapshot)
  const [savedMeeting,setSavedMeeting]=useState<Meeting|null>(null)
  const [bookmarkMessage,setBookmarkMessage]=useState('')
  useEffect(()=>{
    if(snapshot.state!=='completed'||!snapshot.sessionId){setSavedMeeting(null);return}
    let active=true
    const refresh=async()=>{try{const result=await window.vinxaMeetings.list();if(active)setSavedMeeting(result.meetings.find(meeting=>meeting.id===snapshot.sessionId)??null)}catch{if(active)setSavedMeeting(null)}}
    void refresh();const off=window.vinxaMeetings.onChange(()=>void refresh())
    return()=>{active=false;off()}
  },[snapshot.state,snapshot.sessionId])
  return (
    <div className={'home-dashboard home-'+snapshot.state}>
      <section className="panel home-session">
        <div><p className="eyebrow">{snapshot.state==='recording'?'RECORDING':snapshot.state==='paused'?'PAUSED':snapshot.state==='completed'?'RECORDING COMPLETED':'READY TO RECORD'}</p>
          <h2>{snapshot.config.title}</h2><p className="muted">{snapshot.state==='recording'?'Capturing the selected audio sources.':snapshot.state==='paused'?'Audio capture is paused.':snapshot.state==='completed'?savedMeeting?`Saved meeting · Notes ${savedMeeting.notesStatus}`:'Finishing the recording and checking saved meeting…':'Start with participant consent.'}</p></div>
        <time className="session-duration">{duration}</time><StatusBadge snapshot={snapshot}/>
        <div className="home-session-actions">
          {snapshot.state==='completed'&&savedMeeting&&<button className="primary" onClick={()=>openMeeting(savedMeeting.id)}>Open meeting</button>}
          <SessionControls snapshot={snapshot} command={command} busy={busy}/>
          {['recording','paused'].includes(snapshot.state)&&<button onClick={()=>void command({type:'show-overlay'})}><Icon name="overlay"/>Show overlay</button>}
          {snapshot.state==='recording'&&<button disabled={busy} onClick={()=>void window.vinxaPhase5.request({type:'bookmark'}).then(result=>setBookmarkMessage(result.message)).catch(()=>setBookmarkMessage('Bookmark could not be added.'))}><Icon name="bookmark"/>Bookmark moment</button>}
        </div>
        {bookmarkMessage&&snapshot.state==='recording'&&<p role="status" className="muted">{bookmarkMessage}</p>}
      </section>
      <div className="dashboard-grid">
      <aside className="dashboard-sidebar">
        <AudioCard source="mic" snapshot={snapshot} />
        <AudioCard source="system" snapshot={snapshot} />
        <ShortcutHints snapshot={snapshot} />
      </aside>
      <section className="panel transcript-panel">
        <header className="transcript-heading">
          <div>
            <h2>{snapshot.state==='completed'?'Recording transcript':'Live transcript'}</h2>
            <p className="muted">
              {snapshot.mode === 'demo'
                ? 'Written sample · no audio is captured'
                : snapshot.engine.provider === 'local' && snapshot.mode === 'online' ? 'Local Base fallback · cloud connection unavailable' : snapshot.mode === 'online' ? 'Cloud speech recognition · Deepgram' : 'On-device speech recognition · no cloud processing'}
            </p>
          </div>
          <div className="transcript-heading-actions">
            <span className="entry-count">{transcriptSnapshot.segments.length} entries</span>
            <button disabled={!transcriptSnapshot.segments.length && !transcriptSnapshot.pauses.length}
              title="Clear this transcript view. Saved meetings are kept, and new speech will continue to appear."
              onClick={resetTranscript}>Reset transcript</button>
          </div>
        </header>
        <Transcript snapshot={transcriptSnapshot} />
        <footer className="transcript-footer">
          <span>
            <Icon name="shield" />
            {snapshot.mode === 'demo' ? 'Sample transcript' : snapshot.mode === 'online' && snapshot.engine.provider !== 'local' ? 'Processed by Deepgram' : 'Processed on this device'}
          </span>
          <CopyLines snapshot={snapshot} command={command} />
        </footer>
      </section>
      </div>
    </div>
  )
}

export function Phase2App() {
  const { snapshot, command, busy, error } = useSession()
  useModuleLoading(!snapshot && !error, 'Preparing your workspace…')
  const [navigation, dispatchNavigation] = useReducer(workspaceNavigation, initialNavigation)
  const demoWorkspace = useActionDemo()
  const { view, settingsTab, passage } = navigation.current
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [transcriptReset, setTranscriptReset] = useState<{sessionId:string|null; ids:Set<string>; pauses:number}|null>(null)
  function navigate(destination: 'dashboard'|'library'|'transcription'|'ai'|'tools'|'settings'|'help'|'ask'|'actions'|'teams') {
    if(destination==='transcription'||destination==='ai')dispatchNavigation({type:'go',location:{view:'settings',settingsTab:destination}})
    else dispatchNavigation({type:'go',location:{view:destination,...(destination==='settings'?{settingsTab:'general'}:{})}})
  }
  useEffect(()=>{
    const handleNavigation=(event:Event)=>{const target=(event as CustomEvent).detail;if(['dashboard','library','transcription','ai','tools','settings','help','ask'].includes(target))navigate(target)}
    window.addEventListener('vinxa:navigate',handleNavigation);
    const settings=(event:Event)=>{const tab=(event as CustomEvent).detail;if(settingsTabs.some(item=>item.id===tab))dispatchNavigation({type:'go',location:{view:'settings',settingsTab:tab}})}
    window.addEventListener('vinxa:settings',settings);return()=>{window.removeEventListener('vinxa:navigate',handleNavigation);window.removeEventListener('vinxa:settings',settings)}
  },[])
  useEffect(()=>{
    if(!snapshot||snapshot.mode==='demo'||window.location.hash)return
    let active=true
    void window.vinxaPhase5.request({type:'onboarding-status'}).then(result=>{if(active&&result.onboardingSuggested)dispatchNavigation({type:'suggest-help'})}).catch(()=>undefined)
    return()=>{active=false}
  },[snapshot?.mode])
  useEffect(() => {
    const offPassage = window.vinxaPhase5.onPassage(target => dispatchNavigation({type:'go',location:{view:'library',passage:target}}))
    const offTools = window.vinxaPhase5.onOpenTools(() => dispatchNavigation({type:'go',location:{view:'tools'}}))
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
  const transcriptSnapshot = transcriptReset?.sessionId === snapshot.sessionId
    ? {...snapshot, segments:snapshot.segments.filter(segment=>!transcriptReset.ids.has(segment.id)), pauses:snapshot.pauses.slice(transcriptReset.pauses)}
    : snapshot
  return (
    <div className={`app-shell ${view === 'dashboard' ? 'is-home' : ''} ${sidebarCollapsed?'is-sidebar-collapsed':''}`}>
      <aside className="app-sidebar" aria-label="Workspace sidebar">
        <div className="brand">
          <span className="brand-mark">
            <Icon name="wave" />
          </span>
          <strong>Vinxa</strong>
          <button className="sidebar-toggle" aria-label={sidebarCollapsed?'Expand sidebar':'Collapse sidebar'} title={sidebarCollapsed?'Expand sidebar':'Collapse sidebar'} aria-expanded={!sidebarCollapsed} onClick={()=>setSidebarCollapsed(value=>!value)}><Icon name="overlay"/></button>
        </div>
        <div className="sidebar-mode"><ModeBadge snapshot={snapshot} /></div>
        <button className="primary sidebar-record" title={snapshot.mode==='demo'?'Start a written sample':'Start a recording with consent'} aria-label={snapshot.mode==='demo'?'Start sample':'Start recording'}
          disabled={!['idle','completed','error','interrupted'].includes(snapshot.state)||busy||(!snapshot.engine.ready&&!snapshot.engine.captureWhilePreparing)}
          onClick={()=>void command({type:'start'})}><Icon name="play"/><span>{snapshot.mode==='demo'?'Start sample':'Start recording'}</span></button>
        <nav className="sidebar-nav" aria-label="Main navigation">
          {([
            { name: 'dashboard', label: 'Home', icon: 'dashboard' },
            { name: 'library', label: 'Meetings', icon: 'library' },
            { name: 'actions', label: 'Actions', icon: 'check' },
            { name: 'teams', label: 'Teams', icon: 'layers' },
            { name: 'ask', label: 'Ask Vinxa', icon: 'search' },
            { name: 'tools', label: 'Tools', icon: 'tools' },
            { name: 'settings', label: 'Settings', icon: 'settings' },
            { name: 'help', label: 'Help', icon: 'info' }
          ] as const).map(({ name, label, icon }) => (
            <button
              key={name}
              title={label}
              aria-label={label}
              aria-current={view === name ? 'page' : undefined}
              onClick={() => navigate(name)}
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
        <button className="back-button" type="button" aria-label="Go back" title="Go back"
          disabled={!navigation.previous.length} onClick={() => dispatchNavigation({type:'back'})}>
          <Icon name="arrow" />Back
        </button>
        <div className="page-heading">
          <div>
            <p className="eyebrow">YOUR LOCAL MEETING WORKSPACE</p>
            <h1>
              {view === 'dashboard'
                ? 'Your meetings, remembered.'
                : view === 'actions' ? 'Actions' : view === 'teams' ? 'Teams' : view === 'help' ? 'Help and onboarding'
                : view === 'settings'
                  ? 'Settings'
                  : view === 'ask' ? 'Ask Vinxa' : view === 'tools'
                    ? 'Meeting tools'
                  : 'Meeting library'}
            </h1>
            <p className="muted">
              {view === 'dashboard'
                ? 'Stay in the conversation. Keep the words that matter.'
                : view === 'actions' ? 'Track personal and team actions.' : view === 'teams' ? 'Manage your teams and their shared actions.' : view === 'help' ? 'Set up Vinxa, find answers and troubleshoot your meetings.'
                : view === 'settings'
                  ? 'Make Vinxa work the way you do.'
                  : view === 'ask' ? 'Answers from your saved meetings, with sources.' : view === 'tools'
                    ? 'Bookmarks, audio imports, and integrations.'
                  : 'A home for your meeting memory.'}
            </p>
          </div>
          {(view==='actions'||view==='teams')&&<div className="demo-header-tools"><span className="demo-pill">Demo data</span><DemoBell demo={demoWorkspace} go={navigate}/></div>}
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
          <Dashboard snapshot={snapshot} command={command} busy={busy} transcriptSnapshot={transcriptSnapshot}
            resetTranscript={()=>setTranscriptReset({sessionId:snapshot.sessionId,ids:new Set(snapshot.segments.map(segment=>segment.id)),pauses:snapshot.pauses.length})}
            openMeeting={id=>dispatchNavigation({type:'go',location:{view:'library',passage:{meetingId:id,title:'',category:'Title',targetId:id,text:'',snippet:'',segmentId:null,source:null,speaker:null,atMs:null}}})}
            />
        ) : view==='actions'||view==='teams' ? <DemoWorkspace key={view} page={view} demo={demoWorkspace} subpage={navigation.current.subpage??''} openSubpage={subpage=>dispatchNavigation({type:'go',location:{subpage}})}/> : view === 'help' ? (
          <Help onNavigate={navigate} snapshot={snapshot} />
        ) : view === 'settings' ? (
          <Settings notifications={<DemoPreferences demo={demoWorkspace}/>} snapshot={snapshot} command={command} busy={busy} tab={settingsTab} onTabChange={tab=>dispatchNavigation({type:'go',location:{settingsTab:tab}})} />
        ) : view === 'tools' ? (
          <Phase5Tools embedded demo={snapshot.mode === 'demo'} snapshot={snapshot} />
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
