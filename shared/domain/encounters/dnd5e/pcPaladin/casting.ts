import type { PaladinCast } from "shared/DTO/pcSheets/paladin.js";
import type { PcSheet, PcSpellView } from "shared/DTO/pcSheets/types.js";
import type { Paladin } from "./traits.js";
import { refuse, type PaladinUse } from "./use.js";

export function paladinSpells(sheet: PcSheet, paladin: Paladin) {
  const ids = new Set(sheet.build.spellSources.filter(source => source.classId === paladin.entry.id).map(source => source.id));
  return sheet.calculated.spells.filter(spell => ids.has(spell.sourceId));
}

/** Respect overrides on the class's spell source and any current item bonuses. */
export function paladinMagic(sheet: PcSheet, paladin: Paladin) {
  const source = sheet.build.spellSources.find(row => row.classId === paladin.entry.id);
  const example = paladinSpells(sheet, paladin).find(spell => spell.ability === "cha" && spell.attackOverride === undefined && spell.dcOverride === undefined);
  const cha = sheet.calculated.abilities.cha.modifier;
  const base = sheet.calculated.proficiency + cha;
  return { cha, bonus: Math.max(1, cha), attack: example?.attack ?? source?.attackOverride ?? base, dc: example?.dc ?? source?.dcOverride ?? 8 + base };
}

export function printedSpell(spell: PcSpellView, name: string, level: number, book: "xphb" | "wow"): boolean {
  if (spell.paladinCastOnly || !spell.prepared || !spell.eligible || spell.level !== level || spell.name.trim().toLowerCase() !== name.toLowerCase()) return false;
  // A hidden catalog grant loses its link but keeps the authorized casting terms on the projection.
  return (spell.spellId !== undefined || !!spell.binding && !!spell.rights) && spell.source?.toLowerCase() === book;
}

export const revisedSpell = (spell: PcSpellView, name: string, level: number) => printedSpell(spell, name, level, "xphb");

export function castPaladinSpell(context: PaladinUse, cast: PaladinCast, accepts: (spell: PcSpellView) => boolean) {
  const { sheet, paladin } = context;
  const spell = paladinSpells(sheet, paladin).find(row => row.id === cast.spellId && row.sourceId === cast.sourceId);
  if (!paladin.traits.casting || !spell || !accepts(spell)) return refuse("Choose a prepared Paladin spell for this action.");
  if (cast.payment.kind !== "slot" && cast.payment.kind !== "freeUse") return refuse("Choose a spell slot or the feature's own free use.");
  const result = context.planSpell(sheet, { kind: "cast", ...cast, expected: sheet.revisions });
  if ("ok" in result) return result;
  if (!result.cast) return refuse("This spell cannot be cast.");
  return { spell, cast: result.cast, play: result.change.play ?? sheet.play };
}
