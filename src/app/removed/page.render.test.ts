import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import RemovedPage, { metadata } from './page';

const html = renderToStaticMarkup(createElement(RemovedPage));
const text = html.replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&#x27;/g, "'").replace(/&apos;/g, "'");

describe('removed page (#216)', () => {
  it('exports noindex metadata', () => {
    expect(metadata).toMatchObject({ robots: { index: false, follow: true } });
    expect(metadata).toMatchObject({ title: { absolute: 'Listing removed | TruckeeVibes' } });
  });

  it('has the listing-removed copy and links', () => {
    expect(text).toContain('This listing is no longer on Truckee Vibes.');
    expect(html).toContain('href="/"');
    expect(html).toContain('href="/bot/"');
  });
});