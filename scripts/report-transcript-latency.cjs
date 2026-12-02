// Read existing opt-in numeric diagnostics. Never starts capture or a model.
const { readdirSync, readFileSync } = require('node:fs')
const { join, resolve } = require('node:path')

const directory = process.argv[2]
if (!directory) {
  console.error('Usage: node scripts/report-transcript-latency.cjs <diagnostics-directory>')
  process.exitCode = 1
} else {
  try {
    const root = resolve(directory)
    const names = readdirSync(root)
    const skippedFiles = []
    const pendingFiles = names.filter(name => /^(electron|sidecar)-.*\.tmp$/.test(name))
    const loadReports = pattern => names.filter(name => pattern.test(name)).flatMap(name => {
      try {
        const raw = readFileSync(join(root, name), 'utf8').replace(/^\uFEFF/, '')
        if (!raw.trim()) throw new Error('Empty file; writing may not have completed')
        const report = JSON.parse(raw)
        if (!report || typeof report !== 'object' || !Array.isArray(report.events) ||
            !report.events.every(row => row && typeof row === 'object' && !Array.isArray(row))) {
          throw new Error('Invalid diagnostic report structure')
        }
        return [report]
      } catch (error) {
        skippedFiles.push({ file: name, reason: error instanceof SyntaxError
          ? 'Incomplete or invalid JSON; writing may have been interrupted' : error.message })
        return []
      }
    })
    const reports = loadReports(/^electron-.*\.json$/)
    const events = reports.flatMap(report => report.events ?? [])
    const workerReports = loadReports(/^sidecar-.*\.json$/)
    const workerEvents = workerReports.flatMap(report => report.events ?? [])
    const distribution = values => {
      const sorted = values.filter(Number.isFinite).sort((a, b) => a - b)
      if (!sorted.length) return null
      return { count: sorted.length, medianMs: Math.round(sorted[Math.ceil(sorted.length * 0.5) - 1]),
        p95Ms: Math.round(sorted[Math.ceil(sorted.length * 0.95) - 1]),
        maximumMs: Math.round(sorted.at(-1)), over3000Ms: sorted.filter(value => value > 3000).length }
    }
    const sources = Object.fromEntries(['mic', 'system'].map(source => {
      const rows = events.filter(row => row.source === source && row.stage === 'transcript_received')
      const previews = rows.filter(row => row.final === 0)
      const workerRows = workerEvents.filter(row => row.source === source)
      return [source, {
        provisionalSegmentEndToMainReceipt: distribution(previews.map(row => row.wordAgeMs)),
        provisionalSegmentStartToMainReceipt: distribution(previews.map(row => row.segmentStartAgeMs)),
        inference: distribution(rows.map(row => row.inferenceMs)),
        captureEndToInference: distribution(rows.map(row => row.captureToInferenceMs)),
        inferenceEndToMainReceipt: distribution(rows.map(row => row.inferenceToReceiptMs)),
        captureFrameAgeAtMain: distribution(events.filter(row => row.source === source &&
          row.stage === 'capture_ipc_received').map(row => row.frameAgeMs)),
        workerQueueWait: distribution(workerRows.filter(row => row.stage === 'inference_start').map(row => row.queue_wait_ms)),
        workerInferenceWall: distribution(workerRows.filter(row => row.stage === 'inference_complete').map(row => row.wall_ms)),
        workerEncoder: distribution(workerRows.filter(row => row.stage === 'inference_complete').map(row => row.encoder_ms)),
        workerDecoder: distribution(workerRows.filter(row => row.stage === 'inference_complete').map(row => row.decoder_ms)),
        workerAlignment: distribution(workerRows.filter(row => row.stage === 'inference_complete').map(row => row.alignment_ms)),
        workerEncoderContext: distribution(workerRows.filter(row => row.stage === 'inference_complete').map(row =>
          Number.isFinite(row.encoder_frames) ? row.encoder_frames * 10 : undefined)),
        workerAudioWindow: distribution(workerRows.filter(row => row.stage === 'inference_start').map(row => row.window_ms)),
        finalSnapshotsSpilled: workerReports.length ? workerReports.reduce((sum, report) =>
          sum + (report.counters?.[source]?.queue_spilled_count ?? 0), 0) : null,
        finalsReusingPreview: workerReports.length ? workerReports.reduce((sum, report) =>
          sum + (report.counters?.[source]?.final_reused_completed_preview_count ?? 0), 0) : null,
        backlogPreviewsProcessed: workerReports.length ? workerReports.reduce((sum, report) =>
          sum + (report.counters?.[source]?.queue_preview_dequeued_count ?? 0), 0) : null,
        filteredSegments: workerReports.length ? workerRows.filter(row => row.stage === 'inference_complete').reduce((sum, row) =>
          sum + (row.segments_filtered ?? 0), 0) : null
      }]
    }))
    const previewCount = Object.values(sources).reduce((sum, value) =>
      sum + (value.provisionalSegmentEndToMainReceipt?.count ?? 0), 0)
    const incomplete = skippedFiles.length > 0 || pendingFiles.length > 0 || !reports.length || !workerReports.length
    console.log(JSON.stringify({ directory: root, files: reports.length, workerFiles: workerReports.length,
      dataStatus: incomplete ? 'INCOMPLETE' : 'READABLE FILES', skippedFiles, pendingFiles, sources,
      omittedDiagnosticRows: reports.reduce((sum, report) => sum + (report.omittedDiagnosticRows ?? 0), 0),
      omittedWorkerDiagnosticRows: workerReports.reduce((sum, report) => sum + (report.omitted_diagnostic_rows ?? 0), 0),
      strictThreeSecondTarget: 'NOT VERIFIED',
      measurement: 'Main-process receipt, model-aligned segment timestamps; not first appearance of each word or screen paint. Corrections can revisit old text. Missing/filtered words are not measured.',
      next: incomplete ? 'Stop recording and Quit Vinxa from the tray, then retry. If files remain incomplete, keep them and collect a new run in a fresh diagnostics directory. Shown statistics exclude unreadable files.' :
        previewCount ? 'Check every source and screen-record a timed real call. These proxies do not certify a strict deadline.' :
        'No provisional samples. Record with diagnostics enabled, Stop, then Quit from the tray before reporting.'
    }, null, 2))
    if (incomplete) process.exitCode = 2
    else if (!previewCount) process.exitCode = 1
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
