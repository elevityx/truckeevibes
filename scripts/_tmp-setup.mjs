// Vitest setup file: remove tracked temp dirs after each test file (workers may be killed without an exit event).
import { afterAll } from 'vitest';
import { cleanupPrivateTmp } from '../ingest/tools/privateTmp';
import { cleanupTmp } from './_tmp.mjs';

afterAll(() => {
  cleanupTmp();
  cleanupPrivateTmp();
});
