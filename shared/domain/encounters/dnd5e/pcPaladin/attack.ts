import type {
  PaladinAction, PaladinAttack, PaladinAttacks, PaladinMark, PaladinState, PaladinStrike,
} from "shared/DTO/pcSheets/paladin.js";
import type { PcTiming } from "shared/DTO/pcSheets/types.js";
import { wieldedRune } from "./deathKnight.js";
import { attacksBesideCommand, companionCosts, companionTurn } from "../pcOwnerTurn.js";
import { attackWeapons, type AttackWeapon } from "./armory.js";
import { breakPeace, sameName } from "./capstone.js";
import { paladinMagic } from "./casting.js";
import { incapacitated, paladinConditions } from "./state.js";
import { PALADIN_TRAITS } from "./traits.js";
import { refuse, use, type PaladinPlan, type PaladinUse, type Refusal } from "./use.js";

type Context = Pick<PaladinUse, "sheet" | "paladin" | "state">;
type AttackInput = Pick<PaladinAttack, "target" | "mode" | "grip" | "result" | "otherHeld" | "object">;

export function attackStats(context: Context, weapon: AttackWeapon, input: AttackInput) {
  const { paladin, state, sheet } = context;
  const { grip, target, result, mode } = input;
  const { name, feet } = target;
  const sacred = state.effects?.sacredWeapon;
  const blessed = !weapon.ranged && !weapon.unarmed && !!sacred && (sacred.weaponId
    ? sacred.weaponId === weapon.id : sameName(sacred.targets?.[0] ?? "", weapon.name));
  const vow = !!name && sameName(state.effects?.vow?.targets?.[0] ?? "", name);
  const vex = state.marks?.some(mark => mark.kind === "Vex" && sameName(mark.target, name));
  const hit: PaladinStrike["hit"] = weapon.unarmed ? "unarmed" : weapon.ranged ? "ranged" : grip === "throw" ? "thrown" : "melee";
  const range = grip === "throw" ? weapon.thrown : weapon.ranged;
  const reach = range?.[1] ?? weapon.reach ?? 5;
  const advantage = [...(vow ? ["Vow of Enmity"] : []), ...(vex ? ["Vex"] : [])];
  if (state.spells?.some(row => row.name === "Guided Prayer")) advantage.push("Guided Prayer");
  const heavy = weapon.ranged ? "dex" : "str";
  const disadvantage = [
    ...(weapon.heavy && sheet.calculated.abilities[heavy].score < 13 ? [`Heavy · ${heavy.toUpperCase()} below 13`] : []),
    ...(range && feet > range[0] ? ["Long range"] : []),
  ];
  const sacredBonus = blessed ? paladinMagic(sheet, paladin).bonus : 0;
  const attack = weapon.attack + sacredBonus;
  const great = grip === "two" && !!paladin.traits.greatWeapon;
  const dueling = weapon.dueling && grip !== "two" && !input.otherHeld;
  const thrown = weapon.thrownStyle && (grip === "shoot" || grip === "throw");
  const reduced = mode === "cleave" || mode !== "normal" && !paladin.traits.twoWeapons;
  const bonus = reduced ? Math.min(0, weapon.modifier) : weapon.modifier;
  const damage = weapon.damage + bonus + (dueling ? 2 : 0) + (thrown ? 2 : 0);
  const sides = grip === "two" ? Math.max(weapon.sides, weapon.versatile ?? 0) : weapon.sides;
  const multiplier = result === "critical" ? 2 : result === "miss" ? 0 : 1;
  const count = weapon.count * multiplier;
  const radiant = paladin.traits.radiant && hit !== "ranged" ? multiplier : 0;
  const decay = !input.object && state.spells?.some(row => row.cursed?.some(cursed => sameName(cursed, name))) ? multiplier : 0;
  const runic = paladin.traits.runicStrikes && hit !== "ranged" ? multiplier : 0;
  const inscription = wieldedRune(state);
  const rune = inscription?.rune;
  const frost = rune === "Frost" && (mode === "nick" || mode === "light") ? multiplier : 0;
  const fresh = !state.turn && mode === "normal" && (state.attacks?.count ?? 0) >= attackLimit(context, weapon);
  const unholy = multiplier && !input.object && rune === "Unholy" && weapon.heavy && inscription?.weapon === weapon.id
    && (!state.attacks?.unholy || fresh) ? Math.max(1, sheet.calculated.abilities.cha.modifier) : 0;
  const ignore = rune === "Frost" ? "cold" : rune === "Unholy" ? "necrotic" : undefined;
  const favor = hit !== "unarmed" && state.spells?.some(row => row.name === "Divine Favor") ? multiplier : 0;
  const mantle = state.spells?.some(row => row.focus && row.name === "Crusader's Mantle") ? multiplier : 0;
  return { blessed, sacredBonus, hit, reach, range, advantage, disadvantage, attack, great, dueling, thrown, damage, sides, count, radiant, decay, runic, frost, unholy, ignore, favor, mantle,
    topple: 8 + weapon.modifier + sheet.calculated.proficiency };
}

