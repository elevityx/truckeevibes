import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  test: {
    environment: 'node',
    setupFiles: ['scripts/_tmp-setup.mjs'],
    include: [
      'src/**/*.test.ts',
      'src/**/*.dom.test.tsx',
      'ingest/**/*.test.ts',
      'scripts/**/*.test.{mjs,ts}',
      'functions/**/*.test.ts',
      'widget/**/*.test.ts',
      'workers/**/*.test.ts',
    ],
  },
});
