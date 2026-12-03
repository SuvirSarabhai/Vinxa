import { mkdir, open, link, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { AudioSourceName } from '../shared/contracts'

/** Numeric observations only. Collection is opt-in and has a fixed memory bound. */
export class SpeechDiagnostics {
  private rows: Record<string, unknown>[] = []
  private counts: Record<string, number> = {}
  private omitted = 0
  constructor(private readonly directory = process.env.VINXA_DIAGNOSTICS_DIR, private readonly limit = 50000) {}

  record(stage: string, source: AudioSourceName, samples = 0, values: Record<string, number> = {}): void {
    if (!this.directory && !process.env.VINXA_SOAK_MINUTES) return
    if (!Object.values(values).every(Number.isFinite)) throw new Error('Invalid numeric diagnostics')
    const prefix = `${source}.${stage}`
    this.counts[`${prefix}.frames`] = (this.counts[`${prefix}.frames`] ?? 0) + 1
    this.counts[`${prefix}.samples`] = (this.counts[`${prefix}.samples`] ?? 0) + samples
    if(!this.directory)return
    if (this.rows.length < this.limit) this.rows.push({ stage, source, samples, ...values, mainMonotonicMs: performance.now() })
    else this.omitted++
  }
  counters():Record<string,number>{return {...this.counts}}

  async save(): Promise<void> {
    if (!this.directory) return
    await mkdir(this.directory, { recursive: true })
    const data = JSON.stringify({ clock: 'Electron main monotonic milliseconds', counters: this.counts,
      events: this.rows, omittedDiagnosticRows: this.omitted })
    const destination = join(this.directory, `electron-${randomUUID()}.json`)
    const temporary = destination + '.tmp'
    const output = await open(temporary, 'wx')
    try {
      try { await output.writeFile(data); await output.sync() }
      finally { await output.close() }
      // Publish only complete files, without overwriting another report.
      await link(temporary, destination)
    } finally {
      await unlink(temporary).catch(() => undefined)
    }
  }
}

export const speechDiagnostics = new SpeechDiagnostics()
