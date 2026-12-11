// 24/7 mode: bundles the headless web server (core + API + web panel backend) into one Node file.
// `npm run server:build` → out/server/blockpilot-server.cjs + out/server/renderer (the UI).
import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'

const pkg = JSON.parse(readFileSync(resolve(__dirname, 'package.json'), 'utf8')) as { version: string }

export default defineConfig({
  envPrefix: 'MAIN_VITE_',
  resolve: { alias: { '@shared': resolve(__dirname, 'src/shared') } },
  define: { __BP_VERSION__: JSON.stringify(pkg.version) },
  // ssh2 (VPS wizard) is desktop-only and has optional native parts: never bundled into the web server
  ssr: { noExternal: true, external: ['ssh2'], target: 'node' },
  build: {
    ssr: resolve(__dirname, 'src/headless/main.ts'),
    outDir: resolve(__dirname, 'out/server'),
    emptyOutDir: false,
    target: 'node20',
    minify: false,
    rollupOptions: { output: { format: 'cjs', entryFileNames: 'blockpilot-server.cjs', inlineDynamicImports: true } }
  }
})
