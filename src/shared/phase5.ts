import { speechConnectionUpdateSchema, speechConnectionViewSchema } from './speech-mode'
import { z } from 'zod'
import { workspaceRequestSchema, workspaceViewSchema } from './workspace'
import { salesforceConfigSchema, salesforceViewSchema, salesforceRecordId } from './salesforce'

export const phase5Channel = 'phase5:request'
export const installableSpeechModelSchema = z.enum(['tiny.en', 'base.en', 'base', 'small', 'medium', 'large-v3', 'speaker-diarization'])
export const speechModelInstallationSchema = z.object({ model: installableSpeechModelSchema,
  status: z.enum(['downloading', 'installed', 'failed', 'cancelled']), message: z.string() }).strict()
export type SpeechModelInstallation = z.infer<typeof speechModelInstallationSchema>
export const bookmarkSchema = z.object({ id: z.string().uuid(), meetingId: z.string().uuid(), atMs: z.number().int().nonnegative(), note: z.string().max(240),
  status:z.enum(['pending','attached','empty']).optional(),segmentId:z.string().nullable().optional(),preview:z.string().nullable().optional() })
export const speechTuningSchema = z.object({
  twoStage: z.boolean().default(true),
  language: z.enum(['hinglish', 'auto', 'en', 'hi']), model: z.enum(['tiny.en', 'base.en', 'base', 'small', 'medium', 'large-v3']),
  hotwords: z.string().max(200).refine(value => !value.includes('\0'), 'Hotwords cannot contain null characters').default(''),
  vadThreshold: z.number().min(0.1).max(0.95), vadRelease: z.number().min(0.05).max(0.9)
}).strict().refine(v => v.vadRelease <= v.vadThreshold, 'VAD release must not exceed onset')
export const phase5RequestSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('overview') }).strict(),
  z.object({ type: z.literal('speech-model-install'), model: installableSpeechModelSchema }).strict(),
  z.object({ type: z.literal('speech-model-status') }).strict(),
  z.object({ type: z.literal('speech-model-cancel') }).strict(),
  z.object({type:z.literal('onboarding-status')}).strict(),
  z.object({type:z.literal('workspace'),request:workspaceRequestSchema}).strict(),
  z.object({type:z.literal('salesforce-status')}).strict(),
  z.object({type:z.literal('salesforce-configure'),value:salesforceConfigSchema}).strict(),
  z.object({type:z.literal('salesforce-disconnect')}).strict(),
  z.object({type:z.literal('salesforce-send'),id:z.string().uuid(),recordId:salesforceRecordId}).strict(),
  z.object({ type: z.literal('deepgram-key-page') }).strict(),
  z.object({type:z.literal('recording-folder'),action:z.enum(['get','choose','open'])}).strict(),
  z.object({ type: z.literal('ask-history'), meetingId: z.string().uuid().optional() }).strict(),
  z.object({ type: z.literal('ask-clear'), meetingId: z.string().uuid().optional() }).strict(),
  z.object({ type: z.literal('speech-connection'), value: speechConnectionUpdateSchema }).strict(),
  z.object({ type: z.literal('detail'), id: z.string().uuid() }).strict(),
  z.object({ type: z.literal('bookmark') }).strict(),
  z.object({ type: z.literal('remove-bookmark'), id: z.string().uuid() }).strict(),
  z.object({ type: z.literal('open-passage'), id: z.string().uuid(), atMs: z.number().int().nonnegative(), segmentId: z.string().min(1).max(200).optional(), category:z.enum(['Transcript','Summary','Notes','Decision','Action item']).optional(),targetId:z.string().optional() }).strict(),
  z.object({ type: z.literal('crm'), id: z.string().uuid(), endpoint: z.string().url().max(500), recordId: z.string().trim().min(1).max(120) }).strict(),
  z.object({ type: z.literal('detect'), enabled: z.boolean() }).strict(),
  z.object({ type: z.literal('encryption') }).strict(),
  z.object({ type: z.literal('cluster'), id: z.string().uuid() }).strict(),
  z.object({ type: z.literal('ask'), question: z.string().trim().min(1).max(500), meetingId: z.string().uuid().optional(), history: z.array(z.object({ question: z.string().max(500), answer: z.string().max(16000) }).strict()).max(3).optional() }).strict(),
  z.object({ type: z.literal('open-link'), url: z.string().url().max(2000) }).strict(),
  z.object({ type: z.literal('speech'), value: speechTuningSchema }).strict()
])
export type Phase5Request = z.infer<typeof phase5RequestSchema>
export type Bookmark = z.infer<typeof bookmarkSchema>
export const passageSchema = z.object({ meetingId: z.string().uuid(), title: z.string(), segmentId: z.string(), speaker: z.string(), atMs: z.number(), text: z.string(), startedAt:z.number().optional(),sourceType:z.enum(['Transcript','Summary','Notes','Decision','Action item']).optional(),targetId:z.string().optional() })
export const phase5ResultSchema = z.object({
  modelInstallation:speechModelInstallationSchema.optional(),
  workspace:workspaceViewSchema.optional(),
  salesforce:salesforceViewSchema.optional(),
  onboardingSuggested:z.boolean().optional(),
  recordingFolder:z.string().optional(),
  conversation:z.array(z.object({question:z.string(),result:z.unknown()})).optional(),
  answer: z.object({ status: z.enum(['answered', 'not-found', 'evidence']), markdown: z.string(), citations: z.array(passageSchema) }).strict().optional(),
  message: z.string(), meetings: z.array(z.object({ id: z.string(), title: z.string() })).optional(),
  bookmarks: z.array(bookmarkSchema).optional(), passages: z.array(passageSchema).optional(),
  detecting: z.boolean().optional(), encryption: z.string().optional(),
  crm: z.array(z.object({ recordId: z.string(), endpoint: z.string(), status: z.string(), sentAt: z.number().nullable() })).optional(),
  speech: speechTuningSchema.optional(),
  speechModels:z.array(z.object({id:installableSpeechModelSchema,installed:z.boolean()})).optional(),
  speechConnection: speechConnectionViewSchema.optional(),
  speechRuntime: z.object({
    twoStage: z.boolean().optional(),
    model: z.string(), language: z.string(), hotwords: z.string(), ready: z.boolean(),
    cpuThreads: z.string(), beamSize: z.string(), intervalSeconds: z.string(), windowSeconds: z.string(),
    encoderContextSeconds: z.string().optional(),
    vadThreshold: z.string(), vadRelease: z.string()
  }).optional()
})
export type Phase5Result = z.infer<typeof phase5ResultSchema>
export interface Phase5Api {
  request(input: Phase5Request): Promise<Phase5Result>
  onPassage(listener: (target: import('./phase4').SearchResult) => void): () => void
  onOpenTools(listener: () => void): () => void
}
