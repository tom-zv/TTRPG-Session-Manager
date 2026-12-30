import { resolveDamage, type DamagePortion } from "../combat/damageResolution.js";
import type { DamageDefense } from "../combat/damageDefenses.js";
import type { PcSheet } from "../../../../DTO/pcSheets/types.js";
import { sameConcentration, type HeldConcentration } from "../combat/applications.js";
import { isIncapacitatingCondition, pcIncapacitated } from "../pcConditions.js";
import { sameJson } from "../../../sameJson.js";
import { bindCreatureUse, type UseCreature } from "./creature.js";
import { matchesType } from "./modifiers.js";
import { spellDefinition, targetType } from "./definitions.js";
import { hexDice, hitDiceRoll, inRoll, rollIssue, strikeDice, strikeLabel } from "./rolls.js";
import { bindPcUse } from "./sheet.js";
import { refuse, refused, type UseEvidence } from "./source.js";
import type {
  BoundUse, UseBinding, UseBoard, UseIntent, UseIssue, UseIssueCode, UseMember, UseOutcome, UseParticipant, UsePreview, UseRefusal, UseReview,
  UseAttacks, UseBranchKey, UseResolution, UseRoll, UseRolls, UseSave, UseStrike,
} from "./types.js";

/** Whose use it is, as the caller read it. */
export type UseSubject =
  | { kind: "pc"; sheet: PcSheet; evidence: UseEvidence }
  /** The whole stat block. A GM's read, never a player's. */
  | { kind: "creature"; creature: UseCreature };

type UseThreshold = Extract<UseResolution, { kind: "threshold" }>;
type Settled = { rolls: UseRolls; outcomes: UseOutcome[] };

const sameMember = (a: UseMember, b: UseMember) => a.instanceId === b.instanceId && a.templateId === b.templateId;
const member = ({ instanceId, templateId }: UseMember): UseMember => ({ instanceId, templateId });

// ─── Binding ──────────────────────────────────────────────────────────────────

function bindIntent(intent: UseIntent, subject: UseSubject, board: UseBoard): UseBinding {
  const { source, actor, payment } = intent;
  const template = subject.kind === "pc" ? subject.sheet.entity.templateId : subject.creature.templateId;
  if (!sameMember(actor, board.actor) || actor.templateId !== template) return refused("missing", "The actor of this use has changed.");
  let bound: UseBinding;
  if (source.kind === "creatureAction") {
    if (board.seat !== "gm") return refused("gmOnly", "The GM uses a creature's actions.");
    if (subject.kind !== "creature" || payment.kind !== "none") return refused("changed", "This use no longer fits its actor.");
    bound = bindCreatureUse(subject.creature, source);
  } else {
    if (subject.kind !== "pc") return refused("changed", "This use no longer fits its actor.");
    const { authority } = subject.sheet.context;
    // Another copy of the character on the board has no say over the sheet.
    if (authority.kind !== "live" || authority.instanceId !== actor.instanceId) {
      return refused("unbound", "This combatant is not linked to its character sheet, so nothing can be marked there.");
    }
    const { rolls } = intent;
    bound = bindPcUse(subject.sheet, source, payment, subject.evidence, {
      ...((rolls.kind === "attack" || rolls.kind === "save") && { agonizing: rolls.agonizing }),
      ...(rolls.kind === "heal" && { dice: rolls.dice }),
    });
  }
  if (!bound.ok) return bound;
  const { definition, fingerprint } = bound.use;
  if (!sameJson(definition, intent.definition) || fingerprint !== intent.fingerprint) {
    return refused("changed", "The rules of this use changed. Start it again.");
  }
  if (intent.choice !== undefined) {
    const { resolution } = bound.use;
    const choice = spellDefinition(bound.use.definition.key)?.choice;
    const option = choice?.options.find(entry => entry.key === intent.choice);
    const unfit = () => refused("changed", "This use does not offer that choice.");
    if (!choice || !option || intent.impairment !== undefined || intent.damageType !== undefined) return unfit();
    if (resolution.kind === "attack" && resolution.chosen) {
      const damage = resolution.damage.map(part => ({ ...part, damageType: option.key }));
      return { ok: true, use: { ...bound.use, resolution: { ...resolution, damage } } };
    }
    if (resolution.kind !== "buff" && resolution.kind !== "save" || !resolution.lasting) return unfit();
    const picked = choice.reminder ? { reminder: choice.reminder(option.label) } : { variantKey: option.key };
    return { ok: true, use: { ...bound.use, resolution: { ...resolution, lasting: { ...resolution.lasting, ...picked } } } };
  }
  if (intent.impairment !== undefined) {
    const { resolution } = bound.use;
    if (definition.key !== "xphb/blindness-deafness" || resolution.kind !== "save" || !resolution.lasting) {
      return refused("changed", "This use has no choice of condition.");
    }
    // The definition is shared by all drafts. Only this cast gets the selected condition.
    const lasting = { ...resolution.lasting, conditions: [intent.impairment] };
    return { ok: true, use: { ...bound.use, resolution: { ...resolution, lasting } } };
  }
  if (intent.damageType !== undefined) {
    const { resolution } = bound.use;
    if (resolution.kind !== "save" || !resolution.damage?.choice || !resolution.damage.others) {
      return refused("changed", "This use has no choice of damage type.");
    }
    const { damage } = resolution;
    const others = resolution.damage.others.map((part, index, all) => index === all.length - 1 ? { ...part, damageType: intent.damageType! } : part);
    return { ok: true, use: { ...bound.use, resolution: { ...resolution, damage: { ...damage, others } } } };
  }
  return bound;
}

