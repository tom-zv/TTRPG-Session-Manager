import type {
  PcAbility, PcBuild, PcCalculatedAttack, PcCalculatedSheet, PcInventoryRow, PcPlayState, PcSheetAuthority, PcVitals,
} from "shared/DTO/pcSheets/types.js";
import { druidConcentration } from "../pcDruid/concentration.js";
import { monkConcentration } from "../pcMonk/state.js";
import { pcWornArmor } from "../pcItemEffects.js";
import { pcWornRows } from "../pcTypedArmor.js";
import { pcMarkedWeaponAttack } from "../pcWeaponRules.js";
import { isWizard, wizardFeature } from "./features.js";
import { wizardState, withWizard } from "./state.js";

const incapacitated = (name: string) => /^(incapacitated|paralyzed|petrified|stunned|unconscious)$/i.test(name.trim());

export function canSing(build: PcBuild, items: readonly PcInventoryRow[], vitals: PcVitals) {
  const { armor, shield } = pcWornArmor(pcWornRows(build, items));
  const selected = build.armor.options.find(option => option.id === build.armor.selectedId);
  return !armor.size && !shield && !selected?.shieldBonus && vitals.currentHp > 0
    && !vitals.conditions.some(row => incapacitated(row.name));
}

/** Harvest Undead responds to becoming Bloodied from damage, only once for that crossing. */
export function wizardBloodied(sheet: { build: PcBuild; vitals: Pick<PcVitals, "currentHp" | "maxHp"> }, play: PcPlayState, hp: number, damage: boolean) {
  const { currentHp, maxHp } = sheet.vitals;
  const bloodied = damage && hp > 0 && hp * 2 <= maxHp && currentHp * 2 > maxHp;
  let next = play;
  for (const entry of sheet.build.classes.filter(isWizard)) {
    if (wizardFeature(sheet.build, entry, "harvest")) {
      next = withWizard(next, { ...wizardState(next, entry), bloodied: bloodied || undefined });
    }
  }
  return next;
}

/** Incapacitation ends a song even if a later command clears the condition before the next attack. */
export function interruptWizardEffects(play: PcPlayState, vitals: { currentHp: number; conditions: readonly { name: string }[] }) {
  if (!play.wizards?.length || (vitals.currentHp > 0 && !vitals.conditions.some(row => incapacitated(row.name)))) return play;
  let next = play;
  for (const row of play.wizards) {
    if (row.singing || row.concentrating || row.horizon || row.density || row.alteration) {
      next = withWizard(next, { ...row, singing: undefined, concentrating: undefined, horizon: undefined, density: undefined, alteration: undefined });
    }
  }
  return next;
}

function bladework<T extends PcCalculatedAttack>(attack: T, modifiers: Record<PcAbility, number>): T {
  const { roll } = attack;
  if (roll.kind !== "attack" || !roll.proficient || roll.override !== undefined || !["str", "dex"].includes(roll.ability)
    || attack.featureId || attack.id.startsWith("unarmed:") || attack.properties?.some(name => /^two[- ]handed$/i.test(name))
    || typeof attack.rollValue !== "number" || modifiers.int <= modifiers[roll.ability]) return attack;
  const marked = pcMarkedWeaponAttack(attack, { magicIntelligence: true }, [], modifiers);
  const damageValues = attack.damageValues.map((value, i) => {
    const part = marked.damage[i];
    if (part.ability !== "int" || part.expression || attack.damage[i].ability !== roll.ability) return value;
    const bonus = modifiers.int + (part.flat ?? 0);
    const expression = part.dice ? `${part.dice.count}d${part.dice.sides}${bonus > 0 ? "+" : ""}${bonus || ""}` : String(Math.max(0, bonus));
    return { ...value, expression };
  });
  return { ...attack, ...marked, damageValues, rollValue: attack.rollValue + modifiers.int - modifiers[roll.ability] };
}

/** Use the casting that owns the saves, including before a public link is added. */
export function trackedSpell(play: PcPlayState) {
  if (play.paladin?.spells?.some(row => row.focus)) return "Paladin";
  if (play.monk?.effects.some(monkConcentration)) return "Monk";
  if (play.druid && druidConcentration(play.druid)) return "Druid";
}

/** Apply temporary rules to the Play projection, never the permanent stat block used by Build. */
export function wizardBonuses(
  calculated: PcCalculatedSheet, build: PcBuild, play: PcPlayState, items: readonly PcInventoryRow[], vitals: PcVitals, authority: PcSheetAuthority,
): PcCalculatedSheet {
  if (!play.wizards?.length && authority.kind !== "live" && !trackedSpell(play)) return calculated;
  for (const entry of build.classes.filter(isWizard)) {
    const state = wizardState(play, entry);
    const singing = !!state.singing && wizardFeature(build, entry, "bladesong") && canSing(build, items, vitals)
      && !(authority.kind === "live" && authority.combat.conditions?.some(row => incapacitated(row.name)));
    const concentration = trackedSpell(play) || (authority.kind === "live" ? authority.combat.isConcentrating
      : authority.kind === "persistent" && state.concentrating);
    const durable = !!concentration && wizardFeature(build, entry, "durableMagic");
    const density = state.density && wizardFeature(build, entry, "density") ? state.density : undefined;
    if (singing) {
      const modifiers = Object.fromEntries(Object.entries(calculated.abilities).map(([key, value]) => [key, value.modifier])) as Record<PcAbility, number>;
      calculated.ac.total += Math.max(1, modifiers.int);
      calculated.attacks = calculated.attacks.map(attack => bladework(attack, modifiers));
      calculated.suggestedAttacks = calculated.suggestedAttacks.map(attack => {
        const improved = bladework(attack, modifiers);
        return improved === attack ? attack : { ...improved, stored: attack.stored ?? attack };
      });
    }
    const distance = (singing ? 10 : 0) + (density === "light" ? 10 : density === "heavy" ? -10 : 0);
    if (distance && calculated.speeds.walk) calculated.speeds.walk = Math.max(0, calculated.speeds.walk + distance);
    if (durable) {
      calculated.ac.total += 2;
      for (const save of Object.values(calculated.saves)) {
        save.derived += 2;
        if (typeof save.total === "number") save.total += 2;
        save.granted = (save.granted ?? 0) + 2;
        save.grantedBy = [...save.grantedBy ?? [], { source: durable.name, amount: 2 }];
      }
    }
  }
  return calculated;
}
