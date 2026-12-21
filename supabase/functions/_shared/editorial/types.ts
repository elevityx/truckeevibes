// Dated editorial weekly editions (authored JSON beside this module).

export const EDITORIAL_SECTION_LABELS = ['Community', 'Kids', 'Adult', '21+', 'Food', 'Music'] as const;
export type EditorialSectionLabel = (typeof EDITORIAL_SECTION_LABELS)[number];

export type EditorialSection = {
  label: EditorialSectionLabel;
  slug: string;
  title: string;
  when: string;
  place: string;
  body: string[];
  linkLabel: string;
  aside?: string;
};

export type EditorialEdition = {
  subject: string;
  headline: string;
  intro: string;
  signoff: string;
  sections: EditorialSection[];
};