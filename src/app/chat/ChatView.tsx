"use client";

import React, { useState, type Ref } from "react";
import { BOTTOM_NAV_CLEARANCE } from "@/components/layout/BottomNav";
import { parseAnswerBlocks } from "@/lib/chatAnswerBlocks";
import { renderInlineBold } from "@/lib/inlineBold";
import { STARTER_PROMPT_LIMIT, type StarterPrompt } from "@/lib/chatStarterPrompts";

/**
 * The chat screen as drawn: header, starter prompts or the conversation, the
 * line shown while a request is in flight, the error row and the message
 * dock. Props only: the page owns the session, the profile and the
 * conversation, and nothing here reads storage, fetches or navigates. The
 * only state is the dock's draft text.
 *
 * Kept under src/app so Tailwind sees its class names.
 */

export interface ChatViewMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
}

// The dock's height above the bottom-nav clearance: 0.75rem of top padding
// and a 44px input row.
export const CHAT_DOCK_ROW_REM = 3.5;
// Space between the last thing in the conversation and the dock.
export const CHAT_MESSAGES_GAP_REM = 0.5;
// The messages area clears the whole dock by its own padding, so the end of
// the conversation, the writing line and the error row are never under the
// dock.
export const CHAT_MESSAGES_BOTTOM_PADDING = `calc(${
  CHAT_DOCK_ROW_REM + CHAT_MESSAGES_GAP_REM
}rem + ${BOTTOM_NAV_CLEARANCE})`;

// The widest the header, the conversation and the dock grow, one value for
// all three so their edges line up on a wide window. Below it they take the
// window's width.
export const CHAT_COLUMN_WIDTH = "max-w-3xl";

// The user's bubble takes at most 85% of the column, and never more than
// 32rem, so a long message keeps a readable line in a wide column. On a
// window narrower than about 646px the 85% is the smaller of the two.
export const CHAT_USER_BUBBLE_WIDTH = "max-w-[min(85%,32rem)]";

// A word or address longer than the line breaks anywhere rather than pushing
// the screen sideways.
export const CHAT_WRAP_ANYWHERE = "[overflow-wrap:anywhere]";

// The keyboard focus ring every control on the chat screens uses.
export const CHAT_FOCUS_RING =
  "outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-ui-ink";

// Noor's answer, one block per line (chatAnswerBlocks.ts decides the
// shapes). Text stays React text; only a bold pair becomes an element.
function formatContent(content: string): React.ReactNode {
  return parseAnswerBlocks(content).map((block, i) => {
    const gap = block.gapBefore ? " mt-3" : "";
    if (block.kind === "bullet") {
      const indent = block.level === 1 ? "ml-7" : "ml-3";
      return (
        <span key={i} className={`block ${indent} my-0.5${gap}`}>
          • {renderInlineBold(block.text)}
        </span>
      );
    }
    if (block.kind === "numbered") {
      return (
        <span key={i} className={`block ml-3 my-0.5${gap}`}>
          {renderInlineBold(block.text)}
        </span>
      );
    }
    return (
      <span key={i} className={`block${gap}`}>
        {renderInlineBold(block.text)}
      </span>
    );
  });
}

export function ChatHeader() {
  return (
    <header className="fixed top-0 inset-x-0 z-30 h-16 bg-white border-b border-ui-line">
      <div className={`${CHAT_COLUMN_WIDTH} mx-auto h-full px-[22px] flex items-center`}>
        <h1 className="font-display text-[30px] text-ui-ink">Noor AI</h1>
      </div>
    </header>
  );
}

