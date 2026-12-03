import { z } from 'zod'

export const originSchema = z.enum(['generated', 'edited'])
export const intelligenceSectionSchema = z.enum(['summary', 'notes', 'decisions', 'actions'])
export type IntelligenceSection = z.infer<typeof intelligenceSectionSchema>
export const topicNoteSchema = z.object({
  title: z.string().trim().min(1).max(200),
  bullets: z.array(z.object({ text: z.string().trim().min(1).max(4000), sourceIds: z.array(z.string().min(1)).max(20) }).strict()).min(1).max(100)
}).strict()
export const intelligenceMetaSchema = z.object({
  origins: z.object({ summary: originSchema, notes: originSchema, decisions: originSchema, actions: originSchema }),
  sources: z.object({ summary: z.array(z.string()), decisions: z.array(z.array(z.string())), actions: z.array(z.array(z.string())) }),
  canUndo: z.boolean(), language: z.enum(['en', 'hi', 'original'])
})
export const intelligenceEditSchema = z.discriminatedUnion('section', [
  z.object({ section: z.literal('summary'), text: z.string().max(100000) }).strict(),
  z.object({ section: z.literal('notes'), notes: z.array(topicNoteSchema).max(100) }).strict(),
  z.object({ section: z.literal('decisions'), decisions: z.array(z.object({ text: z.string().trim().min(1).max(4000), atMs: z.number().int().nonnegative(), sourceIds: z.array(z.string()).max(20) }).strict()).max(200) }).strict(),
  z.object({ section: z.literal('actions'), actions: z.array(z.object({ id: z.string().uuid().optional(), task: z.string().trim().min(1).max(4000), owner: z.string().trim().max(200).nullable(), due: z.string().trim().max(200).nullable(), status: z.enum(['pending', 'done']), sourceIds: z.array(z.string()).max(20) }).strict()).max(200) }).strict()
])
export type IntelligenceEdit = z.infer<typeof intelligenceEditSchema>
export interface RegenerationOptions { section?: IntelligenceSection | 'all'; replaceEdits?: boolean }

/** Model text is data, never executable HTML or a request for remote media. */
export function inertMarkdown(value: string): string {
  return value.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<[^>]*>/g, '').replace(/!\[[^\]]*\]\([^)]*\)/g, '')
}
