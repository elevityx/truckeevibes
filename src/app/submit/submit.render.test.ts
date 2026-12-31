import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/components/submit/SubmitApp', () => ({
  default: () => createElement('motion-p', null, 'Intake form'),
}));

vi.mock('react', async () => {
  const r = await vi.importActual<typeof import('react')>('react');
  return { ...r, Suspense: ({ children }: { children: React.ReactNode }) => children };
});

import SubmitPage from './page';

describe('/submit/ shell', () => {
  it('renders hero copy and main landmark', () => {
    const html = renderToStaticMarkup(createElement(SubmitPage));
    expect(html).toContain('href="/submit/"');
    expect(html).toContain('<main');
    expect(html).toContain('Intake form');
  });
});