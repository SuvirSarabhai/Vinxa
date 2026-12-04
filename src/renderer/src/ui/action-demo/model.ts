import { useState } from 'react'

export const me = 'demo@vinxa.example'
export type Role = 'Admin' | 'Member'
export type Member = { email: string; name: string; role: Role }
export type Team = {
  id: string
  name: string
  description: string
  members: Member[]
  invites: Member[]
}
export type Source = { meeting: string; quote: string; time: string }
export type Task = {
  id: string
  title: string
  team: string
  owner: string
  due: string
  status: string
  priority: string
  description: string
  reminder: string
  source?: Source
}
export const self: Member = { email: me, name: 'Me', role: 'Member' }
const navya: Member = {
  email: 'navya@vinxa.example',
  name: 'Navya',
  role: 'Admin'
}
export const statuses = ['To do', 'In progress', 'Completed']
export const timings = ['At due time', '1 hour before', '1 day before']
export function blankTask(team = '', reminder = 'At due time'): Task {
  return {
    id: crypto.randomUUID(),
    title: '',
    team,
    owner: me,
    due: '',
    status: 'To do',
    priority: '',
    description: '',
    reminder
  }
}
const teams: Team[] = [
  {
    id: 'product',
    name: 'Product Ops',
    description: 'Product operations and release planning.',
    members: [{ ...self, role: 'Admin' }, navya],
    invites: []
  },
  {
    id: 'design',
    name: 'Design team',
    description: 'Design reviews and customer feedback.',
    members: [self, navya],
    invites: []
  },
  {
    id: 'finance',
    name: 'Finance team',
    description: 'Financial planning and revenue forecasts.',
    members: [navya],
    invites: []
  },
  {
    id: 'success',
    name: 'Customer Success',
    description: 'Customer onboarding and follow-through.',
    members: [navya],
    invites: []
  }
]
function seed(
  id: string,
  title: string,
  team: string,
  owner: string,
  days: number
): Task {
  const date = new Date()
  date.setDate(date.getDate() + days)
  return {
    ...blankTask(team),
    id,
    title,
    owner,
    due: date.toISOString().slice(0, 10)
  }
}
const tasks = [
  seed('checklist', 'Prepare personal demo checklist', '', me, 0),
  {
    ...seed('launch', 'Review launch readiness', 'product', me, 2),
    status: 'In progress'
  },
  seed('release', 'Verify release milestones', 'product', navya.email, 4)
]
export const suggestions: Task[] = [
  {
    ...seed(
      'suggest-product',
      'Review customer acquisition costs',
      'product',
      '',
      1
    ),
    due: '',
    source: {
      meeting: 'Product planning',
      time: '20:14',
      quote:
        'Can someone review the customer acquisition costs before the next planning meeting?'
    }
  },
  {
    ...seed(
      'suggest-personal',
      'Prepare talking points for the demo',
      '',
      me,
      2
    ),
    due: '',
    source: {
      meeting: 'Personal planning',
      time: '03:08',
      quote: 'I’ll prepare talking points for the demo.'
    }
  }
]
type Notice = {
  id: string
  kind: 'assignment' | 'reminder' | 'invitation'
  target: string
  read: boolean
}
export function useActionDemo() {
  const [tasksById, setTasks] = useState<Record<string, Task>>(() =>
    Object.fromEntries(tasks.map((t) => [t.id, t]))
  )
  const [groups, setGroups] = useState(teams)
  const [pending, setPending] = useState(['success'])
  const [review, setReview] = useState(suggestions)
  const [resolvedSuggestions, setResolvedSuggestions] = useState<string[]>([])
  const [feedback, setFeedback] = useState('')
  const [notices, setNotices] = useState<Notice[]>([
    { id: 'n1', kind: 'invitation', target: 'success', read: false },
    { id: 'n2', kind: 'assignment', target: 'launch', read: false },
    { id: 'n3', kind: 'reminder', target: 'checklist', read: false }
  ])
  const [prefs, setPrefs] = useState({
    assignment: true,
    reminder: true,
    invitation: true,
    timing: timings[0],
    snooze: '10 minutes'
  })
  const [requested, setRequested] = useState('')
  const joined = groups.filter((team) =>
    team.members.some((member) => member.email === me)
  )
  function save(task: Task) {
    if (!task.title.trim()) return 'Enter an action title.'
    const team = joined.find((item) => item.id === task.team)
    if (task.team && !team) return 'Choose a team you belong to.'
    if (
      task.owner &&
      !(team?.members ?? [self]).some((member) => member.email === task.owner)
    )
      return 'Choose a current team member or Unassigned.'
    setTasks((old) => ({ ...old, [task.id]: task }))
    setFeedback(tasksById[task.id] ? 'Action updated.' : 'Action created.')
    if (
      task.team &&
      task.owner === me &&
      tasksById[task.id]?.owner !== me &&
      prefs.assignment
    )
      setNotices((old) => [
        {
          id: crypto.randomUUID(),
          kind: 'assignment',
          target: task.id,
          read: false
        },
        ...old
      ])
    return ''
  }
  function acceptSuggestion(task: Task) {
    if (resolvedSuggestions.includes(task.id))
      return 'This suggestion has already been reviewed.'
    const error = save(task)
    if (error) return error
    setResolvedSuggestions((old) => [...old, task.id])
    setReview((old) => old.filter((item) => item.id !== task.id))
    setFeedback('Suggestion accepted.')
    return ''
  }
  function saveSuggestion(task: Task) {
    setReview((old) => old.map((item) => (item.id === task.id ? task : item)))
    setFeedback('Suggestion edits saved for review.')
  }
  function dismissSuggestion(id: string) {
    setResolvedSuggestions((old) => [...old, id])
    setReview((old) => old.filter((item) => item.id !== id))
    setFeedback('Suggestion dismissed.')
  }
  function regenerateSuggestions() {
    setReview((old) =>
      suggestions
        .filter((item) => !resolvedSuggestions.includes(item.id))
        .map((item) => old.find((edited) => edited.id === item.id) ?? item)
    )
    setFeedback(
      'Demo notes regenerated. Your edits and review decisions are saved.'
    )
  }
  function remove(id: string) {
    setTasks((old) => {
      const copy = { ...old }
      delete copy[id]
      return copy
    })
    setFeedback('Action deleted.')
  }
  function updateTeam(team: Team) {
    setGroups((old) => old.map((item) => (item.id === team.id ? team : item)))
    const clearRemovedAssignee = (task: Task): Task =>
      task.team === team.id &&
      task.owner &&
      !team.members.some((member) => member.email === task.owner)
        ? { ...task, owner: '' }
        : task
    setTasks((old) =>
      Object.fromEntries(
        Object.entries(old).map(([id, task]) => [
          id,
          clearRemovedAssignee(task)
        ])
      )
    )
    setReview((old) => old.map(clearRemovedAssignee))
  }
  function join(team: Team) {
    if (!team.members.some((member) => member.email === me))
      updateTeam({ ...team, members: [...team.members, self] })
    setPending((old) => old.filter((id) => id !== team.id))
  }
  return {
    tasksById,
    save,
    acceptSuggestion,
    saveSuggestion,
    dismissSuggestion,
    regenerateSuggestions,
    feedback,
    setFeedback,
    remove,
    groups,
    joined,
    updateTeam,
    setGroups,
    setTasks,
    pending,
    setPending,
    join,
    review,
    setReview,
    notices,
    setNotices,
    prefs,
    setPrefs,
    requested,
    setRequested
  }
}
export type Demo = ReturnType<typeof useActionDemo>
