import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { powerMonitor } from 'electron'
import type { AudioFrameMetadata } from '../../shared/contracts'
import type { MeetingAudioStatus, MeetingTarget } from '../../shared/meeting-audio'
import { discoverMeetingAudio, meetingHelperPath, reconnectMeetingTarget } from './meeting-targets'
import { MeetingPcmBridge, NativePacketDecoder } from './meeting-pcm'

interface Callbacks {
  frame(pcm: Uint8Array, metadata: AudioFrameMetadata): void | Promise<void>
  status(value: MeetingAudioStatus): void
  fallback(message: string): Promise<void>
  failure(message: string): void
  level(value: number): void
  selected?(target: MeetingTarget): void
}
/** One recording-owned helper. Never started by discovery, reloads, or status subscriptions. */
export class MeetingProcessCapture {
  private child?: ChildProcessWithoutNullStreams
  private closed?: Promise<void>
  private stopped = false
  private retries = 0
  private healthySince = performance.now()
  private pending = 0
  private writes = Promise.resolve()
  private timer?: ReturnType<typeof setInterval>
  private reconnecting = false
  private lastAudio = performance.now()
  private hasAudio = false
  private lastPacket = performance.now()
  private captureStarted = performance.now()
  private statusKey = ''
  private padding = 0
  private pcm: MeetingPcmBridge
  private stopPromise?: Promise<number>
  private fallbackActive = false
  private draining = new Set<ChildProcessWithoutNullStreams>()
  private suspended = false
  private suspendPending?: Promise<void>
  private readonly onSuspend = (): void => {
    this.suspendPending = this.suspend().catch(() => this.callbacks.failure('Meeting capture could not suspend cleanly.'))
  }
  private readonly onResume = (): void => {
    this.suspended = false
    void this.resumeAfterSleep()
  }
  private async resumeAfterSleep(): Promise<void> {
    await this.suspendPending
    if (!this.stopped && !this.fallbackActive) await this.reconnect('Laptop resumed. Reconnecting meeting audio.')
  }
  constructor(private target: MeetingTarget, epoch: number, private readonly callbacks: Callbacks) {
    this.pcm = new MeetingPcmBridge(epoch, (pcm, metadata) => this.deliver(pcm, metadata),
      () => this.report('waiting', 'Meeting audio was interrupted; the missing interval is preserved.'))
  }
  private report(state: MeetingAudioStatus['state'], message: string): void {
    const key = `${state}:${message}`
    if (this.statusKey === key || this.stopped) return
    this.statusKey = key; this.callbacks.status({ state, label: this.target.label, message })
  }
  private deliver(pcm: Uint8Array, metadata: AudioFrameMetadata): void {
    if (this.pending >= 12) {
      this.report('silent', 'Meeting audio delivery is overloaded. Some audio is missing; close heavy applications.')
      return // Never block capture; timestamps expose loss to the existing bounded queues.
    }
    let energy = 0
    const view = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength)
    for (let index = 0; index < 1600; index++) energy += (view.readInt16LE(index * 2) / 32768) ** 2
    const rms = Math.sqrt(energy / 1600)
    if (rms > 0.0002) { this.lastAudio = performance.now(); this.hasAudio = true; this.report('capturing', `Capturing: ${this.target.label}`) }
    this.callbacks.level(Math.min(1, rms * 4))
    this.pending++
    this.writes = this.writes.then(() => this.callbacks.frame(pcm, metadata)).catch(() => {
      this.callbacks.failure('Meeting audio could not be delivered to the recording service.')
    }).finally(() => { this.pending-- })
  }
  async start(): Promise<void> {
    this.report('waiting', 'Waiting for meeting audio')
    powerMonitor.on('suspend', this.onSuspend); powerMonitor.on('resume', this.onResume)
    try { await this.open() }
    catch { await this.reconnect('Meeting capture could not start. Retrying.') }
    if (this.stopped || this.fallbackActive) return
    this.timer = setInterval(() => {
      if (this.stopped || this.reconnecting || this.fallbackActive || this.suspended) return
      const now = performance.now()
      if (now - this.healthySince > 30000) this.retries = 0
      if (now - this.lastAudio > 30000 && now - this.captureStarted > 30000) this.report('silent', 'No meeting audio detected. Check the call and selected app.')
      else if (this.hasAudio && now - this.lastAudio > 3000) this.report('waiting', 'Waiting for meeting audio')
      // A missing packet stream can be normal silence. Process liveness is checked by the helper.
      // An independent clock response verifies helper health without treating silence as a crash.
      if (now - this.lastPacket > 10000) void this.reconnect('Meeting audio helper stopped responding. Reconnecting.')
    }, 1000)
  }
  private async open(): Promise<void> {
    if (this.stopped || this.suspended) return
    const created = this.target.id.split(':')[2]
    const child = spawn(meetingHelperPath(), ['--pid', String(this.target.pid), '--created', created], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    this.child = child
    this.closed = new Promise(resolve => child.once('close', () => resolve()))
    child.stdin.on('error', () => {})
    let clockOffset: number | undefined, uncertainty = 0, clockSent = 0
    let diagnostics = '', ready = false, settled = false
    const decoder = new NativePacketDecoder(packet => {
      this.lastPacket = performance.now()
      if (clockOffset !== undefined && ((!this.stopped && child === this.child) || this.draining.has(child))) this.pcm.packet(packet, clockOffset, uncertainty)
    })
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => failed(), 8000)
      const complete = (error?: Error): void => {
        if (settled) return
        settled = true; clearTimeout(timeout)
        error ? reject(error) : resolve()
      }
      const failed = (): void => {
        if (child !== this.child || this.stopped) { complete(new Error('Meeting capture cancelled.')); return }
        child.kill()
        if (!settled) complete(new Error('Meeting audio helper failed.'))
        else void this.reconnect('Meeting audio helper failed. Reconnecting.')
      }
      child.once('error', failed)
      child.once('close', () => {
        if (this.child !== child || this.stopped) { complete(new Error('Meeting capture stopped.')); return }
        failed()
      })
      child.stdout.on('data', (chunk: Buffer) => { try { decoder.push(chunk) } catch { failed() } })
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk: string) => {
        if (child !== this.child || this.stopped) return
        diagnostics += chunk
        if (diagnostics.length > 8192) { failed(); return }
        let end: number
        while ((end = diagnostics.indexOf('\n')) !== -1) {
          const line = diagnostics.slice(0, end); diagnostics = diagnostics.slice(end + 1)
          try {
            const message = JSON.parse(line)
            if (message.type === 'ready' && message.protocol === 1 && message.rate === 48000 && message.channels === 2 && message.bits === 16 && !ready) {
              ready = true; clockSent = performance.now(); child.stdin.write('clock\n')
            } else if (message.type === 'clock' && ready && Number.isSafeInteger(message.qpc)) {
              const now = performance.now()
              this.lastPacket = now
              // Map WASAPI's QPC (100 ns) onto the exact same main performance.now epoch as the mic.
              if (clockOffset === undefined) {
                clockOffset = (clockSent + now) / 2 - message.qpc / 10000
                uncertainty = (now - clockSent) / 2
                this.healthySince = now
                complete()
              }
            } else if (message.type === 'heartbeat') { this.lastPacket = performance.now() }
            else { failed(); return }
          } catch { failed(); return }
        }
      })
    })
  }
  private async closeHelper(): Promise<void> {
    const child = this.child, closed = this.closed
    this.child = undefined; this.closed = undefined
    if (!child) return
    this.draining.add(child)
    child.stdin.end('stop\n')
    const kill = setTimeout(() => child.kill(), 1000)
    try { await closed } finally { clearTimeout(kill); this.draining.delete(child) }
    this.padding = this.pcm.finish()
  }
  private async suspend(): Promise<void> {
    if (this.stopped || this.fallbackActive) return
    this.suspended = true
    this.reconnecting = true
    await this.closeHelper()
    this.report('waiting', 'Laptop sleeping. Meeting audio will reconnect on resume.')
    this.reconnecting = false
  }
  private async reconnect(message: string): Promise<void> {
    if (this.stopped || this.reconnecting || this.fallbackActive) return
    this.reconnecting = true
    try {
      this.report('waiting', message)
      await this.closeHelper()
      while (!this.stopped && !this.suspended && this.retries++ < 3) {
        await new Promise(resolve => setTimeout(resolve, 1000))
        if (this.stopped || this.suspended) return
        try {
          const candidates = (await discoverMeetingAudio()).candidates
          // Dedicated profiles must be relaunched explicitly. Never redirect to the user's normal tree.
          const target = reconnectMeetingTarget(this.target, candidates)
          if (!target) continue
          this.target = target
          this.callbacks.selected?.(target)
          await this.open()
          this.lastPacket = performance.now()
          this.report('waiting', 'Waiting for meeting audio')
          return
        } catch { await this.closeHelper() }
      }
      if (!this.stopped && !this.suspended) {
        this.report('failed', 'Meeting app capture failed after three retries.')
        this.fallbackActive = true; clearInterval(this.timer)
        await this.writes
        await this.callbacks.fallback('Meeting capture is unavailable after three retries. Capturing ALL system audio, including other apps.')
      }
    } catch { if (!this.stopped) this.callbacks.failure('Meeting capture and all-system fallback could not start.') }
    finally { this.reconnecting = false }
  }
  stop(): Promise<number> {
    this.stopPromise ??= (async () => {
      this.stopped = true; clearInterval(this.timer)
      powerMonitor.removeListener('suspend', this.onSuspend); powerMonitor.removeListener('resume', this.onResume)
      await this.suspendPending; await this.closeHelper(); await this.writes
      return this.padding
    })()
    return this.stopPromise
  }
}
