import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: { 'cloudflare:workers': fileURLToPath(new URL('./test/stubs/cloudflare-workers.ts', import.meta.url)) },
  },
  test: {
    include: ['test/**/*.test.ts'],
    // macOS keeps a ._ companion next to every file on an external drive. They are not tests.
    exclude: ['.worktrees/**', 'node_modules/**', '**/._*'],
  },
});
