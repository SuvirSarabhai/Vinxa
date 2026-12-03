import { z } from 'zod'

export const speechModeSchema = z.enum(['offline', 'online'])
export const speechConnectionUpdateSchema = z.object({
  mode: speechModeSchema,
  apiKey: z.string().trim().min(1).max(512).regex(/^[A-Za-z0-9_-]+$/).optional(),
  clearApiKey: z.boolean().optional(),
  confirmCloud: z.boolean().optional()
}).strict().refine(v => !(v.apiKey && v.clearApiKey), 'Choose replacing or clearing the key.')
export const speechConnectionViewSchema = z.object({
  mode: speechModeSchema, activeMode: speechModeSchema, apiKeyConfigured: z.boolean()
}).strict()
