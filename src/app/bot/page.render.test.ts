import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import BotPage from './page';

const html = renderToStaticMarkup(createElement(BotPage));
const text = html.replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&#x27;/g, "'").replace(/&apos;/g, "'");

describe('bot page public copy', () => {
  for (const phrase of [
    'TruckeeVibesBot/1.0',
    'never log in',
    'CAPTCHA',
    'takedown@truckeevibes.com',
    'within 2 days',
    'Sites that block AI agents are never processed by an LLM',
    '6 seconds',
  ]) {
    it(`contains "${phrase}"`, () => expect(text).toContain(phrase));
  }

  it('does not claim we honor robots.txt on every source', () => {
    expect(text).not.toContain(
      'We honor robots.txt for our user agent and for the wildcard agent on every source our crawler reads.',
    );
  });

  it('does not mention robots.txt disallow as a stop reason for owner-decision bot sources', () => {
    expect(text).not.toContain('its robots.txt disallows us');
  });
});