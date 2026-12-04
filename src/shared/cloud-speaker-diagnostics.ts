import { z } from 'zod'

const ids = z.array(z.number().int().min(0).max(1000)).max(1001)
export const cloudSpeakerDiagnosticsSchema = z.object({
  version: z.literal(1), connectionId: z.string().uuid(), source: z.enum(['mic', 'system']),
  personalMic: z.boolean(), language: z.string().max(24), requestedDiarizer: z.string().max(24),
  state: z.enum(['opening', 'open', 'closed', 'aborted', 'failed']),
  diarizer: z.object({ arch: z.enum(['v1', 'v2']), modelUuid: z.string().uuid().optional() }).nullable(),
  modelNames: z.array(z.string().regex(/^[a-zA-Z0-9_.-]{1,100}$/)).max(8),
  providerFinalResults: z.number().int().nonnegative(), providerInterimResults: z.number().int().nonnegative(),
  providerFinalSpeakerIds: ids, providerInterimSpeakerIds: ids,
  finalWords: z.number().int().nonnegative(), finalWordsWithoutSpeaker: z.number().int().nonnegative(),
  duplicateFinalResults: z.number().int().nonnegative(), revisedFinalSpeakerResults: z.number().int().nonnegative(),
  emittedFinalSegments: z.number().int().nonnegative(), emittedFinalSpeakerIds: z.array(z.string().max(16)).max(1003),
  recentResults: z.array(z.object({ startMs: z.number().nonnegative(), durationMs: z.number().nonnegative(),
    final: z.boolean(), words: z.number().int().nonnegative(), speakers: ids,
    wordsWithoutSpeaker: z.number().int().nonnegative(), duplicateFinal: z.boolean()
  }).strict()).max(32)
}).strict()
export type CloudSpeakerDiagnostics = z.infer<typeof cloudSpeakerDiagnosticsSchema>
