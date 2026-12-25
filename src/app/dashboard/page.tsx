"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { PageLayout } from "@/components/layout";
import HouseholdCard from "./HouseholdCard";
import StatusCard from "./StatusCard";
import {
  COMING_UP_TITLE,
  NET_WORTH_TITLE,
  comingUpMissingNote,
  dashboardMoney,
} from "./dashboardView";
import { buildJsonAuthorizedHeaders } from "@/lib/supabaseAuthHeaders";
import { getSupabaseBearerHeaders, readSession } from "@/lib/supabase-browser";
import {
  DASHBOARD_SESSION_RETRY,
  decideDashboardMount,
  decideLocalIdentity,
  retryUntilAnswered,
  shouldRetrySessionRead,
  waitMs,
} from "@/lib/sessionFlow";
import {
  clearLocalAuthState,
  clearPlaidLocalState,
  replaceLocalIdentity,
} from "@/lib/validation";
import { asPlainObject, readErrorMessage } from "@/lib/requestJson";
import {
  BANK_SCREEN_FETCH_TIMEOUT_MS,
  withFetchTimeout,
} from "@/lib/screenFetchTimeout";
import {
  moneyLoadStart,
  moneyLoadStep,
  type MoneyLoadMode,
} from "@/lib/moneyLoadFlow";
import {
  browserTimeZone,
  createRequestGate,
  decideBankView,
  parseFinanceSummaryResponse,
  parseSummaryNextAction,
  type ScreenNextAction,
  type ScreenSummaryResponse,
} from "@/lib/bankSummaryView";
import { parsePlanAccounts, type PlanAccount } from "@/lib/planView";

const CONNECTIONS_LOAD_FAILED = "Failed to load bank connections";
const BANK_DATA_LOAD_FAILED =
  "We couldn't load your bank data right now. Please try again in a moment.";

// A fetch that rejects and a 2xx body that does not parse are not something
// the server said, and the browser's or the parser's own wording is not for
// the screen. Both end as `message`; an error the server sent in a body is
// thrown by the callers, with its text, as before.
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

// The status card's place while there is no status: the same block on the
// surface background as the card's held-back state, with no border.
const STATUS_FRAME = "rounded-ui-lg bg-ui-surface px-4 py-4";
// The blocks under it: one line border, no background (never both).
const BLOCK_FRAME = "rounded-ui-lg border border-ui-line px-4 py-4";
// A link that ends a frame keeps its 44px tap height, and its negative bottom
// margin takes back the room that height adds under its text, so the space
// under the last line matches the frame's top padding. A link beside a
// sentence on the same line takes the room back above and below instead, so
// it stays level with the sentence whether or not it wraps under it.
const FRAME_END_LINK = "-mb-3 inline-flex min-h-[44px] items-center";
const INLINE_LINK = "-my-3 inline-flex min-h-[44px] items-center";

