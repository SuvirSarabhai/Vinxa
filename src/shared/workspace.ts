import { z } from 'zod'
export const workspaceRequestSchema=z.discriminatedUnion('action',[
  z.object({action:z.literal('inspect')}).strict(),
  z.object({action:z.literal('check-recording'),id:z.string().uuid(),source:z.enum(['mic','system'])}).strict(),
  z.object({action:z.literal('finish-onboarding'),privacy:z.literal(true),microphoneNotice:z.literal(true),notes:z.boolean()}).strict(),
  z.object({action:z.literal('copy-diagnostics')}).strict(),
  z.object({action:z.literal('restart-speech')}).strict(),
  z.object({action:z.literal('microphone-privacy')}).strict(),
  z.object({action:z.literal('export-all')}).strict(),
  z.object({action:z.literal('delete-audio'),id:z.string().uuid()}).strict(),
  z.object({action:z.literal('cancel-notes'),id:z.string().uuid()}).strict(),
  z.object({action:z.literal('retention-preview'),days:z.number().int().min(1).max(3650)}).strict(),
  z.object({action:z.literal('retention-save'),days:z.number().int().min(0).max(3650),token:z.string().uuid().optional()}).strict(),
  z.object({action:z.literal('reset'),confirmation:z.literal('DELETE ALL VINXA DATA')}).strict()
])
export type WorkspaceRequest=z.infer<typeof workspaceRequestSchema>
export const workspaceViewSchema=z.object({
  version:z.string(),storage:z.object({audioBytes:z.number().nonnegative(),databaseBytes:z.number().nonnegative(),modelBytes:z.number().nonnegative(),otherBytes:z.number().nonnegative(),backupBytes:z.number().nonnegative(),skippedLinks:z.number().int().nonnegative()}),
  totalMeetings:z.number().int().nonnegative(),recordedMs:z.number().nonnegative(),pendingActions:z.number().int().nonnegative(),retentionDays:z.number().int().nonnegative(),
  diarization:z.object({ready:z.boolean(),message:z.string()}),diagnostics:z.string(),retentionError:z.string().optional(),
  readiness:z.object({freeBytes:z.number().nonnegative(),speechReady:z.boolean(),shortcutsReady:z.boolean(),notesVerified:z.boolean(),notesEnabled:z.boolean(),onboardingComplete:z.boolean(),micTestPassed:z.boolean(),systemTestPassed:z.boolean()}),
  audioCheck:z.object({source:z.enum(['mic','system']),samples:z.number().nonnegative()}).optional(),
  preview:z.object({token:z.string().uuid(),count:z.number().int().nonnegative(),cutoff:z.number()}).optional()
})
export type WorkspaceView=z.infer<typeof workspaceViewSchema>
