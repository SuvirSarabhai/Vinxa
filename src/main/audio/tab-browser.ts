import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { z } from 'zod'
import { tabBrowserSchema } from '../../shared/meeting-audio'
import { browserTab } from './browser-tab'

export async function openTabBrowser(input: z.infer<typeof tabBrowserSchema>): Promise<void> {
  const browser = tabBrowserSchema.parse(input)
  const relative = { chrome: 'Google/Chrome/Application/chrome.exe', brave: 'BraveSoftware/Brave-Browser/Application/brave.exe', edge: 'Microsoft/Edge/Application/msedge.exe' }[browser]
  const executable = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]
    .filter((root): root is string => !!root).map(root => join(root, relative)).find(existsSync)
  if (!executable) throw new Error(`${browser === 'edge' ? 'Microsoft Edge' : browser === 'brave' ? 'Brave' : 'Chrome'} is not installed. Choose another browser.`)
  const url = await browserTab.pairingUrl()
  const child = spawn(executable, ['--new-tab', url], { windowsHide: true, stdio: 'ignore', shell: false })
  await new Promise<void>((resolve, reject) => { child.once('spawn', resolve); child.once('error', () => reject(new Error('The browser could not open. Choose another browser or try again.'))) })
  child.unref()
}
