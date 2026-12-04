import type { SearchResult } from '../../../shared/phase4'
import type { SettingsTab } from './settings-navigation'

export type WorkspaceView = 'dashboard' | 'library' | 'tools' | 'settings' | 'help' | 'ask' | 'actions' | 'teams'
export interface WorkspaceLocation {
  subpage?: string
  view: WorkspaceView
  settingsTab: SettingsTab
  passage: SearchResult | null
}
export interface WorkspaceNavigation {
  current: WorkspaceLocation
  previous: WorkspaceLocation[]
}
export const initialNavigation: WorkspaceNavigation = {
  current: { view: 'dashboard', settingsTab: 'general', passage: null }, previous: []
}
type NavigationAction = { type: 'go'; location: Partial<WorkspaceLocation> } | { type: 'back' } | { type: 'suggest-help' }

export function workspaceNavigation(state: WorkspaceNavigation, action: NavigationAction): WorkspaceNavigation {
  if (action.type === 'suggest-help') {
    return state.current.view === 'dashboard' ? workspaceNavigation(state, {type:'go',location:{view:'help'}}) : state
  }
  if (action.type === 'back') {
    const current = state.previous.at(-1)
    return current ? { current, previous: state.previous.slice(0, -1) } : state
  }
  const current = { ...state.current, ...(action.location.view ? {subpage:undefined} : {}), ...action.location }
  if (current.subpage === state.current.subpage && current.view === state.current.view && current.settingsTab === state.current.settingsTab && current.passage === state.current.passage) return state
  return { current, previous: [...state.previous.slice(-49), state.current] }
}
