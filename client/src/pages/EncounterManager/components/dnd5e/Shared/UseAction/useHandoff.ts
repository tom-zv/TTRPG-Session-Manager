import { useState } from "react";
import { turnToken } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { UseIntent } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { sameJson } from "shared/domain/sameJson.js";
import { useSendProposal } from "../../../../api/dnd5e/encounters/query/useProposals.js";
import type { ReviewProps } from "./ActionReview.js";
import { privateReview, returnCommand } from "./returnRequest.js";
import type { ChoiceProps } from "./UseActionEditor.js";
import { newUseId } from "./useIds.js";

/** The private request a use can travel as: a player sends it, and the GM applies it or returns it. */
export function useHandoff({ actor, targets, board }: ChoiceProps) {
  const { viewer: { isGm, campaignId }, encounterId, roster, reads: { run } } = board;
  const draft = targets.draft!;
  const use = draft.use!;
  const { proposal } = use;
  const send = useSendProposal({ campaignId, encounterId, runId: run });
  const [sendId] = useState(newUseId);
  const [problem, setProblem] = useState<string>();
  const change = (patch: Partial<typeof use>, input?: string) => targets.editUse({ ...use, ...patch }, input);

  const turn = roster && run ? turnToken(roster, run) : null;
  const turned = !!proposal && !!turn && !sameJson(proposal.intent.turn, turn);
  const timing = turned ? JSON.stringify(turn) : undefined;
  const untimed = isGm && timing !== undefined && use.timedTurn !== timing;
  const picking = !!use.picking;
  const returning = !!use.returning;

  const finish = async (command: Parameters<typeof send>[0]) => {
    setProblem(undefined);
    await targets.handOff(async () => {
      const answer = await send(command);
      if (!answer.ok) setProblem(answer.message);
      return answer.ok;
    });
  };

  /** Why the request as sent can no longer be decided. A slot is the player's to choose again. */
  const stale = (castLevel: number | undefined, slotMissing: boolean) => !isGm || !proposal ? undefined :
    proposal.controllerRevision !== (actor.controllerRevision ?? 0) ? "Control changed. Send it back for the player to review." :
    proposal.intent.payment.kind === "slot" && (slotMissing || castLevel !== undefined && castLevel !== proposal.castLevel)
      ? "The chosen slot changed. Send it back for the player to choose again." : undefined;

  return {
    proposal, problem, change, picking, returning, untimed, stale,
    useId: proposal?.useId ?? use.retryId ?? sendId,
    /** Everything about the request that does not depend on what kind of answers the use takes. */
    frame: ({ picked, handoff, blocked, apply, intent, onBack }: {
      picked: DnD5eEntity[];
      /** The player leaves the decision to the GM. */
      handoff: boolean;
      blocked: string | undefined;
      intent: UseIntent | undefined;
      apply: () => void;
      onBack: () => void;
    }) => ({
      mode: picking ? "pick" : returning ? "return" : proposal && isGm ? "review" : "prepare",
      onBack: picking ? () => change({ picking: false }) : returning ? () => change({ returning: false }) : proposal ? undefined : onBack,
      onPark: !targets.held && !returning ? () => targets.dismiss(undefined, true) : undefined,
      onClose: returning ? undefined : targets.cancel,
      blocked: picking || returning ? undefined : blocked,
      handoff: handoff && !picking,
      submit: picking ? "Done" : returning ? "Return to player" : draft.pending ? handoff ? "Sending…" : "Applying…"
        : handoff ? proposal ? "Send again" : "Send to GM" : "Apply",
      onSubmit: () => {
        if (picking) return change({ picking: false });
        if (draft.pending) return;
        if (returning && proposal) return void finish(returnCommand(proposal, use.note ?? "", privateReview(proposal, picked, use, draft.input)));
        if (blocked || !intent) return;
        if (!handoff) return apply();
        void finish({ kind: "send", useId: proposal?.useId ?? sendId, revision: proposal?.revision ?? 0,
          controllerRevision: actor.controllerRevision ?? 0, intent });
      },
      returnNote: use.note, onNote: (note: string) => change({ note }),
      secondary: picking || returning ? undefined : isGm && proposal ? "Send back" : proposal ? "Withdraw" : undefined,
      onSecondary: isGm && proposal ? () => change({ returning: true })
        : proposal ? () => void finish({ kind: "withdraw", useId: proposal.useId, revision: proposal.revision }) : undefined,
      confirm: untimed && !picking && !returning ? { label: "Timing checked for this turn", press: () => change({ timedTurn: timing }) } : undefined,
    } satisfies Partial<ReviewProps>),
    alert: problem ?? (returning ? undefined : !isGm && proposal?.note ? `GM returned · ${proposal.note}`
      : untimed ? "The turn has moved since this was sent. Apply only if the timing still holds, or send it back." : undefined),
  };
}
