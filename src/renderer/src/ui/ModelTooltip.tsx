import { useId, useState } from 'react'

export function ModelTooltip({ name, guidance }: { name: string; guidance: string }) {
  const id = useId(), [open, setOpen] = useState(false)
  return <span className="model-tooltip" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
    <button type="button" className="model-tooltip-trigger" aria-label={'About '+name} aria-describedby={open ? id : undefined}
      onFocus={() => setOpen(true)} onBlur={() => setOpen(false)} onClick={event => { event.preventDefault(); event.stopPropagation(); setOpen(true) }}
      onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); setOpen(false) } }}>i</button>
    {open && <span id={id} role="tooltip" className="model-tooltip-content"><strong>{name}</strong>{guidance}</span>}
  </span>
}
