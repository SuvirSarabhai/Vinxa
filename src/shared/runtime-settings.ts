import { z } from 'zod'
export const appearanceSchema = z.enum(['light', 'dark', 'system'])
export const settingStateSchema = z.object({
  mode: z.enum(['immediate', 'next-boundary', 'restart']), status: z.enum(['Applying', 'Applied', 'Pending', 'Failed']),
  message: z.string(), revision: z.number().int().nonnegative(), owners: z.array(z.string())
})
export const runtimeSettingsSchema = z.object({ revision: z.number().int().nonnegative(), theme: appearanceSchema,
  states: z.record(z.string(), settingStateSchema) })
export type RuntimeSettings = z.infer<typeof runtimeSettingsSchema>
