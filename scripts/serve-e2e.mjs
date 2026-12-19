import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const vite = resolve(root, 'node_modules/vite/bin/vite.js');
const out = resolve(root, '.local-data/pages-e2e');
const env = { ...process.env, VITE_API_MODE: 'mock', JUSTISM_MOCK_PREVIEW: '1', JUSTISM_MOCK_ADMIN_PASSWORD: '2468', VITE_SUPABASE_URL: '', VITE_SUPABASE_PUBLISHABLE_KEY: '' };
const build = spawnSync(process.execPath, [vite, 'build', '--outDir', out, '--emptyOutDir'], { cwd: root, env, stdio: 'inherit' });
if (build.status !== 0) process.exit(build.status ?? 1);

// Serve a relative-base production bundle at a project subpath, as Pages does.
const server = spawn(process.execPath, [vite, 'preview', '--host', '127.0.0.1', '--port', '4180', '--base', '/justism-test/', '--outDir', out], { cwd: root, env, stdio: 'inherit' });
server.on('exit', (code) => process.exit(code ?? 0));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.kill(signal));
