import type { PcDruidCalled, PcDruidCalledKind } from "shared/DTO/pcSheets/druid.js";
import type { PcPlayState, PcSheet, PcSpell } from "shared/DTO/pcSheets/types.js";
import type { PcCastOutcome } from "../pcResources.js";
import { druidState, druidUnableToAct, pcDruid } from "./rules.js";
import { druidSpellSource } from "./spells.js";

/** The summoning spells whose creature has a body with HP. */
type Profile = { name: string; source: string; level: number; choices: readonly string[] };
export const druidCalls: Record<PcDruidCalledKind, Profile> = {
  beast: { name: "Summon Beast", source: "XPHB", level: 2, choices: ["Air", "Land", "Water"] },
  fey: { name: "Summon Fey", source: "XPHB", level: 3, choices: ["Fuming", "Mirthful", "Tricksy"] },
  insect: { name: "Giant Insect", source: "XPHB", level: 4, choices: ["Centipede", "Spider", "Wasp"] },
  elemental: { name: "Summon Elemental", source: "XPHB", level: 4, choices: ["Air", "Earth", "Fire", "Water"] },
  plant: { name: "Summon Plant", source: "AU", level: 5, choices: ["Fungus", "Tree", "Vine"] },
  dinosaur: { name: "Summon Dinosaur", source: "AU", level: 6, choices: ["Ankylosaur", "Triceratops", "Tyrannosaur"] },
};

const keys = Object.keys(druidCalls) as PcDruidCalledKind[];
export function druidCallKind(spell: PcSpell) {
  if (!spell.spellId) return;
  return keys.find(key => {
    const row = druidCalls[key];
    return row.source === spell.source && row.name === spell.name && row.level === spell.level;
  });
}

/** These profiles have no printed Hit Dice for Mighty Summoner. Giant Insect uses the corrected p. 279 base. */
export function calledHp({ kind, choice, rank }: Pick<PcDruidCalled, "kind" | "choice" | "rank">): number {
  switch (kind) {
    case "beast": return (choice === 0 ? 20 : 30) + 5 * (rank - 2);
    case "fey": return 30 + 10 * (rank - 3);
    case "insect": return 30 + 10 * (rank - 4);
    case "elemental": return 50 + 10 * (rank - 4);
    case "plant": return 50 + 10 * (rank - 5);
    case "dinosaur": return 60 + 10 * (rank - 6);
  }
}

/** Run after the ordinary cast has established the source, rights, payment and effective level. */
export function afterDruidCast(sheet: PcSheet, cast: PcCastOutcome, choice: number | undefined, change: { play?: PcPlayState }) {
  const druid = pcDruid(sheet.build);
  const spell = sheet.calculated.spells.find(row => row.sourceId === cast.sourceId && row.id === cast.spellId);
  const kind = druid && spell && sheet.druidCalls?.includes(spell.id) && druidSpellSource(sheet.build, druid, spell)
    ? druidCallKind(spell) : undefined;
  if (choice !== undefined && (!kind || !Number.isInteger(choice) || !druidCalls[kind].choices[choice])) {
    return "Choose an option offered by the current Druid spell.";
  }
  if (!druid || !spell || !kind) return;
  if (druidUnableToAct(sheet)) return "Casting requires a conscious, capable character.";
  const { attack, dc, castLevel: rank } = cast;
  if (attack === undefined || dc === undefined || rank < spell.level || rank > 9) return "Review the caster and spell level.";
  const play = change.play ?? sheet.play;
  const body = { kind, choice: choice ?? 0, rank };
  const called: PcDruidCalled = { ...body, attack, dc, proficiency: spell.proficiency, hp: calledHp(body) };
  change.play = { ...play, druid: { ...druidState(druid, play), called } };
}
