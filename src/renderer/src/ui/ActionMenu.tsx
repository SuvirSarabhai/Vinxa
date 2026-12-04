import { useEffect, useRef, type ReactNode } from 'react'

/** Native disclosure with normal tab navigation, outside-click and Escape dismissal. */
export function ActionMenu({ label, children }: { label: string; children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) ref.current.open = false
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [])
  return <details ref={ref} className="action-menu" onKeyDown={event => {
    if (event.key === 'Escape' && ref.current?.open) {
      event.stopPropagation(); ref.current.open = false; ref.current.querySelector('summary')?.focus()
    }
  }}>
    <summary>{label}<span aria-hidden="true">⌄</span></summary>
    <div className="action-menu-popover" onClick={event => {
      if ((event.target as HTMLElement).closest('button:not(:disabled)') && ref.current) {
        ref.current.open = false
        ref.current.querySelector('summary')?.focus()
      }
    }}>{children}</div>
  </details>
}
