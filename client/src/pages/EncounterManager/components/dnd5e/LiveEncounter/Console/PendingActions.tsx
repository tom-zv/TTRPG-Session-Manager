import { useContext } from "react";
import type { ActionProposal } from "shared/DTO/actionProposals.js";
import { EffectBoard, memberLabel } from "../../Shared/Effects/useEffectPicker.js";
import { ToolClose } from "../../Shared/toolClose.js";
import { openProposal } from "../../Shared/UseAction/useDraft.js";
import { proposalLine } from "../../Shared/UseAction/proposalText.js";
import { once } from "../../Shared/PlayerActions/PlayerDraftParts.js";
import reminderStyles from "./Schedule.module.css";

/** Actions players sent the GM. Each is decided on its own, and waiting blocks nothing. */
export function PendingActions({ proposals, disabled }: { proposals: ActionProposal[]; disabled?: boolean }) {
  const board = useContext(EffectBoard);
  const close = useContext(ToolClose);
  if (!board) return null;
  return <>{proposals.map(proposal => {
    const actor = board.targets?.members.find(member => member.instanceId === proposal.intent.actor.instanceId);
    const name = actor ? memberLabel(actor, true) : "Unavailable actor";
    const action = proposal.name;
    const returned = proposal.status === "returned";
    return <div key={proposal.useId} className={reminderStyles.event}>
      <div className={reminderStyles.copy}>
        <p>{name} · {action}</p>
        <div className={reminderStyles.dest}>{returned ? "Returned · waiting for the player" : proposalLine(proposal, board.effects)}</div>
      </div>
      {!returned && <button type="button" className={reminderStyles.secondary} disabled={disabled || !board.targets}
        aria-label={`Review · ${name} · ${action}`} onClick={once(() => {
          close?.();
          board.openUse(openProposal(proposal, true, actor?.controllerRevision));
        })}>Review</button>}
    </div>;
  })}</>;
}
