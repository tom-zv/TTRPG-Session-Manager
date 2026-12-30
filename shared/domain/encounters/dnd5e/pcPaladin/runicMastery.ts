import type { MasteryAction, UndeadSpirit } from "shared/DTO/pcSheets/paladin.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { replaceableAttacks, takeAttack } from "./attack.js";
import { castPaladinSpell, paladinMagic, revisedSpell } from "./casting.js";
import { runicEffect, wieldedRune } from "./deathKnight.js";
import { incapacitated, paladinConditions, paladinPool } from "./state.js";
import { sustain } from "./strike.js";
import { deathKnight } from "./traits.js";
import { refuse, use, type PaladinPlan, type PaladinUse } from "./use.js";

export const masterySlots = (sheet: PcSheet) => sheet.calculated.pools.filter(pool =>
  (pool.kind === "slot" || pool.kind === "pact") && pool.slotLevel === 4 && !pool.slotFor && pool.current > 0);

function frost(context: PaladinUse, action: Extract<MasteryAction, { kind: "frostMastery" }>): PaladinPlan {
  const { sheet, state, paladin } = context;
  const { authority } = sheet.context;
  if (!runicEffect(state, "Frost") || !action.cone) return refuse("Use the Frost rune and confirm a 30 ft. cone.");
  if (state.offTurn || (authority.kind === "live" && authority.combat.ownTurn === false)
    || incapacitated(paladinConditions(sheet))) return refuse("You must be able to take the Attack action on your turn.");
  const { roll, targets } = action;
  if (roll < 8 || roll > 48 || targets.some(row => row.feet > 30)
    || new Set(targets.map(row => row.name.trim().toLowerCase())).size < targets.length) {
    return refuse("Roll 8d6 and enter each creature within the cone once.");
  }
  const dc = paladinMagic(sheet, paladin).dc;
  const lines = [`30 ft. cone · DEX DC ${dc} · ${roll} cold or ${Math.floor(roll / 2)} on success`];
  if (wieldedRune(state)?.rune === "Frost") lines.push("Ignore cold resistance");
  for (const row of targets) lines.push(`${row.name} · ${row.saved ? Math.floor(roll / 2) : roll} cold`);
  const limit = replaceableAttacks(context);
  const attacks = !state.turn && (state.attacks?.count ?? 0) >= limit ? { count: 0 } : { ...state.attacks ?? { count: 0 } };
  delete attacks.cleave;
  const timing = takeAttack(context, attacks, limit, lines);
  if (typeof timing !== "string") return timing;
  state.attacks = attacks;
  return use(context, { rule: "runicMastery", title: "Runic Mastery · Frost", timing, lines, cost: { pool: "runicMastery" } });
}

// PHB 2024 p. 328. The spell's own rank and attack bonus stay with the summon.
export function spiritStats(form: UndeadSpirit["form"], rank: number) {
  const skeletal = form === "Skeletal";
  const ghostly = form === "Ghostly";
  return {
    ac: 11 + rank, max: (skeletal ? 20 : 30) + (rank - 3) * 10, attacks: Math.floor(rank / 2),
    range: skeletal ? 150 : 5, sides: skeletal ? 4 : ghostly ? 8 : 6, count: skeletal ? 2 : 1, flat: 3 + rank,
    type: form === "Putrid" ? "slashing" : "necrotic", name: skeletal ? "Grave Bolt" : ghostly ? "Deathly Touch" : "Rotting Claw",
  };
}

function summon(context: PaladinUse, action: Extract<MasteryAction, { kind: "undeadSpirit" }>): PaladinPlan {
  const { sheet, state, paladin } = context;
  const { form, mastery } = action;
  if (!deathKnight(paladin.entry)) return refuse("Choose the Ebon Blade's Summon Undead.");
  if (mastery && (!paladin.traits.runicMastery || !runicEffect(state, "Unholy"))) return refuse("This casting requires Unholy Runic Mastery.");
  if (!action.skull || !action.visible || !action.unoccupied || action.feet > 90) {
    return refuse("Supply a gilded skull worth 300+ GP and choose a visible, empty space within 90 ft.");
  }
  const paid = castPaladinSpell(context, action.cast, spell => revisedSpell(spell, "Summon Undead", 3));
  if ("ok" in paid) return paid;
  const { cast, play } = paid;
  const rank = cast.castLevel;
  const { ac, max } = spiritStats(form, rank);
  const { cha, attack, dc } = paladinMagic(sheet, paladin);
  const spirit: UndeadSpirit = {
    rank, form, hp: max, tempHp: mastery ? Math.max(0, paladin.entry.level + cha) : 0,
    attack: cast.attack ?? attack, dc: cast.dc ?? dc, ...(mastery && { mastery: Math.ceil(paladin.entry.level / 2) }),
  };
  const title = mastery ? "Summon Undead · Unholy" : "Summon Undead";
  const detail = `${form} · AC ${ac} · Acts after you${mastery ? " · No concentration" : ""}`;
  sustain(state, title, { rounds: mastery ? 10 : 600, ...(!mastery && { focus: true }), spirit, detail });
  return use(context, { rule: mastery ? "runicMastery" : "casting", title, timing: "action", lines: [detail,
    `${max} HP${mastery ? ` · ${spirit.tempHp} temporary HP · 1 minute` : " · Concentration up to 1 hour"}`],
    play, cast, ...(mastery && { cost: { pool: "runicMastery" } }) });
}

