"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import { BottomNav, Header } from "@/components/layout";
import { readSession } from "@/lib/supabase-browser";
import {
  PROTECTED_SESSION_RETRY,
  decideProtectedMount,
  retryUntilAnswered,
  shouldRetrySessionRead,
  waitMs,
} from "@/lib/sessionFlow";
import { clearLocalAuthState } from "@/lib/validation";
import PlanContent from "./PlanContent";

/**
 * /plan — the overall shape of the person's money. The screen reads the
 * session the way the other signed-in pages do; only once it is confirmed does
 * PlanContent mount and read the finance summary. Nothing is written to
 * browser storage.
 */
export default function PlanPage() {
  const router = useRouter();
  const [sessionChecked, setSessionChecked] = useState(false);
  const [sessionDelayed, setSessionDelayed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      // Only a clean "none" signs out. A read that never answered can come
      // from a valid session, so it is retried, then shown as a delay with a
      // reload button, and it never clears anything.
      const read = await retryUntilAnswered(
        (timeoutMs, attempt) => readSession(timeoutMs, "plan-mount", attempt),
        shouldRetrySessionRead,
        PROTECTED_SESSION_RETRY,
        { sleep: waitMs, isCancelled: () => cancelled }
      );
      if (cancelled) return;
      const action = decideProtectedMount(read);
      if (action === "sign-out") {
        clearLocalAuthState();
        router.replace("/login");
        return;
      }
      if (action === "show-delayed" || read.status !== "session") {
        setSessionDelayed(true);
        return;
      }
      setSessionChecked(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [router]);

  // Reloads rather than reading again: a client whose auth read has hung stays
  // hung until the page recreates it.
  if (sessionDelayed) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-white px-6">
        <div className="max-w-sm w-full text-center">
          <h1 className="text-xl font-semibold text-black mb-2">
            We couldn&apos;t confirm your sign-in
          </h1>
          <p className="text-gray-500 mb-6">
            Please check your connection and try again.
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="w-full py-3 bg-black text-white rounded-xl font-medium hover:bg-gray-800 transition-colors"
          >
            Try again
          </button>
        </div>
      </div>
    );
  }

  if (!sessionChecked) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-white">
        <motion.div
          className="w-8 h-8 border-2 border-ui-line border-t-ui-ink rounded-full"
          animate={{ rotate: 360 }}
          transition={{ duration: 1, repeat: Infinity, ease: "linear" }}
        />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-white">
      <Header />
      <main className="max-w-2xl mx-auto px-[22px] py-8">
        <h1 className="font-display text-[30px] text-ui-ink">Plan</h1>
        <PlanContent />
      </main>
      <BottomNav />
    </div>
  );
}