// ─── The table's side ─────────────────────────────────────────────────────────

class Issues {
  readonly missing: UseIssue[] = [];
  readonly wrong: UseIssue[] = [];
  /** An answer still to come. */
  ask(message: string, more: Pick<UseIssue, "instanceId" | "part"> = {}, code: UseIssueCode = "unanswered") {
    this.missing.push({ code, message, ...more });
  }
  block(code: UseIssueCode, message: string, more: Pick<UseIssue, "instanceId" | "part"> = {}) {
    this.wrong.push({ code, message, ...more });
  }
}

/** A cast is atomic. There is no opportunity to settle a concentration save between its hits. */
export function wardRuling(ward: UseParticipant["bladeWard"], earlierHit = false) {
  if (ward === "ruling") return "Check this attack with the GM before rolling.";
  if (ward === "edited") return "Blade Ward was edited. Resolve this attack manually.";
  if (ward === "pending") return "Resolve the pending Blade Ward concentration save before attacking.";
  if (ward !== undefined && earlierHit) return "An earlier hit could end Blade Ward. Resolve this cast manually, checking concentration between attacks.";
}

function checkWard(issues: Issues, target: UseParticipant, roll: Pick<UseStrike, "bladeWard" | "grade" | "attackTotal">, earlierHit = false) {
  const ruling = wardRuling(target.bladeWard, earlierHit);
  if (ruling) issues.block("concentration", ruling);
  else if ((roll.grade || roll.attackTotal !== undefined) && roll.bladeWard !== target.bladeWard) {
    issues.block("answer", "Blade Ward changed. Check the attack again.");
  }
}

function checkTiming(intent: UseIntent, subject: UseSubject, board: UseBoard, use: BoundUse, issues: Issues) {
  const { actor, turn } = board;
  if (!turn) return issues.block("notRunning", "The fight is not running.");
  if (!sameJson(turn, intent.turn)) issues.block("turnChanged", "The turn has changed. Check that this use still fits.");
  if (!board.ownTurn) issues.block("notOwnTurn", `This takes ${use.timing === "action" ? "an action" : "a Bonus Action"} on the actor's own turn. Resolve a readied or reactive use by hand.`);
  const live = subject.kind === "pc" && subject.sheet.context.authority.kind === "live" ? subject.sheet.context.authority.combat.conditions ?? [] : [];
  if (actor.inGrave || actor.inReserve || actor.currentHp <= 0 || actor.conditions.some(isIncapacitatingCondition)
    || subject.kind === "pc" && pcIncapacitated(subject.sheet.vitals, live)) {
    issues.block("actorUnavailable", "The actor cannot act now.");
  }
}

/** The chosen targets that can be affected. Nothing is dropped from the intent: an excess or a lost target is reported. */
function checkTargets(targets: readonly UseMember[], { rolls }: UseIntent, board: UseBoard, { targeting }: BoundUse, issues: Issues): UseParticipant[] {
  const { who, max } = targeting;
  const type = targetType(who);
  if (!targets.length) issues.ask("Choose a target.", {}, "noTarget");
  if (max !== null && targets.length > max) {
    issues.block("tooManyTargets", `Choose at most ${max} ${max === 1 ? "target" : "targets"}. ${targets.length} are chosen.`);
  }
  const seen = new Set<number>();
  return targets.flatMap(target => {
    const { instanceId } = target;
    if (seen.has(instanceId)) {
      issues.block("repeatedTarget", "A target is chosen twice.", { instanceId });
      return [];
    }
    seen.add(instanceId);
    const found = board.participants.find(entry => sameMember(entry, target));
    // One answer for a target that left, was hidden or never was, so it tells nothing about which.
    if (!found || found.inGrave || found.inReserve) {
      issues.block("targetUnavailable", "This target is not available.", { instanceId });
      return [];
    }
    if (who === "other" && sameMember(found, board.actor)) {
      issues.block("targetKind", "Choose a creature other than yourself.", { instanceId });
      return [];
    }
    if (who === "self" && !sameMember(found, board.actor)) {
      issues.block("targetKind", "This affects only the one using it.", { instanceId });
      return [];
    }
    // A player is told to check it at the table, whatever the board knows. A swarm is typed by its members, in the plural.
    // The wrong type spends the cast and looks like a passed save (PHB 2024 p. 238), so a pass goes through.
    const passed = rolls.kind === "save" && rolls.marks.some(entry => entry.instanceId === instanceId && entry.mark === "pass");
    if (type && !passed && board.seat === "gm" && found.creatureType && !new RegExp(`\\b${type}s?\\b`, "i").test(found.creatureType)) {
      issues.block("targetKind", `This target is not a ${type}. Remove it, or mark Pass to use the cast with no effect on it.`, { instanceId });
      return [];
    }
    return [found];
  });
}

