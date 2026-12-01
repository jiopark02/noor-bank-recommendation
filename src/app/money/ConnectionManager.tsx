"use client";

import { AddBankButton, BankMonogram, PlaidExchangeStatus } from "@/components/plaid";
import type { PlaidExchangeView } from "@/components/plaid/usePlaidExchange";
import type { LinkedBankRow } from "@/lib/bankSummaryView";

interface ConnectionManagerProps {
  /** One row per listed connection (linkedBankRows), each with its status label or none. */
  rows: LinkedBankRow[];
  /** The bank whose removal is waiting for the user to confirm. */
  confirmingItemId: string | null;
  /** The bank whose removal request is running. */
  removingItemId: string | null;
  /** Why the last removal did not go through, in the server's words. */
  removeNotice: string | null;
  onAskRemove: (itemId: string) => void;
  onCancelRemove: () => void;
  onConfirmRemove: (itemId: string) => void;
  userId: string;
  /** Every connection in the list, whatever its status. */
  connectionCount: number;
  /** The screen's one exchange of a new bank's token. */
  exchange: PlaidExchangeView;
  /** The screen draws the connect card, which says the exchange itself. */
  shouldShowConnectCard: boolean;
}

/**
 * The linked banks under the accounts tab: each bank with what the summary of
 * this load said about it, a remove control that asks once more before it
 * removes, and the button to add another bank. It holds no state and makes no
 * request: the screen owns both.
 */
export default function ConnectionManager({
  rows,
  confirmingItemId,
  removingItemId,
  removeNotice,
  onAskRemove,
  onCancelRemove,
  onConfirmRemove,
  userId,
  connectionCount,
  exchange,
  shouldShowConnectCard,
}: ConnectionManagerProps) {
  return (
    <section className="mt-10 font-ui">
      <h2 className="font-display text-[20px] text-ui-ink">Linked banks</h2>
      <ul className="mt-3 rounded-ui-lg border border-ui-line">
        {/* One row per listed connection. The status line says what the
            summary of this load read from that bank, and is left out when the
            summary has nothing to say about it. The remove control is drawn
            for every row. */}
        {rows.map((row) => (
          <li
            key={row.itemId}
            className="flex items-center justify-between gap-3 px-4 py-3 border-b border-ui-line last:border-b-0"
          >
            <div className="flex items-center gap-3 min-w-0">
              <BankMonogram name={row.institutionName} />
              <div className="min-w-0">
                <p className="text-[15px] text-ui-ink truncate">{row.institutionName}</p>
                {row.statusLabel !== null && (
                  <p className="text-[13px] text-ui-muted">{row.statusLabel}</p>
                )}
              </div>
            </div>
            {confirmingItemId === row.itemId ? (
              <div className="flex items-center gap-2 flex-shrink-0">
                <button
                  type="button"
                  onClick={() => onConfirmRemove(row.itemId)}
                  disabled={removingItemId === row.itemId}
                  className="min-h-[44px] px-3 rounded-ui-sm text-[14px] text-ui-ink border border-ui-line disabled:opacity-50"
                >
                  {removingItemId === row.itemId ? "Removing…" : "Confirm"}
                </button>
                <button
                  type="button"
                  onClick={onCancelRemove}
                  disabled={removingItemId === row.itemId}
                  className="min-h-[44px] px-3 rounded-ui-sm text-[14px] text-ui-muted disabled:opacity-50"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => onAskRemove(row.itemId)}
                className="min-h-[44px] px-3 rounded-ui-sm text-[14px] text-ui-ink border border-ui-line flex-shrink-0"
              >
                Remove permanently
              </button>
            )}
          </li>
        ))}
      </ul>

      {removeNotice !== null && (
        <p className="mt-2 text-[13px] text-ui-ink">{removeNotice}</p>
      )}

      <div className="mt-4">
        {/* Keyed on the count so the button remounts when a bank is added or
            removed, which clears an error sentence left from an earlier
            attempt (a limit refusal, say). The button asks for a link token
            only when pressed, and is drawn disabled at the connection limit. */}
        <AddBankButton
          key={connectionCount}
          userId={userId}
          connectionCount={connectionCount}
          onSuccess={exchange.onLinkSuccess}
          disabled={exchange.phase === "exchanging"}
        />
        {/* The connect card says the same exchange when it is drawn (no active
            connection), so this line is left out then: one exchange, one
            status on the screen. */}
        {!shouldShowConnectCard && (
          <PlaidExchangeStatus
            exchange={exchange}
            textClassName="text-[13px] text-ui-ink mt-2"
            progressClassName="text-[13px] text-ui-muted mt-2"
          />
        )}
      </div>
    </section>
  );
}
