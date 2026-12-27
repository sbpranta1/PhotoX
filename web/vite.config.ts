import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

declare const process: { env: Record<string, string | undefined> }

// In dev, Vite serves the UI on :5173 and proxies the API to the Bun server.
// In production the Bun server serves web/dist itself, so everything is same-origin.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: { '/api': { target: process.env.PHOTOX_API ?? 'http://127.0.0.1:8787', changeOrigin: false } },
    // src/lib/editmath.ts re-exports server/src/media/editmath.ts so the preview and the
    // saved render run the same pixel maths from one file. Only that one directory is
    // opened up: '..' would have served the whole repo, server/.env included.
    // Relative entries are resolved against the project root.
    fs: { allow: ['.', '../server/src/media'] },
  },
  build: { outDir: 'dist', sourcemap: false, chunkSizeWarningLimit: 900 },
})
