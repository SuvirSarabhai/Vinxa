import { useEffect, useRef, useState, type ReactNode } from 'react'
import { me, self, statuses, timings, type Demo, type Task } from './model'

export function Modal({
  title,
  close,
  children,
  drawer = false
}: {
  title: string
  close: () => void
  children: ReactNode
  drawer?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return (
    <dialog
      ref={ref}
      className={'demo-dialog ' + (drawer ? 'demo-drawer' : '')}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
    >
      <header>
        <h2>{title}</h2>
        <button aria-label="Close dialog" onClick={close}>
          ×
        </button>
      </header>
      {children}
    </dialog>
  )
}
export function TaskList({
  rows,
  demo,
  edit
}: {
  rows: Task[]
  demo: Demo
  edit: (t: Task) => void
}) {
  return (
    <div className="demo-table">
      <table>
        <thead>
          <tr>
            {['Action', 'Ownership', 'Assignee', 'Deadline', 'Status'].map(
              (label) => (
                <th key={label}>{label}</th>
              )
            )}
          </tr>
        </thead>
        <tbody>
          {rows.map((task) => {
            const team = demo.groups.find((t) => t.id === task.team)
            return (
              <tr key={task.id}>
                <td>
                  <button className="demo-title" onClick={() => edit(task)}>
                    {task.title}
                  </button>
                </td>
                <td>
                  <span className="demo-pill">{team?.name ?? 'Personal'}</span>
                </td>
                <td>
                  {task.owner === me
                    ? 'Me'
                    : (team?.members.find((m) => m.email === task.owner)
                        ?.name ?? 'Unassigned')}
                </td>
                <td>{task.due || 'Not specified'}</td>
                <td>{task.status}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {!rows.length && (
        <p className="demo-empty">No actions match this view.</p>
      )}
    </div>
  )
}
export function TaskEditor({
  initial,
  demo,
  close,
  suggestion = false
}: {
  initial: Task
  demo: Demo
  close: () => void
  suggestion?: boolean
}) {
  const [draft, setDraft] = useState(initial)
  const [confirm, setConfirm] = useState<'' | 'delete' | 'move'>('')
  const [destination, setDestination] = useState(demo.joined[0]?.id ?? '')
  const [assigned, setAssigned] = useState(me)
  const [evidence, setEvidence] = useState(false)
  const [error, setError] = useState('')
  const team = demo.joined.find((t) => t.id === draft.team)
  const exists = !!demo.tasksById[draft.id]
  const update = (key: keyof Task, value: string) =>
    setDraft((old) => ({ ...old, [key]: value }))
  const save = (task: Task) => {
    if (!task.title.trim()) return
    const result = (suggestion ? demo.acceptSuggestion : demo.save)({
      ...task,
      title: task.title.trim()
    })
    if (result) return setError(result)
    close()
  }
  return (
    <Modal
      drawer
      title={
        suggestion
          ? 'Review suggestion'
          : exists
            ? 'Action details'
            : 'New action'
      }
      close={close}
    >
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {confirm === 'delete' ? (
        <>
          <p>Delete “{draft.title}” from every action view?</p>
          <footer>
            <button onClick={() => setConfirm('')}>Keep action</button>
            <button
              className="danger"
              onClick={() => {
                demo.remove(draft.id)
                close()
              }}
            >
              Confirm delete
            </button>
          </footer>
        </>
      ) : confirm === 'move' ? (
        <>
          <p>
            Moving this personal action makes its details visible to all members
            of the selected team.
          </p>
          <label>
            Destination team
            <select
              value={destination}
              onChange={(e) => {
                setDestination(e.target.value)
                setAssigned(me)
              }}
            >
              {demo.joined.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Assign to
            <select
              value={assigned}
              onChange={(e) => setAssigned(e.target.value)}
            >
              {demo.joined
                .find((t) => t.id === destination)
                ?.members.map((m) => (
                  <option key={m.email} value={m.email}>
                    {m.name}
                  </option>
                ))}
            </select>
          </label>
          <footer>
            <button onClick={() => setConfirm('')}>Back</button>
            <button
              className="primary"
              onClick={() =>
                save({ ...draft, team: destination, owner: assigned })
              }
            >
              Confirm move
            </button>
          </footer>
        </>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            save(draft)
          }}
        >
          <label>
            Title
            <input
              autoFocus
              required
              maxLength={180}
              value={draft.title}
              onChange={(e) => update('title', e.target.value)}
            />
          </label>
          <div className="demo-fields">
            <label>
              Ownership
              {exists || suggestion ? (
                <strong>{team?.name ?? 'Personal'}</strong>
              ) : (
                <select
                  aria-label="Ownership"
                  value={draft.team}
                  onChange={(e) =>
                    setDraft({ ...draft, team: e.target.value, owner: me })
                  }
                >
                  <option value="">Personal</option>
                  {demo.joined.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              )}
            </label>
            <label>
              Assignee
              <select
                aria-label="Assignee"
                value={draft.owner}
                onChange={(e) => update('owner', e.target.value)}
              >
                <option value="">Unassigned</option>
                {(team?.members ?? [self]).map((m) => (
                  <option value={m.email} key={m.email}>
                    {m.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Deadline
              <input
                type="date"
                value={draft.due}
                onChange={(e) => update('due', e.target.value)}
              />
            </label>
            <label>
              Status
              <select
                aria-label="Status"
                value={draft.status}
                onChange={(e) => update('status', e.target.value)}
              >
                {statuses.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
            <label>
              Priority
              <select
                value={draft.priority}
                onChange={(e) => update('priority', e.target.value)}
              >
                <option value="">Not specified</option>
                {['Low', 'Medium', 'High'].map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
            <label>
              Reminder
              <select
                value={draft.reminder}
                onChange={(e) => update('reminder', e.target.value)}
              >
                {['None', ...timings].map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
          </div>
          <label>
            Description
            <textarea
              rows={3}
              value={draft.description}
              onChange={(e) => update('description', e.target.value)}
            />
          </label>
          {draft.source ? (
            <section>
              <h3>Source meeting</h3>
              <p>{draft.source.meeting}</p>
              <button
                type="button"
                aria-expanded={evidence}
                onClick={() => setEvidence(!evidence)}
              >
                Transcript · {draft.source.time}
              </button>
              {evidence && <blockquote>{draft.source.quote}</blockquote>}
            </section>
          ) : (
            <p className="muted">Created manually</p>
          )}
          <footer>
            <button className="primary" disabled={!draft.title.trim()}>
              {suggestion
                ? 'Accept action'
                : exists
                  ? 'Save changes'
                  : 'Create action'}
            </button>
            {suggestion && (
              <button
                type="button"
                disabled={!draft.title.trim()}
                onClick={() => {
                  demo.saveSuggestion({ ...draft, title: draft.title.trim() })
                  close()
                }}
              >
                Save for review
              </button>
            )}
            {exists && draft.status !== 'Completed' && (
              <button
                type="button"
                disabled={!draft.title.trim()}
                onClick={() => save({ ...draft, status: 'Completed' })}
              >
                Mark done
              </button>
            )}
            {exists && !draft.team && demo.joined.length > 0 && (
              <button
                type="button"
                disabled={!draft.title.trim()}
                onClick={() => setConfirm('move')}
              >
                Move to team
              </button>
            )}
            {exists && (
              <button
                className="danger"
                type="button"
                onClick={() => setConfirm('delete')}
              >
                Delete
              </button>
            )}
          </footer>
        </form>
      )}
    </Modal>
  )
}