/** The application this use leaves. One that goes by HP has none until its branch is answered, and a success can leave its own. */
function lastingOf({ resolution }: BoundUse, rolls: UseRolls) {
  if (resolution.kind === "threshold") {
    const branch = rolls.kind === "threshold" && rolls.branch && resolution[rolls.branch];
    return branch && branch.does === "lasting" ? branch.lasting : undefined;
  }
  if (resolution.kind === "save" && resolution.lastingOnPass && rolls.kind === "save" && rolls.marks[0]?.mark === "pass") return resolution.lastingOnPass;
  return resolution.kind === "heal" ? undefined : resolution.lasting;
}
const holds = (held: HeldConcentration | undefined): held is HeldConcentration => !!held && (held.manual || held.applications.length > 0);

/** Casting ends the earlier concentration, whoever saves. The person agrees to exactly what is held now, never to a later hold. */
function checkConcentration({ replaces, rolls }: UseIntent, { held }: UseBoard, use: BoundUse, issues: Issues) {
  const needed = !!(use.resolution.lasting ?? lastingOf(use, rolls))?.concentration && holds(held);
  if (needed && !replaces) issues.ask("Confirm that this ends what the actor concentrates on now.", {}, "concentration");
  else if (replaces && !(needed && sameConcentration(replaces, held))) {
    issues.block("concentration", needed ? "What the actor concentrates on has changed. Confirm again." : "This ends no concentration. Review it again.");
  }
}

/** The total when it is one of the roll's. */
function checkTotal(total: number | null | undefined, roll: UseRoll, issues: Issues, what: string, part?: number): number | undefined {
  const more = part === undefined ? {} : { part };
  if (total === null || total === undefined) issues.ask(`Enter ${what} (${roll.text}).`, more);
  else if (!inRoll(total, roll)) issues.block("range", rollIssue(roll, part === undefined ? undefined : what), more);
  else return total;
  return undefined;
}

/** Whether the caster's Hex is still on the target when this cast hits it. */
export const hexStays = ({ hexed, hexHeld }: Pick<UseParticipant, "hexed" | "hexHeld">, concentrates: boolean) => !!hexed && !(hexHeld && concentrates);

/** The Hex die of one hit, 0 for a target without the curse and undefined while it is still to come. */
function hexDamage(hexed: boolean, { grade, hex }: Pick<UseStrike, "grade" | "hex">, issues: Issues, label = "") {
  const dice = hexDice(grade);
  if (!hexed) {
    if (hex === undefined) return 0;
    issues.block("answer", `${label}Hex is no longer on this target. Check the damage again.`);
  } else if (hex === undefined) issues.ask(`${label}${label ? "enter" : "Enter"} the necrotic damage from Hex (${dice.text}).`);
  else if (!inRoll(hex, dice)) issues.block("range", `${label}${rollIssue(dice, "Hex")}`);
  else return hex;
}

/** One hit's damage of one type meets a defense as one amount, so Resistance rounds once. */
function withHex(portions: DamagePortion[], hex: number): DamagePortion[] {
  if (!hex) return portions;
  const same = portions.findIndex(part => part.damageType === "necrotic");
  return same < 0 ? [...portions, { damageType: "necrotic", amount: hex }]
    : portions.map((part, index) => index === same ? { ...part, amount: part.amount + hex } : part);
}

/**
 * Half of what the target takes of the spell's own damage once its defenses are in. Temporary HP it loses and damage
 * beyond 0 HP count as dealt. A Hex die beside it heals nothing.
 */
export function drainedHealing({ instanceId, effect }: UseOutcome, defenses: readonly DamageDefense[]): number {
  if (effect.kind !== "damage" || !effect.drained) return 0;
  const dealt = resolveDamage({ mode: "rolled", targetId: instanceId, portions: effect.drained, share: effect.share, defenses });
  return dealt.status === "damage" ? Math.floor(dealt.amount / 2) : 0;
}

const healed = (target: UseMember, amount: number | "full"): UseOutcome => ({ ...member(target), effect: { kind: "heal", amount }, affected: false });
const granted = (target: UseMember, amount: number): UseOutcome => ({ ...member(target), effect: { kind: "grant", amount }, affected: false });

