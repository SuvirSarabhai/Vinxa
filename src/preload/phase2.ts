import { ipcRenderer } from 'electron'
import { tabBrowserSchema } from '../shared/meeting-audio'
import { z } from 'zod'
import { overlayDragSchema, phase2Channels, phase2CommandSchema, phase2SnapshotSchema } from '../shared/phase2'
import type { Phase2Api } from '../shared/phase2'
import { meetingAudioChannels, meetingAudioDiscoverySchema, meetingTargetSchema, meetingBrowserRequestSchema } from '../shared/meeting-audio'

export function createPhase2Api(): Phase2Api {
  return {
    async acknowledgeConsent(config) {
      return z.object({ sessionId: z.string().uuid(), token: z.string().uuid() }).strict().nullable().parse(
        await ipcRenderer.invoke(phase2Channels.command, phase2CommandSchema.parse({ type: 'consent-ack', config, consent: true })))
    },
    async discoverMeetingAudio() {
      return meetingAudioDiscoverySchema.parse(await ipcRenderer.invoke(meetingAudioChannels.discover))
    },
    async openTabBrowser(browser) {
      await ipcRenderer.invoke(meetingAudioChannels.openTab, tabBrowserSchema.parse(browser))
    },
    async launchMeetingBrowser(browser, url) {
      return meetingTargetSchema.parse(await ipcRenderer.invoke(meetingAudioChannels.launch, meetingBrowserRequestSchema.parse({ browser, url })))
    },
    dragOverlay(phase) {
      ipcRenderer.send(phase2Channels.overlayDrag, overlayDragSchema.parse(phase))
    },
    async command(command) {
      await ipcRenderer.invoke(phase2Channels.command, phase2CommandSchema.parse(command))
    },
    async snapshot() {
      const value: unknown = await ipcRenderer.invoke(phase2Channels.snapshot)
      return phase2SnapshotSchema.parse(value)
    },
    onChange(listener) {
      const handler = (_event: Electron.IpcRendererEvent, value: unknown): void => {
        const result = phase2SnapshotSchema.safeParse(value)
        if (result.success) listener(result.data)
      }
      ipcRenderer.on(phase2Channels.changed, handler)
      return () => ipcRenderer.removeListener(phase2Channels.changed, handler)
    }
  }
}
