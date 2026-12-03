import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  { rules: { 'react/no-danger': 'error' } },
  // The site links with plain <a> on purpose (static export, server-only shell, no client router). SEO S5's root dynamic route
  // `src/app/[list]/` makes this rule read every "/x/" literal as a page link, so it is off.
  { rules: { '@next/next/no-html-link-for-pages': 'off' } },
  { files: ['src/lib/seo/JsonLd.tsx'], rules: { 'react/no-danger': 'off' } },
  globalIgnores(['out/**', 'out-*/**', '.next/**', 'supabase/**', 'next-env.d.ts']),
]);
