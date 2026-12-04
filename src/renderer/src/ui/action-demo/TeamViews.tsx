import { useState } from 'react'
import { me, self, type Demo, type Role, type Team } from './model'
import { Modal } from './TaskViews'

export function Teams({
  demo,
  selected,
  select,
  actions
}: {
  demo: Demo
  selected?: Team
  select: (id: string) => void
  actions: React.ReactNode
}) {
  const [tab, setTab] = useState('Actions')
  const [modal, setModal] = useState('')
  const [value, setValue] = useState('')
  const [description, setDescription] = useState('')
  const [role, setRole] = useState<Role>('Member')
  const [error, setError] = useState('')
  const [target, setTarget] = useState('')
  const admin = selected?.members.find((m) => m.email === me)?.role === 'Admin'
  function open(name: string) {
    setModal(name)
    setValue('')
    setDescription('')
    setError('')
    setRole('Member')
  }
  function enter(id: string) {
    select(id)
    setTab('Actions')
  }
  function onlyAdmin(email: string) {
    return (
      selected?.members.filter((m) => m.role === 'Admin').length === 1 &&
      selected.members.some((m) => m.email === email && m.role === 'Admin')
    )
  }
  function submit() {
    const input = value.trim()
    if (modal === 'Create team') {
      if (!input) return setError('Enter a team name.')
      if (demo.joined.some((t) => t.name.toLowerCase() === input.toLowerCase()))
        return setError('You already have a team with that name.')
      const team: Team = {
        id: crypto.randomUUID(),
        name: input,
        description: description.trim(),
        members: [{ ...self, role: 'Admin' }],
        invites: []
      }
      demo.setGroups((old) => [...old, team])
      enter(team.id)
    } else if (modal === 'Join a team') {
      if (input.toUpperCase() === 'EXPIRED-DEMO')
        return setError('This team code has expired.')
      if (input.toUpperCase() !== 'FINANCE-DEMO')
        return setError('This team code is invalid.')
      const team = demo.groups.find((t) => t.id === 'finance')!
      if (demo.joined.some((t) => t.id === team.id))
        return setError('You already belong to this team.')
      demo.join(team)
      enter(team.id)
    } else if (modal === 'Invite member' && selected && admin) {
      const email = input.toLowerCase()
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
        return setError('Enter a valid email address.')
      if (
        [...selected.members, ...selected.invites].some(
          (m) => m.email === email
        )
      )
        return setError(
          'This person is already a member or has a pending invitation.'
        )
      demo.updateTeam({
        ...selected,
        invites: [...selected.invites, { email, name: email, role }]
      })
    } else if (
      selected &&
      (modal === 'Leave team' || modal === 'Remove member')
    ) {
      const email = modal === 'Leave team' ? me : target
      if ((email !== me && !admin) || onlyAdmin(email))
        return setError(
          'Another admin is required before this member can leave.'
        )
      demo.updateTeam({
        ...selected,
        members: selected.members.filter((m) => m.email !== email)
      })
      if (email === me) enter('')
    }
    setModal('')
  }
  return (
    <>
      {!selected ? (
        <>
          <div className="demo-bar">
            <h2>Your teams</h2>
            <button onClick={() => open('Create team')}>Create team</button>
            <button className="primary" onClick={() => open('Join a team')}>
              Join a team
            </button>
          </div>
          <section className="demo-card">
            {demo.joined.map((t) => (
              <article key={t.id}>
                <div>
                  <h3>{t.name}</h3>
                  <p>{t.description}</p>
                  <small>
                    {t.members.length} {t.members.length === 1 ? 'member' : 'members'} ·{' '}
                    {t.members.find((m) => m.email === me)?.role}
                  </small>
                </div>
                <button onClick={() => enter(t.id)}>Open {t.name}</button>
              </article>
            ))}
            {!demo.joined.length && <p>No joined teams yet.</p>}
          </section>
          <h2>Pending invitations</h2>
          <section className="demo-card">
            {demo.pending.map((id) => {
              const t = demo.groups.find((t) => t.id === id)!
              return (
                <article key={id}>
                  <h3>{t.name}</h3>
                  <button
                    className="primary"
                    onClick={() => {
                      demo.join(t)
                      enter(id)
                    }}
                  >
                    Accept invitation
                  </button>
                  <button
                    onClick={() =>
                      demo.setPending((old) => old.filter((i) => i !== id))
                    }
                  >
                    Decline
                  </button>
                </article>
              )
            })}
            {!demo.pending.length && <p>No pending invitations.</p>}
          </section>
        </>
      ) : (
        <>
          <button onClick={() => enter('')}>← All teams</button>
          <div className="demo-bar">
            <div>
              <h2>{selected.name}</h2>
              <p>{selected.description}</p>
            </div>
            {admin && (
              <button onClick={() => open('Invite member')}>
                Invite member
              </button>
            )}
            <button onClick={() => open('Leave team')}>Leave team</button>
          </div>
          <div className="demo-switch">
            {['Actions', 'Members'].map((s) => (
              <button
                aria-pressed={tab === s}
                key={s}
                onClick={() => setTab(s)}
              >
                {s}
              </button>
            ))}
          </div>
          {tab === 'Actions' ? (
            actions
          ) : (
            <section className="demo-card">
              {selected.members.map((m) => (
                <article key={m.email}>
                  <div>
                    <h3>{m.name}</h3>
                    <small>{m.email}</small>
                  </div>
                  {admin ? (
                    <>
                      <select
                        aria-label={'Role for ' + m.name}
                        value={m.role}
                        disabled={onlyAdmin(m.email)}
                        onChange={(e) =>
                          demo.updateTeam({
                            ...selected,
                            members: selected.members.map((item) =>
                              item.email === m.email
                                ? { ...item, role: e.target.value as Role }
                                : item
                            )
                          })
                        }
                      >
                        <option>Admin</option>
                        <option>Member</option>
                      </select>
                      {m.email !== me && (
                        <button
                          disabled={onlyAdmin(m.email)}
                          onClick={() => {
                            setTarget(m.email)
                            open('Remove member')
                          }}
                        >
                          Remove
                        </button>
                      )}
                    </>
                  ) : (
                    <span>{m.role}</span>
                  )}
                </article>
              ))}
              {admin &&
                selected.invites.map((m) => (
                  <article key={m.email}>
                    <div>
                      {m.email}
                      <small>Pending invitation · {m.role}</small>
                    </div>
                    <button
                      onClick={() =>
                        demo.updateTeam({
                          ...selected,
                          invites: selected.invites.filter(
                            (i) => i.email !== m.email
                          )
                        })
                      }
                    >
                      Cancel invitation
                    </button>
                  </article>
                ))}
            </section>
          )}
        </>
      )}
      {modal && (
        <Modal title={modal} close={() => setModal('')}>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              submit()
            }}
          >
            {modal === 'Create team' && (
              <>
                <label>
                  Team name
                  <input
                    required
                    maxLength={80}
                    value={value}
                    onChange={(e) => setValue(e.target.value)}
                  />
                </label>
                <label>
                  Description
                  <textarea
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                  />
                </label>
              </>
            )}
            {modal === 'Join a team' && (
              <label>
                Team code
                <input
                  required
                  value={value}
                  placeholder="FINANCE-DEMO"
                  onChange={(e) => setValue(e.target.value)}
                />
              </label>
            )}
            {modal === 'Invite member' && (
              <>
                <label>
                  Email address
                  <input
                    type="email"
                    required
                    value={value}
                    onChange={(e) => setValue(e.target.value)}
                  />
                </label>
                <label>
                  Role
                  <select
                    value={role}
                    onChange={(e) => setRole(e.target.value as Role)}
                  >
                    <option>Member</option>
                    <option>Admin</option>
                  </select>
                </label>
                <p>This invitation is a local preview.</p>
              </>
            )}
            {modal === 'Leave team' && (
              <p>
                Leave {selected?.name}? You will lose access to its actions.
              </p>
            )}
            {modal === 'Remove member' && (
              <p>
                Remove {target} from {selected?.name}? Their team actions will
                become unassigned.
              </p>
            )}
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <footer>
              <button type="button" onClick={() => setModal('')}>
                Cancel
              </button>
              <button className="primary">{modal}</button>
            </footer>
          </form>
        </Modal>
      )}
    </>
  )
}