/** What a tracked turn has paid through the companion. */
const companionOf = ({ sheet, state }: Pick<Context, "sheet" | "state">) => companionCosts(state.turn && companionTurn(sheet.play));

export function attackLimit(context: Context, weapon: AttackWeapon) {
  const { attacksPerAction, pactWeapon } = context.sheet.calculated;
  const limit = pactWeapon?.attackId === weapon.id ? Math.max(attacksPerAction, pactWeapon.attacks ?? 1) : attacksPerAction;
  return companionOf(context).commanded ? attacksBesideCommand(limit) : limit;
}

/** As `attackLimit`, for a feature that replaces an attack of the Attack action. A 2014 command leaves only a weapon attack. */
export const replaceableAttacks = (context: Pick<Context, "sheet" | "state">) => companionOf(context).commanded ? 0 : context.sheet.calculated.attacksPerAction;

/** Attacks of this Attack action that were made or traded away, here and with the companion. */
export const attacksSpent = ({ sheet, state }: Pick<Context, "sheet" | "state">, count = state.attacks?.count ?? 0) =>
  count + companionOf({ sheet, state }).attacks;

/** What a sheet shows as left of `limit`. An action taken with the companion leaves none. */
export const attacksLeft = (context: Pick<Context, "sheet" | "state">, limit: number) =>
  companionOf(context).action ? 0 : Math.max(0, limit - attacksSpent(context));

/** A later attack belongs to an action that was paid before, unless the companion took that action for something else. */
const actionGone = (context: Pick<Context, "sheet" | "state">) =>
  companionOf(context).action
    ? refuse("Your action was used with your companion. It returns at the start of your next turn.") : undefined;

/** An attack replaced by a class feature still belongs to the same Attack action. */
export function takeAttack({ sheet, state }: Pick<Context, "sheet" | "state">, attacks: PaladinAttacks, limit: number, lines: string[]): PcTiming | Refusal {
  const gone = actionGone({ sheet, state });
  if (gone) return gone;
  if (state.turn && attacksSpent({ sheet, state }, attacks.count) >= limit) return refuse("No attacks remain in this Attack action.");
  const first = !attacks.count && state.turn && state.turn.action !== PALADIN_TRAITS.sacredWeapon.name
    && state.turn.action !== PALADIN_TRAITS.vow.name;
  if (!attacks.count) attacks.revision = sheet.revisions.play + 1;
  attacks.count++;
  if (state.turn) lines.push(`Attack ${attacksSpent({ sheet, state }, attacks.count)} of ${limit}`);
  // Beside a 2014 command this is the one attack that Extra Attack leaves. Both name the same action, so it stays spent here
  // when the command alone is taken back.
  return first ? "action" : "other";
}

