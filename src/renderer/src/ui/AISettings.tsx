import { AIProviderSettings } from './AIProviderSettings'
import { NotesSettings } from './NotesSettings'

export function AISettings({ demo = false }: { demo?: boolean }) {
  if (demo) return <section className="panel"><h2>AI Provider</h2><p>Provider configuration is available in a real recording profile.</p></section>
  return <div className="speech-settings"><AIProviderSettings /><NotesSettings /></div>
}
