import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { diarizationRuntime, type Runtime } from './worker'

export const offlineTurnsSchema = z.array(z.object({ startMs: z.number().int().nonnegative(),
  endMs: z.number().int().positive(), speaker: z.number().int().min(0).max(100),
  embedding: z.array(z.number().finite()).min(16).max(1024).optional()
}).refine(t => t.endMs > t.startMs)).max(20000)
export type OfflineTurn = z.infer<typeof offlineTurnsSchema>[number]
export function segmentationModel(root: string, resources?: string): string | undefined {
  return [process.env.VINXA_DIARIZATION_SEGMENTATION, resources && join(resources, 'diarization', 'segmentation.onnx'),
    join(process.env.LOCALAPPDATA ?? root, 'Vinxa', 'diarization', 'segmentation.onnx')]
    .find((path): path is string => !!path && existsSync(path))
}
export function offlineRuntime(root: string, resources?: string): Runtime {
  const runtime = diarizationRuntime(root, resources), segmentation = segmentationModel(root, resources)
  if (!segmentation) throw new Error('Download Speaker diarization in Settings → Local model library, then retry.')
  const packaged = !runtime.args.length
  return { ...runtime, cwd: packaged ? runtime.cwd : root,
    args: packaged ? ['--cluster'] : ['-u', '-m', 'sidecar.diarize'],
    env: { ...runtime.env, VINXA_DIARIZATION_SEGMENTATION: segmentation,
      VINXA_DIARIZATION_EMBEDDING: runtime.env.VINXA_LIVE_DIARIZATION_MODEL, VINXA_DIARIZATION_CENTROIDS: '1' } }
}
export async function runOfflineDiarization(runtime: Runtime, wav: string, signal?: AbortSignal): Promise<OfflineTurn[]> {
  signal?.throwIfAborted()
  const output = await new Promise<string>((resolve, reject) => {
    execFile(runtime.command, runtime.args, { cwd: runtime.cwd, windowsHide: true, signal,
      timeout: 60 * 60_000, maxBuffer: 8 * 1024 * 1024, env: { ...runtime.env, VINXA_DIARIZATION_WAV: wav } },
    (error, stdout) => error ? reject(new Error(signal?.aborted ? 'Speaker analysis cancelled.' :
      'Local speaker analysis failed. Check installed speaker models and the one-hour audio limit; existing labels were retained.')) : resolve(stdout))
  })
  signal?.throwIfAborted()
  return offlineTurnsSchema.parse(JSON.parse(output))
}
