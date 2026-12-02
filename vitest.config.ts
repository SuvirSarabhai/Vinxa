import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'node',
    setupFiles: ['./src/test/setup-env.ts'],
    unstubEnvs: true,
    include: ['src/**/*.test.ts']
  }
})