function settleHeal(resolution: Extract<UseResolution, { kind: "heal" }>, rolls: Extract<UseRolls, { kind: "heal" }>,
  targets: readonly UseParticipant[], intended: readonly UseMember[], issues: Issues): Settled {
  if (rolls.total !== undefined && resolution.by !== "roll" && resolution.by !== "hitDice") issues.block("answer", "This healing takes no rolled total.");
  if (rolls.amounts && resolution.by !== "pool") issues.block("answer", "This healing is not divided among the targets.");
  if (rolls.dice && resolution.by !== "hitDice") issues.block("answer", "This healing spends no Hit Dice.");
  switch (resolution.by) {
    case "roll": {
      const total = checkTotal(rolls.total, resolution.roll, issues, "the healing");
      return { rolls, outcomes: total === undefined ? [] : targets.map(target => healed(target, total)) };
    }
    case "hitDice": {
      const picked = hitDiceRoll(resolution, rolls.dice);
      if ("open" in picked) issues.ask(picked.open);
      else if ("wrong" in picked) issues.block("answer", picked.wrong);
      const total = "roll" in picked ? checkTotal(rolls.total, picked.roll, issues, "the healing") : undefined;
      return { rolls, outcomes: total === undefined ? [] : targets.map(target => healed(target, total)) };
    }
    case "fixed": return { rolls, outcomes: targets.map(target => healed(target, resolution.amount)) };
    case "full": return { rolls, outcomes: targets.map(target => healed(target, "full")) };
    case "pool": {
      const what = resolution.temporary ? "temporary HP" : "healing";
      const What = resolution.temporary ? "Temporary HP are" : "Healing is";
      const amounts = new Map<number, number>();
      for (const { instanceId, amount } of rolls.amounts ?? []) {
        if (amounts.has(instanceId) || !intended.some(target => target.instanceId === instanceId)) {
          issues.block("answer", `${What} entered for someone who is not a target.`, { instanceId });
        }
        if (!Number.isSafeInteger(amount) || amount < 1) issues.block("range", "Give each target at least 1 HP, or remove it.", { instanceId });
        amounts.set(instanceId, amount);
      }
      const over = [...amounts.values()].reduce((sum, amount) => sum + amount, 0) - resolution.total;
      if (over > 0) issues.block("range", `That is ${over} HP more than the ${resolution.total} to divide.`);
      // One question for all of them, so a request cannot be sent with a target left out.
      if (targets.some(target => !amounts.has(target.instanceId))) issues.ask(`Enter the ${what} for each target.`);
      const given = intended.flatMap(({ instanceId }) => {
        const amount = amounts.get(instanceId);
        return amount === undefined ? [] : [{ instanceId, amount }];
      });
      return {
        rolls: given.length ? { kind: "heal", amounts: given } : { kind: "heal" },
        outcomes: targets.flatMap(target => {
          const amount = amounts.get(target.instanceId);
          return amount === undefined ? [] : [(resolution.temporary ? granted : healed)(target, amount)];
        }),
      };
    }
  }
}

// ─── What follows ─────────────────────────────────────────────────────────────

/** One attack of a cast against its own target. Nothing comes back while an answer is missing. */
function settleStrike(resolution: UseAttacks, strike: UseStrike, index: number, targets: readonly UseParticipant[], issues: Issues, earlierHit = false): UseOutcome[] {
  const { unit, damage } = resolution;
  const { instanceId, grade, damage: total, agonizing, hex: hexTotal } = strike;
  const label = strikeLabel(unit, index);
  const target = targets.find(row => row.instanceId === instanceId);
  if (instanceId === undefined) issues.ask(`${label}: choose a target.`);
  else if (!target) issues.block("targetUnavailable", `${label}: choose an available target.`);
  else checkWard(issues, target, strike, earlierHit);
  if (!grade) issues.ask(`${label}: mark a hit, a miss or a critical hit.`);
  if (agonizing !== undefined && (!resolution.agonizing || !grade || grade === "miss")) {
    issues.block("answer", `${label}: Agonizing Blast does not apply to this attack.`);
  }
  if (grade === "miss" && (total !== undefined || hexTotal !== undefined)) issues.block("answer", `${label}: a miss deals no damage.`);
  if (!target || !grade) return [];
  const result = { ...member(target), result: grade, strike: index, affected: false };
  if (grade === "miss") return [{ ...result, effect: { kind: "none" } }];
  if (target.hitRider) issues.block("answer", `${label}: ${target.hitRider} can add damage. Resolve the cast and each hit with the manual tools.`);
  const { roll } = strikeDice(resolution, { grade, agonizing });
  if (total === undefined) issues.ask(`${label}: enter the ${damage.damageType} damage (${roll.text}).`);
  else if (!inRoll(total, roll)) issues.block("range", `${label}: ${rollIssue(roll)}`);
  const hex = hexDamage(!!target.hexed, { grade, hex: hexTotal }, issues, `${label}: `);
  if (total === undefined || !inRoll(total, roll) || hex === undefined) return [];
  return [{ ...result, effect: { kind: "damage", portions: withHex([{ damageType: damage.damageType, amount: total }], hex), share: "full" } }];
}

