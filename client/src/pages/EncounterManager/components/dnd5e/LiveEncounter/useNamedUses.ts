import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { WizardLiveCommand } from "shared/DTO/pcSheets/wizard.js";
import type { PcPoolId } from "shared/DTO/pcSheets/types.js";
import type { ReactionRequest } from "shared/DTO/pcSheets/reactions.js";
import type { PcArtificerCommand } from "shared/DTO/pcSheets/artificer.js";
import type { PcDruidCommand } from "shared/DTO/pcSheets/druid.js";
import { isPcTrade } from "shared/domain/encounters/dnd5e/pcTrade.js";
import type { MarkMoveRequest, CastRequest, TradeRequest } from "../../../services/dnd5e/Actions/CombatActions.js";
import type { DnD5eEncounterActions } from "../../../services/dnd5e/DnD5eEncounterActions.js";

/** What the server said about one use. `unanswered`: no reply came, and the board has been read again as far as it could. */
export type UseAnswer = { kind: "applied" } | { kind: "refused"; message: string } | { kind: "unanswered" };

const isTradeRequest = (request: CastRequest | TradeRequest): request is TradeRequest => isPcTrade(request.command);

const tradeId = (scope: string, targetId: number, poolId: PcPoolId) => `${scope}/${targetId}/${poolId}`;

/** The one use at a time that this page sends, and the one whose reply was lost. A use is never sent a second time by
 * itself. The same trade pressed again goes out as the request whose answer was lost, so it counts once. That one is kept
 * here and not in the sheet, whose controls leave while the board is paused. */
export function useNamedUses({ scope, actions, syncs, held, readFailed, lastSendUnconfirmed, lastSendUnsent, rejoin }: {
  /** The board, run and account a lost reply belongs to. */
  scope: string;
  actions: DnD5eEncounterActions | undefined;
  /** Server states committed this visit. */
  syncs: number;
  held: boolean;
  readFailed: boolean;
  lastSendUnconfirmed: () => boolean;
  lastSendUnsent: () => boolean;
  rejoin: () => Promise<boolean>;
}) {
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const [lost, setLost] = useState<{ scope: string; label: string; since: number }>();
  const reads = useRef(syncs);
  useLayoutEffect(() => { reads.current = syncs; }, [syncs]);
  /** By character and counter, the trade that was sent last and has no answer. It is not for another turn of the board. */
  const [trades] = useState(() => new Map<string, { turn: number | undefined; choice: string; key: symbol; request: TradeRequest }>());
  const own = lost?.scope === scope ? lost : undefined;
  // Until the whole board has come back, nothing about the use is known, and nothing says otherwise.
  const read = !own ? undefined : syncs > own.since && !held ? "done" as const : readFailed ? "failed" as const : "reading" as const;

  const send = useCallback(async (label: string, targetId: number, request: ReactionRequest | CastRequest | TradeRequest | MarkMoveRequest | WizardLiveCommand | PcDruidCommand | PcArtificerCommand, version: number, turn?: number): Promise<UseAnswer> => {
    if (!actions || sending.current) return { kind: "refused", message: "Another use is still being sent. Nothing was sent." };
    sending.current = true;
    setBusy(true);
    setLost(undefined);
    const trade = "command" in request && isTradeRequest(request) ? request : undefined;
    const id = trade && tradeId(scope, targetId, trade.command.poolId);
    let draft = id === undefined ? undefined : trades.get(id);
    if (trade && id !== undefined) {
      // Without the revisions and what was seen of the turn: both can have been read again between two presses.
      const choice = JSON.stringify([{ ...trade.command, expected: undefined }, trade.spends?.kind]);
      if (!draft || draft.turn !== turn || draft.choice !== choice) draft = { turn, choice, key: Symbol("trade"), request: trade };
      trades.set(id, draft);
    }
    try {
      if ("applicationId" in request) await actions.combat.moveMark(targetId, request, version);
      else if ("command" in request) await (isTradeRequest(request) ? actions.combat.useTrade(targetId, request, version, draft?.key)
        : actions.combat.useCast(targetId, request, version));
      else if (!("kind" in request)) await actions.combat.useReaction(targetId, request, version);
      else if (request.kind === "artificer") await actions.combat.useArtificer(targetId, request, version);
      else if (request.kind === "druid") await actions.combat.useDruid(targetId, request, version);
      else await actions.combat.useWizard(targetId, request, version);
      if (id !== undefined) trades.delete(id);
      return { kind: "applied" };
    } catch (error) {
      // What never left says nothing about the one before it.
      if (id !== undefined && !lastSendUnconfirmed() && !lastSendUnsent()) trades.delete(id);
      if (!lastSendUnconfirmed()) return { kind: "refused", message: error instanceof Error ? error.message : "The use was refused." };
      setLost({ scope, label, since: reads.current });
      await rejoin();
      return { kind: "unanswered" };
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }, [actions, scope, trades, lastSendUnconfirmed, lastSendUnsent, rejoin]);

  return {
    send,
    /** The trade with this counter whose answer is still unknown this turn. */
    unansweredTrade: (targetId: number, poolId: PcPoolId, turn: number | undefined) => {
      const draft = trades.get(tradeId(scope, targetId, poolId));
      return draft?.turn === turn ? draft?.request : undefined;
    },
    /** The player is done with it, so the next one is another trade. */
    forgetTrade: (targetId: number, poolId: PcPoolId) => { trades.delete(tradeId(scope, targetId, poolId)); },
    /** No reaction is used or marked while one is under way or its answer is unknown. */
    locked: busy || read === "reading" || read === "failed",
    lost: own && read && { label: own.label, read },
    reread: () => { void rejoin(); },
    dismiss: () => { if (read === "done") setLost(undefined); },
  };
}
