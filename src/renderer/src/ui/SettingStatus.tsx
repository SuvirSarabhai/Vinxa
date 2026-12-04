import { useEffect, useRef, useState } from 'react'
import type { RuntimeSettings } from '../../../shared/runtime-settings'

export function useAppliedSetting(name: string, applied: () => void | Promise<void>): void {
  const callback = useRef(applied); callback.current = applied
  useEffect(() => {
    let revision = 0
    return window.vinxaPhase2.onChange(value => {
      const state = value.runtimeSettings?.states[name]
      if (state?.status === 'Applied' && state.revision > revision) {
        revision = state.revision
        void Promise.resolve(callback.current()).catch(() => {})
      }
    })
  }, [name])
}

/** Read-only projection of the main coordinator; values remain behind existing IPC. */
export function SettingStatus({ name, quiet = false }: { name: string; quiet?: boolean }) {
  const [state, setState] = useState<RuntimeSettings['states'][string]>()
  useEffect(() => {
    let active = true
    const accept = (value: { runtimeSettings?: RuntimeSettings }) => { if (active) setState(value.runtimeSettings?.states[name]) }
    const off = window.vinxaPhase2.onChange(accept)
    void window.vinxaPhase2.snapshot().then(accept).catch(() => {})
    return () => { active = false; off() }
  }, [name])
  if (!state) return null
  if (quiet && state.status === 'Applied' && state.message === 'Applied') return null
  return <p className={`setting-status ${state.status === 'Failed' ? 'error' : 'muted'}`} role="status">
    <strong>{state.status}</strong> · {state.message}
    {state.status === 'Failed' && <button type="button" onClick={() => void window.vinxaPhase2.command({ type: 'retry-setting', key: name }).catch(() => {})}>Retry</button>}
  </p>
}
