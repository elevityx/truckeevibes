// S1.8 registry + B3b AC-B3B-08
import { describe, expect, it } from 'vitest';
import { CATEGORY_MAPS } from '../core/categoryMaps';
import { adapters } from './index';

describe('adapter registry', () => {
  it('registers the M1 families, each with family, version and fetch', () => {
    for (const f of ['tribe', 'ics_chambermaster', 'ics_civicplus', 'ics_eventsmanager', 'html_finalsite', 'html_tahoedonner', 'wprest_crystalbay', 'curated_dates', 'rss_libcal']) {
      expect(adapters[f], f).toBeDefined();
      expect(adapters[f].family).toBe(f);
      expect(adapters[f].version).toMatch(/\S/);
      expect(typeof adapters[f].fetch).toBe('function');
    }
  });
  it('AC-B3B-08 registers html_squarespace and html_webflow; not alterta_events, parks_ca_cards or rec1_catalog', () => {
    expect(adapters.html_squarespace?.family).toBe('html_squarespace');
    expect(adapters.html_webflow?.family).toBe('html_webflow');
    expect(adapters.alterra_events).toBeUndefined();
    expect(adapters.parks_ca_cards).toBeUndefined();
    expect(adapters.rec1_catalog).toBeUndefined();
  });
  it('has no adapter for legacy squarespace, rss or html (A2)', () => {
    for (const f of ['squarespace', 'rss', 'html']) expect(adapters[f]).toBeUndefined();
  });
  it('has no scheduled adapter for rec1_catalog: TDRPD is read only on request by scripts/tdrpd-refresh.sh (Amendment K3)', () => {
    expect(adapters.rec1_catalog).toBeUndefined();
  });
  it('AC-LW-05 registers ics_proximity; plain ics stays unregistered', () => {
    expect(adapters.ics_proximity?.family).toBe('ics_proximity');
    expect(adapters.ics).toBeUndefined();
  });
});

describe('AC-B3B-08 CATEGORY_MAPS', () => {
  it('defines html_squarespace and html_webflow without members-only', () => {
    expect(CATEGORY_MAPS.html_squarespace).toBeDefined();
    expect(CATEGORY_MAPS.html_webflow).toBeDefined();
    expect(CATEGORY_MAPS.html_webflow.nordic).toBe('sports');
    expect(CATEGORY_MAPS.html_webflow.biathlon).toBe('sports');
    expect(CATEGORY_MAPS.html_webflow.alpine).toBe('sports');
    expect(CATEGORY_MAPS.html_webflow.snowboard).toBe('sports');
    for (const [f, m] of Object.entries(CATEGORY_MAPS)) expect(Object.values(m).includes('members-only'), f).toBe(false);
  });
  it('AC-LW-05 defines ics_proximity without members-only', () => {
    expect(CATEGORY_MAPS.ics_proximity).toBeDefined();
    expect(Object.values(CATEGORY_MAPS.ics_proximity).includes('members-only')).toBe(false);
  });
});