export function runicMastery(context: PaladinUse, action: MasteryAction): PaladinPlan {
  const { state, sheet, paladin } = context;
  if (action.kind === "restoreMastery") {
    if (!state.effects?.horsemen || !paladin.traits.horsemen || !paladinPool(sheet, paladin, "runicMastery")?.spent
      || !masterySlots(sheet).some(pool => pool.id === action.slotId)) {
      return refuse("While Aspect of the Horsemen is active, choose an available level 4 slot to regain expended Runic Mastery.");
    }
    const paid = context.planPool(sheet, { kind: "spendPool", poolId: action.slotId, amount: 1, expected: sheet.revisions });
    if ("ok" in paid) return paid;
    return use(context, { rule: "runicMastery", title: "Restore Runic Mastery", cost: { pool: "runicMastery", restore: true },
      timing: "other", play: paid.change.play, lines: ["Regained 1 use · Spent a level 4 slot"] });
  }
  if (action.kind === "frostMastery") return frost(context, action);
  if (action.kind === "undeadSpirit") return summon(context, action);
  const spell = state.spells?.[action.index];
  if (!spell?.spirit || !state.spells || !deathKnight(paladin.entry)) return refuse("The Undead Spirit is no longer here.");
  const spirit = { ...spell.spirit };
  const stats = spiritStats(spirit.form, spirit.rank);
  const lines: string[] = [];
  const label = `${spirit.form} spirit`;
  if (action.kind === "spiritHp") {
    if (action.change === "heal") {
      if (spirit.hp >= stats.max) return refuse("The spirit is at full HP.");
      spirit.hp = Math.min(stats.max, spirit.hp + action.amount);
    } else {
      const spent = Math.min(spirit.tempHp, action.amount);
      spirit.tempHp -= spent;
      spirit.hp = Math.max(0, spirit.hp - (action.amount - spent));
    }
    lines.push(spirit.hp ? `${spirit.hp} / ${stats.max} HP · ${spirit.tempHp} temporary HP` : "At 0 HP the spirit disappears.");
  } else {
    if (state.turn && (spirit.attacks ?? 0) >= stats.attacks) return refuse("The spirit has finished its attacks this turn.");
    if (!state.turn && (spirit.attacks ?? 0) >= stats.attacks) {
      spirit.attacks = 0;
      spirit.hit = false;
    }
    if (action.kind === "spiritDodge") {
      if (spirit.attacks) return refuse("The spirit already attacked this turn.");
      spirit.attacks = stats.attacks;
      lines.push("Dodge · Avoid danger");
    } else {
      const { target, result, roll } = action;
      if (target.feet > stats.range || (action.poisoned && spirit.form !== "Putrid")) return refuse("Check the spirit's reach and form.");
      spirit.attacks = (spirit.attacks ?? 0) + 1;
      if (result === "miss") lines.push(`${target.name} · Miss`);
      else {
        const count = stats.count * (result === "critical" ? 2 : 1);
        if (!roll || roll < count || roll > count * stats.sides) return refuse(`Roll ${count}d${stats.sides} damage.`);
        lines.push(`${target.name} · ${roll + stats.flat} ${stats.type}`);
        if (!spirit.hit && spirit.mastery) lines.push(`Unholy · ${spirit.mastery} extra necrotic`);
        if (spirit.form === "Ghostly") lines.push("Frightened until the end of the target's next turn");
        if (action.poisoned) lines.push("Paralyzed until the end of the target's next turn");
        spirit.hit = true;
      }
    }
  }
  state.spells = state.spells.flatMap(row => row !== spell ? [row] : spirit.hp > 0 ? [{ ...row, spirit }] : []);
  return use(context, { rule: "casting", title: label, lines });
}
