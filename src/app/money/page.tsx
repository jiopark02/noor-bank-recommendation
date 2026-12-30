"use client";

import React, { useState, useEffect, useCallback, useRef } from "react";
import { useRouter } from "next/navigation";
import { PageLayout } from "@/components/layout";
import SharePrompt from "@/app/settings/household/SharePrompt";
import {
  ConnectBankCard,
  PlaidLinkButton,
  usePlaidExchange,
} from "@/components/plaid";
import { linkedAccountTotal } from "@/components/plaid/connectionLimit";
import { usePlaidConnections } from "@/hooks/usePlaidConnections";
import { buildJsonAuthorizedHeaders } from "@/lib/supabaseAuthHeaders";
import { getSupabaseBearerHeaders, readSession } from "@/lib/supabase-browser";
import {
  PROTECTED_SESSION_RETRY,
  decideProtectedMount,
  retryUntilAnswered,
  shouldRetrySessionRead,
  waitMs,
} from "@/lib/sessionFlow";
import { clearLocalAuthState } from "@/lib/validation";
import {
  asPlainObject,
  readErrorMessage,
  readString,
} from "@/lib/requestJson";
import {
  BANK_SCREEN_FETCH_TIMEOUT_MS,
  withFetchTimeout,
} from "@/lib/screenFetchTimeout";
import type { RelinkNotice } from "@/lib/plaidRelinkFlow";
import {
  bankActionLines,
  browserTimeZone,
  createRequestGate,
  decideBankView,
  describeBankAction,
  isNoActiveConnectionMessage,
  linkedBankRows,
  parseFinanceSummaryResponse,
  parseSummaryInsights,
  parseSummaryTransactions,
  summaryLoadInputs,
  type MoneyDisplayState,
  type ScreenInsights,
  type ScreenSummaryResponse,
  type ScreenTransaction,
} from "@/lib/bankSummaryView";
import { parsePlanAccounts, type PlanAccount } from "@/lib/planView";
import {
  accountsTab,
  cashFlowTab,
  debtTab,
  moneyLoadFailedLine,
  moneyUpdatedLine,
  spendChart,
  spendTab,
} from "./moneyView";
import AccountsTab from "./AccountsTab";
import CashFlowTab from "./CashFlowTab";
import ConnectionManager from "./ConnectionManager";
import DebtTab from "./DebtTab";
import SpendTab from "./SpendTab";
import {
  REMOVE_IDLE,
  bankRemovedLine,
  removeFlowAsk,
  removeFlowCancel,
  removeFlowConfirm,
  removeFailureNotice,
  removeFlowDone,
  removeLocked,
  removedBankName,
  type RemoveFlow,
} from "./removeFlow";

type TabId = "accounts" | "cash_flow" | "spend" | "debt";

const TABS: { id: TabId; label: string }[] = [
  { id: "accounts", label: "Accounts" },
  { id: "cash_flow", label: "Cash flow" },
  { id: "spend", label: "Spend" },
  { id: "debt", label: "Debt" },
];

const BANK_DATA_LOAD_FAILED =
  "We couldn't load your bank data right now. Please try again in a moment.";

// A fetch that rejects and a 2xx body that does not parse are not something
// the server said, and the browser's or the parser's own wording is not for
// the screen. Both end as `message`; an error the server sent in a body is
// thrown by the caller, with its text. The dashboard follows the same rule.
async function fetchOrFail(
  input: string,
  init: RequestInit,
  message: string
): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch {
    throw new Error(message);
  }
}

async function readJsonOrFail(res: Response, message: string): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    throw new Error(message);
  }
}

