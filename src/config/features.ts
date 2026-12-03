// Build-time switches for the redesign. Plain constants so a flag-off branch is dropped from the bundle.

/** DR3: true since SEO S5 (the list and area routes exist). The tiles are a nav of links; `ListsMenu` stays a null stub (no header menu). */
export const LIST_ROUTES_LIVE = true;

/** DR4: the header "Thursday email" button stays hidden until the newsletter exists (M5). */
export const SHOW_THURSDAY_EMAIL = false;

/** Sister-site links for the footer; `null` renders the name as plain text. */
export const SISTER_SITES: { lights: string | null; frights: string | null } = {
  lights: 'https://truckeelights.com/',
  frights: null,
};
