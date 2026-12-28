import type { EbonCasting } from "shared/DTO/pcSheets/paladin.js";
import type { PcSpellView } from "shared/DTO/pcSheets/types.js";
import { castPaladinSpell, paladinMagic, printedSpell } from "./casting.js";
import { wieldedRune } from "./deathKnight.js";
import { sustain } from "./strike.js";
import { deathKnight } from "./traits.js";
import { refuse, use, type PaladinPlan, type PaladinUse } from "./use.js";
import { BLOOD_BONUS, bloodBase, boardBloodHp } from "./vampiric.js";

export const EBON_SPELLS = {
  "Chains of Ice": { level: 1, range: 30, save: "DEX", type: "cold", sides: 10 },
  "Death Grip": { level: 1, range: 30, save: "STR", type: "", sides: 0 },
  "Vampiric Blood": { level: 1, range: 0, save: "", type: "", sides: 0 },
  "Death and Decay": { level: 2, range: 20, save: "WIS", type: "necrotic", sides: 6 },
  Frostscythe: { level: 2, range: 20, save: "CON", type: "cold", sides: 8 },
  "Remorseless Winter": { level: 3, range: 30, save: "CON", type: "cold", sides: 6 },
  Bonestorm: { level: 5, range: 10, save: "CON", type: "necrotic", sides: 8 },
} as const;
export type EbonSpell = keyof typeof EBON_SPELLS;
const names = Object.keys(EBON_SPELLS) as EbonSpell[];
export const ebonSpell = (spell: PcSpellView) => names.find(name => printedSpell(spell, name, EBON_SPELLS[name].level, "wow"));

export function ebonDice(name: EbonSpell, rank: number) {
  switch (name) {
    case "Chains of Ice": return rank;
    case "Death and Decay": return 2;
    case "Frostscythe": return rank + 1;
    case "Remorseless Winter": return rank + 3;
    case "Bonestorm": return 4;
    default: return 0;
  }
}

function heal(context: PaladinUse, amount: number, lines: string[]) {
  const { sheet } = context;
  const { currentHp, maxHp } = boardBloodHp(sheet, context.state) ?? sheet.vitals;
  const restored = Math.min(maxHp - currentHp, amount);
  const personal = sheet.context.authority.kind === "persistent";
  lines.push(`You · +${restored} HP${personal ? "" : ` · apply on the board for ${currentHp + restored}/${maxHp} HP`}`);
  return personal ? currentHp + restored : undefined;
}

