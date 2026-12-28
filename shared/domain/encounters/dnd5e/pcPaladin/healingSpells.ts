import type { HealingCast, PaladinState, SpellRecipient } from "shared/DTO/pcSheets/paladin.js";
import type { PcSheet, PcSpellView } from "shared/DTO/pcSheets/types.js";
import { paladinSpells, revisedSpell } from "./casting.js";
import { healingOutcome, healingRecipient, type HealingContext } from "./healing.js";
import { advanceEffects, advanceGroups, advanceImmunity, incapacitated, paladinConditions, steedMaximum } from "./state.js";
import { sustain } from "./strike.js";
import type { Paladin } from "./traits.js";
import { refuse, use, type PaladinPlan, type PaladinUse } from "./use.js";
import { bloodReserve } from "./vampiric.js";

export const HEALING_SPELLS = {
  "Cure Wounds": { level: 1, die: 8, max: 1, range: 5, timing: "action" },
  "Healing Word": { level: 1, die: 4, max: 1, range: 60, timing: "bonus action" },
  "Mass Cure Wounds": { level: 5, die: 8, max: 6, range: 60, timing: "action" },
  "Mass Healing Word": { level: 3, die: 4, max: 6, range: 60, timing: "bonus action" },
  "Prayer of Healing": { level: 2, die: 8, max: 5, range: 30, timing: "action" },
  "Aura of Vitality": { level: 3, die: 6, max: 1, range: 30, timing: "action" },
} as const;
export type HealingSpell = keyof typeof HEALING_SPELLS;
const spells = Object.keys(HEALING_SPELLS) as HealingSpell[];
export const healingSpell = (spell: PcSpellView) => spells.find(name => revisedSpell(spell, name, HEALING_SPELLS[name].level));

export function healingSpells(sheet: PcSheet, paladin: Paladin) {
  // Life Bond, Lightbringer and Beacon apply even when casting on another class's list.
  const all = paladin.traits.lightbringer || sheet.play.paladin?.steed || sheet.play.paladin?.effects?.beacon;
  return (all ? sheet.calculated.spells : paladinSpells(sheet, paladin)).filter(healingSpell);
}

export function healingDice(name: HealingSpell, rank: number, modifier: number) {
  const count = name === "Cure Wounds" || name === "Healing Word" ? rank * 2
    : name === "Mass Healing Word" ? rank - 1 : name === "Aura of Vitality" ? 2 : rank;
  const bonus = name === "Prayer of Healing" || name === "Aura of Vitality" ? 0 : modifier;
  return { count, sides: HEALING_SPELLS[name].die, bonus };
}

export function healTargets(context: HealingContext, recipients: SpellRecipient[], dice: ReturnType<typeof healingDice>, range: number,
  near: boolean, center?: number, pulse = false) {
  const { state } = context;
  const names = new Set<string>();
  const lines: string[] = [];
  let currentHp: number | undefined;
  let own = false;
  let rider = 0;
  for (const { target: chosen, rolled, light } of recipients) {
    const target = healingRecipient(state, chosen);
    if (!target) return refuse("The summoned steed is no longer here.");
    const name = target.kind === "other" ? target.name.trim().toLowerCase() : "you";
    if (!name || names.has(name)) return refuse("Choose distinct recipients.");
    names.add(name);
    const feet = target.kind === "other" ? target.feet : 0;
    if (center !== undefined ? Math.abs(feet - center) > 30 : feet > range) {
      return refuse(center !== undefined ? "Choose creatures within 30 ft. of the center." : `Choose a creature within ${range} ft.`);
    }
    if (!Number.isInteger(rolled) || rolled < dice.count || rolled > dice.count * dice.sides) {
      return refuse(`Enter the total on ${dice.count}d${dice.sides}, before modifiers.`);
    }
    const hp = Math.max(0, rolled + dice.bonus);
    const result = healingOutcome(context, { target, hp, light }, pulse ? "pulse" : "spell");
    if ("ok" in result) return result;
    if (target.kind !== "other") {
      own = true;
      currentHp = result.currentHp;
      rider = result.restored;
    }
    if (chosen.kind === "steed" && state.steed) state.steed = { ...state.steed, hp: state.steed.hp + result.restored };
    lines.push(...result.lines);
  }
  const steed = state.steed;
  if (near && (!own || !steed)) return refuse("Life Bond requires healing yourself within 5 ft. of your steed.");
  if (rider && steed && (near || steed.riding)) {
    const hp = Math.min(steedMaximum(steed.rank), steed.hp + rider);
    state.steed = { ...steed, hp };
    lines.push(`Life Bond · ${steed.form} +${hp - steed.hp} HP`);
  }
  if (recipients.some(row => row.target.kind === "board")) lines.push("Apply your healing on the encounter board.");
  if (recipients.some(row => row.target.kind === "other")) lines.push("Apply other recipients’ healing at the table.");
  return { lines, currentHp, own };
}

/** The ten-minute cast ends Vampiric Blood before the healing and Short Rest benefits. */
export function prayerVitals(sheet: PcSheet) {
  if (sheet.context.authority.kind !== "persistent" || bloodReserve(sheet.play) === undefined) return sheet.vitals;
  const maxHp = sheet.entity.hp;
  return { ...sheet.vitals, maxHp, currentHp: Math.min(maxHp, sheet.vitals.currentHp) };
}