/** The Light property grants one extra attack. Nick changes its timing, never its number. */
function payAttack(context: Context, weapon: AttackWeapon, action: PaladinAttack, lines: string[]): PcTiming | Refusal {
  const { state } = context;
  const { mode, grip, target, cleaveFeet } = action;
  const prior = state.attacks;
  const limit = attackLimit(context, weapon);
  const attacks: PaladinAttacks = { ...prior ?? { count: 0 } };
  let timing: PcTiming = "other";
  delete attacks.cleave;
  const gone = mode === "cleave" || mode === "nick" ? actionGone(context) : undefined;
  if (gone) return gone;
  if ((mode === "nick" || mode === "light") && companionOf(context).commanded) return refuse("The Light property’s extra attack needs the Attack action. You used yours to command your companion.");
  if (mode === "normal") {
    const taken = takeAttack(context, attacks, limit, lines);
    if (typeof taken !== "string") return taken;
    timing = taken;
    if (weapon.light) attacks.light = [...new Set([...attacks.light ?? [], weapon.id])].slice(-12);
  } else if (mode === "cleave") {
    if (prior?.cleaved || prior?.cleave?.weapon !== weapon.id || weapon.property !== "Cleave" || grip !== "two") {
      return refuse("Cleave needs a preceding melee hit with this weapon, once per turn.");
    }
    if (action.object || sameName(target.name, prior.cleave.first) || cleaveFeet === undefined || cleaveFeet > 5) {
      return refuse("Choose a second creature within 5 ft. of the first.");
    }
    attacks.cleaved = true;
    lines.push(`Cleave · after hitting ${prior.cleave.first}`);
  } else {
    if (!weapon.light || !prior?.light?.length || prior.lightUsed) return refuse("Attack with a different Light weapon first. Only one Light extra attack per turn.");
    if (prior.light.every(id => id === weapon.id) && (!action.otherCopy || weapon.id.startsWith("item:") && weapon.copies < 2)) {
      return refuse("Use a different Light weapon for this extra attack.");
    }
    if (mode === "nick" && weapon.property !== "Nick") return refuse("The extra attack needs a weapon mastered for Nick.");
    timing = mode === "light" ? "bonus action" : "other";
    attacks.lightUsed = true;
    lines.push(mode === "nick" ? "Nick · Light attack included in this Attack action" : "Light attack · Bonus action");
  }
  if (weapon.loading && timing !== "bonus action") {
    if (attacks.loaded?.includes(weapon.id)) return refuse("Loading allows only one shot from this weapon in the same action.");
    attacks.loaded = [...attacks.loaded ?? [], weapon.id];
  }
  state.attacks = attacks;
  return timing;
}

const keepOther = (target: string, kind: PaladinMark["kind"]) =>
  (mark: PaladinMark) => mark.kind !== kind || !sameName(mark.target, target);

function applyMastery(state: PaladinState, action: PaladinAttack, weapon: AttackWeapon, dc: number, lines: string[]) {
  const { mastery, target, result } = action;
  const name = target.name;
  if (!mastery) return;
  if (action.object || weapon.property !== mastery.kind) return "Use a mastered weapon against a creature.";
  if ((mastery.kind === "Graze") !== (result === "miss")) return mastery.kind === "Graze" ? "Graze requires a miss." : "This mastery requires a hit.";
  switch (mastery.kind) {
    case "Cleave":
      if (!state.attacks || state.attacks.cleaved) return "Cleave can add only one attack per turn.";
      state.attacks.cleave = { weapon: weapon.id, first: name };
      lines.push("Cleave · a second creature within 5 ft. of the first and within your reach");
      break;
    case "Graze":
      lines.push(`Graze · ${Math.max(0, weapon.modifier)} ${weapon.type} damage`);
      break;
    case "Push":
      if (!mastery.largeOrSmaller || mastery.feet > 10) return "Push moves a Large or smaller target up to 10 ft.";
      lines.push(`Push · ${mastery.feet} ft. straight away from you`);
      break;
    case "Topple":
      lines.push(`Topple · Constitution DC ${dc} · ${mastery.saved ? "saved" : "Prone"}`);
      break;
    case "Sap": case "Slow": case "Vex": {
      const { kind } = mastery;
      if ("dealtDamage" in mastery && !mastery.dealtDamage) return `${kind} requires damage to the target.`;
      state.marks = [...(state.marks ?? []).filter(keepOther(name, kind)).slice(-99), { target: name, kind, rounds: kind === "Vex" ? 2 : 1 }];
      lines.push(markDetail(kind));
      break;
    }
  }
}

export function markDetail(kind: PaladinMark["kind"]) {
  switch (kind) {
    case "Sap": return "Sap · Disadvantage on its next attack before your next turn starts";
    case "Slow": return "Slow · −10 ft. Speed until your next turn starts, even after repeated hits";
    case "Vex": return "Vex · Advantage on your next attack against this creature before your next turn ends";
  }
}

function bonusDice(count: number, sides: number, value: number | undefined) {
  return value === undefined || count > 0 && value >= count && value <= sides * count;
}

