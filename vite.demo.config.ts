// Standalone browser build of the UI with an in-memory mock backend.
// `npm run demo` — open the panel in a browser without Electron (for design work / previews).
import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  root: resolve(__dirname, 'src/renderer'),
  base: './',
  resolve: {
    alias: {
      '@shared': resolve(__dirname, 'src/shared'),
      '@renderer': resolve(__dirname, 'src/renderer/src')
    }
  },
  plugins: [react(), tailwindcss()],
  build: { outDir: resolve(__dirname, 'out/demo'), emptyOutDir: true }
})