export function ChatEmptyState({
  userName,
  prompts,
  disabled,
  onPrompt,
}: {
  userName: string;
  prompts: StarterPrompt[];
  // True while a request is in flight: a press then would be dropped, so the
  // rows say so instead.
  disabled: boolean;
  onPrompt: (prompt: string) => void;
}) {
  return (
    <section className="pt-10">
      <h2 className="font-display text-[24px] text-ui-ink">
        {userName ? `Hi, ${userName}.` : "Hi."}
      </h2>
      <p className="mt-2 text-[15px] text-ui-muted">
        Ask about budgeting, saving, credit or debt.
      </p>
      <ul className="mt-6 space-y-2">
        {prompts.slice(0, STARTER_PROMPT_LIMIT).map((p) => (
          <li key={p.label}>
            <button
              type="button"
              disabled={disabled}
              onClick={() => onPrompt(p.prompt)}
              className={`w-full min-h-[44px] px-4 py-3 rounded-ui-lg bg-ui-surface text-left text-[15px] text-ui-ink disabled:text-ui-muted ${CHAT_FOCUS_RING}`}
            >
              {p.label}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function ChatMessageList({
  messages,
}: {
  messages: ChatViewMessage[];
}) {
  // The speaker names end in a colon and a space so a screen reader does not
  // run them into the first word of the message.
  return (
    <div className="pt-6 space-y-5">
      {messages.map((msg) =>
        msg.role === "user" ? (
          <div key={msg.id} className="flex justify-end">
            <div
              data-chat-role="user"
              className={`${CHAT_USER_BUBBLE_WIDTH} px-4 py-3 rounded-ui-lg bg-ui-ink text-white text-[15px] leading-relaxed whitespace-pre-wrap ${CHAT_WRAP_ANYWHERE}`}
            >
              <span className="sr-only">You: </span>
              {/* What the user typed, as typed: no marks are read, and line
                  breaks are kept. */}
              <span>{msg.content}</span>
            </div>
          </div>
        ) : (
          <div
            key={msg.id}
            data-chat-role="assistant"
            className={`min-w-0 text-[15px] leading-relaxed text-ui-ink ${CHAT_WRAP_ANYWHERE}`}
          >
            <span className="sr-only">Noor: </span>
            {formatContent(msg.content)}
          </div>
        )
      )}
    </div>
  );
}

export function ChatWritingRow({ isLoading }: { isLoading: boolean }) {
  if (!isLoading) return null;
  return (
    <p role="status" className="mt-5 text-[14px] text-ui-muted">
      Noor is writing…
    </p>
  );
}

export function ChatErrorRow({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <div
      role="alert"
      className="mt-5 flex items-start gap-3 rounded-ui-lg bg-ui-dangerSoft px-4 py-3 text-[15px] text-ui-ink"
    >
      <span aria-hidden="true" className="mt-2 h-1.5 w-1.5 flex-none rounded-full bg-ui-danger" />
      <span>{error}</span>
    </div>
  );
}

export function ChatComposer({
  disabled,
  onSend,
}: {
  disabled: boolean;
  onSend: (text: string) => void;
}) {
  const [draft, setDraft] = useState("");
  const canSend = draft.trim() !== "" && !disabled;

  return (
    <div
      data-chat-dock=""
      className="fixed inset-x-0 bottom-0 z-20 bg-white border-t border-ui-line"
      style={{ paddingBottom: BOTTOM_NAV_CLEARANCE }}
    >
      <form
        className={`${CHAT_COLUMN_WIDTH} mx-auto pt-3 px-[22px] flex items-center gap-2`}
        onSubmit={(e) => {
          e.preventDefault();
          if (!canSend) return;
          onSend(draft);
          setDraft("");
        }}
      >
        <input
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Ask about your money"
          aria-label="Message"
          className={`flex-1 min-w-0 min-h-[44px] rounded-ui-sm bg-ui-surface px-3 text-[16px] text-ui-ink placeholder:text-ui-muted ${CHAT_FOCUS_RING}`}
        />
        <button
          type="submit"
          aria-label="Send"
          disabled={!canSend}
          className={`w-11 h-11 flex-none flex items-center justify-center rounded-ui-lg ${CHAT_FOCUS_RING} ${
            canSend ? "bg-ui-ink text-white" : "bg-ui-surface text-ui-muted"
          }`}
        >
          <svg width="16" height="16" viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <path
              d="M2 7H12M12 7L8 3M12 7L8 11"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      </form>
    </div>
  );
}

export interface ChatScreenProps {
  userName: string;
  prompts: StarterPrompt[];
  messages: ChatViewMessage[];
  isLoading: boolean;
  error: string | null;
  onSend: (text: string) => void;
  endRef?: Ref<HTMLDivElement>;
}

export function ChatScreen({
  userName,
  prompts,
  messages,
  isLoading,
  error,
  onSend,
  endRef,
}: ChatScreenProps) {
  return (
    <>
      <ChatHeader />
      <main
        data-chat-messages=""
        className="pt-16"
        style={{ paddingBottom: CHAT_MESSAGES_BOTTOM_PADDING }}
      >
        <div className={`${CHAT_COLUMN_WIDTH} mx-auto px-[22px]`}>
          {messages.length === 0 ? (
            <ChatEmptyState
              userName={userName}
              prompts={prompts}
              disabled={isLoading}
              onPrompt={onSend}
            />
          ) : (
            <ChatMessageList messages={messages} />
          )}
          {/* Outside both branches: a request in flight and an error can each
              stand while the list is empty. */}
          <ChatWritingRow isLoading={isLoading} />
          <ChatErrorRow error={error} />
          <div ref={endRef} />
        </div>
      </main>
      <ChatComposer disabled={isLoading} onSend={onSend} />
    </>
  );
}