export function weaponAttack(context: PaladinUse, action: PaladinAttack): PaladinPlan {
  const { state, sheet, paladin } = context;
  const { dice, target, grip, result, radiantRoll, favorRoll, mantleRoll } = action;
  if (action.revision !== sheet.inventory.revision) return refuse("Gear changed. Check your weapon and roll again.");
  if (incapacitated(paladinConditions(sheet))) return refuse("You cannot attack while Incapacitated.");
  if (state.offTurn) return refuse("Start your next turn before taking the Attack action.");
  const weapon = attackWeapons(sheet, paladin).find(row => row.id === action.weapon);
  if (!weapon || !weapon.grips.includes(grip)) return refuse("Choose a weapon and how you are using it.");
  if (grip === "one" && weapon.kind === "Lance" && !action.mounted) return refuse("A one-handed Lance requires a mount.");
  const stats = attackStats(context, weapon, action);
  if (target.feet > stats.reach) return refuse(`Choose a target within ${stats.reach} ft.`);
  if (action.radiant && (!stats.blessed || result === "miss")) return refuse("Choose radiant damage on a hit with your Sacred Weapon.");
  if (dice.length !== stats.count || dice.some(roll => roll < 1 || roll > stats.sides)) return refuse(`Enter the individual results for ${stats.count}d${stats.sides}.`);
  if (!bonusDice(stats.decay, 6, action.decayRoll) || !bonusDice(stats.runic, 8, action.runicRoll) || !bonusDice(stats.frost, 4, action.frostRoll)
    || !bonusDice(stats.radiant, 8, radiantRoll) || !bonusDice(stats.favor, 4, favorRoll)
    || !bonusDice(stats.mantle, 4, mantleRoll)) return refuse("Check the extra damage dice.");
  const lines: string[] = [];
  // Without a turn tracker, each regular attack can start a new sequence once the previous action is complete.
  if (!state.turn && action.mode === "normal" && (state.attacks?.count ?? 0) >= attackLimit(context, weapon)) delete state.attacks;
  const timing = payAttack(context, weapon, action, lines);
  if (typeof timing !== "string") return timing;
  if (state.marks) state.marks = state.marks.filter(keepOther(target.name, "Vex"));
  if (state.spells?.some(row => row.name === "Guided Prayer")) {
    state.spells = state.spells.filter(row => row.name !== "Guided Prayer");
    lines.push("Guided Prayer used on this attack");
  }
  if (paladin.traits.emissary && !action.object) {
    breakPeace(state, target.name);
    lines.push(`Emissary of Redemption suspended against ${target.name}`);
  }
  const error = applyMastery(state, action, weapon, stats.topple, lines);
  if (error) return refuse(error);
  delete state.hit;
  if (result === "miss") lines.unshift(`${target.name} · Miss`);
  else {
    const rolls = dice.map(die => stats.great ? Math.max(3, die) : die);
    const total = Math.max(0, rolls.reduce((sum, value) => sum + value, stats.damage));
    lines.unshift(`${target.name} · ${result === "critical" ? "Critical hit · " : ""}${total} ${action.radiant ? "radiant" : weapon.type} damage`);
    if (stats.great && rolls.some((roll, i) => roll !== dice[i])) lines.push(`Great Weapon Fighting · ${dice.join(", ")} → ${rolls.join(", ")}`);
    if (stats.decay && total > 0) lines.push(`Death and Decay · ${action.decayRoll ?? `${stats.decay}d6`} necrotic`);
    if (stats.runic) lines.push(`Runic Strikes · ${action.runicRoll ?? `${stats.runic}d8`} necrotic`);
    if (stats.frost) lines.push(`Frost · ${action.frostRoll ?? `${stats.frost}d4`} cold`);
    if (stats.unholy && state.attacks) {
      state.attacks.unholy = true;
      lines.push(`Unholy · ${stats.unholy} necrotic`);
    }
    if (stats.ignore) lines.push(`Ignore ${stats.ignore} resistance`);
    if (stats.radiant) lines.push(`Radiant Strikes · ${radiantRoll ?? `${stats.radiant}d8`} radiant`);
    if (stats.favor) lines.push(`Divine Favor · ${favorRoll ?? `${stats.favor}d4`} radiant`);
    if (stats.mantle) lines.push(`Crusader's Mantle · ${mantleRoll ?? `${stats.mantle}d4`} radiant`);
    state.hit = { hit: stats.hit, target: target.name, critical: result === "critical", foe: action.object ? "object" : "creature" };
  }
  return use(context, { rule: "mastery", title: `Attack · ${weapon.name}`, timing, lines });
}

export function attackTrigger(context: PaladinUse, action: Extract<PaladinAction, { kind: "grappleDamage" | "removeMark" }>): PaladinPlan {
  const { state } = context;
  if (action.kind === "removeMark") {
    const marks = state.marks?.filter(keepOther(action.target, action.property));
    if (!marks || marks.length === state.marks?.length) return refuse("This effect already ended.");
    state.marks = marks;
    return use(context, { rule: "mastery", title: action.property, lines: [`Ended on ${action.target}`] });
  }
  if (!action.start) return refuse("Choose one creature Grappled by you at turn start.");
  return use(context, { rule: "unarmed", oncePerTurn: true, lines: [`${action.target} · ${action.rolled} bludgeoning damage`] });
}
