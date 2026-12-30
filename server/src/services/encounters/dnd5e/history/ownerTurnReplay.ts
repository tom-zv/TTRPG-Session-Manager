import type { PaladinState } from "shared/DTO/pcSheets/paladin.js";
import type { BeastTurn } from "shared/DTO/pcSheets/ranger.js";
import type { PcPlayState } from "shared/DTO/pcSheets/types.js";
import { attacksBesideCommand, companionCosts, companionTurn, paladinCosts, type TurnCosts } from "shared/domain/encounters/dnd5e/pcOwnerTurn.js";
import { mayKeepCompanionTurn } from "shared/domain/encounters/dnd5e/pcRangerBeast.js";
import { pcAttacksPerAction } from "shared/domain/encounters/dnd5e/pcAttackCount.js";
import { paladinAttackCount } from "shared/domain/encounters/dnd5e/pcPaladin/aura.js";
import type { ActionRecord } from "./actionRecord.js";
import type { BeastChange } from "./beastHistory.js";
import type { FieldReplay } from "./fieldReplay.js";
import type { ReversalContext } from "./planReversal.js";

type Claims = Pick<PaladinState, "turn" | "turnRevision" | "attacks">;
type Stands = Pick<ReversalContext, "beasts" | "paladins">;

/** What a correction left in both turn records of one character. A Rewind can keep a payment made on a later turn, and only
 * this tells it apart from one made after the Rewind. */
export interface OwnerTurn {
  entityId: number;
  companion?: BeastTurn;
  paladin?: Claims;
}

const rowOf = ({ beasts, paladins }: Stands, entityId: number) => beasts?.get(entityId)?.owner ?? paladins?.get(entityId);

function recordsOf(entityId: number, play: PcPlayState): OwnerTurn {
  const { turn, turnRevision, attacks } = play.paladin ?? {};
  return { entityId, companion: companionTurn(play), ...((turn || attacks) && { paladin: { turn, turnRevision, attacks } }) };
}

/** Both records as the correction leaves them, for the Redo that may follow. Only a character with a companion has two. */
export function ownerTurns(stands: Stands, targets: readonly ActionRecord[], apply: (entityId: number, play: PcPlayState) => PcPlayState): OwnerTurn[] {
  const ids = new Set(targets.flatMap(action => [...action.beasts ?? [], ...action.paladin ?? []].map(row => row.entityId)));
  return [...ids].flatMap(entityId => {
    const row = rowOf(stands, entityId);
    const play = row?.play;
    return play && mayKeepCompanionTurn(row.build ?? null, play) ? [recordsOf(entityId, apply(entityId, play))] : [];
  });
}

const acted = ({ action, attacking }: TurnCosts) => action || attacking;
const nothing: TurnCosts = { bonus: false, action: false, attacking: false, attacks: 0 };

/** What `now` paid beyond `left`. A turn has one action. When it ends, the Paladin's attack count goes and the action's
 * name stays, which buys nothing. */
function bought(left: TurnCosts, now: TurnCosts): TurnCosts {
  const attacks = Math.max(0, now.attacks - left.attacks);
  const fresh = !acted(left);
  const commanded = now.commanded && !left.commanded;
  return { bonus: now.bonus && !left.bonus, action: now.action && fresh, attacking: attacks > 0 || commanded || now.attacking && fresh, attacks,
    ...(commanded && { commanded }), ...(now.bound && !left.bound && { bound: true }) };
}

/** Only what is still the same payment was there before: the same tracked turn, and the same Attack action whether it was
 * tracked or not. Attacks already recorded are no new payment when tracking starts. */
function paladinBought(left: Claims | undefined, now: Claims | undefined) {
  const turn = left?.turn && left.turnRevision === now?.turnRevision ? left.turn : {};
  const attacks = left?.attacks && left.attacks.revision === now?.attacks?.revision ? left.attacks : undefined;
  return bought(paladinCosts({ turn, attacks }), paladinCosts(now));
}

const clashes = (step: TurnCosts, other: TurnCosts) =>
  step.bonus && other.bonus || step.action && acted(other) || step.attacking && other.action
  || !!(step.commanded && other.bound || step.bound && other.commanded);

/** Whether the owner's costs of a turn are on a record. A drake's own part outlasts them. */
const paid = ({ kind, beast: { turn } }: BeastChange["after"]) => {
  const { bonus, action, attacking } = companionCosts(turn);
  return kind === "drake" ? bonus || action || attacking : !!turn;
};

const endsTurn = ({ appliedEvents, beasts, paladin }: ActionRecord) => appliedEvents.some(event => event.type === "nextTurn")
  || beasts?.some(({ before, after }) => paid(before) && !paid(after))
  || paladin?.some(({ before, after }) => after.turn && before.turnRevision !== after.turnRevision);

/**
 * A Paladin's tracked turn and a companion's turn replay as separate fields, each against its own record. What the range did
 * was paid correctly when it happened, on however many turns. Redo only has to refuse a cost that the other record has paid
 * for since the correction: a player can use Lay on Hands on the sheet after undoing a Bonus Action command. Such a payment
 * belongs to the turn being played now, which is the range's first.
 */
export function checkOwnerTurn(stands: Stands, ordered: readonly ActionRecord[], replay: FieldReplay) {
  const last = ordered.findIndex(endsTurn);
  const turn = last < 0 ? ordered : ordered.slice(0, last + 1);
  const ids = new Set(turn.flatMap(action => [...action.beasts ?? [], ...action.paladin ?? []].map(row => row.entityId)));
  for (const entityId of ids) {
    const row = rowOf(stands, entityId);
    if (!row?.play || !row.build) continue;
    const { build, play } = row;
    const left = replay.previous?.turns?.find(held => held.entityId === entityId);
    const now = recordsOf(entityId, play);
    const since = { paladin: paladinBought(left?.paladin, now.paladin),
      companion: bought(left ? companionCosts(left.companion) : nothing, companionCosts(now.companion)) };
    // The attacks this turn held before the correction. A kept record can already count those of a later one.
    const recorded = turn.flatMap(action => action.paladin ?? []).filter(change => change.entityId === entityId).map(change => change.before);
    const made = Math.max(0, ...[...recorded, ...(last < 0 && left?.paladin ? [left.paladin] : [])].map(held => held.attacks?.count ?? 0));
    const { attacksPerAction } = paladinAttackCount(pcAttacksPerAction(build, []), build, play, play.conditions);
    for (const { operationId, beasts = [], paladin = [] } of turn) {
      for (const { before, after } of beasts.filter(change => change.entityId === entityId)) {
        const costs = companionCosts(after.vanished ? undefined : after.beast.turn);
        const step = bought(companionCosts(before.beast.turn), costs);
        const limit = costs.commanded ? attacksBesideCommand(attacksPerAction) : attacksPerAction;
        const over = (step.attacks || step.commanded) && since.paladin.attacks && costs.attacks + made + since.paladin.attacks > limit;
        if (clashes(step, since.paladin) || over) replay.payment(entityId, operationId).check(false);
      }
      for (const { before, after } of paladin.filter(change => change.entityId === entityId)) {
        if (clashes(bought(paladinCosts(before), paladinCosts(after)), since.companion)) replay.payment(entityId, operationId).check(false);
      }
    }
  }
}
