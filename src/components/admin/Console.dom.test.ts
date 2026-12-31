// @vitest-environment happy-dom
// AC-SV2-35 (Spec_Sources_V2 §10 DOM tests) and AC-NA-40 (Spec_Newsletter_Admin §2.4): the console has five tabs
// (tab-queue, tab-sources, tab-jobs, tab-newsletter). Jobs stays mounted with the others; the active prop tells
// SourcesTab, JobsTab and NewsletterTab which one is showing. The five tabs are stubs that render their props.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/link', () => ({ default: (p: { href: string; children?: unknown }) => createElement('a', { href: p.href }, p.children as never) }));
vi.mock('./QueueTab', () => ({ default: () => createElement('div', { 'data-stub': 'queue' }, 'queue stub') }));
vi.mock('./SourcesTab', () => ({
  default: (p: { active?: boolean }) => createElement('div', { 'data-stub': 'sources' }, `sources active=${String(p.active)}`),
}));
vi.mock('./JobsTab', () => ({
  default: (p: { active?: boolean }) => createElement('div', { 'data-stub': 'jobs' }, `jobs active=${String(p.active)}`),
}));
vi.mock('./NewsletterTab', () => ({
  default: (p: { active?: boolean }) => createElement('div', { 'data-stub': 'newsletter' }, `newsletter active=${String(p.active)}`),
}));

import Console from './Console';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let box: HTMLElement;
async function mount() {
  box = document.createElement('div');
  document.body.appendChild(box);
  root = createRoot(box);
  await act(async () => { root!.render(createElement(Console, { onForbidden: () => {}, onSignOut: () => {} })); });
}
const stub = (k: string) => box.querySelector(`[data-stub="${k}"]`)?.textContent ?? null;
afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = null;
  box?.remove();
});

describe('AC-SV2-35 Console: the Jobs tab', () => {
  it('has five tabs, all panels mounted; Jobs and Newsletter start inactive', async () => {
    await mount();
    const tabs = [...box.querySelectorAll('[role="tab"]')];
    expect(tabs.map((t) => t.id)).toEqual(['tab-queue', 'tab-submissions', 'tab-sources', 'tab-jobs', 'tab-newsletter']);
    const jobsTab = box.querySelector('#tab-jobs')!;
    expect(jobsTab.textContent).toBe('Jobs');
    expect(jobsTab.getAttribute('aria-controls')).toBe('pane-jobs');
    expect(jobsTab.getAttribute('aria-selected')).toBe('false');
    const pane = box.querySelector<HTMLElement>('#pane-jobs');
    expect(pane, 'pane-jobs').not.toBeNull();
    expect(pane!.getAttribute('role')).toBe('tabpanel');
    expect(pane!.getAttribute('aria-labelledby')).toBe('tab-jobs');
    expect(pane!.hidden).toBe(true);
    expect(stub('jobs')).toBe('jobs active=false');
    expect(stub('sources')).toBe('sources active=false');
    expect(stub('queue')).toBe('queue stub');
    const nlTab = box.querySelector('#tab-newsletter')!;
    expect(nlTab.textContent).toBe('Newsletter');
    expect(nlTab.getAttribute('aria-controls')).toBe('pane-newsletter');
    expect(nlTab.getAttribute('aria-selected')).toBe('false');
    const nlPane = box.querySelector<HTMLElement>('#pane-newsletter');
    expect(nlPane, 'pane-newsletter').not.toBeNull();
    expect(nlPane!.getAttribute('role')).toBe('tabpanel');
    expect(nlPane!.getAttribute('aria-labelledby')).toBe('tab-newsletter');
    expect(nlPane!.hidden).toBe(true);
    expect(stub('newsletter')).toBe('newsletter active=false');
  });

  it('clicking Jobs selects it, shows pane-jobs, and passes active true to Jobs and false to Sources', async () => {
    await mount();
    const jb = box.querySelector<HTMLButtonElement>('#tab-jobs');
    expect(jb, 'tab-jobs button').not.toBeNull();
    await act(async () => { jb!.click(); });
    expect(box.querySelector('#tab-jobs')!.getAttribute('aria-selected')).toBe('true');
    expect(box.querySelector('#tab-queue')!.getAttribute('aria-selected')).toBe('false');
    expect(box.querySelector<HTMLElement>('#pane-jobs')!.hidden).toBe(false);
    expect(box.querySelector<HTMLElement>('#pane-queue')!.hidden).toBe(true);
    expect(box.querySelector<HTMLElement>('#pane-sources')!.hidden).toBe(true);
    expect(stub('jobs')).toBe('jobs active=true');
    expect(stub('sources')).toBe('sources active=false');
    expect(stub('newsletter')).toBe('newsletter active=false');
    expect(box.querySelector<HTMLElement>('#pane-newsletter')!.hidden).toBe(true);

    await act(async () => { box.querySelector<HTMLButtonElement>('#tab-sources')!.click(); });
    expect(stub('jobs')).toBe('jobs active=false');
    expect(stub('sources')).toBe('sources active=true');
    expect(stub('newsletter')).toBe('newsletter active=false');
    expect(box.querySelector('[data-stub="jobs"]'), 'Jobs stays mounted').not.toBeNull();
    expect(box.querySelector('[data-stub="newsletter"]'), 'Newsletter stays mounted').not.toBeNull();
  });

  it('clicking Newsletter shows pane-newsletter and passes active true, false to Sources and Jobs', async () => {
    await mount();
    const nl = box.querySelector<HTMLButtonElement>('#tab-newsletter');
    expect(nl, 'tab-newsletter button').not.toBeNull();
    await act(async () => { nl!.click(); });
    expect(box.querySelector('#tab-newsletter')!.getAttribute('aria-selected')).toBe('true');
    expect(box.querySelector('#tab-jobs')!.getAttribute('aria-selected')).toBe('false');
    expect(box.querySelector('#tab-sources')!.getAttribute('aria-selected')).toBe('false');
    expect(box.querySelector<HTMLElement>('#pane-newsletter')!.hidden).toBe(false);
    expect(box.querySelector<HTMLElement>('#pane-jobs')!.hidden).toBe(true);
    expect(box.querySelector<HTMLElement>('#pane-sources')!.hidden).toBe(true);
    expect(stub('newsletter')).toBe('newsletter active=true');
    expect(stub('sources')).toBe('sources active=false');
    expect(stub('jobs')).toBe('jobs active=false');
  });
});

