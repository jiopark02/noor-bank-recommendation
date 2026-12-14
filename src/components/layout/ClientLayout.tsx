"use client";

import React, { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase-browser";
import {
  clearPlaidLocalState,
  handleAuthEventForLocalState,
} from "@/lib/validation";
import {
  handlePageShow,
  runSignedOutNavigation,
} from "@/lib/crossTabSignOut";

interface ClientLayoutProps {
  children: React.ReactNode;
}

/**
 * Renders its children, and nothing once a sign-out has sent this tab to
 * /login. Its jobs are the browser-storage hygiene steps below and leaving a
 * signed-in page when the session ends; they run on every page because this
 * component sits in the root layout — /demo included, whenever the Supabase
 * browser client is configured.
 */
export function ClientLayout({ children }: ClientLayoutProps) {
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    // SECURITY: one-time cleanup of the legacy plaintext chat mirror. The app no
    // longer writes noor_chat_history; this removes any residue left on disk for
    // users who were active before this change (and never logged out).
    localStorage.removeItem("noor_chat_history");
    // Same for bank data: the app no longer writes the Plaid keys, so drop what
    // earlier builds left, on every page and not only the dashboard.
    clearPlaidLocalState();

    // SECURITY: purge local chat/profile state on sign-out so a shared device
    // doesn't retain a prior user's plaintext financial chats. Covers other-tab
    // logout and a sign-out the auth library performs itself, which the
    // in-page logout handlers alone miss. Then, on a signed-in page, leave for
    // /login so the page's figures do not stay on screen; the storage is
    // cleared first, so /login finds no cached identity to send it back with.
    const { data: authListener } = supabase?.auth.onAuthStateChange(
      (event) => {
        handleAuthEventForLocalState(event);
        runSignedOutNavigation(event, {
          pathname: window.location.pathname,
          hide: () => setHidden(true),
          replace: (url) => window.location.replace(url),
        });
      }
    ) || { data: { subscription: null } };

    // A page that left for /login can come back from the browser's
    // back-forward cache; it leaves again.
    const onPageShow = (e: PageTransitionEvent) => {
      handlePageShow(e.persisted, {
        replace: (url) => window.location.replace(url),
      });
    };
    window.addEventListener("pageshow", onPageShow);

    return () => {
      authListener.subscription?.unsubscribe();
      window.removeEventListener("pageshow", onPageShow);
    };
  }, []);

  if (hidden) return null;
  return <>{children}</>;
}
