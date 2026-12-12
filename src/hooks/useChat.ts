import { useState, useCallback, useEffect, useRef } from "react";
import {
  StarterPromptContext,
  getStarterPrompts,
  type StarterPrompt,
} from "@/lib/chatStarterPrompts";
import {
  buildBearerOnlyHeaders,
  buildJsonAuthorizedHeaders,
} from "@/lib/supabaseAuthHeaders";
import { readSession } from "@/lib/supabase-browser";
import {
  chatHistoryFailureLogLine,
  historyNoticeStillApplies,
  mergeLoadedHistory,
  readChatHistory,
  resolveChatRequestAuth,
} from "@/lib/chatRequestAuth";
import { PROTECTED_SESSION_RETRY, waitMs } from "@/lib/sessionFlow";
import { browserTimeZone } from "@/lib/bankSummaryView";
import { asPlainObject, readErrorMessage } from "@/lib/requestJson";
import {
  CHAT_MAX_LAST_USER_MESSAGE_CHARS,
  buildChatRequestMessages,
} from "@/lib/chatInputLimits";
import { detectCrisisSignal } from "@/lib/crisisSignals";
import { CRISIS_NOTICES } from "@/lib/crisisNotice";

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  timestamp: Date;
  model?: string;
}

interface UseChatOptions {
  userId?: string | null;
  userContext?: StarterPromptContext;
  loadHistory?: boolean;
}

interface UseChatReturn {
  messages: ChatMessage[];
  isLoading: boolean;
  error: string | null;
  sendMessage: (content: string) => Promise<void>;
  quickPrompts: StarterPrompt[];
}

