import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { SettingsManager, preparedSetting } from './settings-manager'

function fixture() {
  let active = false, runtime = 'old', persisted = 'old'
  const order: string[] = [], changed = vi.fn(), manager = new SettingsManager(() => active, changed)
  const prepare = vi.fn((value: string, previous: string) => {
    order.push('prepare')
    return preparedSetting(() => { runtime = value; order.push('commit') }, () => { runtime = previous; order.push('rollback') },
      () => { order.push('release') }, () => { order.push('discard') })
  })
  const persist = vi.fn((value: string) => { persisted = value; order.push('persist') })
  manager.register('model', { schema: z.string().min(1), mode: 'next-boundary', boundary: 'session', owners: ['sidecar'], read: () => persisted, prepare, persist })
  return { manager, order, changed, prepare, persist, active: (value: boolean) => { active = value }, values: () => ({ runtime, persisted }) }
}
describe('main settings transactions', () => {
  it('defaults a setting to immediate application', async () => {
    const manager = new SettingsManager(() => true, () => {}), persist = vi.fn()
    manager.register('theme', { schema: z.enum(['light','dark']), owners: ['renderer'], read: () => 'light' as const, prepare: () => preparedSetting(() => {}), persist })
    await manager.change('theme', 'dark'); expect(manager.snapshot().states.theme).toMatchObject({ mode:'immediate', status:'Applied' }); expect(persist).toHaveBeenCalledWith('dark')
  })
  it('validates and detects unchanged values without preparing, persisting or incrementing the revision', async () => {
    const f = fixture()
    await expect(f.manager.change('model', '')).rejects.toThrow('invalid')
    await f.manager.change('model', 'old')
    expect(f.prepare).not.toHaveBeenCalled(); expect(f.persist).not.toHaveBeenCalled()
    expect(f.manager.snapshot().revision).toBe(0)
  })
  it('prepares, commits, releases, persists and only then acknowledges Applied', async () => {
    const f = fixture(); await f.manager.change('model', 'new')
    expect(f.order).toEqual(['prepare', 'commit', 'release', 'persist'])
    expect(f.values()).toEqual({ runtime: 'new', persisted: 'new' })
    expect(f.manager.snapshot().states.model).toMatchObject({ revision: 1, status: 'Applied' })
  })
  it('keeps previous settings when preparation fails, and supports Retry', async () => {
    const f = fixture(); f.prepare.mockImplementationOnce(() => { throw new Error('Model unavailable') })
    await expect(f.manager.change('model', 'new')).rejects.toThrow('Model unavailable')
    expect(f.values()).toEqual({ runtime: 'old', persisted: 'old' }); expect(f.persist).not.toHaveBeenCalled()
    expect(f.manager.snapshot().states.model.status).toBe('Failed')
    await f.manager.retry('model'); expect(f.values().persisted).toBe('new')
  })
  it('rolls back and discards a partial commit or failed persistence', async () => {
    const f = fixture(); f.persist.mockImplementationOnce(() => { throw new Error('Disk unavailable') })
    await expect(f.manager.change('model', 'new')).rejects.toThrow('Disk unavailable')
    expect(f.values()).toEqual({ runtime: 'old', persisted: 'old' })
    expect(f.order).toEqual(['prepare', 'commit', 'release', 'rollback', 'discard'])
  })
  it('rejects stale revisions and serializes concurrent changes', async () => {
    const f = fixture()
    await Promise.all([f.manager.change('model', 'a'), f.manager.change('model', 'b')])
    await expect(f.manager.change('model', 'stale', { expectedRevision: 0 })).rejects.toThrow('another window')
    expect(f.values().persisted).toBe('b'); expect(f.manager.snapshot().revision).toBe(2)
  })
  it('defers only the newest revision without persistence, then applies at the recording boundary', async () => {
    const f = fixture(); f.active(true)
    await f.manager.change('model', 'a'); await f.manager.change('model', 'b'); await f.manager.flush()
    expect(f.prepare).not.toHaveBeenCalled(); expect(f.values().persisted).toBe('old')
    expect(f.manager.snapshot().states.model).toMatchObject({ status: 'Pending', message: 'Applies after this recording', revision: 2 })
    f.active(false); await f.manager.flush()
    expect(f.prepare).toHaveBeenCalledOnce(); expect(f.values().persisted).toBe('b')
  })
  it('retains transaction-specific secure persistence on deferred changes and retries', async () => {
    const f = fixture(), securePersist = vi.fn().mockRejectedValueOnce(new Error('Secure store locked')).mockResolvedValue(undefined)
    f.active(true); await f.manager.change('model', 'new', { persist: securePersist })
    f.active(false); await f.manager.flush(); expect(f.manager.snapshot().states.model.status).toBe('Failed')
    await f.manager.retry('model'); expect(securePersist).toHaveBeenCalledTimes(2); expect(f.persist).not.toHaveBeenCalled()
    expect(JSON.stringify(f.manager.snapshot())).not.toContain('new')
  })
})
