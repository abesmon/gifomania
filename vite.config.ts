import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'

export default defineConfig({
  plugins: [react()],
  build: { license: { fileName: 'licenses.txt' } },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: { '/api': { target: 'http://127.0.0.1:3001', changeOrigin: false } },
    fs: {
      deny: [
        '.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/*.sqlite*', '**/setup-code', '**/*.tar.gz',
        resolve(process.env.DATA_DIR || 'data') + '/**',
      ],
    },
  },
})
