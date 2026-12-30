import type { BeastOrder, BeastTurn, PrimalBeast, PrimalBeastAction, PrimalBeastGrant } from "shared/DTO/pcSheets/ranger.js";
import type { PcSheet, PcTiming } from "shared/DTO/pcSheets/types.js";
import { linked } from "./combat/applications.js";
import type { EffectsState } from "./combat/effectsState.js";
import { pcIncapacitated } from "./pcConditions.js";
import { paladinCosts } from "./pcOwnerTurn.js";
import { refuseBeast, type BeastFailure, type BeastPlan } from "./pcBeastBody.js";

export function beastOrder(action: PrimalBeastAction): action is BeastOrder {
  return action.type === "order" || action.type === "attack" || action.type === "reaction" || action.type === "share" || action.type === "markedHit";
}

export const beastBoardAction = (action: PrimalBeastAction) => beastOrder(action) || action.type === "spell" || action.type === "revive" || action.type === "return";
export const revisedMaster = (grant: PrimalBeastGrant) => !grant.printing;

/** Only a paid, still linked mark held by its original caster. The viewer also needs to see the quarry. */
export function beastMark(effects: EffectsState | undefined, caster: number) {
  for (const app of effects?.applications ?? []) {
    if (app.cast?.name !== "huntersMark" || app.source !== caster || (app.formerSources?.[0] ?? caster) !== caster) continue;
    const target = app.recipients.find(row => !row.dormant && linked(app, row));
    if (target) return { applicationId: app.id, quarryId: target.instanceId };
  }
}

export interface BeastBoard {
  own: boolean;
  round: number;
  mark?: ReturnType<typeof beastMark>;
}

export function rangerUnable(sheet: PcSheet) {
  const { authority } = sheet.context;
  return pcIncapacitated(sheet.vitals, authority.kind === "live" ? authority.combat.conditions ?? [] : []);
}

/** A regular cast and an order draw from the same turn. The Ranger's own reaction is tracked by the board. */
export function beastCast(sheet: PcSheet, grant: PrimalBeastGrant, beast: PrimalBeast, when: PcTiming, name: string, mark: boolean) {
  const { authority } = sheet.context;
  if (authority.kind !== "live") return;
  const turn = { ...beast.turn };
  if (when === "action" || when === "bonus action") {
    if (!authority.combat.ownTurn) return refuseBeast("Wait for your turn to cast this spell.");
    if (rangerUnable(sheet)) return refuseBeast("You cannot cast right now.");
    if (when === "action") {
      if (turn.action || turn.attacks) return refuseBeast("Your action is spent.");
      turn.action = "spell";
    } else {
      if (turn.bonus) return refuseBeast("Your Bonus Action is spent.");
      turn.bonus = true;
    }
  } else if (!grant.share || !beast.hp) return;
  if (grant.share && beast.hp && !mark) turn.spell = { name, at: sheet.revisions.play + 1 };
  return { ...beast, turn };
}

/** What is left of the Ranger's turn, by the companion's record and a tracked Paladin turn together. */
export function ownerTurn({ play, calculated }: Pick<PcSheet, "play" | "calculated">, turn: BeastTurn = {}) {
  const paladin = paladinCosts(play.paladin);
  const action = !!turn.action || paladin.action;
  return {
    bonus: !turn.bonus && !paladin.bonus,
    /** An action other than Attack. */
    action: !action && !turn.attacks && !paladin.attacking,
    attacks: action ? 0 : Math.max(0, calculated.attacksPerAction - (turn.attacks ?? 0) - paladin.attacks),
  };
}

/** Gives the beast its one action of the turn, with what that costs its Ranger. */
export function commandBeast(sheet: PcSheet, grant: PrimalBeastGrant, turn: BeastTurn,
  { order, cost, maneuver }: Required<Pick<BeastTurn, "order" | "cost">> & Pick<BeastTurn, "maneuver">, { own }: BeastBoard): BeastFailure | undefined {
  if (!own) return refuseBeast("Wait for your turn.");
  if (turn.order) return refuseBeast("The beast already acted.");
  const down = rangerUnable(sheet);
  if (cost === "free" ? !down && order !== "dodge" : down) return refuseBeast("Check whether the Ranger can give that order.");
  if (maneuver && (!grant.training || cost !== "bonus")) return refuseBeast("Exceptional Training needs a Bonus Action command.");
  if (cost === "bonus") {
    if (!ownerTurn(sheet, turn).bonus) return refuseBeast("The Bonus Action is spent.");
    turn.bonus = true;
  }
  if (cost === "attack" && order !== "strike") return refuseBeast("Exchange an attack only for Beast’s Strike.");
  Object.assign(turn, { order, cost, ...(maneuver && { maneuver }) });
}

/** The table resolves hits, movement and range. Only the order, its cost and the confirmed benefits belong here. */
export function planBeastOrder(sheet: PcSheet, grant: PrimalBeastGrant, beast: PrimalBeast, action: BeastOrder, board: BeastBoard): BeastPlan {
  const turn: BeastTurn = { ...beast.turn };
  if (!beast.hp) return refuseBeast("The beast has fallen.");
  switch (action.type) {
    case "order": {
      const refused = commandBeast(sheet, grant, turn, action, board);
      if (refused) return refused;
      break;
    }
    case "attack":
      if (!board.own) return refuseBeast("Wait for your turn.");
      if (rangerUnable(sheet)) return refuseBeast("You cannot attack right now.");
      break;
    case "reaction":
      if (turn.reaction) return refuseBeast("The beast already used its Reaction.");
      turn.reaction = true;
      break;
    case "markedHit":
      if (!grant.fury || !board.mark || turn.markedHit || board.mark.applicationId !== action.applicationId || board.mark.quarryId !== action.quarryId) {
        return refuseBeast("Check your mark and the first hit this turn.");
      }
      turn.markedHit = grant.markDie ?? "1d6";
      break;
    case "share":
      if (!grant.share || !turn.spell || turn.spell.at !== action.castAt || turn.spell.shared) return refuseBeast("Check your last cast.");
      turn.spell = { ...turn.spell, shared: true };
      break;
  }
  if (action.type === "attack" || action.type === "order" && action.cost === "attack") {
    if (!ownerTurn(sheet, turn).attacks) return refuseBeast("No attacks remain in your Attack action.");
    turn.attacks = (turn.attacks ?? 0) + 1;
  }
  return { change: { play: { ...sheet.play, primalBeast: { ...beast, turn } } } };
}