export default function MoneyPage() {
  const router = useRouter();
  const [userId, setUserId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [sessionDelayed, setSessionDelayed] = useState(false);
  const [activeTab, setActiveTab] = useState<TabId>("accounts");
  // The summary route's answer for this load. Every amount and account on this
  // screen comes from it; moneyView writes every sentence and amount.
  // Typed by the fields bankSummaryView checks, so a field read here that is
  // not checked there is a type error.
  const [bank, setBank] = useState<ScreenSummaryResponse | null>(null);
  // The transaction list from the same answer, checked apart from the
  // figures: null means the list could not be read, never an empty list.
  const [transactionList, setTransactionList] = useState<
    ScreenTransaction[] | null
  >(null);
  // From the same answer, each checked apart from the figures: the accounts
  // as the plan reads them (null: they did not fit their fields), the
  // insights (null: none, or not fitting), and the time zone the request
  // carried, so the screen's dates follow the calendar the server counted in.
  const [planAccounts, setPlanAccounts] = useState<PlanAccount[] | null>(null);
  const [insights, setInsights] = useState<ScreenInsights | null>(null);
  const [sentTimeZone, setSentTimeZone] = useState<string | null>(null);
  // True only once the summary route has answered successfully in this load.
  const [hasMoneyData, setHasMoneyData] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Only the answer to the latest load is drawn: a load that answers after a
  // later one has started is dropped.
  const [requestGate] = useState(createRequestGate);
  const [isLoadingData, setIsLoadingData] = useState(false);
  const [relinkItemId, setRelinkItemId] = useState<string | null>(null);
  const [relinkToken, setRelinkToken] = useState<string | null>(null);
  const [isPreparingRelink, setIsPreparingRelink] = useState(false);
  // The bank whose re-link did not go through, and why. Shown next to that
  // bank only; it is not a failed load, and the figures and other banks' lines
  // stay.
  const [relinkNotice, setRelinkNotice] = useState<RelinkNotice | null>(null);
  // Removing a bank, step by step (removeFlow): asked, confirmed, running.
  // The ref holds the same value for the handlers, so a second press made
  // before the screen re-renders reads the step the first press left.
  const [removeFlow, setRemoveFlowState] = useState<RemoveFlow>(REMOVE_IDLE);
  const removeFlowRef = useRef<RemoveFlow>(REMOVE_IDLE);
  const setRemoveFlow = useCallback((next: RemoveFlow) => {
    removeFlowRef.current = next;
    setRemoveFlowState(next);
  }, []);
  // A failed removal had no channel to the user at all before this: the hook
  // set its shared `error`,
  // which this page reads only as a boolean, so the bank silently stayed in the
  // list with no explanation.
  const [removeNotice, setRemoveNotice] = useState<string | null>(null);
  const [sharePromptKey, setSharePromptKey] = useState(0);

  // Use the Plaid connections hook
  const plaidConnections = usePlaidConnections(userId);
  // Stable across renders (a callback keyed on userId inside the hook), unlike
  // the hook's return object, so loaders can depend on it without re-running
  // the fetch effect on every render.
  const refetchConnections = plaidConnections.refetch;

  // Initialize user. noor_user_id is only a legacy synchronous cache; the live
  // Supabase session is the source of truth. Verify it before rendering so an
  // ended session redirects cleanly to /login instead of showing the page
  // with every Plaid endpoint returning 401. Only a clean "none" means that: a
  // read that never answered can come from a valid session, so it is retried,
  // then shown as a delay, and it never clears anything.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const storedUserId = localStorage.getItem("noor_user_id");
      if (!storedUserId) {
        router.push("/welcome");
        return;
      }
      const read = await retryUntilAnswered(
        (timeoutMs, attempt) => readSession(timeoutMs, "money-mount", attempt),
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
      setUserId(read.session.user.id);
      setIsLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [router]);

  // The figures, accounts, transactions, insights and connection statuses,
  // all from one read. A failure here is shown as a failed load (one fixed
  // sentence, no amount), never as an empty one. `token` is this load's; an
  // answer for an earlier load is dropped, so it can never cover a later one.
  const loadSummary = useCallback(
    async (headers: HeadersInit, token: number) => {
      try {
        // Read once: the zone sent is the zone the screen's dates are read in.
        const timeZone = browserTimeZone();
        // The request and its body read run under the screen's limit, so a
        // summary that never answers ends as a failed load, not on the
        // loading state.
        // A stale load's error answer returns nothing from here; the check
        // after the parse then drops it.
        const body = await withFetchTimeout(
          BANK_SCREEN_FETCH_TIMEOUT_MS,
          async (signal) => {
            const res = await fetchOrFail(
              "/api/finance/summary",
              {
                method: "POST",
                headers,
                body: JSON.stringify({ timeZone, includeTransactions: true }),
                signal,
              },
              BANK_DATA_LOAD_FAILED
            );

            if (!res.ok) {
              const data = asPlainObject(await res.json().catch(() => ({})));
              if (!requestGate.isCurrent(token)) return;
              const errText = readString(data, "error") ?? null;
              if (isNoActiveConnectionMessage(errText)) {
                // Re-pull the connection list, which the server reads from the
                // database, the only place the list of linked banks lives. A
                // bank's status line is not taken from that list: it comes from
                // a summary that loaded.
                refetchConnections();
              }
              throw new Error(readErrorMessage(data) || BANK_DATA_LOAD_FAILED);
            }

            return readJsonOrFail(res, BANK_DATA_LOAD_FAILED);
          }
        );

        const parsed = parseFinanceSummaryResponse(body);
        if (!requestGate.isCurrent(token)) return;
        if (parsed === null) {
          throw new Error(BANK_DATA_LOAD_FAILED);
        }
        setBank(parsed);
        // A list that does not read leaves the figures as they are; only the
        // list area says it could not be loaded. The same holds for the
        // accounts as the plan reads them and for the insights.
        setTransactionList(parseSummaryTransactions(body));
        setPlanAccounts(parsePlanAccounts(body));
        setInsights(parseSummaryInsights(body));
        setSentTimeZone(timeZone);
        setHasMoneyData(true);
      } catch (err) {
        if (!requestGate.isCurrent(token)) return;
        setError(err instanceof Error ? err.message : BANK_DATA_LOAD_FAILED);
      }
    },
    [refetchConnections, requestGate]
  );

  const fetchData = useCallback(async () => {
    // Every call starts a new load, so whatever an earlier one answers later
    // is dropped, including after the branch below.
    const token = requestGate.begin();
    if (!userId || !plaidConnections.hasActive) {
      setBank(null);
      setTransactionList(null);
      setPlanAccounts(null);
      setInsights(null);
      setIsLoadingData(false);
      return;
    }

    // Drop the previous answer first, so nothing from an earlier load is drawn
    // while this one runs or after it fails.
    setHasMoneyData(false);
    setError(null);
    setBank(null);
    setTransactionList(null);
    setPlanAccounts(null);
    setInsights(null);
    setRelinkNotice(null);
    setIsLoadingData(true);

    try {
      const plaidHeaders = buildJsonAuthorizedHeaders(
        await getSupabaseBearerHeaders()
      );
      await loadSummary(plaidHeaders, token);
    } catch (err) {
      console.error("Error fetching data:", err);
      // Not something the server said: a fixed sentence, not the error's own.
      if (requestGate.isCurrent(token)) setError(BANK_DATA_LOAD_FAILED);
    } finally {
      if (requestGate.isCurrent(token)) setIsLoadingData(false);
    }
  }, [userId, plaidConnections.hasActive, loadSummary, requestGate]);

  // Fetch data when the user connects a bank
  useEffect(() => {
    if (userId && plaidConnections.hasActive) {
      fetchData();
    }
  }, [userId, plaidConnections.hasActive, fetchData]);

  // Handle new bank connection
  const handleBankConnected = useCallback(() => {
    setRelinkItemId(null);
    setRelinkToken(null);
    setError(null);
    plaidConnections.refetch();
  }, [plaidConnections]);

  // Re-link one bank: the item id comes from the connection the summary
  // reported as needing a new login, never from a position in a list. A failed
  // request is recorded against that bank only, with the reason the hook
  // returned. The hook does not throw; the catch is for a broken contract.
  const handleRelink = useCallback(
    async (itemId: string) => {
      // No re-link starts while a bank is being removed.
      if (removeLocked(removeFlowRef.current)) return;
      try {
        setRelinkItemId(itemId);
        setRelinkToken(null);
        setRelinkNotice(null);
        setIsPreparingRelink(true);
        const result = await plaidConnections.relink(itemId);
        if (result.ok) {
          setRelinkToken(result.token);
        } else {
          setRelinkNotice({ itemId, kind: result.kind });
        }
      } catch (err) {
        console.error("Relink failed:", err);
        setRelinkNotice({ itemId, kind: "start_failed" });
      } finally {
        setIsPreparingRelink(false);
      }
    },
    [plaidConnections]
  );

  // Update mode repairs the existing Item's login in place: its access token
  // does not change, so there is nothing to exchange and nothing to store. The
  // public token Link hands back here is deliberately not sent anywhere.
  //
  // fetchData() is called explicitly because a re-link leaves hasActive
  // unchanged, so the hasActive-dependent fetch effect would not re-run. The
  // share prompt reads again too: the bank it asks about may be this one.
  const handleRelinkSuccess = useCallback(async () => {
    setRelinkToken(null);
    handleBankConnected();
    setSharePromptKey((k) => k + 1);
    await fetchData();
  }, [handleBankConnected, fetchData]);

  // A re-link token serves one Link session. Closing Link drops it, so the
  // re-link button comes back and the next press asks for a new token. When
  // Link closed reporting an error, that bank's line says the re-link did not
  // finish; when the user closed it, nothing is said. Whether there was an
  // error is all this screen is told about the exit.
  const handleRelinkExit = useCallback(
    (exitedWithError: boolean) => {
      setRelinkToken(null);
      if (exitedWithError && relinkItemId) {
        setRelinkNotice({ itemId: relinkItemId, kind: "link_exit_error" });
      }
    },
    [relinkItemId]
  );

  // Remove the bank being confirmed, and only that one: removeFlowConfirm
  // names it, and gives no bank at all unless the confirm step is showing, so
  // no press can send a request the user did not confirm. While it runs, the
  // other bank controls are locked (removeLocked).
  //
  // The route revokes the Plaid Item first and deletes the row only if that
  // succeeded. A failure answered by the server means the bank is still
  // connected, and the notice says why. A request that ended without an
  // answer (the screen's limit, a dropped connection) may have gone through
  // on the server anyway, so after any failure the list and the figures are
  // read again: the list then shows whether the bank is still there.
  //
  // On success the hook re-fetches connections; fetchData() is ALSO called
  // because removing one of several banks leaves hasActive unchanged, so the
  // hasActive-dependent fetch effect would not re-run on its own. The share
  // prompt reads again: the bank it asks about may be the one removed.
  const handleRemoveConnection = useCallback(async () => {
    const step = removeFlowConfirm(removeFlowRef.current);
    if (step.request === null) return;
    // The confirmed row's name, read from the list this press was made on,
    // before the request: the row is gone once the removal goes through.
    const removedName = removedBankName(plaidConnections.connections, step.request);
    setRemoveFlow(step.next);
    setRemoveNotice(null);
    try {
      const result = await plaidConnections.disconnect(step.request);
      // Whether the bank is gone: the route said so, or the list read again
      // after a failed answer no longer holds it.
      let removed = result.ok;
      if (!result.ok) {
        // The server's wording, rendered as-is. It has already picked between
        // "try again" and "this one is on us"; do not re-derive that here.
        // It is drawn only once the list has been read again: a bank the
        // list no longer holds was removed after all, and a request the
        // screen's limit cut off may still finish; removeFailureNotice alone
        // decides which line. The decision reads the list this read
        // returned, never the list the screen last drew.
        const relisted = await refetchConnections();
        const notice = removeFailureNotice(step.request, result.message, relisted, {
          institutionName: removedName,
          timedOut: result.timedOut,
        });
        setRemoveNotice(notice);
        removed = notice === bankRemovedLine(removedName);
      }
      // A bank that is gone, however it was learned, takes its sharing
      // question with it.
      if (removed) setSharePromptKey((k) => k + 1);
      await fetchData();
    } finally {
      setRemoveFlow(removeFlowDone());
    }
  }, [plaidConnections, fetchData, refetchConnections, setRemoveFlow]);

  const handleAskRemove = useCallback(
    (itemId: string) => setRemoveFlow(removeFlowAsk(removeFlowRef.current, itemId)),
    [setRemoveFlow]
  );
  const handleCancelRemove = useCallback(
    () => setRemoveFlow(removeFlowCancel(removeFlowRef.current)),
    [setRemoveFlow]
  );

  // A new bank, from the empty-state card or from the compact button in the
  // connection list. Both hand Link's public token to this one exchange, which
  // sends it only with a session's access token and keeps it in memory while
  // it can still be tried again. It lives here, in the screen, because both of
  // those blocks are unmounted while the connection list reloads.
  //
  // fetchData() is called explicitly because adding a second bank leaves
  // hasActive unchanged, so the hasActive-dependent fetch effect would not
  // re-run on its own.
  const handleExchangeConnected = useCallback(() => {
    // A line about an earlier removal is not about the list a new bank makes.
    setRemoveNotice(null);
    handleBankConnected();
    void fetchData();
    setSharePromptKey((k) => k + 1);
  }, [handleBankConnected, fetchData]);

  const bankExchange = usePlaidExchange({
    userId,
    knownConnections: plaidConnections.connections,
    onConnected: handleExchangeConnected,
  });

  // Only prompt to connect once we've actually determined there is no
  // connection. While the connection check is loading, or if it failed with a
  // transient error, suppress the card — otherwise a temporary hiccup would push
  // the user to re-link and create duplicate connection rows.
  const shouldShowConnectCard =
    !!userId &&
    !plaidConnections.isLoading &&
    !plaidConnections.error &&
    (!plaidConnections.hasActive || isNoActiveConnectionMessage(error));

  const view = decideBankView({
    ...summaryLoadInputs({
      connectionsLoading: plaidConnections.isLoading,
      connectionsFailed: !!plaidConnections.error,
      hasActiveConnection: plaidConnections.hasActive,
      loadError: error,
      hasData: hasMoneyData,
    }),
    response: bank,
  });
  const moneyDisplay: MoneyDisplayState = view.figures;
  // While a bank is being removed, no other bank control starts anything.
  const removing = removeLocked(removeFlow);
  // The failed-load box draws one fixed sentence, never the server's words.
  const loadFailedMessage = moneyLoadFailedLine(moneyDisplay, error);
  const updatedLine = moneyUpdatedLine(view, bank, sentTimeZone);
  // Every tab is decided by moneyView from this load's answer only; none
  // draws an amount unless the figures are ready.
  const accounts = accountsTab(view, bank, planAccounts);
  const cashFlow = cashFlowTab(view, insights);
  const spend = spendTab(view, bank, transactionList);
  const spendingChart = spendChart(insights);
  const debt = debtTab(view, bank, planAccounts, insights);

  // Reloads rather than reading again: a client whose auth read has hung stays
  // hung until the page recreates it.
  if (sessionDelayed) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-white px-6 font-ui">
        <div className="max-w-sm w-full text-center">
          <h1 className="font-display text-[24px] text-ui-ink mb-2">
            We couldn&apos;t confirm your sign-in
          </h1>
          <p className="text-[15px] text-ui-muted mb-6">
            Please check your connection and try again.
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="w-full min-h-[44px] bg-ui-ink text-white rounded-ui-lg text-[15px]"
          >
            Try again
          </button>
        </div>
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-white" role="status" aria-label="Loading">
        <div className="w-6 h-6 border-2 border-ui-line border-t-ui-ink rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <PageLayout>
      <header className="mb-6 font-ui">
        <h1 className="font-display text-[30px] text-ui-ink">Money</h1>
        {updatedLine !== null && (
          <p className="mt-1 text-[13px] text-ui-muted">{updatedLine}</p>
        )}
      </header>

      <SharePrompt refreshKey={sharePromptKey} />

      {isLoadingData && (
        <p className="mb-4 font-ui text-[14px] text-ui-muted" role="status">
          Syncing your latest bank data...
        </p>
      )}

      {loadFailedMessage && (
        <div className="mb-4 rounded-ui-lg bg-ui-dangerSoft px-4 py-3 font-ui">
          <p className="text-[14px] text-ui-ink">{loadFailedMessage}</p>
        </div>
      )}

      {/* Outside the tabs: a re-link's Link session must not end when the
          user moves between tabs. */}
      {view.actions.length > 0 && (
        <div className="mb-4 rounded-ui-lg bg-ui-dangerSoft px-4 py-3 space-y-3 font-ui">
          {bankActionLines(view.actions, relinkNotice).map(
            ({ action, relinkError }) => (
            <div key={action.itemId}>
              <p className="text-[14px] text-ui-ink">
                {describeBankAction(action)}
              </p>
              {relinkError && (
                <p className="mt-1 text-[13px] text-ui-ink">{relinkError}</p>
              )}
              {action.kind === "relink" &&
                !(relinkToken && relinkItemId === action.itemId) && (
                  <button
                    onClick={() => handleRelink(action.itemId)}
                    disabled={isPreparingRelink || removing}
                    className="mt-2 min-h-[44px] rounded-ui-lg bg-ui-ink px-4 text-[14px] text-white disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {isPreparingRelink && relinkItemId === action.itemId
                      ? "Preparing re-link..."
                      : `Re-link ${action.institutionName}`}
                  </button>
                )}
              {action.kind === "relink" &&
                relinkToken &&
                relinkItemId === action.itemId &&
                userId && (
                  <div className="mt-2">
                    <PlaidLinkButton
                      userId={userId}
                      linkTokenOverride={relinkToken}
                      onSuccess={handleRelinkSuccess}
                      onExit={handleRelinkExit}
                      disabled={removing}
                      className="min-h-[44px] rounded-ui-lg bg-ui-ink px-4 text-[14px] text-white disabled:opacity-60"
                    >
                      Complete bank re-link
                    </PlaidLinkButton>
                  </div>
                )}
              {action.kind === "retry" && (
                <button
                  type="button"
                  onClick={() => fetchData()}
                  className="mt-2 min-h-[44px] rounded-ui-lg border border-ui-line bg-white px-4 text-[14px] text-ui-ink"
                >
                  Try again
                </button>
              )}
            </div>
            )
          )}
        </div>
      )}

      {/* The line about the last removal, drawn here only: outside the tabs,
          so it shows on whichever tab is open when the removal ends, and
          whether or not any bank is left. */}
      {removeNotice !== null && (
        <p className="mb-4 font-ui text-[14px] text-ui-ink" role="status">
          {removeNotice}
        </p>
      )}

      {shouldShowConnectCard && (
        <div className="mb-6">
          <ConnectBankCard
            userId={userId}
            exchange={bankExchange}
          />
        </div>
      )}

      <div
        role="tablist"
        aria-label="Money"
        className="grid grid-cols-4 gap-1 rounded-ui-lg bg-ui-surface p-1 font-ui"
      >
        {TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            onClick={() => setActiveTab(tab.id)}
            className={`min-h-[44px] rounded-ui-sm text-[13px] ${
              activeTab === tab.id ? "bg-white text-ui-ink" : "text-ui-muted"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {activeTab === "accounts" && (
        <>
          {userId && plaidConnections.connections.length > 0 && (
            <ConnectionManager
              rows={linkedBankRows(plaidConnections.connections, bank)}
              removeFlow={removeFlow}
              locked={removing}
              onAskRemove={handleAskRemove}
              onCancelRemove={handleCancelRemove}
              onConfirmRemove={handleRemoveConnection}
              userId={userId}
              connectionCount={plaidConnections.connections.length}
              linkedAccountCount={linkedAccountTotal(plaidConnections.connections)}
              exchange={bankExchange}
              shouldShowConnectCard={shouldShowConnectCard}
            />
          )}
          <AccountsTab tab={accounts} />
        </>
      )}
      {activeTab === "cash_flow" && <CashFlowTab tab={cashFlow} />}
      {activeTab === "spend" && <SpendTab tab={spend} chart={spendingChart} />}
      {activeTab === "debt" && <DebtTab tab={debt} />}
    </PageLayout>
  );
}
