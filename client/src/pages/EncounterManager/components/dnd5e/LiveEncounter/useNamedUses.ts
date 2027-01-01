import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { WizardLiveCommand } from "shared/DTO/pcSheets/wizard.js";
import type { ReactionRequest } from "shared/DTO/pcSheets/reactions.js";
import type { PcArtificerCommand } from "shared/DTO/pcSheets/artificer.js";
import type { PcDruidCommand } from "shared/DTO/pcSheets/druid.js";
import { isPcTrade } from "shared/domain/encounters/dnd5e/pcTrade.js";
import type { MarkMoveRequest, CastRequest, TradeRequest } from "../../../services/dnd5e/Actions/CombatActions.js";
import type { DnD5eEncounterActions } from "../../../services/dnd5e/DnD5eEncounterActions.js";

/** What the server said about one use. `unanswered`: no reply came, and the board has been read again as far as it could. */
export type UseAnswer = { kind: "applied" } | { kind: "refused"; message: string } | { kind: "unanswered" };

const isTradeRequest = (request: CastRequest | TradeRequest): request is TradeRequest => isPcTrade(request.command);

/** The one use at a time that this page sends, and the one whose reply was lost. A use is never sent a second time by
 * itself. A trade that is pressed again unchanged goes out as the request whose answer was lost, so it counts once. */
export function useNamedUses({ scope, actions, syncs, held, readFailed, lastSendUnconfirmed, rejoin }: {
  /** The board, run and account a lost reply belongs to. */
  scope: string;
  actions: DnD5eEncounterActions | undefined;
  /** Server states committed this visit. */
  syncs: number;
  held: boolean;
  readFailed: boolean;
  lastSendUnconfirmed: () => boolean;
  rejoin: () => Promise<boolean>;
}) {
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const [tradeKey] = useState(() => Symbol("trade"));
  const [lost, setLost] = useState<{ scope: string; label: string; since: number }>();
  const reads = useRef(syncs);
  useLayoutEffect(() => { reads.current = syncs; }, [syncs]);
  const own = lost?.scope === scope ? lost : undefined;
  // Until the whole board has come back, nothing about the use is known, and nothing says otherwise.
  const read = !own ? undefined : syncs > own.since && !held ? "done" as const : readFailed ? "failed" as const : "reading" as const;

  const send = useCallback(async (label: string, targetId: number, request: ReactionRequest | CastRequest | TradeRequest | MarkMoveRequest | WizardLiveCommand | PcDruidCommand | PcArtificerCommand, version: number): Promise<UseAnswer> => {
    if (!actions || sending.current) return { kind: "refused", message: "Another use is still being sent. Nothing was sent." };
    sending.current = true;
    setBusy(true);
    setLost(undefined);
    try {
      if ("applicationId" in request) await actions.combat.moveMark(targetId, request, version);
      else if ("command" in request) await (isTradeRequest(request) ? actions.combat.useTrade(targetId, request, version, tradeKey)
        : actions.combat.useCast(targetId, request, version));
      else if (!("kind" in request)) await actions.combat.useReaction(targetId, request, version);
      else if (request.kind === "artificer") await actions.combat.useArtificer(targetId, request, version);
      else if (request.kind === "druid") await actions.combat.useDruid(targetId, request, version);
      else await actions.combat.useWizard(targetId, request, version);
      return { kind: "applied" };
    } catch (error) {
      if (!lastSendUnconfirmed()) return { kind: "refused", message: error instanceof Error ? error.message : "The use was refused." };
      setLost({ scope, label, since: reads.current });
      await rejoin();
      return { kind: "unanswered" };
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }, [actions, scope, tradeKey, lastSendUnconfirmed, rejoin]);

  return {
    send,
    /** No reaction is used or marked while one is under way or its answer is unknown. */
    locked: busy || read === "reading" || read === "failed",
    lost: own && read && { label: own.label, read },
    reread: () => { void rejoin(); },
    dismiss: () => { if (read === "done") setLost(undefined); },
  };
}