function settleSave(use: BoundUse, resolution: UseSave, rolls: Extract<UseRolls, { kind: "save" }>, targets: readonly UseParticipant[],
  intended: readonly UseMember[], issues: Issues, seat: UseBoard["seat"]): Settled & { rolls: { kind: "save" } } {
  const marks = new Map<number, (typeof rolls.marks)[number]>();
  for (const entry of rolls.marks) {
    const { instanceId } = entry;
    if (marks.has(instanceId) || !intended.some(target => target.instanceId === instanceId)) issues.block("answer", "A save is marked for someone who is not a target.", { instanceId });
    marks.set(instanceId, entry);
  }
  const { damage } = resolution;
  if (!damage && rolls.damage !== undefined) issues.block("answer", "This use deals no damage.");
  const others = damage?.others ?? [];
  if (rolls.others && rolls.others.length !== others.length) issues.block("answer", "Enter one total for each kind of damage.");
  const allSaved = damage?.onPass === "zero" && targets.length > 0 && targets.every(t => marks.get(t.instanceId)?.mark === "pass");
  // The player sends a target without a total. Even a total in both ranges must
  // be re-entered if the GM changes to a target that needs a different die.
  let dice = damage?.roll;
  if (damage?.woundedRoll) {
    const wounded = targets.length === 1 && seat === "gm" ? targets[0].wounded : undefined;
    if (wounded === undefined) {
      dice = undefined;
      if (rolls.damage !== undefined || rolls.wounded !== undefined) issues.block("answer", "The GM enters this damage.");
      if (seat === "gm" && targets.length === 1) issues.block("answer", "Check the target’s current HP.");
    } else {
      if (wounded) dice = damage.woundedRoll;
      if (rolls.damage !== undefined && rolls.wounded !== wounded) issues.block("answer", "The damage dice changed. Enter a new total.");
    }
  } else if (rolls.wounded !== undefined) issues.block("answer", "This damage does not depend on HP.");
  const total = damage && dice && (!allSaved || rolls.damage !== undefined)
    ? checkTotal(rolls.damage, dice, issues, `the ${damage.damageType} damage`, others.length ? 0 : undefined) : undefined;
  const totals = [total, ...others.map((part, index) =>
    checkTotal(rolls.others?.[index], part.roll, issues, `the ${part.damageType} damage`, index + 1))];
  const portions = damage && totals.every(amount => amount !== undefined)
    ? [damage, ...others].map((part, index) => ({ amount: totals[index]!, damageType: part.damageType })) : undefined;
  const decided = spellDefinition(use.definition.key)?.typeDecides;
  const outcomes = targets.flatMap((target): UseOutcome[] => {
    const { instanceId } = target;
    const mark = marks.get(instanceId)?.mark;
    if (!mark) {
      issues.ask("Mark this target's save.", { instanceId });
      return [];
    }
    if (seat === "gm" && damage && spellDefinition(use.definition.key)?.checksCast && target.petrified) {
      issues.block("answer", "Petrification grants Resistance to damage. Resolve this cast with the sheet and Damage.", { instanceId });
      return [];
    }
    if (seat === "gm" && decided && mark !== decided.mark && matchesType(target.creatureType, decided.type) === "yes") {
      issues.block("answer", `${decided.type}s automatically ${decided.mark === "fail" ? "fail" : "succeed"} against ${use.name}. ${decided.exception}`, { instanceId });
      return [];
    }
    if (seat === "gm" && use.definition.key === "xphb/blindness-deafness" && mark === "fail" && target.hasBlindnessDeafness) {
      issues.block("answer", "Blindness/Deafness is already on this target. Resolve overlapping casts manually.", { instanceId });
      return [];
    }
    const share = mark === "fail" ? "full" : damage?.onPass ?? "zero";
    if (damage && share !== "zero" && !portions) return [];
    return [{
      ...member(target), result: mark, affected: !!(mark === "fail" ? resolution.lasting : resolution.lastingOnPass),
      effect: portions && share !== "zero" ? { kind: "damage", portions, share } : { kind: "none" },
    }];
  });
  return {
    rolls: { ...rolls, marks: intended.flatMap(({ instanceId }) => marks.get(instanceId) ?? []) },
    outcomes,
  };
}

export const branchFor = ({ limit }: Pick<UseThreshold, "limit">, hp: number): UseBranchKey => hp <= limit ? "atMost" : "above";

/** Why the table settles this death itself. */
export function deathRuling({ hp, deathWard, deathSaves }: NonNullable<UseParticipant["standing"]>) {
  if (hp <= 0) return "This target is already at 0 HP. Choose another one.";
  if (deathWard) return "Death Ward stops this death and then ends. Cast from the sheet and end the ward with Effect.";
  if (deathSaves) return "This target makes death saves, but this kills it outright. Cast from the sheet, set its HP to 0 and mark three failed saves.";
}

