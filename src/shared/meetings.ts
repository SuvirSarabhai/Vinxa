import { z } from 'zod'
import { processingProgressSchema } from './processing-progress'
import { diarizationViewSchema, speakerCommandSchema } from './diarization'
import { intelligenceEditSchema, intelligenceMetaSchema, intelligenceSectionSchema, originSchema } from './intelligence'
import type { Phase4Api } from './phase4'
import type { AIProviderApi } from './ai-provider'
import { bookmarkSchema } from './phase5'
import { audioSourceSchema, meetingInsightsSchema, transcriptSegmentSchema } from './schemas'
import type { AudioFrameMetadata, AudioSourceName, MeetingInsights, RecordingConfig, TranscriptSegment } from './contracts'

export const MeetingInsightsSchema = meetingInsightsSchema
export const meetingIdSchema = z.string().uuid()
const title = z.string().trim().min(1).max(160)
const timestamp = z.number().int().nonnegative()
export const notesStatusSchema = z.enum(['pending', 'processing', 'completed', 'failed'])
export const meetingSchema = z.object({
  id: meetingIdSchema, title, startedAt: timestamp, endedAt: timestamp.nullable(),
  duration: timestamp, recordingStatus: z.enum(['recording', 'paused', 'stopping', 'processing', 'completed', 'error', 'interrupted']),
  notesStatus: notesStatusSchema, microphoneAudioPath: z.string().nullable(), systemAudioPath: z.string().nullable(),
  createdAt: timestamp, updatedAt: timestamp, error: z.string().nullable(), notesMessage: z.string().nullable(),
  actionItemCount: timestamp, pendingActionCount: timestamp,
  reviewedAt: timestamp.nullable().default(null), titleOrigin: originSchema.default('generated')
}).strict()
export type Meeting = z.infer<typeof meetingSchema>
export const actionItemSchema = meetingInsightsSchema.shape.actionItems.element.extend({ id: z.string().uuid() })
const refinementCandidateSourceSchema = z.object({
  status: z.enum(['completed', 'needs_review', 'silent_or_empty']),
  warnings: z.array(z.string().max(1000)).max(100),
  segments: z.array(z.object({ text: z.string().max(10000), start_ms: timestamp, end_ms: timestamp })).max(50000)
})
export const refinementCandidateSchema = z.object({ mic: refinementCandidateSourceSchema.optional(), system: refinementCandidateSourceSchema.optional() })
export const refinementStatusSchema = z.object({ status: z.enum(['pending', 'running', 'completed', 'failed', 'skipped']), message: z.string(),
  candidate: refinementCandidateSchema.optional() })
