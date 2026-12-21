import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
import { mockApi } from './server/mock-api';

export default defineConfig(({ mode, command }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const publicKey = env.VITE_SUPABASE_PUBLISHABLE_KEY;
  if (command === 'build' && publicKey) {
    let isPublic = publicKey.startsWith('sb_publishable_');
    if (!isPublic) {
      try { isPublic = JSON.parse(Buffer.from(publicKey.split('.')[1], 'base64url').toString()).role === 'anon'; }
      catch { isPublic = false; }
    }
    if (!isPublic) throw new Error('VITE_SUPABASE_PUBLISHABLE_KEY must be a publishable or legacy anon key.');
  }
  return {
    base: './',
    appType: 'mpa',
    plugins: [react(), mockApi(env.JUSTISM_MOCK_PREVIEW === '1', env.JUSTISM_MOCK_ADMIN_PASSWORD)],
    server: { strictPort: true },
    preview: { strictPort: true },
    build: {
      target: ['es2022', 'safari16'],
      rollupOptions: {
        input: {
          home: resolve('index.html'),
          booth: resolve('booth/index.html'),
          lookup: resolve('lookup/index.html'),
          admin: resolve('admin/index.html'),
        },
      },
    },
    worker: { format: 'es' },
  };
});
