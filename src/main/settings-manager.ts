import { z } from 'zod'
import type { RuntimeSettings } from '../shared/runtime-settings'
export interface PreparedSetting {
  commit(): void | Promise<void>
  rollback(): void | Promise<void>
  release(): void | Promise<void>
  discard(): void | Promise<void>
}
export interface SettingDefinition<T> {
  schema: z.ZodType<T>; mode?: 'immediate' | 'next-boundary' | 'restart'; owners: string[]
  boundary?: 'session' | 'request'
  read(): T
  prepare(value: T, previous: T, revision: number): Promise<PreparedSetting> | PreparedSetting
  persist(value: T): void | Promise<void>
}
export const preparedSetting = (commit: PreparedSetting['commit'], rollback: PreparedSetting['rollback'] = () => {},
  release: PreparedSetting['release'] = () => {}, discard: PreparedSetting['discard'] = () => {}): PreparedSetting => ({ commit, rollback, release, discard })

/** Main-only transaction coordinator. Existing stores remain the persistence adapters. */
export class SettingsManager {
  private definitions = new Map<string, SettingDefinition<any> & { mode: 'immediate' | 'next-boundary' | 'restart' }>()
  private states: RuntimeSettings['states'] = {}
  private pending = new Map<string, { value: unknown; revision: number; persist?: (value: any) => void | Promise<void> }>()
  private failed = new Map<string, { value: unknown; persist?: (value: any) => void | Promise<void> }>()
  private serial: Promise<unknown> = Promise.resolve()
  private revision = 0
  private locked = false
  constructor(private readonly activeSession: () => boolean, private readonly changed: () => void) {}
  register<T>(key: string, definition: SettingDefinition<T>): void {
    if (this.definitions.has(key)) throw new Error('Setting is already registered: ' + key)
    const normalized = { ...definition, mode: definition.mode ?? 'immediate' as const }
    this.definitions.set(key, normalized)
    this.states[key] = { mode: normalized.mode, owners: definition.owners, status: 'Applied', message: 'Applied', revision: this.revision }
  }
  has(key: string): boolean { return this.definitions.has(key) }
  get busy(): boolean { return this.locked }
  snapshot(theme: RuntimeSettings['theme'] = 'light'): RuntimeSettings { return structuredClone({ revision: this.revision, theme, states: this.states }) }
  read<T>(key: string): T { const definition = this.definitions.get(key); if (!definition) throw new Error('Unknown setting.'); return definition.read() }
  change<T>(key: string, input: unknown, options: { expectedRevision?: number; force?: boolean; persist?: (value: T) => void | Promise<void> } = {}): Promise<void> {
    const work = this.serial.catch(() => {}).then(async () => {
      const definition = this.definitions.get(key)
      if (!definition) throw new Error('Unknown setting.')
      if (options.expectedRevision !== undefined && options.expectedRevision !== this.revision) throw new Error('Settings changed in another window. Refresh and retry.')
      let value: T
      try { value = definition.schema.parse(input) }
      catch { this.failed.set(key, { value: input, persist: options.persist }); this.update(key, 'Failed', 'The setting is invalid. Check its value and retry.', this.revision); throw new Error('The setting is invalid. Check its value and retry.') }
      if (!options.force && !this.pending.has(key) && JSON.stringify(definition.read()) === JSON.stringify(value)) return
      const revision = ++this.revision
      if (definition.boundary === 'session' && this.activeSession()) {
        this.pending.set(key, { value, revision, persist: options.persist }); this.update(key, 'Pending', 'Applies after this recording', revision); return
      }
      await this.apply(key, value, revision, options.persist)
    })
    this.serial = work
    return work
  }
  retry(key: string): Promise<void> { if (!this.failed.has(key)) return Promise.reject(new Error('No failed change to retry.')); const failure = this.failed.get(key)!; return this.change(key, failure.value, { force: true, persist: failure.persist }) }
  flush(): Promise<void> {
    const work = this.serial.catch(() => {}).then(async () => {
      if (this.activeSession()) return
      for (const [key, request] of [...this.pending]) {
        if (this.pending.get(key)?.revision !== request.revision) continue
        this.pending.delete(key)
        try { await this.apply(key, request.value, request.revision, request.persist) } catch { /* Failed status and retry input retained. */ }
      }
    })
    this.serial = work; return work
  }
  private update(key: string, status: RuntimeSettings['states'][string]['status'], message: string, revision: number): void {
    this.states[key] = { ...this.states[key], status, message, revision }; this.changed()
  }
  private async apply(key: string, value: unknown, revision: number, persist?: (value: any) => void | Promise<void>): Promise<void> {
    const definition = this.definitions.get(key)!, previous = definition.read()
    let prepared: PreparedSetting | undefined, committed = false
    this.locked = true; this.update(key, 'Applying', 'Applying…', revision)
    try {
      prepared = await definition.prepare(value, previous, revision)
      committed = true; await prepared.commit()
      await prepared.release()
      await (persist ?? definition.persist)(value)
      this.failed.delete(key); this.pending.delete(key)
      this.update(key, definition.mode === 'restart' ? 'Pending' : 'Applied', definition.mode === 'restart' ? 'Restart required: Windows EFS applies at profile startup.' : definition.boundary === 'request' ? 'Applied to subsequent requests' : 'Applied', revision)
    } catch (error) {
      if (committed) await Promise.resolve(prepared?.rollback()).catch(() => {})
      await Promise.resolve(prepared?.discard()).catch(() => {})
      this.failed.set(key, { value, persist })
      const message = error instanceof z.ZodError ? 'Invalid setting.' : error instanceof Error ? error.message : 'The setting could not be applied.'
      this.update(key, 'Failed', message + ' Retry is available.', revision)
      throw new Error(message)
    } finally { this.locked = false; this.changed() }
  }
}
let current: SettingsManager | undefined
export function useSettingsManager(value: SettingsManager): void { current = value }
export function getSettingsManager(): SettingsManager | undefined { return current }
