import { Button } from "src/components/Button/Button.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { reactionConditionIssue } from "shared/domain/encounters/dnd5e/pcReactionConditions.js";
import type { WizardLiveCommand } from "shared/DTO/pcSheets/wizard.js";
import type { ReactionRequest } from "shared/DTO/pcSheets/reactions.js";
import type { PcArtificerCommand } from "shared/DTO/pcSheets/artificer.js";
import type { PcDruidCommand } from "shared/DTO/pcSheets/druid.js";
import type { PcReactionDesk } from "src/pages/Compendium/components/pcSheet/adapter.js";
import { ReactionMark } from "../Shared/DnD5eEntityRow/ReactionMark.js";
import type { LiveEncounterController } from "./useLiveEncounterController.js";
import type { UseAnswer } from "./useNamedUses.js";

/** The board's part of a sheet's reactions. The sheet adds whether it is bound to this copy. */
export type BoardReaction = Omit<PcReactionDesk, "use"> & {
  send: (label: string, request: ReactionRequest) => Promise<UseAnswer>;
  sendArtificer?: (command: PcArtificerCommand) => Promise<UseAnswer>;
  sendDruid?: (command: PcDruidCommand) => Promise<UseAnswer>;
  sendWizard?: (command: WizardLiveCommand) => Promise<UseAnswer>;
  wizardVitals?: { tempHp: number; concentrating: boolean };
};

/** Named reactions of an open sheet. Undefined where the board marks none: outside a running fight and in reserve. */
export function boardReaction(controller: LiveEncounterController, entity: DnD5eEntity): BoardReaction | undefined {
  const { encounter, uses, targets, actions } = controller;
  if (!controller.isRunning || !encounter || entity.inReserve) return undefined;
  const id = entity.instanceId;
  const marking = targets?.reaction;
  const mayMark = actions && controller.canControlEntity(entity) && !entity.inGrave;
  return {
    name: entity.displayName ?? entity.name,
    spent: !!entity.reactionUsed,
    turn: controller.activeIds.includes(id) ? String(controller.board?.turnGeneration) : undefined,
    locked: uses.locked || !!marking,
    barred: entity.inGrave || undefined,
    blockedReason: reactionConditionIssue(entity.conditions) ?? null,
    send: (label, request) => uses.send(label, id, request, encounter.version),
    sendArtificer: command => uses.send(`${entity.displayName ?? entity.name}’s workshop action`, id, command, encounter.version),
    sendDruid: command => uses.send(`${entity.displayName ?? entity.name}’s Druid action`, id, command, encounter.version),
    wizardVitals: { tempHp: entity.tempHp ?? 0, concentrating: !!entity.isConcentrating },
    sendWizard: mayMark ? command => uses.send("Wizard", id, command, encounter.version) : undefined,
    mark: mayMark && <ReactionMark diamond used={!!entity.reactionUsed} locked={uses.locked || !!marking}
      onMark={used => targets ? targets.mark(id, used) : actions.combat.setReactionUsed(id, used)}
      recovery={marking?.id === id && marking.reading ? { reading: true, failed: marking.failed, retry: () => targets?.reread() } : undefined} />,
  };
}

/** Stays until it is read: the sheet it was sent from may be closed by now. */
export function LostUseNote({ uses, className }: { uses: LiveEncounterController["uses"]; className?: string }) {
  if (!uses.lost) return null;
  const { label, read } = uses.lost;
  return (
    <div role="status" className={className} data-lost-use={read}>
      <span>
        No answer came for {label}. {read === "done" ? "Check Activity before trying again."
          : read === "failed" ? "The board could not be read again." : "Reading the board again…"}
      </span>
      {read === "failed" && <> <Button size="sm" variant="secondary" onClick={uses.reread}>Read again</Button></>}
      {read === "done" && <> <Button size="sm" variant="ghost" onClick={uses.dismiss}>Dismiss</Button></>}
    </div>
  );
}
