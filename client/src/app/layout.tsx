/**
 * src/app/layout.tsx
 * ------------------
 * Root layout for the Next.js App Router.
 * Wraps every page with <html>, <body>, global CSS, metadata, and the
 * Inter/JetBrains Mono webfonts. A tiny inline script applies the stored
 * theme (deeksh_theme) before first paint to avoid a theme flash.
 */

import type { Metadata, Viewport } from 'next';
import { Inter, JetBrains_Mono } from 'next/font/google';
import './globals.css';

const inter = Inter({
  subsets: ['latin'],
  variable: '--font-inter',
  display: 'swap',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  variable: '--font-jetbrains',
  display: 'swap',
});

export const metadata: Metadata = {
  title: {
    default: 'DEEKSH AI — Personal Assistant',
    template: '%s | DEEKSH AI',
  },
  description:
    'DEEKSH AI — chat with an AI assistant to create, organize, and complete your tasks on a live Kanban board, with notes, memory, and media at $0 cost.',
  keywords: ['AI', 'task management', 'chatbot', 'kanban', 'assistant'],
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#0f172a',
};

/** Runs before children paint: restore the persisted theme (no flash). */
const THEME_BOOTSTRAP = `(function(){try{var t=localStorage.getItem('deeksh_theme');document.documentElement.dataset.theme=(t==='dark'||t==='midnight'||t==='light')?t:'light';}catch(e){document.documentElement.dataset.theme='light';}})();`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" data-theme="light" suppressHydrationWarning className={`${inter.variable} ${jetbrainsMono.variable}`}>
      <body className="font-sans">
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOTSTRAP }} />
        {children}
      </body>
    </html>
  );
}