/** The GM reads which side of the limit the target is on and answers for that side alone. A player only names the target, and
 * hears the same whatever its HP are. */
function settleThreshold(resolution: UseThreshold, rolls: Extract<UseRolls, { kind: "threshold" }>, targets: readonly UseParticipant[],
  issues: Issues, seat: UseBoard["seat"]): Settled {
  const none = { rolls, outcomes: [] };
  if (seat !== "gm") {
    if (rolls.branch !== undefined || rolls.damage !== undefined) issues.block("answer", "Only the GM answers for the target of this use.");
    else for (const { instanceId } of targets) issues.ask("The GM works out what this does to the target.", { instanceId });
    return none;
  }
  if (targets.length !== 1) return none;
  const [target] = targets;
  const { standing, instanceId } = target;
  const wrong = (message: string) => {
    issues.block("answer", message, { instanceId });
    return none;
  };
  if (!standing) return wrong("Check the target’s current HP.");
  const key = branchFor(resolution, standing.hp);
  const branch = resolution[key];
  const ruling = branch.does === "dies" && deathRuling(standing);
  if (ruling) return wrong(ruling);
  if (rolls.branch !== undefined && rolls.branch !== key) return wrong("The target’s HP crossed the limit. Check again what this does to it.");
  if (branch.does === "damage") {
    if (target.petrified) return wrong("Petrification grants Resistance to damage. Resolve this cast with the sheet and Damage.");
    if (rolls.damage !== undefined && rolls.branch === undefined) return wrong("Enter the damage again for the target’s current HP.");
    const amount = checkTotal(rolls.damage, branch.roll, issues, `the ${branch.damageType} damage`);
    return amount === undefined ? none : { rolls, outcomes: [{ ...member(target), affected: false,
      effect: { kind: "damage", portions: [{ damageType: branch.damageType, amount }], share: "full" } }] };
  }
  if (rolls.damage !== undefined) return wrong("This deals no damage to the target.");
  if (rolls.branch === undefined) {
    issues.ask("Confirm what this does to the target.", { instanceId });
    return none;
  }
  return { rolls, outcomes: [{ ...member(target), effect: { kind: branch.does === "dies" ? "dies" : "none" }, affected: branch.does === "lasting" }] };
}