export function useChat({
  userId,
  userContext = {},
  loadHistory = true,
}: UseChatOptions = {}): UseChatReturn {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isSendingRef = useRef(false);
  // The list as last drawn, so a history read knows which messages were
  // already on screen when it started.
  const messagesRef = useRef<ChatMessage[]>([]);
  // Counts sends started in this hook; a history read compares it to tell
  // whether a send began while it was in flight.
  const sendCountRef = useRef(0);
  // Each history read takes the next number; only the latest one, while the
  // hook is mounted, may change state.
  const historyLoadRef = useRef(0);
  const mountedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  const loadChatHistory = useCallback(async () => {
    if (!userId) return;

    const load = ++historyLoadRef.current;
    const isCurrentLoad = () =>
      mountedRef.current && historyLoadRef.current === load;
    const sendsAtStart = sendCountRef.current;
    const idsAtStart = new Set(messagesRef.current.map((m) => m.id));

    // Without a session's token nothing is requested and nobody is signed
    // out. A read that does not answer is asked again, as the page's mount
    // read is. A failed read keeps the messages already on screen and says
    // so, rather than drawing an empty conversation. A notice is dropped once
    // a send has started since, so it never replaces that send's own.
    const auth = await resolveChatRequestAuth(
      (timeoutMs, attempt) => readSession(timeoutMs, "chat-history", attempt),
      {
        plan: PROTECTED_SESSION_RETRY,
        sleep: waitMs,
        isCancelled: () => !isCurrentLoad(),
      }
    );
    if (!isCurrentLoad()) return;
    const heldAfterSend =
      auth.kind === "hold" &&
      !historyNoticeStillApplies(sendsAtStart, sendCountRef.current);
    if (heldAfterSend) return;
    if (auth.kind === "hold") {
      setError(auth.message);
      return;
    }
    const authorization = auth.authorization;
    const history = await readChatHistory(
      async () => {
        const response = await fetch(`/api/chat`, {
          headers: buildBearerOnlyHeaders(authorization),
        });
        return { status: response.status, body: () => response.json() };
      },
      (failure) => console.error(chatHistoryFailureLogLine(failure))
    );
    if (!isCurrentLoad()) return;
    if (history.kind === "failed") {
      if (historyNoticeStillApplies(sendsAtStart, sendCountRef.current)) {
        setError(history.message);
      }
      return;
    }

    const formattedMessages: ChatMessage[] = history.rows.map(
      (msg: unknown) => {
        const m = asPlainObject(msg);
        const role =
          m.role === "assistant" || m.role === "user" ? m.role : "user";
        const content =
          typeof m.content === "string"
            ? m.content
            : typeof m.message === "string"
              ? m.message
              : "";
        const ts =
          typeof m.created_at === "string"
            ? m.created_at
            : typeof m.timestamp === "string" ||
                typeof m.timestamp === "number"
              ? m.timestamp
              : Date.now();
        return {
          id: typeof m.id === "string" ? m.id : generateId(),
          role,
          content,
          timestamp: new Date(ts),
          model: typeof m.model === "string" ? m.model : undefined,
        };
      }
    );

    // Messages added while the read was in flight (a sent message, its
    // answer, a crisis notice) stay, after the loaded rows.
    setMessages((current) =>
      mergeLoadedHistory(formattedMessages, current, idsAtStart)
    );
  }, [userId]);

  // Load chat history on mount
  useEffect(() => {
    if (loadHistory && userId) {
      loadChatHistory();
    }
  }, [userId, loadHistory, loadChatHistory]);

  const sendMessage = useCallback(
    async (content: string) => {
      if (!content.trim() || isSendingRef.current) return;

      isSendingRef.current = true;
      sendCountRef.current += 1;

      setIsLoading(true);
      setError(null);

      // Add user message immediately
      const userMessage: ChatMessage = {
        id: generateId(),
        role: "user",
        content: content.trim(),
        timestamp: new Date(),
      };

      setMessages((prev) => [...prev, userMessage]);

      // Role and content only, fitted to the same window the route applies
      // (chatInputLimits.ts), so the server never has to refuse our history.
      // Null means the new message itself is over the length limit: it is not
      // sent, and its bubble stays visible because the caller has already
      // cleared the input. The window skips it on later turns.
      const apiMessages = buildChatRequestMessages(messages, userMessage);
      if (!apiMessages) {
        // Nothing reaches the server, so the crisis notice the route would
        // have attached is shown from here: always the standard one, and not
        // counted.
        const localCrisis = detectCrisisSignal(userMessage.content);
        if (localCrisis) {
          const noticeMessage: ChatMessage = {
            id: generateId(),
            role: "assistant",
            content: CRISIS_NOTICES[localCrisis].standard,
            timestamp: new Date(),
          };
          setMessages((prev) => [...prev, noticeMessage]);
        }
        setError(
          `Your message is too long. Please keep it to at most ${CHAT_MAX_LAST_USER_MESSAGE_CHARS} characters.`
        );
        setIsLoading(false);
        isSendingRef.current = false;
        return;
      }

      // Without a session's token the message is not sent and nobody is
      // signed out; its bubble stays and the notice says to reload. Nothing
      // reaches the server, so a crisis notice is shown from here, as on the
      // over-long refusal: always the standard one, and not counted. A read
      // that does not answer is asked again, as the page's mount read is,
      // before the send holds; the writing line shows meanwhile.
      const auth = await resolveChatRequestAuth(
        (timeoutMs, attempt) => readSession(timeoutMs, "chat-send", attempt),
        {
          plan: PROTECTED_SESSION_RETRY,
          sleep: waitMs,
          isCancelled: () => !mountedRef.current,
        }
      );
      if (auth.kind === "hold") {
        const heldCrisis = detectCrisisSignal(userMessage.content);
        if (heldCrisis) {
          const noticeMessage: ChatMessage = {
            id: generateId(),
            role: "assistant",
            content: CRISIS_NOTICES[heldCrisis].standard,
            timestamp: new Date(),
          };
          setMessages((prev) => [...prev, noticeMessage]);
        }
        setError(auth.message);
        setIsLoading(false);
        isSendingRef.current = false;
        return;
      }

      // Set when the route refused the request under the chat usage limit.
      let usageLimitMessage: string | null = null;
      // Set when the route attached a crisis notice to an error response.
      let crisisNoticeText: string | null = null;
      try {
        // The body carries the messages and the browser's time zone, sent as
        // the dashboard sends it, so the route counts "today" in the user's
        // calendar (null when the browser does not say; the route then uses
        // the UTC date). The route builds the user context from the database
        // and never read a client-sent one.
        const timeZone = browserTimeZone();
        const response = await fetch("/api/chat", {
          method: "POST",
          headers: buildJsonAuthorizedHeaders(auth.authorization),
          body: JSON.stringify({
            messages: apiMessages,
            timeZone,
          }),
        });

        const data = asPlainObject(await response.json());

        if (!response.ok) {
          if (typeof data.crisisNotice === "string" && data.crisisNotice) {
            crisisNoticeText = data.crisisNotice;
          }
          const serverMessage = readErrorMessage(data);
          // The server's text names the window that was hit; the generic
          // "try again in a moment" would be wrong for the day and 30-day
          // limits.
          if (data.code === "USAGE_LIMIT_REACHED" && serverMessage) {
            usageLimitMessage = serverMessage;
          }
          throw new Error(serverMessage || "Failed to get response");
        }

        const assistantText =
          typeof data.message === "string"
            ? data.message
            : "Sorry, I could not generate a response.";

        // Add assistant message
        const assistantMessage: ChatMessage = {
          id: generateId(),
          role: "assistant",
          content: assistantText,
          timestamp: new Date(),
          model: typeof data.model === "string" ? data.model : undefined,
        };

        setMessages((prev) => [...prev, assistantMessage]);
      } catch (err) {
        setError(err instanceof Error ? err.message : "An error occurred");

        // Add error message as assistant response
        const errorMessage: ChatMessage = {
          id: generateId(),
          role: "assistant",
          content:
            usageLimitMessage ??
            "Sorry, there was an error generating a response. Please try again in a moment.",
          timestamp: new Date(),
        };

        // No notice from the server: the response was not JSON, no response
        // arrived, or the route refused before parsing. Shown from here as on
        // the over-long refusal: always the standard one, and not counted.
        const fallbackCrisis = crisisNoticeText
          ? null
          : detectCrisisSignal(userMessage.content);
        const noticeText =
          crisisNoticeText ??
          (fallbackCrisis ? CRISIS_NOTICES[fallbackCrisis].standard : null);

        // The crisis notice comes first, as it does on a successful reply.
        const noticeMessages: ChatMessage[] = noticeText
          ? [
              {
                id: generateId(),
                role: "assistant",
                content: noticeText,
                timestamp: new Date(),
              },
            ]
          : [];

        setMessages((prev) => [...prev, ...noticeMessages, errorMessage]);
      } finally {
        setIsLoading(false);
        isSendingRef.current = false;
      }
    },
    [messages]
  );

  // The starter prompts the profile picks; getStarterPrompts falls back to the
  // default list itself, and the screen limits how many are drawn.
  const quickPrompts = getStarterPrompts(userContext);

  return {
    messages,
    isLoading,
    error,
    sendMessage,
    quickPrompts,
  };
}

function generateId(): string {
  return `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
}
