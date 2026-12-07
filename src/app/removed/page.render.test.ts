import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import RemovedPage from './page';

const html = renderToStaticMarkup(createElement(RemovedPage));
const text = html.replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&#x27;/g, "'").replace(/&apos;/g, "'");

describe('removed page (#216)', () => {
  it('has noindex and the listing-removed copy', () => {
    expect(html).toMatch(/name="robots" content="noindex, follow"/);
    expect(text).toContain('This listing is no longer on Truckee Vibes.');
    expect(html).toContain('href="/"');
    expect(html).toContain('href="/bot/"');
  });
});