function settle(use: BoundUse, rolls: UseRolls, targets: readonly UseParticipant[], intended: readonly UseMember[], issues: Issues, { seat, actor }: UseBoard): Settled {
  const { resolution } = use;
  const none = { rolls, outcomes: [] };
  if (rolls.kind !== resolution.kind) {
    issues.block("answer", "These answers belong to another kind of use.");
    return none;
  }
  if ((rolls.kind === "attack" || rolls.kind === "save") && rolls.agonizing !== undefined &&
      (!("agonizing" in resolution) || !resolution.agonizing || rolls.kind === "attack" && (!rolls.grade || rolls.grade === "miss"))) {
    issues.block("answer", "Agonizing Blast does not apply to this roll.");
  }
  if (resolution.kind === "restore" && rolls.kind === "restore") {
    if (targets.length !== 1) return none;
    const [target] = targets;
    const cause = target.restoration;
    if (!cause) issues.block("targetKind", "Choose a target with one supported effect or resolve this cure manually.");
    else if (!rolls.cause) issues.ask("Choose the condition to end.");
    else if (!sameJson(cause, rolls.cause)) issues.block("answer", "The effect changed. Check the condition again.");
    else return { rolls, outcomes: [{ ...member(target), effect: { kind: "restore", cause }, affected: false }] };
    return none;
  }
  if (resolution.kind === "stabilize" && rolls.kind === "stabilize") {
    for (const target of targets) {
      if (target.canStabilize === false || seat === "gm" && target.canStabilize === undefined) {
        issues.block("targetKind", "Choose a creature at 0 HP that uses death saves and isn’t dead.", { instanceId: target.instanceId });
      }
    }
    return { rolls, outcomes: targets.map(target => ({ ...member(target), effect: { kind: "stabilize" }, affected: false })) };
  }
  if (resolution.kind === "tempHp" && rolls.kind === "tempHp") {
    const { roll, lasting } = resolution;
    // A fixed amount leaves nothing to roll.
    const total = checkTotal(rolls.total ?? (roll.min === roll.max ? roll.min : undefined), roll, issues, "the temporary HP");
    if (rolls.expected !== actor.tempHp || (!actor.tempHp && rolls.choice)) {
      issues.block("answer", "Temporary HP changed. Review the current amount.");
    } else if (actor.tempHp && !rolls.choice) {
      issues.ask("Choose whether to keep or replace your temporary HP.");
    } else if (total !== undefined && targets.length === 1) {
      const choice = rolls.choice ?? "replace";
      const amount = choice === "keep" ? actor.tempHp : total;
      return { rolls, outcomes: [{ ...member(actor), effect: { kind: "tempHp", choice, amount }, affected: !!lasting }] };
    }
    return none;
  }
  if (resolution.kind === "heal" && rolls.kind === "heal") return settleHeal(resolution, rolls, targets, intended, issues);
  if (resolution.kind === "buff" && rolls.kind === "buff") {
    return { rolls, outcomes: targets.map(target => ({ ...member(target), effect: { kind: "none" }, affected: true })) };
  }
  if (resolution.kind === "attacks" && rolls.kind === "attacks") {
    const { count, unit, each } = resolution;
    if (rolls.attacks.length !== (each ? intended.length : count)) {
      issues.block("answer", each ? `Make one ${unit.toLowerCase()} against each target.`
        : `Assign exactly ${count} ${unit.toLowerCase()}${count === 1 ? "" : "s"} for this cast.`);
      return none;
    }
    const assigned = new Set<number>();
    const hit = new Set<number>();
    const outcomes = rolls.attacks.flatMap((strike, index) => {
      const { instanceId, grade } = strike;
      const label = strikeLabel(unit, index);
      if (each && instanceId !== undefined && assigned.has(instanceId)) {
        issues.block("repeatedTarget", `${label}: each target takes one ${unit.toLowerCase()}.`, { instanceId });
      }
      const outcome = settleStrike(resolution, strike, index, targets, issues, instanceId !== undefined && hit.has(instanceId));
      if (instanceId !== undefined && targets.some(row => row.instanceId === instanceId)) {
        assigned.add(instanceId);
        if (grade && grade !== "miss") hit.add(instanceId);
      }
      return outcome;
    });
    if (targets.some(target => !assigned.has(target.instanceId)) && rolls.attacks.every(row => row.instanceId !== undefined)) {
      issues.block("answer", "Assign an attack to each selected target or remove the unused targets.");
    }
    return { rolls, outcomes };
  }
  if (resolution.kind === "attack" && rolls.kind === "attack") {
    for (const target of targets) checkWard(issues, target, rolls);
    const { grade, damage, attackTotal, bladeWard } = rolls;
    if (!grade) {
      issues.ask("Mark a hit, a miss or a critical hit.");
      return none;
    }
    const missed = grade === "miss";
    // Nothing that belongs to a hit alone stays with a miss.
    const answers: Extract<UseRolls, { kind: "attack" }> = !missed ? { ...rolls, grade }
      : { kind: "attack", grade, ...(attackTotal !== undefined && { attackTotal }), ...(bladeWard !== undefined && { bladeWard }) };
    const affected = !!resolution.lasting && (!missed || !!resolution.lasting.evenOnMiss);
    if (missed && !resolution.onMiss) {
      return { rolls: answers, outcomes: targets.map(target => ({ ...member(target), result: grade, effect: { kind: "none" }, affected })) };
    }
    if (use.source.kind === "pcSpell" && !missed) {
      for (const target of targets) {
        if (target.hitRider) issues.block("answer", `${target.hitRider} can add damage. Resolve the cast and hit with the manual tools.`);
      }
    }
    const parts = resolution.damage;
    const totals: (number | undefined)[] = [];
    if (damage?.by === "average") {
      if (grade === "critical") issues.block("answer", "A critical hit has no printed average. Enter the rolled damage.");
      else if (parts.some(part => part.average === undefined)) issues.block("answer", "This damage has no printed average. Enter the rolled damage.");
      else totals.push(...parts.map(part => part.average));
    } else if (damage && damage.totals.length !== parts.length) issues.block("answer", "Enter one total for each kind of damage.");
    else {
      parts.forEach((part, index) => {
        const roll = grade === "critical" ? part.critical : part.roll;
        const several = parts.length > 1 ? index : undefined;
        // A flat amount leaves nothing to roll.
        const entered = damage?.totals[index] ?? (roll.min === roll.max ? roll.min : undefined);
        totals.push(checkTotal(entered, roll, issues, `the ${part.damageType && part.damageType + " "}damage`, several));
      });
    }
    const hexes = targets.map(target => missed ? 0 : hexDamage(hexStays(target, !!resolution.lasting?.concentration), rolls, issues));
    // A chosen type still to come leaves nothing to judge a defense by.
    if (totals.length !== parts.length || totals.some(total => total === undefined) || hexes.some(hex => hex === undefined)
      || parts.some(part => !part.damageType)) return none;
    const portions = parts.map((part, index) => ({ amount: totals[index]!, damageType: part.damageType }));
    return {
      rolls: damage?.by === "average" ? rolls : { ...answers, damage: { by: "rolled", totals: totals as number[] } },
      outcomes: targets.map((target, index) => ({ ...member(target), result: grade, affected,
        effect: { kind: "damage", portions: withHex(portions, hexes[index]!), share: missed && resolution.onMiss || "full",
          ...(resolution.drains && { drained: portions }) } })),
    };
  }
  if (resolution.kind === "threshold" && rolls.kind === "threshold") return settleThreshold(resolution, rolls, targets, issues, seat);
  if (resolution.kind === "save" && rolls.kind === "save") return settleSave(use, resolution, rolls, targets, intended, issues, seat);
  if (resolution.kind === "attackSave" && rolls.kind === "attackSave") {
    const { strike, damage, marks } = rolls;
    // The attack belongs to its creature, never to a place in the list, so one that is no longer a target leaves it open.
    if (strike.instanceId === undefined) issues.ask("Choose which target the attack is against.");
    const struck = strike.instanceId === undefined ? [] : settleStrike(resolution.attack, strike, 0, targets, issues);
    const saves = settleSave(use, resolution.save, { kind: "save", marks, ...(damage !== undefined && { damage }) }, targets, intended, issues, seat);
    return { rolls: { ...rolls, marks: saves.rolls.marks }, outcomes: [...struck, ...saves.outcomes] };
  }
  return none;
}

