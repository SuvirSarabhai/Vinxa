import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'

export default defineConfig({
  main: { plugins: [externalizeDepsPlugin()] },
  preload: { build: { externalizeDeps: false } },
  renderer: {
    optimizeDeps: { include: ['zod'] },
    build: { rollupOptions: { input: {
      index: resolve('src/renderer/index.html'),
      capture: resolve('src/renderer/capture/index.html')
    } } },
    plugins: [
      react(),
      {
        name:'production-csp',apply:'build',
        transformIndexHtml(html){return html.replace("connect-src 'self' ws://localhost:* ws://127.0.0.1:*;","connect-src 'none';")}
      },
      {
        name: 'development-csp',
        apply: 'serve',
        transformIndexHtml(html) {
          return html.replace(
            "script-src 'self'; style-src 'self';",
            "script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline';"
          )
        }
      }
    ]
  }
})

