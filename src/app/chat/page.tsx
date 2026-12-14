"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { BottomNav } from "@/components/layout";
import { useChat } from "@/hooks/useChat";
import type { StarterPromptContext } from "@/lib/chatStarterPrompts";
import { supabase, readSession } from "@/lib/supabase-browser";
import {
  PROTECTED_SESSION_RETRY,
  decideProtectedMount,
  retryUntilAnswered,
  shouldRetrySessionRead,
  waitMs,
} from "@/lib/sessionFlow";
import { clearLocalAuthState } from "@/lib/validation";
import { CHAT_FOCUS_RING, ChatScreen } from "./ChatView";

// Only the values that pick the starter prompts. The name is kept apart, for
// the greeting.
function buildUserContext(profile: Record<string, unknown>): StarterPromptContext {
  return {
    hasCreditHistory: profile.hasCreditHistory as boolean | undefined,
    monthlyIncome: profile.monthlyIncome as number | undefined,
    monthlySpending: profile.monthlySpending as number | undefined,
  };
}

export default function ChatPage() {
  const router = useRouter();
  const [userId, setUserId] = useState<string | null>(null);
  const [userContext, setUserContext] = useState<StarterPromptContext>({});
  const [userName, setUserName] = useState("");
  const [isBooting, setIsBooting] = useState(true);
  const [sessionDelayed, setSessionDelayed] = useState(false);

  const messagesEndRef = useRef<HTMLDivElement>(null);

  const { messages, isLoading, error, sendMessage, quickPrompts } = useChat({
    userId,
    userContext,
    loadHistory: true,
  });

  useEffect(() => {
    let isMounted = true;
    const hydrate = async () => {
      // Only a clean "none" signs out. A read that never answered (a timeout,
      // an error, or a client that is not configured) can come from a valid
      // session, so it is retried, then shown as a delay with a reload button,
      // and it never clears anything.
      const read = await retryUntilAnswered(
        (timeoutMs, attempt) => readSession(timeoutMs, "chat-mount", attempt),
        shouldRetrySessionRead,
        PROTECTED_SESSION_RETRY,
        { sleep: waitMs, isCancelled: () => !isMounted }
      );
      if (!isMounted) return;
      const action = decideProtectedMount(read);
      if (action === "sign-out") {
        clearLocalAuthState();
        router.replace("/login");
        return;
      }
      if (action === "show-delayed" || read.status !== "session" || !supabase) {
        setSessionDelayed(true);
        return;
      }
      const uid = read.session.user.id;
      setUserId(uid);
      try {
        const [{ data: userRow }, { data: surveyRow }] = await Promise.all([
          supabase.from("users").select("first_name,last_name").eq("id", uid).maybeSingle(),
          supabase.from("survey_responses")
            .select("university,institution_type,has_ssn,has_us_credit_history,monthly_income,campus_side,expected_monthly_spending")
            .eq("user_id", uid).order("updated_at", { ascending: false }).limit(1).maybeSingle(),
        ]);
        if (!isMounted) return;
        if (userRow?.first_name) setUserName(userRow.first_name);
        const profile = {
          hasCreditHistory: surveyRow?.has_us_credit_history,
          monthlyIncome: surveyRow?.monthly_income,
          monthlySpending: surveyRow?.expected_monthly_spending,
        } as Record<string, unknown>;
        setUserContext(buildUserContext(profile));
      } catch { /* keep defaults */ }
      finally { if (isMounted) setIsBooting(false); }
    };
    hydrate();
    return () => { isMounted = false; };
  }, [router]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, isLoading]);

  const handleSend = (text: string) => {
    const msg = text.trim();
    if (!msg || isLoading) return;
    void sendMessage(msg);
  };

  // Reloads rather than reading again: a client whose auth read has hung stays
  // hung until the page recreates it.
  if (sessionDelayed) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-white px-6 font-ui">
        <div className="max-w-sm w-full text-center">
          <h1 className="text-xl font-semibold text-ui-ink mb-2">
            We couldn&apos;t confirm your sign-in
          </h1>
          <p className="text-ui-muted mb-6">
            Please check your connection and try again.
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className={`w-full min-h-[44px] py-3 bg-ui-ink text-white rounded-ui-lg font-medium ${CHAT_FOCUS_RING}`}
          >
            Try again
          </button>
        </div>
      </div>
    );
  }

  if (isBooting) {
    return (
      <div
        className="min-h-screen flex items-center justify-center bg-white font-ui"
        role="status"
        aria-label="Loading"
      >
        <div className="w-6 h-6 border-2 border-ui-line border-t-ui-ink rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-white font-ui">
      <ChatScreen
        userName={userName}
        prompts={quickPrompts}
        messages={messages}
        isLoading={isLoading}
        error={error}
        onSend={handleSend}
        endRef={messagesEndRef}
      />
      {/* The messages area's bottom padding already includes the bar's
          clearance (CHAT_MESSAGES_BOTTOM_PADDING), so the bar adds no spacer. */}
      <BottomNav spacer={false} />
    </div>
  );
}
