import { useEffect, useState } from 'react'
import { blankTask, me, statuses, timings, type Demo, type Task } from './model'
import { TaskEditor, TaskList } from './TaskViews'
import { Teams } from './TeamViews'
import './workspace.css'

export function DemoWorkspace({
  page,
  demo,
  subpage,
  openSubpage
}: {
  page: 'actions' | 'teams'
  demo: Demo
  subpage: string
  openSubpage: (name: string) => void
}) {
  const [scope, setScope] = useState('My actions')
  const teamId = subpage
  const [scopeTeam, setScopeTeam] = useState(demo.joined[0]?.id ?? '')
  const [completed, setCompleted] = useState(false)
  const [mine, setMine] = useState(false)
  const [status, setStatus] = useState('')
  const [search, setSearch] = useState('')
  const review = subpage === 'review'
  const setReview = (value: boolean) => openSubpage(value ? 'review' : '')
  const [editor, setEditor] = useState<Task | null>(null)
  const { setFeedback } = demo
  useEffect(() => setFeedback(''), [page, subpage, setFeedback])
  const team = demo.joined.find((t) => t.id === teamId)
  const isTeam = page === 'teams'
  const byTeam = isTeam || scope === 'By team'
  const selectedId = isTeam
    ? teamId
    : (demo.joined.find((t) => t.id === scopeTeam)?.id ??
      demo.joined[0]?.id ??
      '')
  const visible = (task: Task) =>
    !task.team || demo.joined.some((t) => t.id === task.team)
  const { requested, setRequested } = demo
  const requestedTask = demo.tasksById[requested]
  const accessibleTask =
    requestedTask && visible(requestedTask) ? requestedTask : null
  useEffect(() => {
    if (!requested) return
    if (accessibleTask) setEditor(accessibleTask)
    setRequested('')
  }, [requested, accessibleTask, setRequested])
  const rows = Object.values(demo.tasksById).filter(
    (t) =>
      visible(t) &&
      (byTeam
        ? !!selectedId &&
          t.team === selectedId &&
          (!isTeam || !mine || t.owner === me)
        : scope === 'Personal'
          ? !t.team
          : !t.team || t.owner === me) &&
      (t.status === 'Completed') === completed &&
      (!status || t.status === status) &&
      t.title.toLowerCase().includes(search.trim().toLowerCase())
  )
  const suggestions = demo.review.filter(visible)
  const toolbar = (
    <>
      <div className="demo-bar">
        {byTeam && !isTeam && (
          <select
            aria-label="Joined team"
            value={selectedId}
            onChange={(e) => setScopeTeam(e.target.value)}
          >
            {demo.joined.map((t) => (
              <option value={t.id} key={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        )}
        {isTeam && (
          <select
            aria-label="Team assignee filter"
            value={mine ? 'mine' : 'all'}
            onChange={(e) => setMine(e.target.value === 'mine')}
          >
            <option value="all">All members</option>
            <option value="mine">Assigned to me</option>
          </select>
        )}
        <input
          type="search"
          aria-label="Search actions"
          placeholder="Search actions…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <div className="demo-switch">
          {['Open', 'Completed'].map((s, i) => (
            <button
              key={s}
              aria-pressed={completed === !!i}
              onClick={() => {
                setCompleted(!!i)
                setStatus('')
              }}
            >
              {s}
            </button>
          ))}
        </div>
        {!completed && (
          <select
            aria-label="Status filter"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
          >
            <option value="">All statuses</option>
            {statuses.slice(0, 2).map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        )}
        <button
          className="primary"
          disabled={byTeam && !demo.joined.some((t) => t.id === selectedId)}
          onClick={() =>
            setEditor(blankTask(byTeam ? selectedId : '', demo.prefs.timing))
          }
        >
          + New action
        </button>
      </div>
      <TaskList demo={demo} rows={rows} edit={setEditor} />
    </>
  )
  return (
    <section className="demo-work">
      {demo.feedback && <p role="status">{demo.feedback}</p>}
      {isTeam ? (
        <Teams
          key={team?.id ?? 'list'}
          demo={demo}
          selected={team}
          select={(id) => {
            openSubpage(id)
            setSearch('')
            setStatus('')
            setCompleted(false)
            setMine(false)
          }}
          actions={toolbar}
        />
      ) : review ? (
        <>
          <button onClick={() => setReview(false)}>← Actions</button>
          <h2>Review suggested actions</h2>
          <button onClick={demo.regenerateSuggestions}>
            Regenerate demo notes
          </button>
          <div className="demo-card">
            {suggestions.map((s) => (
              <article key={s.id}>
                <div>
                  <small>
                    {s.source?.meeting} ·{' '}
                    {demo.groups.find((t) => t.id === s.team)?.name ??
                      'Personal'}
                  </small>
                  <h3>{s.title}</h3>
                  <p>
                    {s.owner === me ? 'Me' : 'Unassigned'} ·{' '}
                    {s.due || 'Not specified'}
                  </p>
                  <blockquote>
                    {s.source?.quote} · {s.source?.time}
                  </blockquote>
                </div>
                <button
                  className="primary"
                  onClick={() => demo.acceptSuggestion(s)}
                >
                  Accept
                </button>
                <button onClick={() => setEditor(s)}>Edit</button>
                <button onClick={() => demo.dismissSuggestion(s.id)}>
                  Dismiss
                </button>
              </article>
            ))}
            {!suggestions.length && <p>No suggestions left to review.</p>}
          </div>
        </>
      ) : (
        <>
          <div className="demo-switch">
            {['My actions', 'Personal', 'By team'].map((s) => (
              <button
                key={s}
                aria-pressed={scope === s}
                onClick={() => setScope(s)}
              >
                {s}
              </button>
            ))}
          </div>
          {
            <div className="demo-review">
              <div>
                <strong>{suggestions.length ? 'Needs review' : 'Meeting suggestions'}</strong>
                <p>
                  {suggestions.length ? `${suggestions.length} suggested actions from your demo meetings.` : 'All suggestions have been reviewed.'}
                </p>
              </div>
              <button onClick={() => setReview(true)}>
                Review suggestions
              </button>
            </div>
          }
          {toolbar}
        </>
      )}
      {editor && (
        <TaskEditor
          key={editor.id}
          initial={editor}
          demo={demo}
          suggestion={demo.review.some((t) => t.id === editor.id)}
          close={() => setEditor(null)}
        />
      )}
    </section>
  )
}

export function DemoBell({
  demo,
  go
}: {
  demo: Demo
  go: (page: 'actions' | 'teams') => void
}) {
  const accessible = demo.notices.filter((n) => {
    if (!demo.prefs[n.kind]) return false
    if (n.kind === 'invitation') return demo.pending.includes(n.target)
    const task = demo.tasksById[n.target]
    return (
      task &&
      task.status !== 'Completed' &&
      task.owner === me &&
      (!task.team || demo.joined.some((t) => t.id === task.team))
    )
  })
  return (
    <details className="demo-bell">
      <summary aria-label="Demo notifications">
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          aria-hidden="true"
        >
          <path d="M4 17h16l-2-3V9a6 6 0 0 0-12 0v5zM10 20a2 2 0 0 0 4 0" />
        </svg>
        {accessible.filter((n) => !n.read).length}
      </summary>
      <div>
        <strong>Demo notifications</strong>
        <button
          onClick={() =>
            demo.setNotices((old) => old.map((n) => ({ ...n, read: true })))
          }
        >
          Mark all read
        </button>
        {accessible.map((n) => (
          <div className="demo-notice" key={n.id}>
            <button
              onClick={(e) => {
                e.currentTarget.closest('details')!.open = false
                demo.setNotices((old) =>
                  old.map((i) => (i.id === n.id ? { ...i, read: true } : i))
                )
                if (n.kind === 'invitation') {
                  go('teams')
                } else {
                  demo.setRequested(n.target)
                  go('actions')
                }
              }}
            >
              {n.read ? 'Read' : 'Unread'} ·{' '}
              {n.kind === 'invitation'
                ? 'Invitation to ' +
                  demo.groups.find((t) => t.id === n.target)?.name
                : (n.kind === 'assignment'
                    ? 'Assigned to you'
                    : 'Due reminder') +
                  ' · ' +
                  demo.tasksById[n.target].title}
            </button>
            <button
              className="demo-read-toggle"
              onClick={() =>
                demo.setNotices((old) =>
                  old.map((item) =>
                    item.id === n.id ? { ...item, read: !item.read } : item
                  )
                )
              }
            >
              {n.read ? 'Mark unread' : 'Mark read'}
            </button>
          </div>
        ))}
        {!accessible.length && <p>No demo notifications.</p>}
      </div>
    </details>
  )
}

export function DemoPreferences({ demo }: { demo: Demo }) {
  const [preview, setPreview] = useState('')
  const { prefs, setPrefs } = demo
  return (
    <section className="panel demo-work">
      <h2>Notification preferences</h2>
      <p>Demo data · Preview notifications in this session.</p>
      {(['reminder', 'invitation', 'assignment'] as const).map((key, i) => (
        <label className="check" key={key}>
          <input
            type="checkbox"
            checked={prefs[key]}
            onChange={(e) => setPrefs({ ...prefs, [key]: e.target.checked })}
          />
          {['Action reminders', 'Team invitations', 'Task assignments'][i]}
        </label>
      ))}
      <label>
        Default reminder
        <select
          value={prefs.timing}
          onChange={(e) => setPrefs({ ...prefs, timing: e.target.value })}
        >
          {timings.map((t) => (
            <option key={t}>{t}</option>
          ))}
        </select>
      </label>
      <label>
        Snooze duration
        <select
          value={prefs.snooze}
          onChange={(e) => setPrefs({ ...prefs, snooze: e.target.value })}
        >
          {['10 minutes', '30 minutes', '1 hour'].map((t) => (
            <option key={t}>{t}</option>
          ))}
        </select>
      </label>
      <button
        onClick={() =>
          setPreview('Due reminder · Prepare personal demo checklist')
        }
      >
        Preview notification
      </button>
      {preview && (
        <aside className="demo-review" role="status">
          <div>
            <strong>Demo preview</strong>
            <p>{preview}</p>
          </div>
          {!preview.startsWith('Snoozed') && (
            <button onClick={() => setPreview('Snoozed for ' + prefs.snooze)}>
              Snooze
            </button>
          )}
          <button onClick={() => setPreview('')}>Dismiss</button>
        </aside>
      )}
    </section>
  )
}