function prayerTime(state: PaladinState) {
  // The casting takes ten minutes even for someone who receives the benefits of a Short Rest.
  state.effects = advanceEffects(state, 100);
  state.groups = advanceGroups(state, 100);
  state.protectedFromBanishment = advanceImmunity(state, 100);
  delete state.spells;
  delete state.marks;
  delete state.attacks;
}

export function healBySpell(context: PaladinUse, action: HealingCast): PaladinPlan {
  const { sheet, state, paladin } = context;
  if (action.kind === "vitality") {
    const aura = state.spells?.find(spell => spell.name === "Aura of Vitality");
    if (!aura?.pulse || state.offTurn || incapacitated(paladinConditions(sheet))) return refuse("Heal at the start of your turn with Aura of Vitality active.");
    const result = healTargets(context, [action.recipient], healingDice("Aura of Vitality", 3, 0), 30, !!action.near, undefined, true);
    if ("ok" in result) return result;
    state.spells = state.spells!.map(spell => spell === aura ? { ...spell, pulse: false } : spell);
    return use(context, { rule: "casting", title: aura.name, lines: result.lines, currentHp: result.currentHp });
  }
  const spell = healingSpells(sheet, paladin).find(row => row.sourceId === action.cast.sourceId && row.id === action.cast.spellId);
  const name = spell && healingSpell(spell);
  if (!spell || !name || action.cast.payment.kind === "ritual") return refuse("Choose a prepared healing spell.");
  const rule = HEALING_SPELLS[name];
  const prayer = name === "Prayer of Healing";
  const vitality = name === "Aura of Vitality";
  if (action.swift && (!state.effects?.elder || !paladin.traits.elder || rule.timing !== "action" || prayer)) {
    return refuse("Swift Spells needs an active Elder Champion and a one-action spell.");
  }
  if (action.targets.length > rule.max || !action.targets.length && !vitality) return refuse(`Choose up to ${rule.max} recipients.`);
  if (name === "Mass Cure Wounds") {
    if (!action.confirmed || action.center === undefined || action.center > 60) return refuse("Choose a visible center within 60 ft. and creatures within 30 ft. of it.");
  } else if (action.center !== undefined) return refuse("Only Mass Cure Wounds has a separate center.");
  if (name.endsWith("Word") && !action.confirmed) return refuse("Choose creatures you can see.");
  if (prayer) {
    if (!action.confirmed) return refuse("Confirm ten minutes in range and eligibility since the last Long Rest.");
    prayerTime(state);
  }
  const paid = context.planSpell(sheet, { kind: "cast", ...action.cast, expected: sheet.revisions });
  if ("ok" in paid) return paid;
  if (!paid.cast) return refuse("This spell cannot be cast.");
  const dice = healingDice(name, paid.cast.castLevel, sheet.calculated.abilities[spell.ability ?? "cha"].modifier);
  const vitals = prayer ? prayerVitals(sheet) : sheet.vitals;
  const recipients = vitals === sheet.vitals ? context : { ...context, sheet: { ...sheet, vitals } };
  const result = healTargets(recipients, action.targets, dice, rule.range, !!action.near, action.center);
  if ("ok" in result) return result;
  const { lines, own } = result;
  const play = paid.change.play ?? sheet.play;
  if (vitality) {
    sustain(state, name, { rounds: 10, focus: true, pulse: false, detail: "30 ft. · Heal one creature at the start of each turn" });
    lines.push("Concentration · 1 minute · Use Next turn for the next 2d6.");
  }
  if (action.prayer && !(prayer && own)) return refuse("Only a recipient of Prayer of Healing gains Short Rest benefits.");
  const cast = use(context, { rule: "casting", title: name, timing: action.swift ? "bonus action" : rule.timing,
    cast: paid.cast, play, lines, currentHp: result.currentHp });
  if ("ok" in cast || !prayer) return cast;
  lines.push("Each recipient gains Short Rest benefits, once per Long Rest.");
  if (!own) return cast;
  if (state.prayerUsed) return refuse("You have already benefited from Prayer of Healing since your last Long Rest.");
  if (sheet.context.authority.kind !== "persistent" || !sheet.context.capabilities.commands.includes("rest")) {
    return refuse("Your own Short Rest benefits require a sheet outside live combat.", "liveAuthority");
  }
  const currentHp = result.currentHp ?? vitals.currentHp;
  const rested = context.planPrayerRest({ ...sheet, play: cast.change.play!, vitals: { ...vitals, currentHp } },
    action.prayer ?? { kind: "short", completed: true });
  if ("ok" in rested) return rested;
  if (!rested.change.play) return refuse("Short Rest benefits are unavailable.");
  if (rested.rest?.healed) lines.push(`Hit Dice · +${rested.rest.healed} HP`);
  const paladinState = { ...cast.change.play!.paladin!, prayerUsed: true };
  return { ...cast, change: { ...cast.change, ...rested.change, play: { ...rested.change.play, paladin: paladinState } } };
}