/** A player applies healing or a buff for its own side alone. Anything else, or a side the board does not say, goes to the GM. */
function routeOf(use: BoundUse, board: UseBoard, chosen: readonly UseMember[], targets: readonly UseParticipant[]): UsePreview["route"] {
  if (board.seat === "gm") return "direct";
  const friendly = targets.length === chosen.length && targets.every(target => sameMember(target, board.actor)
    || target.affiliation === "party" || target.affiliation === "ally");
  if (use.resolution.kind === "stabilize") return friendly && targets.every(row => row.canStabilize !== undefined) ? "direct" : "gm";
  return (use.resolution.kind === "tempHp" || use.resolution.kind === "heal" || use.resolution.kind === "buff" || use.resolution.kind === "restore") && friendly ? "direct" : "gm";
}

/**
 * Judge one use against the actor and the board as they are now. The client calls it on every change of a draft, and the
 * server again on what it has locked, trusting nothing the client worked out. A refusal means the use itself cannot stand.
 * Issues in the preview are about what was chosen and entered, which is kept.
 */
export function reviewUse(intent: UseIntent, subject: UseSubject, board: UseBoard): UseReview {
  const bound = bindIntent(intent, subject, board);
  if (!bound.ok) return bound;
  const { use } = bound;
  const issues = new Issues();
  checkTiming(intent, subject, board, use, issues);
  if (use.definition.key === "xphb/blindness-deafness" && !intent.impairment) issues.ask("Choose Blinded or Deafened for this cast.");
  if (use.resolution.kind === "save" && use.resolution.damage?.choice && !intent.damageType) issues.ask("Choose Radiant or Necrotic damage for this cast.");
  const chosen = (use.targeting.who === "self" && !intent.targets.length ? [board.actor] : intent.targets).map(member);
  const targets = checkTargets(chosen, intent, board, use, issues);
  checkConcentration(intent, board, use, issues);
  const choice = spellDefinition(use.definition.key)?.choice;
  if (choice && intent.choice === undefined) issues.ask(`Choose the ${choice.label.toLowerCase()} for this cast.`);
  // The caster's own damage could end the concentration this same cast begins.
  if ((use.resolution.kind === "save" || use.resolution.kind === "attack") && use.resolution.damage && use.resolution.lasting?.concentration && targets.some(target => sameMember(target, board.actor))) {
    issues.block("answer", `${use.name} on yourself also tests its concentration. Resolve it with the sheet, Damage and Effect.`, { instanceId: board.actor.instanceId });
  }
  const { rolls, outcomes } = settle(use, intent.rolls, targets, chosen, issues, board);
  const status = issues.wrong.length ? "blocked" : issues.missing.length ? "incomplete" : "ready";
  const lasting = lastingOf(use, rolls);
  const due = outcomes.filter(outcome => outcome.affected);
  const recipients = (lasting?.onCaster && due.length ? [board.actor] : due).map(member);
  return { ok: true, preview: {
    status, issues: [...issues.wrong, ...issues.missing], route: routeOf(use, board, chosen, targets), use, outcomes,
    lasting: lasting && recipients.length ? { ...lasting, recipients } : null,
    intent: { ...intent, actor: member(intent.actor), source: use.source, targets: chosen, rolls },
  } };
}

/** What still keeps a ready preview from being applied. The server asks it last, before any write. */
export function useCommitIssue({ status, use, route }: UsePreview): UseRefusal | null {
  if (!use.applies) return refuse("previewOnly", "This use can only be previewed for now. Apply it with the existing tools.");
  if (route !== "direct") return refuse("gmOnly", "The GM applies this action.");
  if (use.checkedBy !== "record") return refuse("unverified", "The Compendium entry behind this was not checked.");
  return status === "ready" ? null : refuse("changed", "This use needs another look before it is applied.");
}
