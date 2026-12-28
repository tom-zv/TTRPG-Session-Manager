import type { PcClass, PcSpellView } from "shared/DTO/pcSheets/types.js";
import { pcSpellKey, pcSpellMarks } from "../pcSpellGrants.js";
import type { MonkCastRules } from "./concentration.js";
import { option, signed, type MonkKit, type MonkOption } from "./kit.js";

export interface MonkCasting extends MonkCastRules {
  /** The server checks multiclass sources by visible import key, including after a local class rename. */
  sorcerers?: ReadonlySet<number>;
  sorcererSubclasses?: ReadonlySet<number>;
}

function sorcerer(entry: PcClass, rules: MonkCasting) {
  if (!entry.origin.catalogId) return false;
  return rules.sorcerers?.has(entry.origin.catalogId) ?? (entry.origin.name === "Sorcerer" && !!entry.rules?.spellcasting);
}

function actionSpells(kit: MonkKit, rules: MonkCasting) {
  const { build, calculated } = kit.sheet;
  return build.classes.flatMap(entry => {
    if (entry.id !== kit.entry.id && !sorcerer(entry, rules)) return [];
    const awards = new Set(pcSpellMarks(entry.origin).filter(mark => mark.line === "level" && mark.level <= entry.level).map(mark => mark.id));
    // XPHB p140. A spell always prepared by a Sorcerer subclass is a Sorcerer spell
    // even when it isn't on the ordinary class list. Sharing the source alone is insufficient.
    const subclass = entry.subclass;
    if (entry.id !== kit.entry.id && subclass?.catalogId && (rules.sorcererSubclasses?.has(subclass.catalogId) ?? true)) {
      for (const mark of pcSpellMarks(subclass)) {
        if (!mark.classLevel || mark.level > entry.level || mark.line === "book") continue;
        if (mark.branch && !subclass.choices?.some(row => pcSpellKey(row.key, row.selections[0]?.key) === mark.branch)) continue;
        const spell = calculated.spells.find(row => row.id === mark.id);
        if (!spell || (spell.level && spell.availability !== "alwaysPrepared")) continue;
        if (mark.choice && !subclass.choices?.some(row => pcSpellKey(row.key) === mark.choice
          && row.selections.some(selection => selection.spellId !== undefined && selection.spellId === spell.spellId))) continue;
        awards.add(mark.id);
      }
    }
    const sources = new Set(build.spellSources.filter(source => source.classId === entry.id && !source.featureId
      && (source.origin.catalogId === entry.origin.catalogId || source.origin.catalogId === entry.subclass?.catalogId)).map(source => source.id));
    return calculated.spells.filter(spell => {
      if (!sources.has(spell.sourceId) || !awards.has(spell.id) || !spell.eligible || !spell.prepared || spell.binding || spell.withSlot === false) return false;
      const casting = rules.catalog ? rules.catalog(spell)?.castingTime : spell.details?.castingTime;
      return /^\s*(?:1\s+)?action\b/i.test(casting ?? "");
    }).map(spell => ({ name: spell.name + " · " + entry.origin.name, spell }));
  });
}

const stats = (spell: PcSpellView) => [
  spell.attack !== undefined ? "Spell attack " + signed(spell.attack) : undefined,
  spell.dc !== undefined ? "Save DC " + spell.dc : undefined,
].filter(Boolean).join(" · ");

const none = (what: string) => [option("none", "No eligible spell", what, {
  blocked: "Choose a Sorcerer spell with a casting time of one action on this class’s spell list.",
})];

/** AU pp12–13. The cantrip is part of Attack. The leveled spell is part of the paid Flurry. */
export function addMysticStyle(kit: MonkKit, rules: MonkCasting) {
  const { add, sheet, has, effect } = kit;
  if (!has("casting") || !has("style")) return;
  const spells = actionSpells(kit, rules);
  const cantrips: MonkOption[] = [];
  const leveled: MonkOption[] = [];
  const flurry = effect("flurry");
  const strikes = flurry?.amount ?? (has("heightened") ? 3 : 2);
  for (const { spell, name } of spells) {
    const { sourceId, id: spellId, attack, dc } = spell;
    if (spell.level === 0) {
      cantrips.push(option(spell.id, name, "Replace one Unarmed Strike with this cantrip. " + stats(spell), {
        target: "optional", cast: { sourceId, spellId, attack, dc, castLevel: 0, payment: { kind: "atWill" } },
      }));
    } else if (has("improvedStyle") && spell.level <= 2) {
      for (const pool of sheet.calculated.pools) {
        // XPHB p236. The slot sets the level of this casting, including a Pact Magic slot.
        if ((pool.kind !== "slot" && pool.kind !== "pact") || !pool.slotLevel || pool.slotLevel < spell.level || pool.slotLevel > 2
          || (pool.slotFor && !pool.slotFor.includes(spell.id))) continue;
        leveled.push(option(spell.id + "/" + pool.id, name + " · " + pool.label,
          (flurry ? "Use this Flurry" : "Start Flurry") + " and replace two Unarmed Strikes. " + stats(spell), {
            focus: flurry ? 0 : 1, slot: pool.id, target: "optional",
            blocked: strikes < 2 ? "This Flurry no longer has two strikes to replace." : undefined,
            cast: { sourceId, spellId, attack, dc, castLevel: pool.slotLevel, payment: { kind: "slot", poolId: pool.id } },
            use: use => {
              use.end("flurry");
              if (strikes > 2) use.effect("flurry", "Flurry · 1 strike remaining", "turn", { amount: strikes - 2 }, "flurry");
              use.say(`Cast at level ${pool.slotLevel}.`);
            },
          }));
      }
    }
  }
  add("style", "Turn", "Mystic Fighting Style", "Attack action on your turn",
    cantrips.length ? cantrips : none("Replace one Unarmed Strike with an action cantrip."));
  if (has("flurry")) add("improvedStyle", "Turn", "Improved Mystic Fighting Style", "Bonus action · Flurry of Blows",
    leveled.length ? leveled : none("Use a prepared level 1–2 action spell and a level 1–2 slot."));
}
