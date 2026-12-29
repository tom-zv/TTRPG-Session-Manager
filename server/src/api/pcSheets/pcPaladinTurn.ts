import type { PoolConnection } from "mysql2/promise";
import type { PcSheet, PcSheetCommand, PcSpellView } from "shared/DTO/pcSheets/types.js";
import { revisedSpell } from "shared/domain/encounters/dnd5e/pcPaladin/casting.js";
import { pcPlantGrowth, pcPlantGrowthTime } from "shared/domain/encounters/dnd5e/pcPlantGrowth.js";
import { healingSpell } from "shared/domain/encounters/dnd5e/pcPaladin/healingSpells.js";
import { restorationSpell } from "shared/domain/encounters/dnd5e/pcPaladin/restoration.js";
import { smiteOf } from "shared/domain/encounters/dnd5e/pcPaladin/strike.js";
import { spellAura } from "shared/domain/encounters/dnd5e/pcPaladin/spellAuras.js";
import { ebonSpell } from "shared/domain/encounters/dnd5e/pcPaladin/ebonCasting.js";
import { warcraftSpell } from "shared/domain/encounters/dnd5e/pcPaladin/warcraft.js";
import { paladinOf } from "shared/domain/encounters/dnd5e/pcPaladin/traits.js";
import { fetchSpellById, readPaladinSpellPrintings } from "src/api/compendium/spells/spellModel.js";

function samePrinting(spell: PcSpellView, row?: { name: string; source: string; level: number }) {
  return !!row && spell.level === row.level && spell.source?.toLowerCase() === row.source.toLowerCase()
    && spell.name.trim().toLowerCase() === row.name.toLowerCase();
}

/** Price a custom spell normally even if someone gave it a published name. An acquired fixed grant has
 * its own saved, server-owned terms and still works if its catalog entry later becomes private. */
export async function paladinSpellViews(connection: PoolConnection, campaignId: number, sheet: PcSheet) {
  const paladin = paladinOf(sheet.build)?.traits.casting;
  const candidates = sheet.calculated.spells.filter(row => !row.binding && row.spellId !== undefined
    && (pcPlantGrowth(row) || paladin && (ebonSpell(row) || warcraftSpell(row) || healingSpell(row) || restorationSpell(row) || smiteOf(row) || spellAura(row)
      || revisedSpell(row, "Summon Undead", 3) || revisedSpell(row, "Divine Favor", 1) || revisedSpell(row, "Find Steed", 2))));
  if (!candidates.length) return;
  const printed = await readPaladinSpellPrintings(connection, [...new Set(candidates.map(row => row.spellId!))], campaignId);
  for (const row of candidates) {
    if (!samePrinting(row, printed.get(row.spellId!))) row.paladinCastOnly = true;
  }
}

/** A catalog spell has one visible printing. A supplied description cannot change its cost, nor can a
 * like-named spell in a different book make a hidden time available. A held grant keeps its saved terms. */
export async function paladinCastFacts(connection: PoolConnection, campaignId: number, sheet: PcSheet, command: PcSheetCommand) {
  const state = sheet.play.paladin;
  const cast = command.kind === "paladin" && "cast" in command.action ? command.action.cast
    : command.kind === "cast" ? command : undefined;
  if (!cast) return;
  const spell = sheet.calculated.spells.find(row => row.id === cast.spellId && row.sourceId === cast.sourceId);
  if (!spell) return;
  const growth = command.kind === "cast" ? command.plantGrowth
    : command.kind === "paladin" && command.action.kind === "swift" ? command.action.cast.plantGrowth : undefined;
  const paladin = (ebonSpell(spell) || warcraftSpell(spell) || spellAura(spell)) && paladinOf(sheet.build);
  const checkBook = !spell.binding && (growth !== undefined || command.kind === "paladin" && command.action.kind !== "swift"
    || !!paladin?.traits.casting && sheet.build.spellSources
      .some(source => source.id === spell.sourceId && source.classId === paladin.entry.id));
  if (!checkBook && !(command.kind === "paladin" && command.action.kind === "swift")
    && !(command.kind === "cast" && (state?.turn || state?.spells?.some(row => row.focus)))) return;
  if (spell.spellId === undefined) return { paladinCastingTime: () => pcPlantGrowth(spell) ? pcPlantGrowthTime(growth) : spell.details?.castingTime };
  const row = await fetchSpellById(connection, spell.spellId, { isGm: false, campaignId });
  const printed = !!row?.spell.import_key && !row.spell.locally_edited && samePrinting(spell, row.spell);
  // Fey Reinforcements covers the slot copy too, which has no payment binding of its own.
  const held = !!spell.binding || spell.rangerGrant === "reinforcements";
  const useGrowth = (printed || !!spell.binding) && pcPlantGrowth(spell);
  return {
    paladinCastingTime: () => useGrowth ? pcPlantGrowthTime(growth) : row?.spell.casting_time || (held ? spell.details?.castingTime : undefined),
    paladinConcentration: row ? !!row.spell.concentration : held && !!spell.details?.concentration,
    ...(checkBook && { paladinPrintingAvailable: printed }),
  };
}
