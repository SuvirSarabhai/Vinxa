import type { RecordingBackend, RecordingEngine } from '../shared/phase2'

/** Routes only between sessions; capture and transcription implementations are unchanged. */
export class SwitchableBackend implements RecordingBackend {
  private owner?: Parameters<NonNullable<RecordingBackend['bindOwner']>>[0]
  private listeners = new Set<(value: RecordingEngine) => void>()
  private unlisten?: () => void
  private engine?: RecordingEngine
  constructor(private current: RecordingBackend) { this.listen() }
  get mode() { return this.current.mode }
  get delegate() { return this.current }
  private listen(): void {
    this.engine = undefined
    this.unlisten = this.current.onEngine?.(value => { this.engine = value; this.listeners.forEach(listener => listener(value)) })
  }
  swap(value: RecordingBackend): void {
    if (this.owner && ['recording', 'paused', 'stopping', 'processing'].includes(this.owner.getState())) throw new Error('Finish recording before changing speech.')
    this.unlisten?.(); this.current = value; if (this.owner) value.bindOwner?.(this.owner); this.listen()
  }
  bindOwner(owner: NonNullable<typeof this.owner>): void { this.owner = owner; this.current.bindOwner?.(owner) }
  onEngine(listener: (value: RecordingEngine) => void): () => void { this.listeners.add(listener); if (this.engine) listener(this.engine); return () => this.listeners.delete(listener) }
  start(...args: Parameters<RecordingBackend['start']>) { return this.current.start(...args) }
  pause() { return this.current.pause() }
  resume() { return this.current.resume() }
  stop() { return this.current.stop() }
  selectMicrophone(deviceId: string) { return this.current.selectMicrophone?.(deviceId) ?? Promise.resolve() }
  dispose(): void { this.unlisten?.(); this.current.dispose?.(); this.listeners.clear() }
}
