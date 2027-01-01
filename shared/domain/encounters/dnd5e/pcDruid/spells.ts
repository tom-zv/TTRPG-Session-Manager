import type { PcBuild, PcPlayState, PcPoolId, PcSheet, PcSpellView } from "shared/DTO/pcSheets/types.js";
import type { HitReason } from "shared/domain/dnd5e/hitNumbers.js";
import { spellAttackId } from "../pcHits.js";
import { pcSpellMarks } from "../pcSpellGrants.js";
import { pcFollowPreparation } from "../pcSheet.js";
import { druidState, pcDruid, type PcDruid } from "./rules.js";
import { needsPricedOrConsumedMaterial } from "../spellcasting.js";

/** The mark belongs to a single local copy. A separately learned copy keeps its ordinary rights. */
export function druidSpellOwners(build: PcBuild, spells: PcSpellView[], play: PcPlayState) {
  const druid = pcDruid(build);
  if (!druid) return;
  const { entry } = druid;
  const stowed = druid.circle === "stars" && druidState(druid, play).starMap?.held === false;
  const circle = new Set(pcSpellMarks(entry.subclass).filter(mark => mark.level <= entry.level).map(mark => mark.id));
  const companion = pcSpellMarks(entry.origin).find(mark => mark.level === 2 && mark.line !== "level")?.id;
  const dreams = new Set(build.features.filter(feature => feature.classId === entry.id && feature.source.book === "XGE"
    && feature.source.name === "Walker in Dreams").flatMap(feature => pcSpellMarks(feature.source).map(mark => mark.id)));
  for (const spell of spells) {
    if (spell.id === companion && spell.name.toLowerCase() === "find familiar") spell.druidGrant = "companion";
    if (circle.has(spell.id)) {
      spell.druidGrant = "circle";
      if (stowed) {
        spell.starMapStowed = true;
        spell.eligible = spell.prepared = false;
      }
    }
    if (dreams.has(spell.id)) spell.druidGrant = "dreams";
  }
  if (stowed) pcFollowPreparation(spells, build);
}

/** Retain the pool for long-rest recovery. Its counter is unavailable while the map is stowed. */
export function stowedStarMapPool(spells: readonly PcSpellView[]) {
  const bolt = spells.find(spell => spell.starMapStowed && spell.level > 0);
  return bolt?.rights?.poolId ?? bolt?.freeUsePoolId;
}

export const druidSpellSource = (build: PcBuild, druid: PcDruid, spell: PcSpellView) =>
  build.spellSources.some(source => source.id === spell.sourceId && source.classId === druid.entry.id);

export function naturalRecoveryCast(build: PcBuild, spell: PcSpellView): PcPoolId | undefined {
  if (spell.druidGrant !== "circle" || spell.level < 1 || !spell.prepared) return;
  const druid = pcDruid(build);
  if (druid?.circle === "land" && druid.level >= 6) return druid.pool("natural-recovery-free-cast");
}

export function druidSpellBlock({ build, play }: Pick<PcSheet, "build" | "play">, spell: PcSpellView) {
  if (play.druid?.shape?.form === "guardian") return "End Polymorph before casting";
  const druid = pcDruid(build);
  if (!druid) return;
  const state = druidState(druid, play);
  if (spell.druidGrant === "companion") return "Choose a Wild Companion on Play";
  if (spell.druidGrant === "dreams") return "Cast at the end of a Short Rest";
  if (spell.druidGrant === "circle" && druid.circle === "stars" && state.starMap?.held === false) return "Hold your Star Map first";
  if (state.shape && state.shape.form !== "fluid" && !(druid.circle === "moon" && spell.druidGrant === "circle")) {
    if (druid.level < 18) return "No spellcasting in this form";
    if (needsPricedOrConsumedMaterial(spell)) {
      return "Beast Spells excludes priced or consumed materials";
    }
  }
  if (druid.warcraft && druidSpellSource(build, druid, spell) && druidWarcraftSpell(spell)) return "Choose this spell on Play";
}

export function druidWarcraftSpell(spell: PcSpellView) {
  if (spell.source !== "WoW") return;
  switch (spell.name.toLowerCase()) {
    case "feral prowl": return "prowl";
    case "roar of ursoc": return "roar";
    case "innervate": return "innervate";
  }
}

/** Increment the printed distance only. A radius on a Self spell is not its range. */
export function potentRange(range: string | undefined) {
  const distance = /^(\d+)\s*(?:ft\.?|feet|foot)$/i.exec(range?.trim() ?? "");
  if (distance && Number(distance[1]) >= 10) return `${Number(distance[1]) + 300} ft.`;
}

const isPotent = (build: PcBuild, druid: PcDruid, spell: PcSpellView) => spell.level === 0 && druid.fury === "Potent Spellcasting" && druidSpellSource(build, druid, spell);

/** What the class adds to each of its cantrips, in the forms that keep its features. */
export function druidSpellHits(build: PcBuild, play: PcPlayState, spells: readonly PcSpellView[], wisdom: number): HitReason[] {
  const druid = pcDruid(build), form = druid && druidState(druid, play).shape?.form;
  if (!druid || form === "fluid" || form === "guardian") return [];
  return spells.filter(spell => isPotent(build, druid, spell)).map(({ sourceId, id }) => {
    const attack = spellAttackId(sourceId, id);
    return { source: "Potent Spellcasting", id: `potentSpellcasting:${attack}`, attack, later: true, rows: [{ kind: "add", to: "damage", amount: wisdom, only: { with: ["this"] } }] };
  });
}

/** Enrich only the play view, never the spell snapshot or another class's cantrip. */
export function druidSpellEffects(build: PcBuild, spells: PcSpellView[], wisdom: number) {
  const druid = pcDruid(build);
  if (!druid) return;
  for (const spell of spells) {
    if (!isPotent(build, druid, spell)) continue;
    spell.potentSpellcasting = wisdom;
    if (druid.level < 15) continue;
    const range = potentRange(spell.details?.range);
    if (range && spell.details) spell.details = { ...spell.details, range };
  }
}