export const meetingDetailSchema = z.object({
  enhancement:z.object({selectedVersionId:z.string().nullable(),canStart:z.boolean(),reason:z.string(),
    versions:z.array(z.object({id:z.string(),kind:z.enum(['original','enhanced']),model:z.string(),status:z.enum(['processing','completed','failed','cancelled']),createdAt:timestamp,updatedAt:timestamp,processedSeconds:z.number(),totalSeconds:z.number(),error:z.string().nullable(),sourceUnknown:z.boolean()}))}).optional(),
  participants: z.array(z.object({ speakerId: z.string(), source: audioSourceSchema, displayName: z.string().nullable(), name: z.string() })).optional(),
  meeting: meetingSchema, transcript: z.array(transcriptSegmentSchema),
  insights: meetingInsightsSchema.nullable(), actions: z.array(actionItemSchema),
  speakers: z.object({ mic: title, system: title }).catchall(z.string()),
  diarization: diarizationViewSchema.optional(),
  bookmarks: z.array(bookmarkSchema).optional(),
  intelligence: intelligenceMetaSchema.optional(),
  refinement: refinementStatusSchema.optional(),
  progress: processingProgressSchema.optional()
}).strict()
export type MeetingDetail = z.infer<typeof meetingDetailSchema>
export const librarySchema = z.object({
  meetings: z.array(meetingSchema),
  stats: z.object({ totalMeetings: timestamp, pendingActions: timestamp }).strict()
}).strict()
export type LibraryData = z.infer<typeof librarySchema>
export const speechModelSchema = z.enum(['default', 'tiny.en', 'base.en', 'base', 'small', 'medium', 'large-v3'])
export const notesSettingsSchema = z.object({
  speechModel: speechModelSchema.default('default'),
  provider: z.enum(['ollama', 'openai']).default('ollama'),
  cloudEnabled: z.boolean().default(false),
  ollamaModel: z.string().trim().max(160).default(''),
  openaiModel: z.string().trim().max(160).default(''),
  chunkCharacters: z.number().int().min(1000).max(24000).default(6000),
  timeoutSeconds: z.number().int().min(10).max(600).default(180),
  notesLanguage: z.enum(['en', 'hi', 'original']).default('en')
}).strict()
export type NotesSettings = z.infer<typeof notesSettingsSchema>
export const settingsViewSchema = notesSettingsSchema.extend({ apiKeyConfigured: z.boolean() })
export const settingsUpdateSchema = notesSettingsSchema.extend({
  apiKey: z.string().trim().min(1).max(512).optional(), clearApiKey: z.boolean().optional()
})
export const meetingCommandSchema = z.discriminatedUnion('type', [
  z.object({type:z.literal('cancel-notes'),id:meetingIdSchema}).strict(),
  z.object({ type: z.literal('diarization'), id: meetingIdSchema, command: speakerCommandSchema }).strict(),
  z.object({type:z.literal('enhancement'),id:meetingIdSchema,action:z.enum(['start','cancel','select']),model:z.enum(['small','large-v3']).optional(),versionId:z.string().uuid().optional()}).strict(),
  z.object({ type: z.literal('refinement'), id: meetingIdSchema, action: z.enum(['start', 'retry', 'use-live', 'apply-reviewed']) }).strict(),
  z.object({ type: z.literal('rename'), id: meetingIdSchema, title }).strict(),
  z.object({ type: z.literal('speaker'), id: meetingIdSchema, source: audioSourceSchema, speakerId: z.string().min(1).max(200).optional(), name: title }).strict(),
  z.object({ type: z.literal('action'), id: meetingIdSchema, actionId: z.string().uuid(), status: z.enum(['pending', 'done']) }).strict(),
  z.object({ type: z.literal('notes'), id: meetingIdSchema, section: intelligenceSectionSchema.or(z.literal('all')).optional(), replaceEdits: z.boolean().optional() }).strict(),
  z.object({ type: z.literal('edit'), id: meetingIdSchema, patch: intelligenceEditSchema }).strict(),
  z.object({ type: z.literal('review'), id: meetingIdSchema, reviewed: z.boolean() }).strict(),
  z.object({ type: z.literal('undo'), id: meetingIdSchema }).strict()
])
export type MeetingCommand = z.infer<typeof meetingCommandSchema>
export interface MeetingsApi extends Phase4Api, AIProviderApi {
  list(): Promise<LibraryData>
  get(id: string): Promise<MeetingDetail>
  command(value: MeetingCommand): Promise<MeetingDetail>
  settings(): Promise<z.infer<typeof settingsViewSchema>>
  saveSettings(value: z.input<typeof settingsUpdateSchema>): Promise<z.infer<typeof settingsViewSchema>>
  onChange(listener: () => void): () => void
}
export interface MeetingRepository {
  create(id: string, config: RecordingConfig, startedAt: number): Meeting
  list(): LibraryData
  get(id: string): MeetingDetail
  rename(id: string, value: string): void
  recording(id: string, status: Meeting['recordingStatus'], endedAt?: number, error?: string): void
  notesStatus(id: string, status: Meeting['notesStatus'], message?: string): void
  replaceInsights(id: string, insights: MeetingInsights, provider: string, model: string): void
}
export interface TranscriptRepository {
  saveFinal(segment: TranscriptSegment): void
  transcript(id: string): TranscriptSegment[]
}
export interface AudioSpooler {
  append(source: AudioSourceName, pcm: Uint8Array, metadata: AudioFrameMetadata): Promise<void>
  endSource(source: AudioSourceName, padding: number): Promise<void>
  finalize(): Promise<{ microphoneAudioPath: string | null; systemAudioPath: string | null }>
}
export interface NotesRequest { prompt: string; allowedSourceIds?: readonly string[]; signal?: AbortSignal; responseSchema?: Record<string, unknown> }
export interface ProviderResponse {
  content: string
  metrics: { durationMs: number; loadMs?: number; inputTokens?: number; outputTokens?: number }
}
export interface NotesProvider {
  readonly name: string
  readonly model: string
  readonly contextTokens?: number
  readonly outputTokens?: number
  available(signal?: AbortSignal): Promise<{ available: boolean; message?: string }>
  generate(request: NotesRequest): Promise<ProviderResponse>
}
export interface NoteSources {
  decisionQuotes?: string[]
  actionQuotes?: string[]
  summary: string | null
  decisions: string[]
  actions: string[]
}
export interface NotesGenerationResult {
  sources?: NoteSources
  status: 'completed' | 'pending' | 'failed'
  insights?: MeetingInsights
  message: string
  metrics: { phase: string; durationMs: number; loadMs?: number; inputTokens?: number; outputTokens?: number; retries: number }[]
}
