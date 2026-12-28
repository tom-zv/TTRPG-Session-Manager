import type { EbonRune } from "shared/DTO/pcSheets/paladin.js";
import type { PcBuild, PcPlayState, PcSpell, PcSpellId } from "shared/DTO/pcSheets/types.js";
import { pcSpellMarks } from "../pcSpellGrants.js";
import { paladinOf } from "./traits.js";

// Warcraft, p. 13. The All column does not depend on holding a weapon or even having inscribed one.
const columns: Record<EbonRune, string[]> = {
  Blood: ["Vampiric Blood", "Spiritual Weapon", "Leeching Strike", "Evard's Black Tentacles", "Bonestorm"],
  Frost: ["Chains of Ice", "Frostscythe", "Remorseless Winter", "Ice Storm", "Cone of Cold"],
  Unholy: ["Scourge Strike", "Ray of Enfeeblement", "Bestow Curse", "Blight", "Contagion"],
};
const keyed = (name: string) => name.toLowerCase().replaceAll("’", "'");
const spells = new Map<string, EbonRune>((Object.keys(columns) as EbonRune[]).flatMap(rune =>
  columns[rune].map(name => [keyed(name), rune] as const)));
export const runeOf = (name: string) => spells.get(keyed(name));

/** The stable build ids survive between rests. Only suppress the oath's grant, never an independent preparation. */
export function ebonSpellFilter(build: PcBuild, play: PcPlayState) {
  const paladin = paladinOf(build);
  if (paladin?.oath !== "ebon") return;
  const marks = new Set<PcSpellId>(pcSpellMarks(paladin.entry.subclass).map(row => row.id));
  const current = paladin.traits.runeforging && play.paladin?.owner === paladin.entry.id
    ? play.paladin.forging?.inscribed?.rune : undefined;
  return (spell: PcSpell) => {
    if (!marks.has(spell.id)) return true;
    const rune = runeOf(spell.name);
    return !rune || rune === current;
  };
}
