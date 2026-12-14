import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import './globals.css';
import { LanguageProvider } from '@/contexts/LanguageContext';
import { ClientLayout } from '@/components/layout/ClientLayout';

// The two typefaces of the screen redesign. Each defines a CSS variable on
// <html>. The UI face is the body's typeface (globals.css) and Tailwind's sans,
// so a screen that sets no typeface of its own uses it; the display face is
// used where a screen opts in through the font-display utility.
//
// Both files are upright Latin subsets of variable fonts, kept in the repository
// so the build fetches nothing. Each is declared as one face over the weight
// range its file carries; DESIGN.md says which weights screens use.
// The UI face is preloaded, since most pages draw their text in it. The
// display face is not: only some screens use it.
//
// Newsreader: newsreader-latin-opsz-normal.woff2 from
// @fontsource-variable/newsreader 5.3.0, with the wght (200-800) and opsz (6-72)
// axes. The browser picks the optical size from the font size.
// Licence: src/fonts/Newsreader-OFL.txt.
const displayFont = localFont({
  src: [{ path: '../fonts/newsreader-latin.woff2', weight: '200 800', style: 'normal' }],
  display: 'swap',
  preload: false,
  adjustFontFallback: 'Times New Roman',
  variable: '--font-display',
});

// Schibsted Grotesk: schibsted-grotesk-latin-wght-normal.woff2 from
// @fontsource-variable/schibsted-grotesk 5.3.0, with the wght (400-900) axis.
// Licence: src/fonts/SchibstedGrotesk-OFL.txt.
const uiFont = localFont({
  src: [{ path: '../fonts/schibsted-grotesk-latin.woff2', weight: '400 900', style: 'normal' }],
  display: 'swap',
  preload: true,
  variable: '--font-ui',
});

export const metadata: Metadata = {
  title: 'Noor - Your Money, Your Goal, Your Companions',
  description: 'Your money, your goals, your companions — simple, friendly financial guidance.',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'default',
    title: 'Noor',
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  themeColor: '#ffffff',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className={`${displayFont.variable} ${uiFont.variable}`}>
      <head>
        <meta name="mobile-web-app-capable" content="yes" />
      </head>
      <body className="antialiased">
        <LanguageProvider>
          <ClientLayout>
            {children}
          </ClientLayout>
        </LanguageProvider>
      </body>
    </html>
  );
}