export function ebonCasting(context: PaladinUse, action: EbonCasting): PaladinPlan {
  const { paladin, state, sheet } = context;
  if (!deathKnight(paladin.entry)) return refuse("Choose the Death Knight printing for these spells.");
  const rule = "casting";
  if (action.kind === "curseSave") {
    const curse = state.spells?.[action.index];
    if (!state.spells || !curse?.name.startsWith("Unholy · ")) return refuse("The curse has ended.");
    state.spells = state.spells.filter(row => row !== curse);
    return use(context, { rule: "runicPower", title: curse.name,
      lines: [`Save ${action.total} − ${action.roll} = ${action.total - action.roll} · Curse ended`] });
  }
  if (action.kind === "vampiricHeal") {
    const effect = state.spells?.find(row => row.focus && row.blood)?.blood;
    if (!effect || action.extra < effect.rank || action.extra > effect.rank * 6) return refuse("Use the current Vampiric Blood dice.");
    const hp = boardBloodHp(sheet, state) ?? sheet.vitals;
    if (hp.currentHp >= hp.maxHp) return refuse("You are at full HP.");
    const lines = [`${action.healing} healing + ${action.extra} Vampiric Blood`];
    return use(context, { rule, title: "Vampiric Blood", currentHp: heal(context, action.healing + action.extra, lines), lines });
  }

  const paid = castPaladinSpell(context, action.cast, row => !!ebonSpell(row));
  if ("ok" in paid) return paid;
  const { spell, cast, play } = paid;
  const name = ebonSpell(spell)!;
  const rank = cast.castLevel;
  const { type, range, save, sides } = EBON_SPELLS[name];
  const { targets, roll, healing } = action;
  const single = name === "Chains of Ice" || name === "Death Grip";
  if ((single && (targets.length !== 1 || !action.visible)) || targets.some(target => target.feet > range)
    || new Set(targets.map(row => row.name.trim().toLowerCase())).size !== targets.length) {
    return refuse(single ? "Choose a visible creature within 30 ft." : "List each target once and check the distances.");
  }
  if (!single && name !== "Vampiric Blood" && !action.placed) return refuse("Confirm the affected area and creatures.");
  if (name === "Death and Decay" && (!action.visible || action.center === undefined || action.center > 60)) {
    return refuse("Choose a visible point on the ground within 60 ft.");
  }
  const count = ebonDice(name, rank);
  if (count ? !roll || roll < count || roll > count * sides : roll !== undefined) return refuse("Check the spell's damage dice.");
  if (name === "Bonestorm" ? !healing || healing < 4 || healing > 24 : healing !== undefined) return refuse("Roll 4d6 healing for Bonestorm only.");

  const lines: string[] = [];
  if (name === "Vampiric Blood") {
    if (targets.length) return refuse("Vampiric Blood affects only you.");
    const detail = `Maximum HP +10 · Regain ${rank}d6 extra whenever healed`;
    const above = state.spells?.find(row => row.focus)?.blood?.above ?? 0;
    const base = bloodBase(state, sheet.vitals.maxHp) ?? sheet.vitals.maxHp;
    sustain(state, name, { rounds: 10, focus: true, blood: { rank, above }, detail });
    lines.push(detail, "Concentration · 1 minute");
    if (sheet.context.authority.kind === "live") {
      state.bloodMaximum = base + BLOOD_BONUS;
      delete state.bloodReleasedAt;
      lines.push(`Board · ${sheet.vitals.currentHp}/${state.bloodMaximum} HP until concentration ends. Current HP stays the same.`);
    }
  } else {
    lines.push(`${save} DC ${cast.dc ?? paladinMagic(sheet, paladin).dc}${roll ? ` · ${roll} ${type} or ${Math.floor(roll / 2)} on success` : ""}`);
    const rune = wieldedRune(state)?.rune;
    if ((rune === "Frost" && type === "cold") || (rune === "Unholy" && type === "necrotic")) lines.push(`Ignore ${type} resistance`);
    const failed: string[] = [];
    for (const target of targets) {
      const damage = roll && (target.saved ? Math.floor(roll / 2) : roll);
      if (!target.saved) failed.push(target.name);
      const result = damage !== undefined ? `${damage} ${type}` : target.saved ? "Saved" : "Pulled to the nearest free space within 5 ft. of you";
      const slow = name === "Remorseless Winter" ? " · Speed 10 ft. through its next turn"
        : name === "Chains of Ice" && !target.saved ? " · Half Speed through its next turn"
        : name === "Frostscythe" && !target.saved ? " · −10 ft. Speed for 1 minute" : "";
      lines.push(`${target.name} · ${result}${slow}`);
    }
    if (name === "Remorseless Winter" && !targets.length) lines.push("Speed becomes 10 ft. through each target’s next turn, even on a save.");
    if (name === "Death and Decay") {
      lines.push("Failed saves · +1d6 necrotic when you damage that creature with an attack roll through your next turn.");
      if (failed.length) sustain(state, name, { rounds: 2, detail: `Cursed · ${failed.join(", ")}`, cursed: failed });
    }
    if (name === "Frostscythe" && failed.length) sustain(state, name, { rounds: 10, detail: `−10 ft. Speed · ${failed.join(", ")}` });
  }
  const currentHp = healing ? heal(context, healing, lines) : undefined;
  return use(context, { rule, title: name, timing: name === "Death Grip" ? "bonus action" : "action", lines, play, cast, currentHp });
}
