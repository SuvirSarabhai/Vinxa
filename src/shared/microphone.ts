import { z } from 'zod'

export const microphoneMuteHotkey = 'Ctrl+Alt+M'
export const microphoneMuteDisclosure = "Vinxa microphone mute is independent of your meeting application's microphone mute. Muting yourself in Zoom, Teams or Google Meet does not automatically mute Vinxa. Use Ctrl + Alt + M or the Vinxa microphone control to stop your microphone from being recorded."
export const microphoneStateSchema = z.object({
  micMuted: z.boolean(), micCaptureAvailable: z.boolean(), recordingActive: z.boolean(),
  epoch: z.number().int().nonnegative(), blocked: z.boolean()
}).strict()
export type MicrophoneState = z.infer<typeof microphoneStateSchema>
