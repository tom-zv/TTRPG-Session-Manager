import { Button } from "src/components/Button/Button.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { reactionConditionIssue } from "shared/domain/encounters/dnd5e/pcConditions.js";
import type { WizardLiveCommand } from "shared/DTO/pcSheets/wizard.js";
import type { ReactionRequest } from "shared/DTO/pcSheets/reactions.js";
import type { PcArtificerCommand } from "shared/DTO/pcSheets/artificer.js";
import type { PcDruidCommand } from "shared/DTO/pcSheets/druid.js";
import { heldConcentration, type HeldConcentration } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { EncounterViewer } from "shared/domain/encounters/dnd5e/view.js";
import { spellTurn, flipSpend, inThisTurn, spendChoice, spendStatus, spentText, TURN_SLOT, type TurnKind } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import type { PcTradeCommand } from "shared/domain/encounters/dnd5e/pcTrade.js";
import type { EffectsState } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { normalizeEffects } from "shared/domain/encounters/dnd5e/combat/legacyConditions.js";
import { canBeQuarry, holdsMark, movableMark, movingSpell, type MovableMark } from "shared/domain/encounters/dnd5e/pcRangerMark.js";
import type { PcMarkBoard, PcReactionDesk, PcTradeDesk } from "src/pages/Compendium/components/pcSheet/adapter.js";
import { reactionRestriction } from "../Shared/Reactions/reactionRestriction.js";
import { ReactionMark } from "../Shared/DnD5eEntityRow/ReactionMark.js";
import type { LiveEncounterController } from "./useLiveEncounterController.js";
import type { MarkMoveRequest, CastRequest } from "../../../services/dnd5e/Actions/CombatActions.js";
import { memberLabel, shownEffectName } from "../Shared/Effects/useEffectPicker.js";
import type { UseAnswer } from "./useNamedUses.js";

/** The board's part of a sheet's reactions. The sheet adds whether it is bound to this copy. */
export type BoardReaction = Omit<PcReactionDesk, "use"> & {
  send: (label: string, request: ReactionRequest) => Promise<UseAnswer>;
  sendArtificer?: (command: PcArtificerCommand) => Promise<UseAnswer>;
  sendDruid?: (command: PcDruidCommand) => Promise<UseAnswer>;
  sendWizard?: (command: WizardLiveCommand) => Promise<UseAnswer>;
  /** `takes`: what the cast takes of the turn, sent with what the board shows of it. */
  sendCast?: (request: Omit<CastRequest, "spends">, takes: TurnKind | null | undefined) => Promise<UseAnswer>;
  /** `takes`: what the player says it takes of the turn. */
  sendTrade?: (command: PcTradeCommand, takes: TurnKind | null) => Promise<UseAnswer>;
  trades?: Omit<PcTradeDesk, "send">;
  /** The mark of a quarry that fell. Absent also when the viewer is not shown that it fell. */
  markMove?: MovableMark & {
    /** The spell that moves. */
    name: string;
    from: string;
    quarries: { id: number; name: string }[];
    /** The bonus action is gone already, and what it went on. */
    used?: string;
    send: (request: Omit<MarkMoveRequest, "spends">) => Promise<UseAnswer>;
  };
  hunt: Omit<PcMarkBoard, "cast">;
  wizardVitals?: { tempHp: number; concentrating: boolean };
};

/** What ends with this concentration. A player is never told about a creature they do not see. */
function heldNames(effects: EffectsState, held: HeldConcentration, seen: DnD5eEntity[], viewer: EncounterViewer) {
  const names = held.applications.map(({ id, recipients }) => {
    const app = effects.applications.find(row => row.id === id)!;
    const on = app.recipients.filter(row => recipients.includes(row.id)).map(row => seen.find(member => member.instanceId === row.instanceId));
    return on.every(member => member !== undefined) ? `${shownEffectName(viewer, seen, app)} on ${on.map(member => memberLabel(member, viewer.isGm)).join(", ")}` : undefined;
  });
  return !held.manual && names.every(name => name !== undefined) ? names.join(" and ") : "your current concentration";
}

