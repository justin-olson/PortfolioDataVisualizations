import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The API runs separately (backend/, uvicorn on :8000). In development Vite
// proxies /api to it, so the browser talks to one origin and no CORS is needed.
const api = process.env.PRE_API_URL || 'http://127.0.0.1:8000';

export default defineConfig({
  plugins: [react()],
  server: { proxy: { '/api': api } },
  preview: { proxy: { '/api': api } },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.js'],
  },
});
