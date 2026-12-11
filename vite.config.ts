import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// vite.config.ts
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: '127.0.0.1',
    port: 5180,
    strictPort: true,
    // Local dev: `npm run fire:server` serves the fire counter.
    proxy: { '/fire': 'http://127.0.0.1:8789' },
  },
})
