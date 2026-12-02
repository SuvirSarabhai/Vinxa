import type { MicrophoneState } from '../../shared/microphone'

/** App-level authority. Capture/transport are replicas of this policy, never independent toggles. */
export class VinxaMicrophone {
  private value: MicrophoneState = { micMuted: false, micCaptureAvailable: false, recordingActive: false, epoch: 0, blocked: false }
  private tail: Promise<void> = Promise.resolve()
  private changes = new Set<() => void>()
  private gates = new Set<(state: MicrophoneState) => void | Promise<void>>()
  private check?: () => Promise<boolean>
  snapshot(): MicrophoneState { return { ...this.value } }
  permitsEpoch(epoch: number): boolean { return epoch === this.value.epoch && !this.value.micMuted && !this.value.blocked }
  accepts(epoch: number): boolean { return this.permitsEpoch(epoch) && this.value.recordingActive && this.value.micCaptureAvailable }
  subscribe(listener: () => void): () => void { this.changes.add(listener); return () => this.changes.delete(listener) }
  bind(gate: (state: MicrophoneState) => void | Promise<void>): () => void {
    this.gates.add(gate)
    return () => this.gates.delete(gate)
  }
  availabilityCheck(check: () => Promise<boolean>): () => void { this.check = check; return () => { if (this.check === check) this.check = undefined } }
  recording(active: boolean): void { this.value.recordingActive = active; this.publish() }
  available(available: boolean, invalidate = true): void {
    if (this.value.micCaptureAvailable === available) return
    this.value.micCaptureAvailable = available
    // Losing a device invalidates pending Local data without changing the mute choice.
    if (!available && invalidate) this.value.epoch++
    if (available || invalidate) void this.apply().catch(() => {})
    this.publish()
  }
  synchronize(): Promise<void> { return this.apply() }
  toggleMicMuted(): Promise<void> { return this.enqueue(() => this.transition(!(this.value.micMuted || this.value.blocked))) }
  setMicMuted(muted: boolean): Promise<void> { return this.enqueue(() => this.transition(muted)) }
  private enqueue(operation: () => Promise<void>): Promise<void> {
    const next = this.tail.then(operation); this.tail = next.catch(() => {}); return next
  }
  private async transition(muted: boolean): Promise<void> {
    if (muted === this.value.micMuted && !this.value.blocked) return
    if (!muted && this.value.recordingActive) {
      const epoch = this.value.epoch
      const available = this.value.micCaptureAvailable && (!this.check || await this.check())
      if (!available || !this.value.micCaptureAvailable || epoch !== this.value.epoch) {
        this.available(false); throw new Error('Vinxa Microphone is unavailable. Reconnect it, then Pause and Resume before unmuting.')
      }
    }
    this.value = { ...this.value, micMuted: muted, epoch: this.value.epoch + 1, blocked: true }
    this.publish()
    try {
      await this.apply() // All replicas discard their old epoch before the gate can reopen.
      this.value.blocked = false
      this.publish()
      await this.apply()
    } catch (error) {
      // Fail closed for Local only. Remote and session ownership are never changed here.
      this.value.blocked = true; this.publish()
      void this.apply().catch(() => {})
      throw error
    }
  }
  private async apply(): Promise<void> { await Promise.all([...this.gates].map(gate => gate(this.snapshot()))) }
  private publish(): void { this.changes.forEach(listener => listener()) }
}
export const vinxaMicrophone = new VinxaMicrophone()
