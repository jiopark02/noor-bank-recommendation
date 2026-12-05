"use client";

import React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";

interface NavItem {
  href: string;
  label: string;
  icon: React.ComponentType;
}

const NAV_ITEMS: NavItem[] = [
  { href: "/dashboard", label: "Dashboard", icon: HomeIcon },
  { href: "/chat", label: "AI", icon: ChatIcon },
  { href: "/money", label: "Money", icon: WalletIcon },
  { href: "/plan", label: "Plan", icon: PlanIcon },
];

// Bar geometry: it floats BAR_GAP above the bottom safe area and is BAR_HEIGHT
// tall. Anything pinned above it, and the spacer that keeps page content
// clear of it, use BOTTOM_NAV_CLEARANCE (gap + bar + 16px breathing room).
const BAR_GAP = "0.75rem";
const BAR_HEIGHT = "4rem";
export const BOTTOM_NAV_CLEARANCE = "calc(5.75rem + env(safe-area-inset-bottom))";

// The design tokens (tailwind.config.ts, DESIGN.md): ink for the current tab,
// muted for the rest, the line colour for the border, the 12px radius, and no
// shadow. The bar is white at 85% opacity over a blur. Composited over a pure
// black backdrop (the worst case) the bar is #D9D9D9, which keeps muted
// #555555 at 5.28:1 and ink at 14.88:1, above the WCAG AA 4.5:1 for text;
// 0.79 is the lowest opacity that still clears 4.5:1 for muted. Without
// backdrop-filter support the bar is opaque white instead.
const ACTIVE_TEXT = "text-ui-ink";
const INACTIVE_TEXT = "text-ui-muted";
// Written out in full: Tailwind only generates classes it finds as literal text.
const BAR_SURFACE =
  "bg-white " +
  "supports-[(backdrop-filter:blur(0px))_or_(-webkit-backdrop-filter:blur(0px))]:bg-white/85 " +
  "supports-[(backdrop-filter:blur(0px))_or_(-webkit-backdrop-filter:blur(0px))]:backdrop-blur-lg";

function isPathActive(pathname: string, href: string): boolean {
  return (
    pathname === href ||
    (href !== "/" && pathname.startsWith(`${href}/`))
  );
}

interface BottomNavProps {
  // False only on a screen whose own bottom padding already includes
  // BOTTOM_NAV_CLEARANCE, so the room under its content is not added twice.
  spacer?: boolean;
}

export function BottomNav({ spacer = true }: BottomNavProps = {}) {
  const pathname = usePathname();
  const safePathname = pathname ?? "/dashboard";

  return (
    <>
      {spacer && <div aria-hidden="true" style={{ height: BOTTOM_NAV_CLEARANCE }} />}

      <nav
        aria-label="Main"
        className="fixed inset-x-0 z-50 flex justify-center px-4 pointer-events-none"
        style={{ bottom: `calc(${BAR_GAP} + env(safe-area-inset-bottom))` }}
      >
        <div
          className={`pointer-events-auto w-full max-w-md grid rounded-ui-lg border border-ui-line ${BAR_SURFACE}`}
          style={{
            height: BAR_HEIGHT,
            // One column per tab, whatever the number of tabs.
            gridTemplateColumns: `repeat(${NAV_ITEMS.length}, minmax(0, 1fr))`,
          }}
        >
          {NAV_ITEMS.map((item) => {
            const isActive = isPathActive(safePathname, item.href);
            const Icon = item.icon;

            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={isActive ? "page" : undefined}
                className={`flex flex-col items-center justify-center gap-1 rounded-ui-lg transition-colors duration-200 ${
                  isActive ? ACTIVE_TEXT : INACTIVE_TEXT
                }`}
              >
                <Icon />
                <span
                  className={`text-[11px] leading-none tracking-wide ${
                    isActive ? "font-semibold" : "font-medium"
                  }`}
                >
                  {item.label}
                </span>
              </Link>
            );
          })}
        </div>
      </nav>
    </>
  );
}

function HomeIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 2.5l9.5 8.1V21a1 1 0 01-1 1h-6v-6.5h-5V22h-6a1 1 0 01-1-1V10.6L12 2.5z" />
    </svg>
  );
}

function ChatIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 3C6.75 3 2.5 6.58 2.5 11c0 2.2 1.05 4.2 2.76 5.65L4.5 21l4.53-2.27c.95.25 1.94.37 2.97.37 5.25 0 9.5-3.58 9.5-8S17.25 3 12 3z" />
    </svg>
  );
}

function WalletIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M4 5.5A2.5 2.5 0 001.5 8v10A2.5 2.5 0 004 20.5h16a2.5 2.5 0 002.5-2.5v-2.5H17a3.5 3.5 0 010-7h5.5V8A2.5 2.5 0 0020 5.5H4z" />
      <path d="M17 10.5a1.5 1.5 0 000 3h5.5v-3H17z" />
    </svg>
  );
}

function PlanIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M4 13a1 1 0 011-1h2a1 1 0 011 1v7a1 1 0 01-1 1H5a1 1 0 01-1-1v-7zM10 8a1 1 0 011-1h2a1 1 0 011 1v12a1 1 0 01-1 1h-2a1 1 0 01-1-1V8zM16 4a1 1 0 011-1h2a1 1 0 011 1v16a1 1 0 01-1 1h-2a1 1 0 01-1-1V4z" />
    </svg>
  );
}
