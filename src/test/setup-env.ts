// Runs before test modules (including import-time diagnostic singletons).
// Tests must explicitly choose app settings instead of inheriting a developer's
// live-recording configuration or writing into their diagnostic directory.
// This modifies only the test worker, never the launching PowerShell session.
for (const name of Object.keys(process.env)) {
  const key = name.toUpperCase()
  // Keep the explicit opt-in for real sidecar tests; their fixtures select the
  // reference model/runtime. Ordinary tests never enable model inference.
  if ((key.startsWith('VINXA_') && key !== 'VINXA_RUN_SIDECAR_SMOKE') || key === 'ELECTRON_RENDERER_URL') {
    delete process.env[name]
  }
}