function isPlainRecord(value: unknown): boolean {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export default function HomePage() {
  const router = useRouter();
  const [userId, setUserId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  // The session read never answered, even after the retries. Nothing is known
  // about the session, so the page waits on the user instead of signing out.
  const [sessionDelayed, setSessionDelayed] = useState(false);
  // True only once the summary route has answered successfully in this visit.
  // Nothing else may make the figures "ready".
  const [hasMoneyData, setHasMoneyData] = useState(false);
  const [moneyError, setMoneyError] = useState<string | null>(null);
  const [hasBankConnection, setHasBankConnection] = useState(false);
  // The mount effect still records the profile's first name; this screen
  // draws none.
  const [, setUserName] = useState("there");
  // The summary route's answer for this visit. Every amount on this screen
  // comes from it, through dashboardView; the page formats nothing. Typed by
  // the fields bankSummaryView checks, so a field read here that is not
  // checked there is a type error.
  const [bank, setBank] = useState<ScreenSummaryResponse | null>(null);
  // The next step the same answer carries, checked apart from the figures:
  // null when the answer has none or it could not be read.
  const [nextAction, setNextAction] = useState<ScreenNextAction | null>(null);
  // The same answer's account list, for what the user owns and owes: null
  // when it did not fit its fields.
  const [planAccounts, setPlanAccounts] = useState<PlanAccount[] | null>(null);
  // The time zone the summary request carried, so the update line counts
  // days on the calendar the server counted in.
  const [sentTimeZone, setSentTimeZone] = useState<string | null>(null);
  // Tells an answer of the money read apart from a later read's: only the
  // read started last is applied.
  const [moneyGate] = useState(createRequestGate);

  useEffect(() => {
    // Bank data is never kept in browser storage; every figure comes from the
    // server on each visit. Earlier builds cached accounts, transactions and
    // connection details here, so drop whatever they left on this device. Runs
    // first, before any redirect or await, so every visit clears it.
    clearPlaidLocalState();

    const storedUserId = localStorage.getItem("noor_user_id");
    if (!storedUserId) {
      router.replace("/waitlist");
      return;
    }
    setUserId(storedUserId);

    try {
      const profileRaw = localStorage.getItem("noor_user_profile");
      if (profileRaw) {
        const parsed = JSON.parse(profileRaw) as { firstName?: string };
        if (parsed.firstName?.trim()) {
          setUserName(parsed.firstName.trim());
        }
      }
    } catch {
      // Ignore profile parse errors.
    }

    // Determine bank-connection state from the DB (authoritative source), not
    // localStorage — so it survives a localStorage purge (logout / new device).
    // isLoading stays true until this resolves, so the UI never flashes a
    // "not connected" state before the check completes — and it stays true on
    // the redirect to /login, so a signed-out visit never shows $0 on its way
    // out.
    let cancelled = false;
    let redirecting = false;
    (async () => {
      try {
        // The authoritative auth signal is the live Supabase session, not the
        // legacy noor_user_id cache read above. If the session has expired, clear
        // the stale cache and send the user to /login instead of rendering the
        // dashboard and firing 401s at every money/Plaid endpoint. Only "none"
        // means that: a read that never answered can come from a valid session,
        // so it is retried, and it never clears anything.
        const read = await retryUntilAnswered(
          (timeoutMs, attempt) =>
            readSession(timeoutMs, "dashboard-mount", attempt),
          shouldRetrySessionRead,
          DASHBOARD_SESSION_RETRY,
          { sleep: waitMs, isCancelled: () => cancelled }
        );
        if (cancelled) return;
        const action = decideDashboardMount(read);
        if (action === "sign-out") {
          redirecting = true;
          clearLocalAuthState();
          router.replace("/login");
          return;
        }
        if (action === "show-delayed") {
          setSessionDelayed(true);
          return;
        }
        // A cached id left by another account on this device is replaced
        // with the session's user, not acted on: the session decides who is
        // signed in.
        if (
          read.status === "session" &&
          decideLocalIdentity(storedUserId, read.session.user.id) === "replace"
        ) {
          replaceLocalIdentity(read.session.user.id);
          setUserId(read.session.user.id);
          setUserName("there");
        }

        const connectionsHeaders = await getSupabaseBearerHeaders();
        // The request and its body read run under the screen's limit: an
        // answer that never comes ends in the error state below, not on the
        // loading state.
        const payload = await withFetchTimeout(
          BANK_SCREEN_FETCH_TIMEOUT_MS,
          async (signal) => {
            const res = await fetchOrFail(
              "/api/plaid/connections",
              {
                method: "GET",
                headers: connectionsHeaders,
                signal,
              },
              CONNECTIONS_LOAD_FAILED
            );
            if (!res.ok) {
              const data = asPlainObject(await res.json().catch(() => ({})));
              throw new Error(
                readErrorMessage(data) || CONNECTIONS_LOAD_FAILED
              );
            }
            // A 200 whose body does not parse is a failed read, not an empty
            // list, and the parser's own wording is not for the screen.
            return asPlainObject(
              await readJsonOrFail(res, CONNECTIONS_LOAD_FAILED)
            );
          }
        );
        if (cancelled) return;

        // The route always sends an array of objects, empty when the user has
        // no connections. Anything else is a failed read: read as "none" it
        // would show a connected user $0.00.
        if (!Array.isArray(payload.connections)) {
          throw new Error(CONNECTIONS_LOAD_FAILED);
        }
        if (!payload.connections.every(isPlainRecord)) {
          throw new Error(CONNECTIONS_LOAD_FAILED);
        }
        const list = payload.connections as Array<{ status?: string }>;
        const hasActiveConnection = list.some(
          (connection) => connection.status === "active"
        );
        setHasBankConnection(hasActiveConnection);

        if (!hasActiveConnection) {
          setBank(null);
          setNextAction(null);
        }
      } catch (err) {
        if (cancelled) return;
        // Transient connection-check failure: surface an error rather than
        // flipping to "not connected" (which would prompt a re-link and create
        // duplicate connection rows). moneyError also hides the connect prompt.
        setMoneyError(
          err instanceof Error ? err.message : CONNECTIONS_LOAD_FAILED
        );
      } finally {
        if (!cancelled && !redirecting) setIsLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [router]);

  // One read of the money figures. `mode` is the caller's (moneyLoadFlow.ts):
  // the page's own reads are loud, and a read asked for after something on
  // the screen changed the figures is quiet, which keeps what is shown until
  // the new answer replaces it. Only the read started last is applied
  // (moneyGate), so an earlier one that answers late changes nothing. The
  // answer tells the caller whether the screen now follows the latest state.
  const fetchLiveMoneyData = useCallback(async (mode: MoneyLoadMode): Promise<boolean> => {
    const token = moneyGate.begin();
    if (!userId || !hasBankConnection) {
      setBank(null);
      setNextAction(null);
      setPlanAccounts(null);
      return true;
    }

    // A loud read drops the previous answer first, so nothing from an earlier
    // load is drawn while this one runs or after it fails. A quiet read leaves
    // it in place: the status card stays as it is, open or closed.
    if (moneyLoadStart(mode).dropPrevious) {
      setHasMoneyData(false);
      setMoneyError(null);
      setBank(null);
      setNextAction(null);
      setPlanAccounts(null);
    }

    let figuresCurrent = true;
    try {
      const plaidHeaders = buildJsonAuthorizedHeaders(
        await getSupabaseBearerHeaders()
      );
      // Read once: the zone sent is the zone the update line counts in.
      const timeZone = browserTimeZone();

      // The request and its body read run under the screen's limit, so a
      // summary that never answers ends as a failed load, not on the loading
      // state.
      await withFetchTimeout(BANK_SCREEN_FETCH_TIMEOUT_MS, async (signal) => {
        const summaryRes = await fetchOrFail(
          "/api/finance/summary",
          {
            method: "POST",
            headers: plaidHeaders,
            body: JSON.stringify({ timeZone }),
            signal,
          },
          BANK_DATA_LOAD_FAILED
        );

        if (!summaryRes.ok) {
          const data = asPlainObject(await summaryRes.json().catch(() => ({})));
          throw new Error(readErrorMessage(data) || BANK_DATA_LOAD_FAILED);
        }

        // A 2xx body of the wrong shape is a failed read, never an empty one:
        // read as empty it would show $0.00 as if it were the user's real
        // figure.
        const body = await readJsonOrFail(summaryRes, BANK_DATA_LOAD_FAILED);
        const parsed = parseFinanceSummaryResponse(body);
        if (parsed === null) {
          throw new Error(BANK_DATA_LOAD_FAILED);
        }

        // An answer to a read that is no longer the latest is not drawn.
        const step = moneyLoadStep(mode, moneyGate.isCurrent(token), { kind: "loaded" });
        figuresCurrent = step.figuresCurrent;
        if (step.kind !== "replace") return;

        setBank(parsed);
        // Read from the same body, after the figures: a next step that could
        // not be read is null here and changes nothing above.
        setNextAction(parseSummaryNextAction(body));
        // The same body's accounts, checked by their own list: a list that
        // does not fit is null, which the net-worth line says it could not
        // work out.
        setPlanAccounts(parsePlanAccounts(body));
        setSentTimeZone(timeZone);
        setHasMoneyData(true);
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to sync bank data";

      const step = moneyLoadStep(
        mode,
        moneyGate.isCurrent(token),
        /no active bank connection/i.test(message)
          ? { kind: "no_connection" }
          : { kind: "failed", message }
      );
      figuresCurrent = step.figuresCurrent;
      if (step.kind === "no_connection") {
        // Not a failed read: the route answers this only after reading the
        // connections and finding none active (a failed read is a generic
        // 500). Show the no-connection state, not an error, and clear only
        // what this screen holds in memory. A quiet read shows it too.
        setMoneyError(null);
        setHasBankConnection(false);
        setBank(null);
        setNextAction(null);
        setPlanAccounts(null);
      } else if (step.kind === "screen_error") {
        setMoneyError(step.message);
      }
      // Otherwise nothing changes: the read was superseded, or it was a
      // quiet one that failed, which leaves the figures already shown.
    }
    return figuresCurrent;
  }, [userId, hasBankConnection, moneyGate]);

  useEffect(() => {
    if (!isLoading) {
      void fetchLiveMoneyData("loud");
    }
  }, [isLoading, fetchLiveMoneyData]);

  const view = decideBankView({
    hasActiveConnection: hasBankConnection,
    fetchState: moneyError ? "failed" : hasMoneyData ? "loaded" : "loading",
    response: bank,
  });
  // Everything drawn from bank data is decided by dashboardView from this
  // load; the page lays it out and formats no amount. A failed load is one
  // fixed sentence there, so no text from the server reaches the screen.
  const money = dashboardMoney({
    view,
    response: bank,
    planAccounts,
    nextAction,
    timeZone: sentTimeZone,
    now: new Date(),
  });
  // The banks the figures leave out, named in the Coming up block as Money
  // names them; null unless the figures are ready and a bank was not read.
  const comingUpNote = comingUpMissingNote(money, view);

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
      <div className="min-h-screen flex items-center justify-center bg-white font-ui">
        <div className="flex flex-col items-center gap-3" role="status">
          <div className="w-6 h-6 border-2 border-ui-line border-t-ui-ink rounded-full animate-spin" />
          <p className="text-[14px] text-ui-muted">Loading your dashboard...</p>
        </div>
      </div>
    );
  }

  return (
    <PageLayout>
      <section className="flex flex-col gap-10 font-ui">
        <h1 className="sr-only">Dashboard</h1>
        {/* The update line belongs to the status card: they share one child
            of the section, with no gap, so the section's gap between blocks
            is not added under a row that is already 44px tall for its link.
            The row keeps that height with or without the link, so it looks
            the same either way. */}
        {money.kind === "ready" && (
          <div className="flex flex-col">
            {(money.updated !== null || money.reconnect !== null) && (
              <div className="flex min-h-[44px] items-center gap-3 text-[13px] text-ui-muted">
                {money.updated !== null && <p>{money.updated}</p>}
                {money.reconnect !== null && (
                  <Link
                    href={money.reconnect.href}
                    className="inline-flex min-h-[44px] items-center text-ui-ink underline underline-offset-2"
                  >
                    {money.reconnect.label}
                  </Link>
                )}
              </div>
            )}
            {money.notes.map((note) => (
              <p key={note} className="mb-3 text-[13px] text-ui-muted">
                {note}
              </p>
            ))}
            <StatusCard status={money.status} onFloorSaved={fetchLiveMoneyData} />
          </div>
        )}

        {money.kind === "loading" && (
          <div className={STATUS_FRAME}>
            <p className="text-[15px] text-ui-muted" role="status">
              {money.line}
            </p>
          </div>
        )}

        {money.kind === "unavailable" && (
          <div className={`${STATUS_FRAME} flex flex-wrap items-center gap-x-3`}>
            <p className="text-[15px] text-ui-ink">{money.line}</p>
            {money.reconnect !== null && (
              <Link
                href={money.reconnect.href}
                className={`${INLINE_LINK} text-[15px] text-ui-ink underline underline-offset-2`}
              >
                {money.reconnect.label}
              </Link>
            )}
          </div>
        )}

        {money.kind === "none" && (
          <div className={STATUS_FRAME}>
            <p className="text-[15px] text-ui-ink">{money.line}</p>
            <Link
              href={money.link.href}
              className={`mt-1 ${FRAME_END_LINK} text-[15px] text-ui-ink underline underline-offset-2`}
            >
              {money.link.label}
            </Link>
          </div>
        )}

        {/* Drawn in every state: the frame and the title stay, and an empty
            block says what is missing (dashboardView decides each line).
            Every block title has the same size and ink; a sentence saying
            what is missing is muted, so a block with figures or rows reads
            apart from one without. */}
        <div className={BLOCK_FRAME}>
          <h2 className="font-display text-[20px] text-ui-ink">{COMING_UP_TITLE}</h2>
          {money.comingUp.kind === "rows" && (
            <>
              <ul className="mt-3">
                {money.comingUp.rows.map((row) => (
                  <li key={row.key} className="flex items-center gap-3 py-2">
                    <span
                      aria-hidden="true"
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-ui-surface text-[14px] text-ui-ink"
                    >
                      {row.initial}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[15px] text-ui-ink">{row.name}</p>
                      <p className="text-[13px] text-ui-muted">{row.date}</p>
                    </div>
                    <p className="shrink-0 text-[15px] text-ui-ink ui-amount">{row.amount}</p>
                  </li>
                ))}
              </ul>
              {comingUpNote !== null && (
                <p className="mt-1 text-[13px] text-ui-muted">{comingUpNote}</p>
              )}
              <Link
                href={money.comingUp.href}
                className={`${FRAME_END_LINK} text-[14px] text-ui-ink underline underline-offset-2`}
              >
                {money.comingUp.allLabel}
              </Link>
            </>
          )}
          {money.comingUp.kind === "line" && (
            <>
              <p className="mt-2 text-[15px] text-ui-muted">{money.comingUp.line}</p>
              {comingUpNote !== null && (
                <p className="mt-1 text-[13px] text-ui-muted">{comingUpNote}</p>
              )}
              {money.comingUp.link !== null && (
                <Link
                  href={money.comingUp.link.href}
                  className={`${FRAME_END_LINK} text-[14px] text-ui-ink underline underline-offset-2`}
                >
                  {money.comingUp.link.label}
                </Link>
              )}
            </>
          )}
        </div>

        <div className={BLOCK_FRAME}>
          <h2 className="font-display text-[20px] text-ui-ink">{NET_WORTH_TITLE}</h2>
          {money.netWorth.kind === "amount" && (
            <p className="mt-1 font-display text-[28px] leading-tight text-ui-ink">
              {money.netWorth.amount}
            </p>
          )}
          {money.netWorth.kind === "lines" &&
            money.netWorth.lines.map((line, i) => (
              <p key={`${i}-${line}`} className="mt-2 text-[15px] text-ui-muted">
                {line}
              </p>
            ))}
          {money.netWorth.kind !== "blank" &&
            money.netWorth.notCounted.map((line, i) => (
              <p key={`${i}-${line}`} className="mt-1 text-[13px] text-ui-muted">
                {line}
              </p>
            ))}
        </div>

        <HouseholdCard />
      </section>
    </PageLayout>
  );
}
