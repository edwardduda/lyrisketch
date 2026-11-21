import { fileURLToPath, URL } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig(({ command, mode }) => ({
  plugins: [react()],
  resolve: {
    alias: command === 'build' && mode !== 'ios' ? [{
      find: /^\.\.\/native\/workspace$/,
      replacement: fileURLToPath(new URL('./src/native/workspace.web.ts', import.meta.url)),
    }] : [],
  },
  server: {
    port: 5173,
    proxy: { '/api': 'http://127.0.0.1:8000' },
  },
}))
