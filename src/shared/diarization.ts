import { z } from 'zod'

export const attributionSchema = z.object({
  speakerId: z.string().min(1).max(100), confidence: z.number().min(0).max(1),
  status: z.enum(['unknown', 'tentative', 'confirmed', 'manual'])
}).strict()
export type Attribution = z.infer<typeof attributionSchema>
export const speakerViewSchema = z.object({
  id: z.string(), displayName: z.string(), source: z.enum(['mic', 'system']),
  status: z.enum(['tentative', 'confirmed']), mergedInto: z.string().nullable()
}).strict()
export const diarizationViewSchema = z.object({
  speakers: z.array(speakerViewSchema), assignments: z.record(z.string(), attributionSchema),
  message: z.string(), canUndo: z.boolean()
  , microphoneMode: z.enum(['isolated','shared']).optional()
}).strict()
export type DiarizationView = z.infer<typeof diarizationViewSchema>
export const speakerCommandSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('refine') }).strict(),
  z.object({ action: z.literal('rename'), speakerId: z.string().min(1).max(100), name: z.string().trim().min(1).max(160) }).strict(),
  z.object({ action: z.literal('merge'), speakerId: z.string().min(1).max(100), targetId: z.string().min(1).max(100) }).strict(),
  z.object({ action: z.literal('correct'), segmentId: z.string().min(1).max(160), speakerId: z.string().min(1).max(100) }).strict(),
  z.object({ action: z.literal('undo') }).strict()
])
export type SpeakerCommand = z.infer<typeof speakerCommandSchema>
export interface SpeakerTurn extends Attribution { source: 'mic'|'system'; startMs: number; endMs: number }
