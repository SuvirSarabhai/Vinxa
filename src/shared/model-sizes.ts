/** Approximate Systran converted-repository download sizes (decimal bytes).
 * https://huggingface.co/Systran/faster-whisper-{model}/tree/main
 * Checked 2026-12-04. Estimates include model data, not runtime RAM or cache overhead.
 */
export const speechModelDownloadBytes: Record<string, number> = {
  'tiny.en': 78_100_000, 'base.en': 148_000_000, base: 148_000_000,
  small: 486_000_000, medium: 1_530_000_000, 'large-v3': 3_090_000_000
}

export function formatModelSize(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes <= 0) return 'Size unavailable'
  if (bytes >= 1_000_000_000) return `${Number((bytes / 1_000_000_000).toFixed(2))} GB`
  return `${Number((bytes / 1_000_000).toFixed(1))} MB`
}

export function speechModelSize(model: string): string {
  const bytes = speechModelDownloadBytes[model]
  return bytes ? `Approx. ${formatModelSize(bytes)} download` : 'Download size unavailable'
}
