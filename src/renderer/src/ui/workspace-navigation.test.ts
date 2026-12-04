import { describe, expect, it } from 'vitest'
import { initialNavigation, workspaceNavigation } from './workspace-navigation'

describe('workspace back navigation', () => {
  it('retraces screens and settings tabs without creating duplicate visits', () => {
    let state = workspaceNavigation(initialNavigation, {type:'go',location:{view:'library'}})
    state = workspaceNavigation(state, {type:'go',location:{view:'settings',settingsTab:'transcription'}})
    state = workspaceNavigation(state, {type:'go',location:{settingsTab:'ai'}})
    expect(workspaceNavigation(state, {type:'go',location:{settingsTab:'ai'}})).toBe(state)
    state = workspaceNavigation(state, {type:'back'})
    expect(state.current).toMatchObject({view:'settings',settingsTab:'transcription'})
    state = workspaceNavigation(state, {type:'back'})
    expect(state.current.view).toBe('library')
    state = workspaceNavigation(state, {type:'back'})
    expect(state).toEqual(initialNavigation)
    expect(workspaceNavigation(state, {type:'back'})).toBe(state)
  })

  it('keeps a delayed onboarding suggestion from replacing the current screen', () => {
    const state = workspaceNavigation(initialNavigation, {type:'go',location:{view:'ask'}})
    expect(workspaceNavigation(state, {type:'suggest-help'})).toBe(state)
    const onboarding = workspaceNavigation(initialNavigation, {type:'suggest-help'})
    expect(onboarding.current.view).toBe('help')
    expect(workspaceNavigation(onboarding, {type:'back'})).toEqual(initialNavigation)
  })
})