/** Named reactions of an open sheet. Undefined where the board marks none: outside a running fight and in reserve. */
export function boardReaction(controller: LiveEncounterController, entity: DnD5eEntity): BoardReaction | undefined {
  const { encounter, uses, targets, actions } = controller;
  if (!controller.isRunning || !encounter || entity.inReserve) return undefined;
  const id = entity.instanceId;
  const reaction = spendStatus(encounter, entity, "reaction");
  const marking = targets?.reaction;
  const mayMark = actions && controller.canControlEntity(entity) && !entity.inGrave;
  const effects = controller.board && normalizeEffects(controller.board);
  const restriction = reactionRestriction(effects, id);
  const concentration = effects && heldConcentration(effects, id);
  const held = concentration && (concentration.manual || concentration.applications.length) ? concentration : undefined;
  const quarries = mayMark ? controller.orderedEntities.filter(member => canBeQuarry(member, id))
    .map(member => ({ id: member.instanceId, name: memberLabel(member, controller.isGm) })) : [];
  const memberOf = (instanceId: number) => encounter.entities.find(member => member.instanceId === instanceId);
  const movable = mayMark && controller.board
    ? movableMark(controller.board, id, controller.viewer, member => memberOf(member.instanceId)?.role) : undefined;
  const fallen = movable && memberOf(movable.quarryId);
  const moving = effects?.applications.find(app => app.id === movable?.applicationId);
  return {
    name: entity.displayName ?? entity.name,
    spent: reaction.spent,
    used: kind => spentText(encounter, entity, kind),
    spellTurn: controller.board && spellTurn(encounter, inThisTurn(controller.board, entity)),
    slotUsed: controller.board && spentText(encounter, inThisTurn(controller.board, entity), TURN_SLOT),
    seen: { start: reaction.start, count: reaction.count },
    turn: controller.activeIds.includes(id) ? String(controller.board?.turnGeneration) : undefined,
    locked: uses.locked || !!marking,
    barred: entity.inGrave || undefined,
    blockedReason: restriction ?? reactionConditionIssue(entity.conditions) ?? null,
    send: (label, request) => uses.send(label, id, request, encounter.version),
    sendArtificer: command => uses.send(`${entity.displayName ?? entity.name}’s workshop action`, id, command, encounter.version),
    sendDruid: command => uses.send(`${entity.displayName ?? entity.name}’s Druid action`, id, command, encounter.version),
    wizardVitals: { tempHp: entity.tempHp ?? 0, concentrating: !!entity.isConcentrating },
    sendWizard: mayMark ? command => uses.send("Wizard", id, command, encounter.version) : undefined,
    sendCast: mayMark ? (request, kind) => uses.send("the cast", id,
      { ...request, ...(kind && { spends: spendChoice(encounter, entity, kind) }) }, encounter.version) : undefined,
    sendTrade: mayMark ? (command, kind) => uses.send("the trade", id,
      { command, spends: kind && spendChoice(encounter, entity, kind) }, encounter.version, controller.board?.turnGeneration) : undefined,
    trades: { unanswered: poolId => uses.unansweredTrade(id, poolId, controller.board?.turnGeneration), forget: poolId => uses.forgetTrade(id, poolId) },
    markMove: movable && fallen && {
      ...movable, name: moving && movingSpell(moving) || "The mark", from: memberLabel(fallen, controller.isGm), quarries: quarries.filter(row => row.id !== movable.quarryId),
      used: spentText(encounter, entity, "bonus"),
      send: request => uses.send("the moved mark", id, { ...request, spends: spendChoice(encounter, entity, "bonus") }, encounter.version),
    },
    hunt: {
      quarries,
      held, ends: effects && held && heldNames(effects, held, controller.visibleEntities, controller.viewer),
      marked: !!held && holdsMark(effects, held),
      tempHp: entity.tempHp ?? 0,
    },
    mark: mayMark && <ReactionMark diamond restriction={restriction} used={reaction.spent} locked={uses.locked || !!marking}
      onMark={() => {
        const mark = flipSpend(encounter, entity, "reaction");
        return targets ? targets.mark(mark) : actions.combat.setSpend(mark);
      }}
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
