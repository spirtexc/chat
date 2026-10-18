import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    // Keep the UI reachable only from this machine; Tailscale Serve proxies to loopback.
    host: '127.0.0.1',
    allowedHosts: ['spi.tail380dbe.ts.net'],
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3000',
        changeOrigin: true,
      },
      '/socket.io': {
        target: 'http://127.0.0.1:3000',
        ws: true,
      }
    }
  }
})
