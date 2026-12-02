import Script from 'next/script';
import { FRAGMENT_BOOT } from '@/lib/newsletter/fragmentBoot';

/** Puts the fragment boot script in the initial HTML before hydration (AC-N1-42). */
export default function NewsletterLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <Script id="nl-fragment-boot" strategy="beforeInteractive" dangerouslySetInnerHTML={{ __html: FRAGMENT_BOOT }} />
      {children}
    </>
  );
}