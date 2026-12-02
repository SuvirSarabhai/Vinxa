import { app } from 'electron'
import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { release } from 'node:os'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { meetingTargetSchema, type MeetingTarget, type MeetingAudioDiscovery } from '../../shared/meeting-audio'

export function supportsProcessLoopback(platform = process.platform, version = release()): boolean {
  const parts = version.split('.').map(Number)
  return platform === 'win32' && parts[0] >= 10 && parts[2] >= 20348
}
export function meetingHelperPath(): string {
  return app.isPackaged ? join(process.resourcesPath, 'meeting-audio/vinxa-meeting-audio.exe')
    : join(app.getAppPath(), 'build/meeting-audio/vinxa-meeting-audio.exe')
}
// Evaluated during main-process startup, before recording can be requested.
const windowsSupported = supportsProcessLoopback()
const processSchema = z.object({ pid: z.number().int().positive(), parent: z.number().int().nonnegative(),
  created: z.string().regex(/^\d+$/), name: meetingTargetSchema.shape.name, title: z.string().max(1024), active: z.boolean() })
type ProcessInfo = z.infer<typeof processSchema>
const dedicatedPids = new Set<number>()
const labels: Record<MeetingTarget['name'], string> = {
  'ms-teams.exe': 'Teams', 'teams.exe': 'Teams (classic)', 'zoom.exe': 'Zoom', 'chrome.exe': 'Chrome', 'msedge.exe': 'Edge'
}
export function meetingCandidates(processes: ProcessInfo[], dedicated: ReadonlySet<number> = dedicatedPids): MeetingTarget[] {
  const byPid = new Map(processes.map(p => [p.pid, p]))
  const groups = new Map<number, ProcessInfo[]>()
  for (const process of processes) {
    let root = process
    const visited = new Set<number>([root.pid])
    while (byPid.get(root.parent)?.name === root.name && !visited.has(root.parent)) {
      const parent = byPid.get(root.parent)!
      // A reused PID must never become an unrelated process's parent.
      if (BigInt(parent.created) > BigInt(root.created)) break
      visited.add(parent.pid); root = parent
    }
    const group = groups.get(root.pid) ?? []
    group.push(process); groups.set(root.pid, group)
  }
  const candidates: MeetingTarget[] = []
  for (const [pid, group] of groups) {
    const root = byPid.get(pid)!
    const browser = root.name === 'chrome.exe' || root.name === 'msedge.exe'
    const title = group.find(p => /\b(meet|teams|zoom)\b/i.test(p.title))?.title ?? root.title
    const isolated = dedicated.has(pid)
    if (browser && !isolated && !/\b(meet|teams|zoom)\b/i.test(title)) continue
    candidates.push({ id: `${root.name}:${pid}:${root.created}`, pid, name: root.name, title,
      active: group.some(p => p.active), dedicated: isolated,
      label: `${labels[root.name]}${browser ? isolated ? ' (Vinxa profile — all tabs)' : ' (all tabs)' : ''}` })
  }
  return candidates.slice(0, 256)
}
export function reconnectMeetingTarget(selected: MeetingTarget, candidates: MeetingTarget[]): MeetingTarget | undefined {
  const original = candidates.find(item => item.id === selected.id)
  if (original || selected.dedicated) return original
  const matching = candidates.filter(item => item.name === selected.name && item.dedicated === selected.dedicated &&
    (!item.name.match(/chrome|msedge/) || item.title === selected.title))
  return matching.length === 1 ? matching[0] : undefined
}
export async function discoverMeetingAudio(): Promise<MeetingAudioDiscovery> {
  if (!windowsSupported) return { supported: false, reason: 'Meeting app capture requires Windows build 20348 or later. All system audio is available.', candidates: [] }
  if (!existsSync(meetingHelperPath())) return { supported: false, reason: 'Meeting audio helper is missing. Build or reinstall Vinxa. All system audio is available.', candidates: [] }
  const output = await new Promise<string>((resolve, reject) => {
    execFile(meetingHelperPath(), ['--list'], { windowsHide: true, timeout: 5000, maxBuffer: 1024 * 1024 },
      (error, stdout) => error ? reject(new Error('Meeting app detection failed. Refresh or choose All system audio.')) : resolve(stdout))
  })
  return { supported: true, reason: '', candidates: meetingCandidates(z.array(processSchema).max(8192).parse(JSON.parse(output))) }
}
export function validateMeetingUrl(value: string): string {
  const url = new URL(value)
  const host = url.hostname.toLowerCase()
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443') ||
    !(host === 'meet.google.com' || host === 'teams.microsoft.com' || host === 'teams.live.com' ||
      host === 'teams.cloud.microsoft' || host === 'zoom.us' || host.endsWith('.zoom.us'))) {
    throw new Error('Enter an HTTPS Google Meet, Teams, or Zoom meeting link.')
  }
  return url.href
}
export async function launchMeetingBrowser(browser: 'chrome' | 'edge', value: string): Promise<MeetingTarget> {
  if (!windowsSupported || !existsSync(meetingHelperPath())) throw new Error('Meeting app capture is unavailable on this installation.')
  const url = validateMeetingUrl(value)
  const relative = browser === 'chrome' ? 'Google/Chrome/Application/chrome.exe' : 'Microsoft/Edge/Application/msedge.exe'
  const executable = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]
    .filter((root): root is string => !!root).map(root => join(root, relative)).find(existsSync)
  if (!executable) throw new Error(`${browser === 'chrome' ? 'Chrome' : 'Edge'} is not installed.`)
  // A NEW directory on each launch prevents Chrome/Edge forwarding into an existing tree.
  const directory = join(app.getPath('userData'), 'meeting-browser', randomUUID())
  await mkdir(directory, { recursive: true })
  const child = spawn(executable, [`--user-data-dir=${directory}`, '--no-first-run', '--no-default-browser-check', '--new-window', url],
    { windowsHide: true, stdio: 'ignore' })
  await new Promise<void>((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject) })
  const pid = child.pid!
  dedicatedPids.add(pid)
  child.once('exit', () => dedicatedPids.delete(pid))
  child.unref()
  // Verify that the spawned PID remained the root; never capture an existing normal profile instead.
  for (let attempt = 0; attempt < 10; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 300))
    const candidate = (await discoverMeetingAudio()).candidates.find(item => item.pid === pid && item.dedicated)
    if (candidate) return candidate
    if (child.exitCode !== null) break
  }
  throw new Error('Could not verify a separate browser process. Close that window and retry, or select your normal browser with the all-tabs warning.')
}
