import { createContext, useCallback, useContext, useEffect, useId, useState } from 'react'
import type { ReactNode } from 'react'

export function LoadingSpinner() {
  return <span className="loading-spinner" aria-hidden="true"><svg viewBox="0 0 24 24" focusable="false">
    <circle className="spinner-track" cx="12" cy="12" r="9" />
    <circle className="spinner-arc" cx="12" cy="12" r="9" strokeDasharray="14.14 42.41" />
  </svg></span>
}

type RegisterLoading = (id: string, label: string) => () => void
const ModuleLoadingContext = createContext<RegisterLoading | null>(null)
const LoadingScopeContext = createContext(true)

export function ModuleLoadingScope({enabled,children}:{enabled:boolean;children:ReactNode}) {
  return <LoadingScopeContext.Provider value={enabled}>{children}</LoadingScopeContext.Provider>
}

/** One overlay even when several sections of a module fetch their initial data. */
export function ModuleLoadingBoundary({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<Map<string, string>>(() => new Map())
  const register = useCallback<RegisterLoading>((id, label) => {
    setPending(previous => new Map(previous).set(id, label))
    return () => setPending(previous => {
      if (!previous.has(id)) return previous
      const next = new Map(previous); next.delete(id); return next
    })
  }, [])
  const label = pending.values().next().value
  return <ModuleLoadingContext.Provider value={register}>
    <div className="module-loading-surface" inert={pending.size > 0 ? true : undefined}>{children}</div>
    {label && <div className="module-loading-overlay" role="status" aria-live="polite" aria-label={label}>
      <LoadingSpinner /><p>{label}</p>
    </div>}
  </ModuleLoadingContext.Provider>
}

/** Register initial module loads only; background work belongs beside its progress. */
export function useModuleLoading(active: boolean, label: string): void {
  const register = useContext(ModuleLoadingContext)
  const enabled = useContext(LoadingScopeContext)
  const id = useId()
  useEffect(() => {
    if (active && enabled && register) return register(id, label)
    return undefined
  }, [active, enabled, id, label, register])
}

export function LoadingIndicator({ label = 'Loading…' }: { label?: string }) {
  return <p className="loading-indicator" role="status"><LoadingSpinner />{label}</p>
}
