import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Phase2App } from './Phase2'
import { CaptureDiagnostic } from './CaptureDiagnostic'
import { ModuleLoadingBoundary } from './ui/Loading'
import './styles.css'
import './workspace.css'
import './tools.css'
import './home.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {window.location.hash === '#capture-test' ? <CaptureDiagnostic /> : <ModuleLoadingBoundary><Phase2App /></ModuleLoadingBoundary>}
  </StrictMode>
)

