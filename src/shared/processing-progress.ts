import { z } from 'zod'

export const processingProgressSchema = z.object({
  stage: z.enum(['queued', 'refinement', 'speakers', 'provider', 'chunks', 'consolidating', 'saving', 'completed', 'paused', 'failed']),
  completed: z.number().int().nonnegative(), total: z.number().int().positive().nullable(), message: z.string().max(1000)
}).strict().refine(value => value.total === null || value.completed <= value.total)
export type ProcessingProgress = z.infer<typeof processingProgressSchema>
