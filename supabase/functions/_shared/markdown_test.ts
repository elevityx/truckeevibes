// AC-M2a-03: closed Markdown renderer for daily email bodies.
import { assert, assertEquals, assertFalse, assertStringIncludes } from '@std/assert';
import { DAILY_ALLOW, renderMd } from './markdown.ts';

const md = (s: string) => renderMd(s, DAILY_ALLOW);

Deno.test('AC-M2a-03 script tags are escaped in html', () => {
  const { html, text } = md('# Hi\n<script>alert(1)</script>\n- item');
  assertStringIncludes(html, '&lt;script&gt;');
  assertFalse(html.includes('<script'));
  assertStringIncludes(text, '<script>');
});

Deno.test('AC-M2a-03 allowlisted https URLs become links in html', () => {
  const body = [
    'https://truckeevibes.com/kids/',
    'https://github.com/orgs/elevityx/projects/3',
    'https://github.com/elevityx/truckeevibes/pull/1',
    'https://claude.ai/chat/abc',
  ].join('\n');
  const { html } = md(body);
  assertStringIncludes(html, '<a href="https://truckeevibes.com/kids/">');
  assertStringIncludes(html, '<a href="https://github.com/orgs/elevityx/projects/3">');
  assertStringIncludes(html, '<a href="https://github.com/elevityx/truckeevibes/pull/1">');
  assertStringIncludes(html, '<a href="https://claude.ai/chat/abc">');
});

Deno.test('AC-M2a-03 disallowed URLs are defanged, not linked, in html', () => {
  const lines = [
    'https://example.com/',
    'http://truckeevibes.com/',
    'https://github.com/elevityx/truckeevibes-other',
    'https://github.com/orgs/elevityx/projects/30',
    'javascript:alert(1)',
    '[t](https://truckeevibes.com/)',
  ];
  const { html, text } = md(lines.join('\n'));
  assertFalse(html.includes('<a href'));
  assertStringIncludes(html, 'example[.]com/');
  assertStringIncludes(text, 'example[.]com/');
  assertStringIncludes(html, '[t](https://truckeevibes.com/)');
});

Deno.test('AC-M2a-03 headings bullets and bold', () => {
  const { html, text } = md('# One\n## Two\n### Three\n- a\n  - nested\n\n**bold** word');
  assertStringIncludes(html, '<h1>');
  assertStringIncludes(html, '<h2>');
  assertStringIncludes(html, '<h3>');
  assertStringIncludes(html, '<ul>');
  assertStringIncludes(html, '<strong>bold</strong>');
  assertStringIncludes(text, 'bold');
  assertFalse(text.includes('**'));
});

Deno.test('AC-M2a-08 userinfo, ports and backslash hosts are not links', () => {
  const lines = [
    'https://truckeevibes.com\\@evil.com/',
    'https://u:p@truckeevibes.com/',
    'https://truckeevibes.com:8443/',
  ];
  const { html } = md(lines.join('\n'));
  assertFalse(html.includes('<a href'));
});

Deno.test('AC-M2a-08 trailing punctuation stays outside the link', () => {
  const { html } = md('(see https://github.com/elevityx/truckeevibes/pull/5).');
  assertStringIncludes(html, '<a href="https://github.com/elevityx/truckeevibes/pull/5">');
  assertFalse(html.includes('/pull/5)'));
  assertStringIncludes(html, ').</p>');
});

Deno.test('AC-M2a-08 disallowed URL is defanged in html and text', () => {
  const { html, text } = md('bad https://evil.example/x tail');
  assertFalse(html.includes('<a href'));
  assertStringIncludes(html, 'evil[.]example/x');
  assertStringIncludes(text, 'evil[.]example/x');
  assertFalse(text.includes('https://evil.example'));
});