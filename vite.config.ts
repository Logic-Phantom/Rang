import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// 프런트는 dist/client 로 빌드하고 Worker(Static Assets)가 서빙한다. 개발 중 /api 와 MCP 경로는 wrangler dev(8787)로 넘긴다.
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@shared': fileURLToPath(new URL('./shared', import.meta.url)),
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  build: {
    outDir: 'dist/client',
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022',
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: Object.fromEntries(['/api', '/mcp', '/authorize', '/oauth', '/.well-known/oauth'].map((p) => [p, { target: 'http://127.0.0.1:8787', changeOrigin: false }])),
  },
});
