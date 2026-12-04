import { z } from 'zod'

export const aiProviderSchema = z.enum(['ollama', 'groq', 'claude', 'openai'])
export const cloudProviderSchema = z.enum(['groq', 'claude', 'openai'])
export type AIProviderId = z.infer<typeof aiProviderSchema>
export type CloudProviderId = z.infer<typeof cloudProviderSchema>
export const aiProviderLabels: Record<AIProviderId, string> = {
  ollama: 'Ollama (Local)', groq: 'Groq (Cloud)', claude: 'Claude (Cloud)', openai: 'OpenAI (Cloud)'
}
export const apiKeyPages: Record<CloudProviderId, string> = {
  groq: 'https://console.groq.com/keys', claude: 'https://console.anthropic.com/', openai: 'https://platform.openai.com/api-keys'
}
export const aiSelectionSchema = z.object({
  provider: aiProviderSchema, model: z.string().trim().min(1).max(160), cloudConsent: z.boolean()
}).strict()
export type AISelection = z.infer<typeof aiSelectionSchema>
export const aiProviderViewSchema = z.object({
  provider: aiProviderSchema, model: z.string(), cloudConsent: z.boolean(), secureStorageAvailable: z.boolean(),
  profiles: z.object(Object.fromEntries(aiProviderSchema.options.map(id => [id, z.object({
    model: z.string(), keyConfigured: z.boolean(), connected: z.boolean(), checkedAt: z.number().nullable()
  }).strict()])) as Record<AIProviderId, z.ZodObject<{model:z.ZodString;keyConfigured:z.ZodBoolean;connected:z.ZodBoolean;checkedAt:z.ZodNullable<z.ZodNumber>}>>),
}).strict()
export type AIProviderView = z.infer<typeof aiProviderViewSchema>
export const aiConfigurationCommandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('view') }).strict(),
  z.object({ type: z.literal('enter-key'), provider: cloudProviderSchema }).strict(),
  z.object({ type: z.literal('remove-key'), provider: cloudProviderSchema }).strict(),
  z.object({ type: z.literal('open-key-page'), provider: cloudProviderSchema }).strict(),
  z.object({ type: z.literal('models'), provider: aiProviderSchema, cloudConsent: z.boolean().optional() }).strict(),
  z.object({ type: z.literal('test'), selection: aiSelectionSchema }).strict(),
  z.object({ type: z.literal('save'), selection: aiSelectionSchema }).strict()
])
export type AIConfigurationCommand = z.infer<typeof aiConfigurationCommandSchema>
export const aiConfigurationResultSchema = z.object({
  view: aiProviderViewSchema, message: z.string(), models: z.array(z.string()).optional(),
  modelSizes: z.record(z.string(), z.number().int().positive().safe()).optional(),
  draftKey: z.boolean().optional(), tested: z.boolean().optional()
}).strict()
export type AIConfigurationResult = z.infer<typeof aiConfigurationResultSchema>
export interface AIProviderApi { aiProvider(command: AIConfigurationCommand): Promise<AIConfigurationResult> }
export const aiProviderChannel = 'ai-provider:configuration'
