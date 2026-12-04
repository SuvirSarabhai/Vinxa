import { z } from 'zod'

export const captureModeSchema = z.enum(['meeting', 'system', 'tab'])
export const meetingTargetSchema = z.object({
  id: z.string().min(1).max(160), pid: z.number().int().positive().max(0xffffffff),
  name: z.enum(['ms-teams.exe', 'teams.exe', 'zoom.exe', 'chrome.exe', 'msedge.exe', 'brave.exe']),
  title: z.string().max(1024), label: z.string().max(1100), active: z.boolean(),
  dedicated: z.boolean()
}).strict()
export type MeetingTarget = z.infer<typeof meetingTargetSchema>
export const meetingAudioStatusSchema = z.object({
  state: z.enum(['waiting', 'capturing', 'silent', 'failed', 'fallback', 'stopped']),
  label: z.string().max(1100), message: z.string().max(1400)
}).strict()
export type MeetingAudioStatus = z.infer<typeof meetingAudioStatusSchema>
export const meetingAudioDiscoverySchema = z.object({
  supported: z.boolean(), reason: z.string().max(400), candidates: z.array(meetingTargetSchema).max(256),
  tabConnection: z.string().optional()
}).strict()
export type MeetingAudioDiscovery = z.infer<typeof meetingAudioDiscoverySchema>
export const meetingBrowserRequestSchema = z.object({
  browser: z.enum(['chrome', 'edge']), url: z.string().url().max(4096)
}).strict()
export const tabBrowserSchema = z.enum(['chrome', 'brave', 'edge'])
export const meetingAudioChannels = {
  discover: 'meeting-audio:discover', launch: 'meeting-audio:launch', openTab: 'meeting-audio:open-tab'
} as const
