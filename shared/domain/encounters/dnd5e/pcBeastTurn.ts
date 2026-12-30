import type { BeastOrder, BeastTurn, PrimalBeastAction, PrimalBeastGrant } from "shared/DTO/pcSheets/ranger.js";
import type { PcSheet, PcTiming } from "shared/DTO/pcSheets/types.js";
import { linked } from "./combat/applications.js";
import type { EffectsState } from "./combat/effectsState.js";
import { pcIncapacitated } from "./pcConditions.js";
import { attacksBesideCommand, companionCosts, paladinCosts } from "./pcOwnerTurn.js";
import { refuseBeast, type BeastFailure } from "./pcBeastBody.js";

export function beastOrder(action: PrimalBeastAction): action is BeastOrder {
  return action.type === "order" || action.type === "attack" || action.type === "reaction" || action.type === "act" || action.type === "share" || action.type === "markedHit";
}

export const beastBoardAction = (action: PrimalBeastAction) => beastOrder(action) || action.type === "spell" || action.type === "revive" || action.type === "return" || action.type === "breath";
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

/** A regular cast and an order draw from the same turn. The Ranger's own reaction is tracked by the board. `shares`: a living beast
 * whose Ranger holds Share Spells. */
export function beastCast(sheet: PcSheet, before: BeastTurn | undefined, shares: boolean, when: PcTiming, name: string, mark: boolean): BeastTurn | BeastFailure | undefined {
  const { authority } = sheet.context;
  if (authority.kind !== "live") return;
  const turn = { ...before };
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
  } else if (!shares) return;
  if (shares && !mark) turn.spell = { name, at: sheet.revisions.play + 1 };
  return turn;
}

type OwnerCosts = Pick<BeastTurn, "attacks" | "action" | "bonus">;

/** What is left of the Ranger's turn, by the companion's record and a tracked Paladin turn together. */
export function ownerTurn({ play, calculated }: Pick<PcSheet, "play" | "calculated">, turn: OwnerCosts = {}) {
  const paladin = paladinCosts(play.paladin);
  const companion = companionCosts(turn);
  const action = companion.action || paladin.action;
  const { attacksPerAction } = calculated;
  const spent = companion.attacks + paladin.attacks;
  const beside = attacksBesideCommand(attacksPerAction);
  return {
    bonus: !companion.bonus && !paladin.bonus,
    /** An action other than Attack. */
    action: !action && !companion.attacking && !paladin.attacking,
    attacks: action ? 0 : Math.max(0, (companion.commanded ? beside : attacksPerAction) - spent),
    /** The action can still tell a 2014 companion to Attack. Its Ranger's one attack comes before or after. */
    command: !action && !companion.commanded && !paladin.bound && spent <= beside,
  };
}

/** Gives the beast its one action of the turn, with what that costs its Ranger. */
export function commandBeast(sheet: PcSheet, { printing, training, fury }: Pick<PrimalBeastGrant, "printing" | "training" | "fury">, turn: BeastTurn,
  { order, cost, maneuver, absent }: Required<Pick<BeastTurn, "order" | "cost">> & Pick<BeastTurn, "maneuver"> & { absent?: true },
  { own }: BeastBoard, multiattack = false): BeastFailure | undefined {
  if (!own) return refuseBeast("Wait for your turn.");
  if (turn.order) return refuseBeast("The beast already acted.");
  const older = printing === "phb";
  if (absent && (!older || cost !== "free")) return refuseBeast("Only a Ranger’s Companion acts on its own while you are away.");
  const down = rangerUnable(sheet) || !!absent;
  if (cost === "free" ? !down && order !== "dodge" : down) return refuseBeast("Check whether the Ranger can give that order.");
  if (order === "multiattack" && (!older || !fury && cost !== "free" || !multiattack)) return refuseBeast("The beast can’t use a Multiattack here.");
  if (maneuver && (printing || !training || cost !== "bonus")) return refuseBeast("Exceptional Training needs a Bonus Action command.");
  const left = ownerTurn(sheet, turn);
  const attacks = order === "strike" || order === "multiattack";
  if (older && cost !== "free") {
    if (order === "dodge") return refuseBeast("It Dodges without an order.");
    if (order === "other" || order === "spell") return refuseBeast("You can order it only to Attack, Dash, Disengage or Help.");
  }
  if (cost === "action") {
    if (!older) return refuseBeast("Command this beast with a Bonus Action or an attack.");
    if (attacks ? !left.command : !left.action) return refuseBeast("Your action is spent.");
    turn.action = attacks ? "command" : "order";
  }
  if (cost === "bonus") {
    if (older && (!training || attacks)) return refuseBeast(attacks ? "Command its attack with your action." : "Exceptional Training is gained at Ranger level 7.");
    if (!left.bonus) return refuseBeast("The Bonus Action is spent.");
    turn.bonus = true;
  }
  if (cost === "attack" && (older || order !== "strike")) return refuseBeast(older ? "This companion needs your whole action." : "Exchange an attack only for Beast’s Strike.");
  Object.assign(turn, { order, cost, ...(maneuver && { maneuver }) });
}

/** One attack of the owner, or one traded away. */
export function ownerAttack(sheet: PcSheet, turn: OwnerCosts): BeastFailure | undefined {
  if (!ownerTurn(sheet, turn).attacks) return refuseBeast("No attacks remain in your Attack action.");
  turn.attacks = (turn.attacks ?? 0) + 1;
}

/** The table resolves hits, movement and range. Only the order, its cost and the confirmed benefits belong here. */
export function planBeastOrder(sheet: PcSheet, grant: PrimalBeastGrant, beast: { hp: number; turn?: BeastTurn }, action: BeastOrder, board: BeastBoard, multiattack = false): BeastTurn | BeastFailure {
  const turn: BeastTurn = { ...beast.turn };
  if (!beast.hp) return refuseBeast("The beast has fallen.");
  let refused: BeastFailure | undefined;
  switch (action.type) {
    case "order":
      refused = commandBeast(sheet, grant, turn, action, board, multiattack);
      if (!refused && action.cost === "attack") refused = ownerAttack(sheet, turn);
      break;
    case "attack":
      if (!board.own) return refuseBeast("Wait for your turn.");
      if (rangerUnable(sheet)) return refuseBeast("You cannot attack right now.");
      refused = ownerAttack(sheet, turn);
      break;
    case "reaction":
      if (turn.reaction) return refuseBeast("The beast already used its Reaction.");
      turn.reaction = true;
      break;
    case "act":
      return refuseBeast("Your beast acts during your turn.");
    case "markedHit":
      if (!revisedMaster(grant) || !grant.fury || !board.mark || turn.markedHit || board.mark.applicationId !== action.applicationId || board.mark.quarryId !== action.quarryId) {
        return refuseBeast("Check your mark and the first hit this turn.");
      }
      turn.markedHit = grant.markDie ?? "1d6";
      break;
    case "share":
      if (!grant.share || !turn.spell || turn.spell.at !== action.castAt || turn.spell.shared) return refuseBeast("Check your last cast.");
      turn.spell = { ...turn.spell, shared: true };
      break;
  }
  return refused ?? turn;
}
