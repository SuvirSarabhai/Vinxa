import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'node',
    // Audio/SQLite suites and cold module transforms contend heavily on small
    // Windows laptops. Bound worker concurrency; these are runner deadlines,
    // independent of the production capture/IPC/heartbeat watchdogs.
    maxWorkers: 2,
    testTimeout: 30_000,
    hookTimeout: 30_000,
    setupFiles: ['./src/test/setup-env.ts'],
    unstubEnvs: true,
    include: ['src/**/*.test.ts']
  }
})