describe('Back-office sidebar', () => {
  it('keeps navigation in the sidebar and the same panels in the workspace', async () => {
    await mount();
    const sidebar = box.querySelector('aside')!;
    const workspace = box.querySelector('main')!;
    const menu = sidebar.querySelector<HTMLButtonElement>('[aria-expanded]')!;
    const queue = workspace.querySelector('#pane-queue');
    expect(sidebar.querySelectorAll('[role="tab"]')).toHaveLength(5);
    expect(workspace.querySelectorAll('[role="tabpanel"]')).toHaveLength(5);
    expect(menu.getAttribute('aria-expanded')).toBe('false');
    await act(async () => { menu.click(); });
    expect(menu.getAttribute('aria-expanded')).toBe('true');
    await act(async () => { sidebar.querySelector<HTMLButtonElement>('#tab-jobs')!.click(); });
    expect(menu.getAttribute('aria-expanded')).toBe('false');
    expect(workspace.querySelector('[role="tabpanel"]:not([hidden])')?.id).toBe('pane-jobs');
    expect(workspace.querySelector('#pane-queue')).toBe(queue);
  });

  it('supports keyboard navigation through the vertical menu', async () => {
    await mount();
    const key = async (id: string, value: string) => {
      await act(async () => {
        box.querySelector(id)!.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true }));
      });
    };
    await key('#tab-queue', 'End');
    expect(document.activeElement?.id).toBe('tab-newsletter');
    expect(box.querySelector('[role="tab"][tabindex="0"]')?.id).toBe('tab-newsletter');
    await key('#tab-newsletter', 'ArrowDown');
    expect(document.activeElement?.id).toBe('tab-queue');
    expect(box.querySelector('[role="tabpanel"]:not([hidden])')?.id).toBe('pane-queue');
  });
});
