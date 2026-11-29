import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig(({ mode }) => {
  const demo = mode === 'demo' || process.env.VITE_DEMO === '1';
  return {
    // The demo is served from a sub-path (GitHub Pages), so it uses relative asset URLs.
    base: demo ? './' : '/',
    plugins: [react(), tailwindcss()],
    define: { 'import.meta.env.VITE_DEMO': JSON.stringify(demo ? '1' : '0') },
    server: {
      port: 5173,
      proxy: { '/api': { target: process.env.API_URL ?? 'http://localhost:4000', changeOrigin: true } },
    },
    build: {
      target: 'es2022',
      sourcemap: !demo,
      ...(demo ? { outDir: 'dist-demo' } : {}),
    },
  };
});
