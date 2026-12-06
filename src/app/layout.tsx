import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import { siteFontVariables } from './fonts/site';
import './globals.css';

// The wordmark only: Bricolage ExtraBold at width 90 / optical size 96 (the approved mockup's setting), subset to the letters of
// "TruckeeVibes" (about 1 KB). Everything else in the display face comes from ./fonts/site.ts. OFL: see scripts/og/fonts.
const wordmark = localFont({ src: './fonts/BricolageWordmark.woff2', weight: '800', variable: '--font-wordmark', display: 'swap' });
// List-index counts only: Bricolage SemiBold at width 75 / optical size 24, digits 0-9 with tabular figures (about 2 KB).
// Built by scripts/make-count-font.sh from the pinned OFL source. OFL: see scripts/og/fonts.
const count = localFont({ src: './fonts/BricolageCount.woff2', weight: '600', variable: '--font-count', display: 'swap', preload: true });

const TITLE = 'Events in Truckee & North Lake Tahoe | TruckeeVibes';
const DESCRIPTION = "Things to do in Truckee and North Lake Tahoe today, tonight and this weekend: live music, art, kids' events, outdoors, food and drink. Free, no account.";

export const metadata: Metadata = {
  metadataBase: new URL('https://truckeevibes.com'),
  title: TITLE,
  description: DESCRIPTION,
  icons: {
    icon: [
      { url: '/favicon.svg', type: 'image/svg+xml' },
      { url: '/favicon-32.png', sizes: '32x32' },
      { url: '/favicon-16.png', sizes: '16x16' },
    ],
    apple: '/apple-touch-icon.png',
  },
  manifest: '/site.webmanifest',
};

export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#f3f2ee' },
    { media: '(prefers-color-scheme: dark)', color: '#0e1a2b' },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${siteFontVariables} ${wordmark.variable} ${count.variable}`}>
      <body>{children}</body>
    </html>
  );
}
