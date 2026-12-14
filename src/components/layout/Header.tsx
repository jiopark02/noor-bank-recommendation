'use client';

import React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { settingsEntryHref } from '@/lib/settingsBackTarget';
import { headerColumnWidth } from './columnWidth';

export function Header() {
  const pathname = usePathname();
  // The settings entry appears only on the screens settingsBackTarget.ts
  // lists, and names the screen so the settings back button can return to it.
  const settingsHref = settingsEntryHref(pathname);

  return (
    // Token colours only (DESIGN.md): a white bar over one line border.
    <header className="sticky top-0 z-40 bg-white border-b border-ui-line">
      {/* The inner row is as wide as the screen's body (columnWidth.ts). */}
      <div className={`${headerColumnWidth(pathname)} mx-auto px-[22px] py-3 flex items-center justify-between`}>
        {/* Logo Section */}
        <Link href="/dashboard" className="flex flex-col items-start">
          <span className="font-ui text-base tracking-[0.25em] font-medium text-ui-ink transition-opacity duration-300 hover:opacity-60">
            NOOR
          </span>
        </Link>

        {/* Actions */}
        <div className="flex items-center gap-1">
          {settingsHref !== null && (
            <Link
              href={settingsHref}
              aria-label="Settings"
              className="p-3 rounded-ui-lg text-ui-ink transition-all duration-300 hover:bg-ui-surface"
            >
              <SettingsIcon />
            </Link>
          )}
        </div>
      </div>
    </header>
  );
}

function SettingsIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 010 2.83 2 2 0 01-2.83 0l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-2 2 2 2 0 01-2-2v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83 0 2 2 0 010-2.83l.06-.06a1.65 1.65 0 00.33-1.82 1.65 1.65 0 00-1.51-1H3a2 2 0 01-2-2 2 2 0 012-2h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 010-2.83 2 2 0 012.83 0l.06.06a1.65 1.65 0 001.82.33H9a1.65 1.65 0 001-1.51V3a2 2 0 012-2 2 2 0 012 2v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 0 2 2 0 010 2.83l-.06.06a1.65 1.65 0 00-.33 1.82V9a1.65 1.65 0 001.51 1H21a2 2 0 012 2 2 2 0 01-2 2h-.09a1.65 1.65 0 00-1.51 1z" strokeLinecap="round" strokeLinejoin="round"/>
    </svg>
  );
}
