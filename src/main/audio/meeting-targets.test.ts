import { describe, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => 'D:/vinxa/Vinxa' } }))
import { meetingCandidates, supportsProcessLoopback, validateMeetingUrl } from './meeting-targets'

describe('meeting selection', () => {
  it('uses the stricter Windows build 20348 requirement', () => {
    expect(supportsProcessLoopback('win32', '10.0.19041')).toBe(false)
    expect(supportsProcessLoopback('win32', '10.0.20348')).toBe(true)
    expect(supportsProcessLoopback('win32', '10.0.26300')).toBe(true)
    expect(supportsProcessLoopback('linux', '10.0.26300')).toBe(false)
  })
  it('groups subprocesses and includes idle browsers without meeting titles', () => {
    const candidates = meetingCandidates([
      { pid: 1, parent: 0, name: 'ms-teams.exe', created: '10', title: 'Teams', active: false },
      { pid: 2, parent: 1, name: 'ms-teams.exe', created: '11', title: '', active: true },
      { pid: 3, parent: 0, name: 'chrome.exe', created: '12', title: 'Meet - abc-defg-hij', active: false },
      { pid: 4, parent: 3, name: 'chrome.exe', created: '13', title: '', active: true },
      { pid: 5, parent: 0, name: 'chrome.exe', created: '14', title: 'Music', active: true },
      { pid: 6, parent: 0, name: 'msedge.exe', created: '15', title: '', active: false }
    ], new Set([6]))
    expect(candidates.map(c => c.pid)).toEqual([1, 3, 5, 6])
    expect(candidates[0].active).toBe(true); expect(candidates[1].active).toBe(true)
    expect(candidates[1].label).toContain('all tabs'); expect(candidates[3].dedicated).toBe(true)
  })
  it('includes Brave before playback or a meeting', () => {
    expect(meetingCandidates([{pid:7,parent:0,name:'brave.exe',created:'20',title:'New Tab',active:false}])).toMatchObject([{pid:7,label:'Brave (all tabs)',active:false}])
  })
  it('does not join processes whose apparent parent PID was reused', () => {
    const candidates = meetingCandidates([
      { pid: 1, parent: 0, name: 'zoom.exe', created: '20', title: '', active: true },
      { pid: 2, parent: 1, name: 'zoom.exe', created: '10', title: '', active: true }
    ])
    expect(candidates).toHaveLength(2)
  })
  it('only launches HTTPS meeting links without credentials or executable arguments', () => {
    for (const url of ['https://meet.google.com/abc-defg-hij', 'https://teams.microsoft.com/l/meetup-join/a', 'https://us02web.zoom.us/j/123']) expect(validateMeetingUrl(url)).toBe(url)
    for (const url of ['file:///C:/evil.exe', 'https://zoom.us.evil.test', 'https://user:secret@zoom.us/j/123', 'https://meet.google.com:9000/abc', 'javascript:alert(1)']) expect(() => validateMeetingUrl(url)).toThrow()
  })
})
