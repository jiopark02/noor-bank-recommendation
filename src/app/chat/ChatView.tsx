"use client";

import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
} from "react";
import { BOTTOM_NAV_CLEARANCE } from "@/components/layout/BottomNav";
import { parseAnswerBlocks } from "@/lib/chatAnswerBlocks";
import {
  composerHeight,
  draftAfterPaste,
  draftRemainingNotice,
  isAtConversationEnd,
  isDraftSendable,
  normalizeOutgoingMessage,
  remainingCharsLabel,
  shouldSendOnEnter,
} from "@/lib/chatComposerKeys";
import {
  isFoldedTextCut,
  scrollAfterFold,
  visibleTopBelowHeader,
} from "@/lib/chatMessageCollapse";
import {
  FINE_POINTER_QUERY,
  OPEN_DIALOG_SELECTOR,
  focusAfterSend,
  shouldFocusOnOpen,
  shouldMoveTypingFromScreen,
  shouldTakePasteIntoBox,
} from "@/lib/chatTypeToFocus";
import { renderInlineBold } from "@/lib/inlineBold";
import { STARTER_PROMPT_LIMIT, type StarterPrompt } from "@/lib/chatStarterPrompts";

/**
 * The chat screen as drawn: header, starter prompts or the conversation, the
 * line shown while a request is in flight, the error row and the message
 * dock. Props only: the page owns the session, the profile and the
 * conversation, and nothing here reads storage, fetches or navigates. The
 * state here is for drawing only: the dock's draft text and height, and in
 * each of the user's bubbles whether a long message is unfolded. None of it
 * survives a reload.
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
// all three so their edges line up on a wide window, and the same width the
// other screens stop at. Below it they take the window's width.
export const CHAT_COLUMN_WIDTH = "max-w-2xl";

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

// True on a mouse or trackpad. Read at the moment of each decision (focus on
// open, Enter, focus after a send, a key typed outside the box), so a device that changes pointer while
// the screen is open is answered for the pointer it has now. False where the
// query cannot be asked.
function pointerIsFine(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia(FINE_POINTER_QUERY).matches
  );
}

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

// The header carries data-chat-header so a bubble that folds can read where
// the header ends at that moment (ChatUserBubble).
export function ChatHeader() {
  return (
    <header
      data-chat-header=""
      className="fixed top-0 inset-x-0 z-30 h-16 bg-white border-b border-ui-line"
    >
      <div className={`${CHAT_COLUMN_WIDTH} mx-auto h-full px-[22px] flex flex-col justify-center`}>
        <h1 className="font-display text-[30px] leading-none text-ui-ink">Noor AI</h1>
        <p className="mt-1 font-ui text-[13px] leading-tight text-ui-muted">AI assistant</p>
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

// The fold button at the foot of the user's bubble. Its own export so the
// tests can draw both states; the bubble draws it only when its folded text
// is cut. White on the ink bubble, with a white focus ring, since the ink
// ring the other controls use would not show there.
export function ChatFoldButton({
  expanded,
  onToggle,
}: {
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      aria-expanded={expanded}
      onClick={onToggle}
      className="-mb-3 flex min-h-[44px] items-center pr-4 rounded-ui-sm text-[13px] font-medium text-white underline underline-offset-2 outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-white"
    >
      {expanded ? "Show less" : "Show more"}
    </button>
  );
}

// The user's message in its bubble. A message taller than
// CHAT_USER_MESSAGE_FOLDED_LINES screen lines is drawn folded to that many,
// with a button to unfold it and fold it again. Whether it is open lives here
// only, so a reload or a return to the chat draws it folded again.
function ChatUserBubble({ content }: { content: string }) {
  const [expanded, setExpanded] = useState(false);
  // Whether the folded text is cut, as last measured while folded. It is
  // kept while the bubble is open, where the text is never cut, so the
  // button stays to fold it again.
  const [cut, setCut] = useState(false);
  const bubbleRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  // Set by a press that folds the bubble, so the scroll check runs after
  // that fold only, not when the bubble first appears.
  const foldedByPressRef = useRef(false);

  // Measured before the screen is painted, so a long message does not show
  // first without its button and then jump; measured again whenever the
  // body's size changes (a resized or rotated window rewraps the text), and
  // once more when the page's fonts have finished loading, since a font swap
  // rewraps the text without changing the folded box's size. Only while
  // folded: an open body is never cut, and that reading would hide the
  // button. The cleanup runs on opening and on unmount, and after it no
  // reading, a late font load's included, changes the state.
  useLayoutEffect(() => {
    if (expanded) return;
    const body = bodyRef.current;
    if (!body) return;
    let live = true;
    const measure = () => {
      if (!live) return;
      setCut(isFoldedTextCut(body.scrollHeight, body.clientHeight));
    };
    measure();
    // Skipped where the browser has no font loading interface.
    const fonts = typeof document.fonts === "undefined" ? null : document.fonts;
    if (fonts && fonts.ready && typeof fonts.ready.then === "function") {
      fonts.ready.then(measure, () => undefined);
    }
    let stopWatching: () => void;
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      stopWatching = () => window.removeEventListener("resize", measure);
    } else {
      const observer = new ResizeObserver(measure);
      observer.observe(body);
      stopWatching = () => observer.disconnect();
    }
    return () => {
      live = false;
      stopWatching();
    };
  }, [expanded]);

  // Opening leaves the page where it is. After a fold, a bubble whose top is
  // now above the part of the window the header leaves visible is scrolled
  // back down to it, so the reader is not left below the message. Where that
  // part starts is the header's bottom edge as drawn now, so a root font size
  // other than the usual one is followed.
  useLayoutEffect(() => {
    if (expanded || !foldedByPressRef.current) return;
    foldedByPressRef.current = false;
    const bubble = bubbleRef.current;
    if (!bubble) return;
    const header = document.querySelector("[data-chat-header]");
    const visibleTop = visibleTopBelowHeader(
      header ? header.getBoundingClientRect().bottom : null
    );
    const delta = scrollAfterFold(bubble.getBoundingClientRect().top, visibleTop);
    if (delta !== 0) window.scrollBy({ top: delta });
  }, [expanded]);

  const toggle = () => {
    if (expanded) foldedByPressRef.current = true;
    setExpanded(!expanded);
  };

  return (
    <div className="flex justify-end">
      <div
        ref={bubbleRef}
        data-chat-role="user"
        className={`${CHAT_USER_BUBBLE_WIDTH} px-4 py-3 rounded-ui-lg bg-ui-ink text-white text-[15px] leading-relaxed whitespace-pre-wrap ${CHAT_WRAP_ANYWHERE}`}
      >
        {/* The fold is on this wrapper, so the speaker name and the text
            keep their own markup. A blank line is a line here too, since
            line breaks are kept. A screen reader still reads the whole
            message while it is folded. */}
        <div
          ref={bodyRef}
          data-chat-user-body=""
          className={expanded ? "relative" : "relative line-clamp-6"}
        >
          <span className="sr-only">You: </span>
          {/* What the user typed, as typed: no marks are read, and line
              breaks are kept. Spaces and blank lines around the text are
              dropped, as the send path drops them, so a stored message
              that still carries them is not drawn as an empty bubble. */}
          <span>{normalizeOutgoingMessage(content)}</span>
        </div>
        {cut ? <ChatFoldButton expanded={expanded} onToggle={toggle} /> : null}
      </div>
    </div>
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
          <ChatUserBubble key={msg.id} content={msg.content} />
        ) : (
          <div
            key={msg.id}
            data-chat-role="assistant"
            className={`text-[15px] leading-relaxed text-ui-ink ${CHAT_WRAP_ANYWHERE}`}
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
  onGrow,
}: {
  disabled: boolean;
  onSend: (text: string) => void;
  // Told how many pixels the box has grown above its one-line height, so the
  // conversation can keep its end clear of the taller dock.
  onGrow?: (extraPx: number) => void;
}) {
  const [draft, setDraft] = useState("");
  const boxRef = useRef<HTMLTextAreaElement>(null);
  // Both measure the draft as the send path will: trimmed. A draft over the
  // limit cannot be sent by the button or by Enter, and stays in the box.
  const canSend = isDraftSendable(draft) && !disabled;
  const remaining = draftRemainingNotice(draft);
  const remainingLabel = remaining === null ? null : remainingCharsLabel(remaining);

  // Fits the box to its text and tells the conversation how much it grew.
  const fitBox = useCallback(() => {
    const box = boxRef.current;
    if (!box) return;
    box.style.height = "auto";
    const height = composerHeight(box.scrollHeight);
    box.style.height = `${height}px`;
    box.style.overflowY = box.scrollHeight > height ? "auto" : "hidden";
    onGrow?.(height - composerHeight(0));
  }, [onGrow]);

  // After every change of the text, a send's clearing included.
  useEffect(() => {
    fitBox();
  }, [draft, fitBox]);

  // And whenever the window changes size (a rotation, a resized window, a
  // touch keyboard that resizes the page), since the same text wraps onto a
  // different number of lines at another width. The listener goes with the
  // box.
  useEffect(() => {
    window.addEventListener("resize", fitBox);
    return () => window.removeEventListener("resize", fitBox);
  }, [fitBox]);

  // On a mouse or trackpad the box takes focus when the screen opens, and a
  // character typed while no other field has focus and no dialog is open
  // moves focus to the box first, so it lands there. Both read the pointer
  // through pointerIsFine at the moment of the decision.
  useEffect(() => {
    if (shouldFocusOnOpen(pointerIsFine())) boxRef.current?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      const focused = document.activeElement as HTMLElement | null;
      if (
        !shouldMoveTypingFromScreen(e, focused, {
          pointerIsFine: pointerIsFine(),
          isDialogOpen: () => document.querySelector(OPEN_DIALOG_SELECTOR) !== null,
        })
      ) {
        return;
      }
      boxRef.current?.focus();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  // Text pasted while no other field has focus and no dialog is open goes
  // after the draft and focus moves to the box. It is read from the paste
  // event itself, so no permission is asked and the text goes nowhere else.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const text = e.clipboardData?.getData("text/plain") ?? null;
      const focused = document.activeElement as HTMLElement | null;
      if (
        !shouldTakePasteIntoBox({ text, defaultPrevented: e.defaultPrevented }, focused, {
          isDialogOpen: () => document.querySelector(OPEN_DIALOG_SELECTOR) !== null,
        })
      ) {
        return;
      }
      e.preventDefault();
      setDraft((current) => draftAfterPaste(current, text as string));
      boxRef.current?.focus();
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, []);

  const send = () => {
    if (!canSend) return;
    // The text the length check measured, not the raw draft.
    onSend(normalizeOutgoingMessage(draft));
    setDraft("");
    // On a mouse or trackpad the box keeps focus for the next message; on a
    // touch screen it lets focus go, so the keyboard comes down and the
    // answer is in view.
    if (focusAfterSend(pointerIsFine()) === "keep") boxRef.current?.focus();
    else boxRef.current?.blur();
  };

  return (
    <div
      data-chat-dock=""
      className="fixed inset-x-0 bottom-0 z-20 bg-white border-t border-ui-line"
      style={{ paddingBottom: BOTTOM_NAV_CLEARANCE }}
    >
      <form
        className={`${CHAT_COLUMN_WIDTH} mx-auto pt-3 px-[22px] flex items-end gap-2`}
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <textarea
          ref={boxRef}
          rows={1}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            // On a touch screen Enter is left alone and adds a line break.
            if (
              !shouldSendOnEnter(
                {
                  key: e.key,
                  shiftKey: e.shiftKey,
                  isComposing: e.nativeEvent.isComposing,
                  keyCode: e.keyCode,
                },
                pointerIsFine()
              )
            ) {
              return;
            }
            // On a mouse or trackpad Enter never adds a line break, even when
            // there is nothing to send.
            e.preventDefault();
            send();
          }}
          placeholder="Ask about your money"
          aria-label="Message"
          aria-describedby={remaining === null ? undefined : "chat-remaining"}
          className={`flex-1 min-w-0 min-h-[44px] resize-none rounded-ui-sm bg-ui-surface px-3 py-[10px] text-[16px] leading-6 text-ui-ink placeholder:text-ui-muted ${CHAT_FOCUS_RING}`}
        />
        {remainingLabel === null ? null : (
          // As tall as the send button and on the same bottom edge, so the
          // count stays level with it however tall the box grows. The
          // over-the-limit sentence is drawn in ink and wraps within a narrow
          // width, so the box keeps most of the row.
          <span
            id="chat-remaining"
            className={`flex-none h-11 flex items-center max-w-[7rem] text-right text-[12px] leading-tight ${
              remainingLabel.over ? "text-ui-ink" : "text-ui-muted"
            }`}
          >
            {remainingLabel.over ? (
              remainingLabel.shown
            ) : (
              <>
                <span aria-hidden="true">{remainingLabel.shown}</span>
                <span className="sr-only">{remainingLabel.spoken}</span>
              </>
            )}
          </span>
        )}
        <button
          type="submit"
          aria-label="Send"
          disabled={!canSend}
          // A press does not take focus from the box, on any pointer: the
          // send decides where focus goes next (focusAfterSend), so the box
          // is never left half-blurred by the press itself.
          onMouseDown={(e) => e.preventDefault()}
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
  // Pixels the message box has grown above one line; the messages area adds
  // them to its clearance so the end of the conversation stays above the dock.
  const [dockGrowth, setDockGrowth] = useState(0);
  const growthRef = useRef(0);
  // Whether the reader was at the end of the conversation when the box last
  // changed height, read before the padding changes the page's height.
  const followEndRef = useRef(false);
  const handleGrow = useCallback((extraPx: number) => {
    if (extraPx === growthRef.current) return;
    growthRef.current = extraPx;
    followEndRef.current = isAtConversationEnd(
      window.scrollY,
      window.innerHeight,
      document.documentElement.scrollHeight
    );
    setDockGrowth(extraPx);
  }, []);
  // A reader at the end stays at the end; one reading higher up keeps their
  // place, since padding added below the conversation does not move it.
  useEffect(() => {
    if (!followEndRef.current) return;
    followEndRef.current = false;
    window.scrollTo({ top: document.documentElement.scrollHeight });
  }, [dockGrowth]);
  const bottomPadding =
    dockGrowth > 0
      ? `calc(${CHAT_DOCK_ROW_REM + CHAT_MESSAGES_GAP_REM}rem + ${dockGrowth}px + ${BOTTOM_NAV_CLEARANCE})`
      : CHAT_MESSAGES_BOTTOM_PADDING;

  return (
    <>
      <ChatHeader />
      <main
        data-chat-messages=""
        className="pt-16"
        style={{ paddingBottom: bottomPadding }}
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
      <ChatComposer disabled={isLoading} onSend={onSend} onGrow={handleGrow} />
    </>
  );
}
