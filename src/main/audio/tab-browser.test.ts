import { afterEach, describe, expect, it, vi } from 'vitest'
const mock = vi.hoisted(() => ({ spawn: vi.fn(), exists: vi.fn(), pair: vi.fn() }))
vi.mock('node:child_process', () => ({ spawn: mock.spawn }))
vi.mock('node:fs', () => ({ existsSync: mock.exists }))
vi.mock('./browser-tab', () => ({ browserTab: { pairingUrl: mock.pair } }))
import { openTabBrowser } from './tab-browser'
afterEach(() => { vi.resetAllMocks(); vi.unstubAllEnvs() })
describe('open normal browser for tab selection', () => {
  it.each(['chrome','brave','edge'] as const)('opens %s in the existing browser profile with only the generated pairing URL', async browser => {
    vi.stubEnv('ProgramFiles','C:/Programs')
    mock.exists.mockReturnValue(true)
    mock.pair.mockResolvedValue('http://127.0.0.1:1234/start#test-ticket')
    const child = { once: vi.fn((event, fn) => { if (event === 'spawn') queueMicrotask(fn) }), unref: vi.fn() }
    mock.spawn.mockReturnValue(child)
    await openTabBrowser(browser)
    expect(mock.spawn.mock.calls[0][0]).toMatch(new RegExp(browser==='edge'?'msedge.exe':browser+'.exe'))
    expect(mock.spawn.mock.calls[0][1]).toEqual(['--new-tab','http://127.0.0.1:1234/start#test-ticket'])
    expect(mock.spawn.mock.calls[0][2]).toMatchObject({shell:false,windowsHide:true})
    expect(child.unref).toHaveBeenCalledOnce()
  })
  it('reports an absent browser without launching anything', async () => {
    mock.exists.mockReturnValue(false)
    await expect(openTabBrowser('brave')).rejects.toThrow('not installed')
    expect(mock.spawn).not.toHaveBeenCalled()
    expect(mock.pair).not.toHaveBeenCalled()
  })
})
